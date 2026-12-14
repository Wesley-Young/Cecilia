import type { CustomFaceAsset } from '@acidify/cecilia-core/model/face';
import { imageFormats, maxImageSize, sniffImageFormat } from '@acidify/cecilia-core/model/segment';
import type { Logger } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';

import { createHash, randomBytes } from 'node:crypto';
import { access, mkdir, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const customFacesUrlPrefix = '/custom-faces';
const fetchTimeoutMs = 20_000;
const maxConcurrentDownloads = 6;
/** Matches QQ SVIP's maximum favorited custom face limit so active favorites are never evicted by size. */
const maxCachedItems = 1000;
/** Avoids touching disk mtime on every cache hit while keeping LRU order roughly accurate. */
const touchIntervalMs = 60_000;
const safeProfile = /^(mock|uin-[1-9]\d{4,10})$/;
const cachedImageFile = new RegExp(`^([0-9a-f]{24})\\.(${imageFormats.join('|')})$`);

/** Whether a filename inside `profiles/<id>/custom-faces/` is a cached sticker image (never `index.json`). */
export function isCachedCustomFaceFile(name: string): boolean {
  return cachedImageFile.test(name);
}

function urlKey(url: string): string {
  return createHash('sha256').update(url).digest('hex').slice(0, 24);
}

function assertProfileId(accountId: string): string {
  if (!safeProfile.test(accountId)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的账号标识' });
  }
  return accountId;
}

function validateUrl(raw: string): string {
  if (raw.startsWith('data:image/')) return raw;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的表情包地址' });
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的表情包地址' });
  }
  return parsed.href;
}

function decodeDataUrl(url: string): Uint8Array {
  const match = /^data:image\/[^;,]*;base64,([A-Za-z0-9+/=]*)$/.exec(url);
  if (!match) throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的表情包地址' });
  return new Uint8Array(Buffer.from(match[1] ?? '', 'base64'));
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
 * Per-profile local disk cache for favorited custom face (sticker) images under
 * `profilesDir/<accountId>/custom-faces/`. Downloads directly without going through the proxy session, sniffs
 * formats, and evicts oldest image files beyond `maxCachedItems` without touching `index.json`.
 */
export class CustomFaceAssetCache {
  private readonly profilesDir: string;
  private readonly logger: Logger;
  private readonly controller = new AbortController();

  private readonly assetCache = new Map<string, CustomFaceAsset>();
  private readonly lastTouched = new Map<string, number>();
  private readonly inFlight = new Map<string, Promise<CustomFaceAsset>>();
  private readonly clearGeneration = new Map<string, number>();
  private activeDownloads = 0;
  private readonly downloadWaiters: Array<() => void> = [];
  private readonly pruning = new Map<string, Promise<void>>();

  constructor(profilesDir: string, logger: Logger) {
    this.profilesDir = profilesDir;
    this.logger = logger;
  }

  /** Ensures the sticker image for `(accountId, url)` is cached locally and returns its `/custom-faces/` path. */
  async getAsset(accountId: string, rawUrl: string): Promise<CustomFaceAsset> {
    const profileId = assertProfileId(accountId);
    const url = validateUrl(rawUrl);
    const key = `${profileId}\0${url}`;

    const cached = this.assetCache.get(key);
    if (cached) {
      const path = this.filePathOf(profileId, cached);
      if (await fileExists(path)) {
        this.touchFile(path);
        return cached;
      }
      this.assetCache.delete(key);
      this.lastTouched.delete(path);
    }

    let pending = this.inFlight.get(key);
    if (!pending) {
      pending = this.loadOrFetch(profileId, url, key, false).finally(() => {
        this.inFlight.delete(key);
      });
      this.inFlight.set(key, pending);
    }
    return pending;
  }

  /** Re-downloads the sticker image for `(accountId, url)`, replacing any missing or corrupted local cache file. */
  async reloadAsset(accountId: string, rawUrl: string): Promise<CustomFaceAsset> {
    const profileId = assertProfileId(accountId);
    const url = validateUrl(rawUrl);
    const key = `${profileId}\0${url}`;

    const cached = this.assetCache.get(key);
    if (cached) {
      this.assetCache.delete(key);
      this.lastTouched.delete(this.filePathOf(profileId, cached));
    }

    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const pending = this.loadOrFetch(profileId, url, key, true).finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, pending);
    return pending;
  }

  /** Clears cached sticker image files for `accountId` without touching `index.json`. */
  async clear(accountId: string): Promise<void> {
    const profileId = assertProfileId(accountId);
    this.clearGeneration.set(profileId, (this.clearGeneration.get(profileId) ?? 0) + 1);
    const keyPrefix = `${profileId}\0`;
    for (const key of this.assetCache.keys()) {
      if (key.startsWith(keyPrefix)) this.assetCache.delete(key);
    }
    const cacheDir = this.cacheDirOf(profileId);
    for (const path of this.lastTouched.keys()) {
      if (path.startsWith(cacheDir)) this.lastTouched.delete(path);
    }
    await this.pruning.get(profileId)?.catch(() => undefined);

    let names: string[];
    try {
      names = await readdir(cacheDir);
    } catch {
      return;
    }
    await Promise.all(
      names
        .filter((name) => cachedImageFile.test(name))
        .map((name) => rm(join(cacheDir, name), { force: true }).catch(() => undefined)),
    );
  }

  dispose() {
    this.controller.abort();
    this.inFlight.clear();
  }

  private cacheDirOf(profileId: string): string {
    return join(this.profilesDir, profileId, 'custom-faces');
  }

  private urlPrefixOf(profileId: string): string {
    return `${customFacesUrlPrefix}/${encodeURIComponent(profileId)}`;
  }

  private filePathOf(profileId: string, asset: CustomFaceAsset): string {
    return join(this.cacheDirOf(profileId), asset.src.slice(this.urlPrefixOf(profileId).length + 1));
  }

  private touchFile(path: string) {
    const now = Date.now();
    const previous = this.lastTouched.get(path);
    if (previous !== undefined && now - previous < touchIntervalMs) return;
    this.lastTouched.set(path, now);
    const date = new Date(now);
    void utimes(path, date, date).catch(() => undefined);
  }

  private async loadOrFetch(
    profileId: string,
    url: string,
    key: string,
    forceDownload: boolean,
  ): Promise<CustomFaceAsset> {
    const gen = this.clearGeneration.get(profileId) ?? 0;
    const cacheDir = this.cacheDirOf(profileId);
    const hash = urlKey(url);
    if (!forceDownload) {
      const onDisk = await this.findOnDisk(profileId, cacheDir, hash);
      if (onDisk) {
        if ((this.clearGeneration.get(profileId) ?? 0) === gen) this.assetCache.set(key, onDisk);
        return onDisk;
      }
    }

    const bytes = await this.fetchBytes(url);
    const format = sniffImageFormat(bytes);
    if (!format) throw new TRPCError({ code: 'BAD_GATEWAY', message: '不支持的表情包格式' });

    const fileName = `${hash}.${format}`;
    const finalPath = join(cacheDir, fileName);
    const tmpPath = join(cacheDir, `.tmp-${hash}-${randomBytes(4).toString('hex')}`);
    try {
      await mkdir(cacheDir, { recursive: true });
      await writeFile(tmpPath, bytes);
      await rename(tmpPath, finalPath);
      this.lastTouched.set(finalPath, Date.now());
      if (forceDownload) {
        await Promise.all(
          imageFormats
            .filter((ext) => ext !== format)
            .map((ext) => {
              const stalePath = join(cacheDir, `${hash}.${ext}`);
              this.lastTouched.delete(stalePath);
              return rm(stalePath, { force: true }).catch(() => undefined);
            }),
        );
      }
      this.schedulePrune(profileId, cacheDir);
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      this.logger.warn(`Cannot cache custom face ${hash} to disk`, error);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '无法保存表情包缓存' });
    }

    const asset: CustomFaceAsset = { src: `${this.urlPrefixOf(profileId)}/${fileName}`, format };
    if ((this.clearGeneration.get(profileId) ?? 0) === gen) this.assetCache.set(key, asset);
    return asset;
  }

  private async findOnDisk(profileId: string, cacheDir: string, hash: string): Promise<CustomFaceAsset | undefined> {
    for (const format of imageFormats) {
      const fileName = `${hash}.${format}`;
      const path = join(cacheDir, fileName);
      if (!(await fileExists(path))) continue;
      this.touchFile(path);
      return { src: `${this.urlPrefixOf(profileId)}/${fileName}`, format };
    }
    return undefined;
  }

  private async fetchBytes(url: string): Promise<Uint8Array> {
    if (url.startsWith('data:image/')) {
      const bytes = decodeDataUrl(url);
      if (bytes.byteLength === 0 || bytes.byteLength > maxImageSize) {
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '表情包大小异常' });
      }
      return bytes;
    }

    return this.withDownloadSlot(async () => {
      const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(fetchTimeoutMs)]);
      let response: Response;
      try {
        response = await fetch(url, { signal });
      } catch (error) {
        if (this.controller.signal.aborted) throw new TRPCError({ code: 'BAD_GATEWAY', message: '表情包下载已取消' });
        this.logger.warn('Cannot download custom face image', error);
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '表情包下载失败' });
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '表情包下载失败' });
      }

      const compressed = response.headers.has('content-encoding');
      const headerLength = compressed ? Number.NaN : Number(response.headers.get('content-length'));
      if (Number.isFinite(headerLength) && headerLength > maxImageSize) {
        await response.body?.cancel().catch(() => undefined);
        throw new TRPCError({ code: 'BAD_REQUEST', message: '表情包不能超过 30 MB' });
      }

      const buffer = await response.arrayBuffer();
      if (buffer.byteLength === 0 || buffer.byteLength > maxImageSize) {
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '表情包大小异常' });
      }
      return new Uint8Array(buffer);
    });
  }

  private async withDownloadSlot<T>(task: () => Promise<T>): Promise<T> {
    if (this.controller.signal.aborted) throw new TRPCError({ code: 'BAD_GATEWAY', message: '表情包下载已取消' });
    if (this.activeDownloads >= maxConcurrentDownloads) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const index = this.downloadWaiters.indexOf(wake);
          if (index !== -1) this.downloadWaiters.splice(index, 1);
          reject(new TRPCError({ code: 'BAD_GATEWAY', message: '表情包下载已取消' }));
        };
        const wake = () => {
          this.controller.signal.removeEventListener('abort', onAbort);
          resolve();
        };
        this.controller.signal.addEventListener('abort', onAbort, { once: true });
        this.downloadWaiters.push(wake);
      });
    }
    this.activeDownloads += 1;
    try {
      return await task();
    } finally {
      this.activeDownloads -= 1;
      const next = this.downloadWaiters.shift();
      next?.();
    }
  }

  private schedulePrune(profileId: string, cacheDir: string) {
    if (this.pruning.has(profileId)) return;
    const task = this.pruneLru(cacheDir)
      .catch((error: unknown) => this.logger.warn('Cannot prune custom face cache', error))
      .finally(() => {
        this.pruning.delete(profileId);
      });
    this.pruning.set(profileId, task);
  }

  private async pruneLru(cacheDir: string) {
    let names: string[];
    try {
      names = await readdir(cacheDir);
    } catch {
      return;
    }
    const entries: { path: string; mtimeMs: number }[] = [];
    for (const name of names) {
      if (!cachedImageFile.test(name)) continue;
      const path = join(cacheDir, name);
      try {
        const info = await stat(path);
        if (info.isFile()) entries.push({ path, mtimeMs: info.mtimeMs });
      } catch {
        // Skip files removed concurrently.
      }
    }
    if (entries.length <= maxCachedItems) return;
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const excess = entries.length - maxCachedItems;
    for (const entry of entries.slice(0, excess)) {
      this.lastTouched.delete(entry.path);
      await rm(entry.path, { force: true }).catch(() => undefined);
    }
  }
}
