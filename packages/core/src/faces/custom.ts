import type { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import type { AddCustomFaceResult } from '#core/model/face.ts';
import { isMarketFaceEmojiId, maxImageSize, sniffImageFormat } from '#core/model/segment.ts';

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const indexFile = 'index.json';
/** Maximum idle time waiting for response headers or incoming bytes while downloading a market face image. */
const imageDownloadTimeoutMs = 20_000;

function isSupportedUrl(raw: string): boolean {
  if (raw.startsWith('data:image/')) return true;
  try {
    const parsed = new URL(raw);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Per-account catalog of favorited custom face (sticker) URLs: persists the remote URL list in `index.json`
 * so the picker can display stickers before login finishes. Downloading and caching sticker image files is
 * handled locally by the client shell.
 */
export class CustomFaceIndex {
  private readonly ctx: ChatContext;
  private readonly client: ChatClient;
  private readonly cacheDir: string | null;

  private urls: string[] = [];
  private refreshing: Promise<string[]> | undefined;
  private syncedThisSession = false;

  constructor(ctx: ChatContext, client: ChatClient, cacheDir: string | null) {
    this.ctx = ctx;
    this.client = client;
    this.cacheDir = cacheDir;
  }

  /** Loads the last persisted custom face URL list from disk so cached stickers resolve before login finishes. */
  async loadCached() {
    if (!this.cacheDir) return;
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

  /** Fetches the latest favorited custom face URLs from the server and persists the updated index. */
  refresh(throwOnError = true): Promise<string[]> {
    this.refreshing ??= this.doRefresh(throwOnError).finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  /** Uploads image bytes to the account's favorited custom faces and refreshes the cached catalog. */
  async add(data: Uint8Array): Promise<AddCustomFaceResult> {
    if (this.client.loginState.kind !== 'online') {
      throw new AppError('precondition_failed', '尚未登录');
    }
    if (data.byteLength === 0) throw new AppError('bad_request', '无效的图片');
    if (data.byteLength > maxImageSize) throw new AppError('bad_request', '图片不能超过 30 MB');
    if (!sniffImageFormat(data)) throw new AppError('bad_request', '不支持这种图片格式');

    const knownBefore = this.syncedThisSession ? new Set(this.urls) : undefined;
    const result = await this.client.addCustomFace(data);
    const refreshed = await this.refreshAfterAdd();

    const explicitDuplicate = result.alreadyExists && !result.resId;
    const existedBefore =
      knownBefore !== undefined &&
      Boolean(result.resId) &&
      [...knownBefore].some((url) => url.includes(`/${result.resId}/`));
    const listUnchanged =
      knownBefore !== undefined &&
      refreshed !== undefined &&
      refreshed.length === knownBefore.size &&
      refreshed.every((url) => knownBefore.has(url));

    return {
      resId: result.resId,
      alreadyExists: explicitDuplicate || existedBefore || (result.alreadyExists && listUnchanged),
    };
  }

  /** Downloads a market face's image by its hex `emojiId` and adds it to the account's favorited custom faces. */
  async addMarketFace(emojiId: string): Promise<AddCustomFaceResult> {
    if (this.client.loginState.kind !== 'online') {
      throw new AppError('precondition_failed', '尚未登录');
    }
    const normalized = emojiId.trim();
    if (!isMarketFaceEmojiId(normalized)) {
      throw new AppError('bad_request', '无效的市场表情');
    }

    const urls = this.client.getUploadableMarketFaceUrls(normalized);
    let data: Uint8Array | undefined;
    let lastError: unknown;
    for (const url of urls) {
      try {
        const bytes = await this.fetchImageBytes(url);
        if (bytes.byteLength === 0 || !sniffImageFormat(bytes)) continue;
        data = bytes;
        break;
      } catch (error) {
        lastError = error;
      }
    }
    if (!data) {
      if (lastError instanceof AppError) throw lastError;
      throw new AppError('bad_gateway', '表情下载失败');
    }
    return this.add(data);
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
  }

  private async refreshAfterAdd(): Promise<string[] | undefined> {
    if (this.refreshing) {
      await this.refreshing.catch(() => undefined);
    }
    try {
      return await this.refresh(true);
    } catch {
      return undefined;
    }
  }

  private async fetchImageBytes(src: string): Promise<Uint8Array> {
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armTimeout = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, imageDownloadTimeoutMs);
    };

    try {
      let response: Response;
      armTimeout();
      try {
        response = await fetch(src, { signal: controller.signal });
      } catch (error) {
        if (timedOut) {
          this.ctx.logger.warn('Market face image download timed out while waiting for headers');
          throw new AppError('bad_gateway', '表情下载超时，请重试');
        }
        this.ctx.logger.warn('Cannot download market face image', error);
        throw new AppError('bad_gateway', '表情下载失败');
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError('bad_gateway', '表情下载失败');
      }

      const compressed = response.headers.has('content-encoding');
      const headerLength = compressed ? Number.NaN : Number(response.headers.get('content-length'));
      if (Number.isFinite(headerLength) && headerLength > maxImageSize) {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError('bad_request', '图片不能超过 30 MB');
      }

      let buffer: ArrayBuffer;
      armTimeout();
      try {
        buffer = await response.arrayBuffer();
      } catch (error) {
        if (timedOut) {
          this.ctx.logger.warn('Market face image download timed out while reading body');
          throw new AppError('bad_gateway', '表情下载超时，请重试');
        }
        this.ctx.logger.warn('Cannot read downloaded market face image', error);
        throw new AppError('bad_gateway', '表情下载失败');
      } finally {
        clearTimeout(timer);
      }
      if (buffer.byteLength > maxImageSize) throw new AppError('bad_request', '图片不能超过 30 MB');
      return new Uint8Array(buffer);
    } finally {
      clearTimeout(timer);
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

    if (this.cacheDir) {
      try {
        await mkdir(this.cacheDir, { recursive: true });
        const tmp = join(this.cacheDir, `.${indexFile}.${randomBytes(6).toString('hex')}.tmp`);
        await writeFile(tmp, JSON.stringify(this.urls));
        await rename(tmp, join(this.cacheDir, indexFile));
      } catch (error) {
        this.ctx.logger.warn('Cannot persist custom face index to disk', error);
      }
    }
    this.ctx.emit('faces/custom-updated', undefined);
    return [...this.urls];
  }
}
