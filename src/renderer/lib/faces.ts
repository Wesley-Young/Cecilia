import {
  type CustomFace,
  type CustomFaceAsset,
  type FaceDetail,
  faceLabel,
  faceSummary,
  indexSystemFaceCatalog,
  isFaceActiveAt,
  isFaceVisibleInPicker,
  isValidFaceId,
  type MarketFace,
  marketFaceSummary,
  normalizeFaceTimestamp,
  type SystemFaceCatalog,
  type SystemFacePanel,
} from '@acidify/cecilia-core/model/face';
import { extractMarketFaceEmojiId, type ImageFormat, maxImageSize } from '@acidify/cecilia-core/model/segment';
import { marketFacePreviewUrl, type SystemFaceItem } from '@acidify/cecilia-model';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useState, useSyncExternalStore } from 'react';

import { useInViewport, useWindowActive } from './animation.ts';
import { useReducedMotion } from './media.ts';
import { type CoreInputs, core, queryClient, shell, shellClient } from './rpc.ts';

export { marketFacePreviewUrl };

const numericFaceId = /^\d+$/;
const recentNormalFacesKey = 'cecilia:recent-faces';
const maxRecentNormalFaces = 16;
const recentNormalFaceListeners = new Set<() => void>();

function readRecentNormalFaces(): readonly number[] {
  try {
    const raw = localStorage.getItem(recentNormalFacesKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const ids: number[] = [];
    for (const item of parsed) {
      if (typeof item === 'number' && Number.isInteger(item) && item >= 0 && !ids.includes(item)) {
        ids.push(item);
        if (ids.length >= maxRecentNormalFaces) break;
      }
    }
    return ids;
  } catch {
    return [];
  }
}

let recentNormalFaces: readonly number[] = readRecentNormalFaces();

function subscribeRecentNormalFaces(listener: () => void): () => void {
  recentNormalFaceListeners.add(listener);
  return () => {
    recentNormalFaceListeners.delete(listener);
  };
}

export function getRecentNormalFaces(): readonly number[] {
  return recentNormalFaces;
}

export function recordRecentNormalFace(faceId: number): void {
  const next = [faceId, ...recentNormalFaces.filter((id) => id !== faceId)].slice(0, maxRecentNormalFaces);
  recentNormalFaces = next;
  try {
    localStorage.setItem(recentNormalFacesKey, JSON.stringify(next));
  } catch {
    // Keep the in-memory list when storage is unavailable.
  }
  for (const listener of recentNormalFaceListeners) listener();
}

export function useRecentNormalFaces(): readonly number[] {
  return useSyncExternalStore(subscribeRecentNormalFaces, () => recentNormalFaces);
}

export interface FaceItem {
  faceId: number;
  label: string;
  summary: string;
  searchNames: readonly string[];
  /** Exact `FaceDetail` from the owning panel group (or merged cross-panel metadata for fallback items). */
  detail?: FaceDetail;
}

export interface FaceSection {
  id: string;
  /** Server-provided group name (or fallback section label), or empty string when unnamed. */
  name: string;
  isLimited: boolean;
  /** Normalized Unix timestamp in seconds when this group expires, or 0 when unbounded. */
  endTime: number;
  items: FaceItem[];
}

function isNotStartedAt(bounds: { startTime: number }, nowSec: number): boolean {
  const start = normalizeFaceTimestamp(bounds.startTime);
  return start > 0 && nowSec < start;
}

function buildFaceItem(faceId: number, detail: FaceDetail): FaceItem {
  const label = faceLabel(detail);
  return {
    faceId,
    label,
    summary: faceSummary(detail),
    searchNames: [label, ...detail.emojiNameAlias],
    detail,
  };
}

function parseSelectableFaceId(qSid: string, maxFaceId: number | undefined): number | null {
  if (!numericFaceId.test(qSid)) return null;
  const faceId = Number(qSid);
  if (!Number.isSafeInteger(faceId) || (maxFaceId !== undefined && faceId > maxFaceId)) return null;
  return faceId;
}

function collectPanelSectionsWithFallback(
  catalog: SystemFaceCatalog | undefined,
  config: {
    primaryPanel: (catalog: SystemFaceCatalog) => SystemFacePanel;
    secondaryPanels: (catalog: SystemFaceCatalog) => readonly SystemFacePanel[];
    acceptSamePanel: (detail: FaceDetail) => boolean;
    acceptCrossPanel: (detail: FaceDetail) => boolean;
    fallbackName: string;
    nowSec: number;
    maxFaceId?: number;
  },
): FaceSection[] {
  if (!catalog) return [];
  const { primaryPanel, secondaryPanels, acceptSamePanel, acceptCrossPanel, fallbackName, nowSec, maxFaceId } = config;
  const primary = primaryPanel(catalog);
  const sections: FaceSection[] = [];
  const activeIds = new Set<number>();

  // 1. Active, picker-visible groups from the primary panel in server order.
  for (const [index, group] of primary.groups.entries()) {
    if (!isFaceActiveAt(group, nowSec)) continue;
    const items: FaceItem[] = [];
    const seenInGroup = new Set<number>();
    for (const detail of group.emojis) {
      if (!isFaceVisibleInPicker(detail, nowSec) || !acceptSamePanel(detail)) continue;
      const faceId = parseSelectableFaceId(detail.qSid, maxFaceId);
      if (faceId === null || seenInGroup.has(faceId)) continue;
      seenInGroup.add(faceId);
      activeIds.add(faceId);
      items.push(buildFaceItem(faceId, detail));
    }
    if (items.length === 0) continue;
    sections.push({
      id: `group-${index}`,
      name: group.groupName.trim(),
      isLimited: group.groupType === 'limited-emoji',
      endTime: normalizeFaceTimestamp(group.endTime),
      items,
    });
  }

  // 2. Fallback section for catalog entries omitted from the active primary panel: hidden/expired entries from the
  //    primary panel first, then compatible entries from secondary panels and cached on-demand extras (skipping
  //    not-yet-started entries).
  const fallbackItems: FaceItem[] = [];
  const seenFallback = new Set<number>(activeIds);

  for (const group of primary.groups) {
    if (isNotStartedAt(group, nowSec)) continue;
    for (const detail of group.emojis) {
      if (isNotStartedAt(detail, nowSec) || !acceptSamePanel(detail)) continue;
      const faceId = parseSelectableFaceId(detail.qSid, maxFaceId);
      if (faceId === null || seenFallback.has(faceId)) continue;
      seenFallback.add(faceId);
      fallbackItems.push(buildFaceItem(faceId, detail));
    }
  }

  const mergedById = getCatalogIndex(catalog);
  for (const panel of secondaryPanels(catalog)) {
    for (const group of panel.groups) {
      if (isNotStartedAt(group, nowSec)) continue;
      for (const detail of group.emojis) {
        if (isNotStartedAt(detail, nowSec)) continue;
        const faceId = parseSelectableFaceId(detail.qSid, maxFaceId);
        if (faceId === null || seenFallback.has(faceId)) continue;
        const resolved = mergedById.get(detail.qSid) ?? detail;
        if (!acceptCrossPanel(resolved)) continue;
        seenFallback.add(faceId);
        fallbackItems.push(buildFaceItem(faceId, resolved));
      }
    }
  }

  if (catalog.extras && catalog.extras.length > 0) {
    const extraFallback: FaceItem[] = [];
    for (const detail of catalog.extras) {
      if (isNotStartedAt(detail, nowSec)) continue;
      const faceId = parseSelectableFaceId(detail.qSid, maxFaceId);
      if (faceId === null || seenFallback.has(faceId)) continue;
      const resolved = mergedById.get(detail.qSid) ?? detail;
      if (!acceptCrossPanel(resolved)) continue;
      seenFallback.add(faceId);
      extraFallback.push(buildFaceItem(faceId, resolved));
    }
    extraFallback.sort((a, b) => a.faceId - b.faceId);
    fallbackItems.push(...extraFallback);
  }

  if (fallbackItems.length > 0) {
    sections.push({
      id: 'fallback',
      name: fallbackName,
      isLimited: false,
      endTime: 0,
      items: fallbackItems,
    });
  }

  return sections;
}

/** Flattens panel sections into a deduplicated item list preserving first-seen server order. */
export function flattenFaceSections(sections: readonly FaceSection[]): FaceItem[] {
  const items: FaceItem[] = [];
  const seen = new Set<number>();
  for (const section of sections) {
    for (const item of section.items) {
      if (seen.has(item.faceId)) continue;
      seen.add(item.faceId);
      items.push(item);
    }
  }
  return items;
}

/**
 * Extracts active `normalPanel` groups in server order, followed by a bottom fallback section containing hidden,
 * expired, and cross-panel compatible small faces omitted from the active groups.
 */
export function toNormalFaceSections(
  catalog: SystemFaceCatalog | undefined,
  options?: { maxFaceId?: number; nowSec?: number },
): FaceSection[] {
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  return collectPanelSectionsWithFallback(catalog, {
    primaryPanel: (cat) => cat.normalPanel,
    secondaryPanels: (cat) => [cat.redHeartPanel, cat.superPanel],
    acceptSamePanel: (detail) => Boolean(detail.baseUrl),
    acceptCrossPanel: (detail) => Boolean(detail.baseUrl) && detail.aniStickerType <= 1,
    fallbackName: '其他表情',
    nowSec,
    maxFaceId: options?.maxFaceId,
  });
}

/** Extracts small-sendable faces (active `normalPanel` groups first, then fallback entries) in display order. */
export function toNormalFaceItems(
  catalog: SystemFaceCatalog | undefined,
  maxFaceId?: number,
  nowSec?: number,
): FaceItem[] {
  return flattenFaceSections(toNormalFaceSections(catalog, { maxFaceId, nowSec }));
}

/**
 * Extracts active `superPanel` groups with playable sticker metadata in server order, followed by a bottom fallback
 * section containing hidden, expired, and cross-panel compatible super faces.
 */
export function toSuperFaceSections(catalog: SystemFaceCatalog | undefined, nowSec: number): FaceSection[] {
  return collectPanelSectionsWithFallback(catalog, {
    primaryPanel: (cat) => cat.superPanel,
    secondaryPanels: (cat) => [cat.normalPanel, cat.redHeartPanel],
    acceptSamePanel: (detail) =>
      Boolean(detail.advUrl || detail.baseUrl) && detail.aniStickerType > 0 && detail.aniStickerId > 0,
    acceptCrossPanel: (detail) => Boolean(detail.advUrl) && detail.aniStickerType > 0 && detail.aniStickerId > 0,
    fallbackName: '其他超级表情',
    nowSec,
  });
}

interface SystemFaceItemsCache {
  catalog: SystemFaceCatalog;
  maxFaceId: number | undefined;
  minuteBucket: number;
  items: readonly SystemFaceItem[];
}

let cachedSystemFaceItems: SystemFaceItemsCache | undefined;

/** Extracts selectable normal system faces (active groups first, then fallback), memoized per catalog and minute bucket. */
export function toSystemFaceItems(
  catalog: SystemFaceCatalog,
  maxFaceId?: number,
  nowSec = Math.floor(Date.now() / 1000),
): readonly SystemFaceItem[] {
  const minuteBucket = Math.floor(nowSec / 60);
  if (
    cachedSystemFaceItems &&
    cachedSystemFaceItems.catalog === catalog &&
    cachedSystemFaceItems.maxFaceId === maxFaceId &&
    cachedSystemFaceItems.minuteBucket === minuteBucket
  ) {
    return cachedSystemFaceItems.items;
  }
  const items: SystemFaceItem[] = toNormalFaceItems(catalog, maxFaceId, nowSec).map((item) => ({
    faceId: item.faceId,
    label: item.label,
    summary: item.summary,
    aliases: [...(item.detail?.emojiNameAlias ?? [])],
  }));
  cachedSystemFaceItems = { catalog, maxFaceId, minuteBucket, items };
  return items;
}

/** Resolves and caches a local display URL for one favorited custom face, with explicit reload support. */
export function useCustomFaceAsset(url: string, enabled = true) {
  const [attempt, setAttempt] = useState(0);
  const accountsQuery = useQuery(shell.accounts.state.queryOptions(undefined, { enabled }));
  const accountId = accountsQuery.data?.activeId ?? null;
  const assetQuery = useQuery(
    shell.media.customFace.queryOptions(
      { accountId: accountId ?? '', url },
      { enabled: enabled && accountId !== null },
    ),
  );
  const reloadMutation = useMutation(
    shell.media.reloadCustomFace.mutationOptions({
      onSuccess: (next, variables) => {
        queryClient.setQueryData(shell.media.customFace.queryKey({ accountId: variables.accountId, url }), next);
        setAttempt((count) => count + 1);
      },
    }),
  );

  const asset = assetQuery.data;
  const src = asset ? (attempt > 0 ? `${asset.src}?r=${attempt}` : asset.src) : undefined;
  const isReloading = reloadMutation.isPending || (assetQuery.isFetching && !asset);
  const isError = !isReloading && (reloadMutation.isError || assetQuery.isError);
  const isPending = enabled && !isError && (isReloading || accountId === null || assetQuery.isPending);
  const { mutate: triggerReload } = reloadMutation;
  const reload = useCallback(() => {
    if (!accountId || isReloading) return;
    triggerReload({ accountId, url });
  }, [accountId, isReloading, triggerReload, url]);

  return { asset, src, isPending, isError, isReloading, reload };
}

const catalogIndex = new WeakMap<SystemFaceCatalog, Map<string, FaceDetail>>();
const catalogEmCodeIndex = new WeakMap<SystemFaceCatalog, Map<string, FaceDetail>>();

function normalizeEmCode(code: string): string {
  return code.trim().replace(/^e/i, '');
}

function getCatalogIndex(catalog: SystemFaceCatalog): Map<string, FaceDetail> {
  let byId = catalogIndex.get(catalog);
  if (!byId) {
    byId = indexSystemFaceCatalog(catalog);
    catalogIndex.set(catalog, byId);
  }
  return byId;
}

/** Looks up one system face entry across all panels of the catalog in O(1) time via a cached index. */
export function findFaceDetail(catalog: SystemFaceCatalog | undefined, faceId: number): FaceDetail | undefined {
  if (!catalog) return undefined;
  return getCatalogIndex(catalog).get(String(faceId));
}

/**
 * Looks up one system face entry in the catalog by its Qzone/QQ `emCode` (with or without a leading `e`).
 * Used to upgrade Qzone's degraded `qzone/em/eXXX.gif` system faces to Cecilia's locally cached QQ face assets.
 */
export function findFaceDetailByEmCode(catalog: SystemFaceCatalog | undefined, code: string): FaceDetail | undefined {
  if (!catalog) return undefined;
  const normalized = normalizeEmCode(code);
  if (!normalized) return undefined;

  let byEmCode = catalogEmCodeIndex.get(catalog);
  if (!byEmCode) {
    byEmCode = new Map<string, FaceDetail>();
    for (const detail of getCatalogIndex(catalog).values()) {
      const key = normalizeEmCode(detail.emCode);
      if (!key) continue;
      const existing = byEmCode.get(key);
      if (!existing || (!existing.baseUrl && !existing.advUrl && (detail.baseUrl || detail.advUrl))) {
        byEmCode.set(key, detail);
      }
    }
    catalogEmCodeIndex.set(catalog, byEmCode);
  }

  const exact = byEmCode.get(normalized);
  if (exact) return exact;

  // Modern QQ system faces (`qSid >= 260`) assign `emCode = 10000 + qSid`; only fall back to `qSid` when that entry
  // does not already declare a different `emCode`.
  if (/^1\d{4}$/.test(normalized)) {
    const faceId = Number(normalized) - 10000;
    if (faceId >= 260) {
      const candidate = findFaceDetail(catalog, faceId);
      if (candidate && !normalizeEmCode(candidate.emCode)) {
        return candidate;
      }
    }
  }
  return undefined;
}

/** Resolves a system face from the cached panel catalog by Qzone/QQ `emCode` (e.g. `e105` or `105`). */
export function useFaceDetailByEmCode(code: string | null) {
  const enabled = Boolean(code);
  const catalogQuery = useQuery(
    core.faces.catalog.queryOptions(undefined, {
      enabled,
      select: (list) => (code ? findFaceDetailByEmCode(list, code) : undefined),
    }),
  );
  return {
    detail: catalogQuery.data,
    isPending: enabled && catalogQuery.isPending,
  };
}

/**
 * Resolves metadata for a single system face ID from the panel catalog, falling back to an on-demand server lookup
 * (`faces.detail`) when absent from the cached panel catalog.
 */
export function useFaceDetail(faceId: number | null) {
  const enabled = faceId !== null && isValidFaceId(faceId);
  const catalogQuery = useQuery(
    core.faces.catalog.queryOptions(undefined, {
      enabled,
      select: (list) => (faceId !== null ? findFaceDetail(list, faceId) : undefined),
    }),
  );
  const catalogDetail = catalogQuery.data;
  const needsExtra = enabled && catalogQuery.isSuccess && catalogDetail === undefined;
  const extraQuery = useQuery(core.faces.detail.queryOptions({ faceId: faceId ?? 0 }, { enabled: needsExtra }));
  return {
    detail: catalogDetail ?? extraQuery.data ?? undefined,
    isPending: enabled && (catalogQuery.isPending || (needsExtra && extraQuery.isPending)),
  };
}

export function faceBaseInput(detail: FaceDetail | undefined) {
  return {
    qSid: detail?.qSid ?? '',
    url: detail?.baseUrl ?? '',
    width: detail?.aniStickerWidth ?? 0,
    height: detail?.aniStickerHeight ?? 0,
  };
}

export function faceAdvInput(detail: FaceDetail | undefined) {
  return {
    qSid: detail?.qSid ?? '',
    url: detail?.advUrl ?? '',
  };
}

export type CustomFaceSource = CoreInputs['faces']['customAdd'];

const recentCustomFacesKey = 'cecilia:recent-custom-faces';
const maxRecentCustomFaces = 32;
const recentCustomFaceListeners = new Set<() => void>();

function readRecentCustomFaces(): readonly string[] {
  try {
    const raw = localStorage.getItem(recentCustomFacesKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const ids: string[] = [];
    for (const item of parsed) {
      if (typeof item === 'string' && item && !ids.includes(item)) {
        ids.push(item);
        if (ids.length >= maxRecentCustomFaces) break;
      }
    }
    return ids;
  } catch {
    return [];
  }
}

let recentCustomFaces: readonly string[] = readRecentCustomFaces();

function subscribeRecentCustomFaces(listener: () => void): () => void {
  recentCustomFaceListeners.add(listener);
  return () => {
    recentCustomFaceListeners.delete(listener);
  };
}

/** Canonical dedup key (`<emojiPackageId>:<emojiIdLower>`) for identifying one market face across favorites and catalogs. */
export function marketFaceIdentityKey(emojiPackageId: number, emojiId: string): string {
  return `${emojiPackageId}:${emojiId.trim().toLowerCase()}`;
}

/** Namespaced recency key stored alongside custom face `resId`s in `recentCustomFaces`. */
export function marketFaceRecentKey(face: Pick<MarketFace, 'emojiPackageId' | 'emojiId'>): string {
  return `market:${marketFaceIdentityKey(face.emojiPackageId, face.emojiId)}`;
}

function recordRecentStickerKey(key: string): void {
  const normalized = key.trim();
  if (!normalized) return;
  const next = [normalized, ...recentCustomFaces.filter((id) => id !== normalized)].slice(0, maxRecentCustomFaces);
  recentCustomFaces = next;
  try {
    localStorage.setItem(recentCustomFacesKey, JSON.stringify(next));
  } catch {
    // Keep the in-memory list when storage is unavailable.
  }
  for (const listener of recentCustomFaceListeners) listener();
}

/** Records a recently sent/inserted favorited custom face `resId` so suggestions rank it ahead of ties. */
export function recordRecentCustomFace(resId: string | undefined): void {
  if (!resId) return;
  recordRecentStickerKey(resId);
}

/** Records a recently sent market face so suggestions rank it ahead of ties. */
export function recordRecentMarketFace(face: Pick<MarketFace, 'emojiPackageId' | 'emojiId'>): void {
  if (!Number.isInteger(face.emojiPackageId) || face.emojiPackageId <= 0 || !face.emojiId.trim()) return;
  recordRecentStickerKey(marketFaceRecentKey(face));
}

/** Subscribes to recently used favorited custom face `resId`s, newest first. */
export function useRecentCustomFaces(): readonly string[] {
  return useSyncExternalStore(subscribeRecentCustomFaces, () => recentCustomFaces);
}

const remarkTokenSeparator = /[\s,，、/;；|]+/;

/** Splits a custom face remark into searchable aliases (full remark plus individual tokens when separated). */
export function customFaceSearchNames(desc: string): readonly string[] {
  const trimmed = desc.trim();
  if (!trimmed) return [];
  const tokens = trimmed.split(remarkTokenSeparator).filter(Boolean);
  if (tokens.length <= 1) return [trimmed];
  return [...new Set([trimmed, ...tokens])];
}

export interface LoadedCustomFaceImage {
  blob: Blob;
  data: Uint8Array;
  format: ImageFormat;
  width: number;
  height: number;
  asset: CustomFaceAsset;
}

/** Loads a cached favorited custom face image and decodes its dimensions so it can be sent or inserted into the composer. */
export async function loadCustomFaceImage(url: string, preloaded?: CustomFaceAsset): Promise<LoadedCustomFaceImage> {
  const accountId =
    queryClient.getQueryData(shell.accounts.state.queryKey())?.activeId ??
    (await queryClient.fetchQuery(shell.accounts.state.queryOptions())).activeId;
  if (!accountId) throw new Error('尚未选择账号');

  let asset = preloaded ?? (await queryClient.fetchQuery(shell.media.customFace.queryOptions({ accountId, url })));
  let response = await fetch(asset.src);
  if (!response.ok) {
    asset = await shellClient.media.reloadCustomFace.mutate({ accountId, url });
    queryClient.setQueryData(shell.media.customFace.queryKey({ accountId, url }), asset);
    response = await fetch(`${asset.src}?r=${Date.now()}`);
  }
  if (!response.ok) throw new Error('无法读取表情包缓存');

  const blob = await response.blob();
  if (blob.size > maxImageSize) throw new Error('图片不能超过 30 MB');
  const bitmap = await createImageBitmap(blob);
  const { width, height } = bitmap;
  bitmap.close();
  const data = new Uint8Array(await blob.arrayBuffer());
  return { blob, data, format: asset.format, width, height, asset };
}

export interface ResolvedCustomFaceSendPayload {
  content: CoreInputs['messages']['send']['content'];
  source: 'custom-face' | 'market-face';
}

/**
 * Builds the outgoing message payload for a favorited custom face. Favorited market faces resolve their send key
 * and send natively as `market-face` segments, falling back to a sticker image if the key cannot be resolved.
 */
export async function resolveCustomFaceSendPayload(
  face: CustomFace,
  preloaded?: CustomFaceAsset,
): Promise<ResolvedCustomFaceSendPayload> {
  if (face.isMarketFace && face.emojiPackageId && face.emojiPackageId > 0 && face.emojiId) {
    try {
      const key = await queryClient.fetchQuery(
        core.faces.marketFaceKey.queryOptions(
          { emojiPackageId: face.emojiPackageId, emojiId: face.emojiId },
          { staleTime: 10 * 60_000 },
        ),
      );
      if (key) {
        return {
          content: [
            {
              type: 'market-face',
              emojiId: face.emojiId,
              emojiPackageId: face.emojiPackageId,
              key,
              summary: marketFaceSummary({ name: face.marketName ?? '' }),
            },
          ],
          source: 'market-face',
        };
      }
    } catch {
      // Fall back to sending the cached sticker image when the market face key is unavailable.
    }
  }
  const { data, format, width, height } = await loadCustomFaceImage(face.url, preloaded);
  return {
    content: [
      {
        type: 'image',
        data,
        format,
        width,
        height,
        subType: 'sticker',
      },
    ],
    source: 'custom-face',
  };
}

/**
 * Builds the outgoing `market-face` payload for an owned market face, resolving its protocol send key on demand
 * when it came from the key-free catalog.
 */
export async function resolveMarketFaceSendPayload(face: MarketFace): Promise<ResolvedCustomFaceSendPayload> {
  const key =
    face.key.trim() ||
    (
      await queryClient.fetchQuery(
        core.faces.marketFaceKey.queryOptions(
          { emojiPackageId: face.emojiPackageId, emojiId: face.emojiId },
          { staleTime: 10 * 60_000 },
        ),
      )
    )?.trim();
  if (!key) throw new Error('该表情暂时无法发送');
  return {
    content: [
      {
        type: 'market-face',
        emojiId: face.emojiId,
        emojiPackageId: face.emojiPackageId,
        key,
        summary: marketFaceSummary(face),
      },
    ],
    source: 'market-face',
  };
}

/** Builds the `faces.customAdd` payload for a chat image or market face, or undefined when unsupported. */
export function customFaceSourceOf(
  target:
    | { type: 'image'; fileId: string }
    | { type: 'market-face'; emojiId?: string; url?: string }
    | { type: 'url'; url: string },
): CustomFaceSource | undefined {
  if (target.type === 'image') {
    return target.fileId ? { type: 'image', fileId: target.fileId } : undefined;
  }
  if (target.type === 'market-face') {
    const emojiId = extractMarketFaceEmojiId(target);
    return emojiId ? { type: 'market-face', emojiId } : undefined;
  }
  return undefined;
}

/**
 * Resolves the display image `src` for a normal QQ system face, upgrading from static PNG to APNG while the
 * element is in the viewport of an active window (unless `animated` is false or reduced motion is preferred).
 */
export function useAnimatedFace(faceId: number, animated = true) {
  const reducedMotion = useReducedMotion();
  const animate = animated && !reducedMotion;
  const windowActive = useWindowActive(animate);
  const [inViewport, viewportRef] = useInViewport(animate);
  const shouldPlay = animate && windowActive && inViewport;

  const { detail, isPending: detailPending } = useFaceDetail(faceId);
  const baseQuery = useQuery(
    shell.media.faceBase.queryOptions(faceBaseInput(detail), { enabled: Boolean(detail?.baseUrl) }),
  );
  const advQuery = useQuery(
    shell.media.faceAdv.queryOptions(faceAdvInput(detail), { enabled: shouldPlay && Boolean(detail?.advUrl) }),
  );

  const [brokenSrcs, setBrokenSrcs] = useState<readonly string[]>([]);
  const isBroken = (src: string | null | undefined): src is string =>
    typeof src === 'string' && brokenSrcs.includes(src);
  const markBroken = (src: string) => {
    setBrokenSrcs((previous) => (previous.includes(src) ? previous : [...previous, src]));
  };

  const basePng = baseQuery.data?.png ?? null;
  const baseLargePng = baseQuery.data?.largePng ?? null;
  const advApng = advQuery.data?.apng ?? null;

  // Swap APNG back to static PNG whenever offscreen or unfocused to halt Chromium's animated image repainting.
  const candidates = shouldPlay ? [advApng, basePng, baseLargePng] : [basePng, baseLargePng, advApng];
  const src = candidates.find((candidate): candidate is string => Boolean(candidate) && !isBroken(candidate)) ?? null;
  const loading =
    !src &&
    (detailPending ||
      (Boolean(detail?.baseUrl) && baseQuery.isPending) ||
      (shouldPlay && Boolean(detail?.advUrl) && advQuery.isPending));

  return {
    detail,
    src,
    loading,
    markBroken,
    ref: animate ? viewportRef : undefined,
  };
}
