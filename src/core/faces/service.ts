import { serviceToken } from '@fraqjs/kernel';

import type { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import {
  type CustomFaceAsset,
  type FaceAdvAsset,
  type FaceBaseAsset,
  type FaceDetail,
  faceSummary,
  type MarketFace,
  type MarketFacePackage,
} from '#core/model/face.ts';
import { CustomFaceCache } from './custom.ts';
import { MarketFaceCache } from './market.ts';
import { extractZip, type ZipEntry } from './zip.ts';

import { createHash, randomBytes } from 'node:crypto';
import { access, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';

const catalogFile = 'catalog.json';
const manifestFile = 'manifest.json';
const facesUrlPrefix = '/faces';
const fetchTimeoutMs = 20_000;
const maxZipBytes = 16 * 1024 * 1024;
/** Limits simultaneous CDN zip fetches when the face picker loads many uncached previews at once. */
const maxConcurrentDownloads = 6;

interface BaseManifest {
  png: string | null;
  largePng: string | null;
}

interface AdvManifest {
  apng: string | null;
  lottie: string | null;
  lottieVariants: Record<string, string>;
}

type AssetTier = 'base' | 'adv';

function safeDirSegment(qSid: string): string {
  if (/^[a-zA-Z0-9_-]{1,64}$/.test(qSid)) return qSid;
  return `u_${Buffer.from(qSid, 'utf8').toString('hex')}`;
}

function urlHash(url: string): string {
  return createHash('sha256').update(url).digest('hex').slice(0, 12);
}

function validateRemoteUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new AppError('bad_request', '无效的表情资源地址');
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) {
    throw new AppError('bad_request', '无效的表情资源地址');
  }
  return parsed.href;
}

function toPublicUrl(safeId: string, dirName: string, relPath: string): string {
  const encoded = relPath.split('/').map(encodeURIComponent).join('/');
  return `${facesUrlPrefix}/${encodeURIComponent(safeId)}/${encodeURIComponent(dirName)}/${encoded}`;
}

function stripLeadingFaceDir(entryPath: string, qSid: string): string {
  const prefix = `${qSid}/`;
  return entryPath.startsWith(prefix) ? entryPath.slice(prefix.length) : entryPath;
}

function filterPackageEntries(entries: readonly ZipEntry[], qSid: string): ZipEntry[] {
  const kept: ZipEntry[] = [];
  for (const entry of entries) {
    const rel = stripLeadingFaceDir(entry.path, qSid);
    if (!rel) continue;
    const ext = extname(rel).toLowerCase();
    if (ext !== '.png' && ext !== '.json') continue;
    if (basename(rel).toLowerCase() === manifestFile) continue;
    kept.push({ path: rel, data: entry.data });
  }
  return kept;
}

function indexBaseManifest(entries: readonly ZipEntry[], qSid: string): BaseManifest {
  const pngs = entries.filter((entry) => extname(entry.path).toLowerCase() === '.png');
  const inPngDir = pngs.filter((entry) => entry.path.startsWith('png/'));
  const candidates = inPngDir.length > 0 ? inPngDir : pngs;

  const exactPng = `${qSid}.png`;
  const exactLargePng = `${qSid}_0.png`;
  let png: string | null = null;
  let largePng: string | null = null;

  for (const entry of candidates) {
    const file = basename(entry.path);
    if (file === exactPng) png = entry.path;
    else if (file === exactLargePng) largePng = entry.path;
  }
  if (!png) {
    png = candidates.find((entry) => !basename(entry.path).endsWith('_0.png'))?.path ?? candidates[0]?.path ?? null;
  }
  return { png, largePng };
}

function indexAdvManifest(entries: readonly ZipEntry[], qSid: string): AdvManifest {
  const apngEntries = entries.filter(
    (entry) => entry.path.startsWith('apng/') && extname(entry.path).toLowerCase() === '.png',
  );
  const exactApng = `${qSid}.png`;
  const apng = apngEntries.find((entry) => basename(entry.path) === exactApng)?.path ?? apngEntries[0]?.path ?? null;

  const lottieEntries = entries.filter(
    (entry) => entry.path.startsWith('lottie/') && extname(entry.path).toLowerCase() === '.json',
  );
  const exactLottie = `${qSid}.json`;
  const variantPrefix = `${qSid}_`;
  let lottie: string | null = null;
  const lottieVariants: Record<string, string> = {};

  for (const entry of lottieEntries) {
    const file = basename(entry.path);
    if (file === exactLottie) {
      lottie = entry.path;
    } else if (file.startsWith(variantPrefix) && file.endsWith('.json')) {
      const variant = file.slice(variantPrefix.length, -'.json'.length);
      if (variant) lottieVariants[variant] = entry.path;
    }
  }
  if (!lottie) {
    lottie = lottieEntries.find((entry) => !basename(entry.path).includes('_'))?.path ?? null;
  }
  return { apng, lottie, lottieVariants };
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
 * Manages the system face catalog from `getFaceDetails` and caches downloaded face packages on disk in `facesDir`
 * on demand. Each package is extracted into a URL-hashed directory so updated CDN assets invalidate cleanly.
 */
export class FaceService {
  static readonly token = serviceToken<FaceService>('cecilia/FaceService');
  private readonly ctx: ChatContext;
  private readonly client: ChatClient;
  private readonly facesDir: string;
  private readonly custom: CustomFaceCache;
  private readonly market: MarketFaceCache;
  private readonly controller = new AbortController();

  private readonly details = new Map<string, FaceDetail>();
  private readonly baseCache = new Map<string, FaceBaseAsset>();
  private readonly advCache = new Map<string, FaceAdvAsset>();
  private readonly inFlightBase = new Map<string, Promise<FaceBaseAsset | null>>();
  private readonly inFlightAdv = new Map<string, Promise<FaceAdvAsset | null>>();
  private activeDownloads = 0;
  private readonly downloadWaiters: Array<() => void> = [];
  private refreshing: Promise<void> | undefined;
  private syncedThisSession = false;

  constructor(
    ctx: ChatContext,
    client: ChatClient,
    facesDir: string,
    customFacesDir: string | null,
    marketFacesDir: string | null,
    profileId: string | null,
  ) {
    this.ctx = ctx;
    this.client = client;
    this.facesDir = facesDir;
    this.custom = new CustomFaceCache(ctx, client, customFacesDir, profileId);
    this.market = new MarketFaceCache(ctx, client, marketFacesDir);
  }

  /** Loads persisted system face catalog, custom face index, and market face packages from disk before login. */
  async loadCachedCatalog() {
    await Promise.all([this.custom.loadCached(), this.market.loadCached()]);
    const path = join(this.facesDir, catalogFile);
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch {
      return;
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (item && typeof item === 'object' && typeof (item as FaceDetail).qSid === 'string') {
          const detail = item as FaceDetail;
          this.details.set(detail.qSid, detail);
        }
      }
    } catch (error) {
      this.ctx.logger.warn('Cannot read cached face catalog', error);
    }
  }

  /** Fetches the latest face catalog from the server, updates memory and disk, and notifies listeners. */
  refreshCatalog(): Promise<void> {
    this.refreshing ??= this.doRefreshCatalog().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async doRefreshCatalog() {
    if (this.client.loginState.kind !== 'online') return;
    let list: FaceDetail[];
    try {
      list = await this.client.getFaceDetails();
    } catch (error) {
      this.ctx.logger.warn('Cannot fetch face details from server', error);
      return;
    }
    if (list.length === 0) return;

    this.details.clear();
    for (const detail of list) this.details.set(detail.qSid, detail);
    this.syncedThisSession = true;

    try {
      await mkdir(this.facesDir, { recursive: true });
      const tmp = join(this.facesDir, `.${catalogFile}.${randomBytes(6).toString('hex')}.tmp`);
      await writeFile(tmp, JSON.stringify(list));
      await rename(tmp, join(this.facesDir, catalogFile));
    } catch (error) {
      this.ctx.logger.warn('Cannot persist face catalog to disk', error);
    }
    this.ctx.emit('faces/updated', undefined);
  }

  /** All known system face entries from cache or the server. */
  async catalog(): Promise<FaceDetail[]> {
    if (this.details.size === 0 && !this.syncedThisSession && this.client.loginState.kind === 'online') {
      await this.refreshCatalog();
    }
    return [...this.details.values()];
  }

  /** Bracketed summary for a face id, falling back to `[表情]` when the catalog does not know it. */
  summaryOf(faceId: number): string {
    const detail = this.details.get(String(faceId));
    return detail ? faceSummary(detail) : '[表情]';
  }

  /** Known favorited custom face URLs for this account. */
  customList(): Promise<string[]> {
    return this.custom.list();
  }

  /** Refreshes favorited custom face URLs from the server. */
  refreshCustom(throwOnError = true): Promise<string[]> {
    return this.custom.refresh(throwOnError);
  }

  /** Ensures one favorited custom face image is cached locally and returns its `app://` path and format. */
  getCustomAsset(url: string): Promise<CustomFaceAsset> {
    return this.custom.getAsset(url);
  }

  /** Re-downloads one favorited custom face image, replacing any missing or corrupted local cache file. */
  reloadCustomAsset(url: string): Promise<CustomFaceAsset> {
    return this.custom.reloadAsset(url);
  }

  /** Known owned market face packages for this account. */
  marketPackages(): Promise<MarketFacePackage[]> {
    return this.market.packages();
  }

  /** Refreshes owned market face packages from the server. */
  refreshMarketPackages(throwOnError = true): Promise<MarketFacePackage[]> {
    return this.market.refreshPackages(throwOnError);
  }

  /** Stickers (including keys needed to send) inside one owned market face package. */
  marketFaces(emojiPackageId: number, forceRefresh = false): Promise<MarketFace[]> {
    return this.market.faces(emojiPackageId, forceRefresh);
  }

  /** Ensures the static PNG preview package (`baseUrl`) for `faceId` is cached on disk and returns its URLs. */
  async getBase(faceId: number): Promise<FaceBaseAsset | null> {
    const detail = await this.resolveDetail(faceId);
    if (!detail?.baseUrl) return null;

    const safeId = safeDirSegment(detail.qSid);
    const dirName = `base-${urlHash(detail.baseUrl)}`;
    const cacheKey = `${safeId}/${dirName}`;
    const cached = this.baseCache.get(cacheKey);
    if (cached) return cached;

    let pending = this.inFlightBase.get(cacheKey);
    if (!pending) {
      pending = this.loadOrFetchBase(
        detail.qSid,
        safeId,
        dirName,
        detail.baseUrl,
        detail.aniStickerWidth,
        detail.aniStickerHeight,
      ).finally(() => {
        this.inFlightBase.delete(cacheKey);
      });
      this.inFlightBase.set(cacheKey, pending);
    }
    return pending;
  }

  /** Ensures the animated package (`advUrl`, containing APNG and Lottie) for `faceId` is cached and returns its URLs. */
  async getAdv(faceId: number): Promise<FaceAdvAsset | null> {
    const detail = await this.resolveDetail(faceId);
    if (!detail?.advUrl) return null;

    const safeId = safeDirSegment(detail.qSid);
    const dirName = `adv-${urlHash(detail.advUrl)}`;
    const cacheKey = `${safeId}/${dirName}`;
    const cached = this.advCache.get(cacheKey);
    if (cached) return cached;

    let pending = this.inFlightAdv.get(cacheKey);
    if (!pending) {
      pending = this.loadOrFetchAdv(detail.qSid, safeId, dirName, detail.advUrl).finally(() => {
        this.inFlightAdv.delete(cacheKey);
      });
      this.inFlightAdv.set(cacheKey, pending);
    }
    return pending;
  }

  private async resolveDetail(faceId: number): Promise<FaceDetail | undefined> {
    const key = String(faceId);
    const existing = this.details.get(key);
    if (existing) return existing;
    if (!this.syncedThisSession && this.client.loginState.kind === 'online') {
      await this.refreshCatalog();
      return this.details.get(key);
    }
    return undefined;
  }

  private async loadOrFetchBase(
    qSid: string,
    safeId: string,
    dirName: string,
    remoteUrl: string,
    width: number,
    height: number,
  ): Promise<FaceBaseAsset | null> {
    const packageDir = join(this.facesDir, safeId, dirName);
    const diskManifest = await this.readDiskManifest<BaseManifest>(packageDir, (manifest) =>
      [manifest.png, manifest.largePng].filter((value): value is string => value !== null),
    );
    const manifest =
      diskManifest ?? (await this.downloadAndExtract(qSid, safeId, 'base', dirName, remoteUrl, indexBaseManifest));
    const asset: FaceBaseAsset = {
      png: manifest.png ? toPublicUrl(safeId, dirName, manifest.png) : null,
      largePng: manifest.largePng ? toPublicUrl(safeId, dirName, manifest.largePng) : null,
      width,
      height,
    };
    this.baseCache.set(`${safeId}/${dirName}`, asset);
    return asset;
  }

  private async loadOrFetchAdv(
    qSid: string,
    safeId: string,
    dirName: string,
    remoteUrl: string,
  ): Promise<FaceAdvAsset | null> {
    const packageDir = join(this.facesDir, safeId, dirName);
    const diskManifest = await this.readDiskManifest<AdvManifest>(packageDir, (manifest) =>
      [manifest.apng, manifest.lottie].filter((value): value is string => value !== null),
    );
    const manifest =
      diskManifest ?? (await this.downloadAndExtract(qSid, safeId, 'adv', dirName, remoteUrl, indexAdvManifest));
    const lottieVariants: Record<string, string> = {};
    for (const [variant, relPath] of Object.entries(manifest.lottieVariants)) {
      lottieVariants[variant] = toPublicUrl(safeId, dirName, relPath);
    }
    const asset: FaceAdvAsset = {
      apng: manifest.apng ? toPublicUrl(safeId, dirName, manifest.apng) : null,
      lottie: manifest.lottie ? toPublicUrl(safeId, dirName, manifest.lottie) : null,
      lottieVariants,
    };
    this.advCache.set(`${safeId}/${dirName}`, asset);
    return asset;
  }

  private async readDiskManifest<T>(packageDir: string, requiredFiles: (manifest: T) => string[]): Promise<T | null> {
    let raw: string;
    try {
      raw = await readFile(join(packageDir, manifestFile), 'utf8');
    } catch {
      return null;
    }
    let parsed: T;
    try {
      parsed = JSON.parse(raw) as T;
    } catch {
      return null;
    }
    const files = requiredFiles(parsed);
    for (const rel of files) {
      if (!(await fileExists(join(packageDir, rel)))) return null;
    }
    return parsed;
  }

  private async withDownloadSlot<T>(task: () => Promise<T>): Promise<T> {
    if (this.controller.signal.aborted) throw new AppError('bad_gateway', '表情资源下载失败');
    if (this.activeDownloads >= maxConcurrentDownloads) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const index = this.downloadWaiters.indexOf(wake);
          if (index !== -1) this.downloadWaiters.splice(index, 1);
          reject(new AppError('bad_gateway', '表情资源下载失败'));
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

  private async downloadAndExtract<T>(
    qSid: string,
    safeId: string,
    tier: AssetTier,
    dirName: string,
    remoteUrl: string,
    buildManifest: (entries: readonly ZipEntry[], qSid: string) => T,
  ): Promise<T> {
    return this.withDownloadSlot(async () => {
      const href = validateRemoteUrl(remoteUrl);
      const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(fetchTimeoutMs)]);

      let response: Response;
      try {
        response = await fetch(href, { signal });
      } catch (error) {
        this.ctx.logger.warn(`Cannot download face ${qSid} (${tier})`, error);
        throw new AppError('bad_gateway', '表情资源下载失败');
      }
      if (!response.ok) {
        this.ctx.logger.warn(`Face ${qSid} (${tier}) returned HTTP ${response.status}`);
        throw new AppError('bad_gateway', '表情资源下载失败');
      }

      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > maxZipBytes) {
        throw new AppError('bad_gateway', '表情资源大小异常');
      }

      let entries: ZipEntry[];
      try {
        entries = filterPackageEntries(await extractZip(bytes), qSid);
      } catch (error) {
        this.ctx.logger.warn(`Cannot extract face ${qSid} (${tier})`, error);
        throw new AppError('bad_gateway', '表情资源解压失败');
      }

      const manifest = buildManifest(entries, qSid);
      const faceRoot = join(this.facesDir, safeId);
      const finalDir = join(faceRoot, dirName);
      const tmpDir = join(faceRoot, `.tmp-${dirName}-${randomBytes(6).toString('hex')}`);

      try {
        await mkdir(tmpDir, { recursive: true });
        for (const entry of entries) {
          const destination = join(tmpDir, entry.path);
          await mkdir(dirname(destination), { recursive: true });
          await writeFile(destination, entry.data);
        }
        await writeFile(join(tmpDir, manifestFile), JSON.stringify(manifest));
        // Replace any partially-deleted directory with the same hash before committing the new one.
        await rm(finalDir, { recursive: true, force: true });
        await rename(tmpDir, finalDir);
      } catch (error) {
        await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
        this.ctx.logger.warn(`Cannot cache face ${qSid} (${tier}) to disk`, error);
        throw new AppError('bad_gateway', '无法保存表情缓存');
      }

      // Remove older URL-hashed revisions for this face tier so CDN updates do not accumulate on disk.
      void this.pruneOldVersions(faceRoot, tier, dirName);
      return manifest;
    });
  }

  private async pruneOldVersions(faceRoot: string, tier: AssetTier, keepDirName: string) {
    let siblings: string[];
    try {
      siblings = await readdir(faceRoot);
    } catch {
      return;
    }
    const prefix = `${tier}-`;
    await Promise.all(
      siblings
        .filter((name) => name.startsWith(prefix) && name !== keepDirName)
        .map((name) => rm(join(faceRoot, name), { recursive: true, force: true }).catch(() => undefined)),
    );
  }

  dispose() {
    this.controller.abort();
    this.custom.dispose();
    this.market.dispose();
    this.inFlightBase.clear();
    this.inFlightAdv.clear();
  }
}
