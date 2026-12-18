import type { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import { type AddCustomFaceResult, type CustomFace, maxCustomFaceDescLength } from '#core/model/face.ts';
import { isMarketFaceEmojiId, maxImageSize, sniffImageFormat } from '#core/model/segment.ts';

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const indexFile = 'index.json';
/** Maximum idle time waiting for response headers or incoming bytes while downloading a market face image. */
const imageDownloadTimeoutMs = 20_000;
/** Maximum concurrent public package metadata requests when enriching favorited market face names. */
const maxMarketNameFetchConcurrency = 4;

function isSupportedUrl(raw: string): boolean {
  if (raw.startsWith('data:image/')) return true;
  try {
    const parsed = new URL(raw);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function parseCachedCustomFace(raw: unknown): CustomFace | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<CustomFace>;
  if (typeof candidate.url !== 'string' || !isSupportedUrl(candidate.url)) return null;
  if (typeof candidate.resId !== 'string' || !candidate.resId.trim()) return null;
  return {
    url: candidate.url,
    resId: candidate.resId,
    md5: typeof candidate.md5 === 'string' ? candidate.md5 : '',
    desc: typeof candidate.desc === 'string' ? candidate.desc : '',
    isMarketFace: candidate.isMarketFace === true,
    emojiPackageId:
      typeof candidate.emojiPackageId === 'number' && Number.isInteger(candidate.emojiPackageId)
        ? candidate.emojiPackageId
        : null,
    emojiId: typeof candidate.emojiId === 'string' && candidate.emojiId ? candidate.emojiId : null,
    ...(typeof candidate.marketName === 'string' && candidate.marketName.trim()
      ? { marketName: candidate.marketName.trim() }
      : {}),
  };
}

/**
 * Per-account catalog of favorited custom face (sticker) metadata: persists the remote entry list (URLs, `resId`,
 * `md5`, and remarks) in `index.json` so the picker can display stickers before login finishes. Downloading and
 * caching sticker image files is handled locally by the client shell.
 */
export class CustomFaceIndex {
  private readonly ctx: ChatContext;
  private readonly client: ChatClient;
  private readonly cacheDir: string | null;
  private readonly resolveMarketFaceNames?: (emojiPackageId: number) => Promise<Map<string, string>>;

  private items: CustomFace[] = [];
  private refreshing: Promise<CustomFace[]> | undefined;
  private persistChain: Promise<void> = Promise.resolve();
  private syncedThisSession = false;

  constructor(
    ctx: ChatContext,
    client: ChatClient,
    cacheDir: string | null,
    resolveMarketFaceNames?: (emojiPackageId: number) => Promise<Map<string, string>>,
  ) {
    this.ctx = ctx;
    this.client = client;
    this.cacheDir = cacheDir;
    this.resolveMarketFaceNames = resolveMarketFaceNames;
  }

  /** Loads the last persisted custom face catalog from disk so cached stickers resolve before login finishes. */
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
      const entries: CustomFace[] = [];
      for (const item of parsed) {
        const entry = parseCachedCustomFace(item);
        if (entry) entries.push(entry);
      }
      this.setItems(entries);
    } catch (error) {
      this.ctx.logger.warn('Cannot read cached custom face index', error);
    }
  }

  /** Returns known custom face entries, syncing from the server once if the local index is empty while online. */
  async list(): Promise<CustomFace[]> {
    if (this.items.length === 0 && !this.syncedThisSession && this.client.loginState.kind === 'online') {
      await this.refresh(false);
    }
    return this.snapshot();
  }

  /** Fetches the latest favorited custom faces (including remarks) from the server and persists the updated index. */
  refresh(throwOnError = true): Promise<CustomFace[]> {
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

    const knownBefore = this.syncedThisSession ? this.snapshot() : undefined;
    const result = await this.client.addCustomFace(data);
    const refreshed = await this.refreshAfterAdd();

    const explicitDuplicate = result.alreadyExists && !result.resId;
    const existedBefore =
      knownBefore !== undefined &&
      Boolean(result.resId) &&
      knownBefore.some((face) => face.resId === result.resId || face.url.includes(`/${result.resId}/`));
    const knownUrls = knownBefore ? new Set(knownBefore.map((face) => face.url)) : undefined;
    const listUnchanged =
      knownUrls !== undefined &&
      refreshed !== undefined &&
      refreshed.length === knownUrls.size &&
      refreshed.every((face) => knownUrls.has(face.url));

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

  /** Updates or clears (when `desc` is empty) the remark on one favorited custom face. */
  async updateDesc(resId: string, desc: string, md5?: string): Promise<CustomFace[]> {
    if (this.client.loginState.kind !== 'online') {
      throw new AppError('precondition_failed', '尚未登录');
    }
    const normalizedResId = resId.trim();
    if (!normalizedResId) throw new AppError('bad_request', '无效的收藏表情');
    const normalizedDesc = desc.trim();
    if (normalizedDesc.length > maxCustomFaceDescLength) {
      throw new AppError('bad_request', `备注不能超过 ${maxCustomFaceDescLength} 个字`);
    }

    const existing = this.items.find((face) => face.resId === normalizedResId);
    const resolvedMd5 = md5?.trim() || existing?.md5 || undefined;
    await this.client.setCustomFaceDesc(normalizedResId, normalizedDesc, resolvedMd5);

    this.items = this.items.map((face) => (face.resId === normalizedResId ? { ...face, desc: normalizedDesc } : face));
    await this.persist();
    this.ctx.emit('faces/custom-updated', undefined);
    return this.snapshot();
  }

  /** Removes one or more favorited custom faces from the account and updates the cached catalog. */
  async remove(resIds: readonly string[]): Promise<CustomFace[]> {
    if (this.client.loginState.kind !== 'online') {
      throw new AppError('precondition_failed', '尚未登录');
    }
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const raw of resIds) {
      const id = raw.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      unique.push(id);
    }
    if (unique.length === 0) throw new AppError('bad_request', '请选择要删除的收藏表情');

    await this.client.deleteCustomFaces(unique);

    this.items = this.items.filter((face) => !seen.has(face.resId));
    await this.persist();
    this.ctx.emit('faces/custom-updated', undefined);
    return this.snapshot();
  }

  private snapshot(): CustomFace[] {
    return this.items.map((face) => ({ ...face }));
  }

  private setItems(raw: readonly CustomFace[]) {
    const unique: CustomFace[] = [];
    const seenResIds = new Set<string>();
    const seenUrls = new Set<string>();
    for (const face of raw) {
      if (!isSupportedUrl(face.url)) continue;
      if (face.resId) {
        if (seenResIds.has(face.resId)) continue;
        seenResIds.add(face.resId);
      } else if (seenUrls.has(face.url)) {
        continue;
      }
      seenUrls.add(face.url);
      unique.push({ ...face });
    }
    this.items = unique;
  }

  private persist(): Promise<void> {
    if (!this.cacheDir) return Promise.resolve();
    const cacheDir = this.cacheDir;
    const payload = JSON.stringify(this.items);
    const task = this.persistChain.then(async () => {
      try {
        await mkdir(cacheDir, { recursive: true });
        const tmp = join(cacheDir, `.${indexFile}.${randomBytes(6).toString('hex')}.tmp`);
        await writeFile(tmp, payload);
        await rename(tmp, join(cacheDir, indexFile));
      } catch (error) {
        this.ctx.logger.warn('Cannot persist custom face index to disk', error);
      }
    });
    this.persistChain = task.catch(() => undefined);
    return task;
  }

  private async refreshAfterAdd(): Promise<CustomFace[] | undefined> {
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

  private async doRefresh(throwOnError: boolean): Promise<CustomFace[]> {
    if (this.client.loginState.kind !== 'online') {
      if (throwOnError) throw new AppError('precondition_failed', '尚未登录');
      return this.snapshot();
    }
    let remote: CustomFace[];
    try {
      remote = await this.client.getCustomFaces();
    } catch (error) {
      this.ctx.logger.warn('Cannot fetch custom faces from server', error);
      if (throwOnError) {
        if (error instanceof AppError) throw error;
        throw new AppError('bad_gateway', '获取收藏表情失败');
      }
      return this.snapshot();
    }

    await this.enrichMarketNames(remote);

    this.setItems(remote);
    this.syncedThisSession = true;

    await this.persist();
    this.ctx.emit('faces/custom-updated', undefined);
    return this.snapshot();
  }

  private async enrichMarketNames(faces: CustomFace[]): Promise<void> {
    const cachedByResId = new Map<string, string>();
    for (const item of this.items) {
      if (item.resId && item.marketName) cachedByResId.set(item.resId, item.marketName);
    }

    const packageIds = new Set<number>();
    for (const face of faces) {
      if (face.isMarketFace && face.emojiPackageId && face.emojiPackageId > 0 && face.emojiId) {
        packageIds.add(face.emojiPackageId);
      }
    }
    if (packageIds.size === 0 || !this.resolveMarketFaceNames) return;

    const namesByPackage = new Map<number, Map<string, string>>();
    const queue = [...packageIds];
    const workerCount = Math.min(maxMarketNameFetchConcurrency, queue.length);
    const resolveNames = this.resolveMarketFaceNames;

    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (queue.length > 0) {
          const packageId = queue.shift();
          if (packageId === undefined) return;
          const names = await resolveNames(packageId).catch(() => new Map<string, string>());
          namesByPackage.set(packageId, names);
        }
      }),
    );

    for (const face of faces) {
      if (!face.isMarketFace || !face.emojiPackageId || !face.emojiId) continue;
      const official = namesByPackage.get(face.emojiPackageId)?.get(face.emojiId.trim().toLowerCase());
      const resolved = official || (face.resId ? cachedByResId.get(face.resId) : undefined);
      if (resolved) face.marketName = resolved;
    }
  }
}
