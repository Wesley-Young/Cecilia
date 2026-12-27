import type { Peer } from '@acidify/cecilia-core/model/peer';
import type { Logger } from '@fraqjs/kernel';
import { nativeImage } from 'electron';

import { avatarCacheTtlMs } from '#main/plugins/media/avatars.ts';
import type { MediaCacheService } from '#main/plugins/media/service.ts';

import { randomBytes } from 'node:crypto';
import { access, mkdir, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Maximum time `resolve()` waits for a cold avatar download before falling back so notifications appear promptly. */
const resolveWaitMs = 800;
/** Wait before retrying a failed avatar fetch for the same peer. */
const failureCooldownMs = 5 * 60 * 1_000;
/** Maximum cached avatar files kept on disk. */
const maxCachedFiles = 300;
/** Only prune the cache directory at most once every 10 minutes. */
const pruneIntervalMs = 10 * 60 * 1_000;
const cachedAvatarFile = /^[fg]-[1-9]\d*\.png$/;

function peerFileKey(peer: Peer): string {
  return `${peer.scene === 'group' ? 'g' : 'f'}-${peer.uin}`;
}

/**
 * Local disk cache for peer notification icons (`100`px PNGs). Fetches raw avatar bytes via `MediaCacheService`
 * (sharing the main-process 1-hour avatar cache), normalizes to PNG via `nativeImage`, and never blocks
 * notification delivery beyond `resolveWaitMs`.
 */
export class NotificationAvatarCache {
  private readonly cacheDir: string;
  private readonly mock: boolean;
  private readonly media: MediaCacheService;
  private readonly logger: Logger;
  private readonly controller = new AbortController();
  private readonly memory = new Map<string, { path: string; mtimeMs: number }>();
  private readonly inFlight = new Map<string, Promise<string | undefined>>();
  private readonly failedAt = new Map<string, number>();
  private clearGeneration = 0;
  private lastPrunedAt = 0;
  private pruning: Promise<void> | undefined;

  constructor(cacheDir: string, mock: boolean, media: MediaCacheService, logger: Logger) {
    this.cacheDir = cacheDir;
    this.mock = mock;
    this.media = media;
    this.logger = logger;
  }

  /**
   * Returns a local PNG path for `peer`'s avatar, or `undefined` when unavailable (mock mode, fetch error, or slow
   * cold download). Stale cached avatars are returned immediately while refreshing in the background.
   */
  async resolve(peer: Peer): Promise<string | undefined> {
    if (this.mock || this.controller.signal.aborted || peer.scene === 'dataline') return undefined;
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
        if (now - cached.mtimeMs >= avatarCacheTtlMs) {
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
        if (now - stats.mtimeMs >= avatarCacheTtlMs) {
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
    const avatar = await this.media.getAvatar(peer, 100);
    if (!avatar) {
      if (!this.controller.signal.aborted) this.failedAt.set(key, Date.now());
      return undefined;
    }

    let bytes: Buffer;
    try {
      const image = nativeImage.createFromBuffer(Buffer.from(avatar.data));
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
