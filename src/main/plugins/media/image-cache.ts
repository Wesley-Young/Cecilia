import { type ImageFormat, imageFormats, maxImageSize, sniffImageFormat } from '@acidify/cecilia-core/model/segment';
import type { Logger } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';

import { fileIdFallbackKey, ntFileCacheKey } from './cache-key.ts';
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

export interface CachedImagePath {
  path: string;
  format: ImageFormat;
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

/** One deduplicated in-flight download, tracking active callers for reference-counted cancellation. */
interface InFlightImage {
  promise: Promise<CachedImage>;
  controller: AbortController;
  callers: Set<symbol>;
  /** Refcount per `fileId` sharing this cache key so cancelling one caller clears only its own progress state. */
  fileIdCounts: Map<string, number>;
  lastState: { phase: 'queued' | 'downloading'; received: number; total: number } | undefined;
}

interface DownloadWaiter {
  wake: () => void;
  cancel: () => void;
}

function abortedError(): TRPCError {
  return new TRPCError({ code: 'CLIENT_CLOSED_REQUEST', message: '图片加载已取消' });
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
  private readonly importedIndexes = new Map<string, Promise<ProfileIndex>>();
  private readonly inFlight = new Map<string, InFlightImage>();
  private readonly progressListeners = new Set<(update: ImageCacheProgressUpdate | null) => void>();
  private readonly pruning = new Map<string, Promise<void>>();
  private readonly downloadWaiters: DownloadWaiter[] = [];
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
    const key = ntFileCacheKey(fileId);
    const index = await this.indexOf(profileId);
    const name = index.names.get(key);
    if (name) {
      const path = join(this.cacheDirOf(profileId), name);
      try {
        const info = await stat(path);
        const now = Date.now();
        if (now - info.mtimeMs > touchIntervalMs)
          void utimes(path, new Date(now), new Date(now)).catch(() => undefined);
        return { src: this.publicUrlOf(profileId, name) };
      } catch {
        // Removed behind the cache's back, as by someone tidying the folder by hand.
        this.forget(index, key);
      }
    }
    const imported = await this.importedIndexOf(profileId);
    const archivedKey = imported.names.has(key) ? key : key.length === 40 ? fileIdFallbackKey(fileId) : undefined;
    const archivedName = archivedKey ? imported.names.get(archivedKey) : undefined;
    if (!archivedKey || !archivedName) return null;
    try {
      await stat(join(this.importedDirOf(profileId), archivedName));
      return { src: this.publicUrlOf(profileId, archivedName) };
    } catch {
      this.forget(imported, archivedKey);
      return null;
    }
  }

  /**
   * Archives a local historical image file under `profilesDir/<accountId>/imported-media/images/`, outside LRU
   * eviction so expired CDN images remain readable offline. Returns true when a new file was written.
   *
   * When `fileId` carries a 40-hex SHA-1 content key, only bytes whose SHA-1 matches are stored under that shared key;
   * non-matching files (such as static 1-frame GIF thumbnails from NTQQ's `Thumb/` directory) are scoped to the
   * per-`fileId` SHA-256 key so they cannot poison future messages carrying the same original image.
   */
  async importLocal(accountId: string, fileId: string, data: Uint8Array): Promise<boolean> {
    const profileId = assertProfileId(accountId);
    if (data.byteLength === 0 || data.byteLength > maxImageSize) return false;
    const format = sniffImageFormat(data);
    if (!format) return false;
    const key = ntFileCacheKey(fileId);
    const imported = await this.importedIndexOf(profileId);
    if (imported.names.has(key)) return false;
    const storageKey =
      key.length === 40 && createHash('sha1').update(data).digest('hex') !== key ? fileIdFallbackKey(fileId) : key;
    if (storageKey !== key && imported.names.has(storageKey)) return false;
    const name = `${storageKey}-${data.byteLength}.${format}`;
    const dir = this.importedDirOf(profileId);
    const finalPath = join(dir, name);
    const tmpPath = join(dir, `.tmp-${storageKey}-${randomBytes(4).toString('hex')}`);
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(tmpPath, data);
      await rename(tmpPath, finalPath);
      imported.names.set(storageKey, name);
      imported.bytes += data.byteLength;
      return true;
    } catch {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      return false;
    }
  }

  /** Removes all archived imported images for `accountId`. */
  async clearImported(accountId: string): Promise<void> {
    const profileId = assertProfileId(accountId);
    const imported = await this.importedIndexOf(profileId);
    const names = [...imported.names.values()];
    imported.names.clear();
    imported.bytes = 0;
    const dir = this.importedDirOf(profileId);
    await sweep(names, (name) => rm(join(dir, name), { force: true }).catch(() => undefined));
  }

  /** Subscribes to live queue/download progress updates, receiving `null` when the cache disposes. */
  onProgress(listener: (update: ImageCacheProgressUpdate | null) => void): () => void {
    this.progressListeners.add(listener);
    return () => {
      this.progressListeners.delete(listener);
    };
  }

  /**
   * Downloads the image of `fileId` from `url` into the cache, returning its `/images/` path.
   * Multiple callers sharing the same cache key coalesce onto one download; aborting a caller detaches it immediately,
   * and cancelling the last caller evicts a queued task from the LIFO queue or aborts an in-flight fetch.
   */
  cache(accountId: string, fileId: string, url: string, signal?: AbortSignal): Promise<CachedImage> {
    if (signal?.aborted) return Promise.reject(abortedError());
    const profileId = assertProfileId(accountId);
    // By cache key, so that two messages carrying the same picture share one download.
    const key = `${profileId}\0${ntFileCacheKey(fileId)}`;
    let entry = this.inFlight.get(key);
    if (entry) {
      const previousCount = entry.fileIdCounts.get(fileId) ?? 0;
      entry.fileIdCounts.set(fileId, previousCount + 1);
      if (previousCount === 0 && entry.lastState) {
        this.emitProgress({ accountId: profileId, fileIds: [fileId], ...entry.lastState });
      }
    } else {
      const created: InFlightImage = {
        promise: undefined as unknown as Promise<CachedImage>,
        controller: new AbortController(),
        callers: new Set(),
        fileIdCounts: new Map([[fileId, 1]]),
        lastState: undefined,
      };
      const promise = this.loadAndCache(profileId, fileId, url, created).finally(() => {
        if (this.inFlight.get(key) === created) this.inFlight.delete(key);
        if (created.lastState) {
          created.lastState = undefined;
          const remainingIds = [...created.fileIdCounts.keys()];
          if (remainingIds.length > 0) {
            this.emitProgress({ accountId: profileId, fileIds: remainingIds, phase: 'done' });
          }
        }
      });
      // Prevent unhandled rejection when the last caller aborts before the shared promise settles.
      promise.catch(() => undefined);
      created.promise = promise;
      this.inFlight.set(key, created);
      entry = created;
    }

    const active = entry;
    const caller = Symbol();
    active.callers.add(caller);

    const detachCaller = (emitDoneIfLastForFileId: boolean) => {
      if (!active.callers.delete(caller)) return;
      const nextCount = (active.fileIdCounts.get(fileId) ?? 1) - 1;
      if (nextCount <= 0) {
        active.fileIdCounts.delete(fileId);
        if (emitDoneIfLastForFileId && active.lastState) {
          this.emitProgress({ accountId: profileId, fileIds: [fileId], phase: 'done' });
        }
      } else {
        active.fileIdCounts.set(fileId, nextCount);
      }
      if (active.callers.size === 0) {
        if (this.inFlight.get(key) === active) this.inFlight.delete(key);
        active.controller.abort();
      }
    };

    if (!signal) {
      return active.promise.finally(() => detachCaller(false));
    }

    return new Promise<CachedImage>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        detachCaller(true);
        reject(abortedError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      active.promise.then(
        (result) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          detachCaller(false);
          resolve(result);
        },
        (error) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          detachCaller(false);
          reject(error);
        },
      );
    });
  }

  /** The local disk path of a file this cache serves; undefined when the name is not one of its own or the file is gone. */
  async resolveFilePath(profileId: string, name: string): Promise<CachedImagePath | undefined> {
    const match = safeProfile.test(profileId) ? cachedImageFile.exec(name) : null;
    if (!match) return undefined;
    const format = match[3] as ImageFormat;
    const mimeType = mimeTypes[format];
    const cachePath = join(this.cacheDirOf(profileId), name);
    try {
      await stat(cachePath);
      return { path: cachePath, format, mimeType };
    } catch {
      const importedPath = join(this.importedDirOf(profileId), name);
      try {
        await stat(importedPath);
        return { path: importedPath, format, mimeType };
      } catch {
        return undefined;
      }
    }
  }

  /** The local disk path of the cached image for `fileId`, or undefined on cache miss. */
  async getCachedFilePath(accountId: string, fileId: string): Promise<CachedImagePath | undefined> {
    const profileId = assertProfileId(accountId);
    const key = ntFileCacheKey(fileId);
    const index = await this.indexOf(profileId);
    const name = index.names.get(key);
    if (name) {
      const filePath = join(this.cacheDirOf(profileId), name);
      const match = cachedImageFile.exec(name);
      if (match) {
        try {
          const info = await stat(filePath);
          const now = Date.now();
          if (now - info.mtimeMs > touchIntervalMs)
            void utimes(filePath, new Date(now), new Date(now)).catch(() => undefined);
          const format = match[3] as ImageFormat;
          return { path: filePath, format, mimeType: mimeTypes[format] };
        } catch {
          this.forget(index, key);
        }
      }
    }
    const imported = await this.importedIndexOf(profileId);
    const archivedKey = imported.names.has(key) ? key : key.length === 40 ? fileIdFallbackKey(fileId) : undefined;
    const archivedName = archivedKey ? imported.names.get(archivedKey) : undefined;
    if (!archivedKey || !archivedName) return undefined;
    const match = cachedImageFile.exec(archivedName);
    if (!match) return undefined;
    const archivedPath = join(this.importedDirOf(profileId), archivedName);
    try {
      await stat(archivedPath);
      const format = match[3] as ImageFormat;
      return { path: archivedPath, format, mimeType: mimeTypes[format] };
    } catch {
      this.forget(imported, archivedKey);
      return undefined;
    }
  }

  /** The bytes of a file this cache serves; undefined when the name is not one of its own or the file is gone. */
  async read(profileId: string, name: string): Promise<CachedImageFile | undefined> {
    const match = safeProfile.test(profileId) ? cachedImageFile.exec(name) : null;
    if (!match) return undefined;
    const mimeType = mimeTypes[match[3] as ImageFormat];
    try {
      const data = await readFile(join(this.cacheDirOf(profileId), name));
      return { data, mimeType };
    } catch {
      try {
        const data = await readFile(join(this.importedDirOf(profileId), name));
        return { data, mimeType };
      } catch {
        return undefined;
      }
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
    for (const entry of this.inFlight.values()) entry.controller.abort();
    this.inFlight.clear();
    for (const waiter of this.downloadWaiters.splice(0)) waiter.cancel();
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
    const fileIds = [...entry.fileIdCounts.keys()];
    if (fileIds.length > 0) {
      this.emitProgress({ accountId: profileId, fileIds, phase, received, total });
    }
  }

  private cacheDirOf(profileId: string): string {
    return join(this.profilesDir, profileId, 'image-cache');
  }

  private importedDirOf(profileId: string): string {
    return join(this.profilesDir, profileId, 'imported-media', 'images');
  }

  private importedIndexOf(profileId: string): Promise<ProfileIndex> {
    let pending = this.importedIndexes.get(profileId);
    if (!pending) {
      pending = this.scanDir(this.importedDirOf(profileId));
      this.importedIndexes.set(profileId, pending);
    }
    return pending;
  }

  private async scanDir(dir: string): Promise<ProfileIndex> {
    const names = new Map<string, string>();
    let bytes = 0;
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      return { names, bytes };
    }
    for (const name of entries) {
      const match = cachedImageFile.exec(name);
      if (!match) continue;
      const key = match[1];
      const size = Number(match[2]);
      if (!key || !Number.isFinite(size)) continue;
      names.set(key, name);
      bytes += size;
    }
    return { names, bytes };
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

    const taskSignal = entry.controller.signal;
    const bytes = await this.withDownloadSlot(
      taskSignal,
      () => this.reportProgress(profileId, entry, 'queued', 0, 0),
      () =>
        this.download(url, taskSignal, (received, total) => {
          this.reportProgress(profileId, entry, 'downloading', received, total);
        }),
    );
    const format = sniffImageFormat(bytes);
    if (!format) throw new TRPCError({ code: 'BAD_GATEWAY', message: '不支持的图片格式' });

    const key = ntFileCacheKey(fileId);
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

  private async download(
    url: string,
    taskSignal: AbortSignal,
    onProgress: (received: number, total: number) => void,
  ): Promise<Uint8Array> {
    if (this.controller.signal.aborted || taskSignal.aborted) throw abortedError();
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
    const signal = AbortSignal.any([this.controller.signal, taskSignal, timeoutController.signal]);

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
      if (this.controller.signal.aborted || taskSignal.aborted) throw abortedError();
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
   * Aborting `signal` while queued removes the waiter immediately without ever claiming a download slot.
   */
  private async withDownloadSlot<T>(signal: AbortSignal, onQueued: () => void, task: () => Promise<T>): Promise<T> {
    if (this.controller.signal.aborted || signal.aborted) throw abortedError();
    if (this.activeDownloads >= maxConcurrentDownloads) {
      onQueued();
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const waiter: DownloadWaiter = {
          wake: () => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', onAbort);
            resolve();
          },
          cancel: () => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', onAbort);
            reject(abortedError());
          },
        };
        const onAbort = () => {
          const index = this.downloadWaiters.indexOf(waiter);
          if (index >= 0) this.downloadWaiters.splice(index, 1);
          waiter.cancel();
        };
        this.downloadWaiters.push(waiter);
        signal.addEventListener('abort', onAbort, { once: true });
      });
      if (this.controller.signal.aborted || signal.aborted) {
        this.releaseDownloadSlot();
        throw abortedError();
      }
    } else {
      this.activeDownloads += 1;
    }
    try {
      return await task();
    } finally {
      this.releaseDownloadSlot();
    }
  }

  private releaseDownloadSlot() {
    // A waiter takes this slot over; it is given up only when nobody waits.
    const next = this.downloadWaiters.pop();
    if (next) next.wake();
    else this.activeDownloads -= 1;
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
