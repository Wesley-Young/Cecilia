import type { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import {
  type MarketFace,
  type MarketFacePackage,
  type MarketFaceTabType,
  marketFacePackageCoverUrl,
} from '#core/model/face.ts';
import { isMarketFaceEmojiId } from '#core/model/segment.ts';

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const packagesFile = 'packages.json';
const catalogFile = 'catalog.json';
const maxCatalogFetchConcurrency = 4;
const validTabTypes = new Set<MarketFaceTabType>(['normal', 'magic', 'small', 'h5-magic', 'official', 'unknown']);

function isVisiblePackage(pkg: MarketFacePackage): boolean {
  return !pkg.isHide && pkg.tabType !== 'small';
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

function stripKey(face: MarketFace): MarketFace {
  return face.key ? { ...face, key: '' } : { ...face };
}

function parseCachedMarketFace(raw: unknown, fallbackPackageId: number): MarketFace | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const candidate = raw as Partial<MarketFace>;
  const emojiPackageId =
    typeof candidate.emojiPackageId === 'number' &&
    Number.isInteger(candidate.emojiPackageId) &&
    candidate.emojiPackageId > 0
      ? candidate.emojiPackageId
      : fallbackPackageId;
  if (!Number.isInteger(emojiPackageId) || emojiPackageId <= 0) return undefined;
  if (typeof candidate.emojiId !== 'string' || !candidate.emojiId.trim()) return undefined;
  if (typeof candidate.url !== 'string' || !isSupportedUrl(candidate.url)) return undefined;
  return {
    emojiPackageId,
    emojiId: candidate.emojiId.trim(),
    name: typeof candidate.name === 'string' ? candidate.name : '',
    key: '',
    width: typeof candidate.width === 'number' && Number.isFinite(candidate.width) ? candidate.width : 0,
    height: typeof candidate.height === 'number' && Number.isFinite(candidate.height) ? candidate.height : 0,
    isApng: candidate.isApng === true,
    url: candidate.url,
  };
}

function parseCachedPackage(raw: unknown): MarketFacePackage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const candidate = raw as Partial<MarketFacePackage>;
  if (typeof candidate.emojiPackageId !== 'number' || !Number.isInteger(candidate.emojiPackageId)) return undefined;
  if (candidate.emojiPackageId <= 0) return undefined;
  const tabType: MarketFaceTabType =
    typeof candidate.tabType === 'string' && validTabTypes.has(candidate.tabType as MarketFaceTabType)
      ? (candidate.tabType as MarketFaceTabType)
      : 'unknown';
  const coverUrl =
    typeof candidate.coverUrl === 'string' && candidate.coverUrl
      ? candidate.coverUrl
      : marketFacePackageCoverUrl(candidate.emojiPackageId);
  return {
    emojiPackageId: candidate.emojiPackageId,
    name: typeof candidate.name === 'string' ? candidate.name : '',
    expireTime:
      typeof candidate.expireTime === 'number' && Number.isFinite(candidate.expireTime) ? candidate.expireTime : 0,
    flags: typeof candidate.flags === 'number' && Number.isFinite(candidate.flags) ? candidate.flags : 0,
    wordingId:
      typeof candidate.wordingId === 'number' && Number.isFinite(candidate.wordingId) ? candidate.wordingId : 0,
    tabType,
    isHide: Boolean(candidate.isHide),
    coverUrl,
  };
}

/**
 * Per-account cache for owned QQ market face packages and their sticker lists: persists the package index in
 * `packages.json` and key-free sticker metadata in `catalog.json` so tabs and sticker suggestions work immediately
 * after startup, while caching full sticker lists (including protocol send keys) in memory for the current session.
 */
export class MarketFaceCache {
  private readonly ctx: ChatContext;
  private readonly client: ChatClient;
  private readonly cacheDir: string | null;

  private packageList: MarketFacePackage[] = [];
  private readonly ownedPackageIds = new Set<number>();
  private readonly catalogByPackage = new Map<number, MarketFace[]>();
  private readonly inFlightCatalog = new Map<number, Promise<MarketFace[] | null>>();
  private readonly attemptedCatalogPackages = new Set<number>();
  private readonly facesByPackage = new Map<number, MarketFace[]>();
  private readonly inFlightFaces = new Map<number, Promise<MarketFace[]>>();
  private readonly namesByPackage = new Map<number, Map<string, string>>();
  private readonly keyByFace = new Map<string, string>();
  private readonly inFlightKeys = new Map<string, Promise<string | null>>();
  private refreshingPackages: Promise<MarketFacePackage[]> | undefined;
  private syncingCatalog: Promise<void> | undefined;
  private pendingForceCatalogSync = false;
  private catalogPersistChain: Promise<void> = Promise.resolve();
  private syncedPackagesThisSession = false;
  private disposed = false;

  constructor(ctx: ChatContext, client: ChatClient, cacheDir: string | null) {
    this.ctx = ctx;
    this.client = client;
    this.cacheDir = cacheDir;
  }

  /** Loads the last persisted owned package list and sticker catalog from disk before login completes. */
  async loadCached() {
    if (!this.cacheDir) return;
    await this.loadCachedPackages();
    await this.loadCachedCatalog();
  }

  /** Returns owned visible market face packages, syncing once from the server when uncached while online. */
  async packages(): Promise<MarketFacePackage[]> {
    if (this.packageList.length === 0 && !this.syncedPackagesThisSession && this.client.loginState.kind === 'online') {
      await this.refreshPackages(false);
    }
    return [...this.packageList];
  }

  /**
   * Returns key-free sticker metadata across all owned visible market face packages (newest normal packages first,
   * then magic packages), triggering a background CDN metadata sync for any uncached packages while online.
   */
  async catalog(): Promise<MarketFace[]> {
    if (this.packageList.length === 0 && !this.syncedPackagesThisSession && this.client.loginState.kind === 'online') {
      await this.refreshPackages(false);
    }
    if (this.client.loginState.kind === 'online') {
      this.scheduleCatalogSync(false);
    }

    const normal: MarketFacePackage[] = [];
    const magic: MarketFacePackage[] = [];
    for (const pkg of this.packageList) {
      if (pkg.tabType === 'magic' || pkg.tabType === 'h5-magic') magic.push(pkg);
      else normal.push(pkg);
    }
    normal.reverse();

    const result: MarketFace[] = [];
    for (const pkg of [...normal, ...magic]) {
      const list = this.catalogByPackage.get(pkg.emojiPackageId);
      if (!list) continue;
      for (const face of list) result.push({ ...face });
    }
    return result;
  }

  /** Refreshes owned market face packages from the server and clears cached per-package faces on explicit refresh. */
  refreshPackages(throwOnError = true): Promise<MarketFacePackage[]> {
    this.refreshingPackages ??= this.doRefreshPackages(throwOnError).finally(() => {
      this.refreshingPackages = undefined;
    });
    return this.refreshingPackages;
  }

  /** Returns stickers (including send keys) inside one market face package, caching them for the session. */
  async faces(emojiPackageId: number, forceRefresh = false): Promise<MarketFace[]> {
    if (!forceRefresh) {
      const cached = this.facesByPackage.get(emojiPackageId);
      if (cached) return [...cached];
    } else {
      this.facesByPackage.delete(emojiPackageId);
    }

    let pending = this.inFlightFaces.get(emojiPackageId);
    if (!pending) {
      pending = this.fetchPackageFaces(emojiPackageId).finally(() => {
        this.inFlightFaces.delete(emojiPackageId);
      });
      this.inFlightFaces.set(emojiPackageId, pending);
    }
    return [...(await pending)];
  }

  /** Resolves `emojiId (lowercase) -> official name` for a market face package without fetching send keys. */
  async faceNames(emojiPackageId: number): Promise<Map<string, string>> {
    const cachedNames = this.namesByPackage.get(emojiPackageId);
    if (cachedNames) return cachedNames;

    const cachedFaces = this.facesByPackage.get(emojiPackageId) ?? this.catalogByPackage.get(emojiPackageId);
    if (cachedFaces) {
      return this.indexFaceNames(emojiPackageId, cachedFaces);
    }

    const list = await this.fetchPackageCatalog(emojiPackageId);
    if (!list) return new Map();
    return this.namesByPackage.get(emojiPackageId) ?? this.indexFaceNames(emojiPackageId, list);
  }

  /** Resolves the protocol send key for one market face, reusing cached package faces/keys before querying the server. */
  async resolveFaceKey(emojiPackageId: number, emojiId: string): Promise<string | null> {
    if (!Number.isInteger(emojiPackageId) || emojiPackageId <= 0) {
      throw new AppError('bad_request', '无效的市场表情包');
    }
    const normalized = emojiId.trim();
    if (!isMarketFaceEmojiId(normalized)) {
      throw new AppError('bad_request', '无效的市场表情');
    }

    const lower = normalized.toLowerCase();
    const cachedFaces = this.facesByPackage.get(emojiPackageId);
    const matched = cachedFaces?.find((face) => face.emojiId.toLowerCase() === lower);
    if (matched?.key) return matched.key;

    const cacheKey = `${emojiPackageId}:${lower}`;
    const cachedKey = this.keyByFace.get(cacheKey);
    if (cachedKey) return cachedKey;

    if (this.client.loginState.kind !== 'online') {
      throw new AppError('precondition_failed', '尚未登录');
    }

    let pending = this.inFlightKeys.get(cacheKey);
    if (!pending) {
      pending = this.fetchSingleKey(emojiPackageId, normalized, cacheKey).finally(() => {
        this.inFlightKeys.delete(cacheKey);
      });
      this.inFlightKeys.set(cacheKey, pending);
    }
    return pending;
  }

  dispose() {
    this.disposed = true;
    this.inFlightCatalog.clear();
    this.inFlightFaces.clear();
    this.inFlightKeys.clear();
  }

  private async loadCachedPackages() {
    if (!this.cacheDir) return;
    let raw: string;
    try {
      raw = await readFile(join(this.cacheDir, packagesFile), 'utf8');
    } catch {
      return;
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      // The old bare array conflated normal tabs with magic and lost the distinction between types 1 and 2.
      // Let the next login rebuild it instead of guessing from package names or IDs.
      if (!parsed || typeof parsed !== 'object' || !('packages' in parsed) || !Array.isArray(parsed.packages)) return;
      this.setPackages(parsed.packages.flatMap((item) => parseCachedPackage(item) ?? []));
    } catch (error) {
      this.ctx.logger.warn('Cannot read cached market face packages', error);
    }
  }

  private async loadCachedCatalog() {
    if (!this.cacheDir) return;
    let raw: string;
    try {
      raw = await readFile(join(this.cacheDir, catalogFile), 'utf8');
    } catch {
      return;
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !('packages' in parsed) ||
        !parsed.packages ||
        typeof parsed.packages !== 'object' ||
        Array.isArray(parsed.packages)
      ) {
        return;
      }
      for (const [key, value] of Object.entries(parsed.packages as Record<string, unknown>)) {
        const packageId = Number(key);
        if (!Number.isInteger(packageId) || packageId <= 0 || !this.ownedPackageIds.has(packageId)) continue;
        if (!Array.isArray(value)) continue;
        const faces = value.flatMap((item) => parseCachedMarketFace(item, packageId) ?? []);
        this.catalogByPackage.set(packageId, faces);
        this.indexFaceNames(packageId, faces);
      }
    } catch (error) {
      this.ctx.logger.warn('Cannot read cached market face catalog', error);
    }
  }

  private setPackages(raw: readonly MarketFacePackage[]): boolean {
    const unique: MarketFacePackage[] = [];
    const seen = new Set<number>();
    for (const pkg of raw) {
      if (!isVisiblePackage(pkg) || seen.has(pkg.emojiPackageId)) continue;
      seen.add(pkg.emojiPackageId);
      unique.push(pkg);
    }
    this.packageList = unique;
    this.ownedPackageIds.clear();
    for (const packageId of seen) this.ownedPackageIds.add(packageId);

    for (const packageId of this.facesByPackage.keys()) {
      if (!seen.has(packageId)) this.facesByPackage.delete(packageId);
    }
    let catalogPruned = false;
    for (const packageId of this.catalogByPackage.keys()) {
      if (!seen.has(packageId)) {
        this.catalogByPackage.delete(packageId);
        catalogPruned = true;
      }
    }
    for (const packageId of this.attemptedCatalogPackages) {
      if (!seen.has(packageId)) this.attemptedCatalogPackages.delete(packageId);
    }
    return catalogPruned;
  }

  private async doRefreshPackages(throwOnError: boolean): Promise<MarketFacePackage[]> {
    if (this.client.loginState.kind !== 'online') {
      if (throwOnError) throw new AppError('precondition_failed', '尚未登录');
      return [...this.packageList];
    }
    let remote: MarketFacePackage[];
    try {
      remote = await this.client.getMarketFacePackages();
    } catch (error) {
      this.ctx.logger.warn('Cannot fetch market face packages from server', error);
      if (throwOnError) {
        if (error instanceof AppError) throw error;
        throw new AppError('bad_gateway', '获取市场表情包失败');
      }
      return [...this.packageList];
    }

    const catalogPruned = this.setPackages(remote);
    if (throwOnError) {
      this.facesByPackage.clear();
      this.attemptedCatalogPackages.clear();
    }
    this.syncedPackagesThisSession = true;

    if (this.cacheDir) {
      try {
        await mkdir(this.cacheDir, { recursive: true });
        const tmp = join(this.cacheDir, `.${packagesFile}.${randomBytes(6).toString('hex')}.tmp`);
        await writeFile(tmp, JSON.stringify({ packages: this.packageList }));
        await rename(tmp, join(this.cacheDir, packagesFile));
      } catch (error) {
        this.ctx.logger.warn('Cannot persist market face packages to disk', error);
      }
    }
    if (catalogPruned) await this.persistCatalog();
    this.ctx.emit('faces/market-packages-updated', undefined);
    this.scheduleCatalogSync(throwOnError);
    return [...this.packageList];
  }

  private scheduleCatalogSync(forceRefresh: boolean) {
    if (this.disposed || this.client.loginState.kind !== 'online') return;
    if (forceRefresh) this.pendingForceCatalogSync = true;
    if (this.syncingCatalog) return;
    const task = this.runCatalogSync().finally(() => {
      if (this.syncingCatalog === task) this.syncingCatalog = undefined;
    });
    this.syncingCatalog = task;
  }

  private async runCatalogSync() {
    while (!this.disposed && this.client.loginState.kind === 'online') {
      const force = this.pendingForceCatalogSync;
      this.pendingForceCatalogSync = false;

      const targets = this.packageList
        .map((pkg) => pkg.emojiPackageId)
        .filter((id) => force || (!this.catalogByPackage.has(id) && !this.attemptedCatalogPackages.has(id)));
      if (targets.length === 0) return;

      const queue = [...targets];
      const workerCount = Math.min(maxCatalogFetchConcurrency, queue.length);
      let updated = false;

      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (!this.disposed && this.client.loginState.kind === 'online' && queue.length > 0) {
            const packageId = queue.shift();
            if (packageId === undefined) return;
            this.attemptedCatalogPackages.add(packageId);
            const list = await this.fetchPackageCatalog(packageId, force);
            if (list && this.ownedPackageIds.has(packageId)) {
              this.catalogByPackage.set(packageId, list);
              updated = true;
            }
          }
        }),
      );

      if (updated && !this.disposed) {
        await this.persistCatalog();
        this.ctx.emit('faces/market-packages-updated', undefined);
      }

      if (!this.pendingForceCatalogSync) return;
    }
  }

  private persistCatalog(): Promise<void> {
    if (!this.cacheDir) return Promise.resolve();
    const cacheDir = this.cacheDir;
    const packages: Record<string, MarketFace[]> = {};
    for (const [packageId, list] of this.catalogByPackage) {
      if (this.ownedPackageIds.has(packageId)) {
        packages[String(packageId)] = list;
      }
    }
    const payload = JSON.stringify({ packages });
    const task = this.catalogPersistChain.then(async () => {
      try {
        await mkdir(cacheDir, { recursive: true });
        const tmp = join(cacheDir, `.${catalogFile}.${randomBytes(6).toString('hex')}.tmp`);
        await writeFile(tmp, payload);
        await rename(tmp, join(cacheDir, catalogFile));
      } catch (error) {
        this.ctx.logger.warn('Cannot persist market face catalog to disk', error);
      }
    });
    this.catalogPersistChain = task.catch(() => undefined);
    return task;
  }

  private async fetchPackageFaces(emojiPackageId: number): Promise<MarketFace[]> {
    if (this.client.loginState.kind !== 'online') {
      throw new AppError('precondition_failed', '尚未登录');
    }
    let list: MarketFace[];
    try {
      list = await this.client.getMarketFaces(emojiPackageId, true);
    } catch (error) {
      this.ctx.logger.warn(`Cannot fetch market faces for package ${emojiPackageId}`, error);
      if (error instanceof AppError) throw error;
      throw new AppError('bad_gateway', '获取市场表情包详情失败');
    }
    this.facesByPackage.set(emojiPackageId, list);
    this.indexFaceNames(emojiPackageId, list);
    for (const face of list) {
      if (face.emojiId && face.key) {
        this.keyByFace.set(`${emojiPackageId}:${face.emojiId.toLowerCase()}`, face.key);
      }
    }
    if (this.ownedPackageIds.has(emojiPackageId)) {
      this.catalogByPackage.set(emojiPackageId, list.map(stripKey));
      this.attemptedCatalogPackages.add(emojiPackageId);
      void this.persistCatalog();
    }
    return list;
  }

  private indexFaceNames(emojiPackageId: number, list: readonly MarketFace[]): Map<string, string> {
    const names = new Map<string, string>();
    for (const face of list) {
      const id = face.emojiId.trim().toLowerCase();
      const name = face.name.trim();
      if (id && name) names.set(id, name);
    }
    this.namesByPackage.set(emojiPackageId, names);
    return names;
  }

  private async fetchPackageCatalog(emojiPackageId: number, forceRefresh = false): Promise<MarketFace[] | null> {
    if (!forceRefresh) {
      const existing = this.facesByPackage.get(emojiPackageId) ?? this.catalogByPackage.get(emojiPackageId);
      if (existing) return existing.map(stripKey);
    }
    if (this.client.loginState.kind !== 'online') return null;

    let pending = this.inFlightCatalog.get(emojiPackageId);
    if (!pending) {
      pending = (async () => {
        try {
          const list = (await this.client.getMarketFaces(emojiPackageId, false)).map(stripKey);
          this.indexFaceNames(emojiPackageId, list);
          return list;
        } catch (error) {
          this.ctx.logger.warn(`Cannot fetch market face catalog for package ${emojiPackageId}`, error);
          return null;
        }
      })().finally(() => {
        this.inFlightCatalog.delete(emojiPackageId);
      });
      this.inFlightCatalog.set(emojiPackageId, pending);
    }
    return pending;
  }

  private async fetchSingleKey(emojiPackageId: number, emojiId: string, cacheKey: string): Promise<string | null> {
    if (this.client.loginState.kind !== 'online') return null;
    try {
      const keys = await this.client.getMarketFaceKeys(emojiPackageId, [emojiId]);
      const key = keys[0]?.trim() || null;
      if (key) this.keyByFace.set(cacheKey, key);
      return key;
    } catch (error) {
      this.ctx.logger.warn(`Cannot fetch market face key for ${emojiPackageId}:${emojiId}`, error);
      return null;
    }
  }
}
