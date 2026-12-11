import type { Logger } from '@fraqjs/kernel';
import { nativeImage } from 'electron';

import type { Peer } from '#core/model/peer.ts';

import { randomBytes } from 'node:crypto';
import { access, mkdir, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Maximum time `resolve()` waits for a cold avatar download before falling back so notifications appear promptly. */
const resolveWaitMs = 800;
/** Hard network timeout for downloading a peer avatar from QQ's CDN. */
const fetchTimeoutMs = 5_000;
/** Cached avatars are considered fresh for 24 hours; older entries are returned immediately and refreshed in the background. */
const avatarTtlMs = 24 * 60 * 60 * 1_000;
/** Wait before retrying a failed avatar fetch for the same peer. */
const failureCooldownMs = 5 * 60 * 1_000;
/** Maximum accepted avatar response size (2 MiB). */
const maxAvatarBytes = 2 * 1024 * 1024;
/** Maximum cached avatar files kept on disk. */
const maxCachedFiles = 300;
/** Only prune the cache directory at most once every 10 minutes. */
const pruneIntervalMs = 10 * 60 * 1_000;
const cachedAvatarFile = /^[fg]-[1-9]\d*\.png$/;

function peerFileKey(peer: Peer): string {
  return `${peer.scene === 'group' ? 'g' : 'f'}-${peer.uin}`;
}

function avatarCdnUrl(peer: Peer): string {
  return peer.scene === 'group'
    ? `https://p.qlogo.cn/gh/${peer.uin}/${peer.uin}/100`
    : `https://q1.qlogo.cn/g?b=qq&nk=${peer.uin}&s=100`;
}

/**
 * Local disk cache for peer avatars shown on desktop notifications. Downloads directly from QQ's avatar CDN without
 * going through `NetworkService`'s proxy session, normalizes bytes to PNG via `nativeImage`, and never blocks
 * notification delivery beyond `resolveWaitMs`.
 */
export class NotificationAvatarCache {
  private readonly cacheDir: string;
  private readonly mock: boolean;
  private readonly logger: Logger;
  private readonly controller = new AbortController();
  private readonly memory = new Map<string, { path: string; mtimeMs: number }>();
  private readonly inFlight = new Map<string, Promise<string | undefined>>();
  private readonly failedAt = new Map<string, number>();
  private clearGeneration = 0;
  private lastPrunedAt = 0;
  private pruning: Promise<void> | undefined;

  constructor(cacheDir: string, mock: boolean, logger: Logger) {
    this.cacheDir = cacheDir;
    this.mock = mock;
    this.logger = logger;
  }

  /**
   * Returns a local PNG path for `peer`'s avatar, or `undefined` when unavailable (mock mode, fetch error, or slow
   * cold download). Stale cached avatars are returned immediately while refreshing in the background.
   */
  async resolve(peer: Peer): Promise<string | undefined> {
    if (this.mock || this.controller.signal.aborted) return undefined;
    const key = peerFileKey(peer);
    const path = join(this.cacheDir, `${key}.png`);
    const now = Date.now();

    const cached = this.memory.get(key);
    if (cached) {
      const exists = await access(cached.path).then(
        () => true,
        () => false,
      );
      if (exists) {
        if (now - cached.mtimeMs >= avatarTtlMs) {
          this.kickDownload(key, peer, path);
        }
        return cached.path;
      }
      this.memory.delete(key);
    }

    try {
      const stats = await stat(path);
      if (stats.isFile() && stats.size > 0) {
        this.memory.set(key, { path, mtimeMs: stats.mtimeMs });
        if (now - stats.mtimeMs >= avatarTtlMs) {
          this.kickDownload(key, peer, path);
        } else {
          const date = new Date(now);
          void utimes(path, date, date).catch(() => undefined);
        }
        return path;
      }
    } catch {
      // Cache miss; fall through to download.
    }

    const lastFailed = this.failedAt.get(key);
    if (lastFailed !== undefined && now - lastFailed < failureCooldownMs) {
      return undefined;
    }

    const download = this.kickDownload(key, peer, path);
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        download,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), resolveWaitMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Clears cached notification avatar PNGs from memory and disk. */
  async clear(): Promise<void> {
    this.clearGeneration += 1;
    this.memory.clear();
    this.failedAt.clear();
    await this.pruning?.catch(() => undefined);

    const entries = await readdir(this.cacheDir).catch(() => []);
    await Promise.all(
      entries
        .filter((name) => cachedAvatarFile.test(name))
        .map((name) => rm(join(this.cacheDir, name), { force: true }).catch(() => undefined)),
    );
  }

  dispose() {
    this.controller.abort();
    this.memory.clear();
    this.inFlight.clear();
    this.failedAt.clear();
  }

  private kickDownload(key: string, peer: Peer, finalPath: string): Promise<string | undefined> {
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const task = this.download(key, peer, finalPath).finally(() => {
      if (this.inFlight.get(key) === task) this.inFlight.delete(key);
    });
    this.inFlight.set(key, task);
    return task;
  }

  private async download(key: string, peer: Peer, finalPath: string): Promise<string | undefined> {
    if (this.controller.signal.aborted) return undefined;
    const gen = this.clearGeneration;
    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(fetchTimeoutMs)]);
    let response: Response;
    try {
      response = await fetch(avatarCdnUrl(peer), { signal });
    } catch {
      if (!this.controller.signal.aborted) this.failedAt.set(key, Date.now());
      return undefined;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      this.failedAt.set(key, Date.now());
      return undefined;
    }

    let bytes: Buffer;
    try {
      const raw = Buffer.from(await response.arrayBuffer());
      if (raw.byteLength === 0 || raw.byteLength > maxAvatarBytes) {
        this.failedAt.set(key, Date.now());
        return undefined;
      }
      const image = nativeImage.createFromBuffer(raw);
      if (image.isEmpty()) {
        this.failedAt.set(key, Date.now());
        return undefined;
      }
      bytes = image.toPNG();
    } catch {
      this.failedAt.set(key, Date.now());
      return undefined;
    }

    if (this.controller.signal.aborted || gen !== this.clearGeneration) return undefined;
    const tmpPath = join(this.cacheDir, `.tmp-${key}-${randomBytes(4).toString('hex')}`);
    try {
      await mkdir(this.cacheDir, { recursive: true });
      await writeFile(tmpPath, bytes);
      await rename(tmpPath, finalPath);
      this.failedAt.delete(key);
      this.memory.set(key, { path: finalPath, mtimeMs: Date.now() });
      this.schedulePrune();
      return finalPath;
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      this.logger.warn(`Cannot save notification avatar cache for ${key}`, error);
      return undefined;
    }
  }

  private schedulePrune() {
    const now = Date.now();
    if (this.pruning || now - this.lastPrunedAt < pruneIntervalMs) return;
    this.lastPrunedAt = now;
    this.pruning = this.prune()
      .catch((error: unknown) => {
        this.logger.warn('Cannot prune notification avatar cache', error);
      })
      .finally(() => {
        this.pruning = undefined;
      });
  }

  private async prune() {
    const entries = await readdir(this.cacheDir).catch(() => []);
    const candidates = entries.filter((name) => cachedAvatarFile.test(name));
    if (candidates.length <= maxCachedFiles) return;
    const dated = await Promise.all(
      candidates.map(async (name) => {
        const filePath = join(this.cacheDir, name);
        const stats = await stat(filePath).catch(() => undefined);
        return { name, filePath, mtimeMs: stats?.mtimeMs ?? 0 };
      }),
    );
    dated.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const removeCount = dated.length - maxCachedFiles;
    for (const item of dated.slice(0, removeCount)) {
      const key = item.name.slice(0, -4);
      this.memory.delete(key);
      await rm(item.filePath, { force: true }).catch(() => undefined);
    }
  }
}
