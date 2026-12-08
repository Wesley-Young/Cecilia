import { serviceToken } from '@fraqjs/kernel';

import type { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { type FaceDetail, faceSummary, type MarketFace, type MarketFacePackage } from '#core/model/face.ts';
import { CustomFaceIndex } from './custom.ts';
import { MarketFaceCache } from './market.ts';

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const catalogFile = 'catalog.json';

/**
 * Manages remote face metadata catalogs for an account: system faces (`getFaceDetails`), favorited custom face
 * URL lists, and owned market face packages. Binary asset downloads and local disk caching live in the client shell.
 */
export class FaceService {
  static readonly token = serviceToken<FaceService>('cecilia/FaceService');
  private readonly ctx: ChatContext;
  private readonly client: ChatClient;
  private readonly catalogDir: string | null;
  private readonly custom: CustomFaceIndex;
  private readonly market: MarketFaceCache;

  private readonly details = new Map<string, FaceDetail>();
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
    this.custom = new CustomFaceIndex(ctx, client, customFacesDir);
    this.market = new MarketFaceCache(ctx, client, marketFacesDir);
  }

  /** Loads persisted system face catalog, custom face index, and market face packages from disk before login. */
  async loadCachedCatalog() {
    await Promise.all([this.custom.loadCached(), this.market.loadCached()]);
    if (!this.catalogDir) return;
    const path = join(this.catalogDir, catalogFile);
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

    if (this.catalogDir) {
      try {
        await mkdir(this.catalogDir, { recursive: true });
        const tmp = join(this.catalogDir, `.${catalogFile}.${randomBytes(6).toString('hex')}.tmp`);
        await writeFile(tmp, JSON.stringify(list));
        await rename(tmp, join(this.catalogDir, catalogFile));
      } catch (error) {
        this.ctx.logger.warn('Cannot persist face catalog to disk', error);
      }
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

  dispose() {
    this.market.dispose();
  }
}
