import type { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import type { CustomFaceAsset } from '#core/model/face.ts';
import { imageFormats, maxImageSize, sniffImageFormat } from '#core/model/segment.ts';

import { createHash, randomBytes } from 'node:crypto';
import { access, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const indexFile = 'index.json';
const customFacesUrlPrefix = '/custom-faces';
const fetchTimeoutMs = 20_000;
const maxConcurrentDownloads = 6;
/** Matches QQ SVIP's maximum favorited custom face limit so active favorites are never evicted by size. */
const maxCachedItems = 1000;
/** Avoids touching disk mtime on every cache hit while keeping LRU order roughly accurate. */
const touchIntervalMs = 60_000;
const cachedImageFile = new RegExp(`^([0-9a-f]{24})\\.(${imageFormats.join('|')})$`);

function urlKey(url: string): string {
  return createHash('sha256').update(url).digest('hex').slice(0, 24);
}

function isSupportedUrl(raw: string): boolean {
  if (raw.startsWith('data:image/')) return true;
  try {
    const parsed = new URL(raw);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function decodeDataUrl(url: string): Uint8Array {
  const match = /^data:image\/[^;,]*;base64,([A-Za-z0-9+/=]*)$/.exec(url);
  if (!match) throw new AppError('bad_request', '无效的表情包地址');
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
 * Per-account cache for favorited custom faces (stickers): persists the remote URL list in `index.json` and caches
 * downloaded image files under `cacheDir` up to `maxCachedItems` with LRU eviction and orphan cleanup.
 */
export class CustomFaceCache {
  private readonly ctx: ChatContext;
  private readonly client: ChatClient;
  private readonly cacheDir: string;
  private readonly controller = new AbortController();

  private urls: string[] = [];
  private urlSet = new Set<string>();
  private readonly assetCache = new Map<string, CustomFaceAsset>();
  private readonly lastTouched = new Map<string, number>();
  private readonly inFlight = new Map<string, Promise<CustomFaceAsset>>();
  private activeDownloads = 0;
  private readonly downloadWaiters: Array<() => void> = [];
  private refreshing: Promise<string[]> | undefined;
  private pruning: Promise<void> | undefined;
  private syncedThisSession = false;

  constructor(ctx: ChatContext, client: ChatClient, cacheDir: string) {
    this.ctx = ctx;
    this.client = client;
    this.cacheDir = cacheDir;
  }

  /** Loads the last persisted custom face URL list from disk so cached stickers resolve before login finishes. */
  async loadCached() {
    let raw: string;
    try {
      raw = await readFile(join(this.cacheDir, indexFile), 'utf8');
    } catch {
      return;
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return;
      this.setUrls(parsed.filter((item): item is string => typeof item === 'string' && isSupportedUrl(item)));
    } catch (error) {
      this.ctx.logger.warn('Cannot read cached custom face index', error);
    }
  }

  /** Returns known custom face URLs, syncing from the server once if the local index is empty while online. */
  async list(): Promise<string[]> {
    if (this.urls.length === 0 && !this.syncedThisSession && this.client.loginState.kind === 'online') {
      await this.refresh(false);
    }
    return [...this.urls];
  }

  /** Fetches the latest favorited custom face URLs from the server, updates disk cache, and prunes removed entries. */
  refresh(throwOnError = true): Promise<string[]> {
    this.refreshing ??= this.doRefresh(throwOnError).finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  /** Ensures the sticker image for `url` is cached locally on disk and returns its local `app://` path and format. */
  async getAsset(url: string): Promise<CustomFaceAsset> {
    await this.ensureKnownUrl(url);

    const cached = this.assetCache.get(url);
    if (cached) {
      const path = this.filePathOf(cached);
      if (await fileExists(path)) {
        this.touchFile(path);
        return cached;
      }
      this.assetCache.delete(url);
      this.lastTouched.delete(path);
    }

    let pending = this.inFlight.get(url);
    if (!pending) {
      pending = this.loadOrFetch(url, false).finally(() => {
        this.inFlight.delete(url);
      });
      this.inFlight.set(url, pending);
    }
    return pending;
  }

  /** Re-downloads the sticker image for `url` from the server, replacing any missing or corrupted local cache file. */
  async reloadAsset(url: string): Promise<CustomFaceAsset> {
    await this.ensureKnownUrl(url);

    const cached = this.assetCache.get(url);
    if (cached) {
      this.assetCache.delete(url);
      this.lastTouched.delete(this.filePathOf(cached));
    }

    const existing = this.inFlight.get(url);
    if (existing) return existing;

    const pending = this.loadOrFetch(url, true).finally(() => {
      this.inFlight.delete(url);
    });
    this.inFlight.set(url, pending);
    return pending;
  }

  /** Drops every cached custom face for this account, called when switching accounts. */
  async clear() {
    this.urls = [];
    this.urlSet.clear();
    this.assetCache.clear();
    this.lastTouched.clear();
    this.inFlight.clear();
    this.syncedThisSession = false;
    await rm(this.cacheDir, { recursive: true, force: true });
    this.ctx.emit('faces/custom-updated', undefined);
  }

  dispose() {
    this.controller.abort();
    this.inFlight.clear();
  }

  private setUrls(raw: readonly string[]) {
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const url of raw) {
      if (!isSupportedUrl(url) || seen.has(url)) continue;
      seen.add(url);
      unique.push(url);
    }
    this.urls = unique;
    this.urlSet = seen;
    for (const key of this.assetCache.keys()) {
      if (!seen.has(key)) this.assetCache.delete(key);
    }
  }

  private async doRefresh(throwOnError: boolean): Promise<string[]> {
    if (this.client.loginState.kind !== 'online') {
      if (throwOnError) throw new AppError('precondition_failed', '尚未登录');
      return [...this.urls];
    }
    let remote: string[];
    try {
      remote = await this.client.getCustomFaceUrls();
    } catch (error) {
      this.ctx.logger.warn('Cannot fetch custom face URLs from server', error);
      if (throwOnError) {
        if (error instanceof AppError) throw error;
        throw new AppError('bad_gateway', '获取收藏表情失败');
      }
      return [...this.urls];
    }

    this.setUrls(remote);
    this.syncedThisSession = true;

    try {
      await mkdir(this.cacheDir, { recursive: true });
      const tmp = join(this.cacheDir, `.${indexFile}.${randomBytes(6).toString('hex')}.tmp`);
      await writeFile(tmp, JSON.stringify(this.urls));
      await rename(tmp, join(this.cacheDir, indexFile));
    } catch (error) {
      this.ctx.logger.warn('Cannot persist custom face index to disk', error);
    }

    void this.pruneOrphans();
    this.ctx.emit('faces/custom-updated', undefined);
    return [...this.urls];
  }

  private async ensureKnownUrl(url: string) {
    if (this.urlSet.has(url)) return;
    if (!this.syncedThisSession && this.client.loginState.kind === 'online') {
      await this.refresh(false);
    }
    if (!this.urlSet.has(url)) throw new AppError('bad_request', '无效的表情包地址');
  }

  private filePathOf(asset: CustomFaceAsset): string {
    return join(this.cacheDir, asset.src.slice(customFacesUrlPrefix.length + 1));
  }

  private touchFile(path: string) {
    const now = Date.now();
    const previous = this.lastTouched.get(path);
    if (previous !== undefined && now - previous < touchIntervalMs) return;
    this.lastTouched.set(path, now);
    const date = new Date(now);
    void utimes(path, date, date).catch(() => undefined);
  }

  private async loadOrFetch(url: string, forceDownload: boolean): Promise<CustomFaceAsset> {
    const hash = urlKey(url);
    if (!forceDownload) {
      const onDisk = await this.findOnDisk(hash);
      if (onDisk) {
        this.assetCache.set(url, onDisk);
        return onDisk;
      }
    }

    const bytes = await this.fetchBytes(url);
    const format = sniffImageFormat(bytes);
    if (!format) throw new AppError('bad_gateway', '不支持的表情包格式');

    const fileName = `${hash}.${format}`;
    const finalPath = join(this.cacheDir, fileName);
    const tmpPath = join(this.cacheDir, `.tmp-${hash}-${randomBytes(4).toString('hex')}`);
    try {
      await mkdir(this.cacheDir, { recursive: true });
      await writeFile(tmpPath, bytes);
      await rename(tmpPath, finalPath);
      this.lastTouched.set(finalPath, Date.now());
      if (forceDownload) {
        await Promise.all(
          imageFormats
            .filter((ext) => ext !== format)
            .map((ext) => {
              const stalePath = join(this.cacheDir, `${hash}.${ext}`);
              this.lastTouched.delete(stalePath);
              return rm(stalePath, { force: true }).catch(() => undefined);
            }),
        );
      }
      this.schedulePrune();
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      this.ctx.logger.warn(`Cannot cache custom face ${hash} to disk`, error);
      throw new AppError('bad_gateway', '无法保存表情包缓存');
    }

    const asset: CustomFaceAsset = { src: `${customFacesUrlPrefix}/${fileName}`, format };
    this.assetCache.set(url, asset);
    return asset;
  }

  private async findOnDisk(hash: string): Promise<CustomFaceAsset | undefined> {
    for (const format of imageFormats) {
      const fileName = `${hash}.${format}`;
      const path = join(this.cacheDir, fileName);
      if (!(await fileExists(path))) continue;
      this.touchFile(path);
      return { src: `${customFacesUrlPrefix}/${fileName}`, format };
    }
    return undefined;
  }

  private async fetchBytes(url: string): Promise<Uint8Array> {
    if (url.startsWith('data:image/')) {
      const bytes = decodeDataUrl(url);
      if (bytes.byteLength === 0 || bytes.byteLength > maxImageSize) {
        throw new AppError('bad_gateway', '表情包大小异常');
      }
      return bytes;
    }

    return this.withDownloadSlot(async () => {
      const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(fetchTimeoutMs)]);
      let response: Response;
      try {
        response = await fetch(url, { signal });
      } catch (error) {
        this.ctx.logger.warn('Cannot download custom face', error);
        throw new AppError('bad_gateway', '表情包下载失败');
      }
      if (!response.ok) {
        this.ctx.logger.warn(`Custom face returned HTTP ${response.status}`);
        throw new AppError('bad_gateway', '表情包下载失败');
      }
      let buffer: ArrayBuffer;
      try {
        buffer = await response.arrayBuffer();
      } catch (error) {
        this.ctx.logger.warn('Cannot read custom face response body', error);
        throw new AppError('bad_gateway', '表情包下载失败');
      }
      const bytes = new Uint8Array(buffer);
      if (bytes.byteLength === 0 || bytes.byteLength > maxImageSize) {
        throw new AppError('bad_gateway', '表情包大小异常');
      }
      return bytes;
    });
  }

  private async withDownloadSlot<T>(task: () => Promise<T>): Promise<T> {
    if (this.controller.signal.aborted) throw new AppError('bad_gateway', '表情包下载失败');
    if (this.activeDownloads >= maxConcurrentDownloads) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const index = this.downloadWaiters.indexOf(wake);
          if (index !== -1) this.downloadWaiters.splice(index, 1);
          reject(new AppError('bad_gateway', '表情包下载失败'));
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

  private async pruneOrphans() {
    let names: string[];
    try {
      names = await readdir(this.cacheDir);
    } catch {
      return;
    }
    const validHashes = new Set(this.urls.map(urlKey));
    await Promise.all(
      names.map((name) => {
        const match = cachedImageFile.exec(name);
        if (!match || validHashes.has(match[1] ?? '')) return Promise.resolve();
        const path = join(this.cacheDir, name);
        this.lastTouched.delete(path);
        return rm(path, { force: true }).catch(() => undefined);
      }),
    );
  }

  private schedulePrune() {
    if (this.pruning) return;
    this.pruning = this.pruneByCount()
      .catch((error: unknown) => this.ctx.logger.warn('Cannot prune custom face cache', error))
      .finally(() => {
        this.pruning = undefined;
      });
  }

  private async pruneByCount() {
    let names: string[];
    try {
      names = await readdir(this.cacheDir);
    } catch {
      return;
    }
    const entries: { name: string; path: string; mtimeMs: number }[] = [];
    for (const name of names) {
      if (!cachedImageFile.test(name)) continue;
      const path = join(this.cacheDir, name);
      try {
        const info = await stat(path);
        if (!info.isFile()) continue;
        entries.push({ name, path, mtimeMs: info.mtimeMs });
      } catch {
        // Skip entries removed concurrently.
      }
    }
    if (entries.length <= maxCachedItems) return;
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const toRemove = entries.slice(0, entries.length - maxCachedItems);
    const evictedSrcs = new Set<string>();
    for (const entry of toRemove) {
      await rm(entry.path, { force: true }).catch(() => undefined);
      this.lastTouched.delete(entry.path);
      evictedSrcs.add(`${customFacesUrlPrefix}/${entry.name}`);
    }
    for (const [url, asset] of this.assetCache) {
      if (evictedSrcs.has(asset.src)) this.assetCache.delete(url);
    }
  }
}
