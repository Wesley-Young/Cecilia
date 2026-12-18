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
const validTabTypes = new Set<MarketFaceTabType>(['normal', 'magic', 'small', 'h5-magic', 'official', 'unknown']);

function isVisiblePackage(pkg: MarketFacePackage): boolean {
  return !pkg.isHide && pkg.tabType !== 'small';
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
 * `packages.json` so tabs appear immediately after startup, and caches per-package sticker lists (including keys)
 * in memory for the current session.
 */
export class MarketFaceCache {
  private readonly ctx: ChatContext;
  private readonly client: ChatClient;
  private readonly cacheDir: string | null;

  private packageList: MarketFacePackage[] = [];
  private readonly facesByPackage = new Map<number, MarketFace[]>();
  private readonly inFlightFaces = new Map<number, Promise<MarketFace[]>>();
  private readonly namesByPackage = new Map<number, Map<string, string>>();
  private readonly inFlightNames = new Map<number, Promise<Map<string, string>>>();
  private readonly keyByFace = new Map<string, string>();
  private readonly inFlightKeys = new Map<string, Promise<string | null>>();
  private refreshingPackages: Promise<MarketFacePackage[]> | undefined;
  private syncedPackagesThisSession = false;

  constructor(ctx: ChatContext, client: ChatClient, cacheDir: string | null) {
    this.ctx = ctx;
    this.client = client;
    this.cacheDir = cacheDir;
  }

  /** Loads the last persisted owned package list from disk before login completes. */
  async loadCached() {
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

  /** Returns owned visible market face packages, syncing once from the server when uncached while online. */
  async packages(): Promise<MarketFacePackage[]> {
    if (this.packageList.length === 0 && !this.syncedPackagesThisSession && this.client.loginState.kind === 'online') {
      await this.refreshPackages(false);
    }
    return [...this.packageList];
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

    const cachedFaces = this.facesByPackage.get(emojiPackageId);
    if (cachedFaces) {
      const names = this.indexFaceNames(emojiPackageId, cachedFaces);
      return names;
    }

    let pending = this.inFlightNames.get(emojiPackageId);
    if (!pending) {
      pending = this.fetchPackageFaceNames(emojiPackageId).finally(() => {
        this.inFlightNames.delete(emojiPackageId);
      });
      this.inFlightNames.set(emojiPackageId, pending);
    }
    return pending;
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
    this.inFlightFaces.clear();
    this.inFlightNames.clear();
    this.inFlightKeys.clear();
  }

  private setPackages(raw: readonly MarketFacePackage[]) {
    const unique: MarketFacePackage[] = [];
    const seen = new Set<number>();
    for (const pkg of raw) {
      if (!isVisiblePackage(pkg) || seen.has(pkg.emojiPackageId)) continue;
      seen.add(pkg.emojiPackageId);
      unique.push(pkg);
    }
    this.packageList = unique;
    for (const packageId of this.facesByPackage.keys()) {
      if (!seen.has(packageId)) this.facesByPackage.delete(packageId);
    }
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

    this.setPackages(remote);
    if (throwOnError) this.facesByPackage.clear();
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
    this.ctx.emit('faces/market-packages-updated', undefined);
    return [...this.packageList];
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

  private async fetchPackageFaceNames(emojiPackageId: number): Promise<Map<string, string>> {
    if (this.client.loginState.kind !== 'online') return new Map();
    try {
      const list = await this.client.getMarketFaces(emojiPackageId, false);
      return this.indexFaceNames(emojiPackageId, list);
    } catch (error) {
      this.ctx.logger.warn(`Cannot fetch market face names for package ${emojiPackageId}`, error);
      return new Map();
    }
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
