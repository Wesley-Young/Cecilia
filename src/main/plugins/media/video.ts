import type { Logger } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';
import { shell } from 'electron';

import { fileIdFallbackKey, ntFileCacheKey } from './cache-key.ts';

import { createHash, randomBytes } from 'node:crypto';
import { copyFile, type FileHandle, mkdir, open, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

const videoUrlPrefix = '/video';
const videoStreamUrlPrefix = '/video-stream';
const safeProfile = /^(mock|uin-[1-9]\d{4,10})$/;
const progressIntervalMs = 80;
/** Idle timeout waiting for response headers or the next incoming stream chunk, in ms. */
const fetchTimeoutMs = 30_000;
const maxVideoBytes = 512 * 1024 * 1024;
const defaultMaxCacheBytes = 1024 * 1024 * 1024;
const pruneTargetRatio = 0.8;
const sweepBatchSize = 64;
const copyChunkBytes = 256 * 1024;
const streamChunkBytes = 256 * 1024;
/** Maximum read-ahead gap that waits on the sequential `.tmp` download instead of opening a separate CDN Range fetch. */
const streamSeekPassthroughThreshold = 1024 * 1024;
/** When a viewer closes mid-download, finish caching in the background if at most this many bytes remain. */
const backgroundFinishRemainingBytes = 16 * 1024 * 1024;
/** Cap on concurrent detached downloads allowed to finish caching in the background. */
const maxBackgroundFinishers = 2;
/** Grace period keeping a released stream token valid for stray browser Range requests during modal close. */
const releasedSessionGraceMs = 5_000;
/** Handoff grace window when `prepareStream` falls back to `cacheVideo` so the same download is reused. */
const downloadHandoffGraceMs = 5_000;

const qzoneUserAgent =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export type VideoRefererKind = 'qzone';

const nonPlayableContentTypes = new Set([
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'audio/mpegurl',
  'application/dash+xml',
]);

function buildFetchHeaders(referer?: VideoRefererKind, range?: string): Record<string, string> | undefined {
  const headers: Record<string, string> = {};
  if (referer === 'qzone') {
    headers.referer = 'https://user.qzone.qq.com/';
    headers['user-agent'] = qzoneUserAgent;
  }
  if (range) headers.range = range;
  return Object.keys(headers).length > 0 ? headers : undefined;
}

function assertPlayableResponseType(contentType: string | null): void {
  const mime = contentType?.split(';')[0]?.trim().toLowerCase();
  if (!mime) return;
  if (nonPlayableContentTypes.has(mime)) {
    throw new TRPCError({ code: 'BAD_GATEWAY', message: '暂不支持直接播放该流媒体格式，请在浏览器打开' });
  }
  if (
    mime.startsWith('text/') ||
    mime.startsWith('image/') ||
    mime === 'application/json' ||
    mime === 'application/xhtml+xml' ||
    mime === 'application/xml'
  ) {
    throw new TRPCError({ code: 'BAD_GATEWAY', message: '该链接不是可播放的视频文件，请在浏览器打开' });
  }
}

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

export type PreparedVideoStream =
  | ({ mode: 'cached' } & CachedVideo)
  | {
      mode: 'stream';
      /** Opaque 32-hex session token served under `/video-stream/<token>`. */
      token: string;
      src: string;
      mimeType: string;
      size: number;
    }
  | {
      /** Upstream lacks a usable `Content-Length` (or is compressed); caller should subscribe to `cacheVideo`. */
      mode: 'download';
    };

export interface VideoStreamHandle {
  readonly mimeType: string;
  readonly size: number;
  /** Opens a byte stream covering the closed range `[start, end]`, or null if the session is no longer readable. */
  openRange(start: number, end: number, signal?: AbortSignal): Promise<ReadableStream<Uint8Array> | null>;
}

export interface VideoCacheUsage {
  bytes: number;
  count: number;
}

export type VideoCacheEvent =
  | { type: 'progress'; received: number; total: number }
  | { type: 'done'; src: string; mimeType: string; size: number };

export type VideoSaveDirectEvent =
  | { type: 'progress'; received: number; total: number }
  | { type: 'done'; saved: boolean; fileName?: string };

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

interface TmpReader {
  /** Closes any open read handle on `tmpPath` after awaiting an in-flight read (required before rename on Windows). */
  detach(): Promise<void>;
}

interface ProgressiveDownload {
  remoteUrl: string;
  referer?: VideoRefererKind | undefined;
  tmpPath: string;
  total: number;
  mimeType: string;
  /** Contiguous bytes already written to `tmpPath` from offset 0. */
  written: number;
  /** True once the sequential writer has written all bytes and closed its file handle. */
  writeComplete: boolean;
  /** True once the sequential download failed or was aborted before completing. */
  failed: boolean;
  /** Set while renaming `tmpPath` to the committed cache path on Windows so new readers wait briefly. */
  commitPromise: Promise<void> | null;
  /** Final committed path inside `video-cache/` once `rename` completes. */
  committedPath: string | null;
  tmpReaders: Set<TmpReader>;
  waiters: Set<() => void>;
}

interface PassthroughVideoInfo {
  remoteUrl: string;
  referer?: VideoRefererKind | undefined;
  total: number;
  mimeType: string;
}

interface VideoStreamSession {
  token: string;
  profileId: string;
  active: ActiveVideoDownload | null;
  /** Set for videos exceeding the local cache limit that stream directly via CDN Range passthrough without caching. */
  passthroughUrl: string | null;
  passthroughReferer?: VideoRefererKind | undefined;
  committedPath: string | null;
  mimeType: string;
  size: number;
  activeReaders: number;
  released: boolean;
  expireTimer: ReturnType<typeof setTimeout> | undefined;
}

interface ActiveVideoDownload {
  profileId: string;
  controller: AbortController;
  subscribers: Set<(event: VideoCacheEvent | null, error?: unknown) => void>;
  streamSessions: Set<VideoStreamSession>;
  /** Temporary hold while `prepareStream` is awaiting headers + initial probe bytes. */
  preparingCount: number;
  /** Short grace timer keeping the download alive during `prepareStream` -> `cacheVideo` handoff. */
  handoffTimer: ReturnType<typeof setTimeout> | undefined;
  /** True when the viewer closed with few bytes remaining and this download is finishing in the background. */
  backgroundFinishing: boolean;
  lastProgress: { received: number; total: number } | null;
  result: CachedVideo | null;
  error: unknown;
  hasError: boolean;
  settled: boolean;
  progressive: ProgressiveDownload | null;
  /** Populated when an oversized video switches to passthrough-only streaming instead of writing to `video-cache/`. */
  passthroughOnly: PassthroughVideoInfo | null;
  streamReady: Promise<void>;
  resolveStreamReady: () => void;
}

/**
 * Per-profile local disk cache for chat videos under `profilesDir/<accountId>/video-cache/`.
 * Streams directly from CDN without going through the proxy session, supports progressive playback with on-demand
 * CDN Range passthrough while writing sequentially to disk, deduplicates videos by NTv2 content SHA-1 (falling back
 * to per-`fileId` SHA-256 for non-NTv2 IDs or mismatched server streams), deduplicates concurrent downloads with
 * reference-counted cancellation, and serves files over `/video/...` and `/video-stream/...`.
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
  private readonly streamSessions = new Map<string, VideoStreamSession>();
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

  private maxCacheableBytes(): number {
    return Math.min(maxVideoBytes, this.maxCacheBytes);
  }

  private getOrStartDownload(
    profileId: string,
    fileId: string,
    url: string,
    referer?: VideoRefererKind,
  ): ActiveVideoDownload {
    // Coalesce concurrent downloads sharing the same content SHA-1 key across duplicate messages.
    const key = `${profileId}\0${ntFileCacheKey(fileId)}`;
    let active = this.inFlight.get(key);
    if (!active) {
      const { promise: streamReady, resolve: resolveStreamReady } = Promise.withResolvers<void>();
      active = {
        profileId,
        controller: new AbortController(),
        subscribers: new Set(),
        streamSessions: new Set(),
        preparingCount: 0,
        handoffTimer: undefined,
        backgroundFinishing: false,
        lastProgress: null,
        result: null,
        error: undefined,
        hasError: false,
        settled: false,
        progressive: null,
        passthroughOnly: null,
        streamReady,
        resolveStreamReady,
      };
      this.inFlight.set(key, active);
      void this.runDownload(key, profileId, fileId, url, active, referer);
    }
    return active;
  }

  private clearHandoffTimer(active: ActiveVideoDownload) {
    if (active.handoffTimer !== undefined) {
      clearTimeout(active.handoffTimer);
      active.handoffTimer = undefined;
    }
  }

  private countBackgroundFinishers(): number {
    let count = 0;
    for (const active of this.inFlight.values()) {
      if (active.backgroundFinishing && !active.settled) count += 1;
    }
    return count;
  }

  private evaluateDownloadLifecycle(active: ActiveVideoDownload) {
    if (active.settled) return;
    if (
      active.subscribers.size > 0 ||
      active.streamSessions.size > 0 ||
      active.preparingCount > 0 ||
      active.handoffTimer !== undefined
    ) {
      active.backgroundFinishing = false;
      return;
    }
    const progressive = active.progressive;
    if (progressive && progressive.total > 0) {
      const remaining = progressive.total - progressive.written;
      if (remaining <= backgroundFinishRemainingBytes && this.countBackgroundFinishers() < maxBackgroundFinishers) {
        active.backgroundFinishing = true;
        return;
      }
    }
    active.controller.abort();
  }

  private scheduleSessionCleanup(session: VideoStreamSession) {
    if (!session.released) return;
    if (session.expireTimer !== undefined) {
      clearTimeout(session.expireTimer);
      session.expireTimer = undefined;
    }
    if (session.activeReaders > 0) return;
    session.expireTimer = setTimeout(() => {
      session.expireTimer = undefined;
      if (session.released && session.activeReaders === 0) {
        this.streamSessions.delete(session.token);
      }
    }, releasedSessionGraceMs);
  }

  /**
   * Prepares progressive playback for a video: returns the cached `/video/` descriptor on cache hit, or starts a
   * sequential cache download and returns a `/video-stream/<token>` descriptor as soon as headers and initial bytes
   * arrive so playback can begin immediately while the file caches to disk.
   */
  async prepareStream(
    accountId: string,
    fileId: string,
    url: string,
    signal?: AbortSignal,
    referer?: VideoRefererKind,
  ): Promise<PreparedVideoStream> {
    if (signal?.aborted) throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载已取消' });
    const profileId = assertProfileId(accountId);
    const cached = await this.getCached(profileId, fileId);
    if (cached) return { mode: 'cached', ...cached };
    if (signal?.aborted) throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载已取消' });

    const active = this.getOrStartDownload(profileId, fileId, url, referer);
    this.clearHandoffTimer(active);
    active.preparingCount += 1;
    active.backgroundFinishing = false;

    try {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载已取消' }));
          return;
        }
        let done = false;
        const onAbort = () => {
          if (done) return;
          done = true;
          reject(new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载已取消' }));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        void active.streamReady.then(() => {
          if (done) return;
          done = true;
          signal?.removeEventListener('abort', onAbort);
          resolve();
        });
      });

      if (signal?.aborted) throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载已取消' });
      if (active.passthroughOnly) {
        const passthrough = active.passthroughOnly;
        const token = randomBytes(16).toString('hex');
        const session: VideoStreamSession = {
          token,
          profileId,
          active: null,
          passthroughUrl: passthrough.remoteUrl,
          passthroughReferer: passthrough.referer,
          committedPath: null,
          mimeType: passthrough.mimeType,
          size: passthrough.total,
          activeReaders: 0,
          released: false,
          expireTimer: undefined,
        };
        this.streamSessions.set(token, session);
        return {
          mode: 'stream',
          token,
          src: `${videoStreamUrlPrefix}/${token}`,
          mimeType: passthrough.mimeType,
          size: passthrough.total,
        };
      }
      if (active.hasError) throw active.error;
      if (active.result) return { mode: 'cached', ...active.result };

      const progressive = active.progressive;
      if (!progressive || progressive.total <= 0) {
        // Keep the download alive briefly so the caller's `cacheVideo` subscription reuses it from byte 0.
        this.clearHandoffTimer(active);
        active.handoffTimer = setTimeout(() => {
          active.handoffTimer = undefined;
          this.evaluateDownloadLifecycle(active);
        }, downloadHandoffGraceMs);
        return { mode: 'download' };
      }

      const token = randomBytes(16).toString('hex');
      const session: VideoStreamSession = {
        token,
        profileId,
        active,
        passthroughUrl: null,
        committedPath: progressive.committedPath,
        mimeType: progressive.mimeType,
        size: progressive.total,
        activeReaders: 0,
        released: false,
        expireTimer: undefined,
      };
      this.streamSessions.set(token, session);
      active.streamSessions.add(session);
      return {
        mode: 'stream',
        token,
        src: `${videoStreamUrlPrefix}/${token}`,
        mimeType: progressive.mimeType,
        size: progressive.total,
      };
    } finally {
      active.preparingCount -= 1;
      this.evaluateDownloadLifecycle(active);
    }
  }

  /** Releases a viewer's progressive stream session, aborting large unfinished downloads or letting small ones finish. */
  releaseStream(token: string): void {
    const session = this.streamSessions.get(token);
    if (!session || session.released) return;
    session.released = true;
    const active = session.active;
    if (active) {
      active.streamSessions.delete(session);
      this.evaluateDownloadLifecycle(active);
    }
    this.scheduleSessionCleanup(session);
  }

  /** Resolves an active progressive stream session for the `/video-stream/<token>` protocol handler. */
  getStreamHandle(token: string): VideoStreamHandle | null {
    const session = this.streamSessions.get(token);
    if (!session) return null;
    return {
      mimeType: session.mimeType,
      size: session.size,
      openRange: (start, end, signal) => this.openSessionRange(session, start, end, signal),
    };
  }

  private async openSessionRange(
    session: VideoStreamSession,
    start: number,
    end: number,
    signal?: AbortSignal,
  ): Promise<ReadableStream<Uint8Array> | null> {
    if (signal?.aborted) return null;
    const onReaderStart = () => {
      session.activeReaders += 1;
      if (session.expireTimer !== undefined) {
        clearTimeout(session.expireTimer);
        session.expireTimer = undefined;
      }
    };
    const onReaderEnd = () => {
      session.activeReaders = Math.max(0, session.activeReaders - 1);
      if (session.released && session.activeReaders === 0) {
        this.scheduleSessionCleanup(session);
      }
    };

    if (session.committedPath) {
      return this.openCommittedRange(session.committedPath, start, end, signal, onReaderStart, onReaderEnd);
    }

    if (session.passthroughUrl) {
      return this.openPassthroughRange(
        session.passthroughUrl,
        session.size,
        start,
        end,
        signal,
        onReaderStart,
        onReaderEnd,
        session.passthroughReferer,
      );
    }

    const active = session.active;
    const progressive = active?.progressive;
    if (!active || !progressive) return null;

    if (progressive.commitPromise) {
      await progressive.commitPromise;
    }
    if (signal?.aborted) return null;

    if (progressive.committedPath) {
      return this.openCommittedRange(progressive.committedPath, start, end, signal, onReaderStart, onReaderEnd);
    }

    // If the browser jumps far ahead of the sequential download (e.g. `moov` at EOF or manual scrub), proxy that
    // specific byte range directly from CDN while the sequential download continues filling the local cache.
    if (
      !progressive.writeComplete &&
      !progressive.failed &&
      start > progressive.written + streamSeekPassthroughThreshold
    ) {
      const passthrough = await this.openPassthroughRange(
        progressive.remoteUrl,
        progressive.total,
        start,
        end,
        signal,
        onReaderStart,
        onReaderEnd,
        progressive.referer,
      );
      if (passthrough) return passthrough;
      if (signal?.aborted) return null;
    }

    if (progressive.committedPath) {
      return this.openCommittedRange(progressive.committedPath, start, end, signal, onReaderStart, onReaderEnd);
    }
    if (progressive.failed && start >= progressive.written) return null;

    return this.openProgressiveTmpRange(active, progressive, start, end, signal, onReaderStart, onReaderEnd);
  }

  private async openCommittedRange(
    filePath: string,
    start: number,
    end: number,
    signal: AbortSignal | undefined,
    onStart: () => void,
    onEnd: () => void,
  ): Promise<ReadableStream<Uint8Array> | null> {
    let handle: FileHandle;
    try {
      handle = await open(filePath, 'r');
    } catch {
      return null;
    }
    onStart();
    let activeHandle: FileHandle | undefined = handle;
    let position = start;
    let finished = false;
    const close = () => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener('abort', onAbort);
      const current = activeHandle;
      activeHandle = undefined;
      if (current) void current.close().catch(() => undefined);
      onEnd();
    };
    const onAbort = () => close();
    signal?.addEventListener('abort', onAbort, { once: true });

    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (!activeHandle || signal?.aborted) {
          close();
          controller.close();
          return;
        }
        const remaining = end - position + 1;
        if (remaining <= 0) {
          close();
          controller.close();
          return;
        }
        const toRead = Math.min(streamChunkBytes, remaining);
        const buffer = Buffer.allocUnsafe(toRead);
        try {
          const { bytesRead } = await activeHandle.read(buffer, 0, toRead, position);
          if (bytesRead <= 0) {
            close();
            controller.close();
            return;
          }
          position += bytesRead;
          controller.enqueue(new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead));
          if (position > end) {
            close();
            controller.close();
          }
        } catch (error) {
          close();
          controller.error(error);
        }
      },
      cancel() {
        close();
      },
    });
  }

  private async openPassthroughRange(
    remoteUrl: string,
    total: number,
    start: number,
    end: number,
    signal: AbortSignal | undefined,
    onStart: () => void,
    onEnd: () => void,
    referer?: VideoRefererKind,
  ): Promise<ReadableStream<Uint8Array> | null> {
    const timeoutController = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armTimeout = () => {
      clearTimeout(timer);
      timer = setTimeout(() => timeoutController.abort(), fetchTimeoutMs);
    };
    const combinedSignal = signal
      ? AbortSignal.any([this.controller.signal, signal, timeoutController.signal])
      : AbortSignal.any([this.controller.signal, timeoutController.signal]);

    let response: Response;
    armTimeout();
    try {
      const headers = buildFetchHeaders(referer, `bytes=${start}-${end}`);
      response = await fetch(remoteUrl, {
        ...(headers ? { headers } : {}),
        signal: combinedSignal,
      });
    } catch {
      clearTimeout(timer);
      return null;
    } finally {
      clearTimeout(timer);
    }

    const contentRange = response.headers.get('content-range');
    const rangeMatch = contentRange ? /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(contentRange.trim()) : null;
    const respStart = rangeMatch?.[1] !== undefined ? Number(rangeMatch[1]) : Number.NaN;
    const respTotal = rangeMatch?.[3] && rangeMatch[3] !== '*' ? Number(rangeMatch[3]) : null;
    const validPartial = response.status === 206 && respStart === start && (respTotal === null || respTotal === total);
    const validStartFull = response.status === 200 && start === 0;
    if (!response.body || (!validPartial && !validStartFull)) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }

    const reader = response.body.getReader();
    let remaining = end - start + 1;
    let finished = false;
    onStart();

    const finish = (cancelReader: boolean) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (cancelReader) void reader.cancel().catch(() => undefined);
      try {
        reader.releaseLock();
      } catch {
        // Ignore if already released.
      }
      onEnd();
    };

    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        while (!finished) {
          if (remaining <= 0) {
            finish(true);
            controller.close();
            return;
          }
          armTimeout();
          try {
            const read = await reader.read();
            clearTimeout(timer);
            if (read.done) {
              finish(false);
              controller.close();
              return;
            }
            const chunk = read.value;
            if (chunk.byteLength === 0) continue;
            if (chunk.byteLength >= remaining) {
              const slice = chunk.byteLength === remaining ? chunk : chunk.subarray(0, remaining);
              remaining = 0;
              controller.enqueue(slice);
              finish(true);
              controller.close();
              return;
            }
            remaining -= chunk.byteLength;
            controller.enqueue(chunk);
            return;
          } catch (error) {
            clearTimeout(timer);
            finish(true);
            if (signal?.aborted) {
              controller.close();
            } else {
              controller.error(error);
            }
            return;
          }
        }
        controller.close();
      },
      cancel() {
        finish(true);
      },
    });
  }

  private openProgressiveTmpRange(
    active: ActiveVideoDownload,
    progressive: ProgressiveDownload,
    start: number,
    end: number,
    signal: AbortSignal | undefined,
    onStart: () => void,
    onEnd: () => void,
  ): ReadableStream<Uint8Array> {
    onStart();
    let handle: FileHandle | undefined;
    let handlePath: string | undefined;
    let position = start;
    let closed = false;
    let pendingIo: Promise<unknown> | undefined;
    let detaching: Promise<void> | undefined;
    let wakeWaiter: (() => void) | undefined;

    const notifyWaiter = () => {
      const wake = wakeWaiter;
      wakeWaiter = undefined;
      wake?.();
    };

    const closeHandle = async () => {
      const current = handle;
      handle = undefined;
      handlePath = undefined;
      if (current) await current.close().catch(() => undefined);
    };

    const reader: TmpReader = {
      detach: () => {
        if (detaching) return detaching;
        detaching = (async () => {
          if (pendingIo) await pendingIo.catch(() => undefined);
          await closeHandle();
        })();
        return detaching;
      },
    };
    progressive.tmpReaders.add(reader);

    const cleanup = () => {
      if (closed) return;
      closed = true;
      signal?.removeEventListener('abort', onAbort);
      progressive.waiters.delete(notifyWaiter);
      progressive.tmpReaders.delete(reader);
      notifyWaiter();
      void closeHandle();
      onEnd();
    };
    const onAbort = () => cleanup();
    signal?.addEventListener('abort', onAbort, { once: true });

    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          while (!closed) {
            if (signal?.aborted) {
              cleanup();
              controller.close();
              return;
            }
            const remaining = end - position + 1;
            if (remaining <= 0) {
              cleanup();
              controller.close();
              return;
            }
            if (detaching) {
              await detaching;
              detaching = undefined;
            }
            if (progressive.commitPromise) {
              await progressive.commitPromise;
            }
            if (closed || signal?.aborted) {
              cleanup();
              controller.close();
              return;
            }

            const available = progressive.written - position;
            if (available <= 0) {
              if (progressive.writeComplete) {
                cleanup();
                controller.close();
                return;
              }
              if (progressive.failed || (active.settled && active.hasError)) {
                cleanup();
                controller.error(active.error instanceof Error ? active.error : new Error('视频流中断'));
                return;
              }
              await new Promise<void>((resolve) => {
                wakeWaiter = resolve;
                progressive.waiters.add(notifyWaiter);
              });
              progressive.waiters.delete(notifyWaiter);
              continue;
            }

            if (!handle) {
              const targetPath = progressive.committedPath ?? progressive.tmpPath;
              const openTask = open(targetPath, 'r').then((opened) => {
                handle = opened;
                handlePath = targetPath;
              });
              pendingIo = openTask;
              try {
                await openTask;
              } finally {
                if (pendingIo === openTask) pendingIo = undefined;
              }
              if (closed) {
                await closeHandle();
                controller.close();
                return;
              }
              if ((detaching || progressive.commitPromise) && handlePath === progressive.tmpPath) {
                await closeHandle();
                continue;
              }
            }

            if (!handle) continue;
            const toRead = Math.min(streamChunkBytes, remaining, available);
            const buffer = Buffer.allocUnsafe(toRead);
            let bytesRead = 0;
            const readTask = handle.read(buffer, 0, toRead, position).then((result) => {
              bytesRead = result.bytesRead;
            });
            pendingIo = readTask;
            try {
              await readTask;
            } finally {
              if (pendingIo === readTask) pendingIo = undefined;
            }
            if (closed) {
              controller.close();
              return;
            }
            if (bytesRead <= 0) {
              if (progressive.writeComplete) {
                cleanup();
                controller.close();
                return;
              }
              continue;
            }
            position += bytesRead;
            controller.enqueue(new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead));
            if (position > end) {
              cleanup();
              controller.close();
            }
            return;
          }
          controller.close();
        } catch (error) {
          cleanup();
          controller.error(error);
        }
      },
      cancel() {
        cleanup();
      },
    });
  }

  private wakeProgressiveWaiters(progressive: ProgressiveDownload | null) {
    if (!progressive || progressive.waiters.size === 0) return;
    for (const wake of [...progressive.waiters]) wake();
  }

  /** Streams a video into the per-profile cache, emitting throttled byte progress and finally the `/video/` URL. */
  async *cache(
    accountId: string,
    fileId: string,
    url: string,
    signal?: AbortSignal,
    referer?: VideoRefererKind,
  ): AsyncGenerator<VideoCacheEvent> {
    if (signal?.aborted) return;
    const profileId = assertProfileId(accountId);
    const cached = await this.getCached(profileId, fileId);
    if (cached) {
      yield { type: 'done', ...cached };
      return;
    }

    const active = this.getOrStartDownload(profileId, fileId, url, referer);
    this.clearHandoffTimer(active);
    active.backgroundFinishing = false;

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
      this.evaluateDownloadLifecycle(active);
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

  /**
   * Prompts for a destination path and streams a remote video directly to disk without copying through `video-cache/`.
   * Used for oversized videos that exceed the local cache cap so users can still export them cleanly.
   */
  async *saveDirectAs(
    accountId: string,
    fileId: string,
    url: string,
    suggestedName?: string,
    signal?: AbortSignal,
    referer?: VideoRefererKind,
  ): AsyncGenerator<VideoSaveDirectEvent> {
    assertProfileId(accountId);
    if (signal?.aborted) return;

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '无法获取视频，可能已过期' });
    }
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) {
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '无法获取视频，可能已过期' });
    }

    const key = ntFileCacheKey(fileId);
    const defaultName = sanitizeFileName(suggestedName ?? `video-${key.slice(0, 8)}.mp4`, 'mp4');
    const destination = await this.window.saveFileDialog({
      title: '保存视频',
      defaultPath: join(this.downloadsDir, defaultName),
      filters: [{ name: '视频文件', extensions: [...videoExts] }],
    });
    if (signal?.aborted) return;
    if (!destination) {
      yield { type: 'done', saved: false };
      return;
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
    const combinedSignal = signal
      ? AbortSignal.any([this.controller.signal, signal, timeoutController.signal])
      : AbortSignal.any([this.controller.signal, timeoutController.signal]);

    const tmpPath = `${destination}.cecilia-${randomBytes(4).toString('hex')}.tmp`;
    let handle: FileHandle | undefined;
    try {
      let response: Response;
      armTimeout();
      try {
        const headers = buildFetchHeaders(referer);
        response = await fetch(parsed.href, { ...(headers ? { headers } : {}), signal: combinedSignal });
      } catch (error) {
        if (signal?.aborted || this.controller.signal.aborted) {
          throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频保存已取消' });
        }
        if (timedOut) throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载超时，请重试' });
        this.logger.warn(`Cannot download video ${fileId} directly for saving`, error);
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载失败，请检查网络连接' });
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => undefined);
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载失败，视频可能已过期' });
      }
      try {
        assertPlayableResponseType(response.headers.get('content-type'));
      } catch (error) {
        await response.body.cancel().catch(() => undefined);
        throw error;
      }

      const compressed = response.headers.has('content-encoding');
      const headerLength = compressed ? Number.NaN : Number(response.headers.get('content-length'));
      const total = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : 0;

      handle = await open(tmpPath, 'wx');
      let received = 0;
      let lastEmitted = Date.now();
      if (total > 0) yield { type: 'progress', received: 0, total };

      const reader = response.body.getReader();
      try {
        while (true) {
          let read: ReadableStreamReadResult<Uint8Array>;
          armTimeout();
          try {
            read = await reader.read();
          } catch (error) {
            if (signal?.aborted || this.controller.signal.aborted) {
              throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频保存已取消' });
            }
            if (timedOut) throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载超时，请重试' });
            this.logger.warn(`Cannot read video ${fileId} stream while saving`, error);
            throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频下载失败，请重试' });
          } finally {
            clearTimeout(timer);
          }
          if (read.done) break;
          const chunk = read.value;
          if (chunk.byteLength === 0) continue;
          received += chunk.byteLength;
          await writeAll(handle, chunk);
          const now = Date.now();
          if (now - lastEmitted >= progressIntervalMs) {
            lastEmitted = now;
            yield { type: 'progress', received, total };
          }
        }
      } finally {
        reader.releaseLock();
      }

      if (signal?.aborted || this.controller.signal.aborted) {
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频保存已取消' });
      }
      if (received === 0) throw new TRPCError({ code: 'BAD_GATEWAY', message: '视频文件为空，可能已过期' });

      await handle.close();
      handle = undefined;
      await rename(tmpPath, destination);
      yield { type: 'done', saved: true, fileName: basename(destination) };
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await rm(tmpPath, { force: true }).catch(() => undefined);
      if (signal?.aborted || this.controller.signal.aborted) return;
      if (error instanceof TRPCError) throw error;
      this.logger.warn(`Cannot save video ${fileId} directly to ${destination}`, error);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '保存视频失败' });
    } finally {
      clearTimeout(timer);
    }
  }

  /** Removes all cached chat video files for `accountId` without interrupting active viewer/save transfers. */
  async clear(accountId: string): Promise<void> {
    const profileId = assertProfileId(accountId);
    for (const active of this.inFlight.values()) {
      if (
        active.profileId === profileId &&
        active.backgroundFinishing &&
        active.subscribers.size === 0 &&
        active.streamSessions.size === 0 &&
        active.preparingCount === 0
      ) {
        active.controller.abort();
      }
    }
    for (const session of [...this.streamSessions.values()]) {
      if (session.profileId === profileId && session.released && session.activeReaders === 0) {
        if (session.expireTimer !== undefined) clearTimeout(session.expireTimer);
        this.streamSessions.delete(session.token);
      }
    }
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
    for (const session of this.streamSessions.values()) {
      if (session.expireTimer !== undefined) clearTimeout(session.expireTimer);
    }
    this.streamSessions.clear();
    for (const active of this.inFlight.values()) {
      this.clearHandoffTimer(active);
      active.controller.abort();
      active.resolveStreamReady();
    }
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
    progressive?: ProgressiveDownload | null,
    streamSessions?: ReadonlySet<VideoStreamSession>,
  ): Promise<CachedVideo> {
    const cacheDir = this.cacheDirOf(profileId);
    const finalPath = join(cacheDir, finalName);
    const index = await this.indexOf(profileId);

    if (progressive && process.platform === 'win32' && progressive.tmpReaders.size > 0) {
      const { promise: commitPromise, resolve: resolveCommit } = Promise.withResolvers<void>();
      progressive.commitPromise = commitPromise;
      try {
        await Promise.all([...progressive.tmpReaders].map((reader) => reader.detach()));
        await rename(tmpPath, finalPath);
        progressive.committedPath = finalPath;
      } finally {
        progressive.commitPromise = null;
        resolveCommit();
      }
    } else {
      await rename(tmpPath, finalPath);
      if (progressive) progressive.committedPath = finalPath;
    }

    if (streamSessions) {
      for (const session of streamSessions) {
        session.committedPath = finalPath;
        session.mimeType = mimeByExt[ext];
        session.size = size;
        session.active = null;
      }
    }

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

  private async runDownload(
    key: string,
    profileId: string,
    fileId: string,
    url: string,
    active: ActiveVideoDownload,
    referer?: VideoRefererKind,
  ) {
    const combinedSignal = AbortSignal.any([this.controller.signal, active.controller.signal]);
    try {
      const result = url.startsWith('data:')
        ? await this.persistDataUrl(profileId, fileId, url, active, combinedSignal)
        : await this.downloadRemote(profileId, fileId, url, active, combinedSignal, referer);
      if (!result && active.passthroughOnly) {
        const tooLarge = new TRPCError({
          code: 'PAYLOAD_TOO_LARGE',
          message: '视频超过本地缓存上限，请先保存后再用系统播放器打开',
        });
        active.error = tooLarge;
        active.hasError = true;
        active.settled = true;
        active.resolveStreamReady();
        for (const subscriber of active.subscribers) {
          subscriber(null, tooLarge);
        }
        return;
      }
      if (!result) throw new TRPCError({ code: 'BAD_GATEWAY', message: '无法保存视频缓存' });
      active.result = result;
      active.settled = true;
      this.wakeProgressiveWaiters(active.progressive);
      active.resolveStreamReady();
      for (const subscriber of active.subscribers) {
        subscriber({ type: 'done', ...result });
      }
    } catch (error) {
      active.error = error;
      active.hasError = true;
      active.settled = true;
      if (active.progressive) active.progressive.failed = true;
      this.wakeProgressiveWaiters(active.progressive);
      active.resolveStreamReady();
      for (const subscriber of active.subscribers) {
        subscriber(null, error);
      }
    } finally {
      this.clearHandoffTimer(active);
      active.backgroundFinishing = false;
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
    referer?: VideoRefererKind,
  ): Promise<CachedVideo | null> {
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
        const headers = buildFetchHeaders(referer);
        response = await fetch(parsed.href, { ...(headers ? { headers } : {}), signal: fetchSignal });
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
      const cacheLimit = this.maxCacheableBytes();
      const responseContentType = response.headers.get('content-type');
      try {
        assertPlayableResponseType(responseContentType);
      } catch (error) {
        await response.body?.cancel().catch(() => undefined);
        throw error;
      }
      if (total > cacheLimit) {
        // Oversized videos exceed the local disk cache cap: if a viewer is preparing progressive playback, sniff the
        // container header from the first chunk and switch to pure CDN Range passthrough instead of blocking preview.
        if (active.preparingCount > 0 && active.subscribers.size === 0) {
          const probe = new Uint8Array(64);
          let probeLen = 0;
          if (response.body) {
            const probeReader = response.body.getReader();
            try {
              while (probeLen < probe.byteLength) {
                armTimeout();
                const read = await probeReader.read();
                clearTimeout(timer);
                if (read.done) break;
                const chunk = read.value;
                if (chunk.byteLength === 0) continue;
                const take = Math.min(probe.byteLength - probeLen, chunk.byteLength);
                probe.set(chunk.subarray(0, take), probeLen);
                probeLen += take;
              }
            } catch {
              clearTimeout(timer);
            } finally {
              await probeReader.cancel().catch(() => undefined);
              probeReader.releaseLock();
            }
          }
          const ext = sniffVideoExt(probe.subarray(0, probeLen), responseContentType);
          active.passthroughOnly = {
            remoteUrl: parsed.href,
            referer,
            total,
            mimeType: mimeByExt[ext],
          };
          return null;
        }
        await response.body?.cancel().catch(() => undefined);
        throw new TRPCError({
          code: 'PAYLOAD_TOO_LARGE',
          message: '视频超过本地缓存上限，请先保存后再用系统播放器打开',
        });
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
        if (bytes.byteLength === 0 || bytes.byteLength > cacheLimit) {
          throw new TRPCError({
            code: bytes.byteLength > cacheLimit ? 'PAYLOAD_TOO_LARGE' : 'BAD_GATEWAY',
            message:
              bytes.byteLength > cacheLimit ? '视频超过本地缓存上限，请先保存后再用系统播放器打开' : '视频文件大小异常',
          });
        }
        probeLength = Math.min(headerProbe.byteLength, bytes.byteLength);
        headerProbe.set(bytes.subarray(0, probeLength), 0);
        sha1.update(bytes);
        await writeAll(handle, bytes);
        received = bytes.byteLength;
        this.emitProgress(active, received, total || received);
      } else {
        if (total === 0) {
          // Unknown or compressed total length cannot serve RFC 7233 ranges; let `prepareStream` fall back promptly.
          active.resolveStreamReady();
        }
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
            if (received > cacheLimit) {
              await reader.cancel().catch(() => undefined);
              throw new TRPCError({
                code: 'PAYLOAD_TOO_LARGE',
                message: '视频超过本地缓存上限，请先保存后再用系统播放器打开',
              });
            }
            if (probeLength < headerProbe.byteLength) {
              const take = Math.min(headerProbe.byteLength - probeLength, chunk.byteLength);
              headerProbe.set(chunk.subarray(0, take), probeLength);
              probeLength += take;
            }
            sha1.update(chunk);
            await writeAll(handle, chunk);
            if (active.progressive) {
              active.progressive.written = received;
              this.wakeProgressiveWaiters(active.progressive);
            } else if (total > 0 && probeLength >= headerProbe.byteLength) {
              const ext = sniffVideoExt(headerProbe.subarray(0, probeLength), responseContentType);
              active.progressive = {
                remoteUrl: parsed.href,
                referer,
                tmpPath,
                total,
                mimeType: mimeByExt[ext],
                written: received,
                writeComplete: false,
                failed: false,
                commitPromise: null,
                committedPath: null,
                tmpReaders: new Set(),
                waiters: new Set(),
              };
              active.resolveStreamReady();
            }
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

      if (active.progressive) {
        active.progressive.written = received;
        active.progressive.writeComplete = true;
        this.wakeProgressiveWaiters(active.progressive);
      }

      const ext = sniffVideoExt(headerProbe.subarray(0, probeLength), responseContentType);
      const storageKey = this.resolveStorageKey(fileId, sha1.digest('hex'));
      const finalName = `${storageKey}-${received}.${ext}`;
      return await this.commitCachedFile(
        profileId,
        storageKey,
        finalName,
        received,
        ext,
        tmpPath,
        active.progressive,
        active.streamSessions,
      );
    } catch (error) {
      await handle?.close().catch(() => undefined);
      if (active.progressive) {
        active.progressive.failed = true;
        this.wakeProgressiveWaiters(active.progressive);
        if (process.platform === 'win32' && active.progressive.tmpReaders.size > 0) {
          await Promise.all([...active.progressive.tmpReaders].map((reader) => reader.detach()));
        }
      }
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
