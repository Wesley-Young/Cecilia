import type { Peer } from '@acidify/cecilia-core/model/peer';
import { type ImageFormat, sniffImageFormat } from '@acidify/cecilia-core/model/segment';
import type { Logger } from '@fraqjs/kernel';

import { createHash, randomBytes } from 'node:crypto';
import { access, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type AvatarSize = 100 | 640;

export interface CachedAvatar {
  data: Uint8Array;
  contentType: string;
  etag: string;
}

export type AvatarResponse = ({ status: 'ok' } & CachedAvatar) | { status: 'not-modified'; etag: string };

interface AvatarEntry {
  path: string;
  contentType: string;
  etag: string;
  mtimeMs: number;
}

/** Cached avatars stay fresh for 1 hour before re-fetching from QQ's CDN. */
export const avatarCacheTtlMs = 60 * 60 * 1_000;
/** Hard network timeout for downloading a peer avatar from QQ's CDN. */
const fetchTimeoutMs = 10_000;
/** Wait before retrying a failed avatar fetch for the same peer and size. */
const failureCooldownMs = 30_000;
/** Avoids re-syncing the sibling size right after both sizes were fetched together. */
const siblingSyncGraceMs = 60_000;
/** Maximum accepted avatar response size (4 MiB). */
const maxAvatarBytes = 4 * 1024 * 1024;
/** Caps concurrent CDN avatar downloads when a large conversation or contact list renders at once. */
const maxConcurrentDownloads = 8;
/** Maximum cached avatar files kept on disk. */
const maxCachedFiles = 2000;
/** Only prune the cache directory at most once every 10 minutes. */
const pruneIntervalMs = 10 * 60 * 1_000;
const cachedAvatarFile = /^[fg]-[1-9]\d*-(100|640)$/;

const imageMimeTypes = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
} satisfies Record<ImageFormat, string>;

/** Whether a filename inside `cache/avatars/` is a cached avatar file. */
export function isCachedAvatarFile(name: string): boolean {
  return cachedAvatarFile.test(name);
}

function avatarKey(peer: Peer, size: AvatarSize): string {
  return `${peer.scene === 'group' ? 'g' : 'f'}-${peer.uin}-${size}`;
}

function avatarCdnUrl(peer: Peer, size: AvatarSize): string {
  return peer.scene === 'group'
    ? `https://p.qlogo.cn/gh/${peer.uin}/${peer.uin}/${size}`
    : `https://q1.qlogo.cn/g?b=qq&nk=${peer.uin}&s=${size}`;
}

function computeEtag(data: Uint8Array): string {
  return `"${createHash('sha256').update(data).digest('hex').slice(0, 16)}"`;
}

function matchesEtag(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch.split(',').some((raw) => {
    const candidate = raw.trim();
    return candidate === '*' || candidate === etag || candidate === `W/${etag}`;
  });
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Local disk cache for peer avatars (`100`px thumbnails and `640`px previews) owned by the main process.
 * Downloads directly from QQ's avatar CDN without going through `NetworkService`'s proxy session, enforces a
 * 1-hour TTL, and keeps `100`px and `640`px entries in sync when one refreshes.
 */
export class AvatarCache {
  private readonly cacheDir: string;
  private readonly mock: boolean;
  private readonly logger: Logger;
  private readonly controller = new AbortController();
  private readonly memory = new Map<string, AvatarEntry>();
  private readonly inFlight = new Map<string, Promise<CachedAvatar | undefined>>();
  private readonly failedAt = new Map<string, number>();
  private readonly downloadWaiters: Array<() => void> = [];
  private activeDownloads = 0;
  private clearGeneration = 0;
  private lastPrunedAt = 0;
  private pruning: Promise<void> | undefined;

  constructor(cacheDir: string, mock: boolean, logger: Logger) {
    this.cacheDir = cacheDir;
    this.mock = mock;
    this.logger = logger;
  }

  /**
   * Resolves a peer avatar for HTTP serving, honoring `If-None-Match` (`304`) and refreshing entries older than
   * 1 hour from CDN (falling back to stale cached bytes when offline or unreachable).
   */
  async resolve(peer: Peer, size: AvatarSize, ifNoneMatch?: string): Promise<AvatarResponse | undefined> {
    if (this.mock || this.controller.signal.aborted || peer.scene === 'dataline') return undefined;
    if (!Number.isSafeInteger(peer.uin) || peer.uin <= 0) return undefined;

    const key = avatarKey(peer, size);
    const path = join(this.cacheDir, key);
    const now = Date.now();
    const gen = this.clearGeneration;

    let staleEntry: AvatarEntry | undefined;
    let staleData: Uint8Array | undefined;

    const cached = this.memory.get(key);
    if (cached) {
      if (now - cached.mtimeMs < avatarCacheTtlMs) {
        if (matchesEtag(ifNoneMatch, cached.etag)) {
          if (await fileExists(cached.path)) {
            return { status: 'not-modified', etag: cached.etag };
          }
          this.memory.delete(key);
        } else {
          const data = await this.readBytes(cached.path);
          if (data) {
            return { status: 'ok', data, contentType: cached.contentType, etag: cached.etag };
          }
          this.memory.delete(key);
        }
      } else {
        staleEntry = cached;
      }
    } else {
      const disk = await this.readDiskEntry(path);
      if (disk) {
        this.memory.set(key, disk.entry);
        if (now - disk.entry.mtimeMs < avatarCacheTtlMs) {
          return this.respondFrom(disk.data, disk.entry.contentType, disk.entry.etag, ifNoneMatch);
        }
        staleEntry = disk.entry;
        staleData = disk.data;
      }
    }

    const lastFailed = this.failedAt.get(key);
    if (lastFailed !== undefined && now - lastFailed < failureCooldownMs) {
      return this.fallbackResponse(staleEntry, staleData, ifNoneMatch);
    }

    const fresh = await this.kickDownload(key, peer, size, path, staleEntry);
    if (fresh) {
      return this.respondFrom(fresh.data, fresh.contentType, fresh.etag, ifNoneMatch);
    }
    if (gen !== this.clearGeneration) return undefined;
    return this.fallbackResponse(staleEntry, staleData, ifNoneMatch);
  }

  /** Returns cached or freshly downloaded raw avatar bytes and metadata, or `undefined` when unavailable. */
  async get(peer: Peer, size: AvatarSize): Promise<CachedAvatar | undefined> {
    const result = await this.resolve(peer, size);
    return result?.status === 'ok' ? result : undefined;
  }

  /** Waits for any running LRU prune pass to finish before reading disk stats. */
  async waitForPruning(): Promise<void> {
    await this.pruning?.catch(() => undefined);
  }

  /** Clears all cached avatar files from memory and disk. */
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
    while (this.downloadWaiters.length > 0) {
      this.downloadWaiters.shift()?.();
    }
    this.memory.clear();
    this.inFlight.clear();
    this.failedAt.clear();
  }

  private respondFrom(data: Uint8Array, contentType: string, etag: string, ifNoneMatch?: string): AvatarResponse {
    if (matchesEtag(ifNoneMatch, etag)) {
      return { status: 'not-modified', etag };
    }
    return { status: 'ok', data, contentType, etag };
  }

  private async fallbackResponse(
    staleEntry: AvatarEntry | undefined,
    staleData: Uint8Array | undefined,
    ifNoneMatch?: string,
  ): Promise<AvatarResponse | undefined> {
    if (!staleEntry) return undefined;
    if (matchesEtag(ifNoneMatch, staleEntry.etag) && (staleData || (await fileExists(staleEntry.path)))) {
      return { status: 'not-modified', etag: staleEntry.etag };
    }
    const data = staleData ?? (await this.readBytes(staleEntry.path));
    if (!data) return undefined;
    return { status: 'ok', data, contentType: staleEntry.contentType, etag: staleEntry.etag };
  }

  private async readBytes(path: string): Promise<Uint8Array | undefined> {
    try {
      const data = new Uint8Array(await readFile(path));
      return data.byteLength > 0 && data.byteLength <= maxAvatarBytes ? data : undefined;
    } catch {
      return undefined;
    }
  }

  private async readDiskEntry(path: string): Promise<{ entry: AvatarEntry; data: Uint8Array } | undefined> {
    try {
      const stats = await stat(path);
      if (!stats.isFile() || stats.size === 0 || stats.size > maxAvatarBytes) return undefined;
      const data = new Uint8Array(await readFile(path));
      const format = sniffImageFormat(data);
      if (!format) return undefined;
      return {
        entry: {
          path,
          contentType: imageMimeTypes[format],
          etag: computeEtag(data),
          mtimeMs: stats.mtimeMs,
        },
        data,
      };
    } catch {
      return undefined;
    }
  }

  private kickDownload(
    key: string,
    peer: Peer,
    size: AvatarSize,
    finalPath: string,
    prevEntry: AvatarEntry | undefined,
  ): Promise<CachedAvatar | undefined> {
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const task = this.download(key, peer, size, finalPath, prevEntry).finally(() => {
      if (this.inFlight.get(key) === task) this.inFlight.delete(key);
    });
    this.inFlight.set(key, task);
    return task;
  }

  private async acquireSlot(): Promise<boolean> {
    if (this.controller.signal.aborted) return false;
    if (this.activeDownloads < maxConcurrentDownloads) {
      this.activeDownloads += 1;
      return true;
    }
    await new Promise<void>((resolve) => {
      this.downloadWaiters.push(resolve);
    });
    if (this.controller.signal.aborted) return false;
    this.activeDownloads += 1;
    return true;
  }

  private releaseSlot() {
    this.activeDownloads = Math.max(0, this.activeDownloads - 1);
    const next = this.downloadWaiters.shift();
    next?.();
  }

  private async download(
    key: string,
    peer: Peer,
    size: AvatarSize,
    finalPath: string,
    prevEntry: AvatarEntry | undefined,
  ): Promise<CachedAvatar | undefined> {
    if (!(await this.acquireSlot())) return undefined;
    const gen = this.clearGeneration;
    try {
      const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(fetchTimeoutMs)]);
      let response: Response;
      try {
        response = await fetch(avatarCdnUrl(peer, size), { signal });
      } catch {
        if (!this.controller.signal.aborted) this.failedAt.set(key, Date.now());
        return undefined;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        this.failedAt.set(key, Date.now());
        return undefined;
      }

      const headerLength = response.headers.has('content-encoding')
        ? Number.NaN
        : Number(response.headers.get('content-length'));
      if (Number.isFinite(headerLength) && headerLength > maxAvatarBytes) {
        await response.body?.cancel().catch(() => undefined);
        this.failedAt.set(key, Date.now());
        return undefined;
      }

      let raw: Uint8Array;
      let format: ImageFormat | undefined;
      try {
        raw = new Uint8Array(await response.arrayBuffer());
        if (raw.byteLength === 0 || raw.byteLength > maxAvatarBytes) {
          this.failedAt.set(key, Date.now());
          return undefined;
        }
        format = sniffImageFormat(raw);
        if (!format) {
          this.failedAt.set(key, Date.now());
          return undefined;
        }
      } catch {
        this.failedAt.set(key, Date.now());
        return undefined;
      }

      if (this.controller.signal.aborted || gen !== this.clearGeneration) return undefined;

      const etag = computeEtag(raw);
      const contentType = imageMimeTypes[format];
      const now = Date.now();
      const unchanged = prevEntry !== undefined && prevEntry.etag === etag && (await fileExists(finalPath));

      if (unchanged) {
        this.failedAt.delete(key);
        this.memory.set(key, { ...prevEntry, mtimeMs: now });
        const date = new Date(now);
        void utimes(finalPath, date, date).catch(() => undefined);
        return { data: raw, contentType, etag };
      }

      const tmpPath = join(this.cacheDir, `.tmp-${key}-${randomBytes(4).toString('hex')}`);
      try {
        await mkdir(this.cacheDir, { recursive: true });
        await writeFile(tmpPath, raw);
        await rename(tmpPath, finalPath);
        if (gen !== this.clearGeneration) {
          await rm(finalPath, { force: true }).catch(() => undefined);
          return undefined;
        }
        this.failedAt.delete(key);
        this.memory.set(key, { path: finalPath, contentType, etag, mtimeMs: now });
        this.schedulePrune();
        this.syncSiblingSize(peer, size, prevEntry === undefined || prevEntry.etag !== etag, now);
        return { data: raw, contentType, etag };
      } catch (error) {
        await rm(tmpPath, { force: true }).catch(() => undefined);
        this.logger.warn(`Cannot save avatar cache for ${key}`, error);
        return undefined;
      }
    } finally {
      this.releaseSlot();
    }
  }

  /**
   * Keeps the `100`px thumbnail and `640`px preview consistent when one updates: a fresh `640`px fetch refreshes an
   * older `100`px entry in the background, while a fresh `100`px fetch marks an older `640`px entry stale.
   */
  private syncSiblingSize(peer: Peer, downloadedSize: AvatarSize, updated: boolean, now: number) {
    if (!updated) return;
    const siblingSize: AvatarSize = downloadedSize === 640 ? 100 : 640;
    const siblingKey = avatarKey(peer, siblingSize);
    const siblingPath = join(this.cacheDir, siblingKey);
    const sibling = this.memory.get(siblingKey);

    if (sibling) {
      if (now - sibling.mtimeMs <= siblingSyncGraceMs) return;
      if (siblingSize === 100) {
        void this.kickDownload(siblingKey, peer, 100, siblingPath, sibling);
      } else {
        this.memory.set(siblingKey, { ...sibling, mtimeMs: 0 });
        const epoch = new Date(0);
        void utimes(siblingPath, epoch, epoch).catch(() => undefined);
      }
      return;
    }

    if (siblingSize === 100) {
      void stat(siblingPath)
        .then((stats) => {
          if (stats.isFile() && now - stats.mtimeMs > siblingSyncGraceMs) {
            void this.kickDownload(siblingKey, peer, 100, siblingPath, undefined);
          }
        })
        .catch(() => undefined);
    } else {
      void stat(siblingPath)
        .then((stats) => {
          if (stats.isFile() && now - stats.mtimeMs > siblingSyncGraceMs) {
            const epoch = new Date(0);
            void utimes(siblingPath, epoch, epoch).catch(() => undefined);
          }
        })
        .catch(() => undefined);
    }
  }

  private schedulePrune() {
    const now = Date.now();
    if (this.pruning || now - this.lastPrunedAt < pruneIntervalMs) return;
    this.lastPrunedAt = now;
    this.pruning = this.prune()
      .catch((error: unknown) => {
        this.logger.warn('Cannot prune avatar cache', error);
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
      this.memory.delete(item.name);
      await rm(item.filePath, { force: true }).catch(() => undefined);
    }
  }
}
