import type { ImageFormat } from './segment.ts';

/** Static metadata for one QQ system face from the server's `fetchSystemFaceCatalog` / `fetchSystemFace` APIs. */
export interface FaceDetail {
  qSid: string;
  qDes: string;
  emCode: string;
  qCid: number;
  aniStickerType: number;
  aniStickerPackId: number;
  aniStickerId: number;
  baseUrl: string;
  advUrl: string;
  emojiNameAlias: string[];
  aniStickerWidth: number;
  aniStickerHeight: number;
  /** Whether the server hides this face from picker panels while keeping it resolvable for rendering. */
  isHide: boolean;
  /** Unix timestamp in seconds when this face becomes active in pickers, or 0 when unbounded. */
  startTime: number;
  /** Unix timestamp in seconds when this face expires from pickers, or 0 when unbounded. */
  endTime: number;
  interactStickerPackId: number;
  interactStickerId: number;
}

/** Category of a system face panel returned by `fetchSystemFaceCatalog`. */
export type SystemFacePanelCategory = 'other' | 'normal' | 'super' | 'red-heart' | 'unknown';

/** Kind of a group inside a system face panel. */
export type SystemFaceGroupType = 'unspecified' | 'limited-emoji' | 'unknown';

/** Optional extension button attached to a system face group by the server. */
export interface SystemFaceExtButton {
  enableButton: boolean;
  iconUrl: string;
  iconScheme: string;
  maxLineLength: number;
}

/** One named group of system faces inside a panel, in the server's display order. */
export interface SystemFaceGroup {
  groupName: string;
  emojis: FaceDetail[];
  extButton: SystemFaceExtButton | null;
  /** Unix timestamp in seconds when this group becomes active, or 0 when unbounded. */
  startTime: number;
  /** Unix timestamp in seconds when this group expires, or 0 when unbounded. */
  endTime: number;
  groupType: SystemFaceGroupType;
}

/** One panel (`normal`, `super`, or `red-heart`) in the server's system face catalog. */
export interface SystemFacePanel {
  category: SystemFacePanelCategory;
  groups: SystemFaceGroup[];
  baseUrl: string;
  advUrl: string;
}

/** Full structured system face catalog returned by `fetchSystemFaceCatalog`. */
export interface SystemFaceCatalog {
  normalPanel: SystemFacePanel;
  superPanel: SystemFacePanel;
  redHeartPanel: SystemFacePanel;
}

/** Creates an empty `SystemFaceCatalog` with initialized panel stubs. */
export function emptySystemFaceCatalog(): SystemFaceCatalog {
  return {
    normalPanel: { category: 'normal', groups: [], baseUrl: '', advUrl: '' },
    superPanel: { category: 'super', groups: [], baseUrl: '', advUrl: '' },
    redHeartPanel: { category: 'red-heart', groups: [], baseUrl: '', advUrl: '' },
  };
}

/** Normalizes a Unix timestamp (seconds, or milliseconds if unexpectedly large) into whole seconds, or 0 when unset. */
export function normalizeFaceTimestamp(timestamp: number): number {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return 0;
  return timestamp > 1e11 ? Math.floor(timestamp / 1000) : Math.floor(timestamp);
}

/** True when `nowSec` falls within a group's or face's optional `[startTime, endTime]` active window. */
export function isFaceActiveAt(bounds: { startTime: number; endTime: number }, nowSec: number): boolean {
  const start = normalizeFaceTimestamp(bounds.startTime);
  const end = normalizeFaceTimestamp(bounds.endTime);
  if (start > 0 && nowSec < start) return false;
  if (end > 0 && nowSec > end) return false;
  return true;
}

/** True when a system face should be selectable in a picker at `nowSec` (not hidden and within its active window). */
export function isFaceVisibleInPicker(
  detail: Pick<FaceDetail, 'isHide' | 'startTime' | 'endTime'>,
  nowSec: number,
): boolean {
  return !detail.isHide && isFaceActiveAt(detail, nowSec);
}

/** Merges two `FaceDetail` records for the same `qSid`, keeping non-empty metadata and unioning search aliases. */
export function mergeFaceDetail(existing: FaceDetail, incoming: FaceDetail): FaceDetail {
  const aliases =
    incoming.emojiNameAlias.length === 0
      ? existing.emojiNameAlias
      : existing.emojiNameAlias.length === 0
        ? incoming.emojiNameAlias
        : [...new Set([...existing.emojiNameAlias, ...incoming.emojiNameAlias])];
  return {
    qSid: existing.qSid,
    qDes: existing.qDes || incoming.qDes,
    emCode: existing.emCode || incoming.emCode,
    qCid: existing.qCid || incoming.qCid,
    aniStickerType: existing.aniStickerType || incoming.aniStickerType,
    aniStickerPackId: existing.aniStickerPackId || incoming.aniStickerPackId,
    aniStickerId: existing.aniStickerId || incoming.aniStickerId,
    baseUrl: existing.baseUrl || incoming.baseUrl,
    advUrl: existing.advUrl || incoming.advUrl,
    emojiNameAlias: aliases,
    aniStickerWidth: existing.aniStickerWidth || incoming.aniStickerWidth,
    aniStickerHeight: existing.aniStickerHeight || incoming.aniStickerHeight,
    isHide: existing.isHide && incoming.isHide,
    startTime: existing.startTime || incoming.startTime,
    endTime: existing.endTime || incoming.endTime,
    interactStickerPackId: existing.interactStickerPackId || incoming.interactStickerPackId,
    interactStickerId: existing.interactStickerId || incoming.interactStickerId,
  };
}

/** Indexes every face across all three panels of a `SystemFaceCatalog` by `qSid`, merging overlapping entries. */
export function indexSystemFaceCatalog(catalog: SystemFaceCatalog): Map<string, FaceDetail> {
  const map = new Map<string, FaceDetail>();
  for (const panel of [catalog.normalPanel, catalog.superPanel, catalog.redHeartPanel]) {
    for (const group of panel.groups) {
      for (const detail of group.emojis) {
        const existing = map.get(detail.qSid);
        map.set(detail.qSid, existing ? mergeFaceDetail(existing, detail) : detail);
      }
    }
  }
  return map;
}

/** Upper bound (inclusive) of system face IDs eligible for on-demand single-face lookup (`0..260`). */
export const maxOnDemandFaceId = 260;

/** True when `faceId` is an integer inside the on-demand single-face lookup range (`0..260`). */
export function isOnDemandFaceId(faceId: number): boolean {
  return Number.isInteger(faceId) && faceId >= 0 && faceId <= maxOnDemandFaceId;
}

/** Display name of a system face without QQ's leading `/` prefix. */
export function faceLabel(detail: Pick<FaceDetail, 'qSid' | 'qDes'>): string {
  const name = detail.qDes.replace(/^\/+/, '').trim();
  return name || `表情 ${detail.qSid}`;
}

/** Bracketed summary for a system face, matching the format the server sends. */
export function faceSummary(detail: Pick<FaceDetail, 'qDes'>): string {
  const name = detail.qDes.replace(/^\/+/, '').trim();
  return name ? `[${name}]` : '[表情]';
}

/** Static PNG files extracted from a face's `baseUrl` package. */
export interface FaceBaseAsset {
  /** URL path served by the app protocol for normal face PNG preview. */
  png: string | null;
  /** Larger static PNG preview for super faces (`<id>_0.png`), when present. */
  largePng: string | null;
  /** Explicit logical width for wide super faces (`aniStickerWidth`), or 0 for the default square box. */
  width: number;
  /** Explicit logical height for wide super faces (`aniStickerHeight`), or 0 for the default square box. */
  height: number;
}

/** Animated files extracted from a face's `advUrl` package. */
export interface FaceAdvAsset {
  /** URL path served by the app protocol for normal face APNG rendering. */
  apng: string | null;
  /** URL path for main Lottie JSON (super face), when present. */
  lottie: string | null;
  /** URL paths for additional Lottie variants keyed by suffix (e.g. dice `"1"`..`"6"`). */
  lottieVariants: Record<string, string>;
}

/** Maximum character length for a favorited custom face remark (`desc`). */
export const maxCustomFaceDescLength = 64;

/** One favorited custom face (sticker) entry for an account. */
export interface CustomFace {
  url: string;
  resId: string;
  md5: string;
  /** Personal remark / description assigned to this favorite sticker, or `""` when unset. */
  desc: string;
  isMarketFace: boolean;
  emojiPackageId: number | null;
  emojiId: string | null;
  /** Official market face name resolved from its package metadata when `isMarketFace` is true. */
  marketName?: string;
}

/** Locally cached image asset for one favorited custom face (sticker). */
export interface CustomFaceAsset {
  /** URL path served by the app protocol (`/custom-faces/<profileId>/<hash>.<ext>`). */
  src: string;
  format: ImageFormat;
}

/** Result of adding an image to the account's favorited custom faces. */
export interface AddCustomFaceResult {
  resId: string;
  alreadyExists: boolean;
}

/** Category of an owned QQ market face package reported by the server. */
export type MarketFaceTabType = 'normal' | 'magic' | 'small' | 'h5-magic' | 'official' | 'unknown';

/** An owned QQ market face package from `getMarketFacePackages`. */
export interface MarketFacePackage {
  emojiPackageId: number;
  name: string;
  /** Unix timestamp in seconds when the package expires, or 0 when unset. */
  expireTime: number;
  flags: number;
  wordingId: number;
  tabType: MarketFaceTabType;
  isHide: boolean;
  /** Cover image URL used for the package tab icon. */
  coverUrl: string;
}

/** One sticker inside an owned QQ market face package from `getMarketFaces`. */
export interface MarketFace {
  emojiPackageId: number;
  emojiId: string;
  name: string;
  key: string;
  width: number;
  height: number;
  isApng: boolean;
  /** Full-size sticker image URL (`raw300.gif`). */
  url: string;
}

/** Canonical cover image URL for a market face package (`200x200.png`). */
export function marketFacePackageCoverUrl(emojiPackageId: number): string {
  const bucket = ((emojiPackageId % 10) + 10) % 10;
  return `https://gxh.vip.qq.com/club/item/parcel/img/parcel/${bucket}/${emojiPackageId}/200x200.png`;
}

/** Bracketed summary text for a market face, matching the format QQ sends. */
export function marketFaceSummary(face: Pick<MarketFace, 'name'>): string {
  const name = face.name.trim();
  if (!name) return '[商城表情]';
  return name.startsWith('[') && name.endsWith(']') ? name : `[${name}]`;
}
