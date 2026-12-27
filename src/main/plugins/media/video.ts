import type { Logger } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';
import { shell } from 'electron';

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

type VideoExt = 'mp4' | 'webm' | 'mov' | 'mkv';

const videoExts: readonly VideoExt[] = ['mp4', 'webm', 'mov', 'mkv'];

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

function hashFileId(fileId: string): string {
  return createHash('sha256').update(fileId).digest('hex');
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
  /** URL path served by the app protocol (`/video/<profileId>/<sha256>.<ext>`). */
  src: string;
  mimeType: string;
  size: number;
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
  ext: VideoExt;
  mimeType: string;
  size: number;
  hash: string;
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
 * Streams directly from CDN without going through the proxy session, deduplicates concurrent downloads with
 * reference-counted cancellation, and serves cached files over `/video/<profileId>/<sha256>.<ext>`.
 */
export class VideoCache {
  private readonly profilesDir: string;
  private readonly downloadsDir: string;
  private readonly window: VideoSaveDialogHost;
  private readonly logger: Logger;
  private readonly controller = new AbortController();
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
      this.schedulePrune(profileId, this.cacheDirOf(profileId));
    }
  }

  /** Waits for any in-flight LRU pruning tasks to finish. */
  async waitForPruning(): Promise<void> {
    if (this.pruning.size === 0) return;
    await Promise.all([...this.pruning.values()].map((task) => task.catch(() => undefined)));
  }

  private cacheDirOf(profileId: string): string {
    return join(this.profilesDir, profileId, 'video-cache');
  }

  private importedDirOf(profileId: string): string {
    return join(this.profilesDir, profileId, 'imported-media', 'video');
  }

  private publicUrlOf(profileId: string, hash: string, ext: VideoExt): string {
    return `${videoUrlPrefix}/${encodeURIComponent(profileId)}/${hash}.${ext}`;
  }

  private async locateCached(profileId: string, fileId: string): Promise<LocatedVideo | null> {
    const hash = hashFileId(fileId);
    const cacheDir = this.cacheDirOf(profileId);
    for (const ext of videoExts) {
      const filePath = join(cacheDir, `${hash}.${ext}`);
      try {
        const info = await stat(filePath);
        if (!info.isFile() || info.size <= 0) continue;
        const now = new Date();
        void utimes(filePath, now, now).catch(() => undefined);
        return { path: filePath, ext, mimeType: mimeByExt[ext], size: info.size, hash };
      } catch {
        // Check next extension.
      }
    }
    const importedDir = this.importedDirOf(profileId);
    for (const ext of videoExts) {
      const filePath = join(importedDir, `${hash}.${ext}`);
      try {
        const info = await stat(filePath);
        if (!info.isFile() || info.size <= 0) continue;
        return { path: filePath, ext, mimeType: mimeByExt[ext], size: info.size, hash };
      } catch {
        // Check next extension.
      }
    }
    return null;
  }

  /**
   * Copies a local historical video file into `profilesDir/<accountId>/imported-media/video/`, outside LRU eviction.
   */
  async importLocal(accountId: string, fileId: string, srcPath: string): Promise<boolean> {
    const profileId = assertProfileId(accountId);
    const hash = hashFileId(fileId);
    const dir = this.importedDirOf(profileId);
    for (const ext of videoExts) {
      try {
        const existing = await stat(join(dir, `${hash}.${ext}`));
        if (existing.isFile() && existing.size > 0) return false;
      } catch {
        // Not present under this extension.
      }
    }
    let handle: FileHandle;
    try {
      handle = await open(srcPath, 'r');
    } catch {
      return false;
    }
    let ext: VideoExt;
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size <= 0 || info.size > maxVideoBytes) return false;
      const head = Buffer.allocUnsafe(Math.min(64, info.size));
      const { bytesRead } = await handle.read(head, 0, head.byteLength, 0);
      ext = sniffVideoExt(head.subarray(0, bytesRead));
    } finally {
      await handle.close().catch(() => undefined);
    }
    const finalPath = join(dir, `${hash}.${ext}`);
    const tmpPath = join(dir, `.tmp-${hash}-${randomBytes(4).toString('hex')}`);
    try {
      await mkdir(dir, { recursive: true });
      await copyFile(srcPath, tmpPath);
      await rename(tmpPath, finalPath);
      return true;
    } catch {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      return false;
    }
  }

  /** Removes all archived imported video files for `accountId`. */
  async clearImported(accountId: string): Promise<void> {
    const profileId = assertProfileId(accountId);
    const dir = this.importedDirOf(profileId);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return;
    }
    await Promise.all(
      names
        .filter((name) => !name.startsWith('.'))
        .map((name) => rm(join(dir, name), { force: true }).catch(() => undefined)),
    );
  }

  /** Returns the `/video/` descriptor if this `fileId` is already cached on disk, or null on cache miss. */
  async getCached(accountId: string, fileId: string): Promise<CachedVideo | null> {
    const profileId = assertProfileId(accountId);
    const located = await this.locateCached(profileId, fileId);
    if (!located) return null;
    return {
      src: this.publicUrlOf(profileId, located.hash, located.ext),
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

    const key = `${profileId}\0${fileId}`;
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
      suggestedName ?? `video-${located.hash.slice(0, 8)}.${located.ext}`,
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
    const cacheDir = this.cacheDirOf(profileId);
    let names: string[];
    try {
      names = await readdir(cacheDir);
    } catch {
      return;
    }
    await Promise.all(
      names
        .filter((name) => !name.startsWith('.'))
        .map((name) => rm(join(cacheDir, name), { force: true }).catch(() => undefined)),
    );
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
    const hash = hashFileId(fileId);
    const cacheDir = this.cacheDirOf(profileId);
    const finalPath = join(cacheDir, `${hash}.${ext}`);
    const tmpPath = join(cacheDir, `.tmp-${hash}-${randomBytes(4).toString('hex')}`);
    let handle: FileHandle | undefined;
    try {
      await mkdir(cacheDir, { recursive: true });
      handle = await open(tmpPath, 'wx');
      await writeAll(handle, bytes);
      await handle.close();
      handle = undefined;
      await rename(tmpPath, finalPath);
      this.schedulePrune(profileId, cacheDir);
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await rm(tmpPath, { force: true }).catch(() => undefined);
      this.logger.warn(`Cannot persist video ${fileId} to disk cache`, error);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '无法保存视频缓存' });
    }
    return {
      src: this.publicUrlOf(profileId, hash, ext),
      mimeType: mimeByExt[ext],
      size: bytes.byteLength,
    };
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

    const hash = hashFileId(fileId);
    const cacheDir = this.cacheDirOf(profileId);
    const tmpPath = join(cacheDir, `.tmp-${hash}-${randomBytes(4).toString('hex')}`);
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
      const finalPath = join(cacheDir, `${hash}.${ext}`);
      await rename(tmpPath, finalPath);
      this.schedulePrune(profileId, cacheDir);
      return {
        src: this.publicUrlOf(profileId, hash, ext),
        mimeType: mimeByExt[ext],
        size: received,
      };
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

  private schedulePrune(profileId: string, cacheDir: string) {
    if (this.pruning.has(profileId)) return;
    const task = this.pruneCache(cacheDir)
      .catch((error: unknown) => this.logger.warn('Cannot prune video cache', error))
      .finally(() => {
        this.pruning.delete(profileId);
      });
    this.pruning.set(profileId, task);
  }

  private async pruneCache(cacheDir: string) {
    let names: string[];
    try {
      names = await readdir(cacheDir);
    } catch {
      return;
    }
    const entries: { path: string; size: number; mtimeMs: number }[] = [];
    let total = 0;
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const path = join(cacheDir, name);
      try {
        const info = await stat(path);
        if (!info.isFile()) continue;
        total += info.size;
        entries.push({ path, size: info.size, mtimeMs: info.mtimeMs });
      } catch {
        // Skip entries removed concurrently.
      }
    }
    if (total <= this.maxCacheBytes) return;
    const targetBytes = Math.floor(this.maxCacheBytes * pruneTargetRatio);
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of entries) {
      if (total <= targetBytes) break;
      await rm(entry.path, { force: true }).catch(() => undefined);
      total -= entry.size;
    }
  }
}
