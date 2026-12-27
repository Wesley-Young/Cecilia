import { serviceToken } from '@fraqjs/kernel';

import type { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import {
  type AddCustomFaceResult,
  type CustomFace,
  emptySystemFaceCatalog,
  type FaceDetail,
  faceSummary,
  indexSystemFaceCatalog,
  isOnDemandFaceId,
  type MarketFace,
  type MarketFacePackage,
  type SystemFaceCatalog,
  type SystemFaceExtButton,
  type SystemFaceGroup,
  type SystemFaceGroupType,
  type SystemFacePanel,
  type SystemFacePanelCategory,
} from '#core/model/face.ts';
import { CustomFaceIndex } from './custom.ts';
import { MarketFaceCache } from './market.ts';

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const catalogFile = 'catalog.json';
const extraFile = 'extra.json';

function normalizeFaceDetail(raw: unknown): FaceDetail | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Partial<FaceDetail>;
  if (typeof item.qSid !== 'string') return null;
  return {
    qSid: item.qSid,
    qDes: typeof item.qDes === 'string' ? item.qDes : '',
    emCode: typeof item.emCode === 'string' ? item.emCode : '',
    qCid: typeof item.qCid === 'number' ? item.qCid : 0,
    aniStickerType: typeof item.aniStickerType === 'number' ? item.aniStickerType : 0,
    aniStickerPackId: typeof item.aniStickerPackId === 'number' ? item.aniStickerPackId : 0,
    aniStickerId: typeof item.aniStickerId === 'number' ? item.aniStickerId : 0,
    baseUrl: typeof item.baseUrl === 'string' ? item.baseUrl : '',
    advUrl: typeof item.advUrl === 'string' ? item.advUrl : '',
    emojiNameAlias: Array.isArray(item.emojiNameAlias)
      ? item.emojiNameAlias.filter((alias): alias is string => typeof alias === 'string')
      : [],
    aniStickerWidth: typeof item.aniStickerWidth === 'number' ? item.aniStickerWidth : 0,
    aniStickerHeight: typeof item.aniStickerHeight === 'number' ? item.aniStickerHeight : 0,
    isHide: typeof item.isHide === 'boolean' ? item.isHide : false,
    startTime: typeof item.startTime === 'number' ? item.startTime : 0,
    endTime: typeof item.endTime === 'number' ? item.endTime : 0,
    interactStickerPackId: typeof item.interactStickerPackId === 'number' ? item.interactStickerPackId : 0,
    interactStickerId: typeof item.interactStickerId === 'number' ? item.interactStickerId : 0,
  };
}

function normalizeExtButton(raw: unknown): SystemFaceExtButton | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Partial<SystemFaceExtButton>;
  return {
    enableButton: Boolean(item.enableButton),
    iconUrl: typeof item.iconUrl === 'string' ? item.iconUrl : '',
    iconScheme: typeof item.iconScheme === 'string' ? item.iconScheme : '',
    maxLineLength: typeof item.maxLineLength === 'number' ? item.maxLineLength : 0,
  };
}

function normalizeGroupType(raw: unknown): SystemFaceGroupType {
  if (raw === 'unspecified' || raw === 'limited-emoji' || raw === 'unknown') return raw;
  return 'unknown';
}

function normalizePanelCategory(raw: unknown, fallback: SystemFacePanelCategory): SystemFacePanelCategory {
  if (raw === 'other' || raw === 'normal' || raw === 'super' || raw === 'red-heart' || raw === 'unknown') return raw;
  return fallback;
}

function normalizeSystemFaceGroup(raw: unknown): SystemFaceGroup | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Partial<SystemFaceGroup>;
  const emojis = Array.isArray(item.emojis)
    ? item.emojis.map(normalizeFaceDetail).filter((detail): detail is FaceDetail => detail !== null)
    : [];
  return {
    groupName: typeof item.groupName === 'string' ? item.groupName : '',
    emojis,
    extButton: normalizeExtButton(item.extButton),
    startTime: typeof item.startTime === 'number' ? item.startTime : 0,
    endTime: typeof item.endTime === 'number' ? item.endTime : 0,
    groupType: normalizeGroupType(item.groupType),
  };
}

function normalizeSystemFacePanel(raw: unknown, fallbackCategory: SystemFacePanelCategory): SystemFacePanel {
  if (!raw || typeof raw !== 'object') {
    return { category: fallbackCategory, groups: [], baseUrl: '', advUrl: '' };
  }
  const item = raw as Partial<SystemFacePanel>;
  const groups = Array.isArray(item.groups)
    ? item.groups.map(normalizeSystemFaceGroup).filter((group): group is SystemFaceGroup => group !== null)
    : [];
  return {
    category: normalizePanelCategory(item.category, fallbackCategory),
    groups,
    baseUrl: typeof item.baseUrl === 'string' ? item.baseUrl : '',
    advUrl: typeof item.advUrl === 'string' ? item.advUrl : '',
  };
}

function parseCachedCatalog(
  parsed: unknown,
): { catalog: SystemFaceCatalog; details: Map<string, FaceDetail>; structured: boolean } | null {
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const obj = parsed as Partial<SystemFaceCatalog>;
    if (obj.normalPanel || obj.superPanel || obj.redHeartPanel) {
      const catalog: SystemFaceCatalog = {
        normalPanel: normalizeSystemFacePanel(obj.normalPanel, 'normal'),
        superPanel: normalizeSystemFacePanel(obj.superPanel, 'super'),
        redHeartPanel: normalizeSystemFacePanel(obj.redHeartPanel, 'red-heart'),
      };
      return {
        catalog,
        details: indexSystemFaceCatalog(catalog),
        structured: true,
      };
    }
    return null;
  }

  // Legacy cache migration (v0.26.x, 2026-12-27): earlier versions persisted `catalog.json` as a flat `FaceDetail[]`
  // array from `fetchSystemFaces()`. Keep reading it for offline rendering/picking until the first online sync
  // replaces it with the structured `SystemFaceCatalog` from `fetchSystemFaceCatalog()`.
  if (Array.isArray(parsed)) {
    const list = parsed.map(normalizeFaceDetail).filter((detail): detail is FaceDetail => detail !== null);
    const details = new Map<string, FaceDetail>();
    for (const detail of list) details.set(detail.qSid, detail);
    const normal = list.filter((detail) => Boolean(detail.baseUrl) && detail.aniStickerType <= 1);
    const superFaces = list.filter(
      (detail) => Boolean(detail.advUrl) && detail.aniStickerType > 0 && detail.aniStickerId > 0,
    );
    return {
      catalog: {
        normalPanel: {
          category: 'normal',
          baseUrl: '',
          advUrl: '',
          groups: normal.length
            ? [{ groupName: '', emojis: normal, extButton: null, startTime: 0, endTime: 0, groupType: 'unspecified' }]
            : [],
        },
        superPanel: {
          category: 'super',
          baseUrl: '',
          advUrl: '',
          groups: superFaces.length
            ? [
                {
                  groupName: '',
                  emojis: superFaces,
                  extButton: null,
                  startTime: 0,
                  endTime: 0,
                  groupType: 'unspecified',
                },
              ]
            : [],
        },
        redHeartPanel: { category: 'red-heart', baseUrl: '', advUrl: '', groups: [] },
      },
      details,
      structured: false,
    };
  }
  return null;
}

/**
 * Manages remote face metadata catalogs for an account: structured system face panels (`getSystemFaceCatalog`),
 * on-demand single system faces absent from the panel catalog (`getFaceDetail`), favorited custom face URL lists,
 * and owned market face packages. Binary asset downloads and local disk caching live in the client shell.
 */
export class FaceService {
  static readonly token = serviceToken<FaceService>('cecilia/FaceService');
  private readonly ctx: ChatContext;
  private readonly client: ChatClient;
  private readonly catalogDir: string | null;
  private readonly custom: CustomFaceIndex;
  private readonly market: MarketFaceCache;

  private catalogData: SystemFaceCatalog = emptySystemFaceCatalog();
  private hasStructuredCatalog = false;
  private details = new Map<string, FaceDetail>();
  private readonly extras = new Map<string, FaceDetail>();
  private readonly missing = new Set<string>();
  private readonly pendingDetails = new Map<string, Promise<FaceDetail | null>>();
  private extraPersistChain: Promise<void> = Promise.resolve();
  private refreshing: Promise<void> | undefined;
  private syncedThisSession = false;

  constructor(
    ctx: ChatContext,
    client: ChatClient,
    catalogDir: string | null,
    customFacesDir: string | null,
    marketFacesDir: string | null,
  ) {
    this.ctx = ctx;
    this.client = client;
    this.catalogDir = catalogDir;
    this.market = new MarketFaceCache(ctx, client, marketFacesDir);
    this.custom = new CustomFaceIndex(ctx, client, customFacesDir, (packageId) => this.market.faceNames(packageId));
  }

  /** Loads persisted system face catalog, on-demand extras, custom face index, and market face packages before login. */
  async loadCachedCatalog() {
    await Promise.all([
      this.custom.loadCached(),
      this.market.loadCached(),
      this.loadCatalogFile(),
      this.loadExtrasFile(),
    ]);
  }

  private async loadCatalogFile() {
    if (!this.catalogDir) return;
    let raw: string;
    try {
      raw = await readFile(join(this.catalogDir, catalogFile), 'utf8');
    } catch {
      return;
    }
    try {
      const parsed = parseCachedCatalog(JSON.parse(raw) as unknown);
      if (!parsed) return;
      this.catalogData = parsed.catalog;
      this.hasStructuredCatalog = parsed.structured;
      this.details = parsed.details;
    } catch (error) {
      this.ctx.logger.warn('Cannot read cached face catalog', error);
    }
  }

  private async loadExtrasFile() {
    if (!this.catalogDir) return;
    let raw: string;
    try {
      raw = await readFile(join(this.catalogDir, extraFile), 'utf8');
    } catch {
      return;
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        const detail = normalizeFaceDetail(item);
        if (detail) this.extras.set(detail.qSid, detail);
      }
    } catch (error) {
      this.ctx.logger.warn('Cannot read cached extra face details', error);
    }
  }

  private async writeJsonFile(fileName: string, data: unknown, label: string) {
    if (!this.catalogDir) return;
    try {
      await mkdir(this.catalogDir, { recursive: true });
      const tmp = join(this.catalogDir, `.${fileName}.${randomBytes(6).toString('hex')}.tmp`);
      await writeFile(tmp, JSON.stringify(data));
      await rename(tmp, join(this.catalogDir, fileName));
    } catch (error) {
      this.ctx.logger.warn(`Cannot persist ${label} to disk`, error);
    }
  }

  private persistExtras(): Promise<void> {
    if (!this.catalogDir) return Promise.resolve();
    const task = this.extraPersistChain.then(() =>
      this.writeJsonFile(extraFile, [...this.extras.values()], 'extra face details'),
    );
    this.extraPersistChain = task.catch(() => undefined);
    return task;
  }

  /** Fetches the latest structured face catalog from the server, updates memory and disk, and notifies listeners. */
  refreshCatalog(): Promise<void> {
    this.refreshing ??= this.doRefreshCatalog().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async doRefreshCatalog() {
    if (this.client.loginState.kind !== 'online') return;
    let next: SystemFaceCatalog;
    try {
      next = await this.client.getSystemFaceCatalog();
    } catch (error) {
      this.ctx.logger.warn('Cannot fetch system face catalog from server', error);
      return;
    }
    const indexed = indexSystemFaceCatalog(next);
    if (indexed.size === 0) return;

    this.catalogData = next;
    this.hasStructuredCatalog = true;
    this.details = indexed;
    this.missing.clear();
    let extrasPruned = false;
    for (const key of this.extras.keys()) {
      if (this.details.has(key)) {
        this.extras.delete(key);
        extrasPruned = true;
      }
    }
    this.syncedThisSession = true;

    await this.writeJsonFile(catalogFile, next, 'face catalog');
    if (extrasPruned) await this.persistExtras();
    this.ctx.emit('faces/updated', undefined);
  }

  /** Full structured system face catalog (`normalPanel`, `superPanel`, `redHeartPanel`) from cache or the server. */
  async catalog(): Promise<SystemFaceCatalog> {
    if (
      (!this.hasStructuredCatalog || this.details.size === 0) &&
      !this.syncedThisSession &&
      this.client.loginState.kind === 'online'
    ) {
      await this.refreshCatalog();
    }
    return this.catalogData;
  }

  /**
   * Resolves one system face entry by ID. Checks the panel catalog and cached on-demand extras first; when missing
   * and within `0..260`, fetches it from the server via `getFaceDetail` (`0x9155_1`) and persists it for future use.
   */
  async detail(faceId: number): Promise<FaceDetail | null> {
    const key = String(faceId);
    const cached = this.details.get(key) ?? this.extras.get(key);
    if (cached) return cached;

    if (this.details.size === 0 && !this.syncedThisSession && this.client.loginState.kind === 'online') {
      await this.refreshCatalog();
      const afterSync = this.details.get(key) ?? this.extras.get(key);
      if (afterSync) return afterSync;
    }

    if (!isOnDemandFaceId(faceId) || this.missing.has(key) || this.client.loginState.kind !== 'online') {
      return null;
    }

    let pending = this.pendingDetails.get(key);
    if (!pending) {
      pending = this.fetchSingleDetail(key).finally(() => {
        this.pendingDetails.delete(key);
      });
      this.pendingDetails.set(key, pending);
    }
    return pending;
  }

  private async fetchSingleDetail(key: string): Promise<FaceDetail | null> {
    const cached = this.details.get(key) ?? this.extras.get(key);
    if (cached) return cached;
    if (this.client.loginState.kind !== 'online') return null;

    let detail: FaceDetail | null;
    try {
      detail = await this.client.getFaceDetail(key);
    } catch (error) {
      this.ctx.logger.warn(`Cannot fetch face detail ${key} from server`, error);
      if (this.client.loginState.kind === 'online') this.missing.add(key);
      return null;
    }
    if (!detail) {
      if (this.client.loginState.kind === 'online') this.missing.add(key);
      return null;
    }

    this.extras.set(key, detail);
    await this.persistExtras();
    return detail;
  }

  /** Synchronous lookup into the in-memory system face catalog and on-demand extras. */
  cachedDetail(faceId: string): FaceDetail | null {
    return this.details.get(faceId) ?? this.extras.get(faceId) ?? null;
  }

  /** Bracketed summary for a face id, falling back to `[表情]` when the catalog does not know it. */
  summaryOf(faceId: number): string {
    const key = String(faceId);
    const detail = this.details.get(key) ?? this.extras.get(key);
    return detail ? faceSummary(detail) : '[表情]';
  }

  /** Known favorited custom face entries for this account. */
  customList(): Promise<CustomFace[]> {
    return this.custom.list();
  }

  /** Refreshes favorited custom faces (including remarks) from the server. */
  refreshCustom(throwOnError = true): Promise<CustomFace[]> {
    return this.custom.refresh(throwOnError);
  }

  /** Uploads raw image bytes to the account's favorited custom faces and refreshes the cached list. */
  addCustomFace(data: Uint8Array): Promise<AddCustomFaceResult> {
    return this.custom.add(data);
  }

  /** Downloads a market face by its hex `emojiId` and adds it to the account's favorited custom faces. */
  addMarketFaceToCustom(emojiId: string): Promise<AddCustomFaceResult> {
    return this.custom.addMarketFace(emojiId);
  }

  /** Updates or clears (when `desc` is empty) the remark on one favorited custom face. */
  updateCustomFaceDesc(resId: string, desc: string, md5?: string): Promise<CustomFace[]> {
    return this.custom.updateDesc(resId, desc, md5);
  }

  /** Removes one or more favorited custom faces from the account. */
  deleteCustomFaces(resIds: readonly string[]): Promise<CustomFace[]> {
    return this.custom.remove(resIds);
  }

  /** Known owned market face packages for this account. */
  marketPackages(): Promise<MarketFacePackage[]> {
    return this.market.packages();
  }

  /** Refreshes owned market face packages from the server. */
  refreshMarketPackages(throwOnError = true): Promise<MarketFacePackage[]> {
    return this.market.refreshPackages(throwOnError);
  }

  /** Key-free sticker metadata across all owned market face packages (used for composer suggestions). */
  marketCatalog(): Promise<MarketFace[]> {
    return this.market.catalog();
  }

  /** Stickers (including keys needed to send) inside one owned market face package. */
  marketFaces(emojiPackageId: number, forceRefresh = false): Promise<MarketFace[]> {
    return this.market.faces(emojiPackageId, forceRefresh);
  }

  /** Resolves the protocol send key for a single market face (used when sending favorited market faces natively). */
  marketFaceKey(emojiPackageId: number, emojiId: string): Promise<string | null> {
    return this.market.resolveFaceKey(emojiPackageId, emojiId);
  }

  dispose() {
    this.market.dispose();
  }
}
