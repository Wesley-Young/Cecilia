import { serviceToken } from '@fraqjs/kernel';

import type { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import {
  type AddCustomFaceResult,
  type CustomFace,
  type FaceDetail,
  faceSummary,
  isOnDemandFaceId,
  type MarketFace,
  type MarketFacePackage,
} from '#core/model/face.ts';
import { CustomFaceIndex } from './custom.ts';
import { MarketFaceCache } from './market.ts';

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const catalogFile = 'catalog.json';
const extraFile = 'extra.json';

/**
 * Manages remote face metadata catalogs for an account: system faces (`getFaceDetails`), on-demand single system
 * faces absent from the panel catalog (`getFaceDetail`), favorited custom face URL lists, and owned market face
 * packages. Binary asset downloads and local disk caching live in the client shell.
 */
export class FaceService {
  static readonly token = serviceToken<FaceService>('cecilia/FaceService');
  private readonly ctx: ChatContext;
  private readonly client: ChatClient;
  private readonly catalogDir: string | null;
  private readonly custom: CustomFaceIndex;
  private readonly market: MarketFaceCache;

  private readonly details = new Map<string, FaceDetail>();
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
      this.loadDetailsFile(catalogFile, this.details, 'cached face catalog'),
      this.loadDetailsFile(extraFile, this.extras, 'cached extra face details'),
    ]);
  }

  private async loadDetailsFile(fileName: string, target: Map<string, FaceDetail>, label: string) {
    if (!this.catalogDir) return;
    const path = join(this.catalogDir, fileName);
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
          target.set(detail.qSid, detail);
        }
      }
    } catch (error) {
      this.ctx.logger.warn(`Cannot read ${label}`, error);
    }
  }

  private async writeDetailsFile(fileName: string, list: FaceDetail[], label: string) {
    if (!this.catalogDir) return;
    try {
      await mkdir(this.catalogDir, { recursive: true });
      const tmp = join(this.catalogDir, `.${fileName}.${randomBytes(6).toString('hex')}.tmp`);
      await writeFile(tmp, JSON.stringify(list));
      await rename(tmp, join(this.catalogDir, fileName));
    } catch (error) {
      this.ctx.logger.warn(`Cannot persist ${label} to disk`, error);
    }
  }

  private persistExtras(): Promise<void> {
    if (!this.catalogDir) return Promise.resolve();
    const task = this.extraPersistChain.then(() =>
      this.writeDetailsFile(extraFile, [...this.extras.values()], 'extra face details'),
    );
    this.extraPersistChain = task.catch(() => undefined);
    return task;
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
    this.missing.clear();
    let extrasPruned = false;
    for (const key of this.extras.keys()) {
      if (this.details.has(key)) {
        this.extras.delete(key);
        extrasPruned = true;
      }
    }
    this.syncedThisSession = true;

    await this.writeDetailsFile(catalogFile, list, 'face catalog');
    if (extrasPruned) await this.persistExtras();
    this.ctx.emit('faces/updated', undefined);
  }

  /** All known system face entries from cache or the server. */
  async catalog(): Promise<FaceDetail[]> {
    if (this.details.size === 0 && !this.syncedThisSession && this.client.loginState.kind === 'online') {
      await this.refreshCatalog();
    }
    return [...this.details.values()];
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
