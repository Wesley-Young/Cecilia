import type { Logger } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';
import { shell } from 'electron';

import { fileIdFallbackKey, ntFileCacheKey } from './cache-key.ts';

import { createHash, randomBytes } from 'node:crypto';
import { copyFile, type FileHandle, mkdir, open, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

const videoUrlPrefix = '/video';
const safeProfile = /^(mock|uin-[1-9]\d{4,10})$/;
const progressIntervalMs = 80;
/** Idle timeout waiting for response headers or the next incoming stream chunk, in ms. */
const fetchTimeoutMs = 30_000;
const maxVideoBytes = 512 * 1024 * 1024;
const defaultMaxCacheBytes = 1024 * 1024 * 1024;
const pruneTargetRatio = 0.8;
const sweepBatchSize = 64;
const copyChunkBytes = 256 * 1024;

type VideoExt = 'mp4' | 'webm' | 'mov' | 'mkv';

const videoExts: readonly VideoExt[] = ['mp4', 'webm', 'mov', 'mkv'];

/**
 * `<key>-<bytes>.<ext>`, matching `ImageCache`: 40-hex content SHA-1 from NTv2 `fileId` when verified, or 64-hex
 * `SHA-256(fileId)` otherwise. Listing the directory is the entire index with no per-file `stat` needed.
 */
const cachedVideoFile = new RegExp(`^([0-9a-f]{40}|[0-9a-f]{64})-([1-9]\\d*)\\.(${videoExts.join('|')})$`);

/**
 * Legacy v0.27.0 and earlier video cache filename format (`<sha256(fileId)>.<ext>`), no longer served.
 *
 * Migration introduced after v0.27.0 (2026-12-28): video caching switched from per-`fileId` `<sha256>.<ext>` to
 * content-deduplicated `<key>-<bytes>.<ext>` (40-hex NTv2 SHA-1 with 64-hex `SHA-256(fileId)` fallback). Legacy files
 * in `video-cache/` are removed on first index load so they do not linger as orphans; legacy files in
 * `imported-media/video/` are renamed in place to `<sha256>-<bytes>.<ext>` so offline imported videos remain playable.
 */
const legacyCachedVideoFile = new RegExp(`^([0-9a-f]{64})\\.(${videoExts.join('|')})$`);

const mimeByExt: Record<VideoExt, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
};

const extByMime: Record<string, VideoExt> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
};

function assertProfileId(accountId: string): string {
  if (!safeProfile.test(accountId)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的账号标识' });
  }
  return accountId;
}

function parseCachedVideoName(name: string): { key: string; size: number; ext: VideoExt } | null {
  const match = cachedVideoFile.exec(name);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  const size = Number(match[2]);
  if (!Number.isFinite(size) || size <= 0) return null;
  return { key: match[1], size, ext: match[3] as VideoExt };
}

async function sweep<T>(items: readonly T[], visit: (item: T) => Promise<void>) {
  for (let start = 0; start < items.length; start += sweepBatchSize) {
    await Promise.all(items.slice(start, start + sweepBatchSize).map(visit));
  }
}

function sniffVideoExt(head: Uint8Array, headerContentType?: string | null): VideoExt {
  // EBML header (WebM / Matroska): 0x1a 0x45 0xdf 0xa3
  if (head.byteLength >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    const ascii = Buffer.from(head.subarray(0, Math.min(head.byteLength, 64))).toString('latin1');
    return ascii.includes('webm') ? 'webm' : 'mkv';
  }
  // ISO BMFF (`ftyp` box at offset 4)
  if (head.byteLength >= 12 && head[4] === 0x66 && head[5] === 0x74 && head[6] === 0x79 && head[7] === 0x70) {
    const brand = Buffer.from(head.subarray(8, 12)).toString('ascii');
    if (brand === 'qt  ') return 'mov';
    return 'mp4';
  }
  const mime = headerContentType?.split(';')[0]?.trim().toLowerCase();
  if (mime && mime in extByMime) return extByMime[mime] ?? 'mp4';
  return 'mp4';
}

function decodeDataUrl(url: string): { bytes: Uint8Array; mimeType: string | null } {
  const match = /^data:([^;,]*);base64,([A-Za-z0-9+/=]*)$/.exec(url);
  if (!match) throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的视频地址' });
  const mimeType = match[1]?.trim().toLowerCase() || null;
  return { bytes: new Uint8Array(Buffer.from(match[2] ?? '', 'base64')), mimeType };
}

async function writeAll(handle: FileHandle, chunk: Uint8Array) {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset);
    if (bytesWritten <= 0) throw new Error('Short write');
    offset += bytesWritten;
  }
}

function sanitizeFileName(raw: string, fallbackExt: VideoExt): string {
  const cleaned = raw
    .replace(/[/\\]+/g, ' ')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strip ASCII control characters from suggested file names
    .replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  const base = cleaned || `video.${fallbackExt}`;
  return extname(base) ? base : `${base}.${fallbackExt}`;
}

export interface CachedVideo {
  /** URL path served by the app protocol (`/video/<profileId>/<key>-<bytes>.<ext>`). */
  src: string;
  mimeType: string;
  size: number;
}

export interface VideoCacheUsage {
  bytes: number;
  count: number;
}

export type VideoCacheEvent =
  | { type: 'progress'; received: number; total: number }
  | { type: 'done'; src: string; mimeType: string; size: number };

export interface SaveVideoResult {
  saved: boolean;
  fileName?: string;
}

export interface VideoSaveDialogHost {
  saveFileDialog(options?: {
    title?: string;
    defaultPath?: string;
    filters?: Electron.FileFilter[];
  }): Promise<string | null>;
}

interface LocatedVideo {
  path: string;
  name: string;
  key: string;
  ext: VideoExt;
  mimeType: string;
  size: number;
}

interface ProfileIndex {
  /** File name by cache key. */
  names: Map<string, string>;
  bytes: number;
}

interface ActiveVideoDownload {
  controller: AbortController;
  subscribers: Set<(event: VideoCacheEvent | null, error?: unknown) => void>;
  lastProgress: { received: number; total: number } | null;
  result: CachedVideo | null;
  error: unknown;
  hasError: boolean;
  settled: boolean;
}

/**
 * Per-profile local disk cache for chat videos under `profilesDir/<accountId>/video-cache/`.
 * Streams directly from CDN without going through the proxy session, deduplicates videos by NTv2 content SHA-1
 * (falling back to per-`fileId` SHA-256 for non-NTv2 IDs or mismatched server streams), deduplicates concurrent
 * downloads with reference-counted cancellation, and serves cached files over `/video/<profileId>/<key>-<bytes>.<ext>`.
 */
export class VideoCache {
  private readonly profilesDir: string;
  private readonly downloadsDir: string;
  private readonly window: VideoSaveDialogHost;
  private readonly logger: Logger;
  private readonly controller = new AbortController();
  private readonly indexes = new Map<string, Promise<ProfileIndex>>();
  private readonly importedIndexes = new Map<string, Promise<ProfileIndex>>();
  private readonly inFlight = new Map<string, ActiveVideoDownload>();
  private readonly pruning = new Map<string, Promise<void>>();
  private maxCacheBytes: number;

  constructor(
    profilesDir: string,
    downloadsDir: string,
    window: VideoSaveDialogHost,
    logger: Logger,
    maxCacheBytes = defaultMaxCacheBytes,
  ) {
    this.profilesDir = profilesDir;
    this.downloadsDir = downloadsDir;
    this.window = window;
    this.logger = logger;
    this.maxCacheBytes = Math.max(1024 * 1024, Math.floor(maxCacheBytes));
  }

  /** Updates the per-profile video cache byte limit and schedules pruning for `profileId` when lowered. */
  setMaxCacheBytes(bytes: number, profileId?: string | null) {
    const normalized = Math.max(1024 * 1024, Math.floor(bytes));
    const lowered = normalized < this.maxCacheBytes;
    this.maxCacheBytes = normalized;
    if (lowered && profileId && safeProfile.test(profileId)) {
      this.schedulePrune(profileId);
    }
  }

  /** Waits for any in-flight LRU pruning tasks to finish. */
  async waitForPruning(): Promise<void> {
    if (this.pruning.size === 0) return;
    await Promise.all([...this.pruning.values()].map((task) => task.catch(() => undefined)));
  }

  /** Disk usage of a profile's cached chat videos. Reads no more than the directory listing. */
  async usage(profileId: string): Promise<VideoCacheUsage> {
    const index = await this.indexOf(profileId);
    return { bytes: index.bytes, count: index.names.size };
  }

  /** Disk usage of a profile's archived imported videos (also triggering one-time legacy filename migration). */
  async importedUsage(profileId: string): Promise<VideoCacheUsage> {
    const index = await this.importedIndexOf(profileId);
    return { bytes: index.bytes, count: index.names.size };
  }

  private cacheDirOf(profileId: string): string {
    return join(this.profilesDir, profileId, 'video-cache');
  }

  private importedDirOf(profileId: string): string {
    return join(this.profilesDir, profileId, 'imported-media', 'video');
  }

  private publicUrlOf(profileId: string, name: string): string {
    return `${videoUrlPrefix}/${encodeURIComponent(profileId)}/${name}`;
  }

  private indexOf(profileId: string): Promise<ProfileIndex> {
    let pending = this.indexes.get(profileId);
    if (!pending) {
      pending = this.loadCacheIndex(profileId);
      this.indexes.set(profileId, pending);
    }
    return pending;
  }

  private importedIndexOf(profileId: string): Promise<ProfileIndex> {
    let pending = this.importedIndexes.get(profileId);
    if (!pending) {
      pending = this.loadImportedIndex(profileId);
      this.importedIndexes.set(profileId, pending);
    }
    return pending;
  }

  private async loadCacheIndex(profileId: string): Promise<ProfileIndex> {
    const index: ProfileIndex = { names: new Map(), bytes: 0 };
    const cacheDir = this.cacheDirOf(profileId);
    let listed: string[];
    try {
      listed = await readdir(cacheDir);
    } catch {
      return index;
    }
    const staleFiles: string[] = [];
    for (const name of listed) {
      const parsed = parseCachedVideoName(name);
      if (parsed) {
        const previous = index.names.get(parsed.key);
        if (previous) {
          this.forget(index, parsed.key);
          staleFiles.push(previous);
        }
        index.names.set(parsed.key, name);
        index.bytes += parsed.size;
      } else if (name.startsWith('.tmp-') || legacyCachedVideoFile.test(name)) {
        // Migration introduced after v0.27.0 (2026-12-28): discard legacy `<sha256(fileId)>.<ext>` video cache files
        // alongside crash-left `.tmp-*` files instead of keeping them around as unreferenced orphans.
        staleFiles.push(name);
      }
    }
    if (staleFiles.length > 0) {
      await sweep(staleFiles, (name) => rm(join(cacheDir, name), { force: true }).catch(() => undefined));
    }
    return index;
  }

  private async loadImportedIndex(profileId: string): Promise<ProfileIndex> {
    const index: ProfileIndex = { names: new Map(), bytes: 0 };
    const dir = this.importedDirOf(profileId);
    let listed: string[];
    try {
      listed = await readdir(dir);
    } catch {
      return index;
    }
    const legacyEntries: { name: string; key: string; ext: VideoExt }[] = [];
    const staleTmp: string[] = [];
    for (const name of listed) {
      const parsed = parseCachedVideoName(name);
      if (parsed) {
        const previous = index.names.get(parsed.key);
        if (previous) this.forget(index, parsed.key);
        index.names.set(parsed.key, name);
        index.bytes += parsed.size;
        continue;
      }
      const legacy = legacyCachedVideoFile.exec(name);
      if (legacy?.[1] && legacy[2]) {
        legacyEntries.push({ name, key: legacy[1], ext: legacy[2] as VideoExt });
      } else if (name.startsWith('.tmp-')) {
        staleTmp.push(name);
      }
    }
    if (staleTmp.length > 0) {
      await sweep(staleTmp, (name) => rm(join(dir, name), { force: true }).catch(() => undefined));
    }
    // Migration introduced after v0.27.0 (2026-12-28): rename legacy `<sha256(fileId)>.<ext>` files under
    // `imported-media/video/` to `<sha256(fileId)>-<bytes>.<ext>` in place so offline NTQQ-imported videos remain
    // reachable through the per-`fileId` fallback lookup without re-reading video bytes or preserving the old format.
    if (legacyEntries.length > 0) {
      await sweep(legacyEntries, async ({ name, key, ext }) => {
        const oldPath = join(dir, name);
        if (index.names.has(key)) {
          await rm(oldPath, { force: true }).catch(() => undefined);
          return;
        }
        try {
          const info = await stat(oldPath);
          if (!info.isFile() || info.size <= 0) {
            await rm(oldPath, { force: true }).catch(() => undefined);
            return;
          }
          const migratedName = `${key}-${info.size}.${ext}`;
          await rename(oldPath, join(dir, migratedName));
          index.names.set(key, migratedName);
          index.bytes += info.size;
        } catch (error) {
          this.logger.warn(`Cannot migrate legacy imported video ${name}`, error);
        }
      });
    }
    return index;
  }

  /** Drops the entry of `key` from `index`; removing the underlying file is the caller's responsibility. */
  private forget(index: ProfileIndex, key: string): string | undefined {
    const name = index.names.get(key);
    if (!name) return undefined;
    index.names.delete(key);
    const parsed = parseCachedVideoName(name);
    if (parsed) index.bytes = Math.max(0, index.bytes - parsed.size);
    return name;
  }

  private async lookupInIndex(
    index: ProfileIndex,
    dir: string,
    fileId: string,
    touchMtime: boolean,
  ): Promise<LocatedVideo | null> {
    const primaryKey = ntFileCacheKey(fileId);
    const candidates = primaryKey.length === 40 ? [primaryKey, fileIdFallbackKey(fileId)] : [primaryKey];
    for (const candidateKey of candidates) {
      const name = index.names.get(candidateKey);
      if (!name) continue;
      const parsed = parseCachedVideoName(name);
      if (!parsed) {
        this.forget(index, candidateKey);
        continue;
      }
      const filePath = join(dir, name);
      try {
        const info = await stat(filePath);
        if (!info.isFile() || info.size <= 0) {
          this.forget(index, candidateKey);
          continue;
        }
        if (touchMtime) {
          const now = new Date();
          void utimes(filePath, now, now).catch(() => undefined);
        }
        return {
          path: filePath,
          name,
          key: parsed.key,
          ext: parsed.ext,
          mimeType: mimeByExt[parsed.ext],
          size: info.size,
        };
      } catch {
        // Removed behind the cache's back, e.g. by someone tidying the folder manually.
        this.forget(index, candidateKey);
      }
    }
    return null;
  }

  private async locateCached(profileId: string, fileId: string): Promise<LocatedVideo | null> {
    const index = await this.indexOf(profileId);
    const cached = await this.lookupInIndex(index, this.cacheDirOf(profileId), fileId, true);
    if (cached) return cached;
    const imported = await this.importedIndexOf(profileId);
    return this.lookupInIndex(imported, this.importedDirOf(profileId), fileId, false);
  }

  /**
   * Copies a local historical video file into `profilesDir/<accountId>/imported-media/video/`, outside LRU eviction.
   *
   * When `fileId` carries a 40-hex NTv2 SHA-1 content key, only files whose actual SHA-1 matches are stored under
   * that shared key; non-matching files are scoped to the per-`fileId` SHA-256 key so they cannot poison future
   * messages carrying the same original video.
   */
  async importLocal(accountId: string, fileId: string, srcPath: string): Promise<boolean> {
    const profileId = assertProfileId(accountId);
    const key = ntFileCacheKey(fileId);
    const imported = await this.importedIndexOf(profileId);
    if (imported.names.has(key)) return false;

    const dir = this.importedDirOf(profileId);
    const tmpPath = join(dir, `.tmp-${key}-${randomBytes(4).toString('hex')}`);

    let srcHandle: FileHandle | undefined;
    let dstHandle: FileHandle | undefined;
    try {
      srcHandle = await open(srcPath, 'r');
      const info = await srcHandle.stat();
      if (!info.isFile() || info.size <= 0 || info.size > maxVideoBytes) return false;

      if (key.length === 40) {
        await mkdir(dir, { recursive: true });
        dstHandle = await open(tmpPath, 'wx');
        const sha1 = createHash('sha1');
        const headerProbe = new Uint8Array(64);
        let probeLength = 0;
        let copied = 0;
        const buffer = Buffer.allocUnsafe(copyChunkBytes);
        while (true) {
          const { bytesRead } = await srcHandle.read(buffer, 0, buffer.byteLength, null);
          if (bytesRead <= 0) break;
          copied += bytesRead;
          if (copied > maxVideoBytes) {
            await dstHandle.close().catch(() => undefined);
            dstHandle = undefined;
            await rm(tmpPath, { force: true }).catch(() => undefined);
            return false;
          }
          const slice = buffer.subarray(0, bytesRead);
          if (probeLength < headerProbe.byteLength) {
            const take = Math.min(headerProbe.byteLength - probeLength, slice.byteLength);
            headerProbe.set(slice.subarray(0, take), probeLength);
            probeLength += take;
          }
          sha1.update(slice);
          await writeAll(dstHandle, slice);
        }
        await dstHandle.close();
        dstHandle = undefined;
        await srcHandle.close();
        srcHandle = undefined;

        if (copied <= 0) {
          await rm(tmpPath, { force: true }).catch(() => undefined);
          return false;
        }
        const actualSha1 = sha1.digest('hex');
        const storageKey = actualSha1 === key ? key : fileIdFallbackKey(fileId);
        if (imported.names.has(storageKey)) {
          await rm(tmpPath, { force: true }).catch(() => undefined);
          return false;
        }
        const ext = sniffVideoExt(headerProbe.subarray(0, probeLength));
        const finalName = `${storageKey}-${copied}.${ext}`;
        await rename(tmpPath, join(dir, finalName));
        imported.names.set(storageKey, finalName);
        imported.bytes += copied;
        return true;
      }

      const head = Buffer.allocUnsafe(Math.min(64, info.size));
      const { bytesRead } = await srcHandle.read(head, 0, head.byteLength, 0);
      const ext = sniffVideoExt(head.subarray(0, bytesRead));
      await srcHandle.close();
      srcHandle = undefined;

      await mkdir(dir, { recursive: true });
      await copyFile(srcPath, tmpPath);
      const finalName = `${key}-${info.size}.${ext}`;
      await rename(tmpPath, join(dir, finalName));
      imported.names.set(key, finalName);
      imported.bytes += info.size;
      return true;
    } catch {
      await dstHandle?.close().catch(() => undefined);
      await srcHandle?.close().catch(() => undefined);
      await rm(tmpPath, { force: true }).catch(() => undefined);
      return false;
    } finally {
      await dstHandle?.close().catch(() => undefined);
      await srcHandle?.close().catch(() => undefined);
    }
  }

  /** Removes all archived imported video files for `accountId`. */
  async clearImported(accountId: string): Promise<void> {
    const profileId = assertProfileId(accountId);
    const imported = await this.importedIndexOf(profileId);
    const names = [...imported.names.values()];
    imported.names.clear();
    imported.bytes = 0;
    const dir = this.importedDirOf(profileId);
    await sweep(names, (name) => rm(join(dir, name), { force: true }).catch(() => undefined));
  }

  /** Returns the `/video/` descriptor if this `fileId` is already cached on disk, or null on cache miss. */
  async getCached(accountId: string, fileId: string): Promise<CachedVideo | null> {
    const profileId = assertProfileId(accountId);
    const located = await this.locateCached(profileId, fileId);
    if (!located) return null;
    return {
      src: this.publicUrlOf(profileId, located.name),
      mimeType: located.mimeType,
      size: located.size,
    };
  }

  /** Streams a video into the per-profile cache, emitting throttled byte progress and finally the `/video/` URL. */
  async *cache(accountId: string, fileId: string, url: string, signal?: AbortSignal): AsyncGenerator<VideoCacheEvent> {
    if (signal?.aborted) return;
    const profileId = assertProfileId(accountId);
    const cached = await this.getCached(profileId, fileId);
    if (cached) {
      yield { type: 'done', ...cached };
      return;
    }

    // Coalesce concurrent downloads sharing the same content SHA-1 key across duplicate messages.
    const key = `${profileId}\0${ntFileCacheKey(fileId)}`;
    let active = this.inFlight.get(key);
    if (!active) {
      active = {
        controller: new AbortController(),
        subscribers: new Set(),
        lastProgress: null,
        result: null,
        error: undefined,
        hasError: false,
        settled: false,
      };
      this.inFlight.set(key, active);
      void this.runDownload(key, profileId, fileId, url, active);
    }

    const queue: VideoCacheEvent[] = [];
    let wake: (() => void) | undefined;
    let done = false;
    let failure: unknown;
    let hasFailure = false;

    const notify = () => {
      wake?.();
      wake = undefined;
    };

    const subscriber = (event: VideoCacheEvent | null, error?: unknown) => {
      if (error !== undefined) {
        failure = error;
        hasFailure = true;
        done = true;
        notify();
        return;
      }
      if (event === null) {
        done = true;
        notify();
        return;
      }
      if (event.type === 'progress') {
        const tail = queue.at(-1);
        if (tail?.type === 'progress') {
          tail.received = event.received;
          tail.total = event.total;
        } else {
          queue.push(event);
        }
      } else {
        queue.push(event);
        done = true;
      }
      notify();
    };

    active.subscribers.add(subscriber);
    if (active.lastProgress && !active.settled) {
      queue.push({ type: 'progress', ...active.lastProgress });
    }
    if (active.settled) {
      if (active.hasError) {
        failure = active.error;
        hasFailure = true;
        done = true;
      } else if (active.result) {
        queue.push({ type: 'done', ...active.result });
        done = true;
      } else {
        done = true;
      }
    }

    const onAbort = () => notify();
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      while (!signal?.aborted) {
        if (queue.length > 0) {
          const next = queue.shift();
          if (next) yield next;
          continue;
        }
        if (done) break;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      }
      if (!signal?.aborted && hasFailure) throw failure;
    } finally {
      signal?.removeEventListener('abort', onAbort);
      active.subscribers.delete(subscriber);
      // Abort the underlying download only when every interested caller has gone away.
      if (active.subscribers.size === 0 && !active.settled) {
        active.controller.abort();
      }
    }
  }

  /** Opens an already-cached video in the operating system's default media player. */
  async openExternal(accountId: string, fileId: string): Promise<void> {
    const profileId = assertProfileId(accountId);
    const located = await this.locateCached(profileId, fileId);
    if (!located) {
      throw new TRPCError({ code: 'NOT_FOUND', message: '视频尚未缓存，请稍后重试' });
    }
    const errorMessage = await shell.openPath(located.path);
    if (errorMessage) {
      this.logger.warn(`Cannot open cached video ${fileId} externally: ${errorMessage}`);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '无法调用系统播放器打开视频' });
    }
  }

  /** Prompts for a destination path via native save dialog and copies the cached video there. */
  async saveAs(accountId: string, fileId: string, suggestedName?: string): Promise<SaveVideoResult> {
    const profileId = assertProfileId(accountId);
    const located = await this.locateCached(profileId, fileId);
    if (!located) {
      throw new TRPCError({ code: 'NOT_FOUND', message: '视频尚未缓存，请稍后重试' });
    }
    const defaultName = sanitizeFileName(
      suggestedName ?? `video-${located.key.slice(0, 8)}.${located.ext}`,
      located.ext,
    );
    const destination = await this.window.saveFileDialog({
      title: '保存视频',
      defaultPath: join(this.downloadsDir, defaultName),
      filters: [{ name: '视频文件', extensions: [located.ext] }],
    });
    if (!destination) return { saved: false };
    try {
      await copyFile(located.path, destination);
    } catch (error) {
      this.logger.warn(`Cannot save video ${fileId} to ${destination}`, error);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '保存视频失败' });
    }
    return { saved: true, fileName: basename(destination) };
  }

  /** Removes all cached chat video files for `accountId` without interrupting active temp writes. */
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
    for (const active of this.inFlight.values()) active.controller.abort();
    this.inFlight.clear();
  }

  private emitProgress(active: ActiveVideoDownload, received: number, total: number) {
    active.lastProgress = { received, total };
    for (const subscriber of active.subscribers) {
      subscriber({ type: 'progress', received, total });
    }
  }

  private resolveStorageKey(fileId: string, actualSha1: string): string {
    const key = ntFileCacheKey(fileId);
    if (key.length === 40 && actualSha1 !== key) {
      this.logger.warn('Fetched video SHA-1 does not match its NTv2 fileId; scoping cache entry to fileId');
      return fileIdFallbackKey(fileId);
    }
    return key;
  }

  private async commitCachedFile(
    profileId: string,
    storageKey: string,
    finalName: string,
    size: number,
    ext: VideoExt,
    tmpPath: string,
  ): Promise<CachedVideo> {
    const cacheDir = this.cacheDirOf(profileId);
    const index = await this.indexOf(profileId);
    await rename(tmpPath, join(cacheDir, finalName));
    const previousName = this.forget(index, storageKey);
    if (previousName && previousName !== finalName) {
      void rm(join(cacheDir, previousName), { force: true }).catch(() => undefined);
    }
    index.names.set(storageKey, finalName);
    index.bytes += size;
    if (index.bytes > this.maxCacheBytes) this.schedulePrune(profileId);
    return {
      src: this.publicUrlOf(profileId, finalName),
      mimeType: mimeByExt[ext],
      size,
    };
  }

  private async runDownload(key: string, profileId: string, fileId: string, url: string, active: ActiveVideoDownload) {
    const combinedSignal = AbortSignal.any([this.controller.signal, active.controller.signal]);
    try {
      const result = url.startsWith('data:')
        ? await this.persistDataUrl(profileId, fileId, url, active, combinedSignal)
        : await this.downloadRemote(profileId, fileId, url, active, combinedSignal);
      active.result = result;
      active.settled = true;
      for (const subscriber of active.subscribers) {
        subscriber({ type: 'done', ...result });
      }
    } catch (error) {
      active.error = error;
      active.hasError = true;
      active.settled = true;
      for (const subscriber of active.subscribers) {
        subscriber(null, error);
      }
    } finally {
      if (this.inFlight.get(key) === active) this.inFlight.delete(key);
    }
  }

  private async persistDataUrl(
    profileId: string,
    fileId: string,
    url: string,
    active: ActiveVideoDownload,
    signal: AbortSignal,
  ): Promise<CachedVideo> {
    if (signal.aborted) throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载已取消' });
    const { bytes, mimeType } = decodeDataUrl(url);
    if (bytes.byteLength === 0 || bytes.byteLength > maxVideoBytes) {
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频文件大小异常' });
    }
    this.emitProgress(active, bytes.byteLength, bytes.byteLength);
    const ext = sniffVideoExt(bytes, mimeType);
    const actualSha1 = createHash('sha1').update(bytes).digest('hex');
    const storageKey = this.resolveStorageKey(fileId, actualSha1);
    const finalName = `${storageKey}-${bytes.byteLength}.${ext}`;
    const cacheDir = this.cacheDirOf(profileId);
    await this.indexOf(profileId);
    const tmpPath = join(cacheDir, `.tmp-${storageKey}-${randomBytes(4).toString('hex')}`);
    let handle: FileHandle | undefined;
    try {
      await mkdir(cacheDir, { recursive: true });
      handle = await open(tmpPath, 'wx');
      await writeAll(handle, bytes);
      await handle.close();
      handle = undefined;
      return await this.commitCachedFile(profileId, storageKey, finalName, bytes.byteLength, ext, tmpPath);
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await rm(tmpPath, { force: true }).catch(() => undefined);
      this.logger.warn(`Cannot persist video ${fileId} to disk cache`, error);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '无法保存视频缓存' });
    }
  }

  private async downloadRemote(
    profileId: string,
    fileId: string,
    url: string,
    active: ActiveVideoDownload,
    signal: AbortSignal,
  ): Promise<CachedVideo> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '无法获取视频，可能已过期' });
    }
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) {
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '无法获取视频，可能已过期' });
    }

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
    const fetchSignal = AbortSignal.any([signal, timeoutController.signal]);

    const preferredKey = ntFileCacheKey(fileId);
    const cacheDir = this.cacheDirOf(profileId);
    await this.indexOf(profileId);
    const tmpPath = join(cacheDir, `.tmp-${preferredKey}-${randomBytes(4).toString('hex')}`);
    let handle: FileHandle | undefined;

    try {
      let response: Response;
      armTimeout();
      try {
        response = await fetch(parsed.href, { signal: fetchSignal });
      } catch (error) {
        if (signal.aborted) throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载已取消' });
        if (timedOut) {
          this.logger.warn(`Video ${fileId} download timed out while waiting for headers`);
          throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载超时，请重试' });
        }
        this.logger.warn(`Cannot download video ${fileId}`, error);
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载失败，请检查网络连接' });
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载失败，视频可能已过期' });
      }

      const compressed = response.headers.has('content-encoding');
      const headerLength = compressed ? Number.NaN : Number(response.headers.get('content-length'));
      const total = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : 0;
      if (total > maxVideoBytes) {
        await response.body?.cancel().catch(() => undefined);
        throw new TRPCError({ code: 'BAD_REQUEST', message: '视频文件过大，暂不支持预览' });
      }

      await mkdir(cacheDir, { recursive: true });
      handle = await open(tmpPath, 'wx');

      const sha1 = createHash('sha1');
      const headerProbe = new Uint8Array(64);
      let probeLength = 0;
      let received = 0;

      if (!response.body) {
        let buffer: ArrayBuffer;
        armTimeout();
        try {
          buffer = await response.arrayBuffer();
        } catch (error) {
          if (signal.aborted) throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载已取消' });
          if (timedOut) throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载超时，请重试' });
          this.logger.warn(`Cannot read video ${fileId} response body`, error);
          throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载失败，请重试' });
        } finally {
          clearTimeout(timer);
        }
        const bytes = new Uint8Array(buffer);
        if (bytes.byteLength === 0 || bytes.byteLength > maxVideoBytes) {
          throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频文件大小异常' });
        }
        probeLength = Math.min(headerProbe.byteLength, bytes.byteLength);
        headerProbe.set(bytes.subarray(0, probeLength), 0);
        sha1.update(bytes);
        await writeAll(handle, bytes);
        received = bytes.byteLength;
        this.emitProgress(active, received, total || received);
      } else {
        let lastEmitted = Date.now();
        if (total > 0) this.emitProgress(active, 0, total);
        const reader = response.body.getReader();
        try {
          while (true) {
            let read: ReadableStreamReadResult<Uint8Array>;
            armTimeout();
            try {
              read = await reader.read();
            } catch (error) {
              if (signal.aborted) throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载已取消' });
              if (timedOut) {
                this.logger.warn(`Video ${fileId} download timed out after ${received} bytes`);
                throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载超时，请重试' });
              }
              this.logger.warn(`Cannot read video ${fileId} stream`, error);
              throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载失败，请重试' });
            } finally {
              clearTimeout(timer);
            }
            if (read.done) break;
            const chunk = read.value;
            if (chunk.byteLength === 0) continue;
            received += chunk.byteLength;
            if (received > maxVideoBytes) {
              await reader.cancel().catch(() => undefined);
              throw new TRPCError({ code: 'BAD_REQUEST', message: '视频文件过大，暂不支持预览' });
            }
            if (probeLength < headerProbe.byteLength) {
              const take = Math.min(headerProbe.byteLength - probeLength, chunk.byteLength);
              headerProbe.set(chunk.subarray(0, take), probeLength);
              probeLength += take;
            }
            sha1.update(chunk);
            await writeAll(handle, chunk);
            const now = Date.now();
            if (now - lastEmitted >= progressIntervalMs) {
              lastEmitted = now;
              this.emitProgress(active, received, total);
            }
          }
        } finally {
          reader.releaseLock();
        }
      }

      if (signal.aborted) throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载已取消' });
      if (received === 0) throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频文件为空，可能已过期' });

      await handle.close();
      handle = undefined;

      const ext = sniffVideoExt(headerProbe.subarray(0, probeLength), response.headers.get('content-type'));
      const storageKey = this.resolveStorageKey(fileId, sha1.digest('hex'));
      const finalName = `${storageKey}-${received}.${ext}`;
      return await this.commitCachedFile(profileId, storageKey, finalName, received, ext, tmpPath);
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await rm(tmpPath, { force: true }).catch(() => undefined);
      if (error instanceof TRPCError) throw error;
      this.logger.warn(`Cannot persist video ${fileId} to disk cache`, error);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '无法保存视频缓存' });
    } finally {
      clearTimeout(timer);
    }
  }

  private schedulePrune(profileId: string) {
    if (this.pruning.has(profileId)) return;
    const task = this.prune(profileId)
      .catch((error: unknown) => this.logger.warn('Cannot prune video cache', error))
      .finally(() => {
        this.pruning.delete(profileId);
      });
    this.pruning.set(profileId, task);
  }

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
