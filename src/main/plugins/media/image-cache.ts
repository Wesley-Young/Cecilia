import { type ImageFormat, imageFormats, maxImageSize, sniffImageFormat } from '@acidify/cecilia-core/model/segment';
import type { Logger } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';

import { mimeTypes } from './images.ts';

import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const imagesUrlPrefix = '/images';
const safeProfile = /^(mock|uin-[1-9]\d{4,10})$/;
/**
 * `<key>-<bytes>.<format>`. The name says all the cache keeps track of, so listing the directory is the whole index:
 * no file is opened or stat-ed to learn what is cached or how much room it takes.
 */
const cachedImageFile = new RegExp(`^([0-9a-f]{40}|[0-9a-f]{64})-([1-9]\\d*)\\.(${imageFormats.join('|')})$`);
const fetchTimeoutMs = 20_000;
const progressIntervalMs = 80;
const maxConcurrentDownloads = 6;
const defaultMaxCacheBytes = 1024 * 1024 * 1024;
const pruneTargetRatio = 0.8;
/** A hit moves a file's mtime only once it is this old: eviction order needs no finer grain, and most hits write nothing. */
const touchIntervalMs = 60 * 60 * 1000;
/** How many files are stat-ed or removed at a time when the whole directory is gone through. */
const sweepBatchSize = 64;

function assertProfileId(accountId: string): string {
  if (!safeProfile.test(accountId)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的账号标识' });
  }
  return accountId;
}

/**
 * What an image is cached under. The fileId the server gives a picture is a protobuf message that starts with the
 * SHA-1 of the picture's bytes: sending the same picture again yields a new fileId with the same 20 bytes. Keyed by
 * those (40 hex digits), a picture is downloaded and stored once however often it turns up; a fileId of any other
 * shape is its own key (the 64 hex digits of its SHA-256).
 */
function cacheKey(fileId: string): string {
  if (/^[\w-]+$/.test(fileId)) {
    const message = Buffer.from(fileId, 'base64url');
    // Tag 0x12 is field 2 as a byte string, followed by its length.
    if (message.length > 22 && message[0] === 0x12 && message[1] === 20) return message.toString('hex', 2, 22);
  }
  return createHash('sha256').update(fileId).digest('hex');
}

async function sweep<T>(items: readonly T[], visit: (item: T) => Promise<void>) {
  for (let start = 0; start < items.length; start += sweepBatchSize) {
    await Promise.all(items.slice(start, start + sweepBatchSize).map(visit));
  }
}

export interface CachedImage {
  /** URL path served by the app protocol (`/images/<profileId>/<key>-<bytes>.<format>`). */
  src: string;
}

export interface CachedImageFile {
  data: Buffer<ArrayBuffer>;
  mimeType: string;
}

export interface ImageCacheUsage {
  bytes: number;
  count: number;
}

/** Live queue/download state pushed to the renderer while an uncached chat image is being fetched. */
export type ImageCacheProgressUpdate =
  | {
      accountId: string;
      /** Every `fileId` sharing this download (identical images with different `fileId`s share one fetch). */
      fileIds: string[];
      phase: 'queued' | 'downloading';
      received: number;
      total: number;
    }
  | {
      accountId: string;
      fileIds: string[];
      phase: 'done';
    };

/** One deduplicated in-flight download, tracking all waiting `fileId`s and its latest reported state. */
interface InFlightImage {
  promise: Promise<CachedImage>;
  fileIds: Set<string>;
  lastState: { phase: 'queued' | 'downloading'; received: number; total: number } | undefined;
}

/** What one profile's directory holds, kept in step with every write and removal made here. */
interface ProfileIndex {
  /** File name by cache key. */
  names: Map<string, string>;
  bytes: number;
}

/**
 * Per-profile local disk cache for the images of chat messages under `profilesDir/<accountId>/image-cache/`, served
 * over `/images/<profileId>/<file>`. Downloads directly without going through the proxy session, stores a picture
 * once however many messages carry it, and evicts the least recently shown files beyond the byte limit.
 */
export class ImageCache {
  private readonly profilesDir: string;
  private readonly logger: Logger;
  private readonly controller = new AbortController();
  private readonly indexes = new Map<string, Promise<ProfileIndex>>();
  private readonly inFlight = new Map<string, InFlightImage>();
  private readonly progressListeners = new Set<(update: ImageCacheProgressUpdate | null) => void>();
  private readonly pruning = new Map<string, Promise<void>>();
  private readonly downloadWaiters: Array<() => void> = [];
  private activeDownloads = 0;
  private maxCacheBytes: number;

  constructor(profilesDir: string, logger: Logger, maxCacheBytes = defaultMaxCacheBytes) {
    this.profilesDir = profilesDir;
    this.logger = logger;
    this.maxCacheBytes = Math.max(1024 * 1024, Math.floor(maxCacheBytes));
  }

  /** Updates the per-profile image cache byte limit and schedules pruning for `profileId` when lowered. */
  setMaxCacheBytes(bytes: number, profileId?: string | null) {
    const normalized = Math.max(1024 * 1024, Math.floor(bytes));
    const lowered = normalized < this.maxCacheBytes;
    this.maxCacheBytes = normalized;
    if (lowered && profileId && safeProfile.test(profileId)) this.schedulePrune(profileId);
  }

  /** Waits for any in-flight LRU pruning tasks to finish. */
  async waitForPruning(): Promise<void> {
    if (this.pruning.size === 0) return;
    await Promise.all([...this.pruning.values()].map((task) => task.catch(() => undefined)));
  }

  /** How much of the disk a profile's cached images take. Reads no more than the directory listing. */
  async usage(profileId: string): Promise<ImageCacheUsage> {
    const index = await this.indexOf(profileId);
    return { bytes: index.bytes, count: index.names.size };
  }

  /** Returns the `/images/` path if the image of this `fileId` is cached on disk, or null on cache miss. */
  async getCached(accountId: string, fileId: string): Promise<CachedImage | null> {
    const profileId = assertProfileId(accountId);
    const index = await this.indexOf(profileId);
    const key = cacheKey(fileId);
    const name = index.names.get(key);
    if (!name) return null;
    const path = join(this.cacheDirOf(profileId), name);
    try {
      const info = await stat(path);
      const now = Date.now();
      if (now - info.mtimeMs > touchIntervalMs) void utimes(path, new Date(now), new Date(now)).catch(() => undefined);
    } catch {
      // Removed behind the cache's back, as by someone tidying the folder by hand.
      this.forget(index, key);
      return null;
    }
    return { src: this.publicUrlOf(profileId, name) };
  }

  /** Subscribes to live queue/download progress updates, receiving `null` when the cache disposes. */
  onProgress(listener: (update: ImageCacheProgressUpdate | null) => void): () => void {
    this.progressListeners.add(listener);
    return () => {
      this.progressListeners.delete(listener);
    };
  }

  /** Downloads the image of `fileId` from `url` into the cache, returning its `/images/` path. */
  cache(accountId: string, fileId: string, url: string): Promise<CachedImage> {
    const profileId = assertProfileId(accountId);
    // By cache key, so that two messages carrying the same picture share one download.
    const key = `${profileId}\0${cacheKey(fileId)}`;
    const existing = this.inFlight.get(key);
    if (existing) {
      if (!existing.fileIds.has(fileId)) {
        existing.fileIds.add(fileId);
        if (existing.lastState) {
          this.emitProgress({ accountId: profileId, fileIds: [fileId], ...existing.lastState });
        }
      }
      return existing.promise;
    }
    const entry: InFlightImage = {
      promise: undefined as unknown as Promise<CachedImage>,
      fileIds: new Set([fileId]),
      lastState: undefined,
    };
    const promise = this.loadAndCache(profileId, fileId, url, entry).finally(() => {
      this.inFlight.delete(key);
      if (entry.lastState) {
        entry.lastState = undefined;
        this.emitProgress({ accountId: profileId, fileIds: [...entry.fileIds], phase: 'done' });
      }
    });
    entry.promise = promise;
    this.inFlight.set(key, entry);
    return promise;
  }

  /** The bytes of a file this cache serves; undefined when the name is not one of its own or the file is gone. */
  async read(profileId: string, name: string): Promise<CachedImageFile | undefined> {
    const match = safeProfile.test(profileId) ? cachedImageFile.exec(name) : null;
    if (!match) return undefined;
    try {
      const data = await readFile(join(this.cacheDirOf(profileId), name));
      return { data, mimeType: mimeTypes[match[3] as ImageFormat] };
    } catch {
      return undefined;
    }
  }

  /** Removes all cached images for `accountId` without interrupting active temp writes. */
  async clear(accountId: string): Promise<void> {
    const profileId = assertProfileId(accountId);
    await this.pruning.get(profileId)?.catch(() => undefined);
    const index = await this.indexOf(profileId);
    const names = [...index.names.values()];
    index.names.clear();
    index.bytes = 0;
    const cacheDir = this.cacheDirOf(profileId);
    await sweep(names, (name) => rm(join(cacheDir, name), { force: true }).catch(() => undefined));
  }

  dispose() {
    this.controller.abort();
    this.inFlight.clear();
    for (const wake of this.downloadWaiters.splice(0)) wake();
    for (const listener of this.progressListeners) listener(null);
    this.progressListeners.clear();
  }

  private emitProgress(update: ImageCacheProgressUpdate) {
    for (const listener of this.progressListeners) listener(update);
  }

  private reportProgress(
    profileId: string,
    entry: InFlightImage,
    phase: 'queued' | 'downloading',
    received: number,
    total: number,
  ) {
    entry.lastState = { phase, received, total };
    this.emitProgress({ accountId: profileId, fileIds: [...entry.fileIds], phase, received, total });
  }

  private cacheDirOf(profileId: string): string {
    return join(this.profilesDir, profileId, 'image-cache');
  }

  private publicUrlOf(profileId: string, name: string): string {
    return `${imagesUrlPrefix}/${encodeURIComponent(profileId)}/${name}`;
  }

  private indexOf(profileId: string): Promise<ProfileIndex> {
    let index = this.indexes.get(profileId);
    if (!index) {
      index = this.loadIndex(profileId);
      this.indexes.set(profileId, index);
    }
    return index;
  }

  private async loadIndex(profileId: string): Promise<ProfileIndex> {
    const index: ProfileIndex = { names: new Map(), bytes: 0 };
    const cacheDir = this.cacheDirOf(profileId);
    let listed: string[];
    try {
      listed = await readdir(cacheDir);
    } catch {
      return index;
    }
    for (const name of listed) {
      const match = cachedImageFile.exec(name);
      if (match?.[1]) {
        index.names.set(match[1], name);
        index.bytes += Number(match[2]);
      } else if (name.startsWith('.tmp-')) {
        // Nothing is written to a profile before its index is loaded, so this is what a crash left half-written.
        void rm(join(cacheDir, name), { force: true }).catch(() => undefined);
      }
    }
    return index;
  }

  /** Drops the entry of `key` from the index; the file itself is the caller's to remove. */
  private forget(index: ProfileIndex, key: string) {
    const name = index.names.get(key);
    if (!name) return;
    index.names.delete(key);
    index.bytes -= Number(cachedImageFile.exec(name)?.[2] ?? 0);
  }

  private async loadAndCache(
    profileId: string,
    fileId: string,
    url: string,
    entry: InFlightImage,
  ): Promise<CachedImage> {
    const cached = await this.getCached(profileId, fileId);
    if (cached) return cached;

    const bytes = await this.withDownloadSlot(
      () => this.reportProgress(profileId, entry, 'queued', 0, 0),
      () =>
        this.download(url, (received, total) => {
          this.reportProgress(profileId, entry, 'downloading', received, total);
        }),
    );
    const format = sniffImageFormat(bytes);
    if (!format) throw new TRPCError({ code: 'BAD_GATEWAY', message: '不支持的图片格式' });

    const key = cacheKey(fileId);
    // A file kept under a picture's hash is served from then on to every message carrying that picture, so it has to
    // be that picture and not whatever the server answered with in its place.
    if (key.length === 40 && createHash('sha1').update(bytes).digest('hex') !== key) {
      this.logger.warn(`Fetched image does not match the hash in its fileId (${bytes.byteLength} bytes)`);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片内容与预期不符' });
    }
    const name = `${key}-${bytes.byteLength}.${format}`;
    const cacheDir = this.cacheDirOf(profileId);
    const tmpPath = join(cacheDir, `.tmp-${key}-${randomBytes(4).toString('hex')}`);
    try {
      await mkdir(cacheDir, { recursive: true });
      await writeFile(tmpPath, bytes);
      await rename(tmpPath, join(cacheDir, name));
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      this.logger.warn('Cannot persist image to disk cache', error);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '无法保存图片缓存' });
    }

    const index = await this.indexOf(profileId);
    this.forget(index, key);
    index.names.set(key, name);
    index.bytes += bytes.byteLength;
    if (index.bytes > this.maxCacheBytes) this.schedulePrune(profileId);
    if (entry.lastState) this.reportProgress(profileId, entry, 'downloading', bytes.byteLength, bytes.byteLength);
    return { src: this.publicUrlOf(profileId, name) };
  }

  private async download(url: string, onProgress: (received: number, total: number) => void): Promise<Uint8Array> {
    if (this.controller.signal.aborted) throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片加载已取消' });
    onProgress(0, 0);

    const timeoutController = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armTimeout = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        timeoutController.abort();
      }, fetchTimeoutMs);
    };
    const signal = AbortSignal.any([this.controller.signal, timeoutController.signal]);

    try {
      let response: Response;
      armTimeout();
      try {
        response = await fetch(url, { signal });
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片下载失败，图片可能已过期' });
      }
      const headerLength = response.headers.has('content-encoding')
        ? Number.NaN
        : Number(response.headers.get('content-length'));
      const total = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : 0;
      if (total > maxImageSize) {
        await response.body?.cancel().catch(() => undefined);
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片大小异常' });
      }

      let bytes: Uint8Array;
      if (!response.body) {
        armTimeout();
        try {
          bytes = new Uint8Array(await response.arrayBuffer());
        } finally {
          clearTimeout(timer);
        }
      } else {
        let lastEmitted = Date.now();
        let received = 0;
        const chunks: Uint8Array[] = [];
        if (total > 0) onProgress(0, total);

        const reader = response.body.getReader();
        try {
          while (true) {
            let read: ReadableStreamReadResult<Uint8Array>;
            armTimeout();
            try {
              read = await reader.read();
            } finally {
              clearTimeout(timer);
            }
            if (read.done) break;
            const chunk = read.value;
            if (chunk.byteLength === 0) continue;
            received += chunk.byteLength;
            if (received > maxImageSize) {
              await reader.cancel().catch(() => undefined);
              throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片大小异常' });
            }
            chunks.push(chunk);
            const now = Date.now();
            if (now - lastEmitted >= progressIntervalMs) {
              lastEmitted = now;
              onProgress(received, total);
            }
          }
        } finally {
          reader.releaseLock();
        }

        if (chunks.length === 1 && chunks[0]) {
          bytes = chunks[0];
        } else {
          bytes = new Uint8Array(received);
          let offset = 0;
          for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
          }
        }
      }

      if (bytes.byteLength === 0 || bytes.byteLength > maxImageSize) {
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片大小异常' });
      }
      return bytes;
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      if (this.controller.signal.aborted) throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片加载已取消' });
      if (timedOut) {
        this.logger.warn('Chat image download timed out');
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片下载超时，请重试' });
      }
      this.logger.warn('Cannot download chat image', error);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片下载失败，请检查网络连接' });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Runs `task` once fewer than `maxConcurrentDownloads` others run. The one asked for last goes first: scrolling
   * through a chat asks for every picture passed, and the ones wanted now are those of the place scrolled to.
   */
  private async withDownloadSlot<T>(onQueued: () => void, task: () => Promise<T>): Promise<T> {
    if (this.activeDownloads >= maxConcurrentDownloads) {
      onQueued();
      const { promise, resolve } = Promise.withResolvers<void>();
      this.downloadWaiters.push(resolve);
      await promise;
    } else {
      this.activeDownloads += 1;
    }
    try {
      return await task();
    } finally {
      // A waiter takes this slot over; it is given up only when nobody waits.
      const next = this.downloadWaiters.pop();
      if (next) next();
      else this.activeDownloads -= 1;
    }
  }

  private schedulePrune(profileId: string) {
    if (this.pruning.has(profileId)) return;
    const task = this.prune(profileId)
      .catch((error: unknown) => this.logger.warn('Cannot prune image cache', error))
      .finally(() => {
        this.pruning.delete(profileId);
      });
    this.pruning.set(profileId, task);
  }

  /** The one place file metadata is read in bulk: how recently each file was shown is what its mtime records. */
  private async prune(profileId: string) {
    const index = await this.indexOf(profileId);
    if (index.bytes <= this.maxCacheBytes) return;
    const cacheDir = this.cacheDirOf(profileId);
    const entries: { key: string; path: string; mtimeMs: number }[] = [];
    await sweep([...index.names], async ([key, name]) => {
      const path = join(cacheDir, name);
      try {
        entries.push({ key, path, mtimeMs: (await stat(path)).mtimeMs });
      } catch {
        this.forget(index, key);
      }
    });
    const targetBytes = Math.floor(this.maxCacheBytes * pruneTargetRatio);
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of entries) {
      if (index.bytes <= targetBytes) break;
      await rm(entry.path, { force: true }).catch(() => undefined);
      this.forget(index, entry.key);
    }
  }
}
