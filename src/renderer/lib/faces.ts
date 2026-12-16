import { type FaceDetail, isOnDemandFaceId } from '@acidify/cecilia-core/model/face';
import { extractMarketFaceEmojiId } from '@acidify/cecilia-core/model/segment';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { useInViewport, useWindowActive } from './animation.ts';
import { useMediaQuery } from './media.ts';
import { type CoreInputs, core, shell } from './rpc.ts';

const catalogIndex = new WeakMap<readonly FaceDetail[], Map<string, FaceDetail>>();
const catalogEmCodeIndex = new WeakMap<readonly FaceDetail[], Map<string, FaceDetail>>();

function normalizeEmCode(code: string): string {
  return code.trim().replace(/^e/i, '');
}

/** Looks up one system face entry in the catalog in O(1) time via a cached per-array index. */
export function findFaceDetail(catalog: readonly FaceDetail[] | undefined, faceId: number): FaceDetail | undefined {
  if (!catalog) return undefined;
  let byId = catalogIndex.get(catalog);
  if (!byId) {
    byId = new Map<string, FaceDetail>();
    for (const detail of catalog) byId.set(detail.qSid, detail);
    catalogIndex.set(catalog, byId);
  }
  return byId.get(String(faceId));
}

/**
 * Looks up one system face entry in the catalog by its Qzone/QQ `emCode` (with or without a leading `e`).
 * Used to upgrade Qzone's degraded `qzone/em/eXXX.gif` system faces to Cecilia's locally cached QQ face assets.
 */
export function findFaceDetailByEmCode(
  catalog: readonly FaceDetail[] | undefined,
  code: string,
): FaceDetail | undefined {
  if (!catalog) return undefined;
  const normalized = normalizeEmCode(code);
  if (!normalized) return undefined;

  let byEmCode = catalogEmCodeIndex.get(catalog);
  if (!byEmCode) {
    byEmCode = new Map<string, FaceDetail>();
    for (const detail of catalog) {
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
 * (`faces.detail`) for missing IDs in `0..260` (legacy/hidden faces omitted from the panel catalog).
 */
export function useFaceDetail(faceId: number | null) {
  const enabled = faceId !== null;
  const catalogQuery = useQuery(
    core.faces.catalog.queryOptions(undefined, {
      enabled,
      select: (list) => (faceId !== null ? findFaceDetail(list, faceId) : undefined),
    }),
  );
  const catalogDetail = catalogQuery.data;
  const needsExtra = enabled && catalogQuery.isSuccess && catalogDetail === undefined && isOnDemandFaceId(faceId);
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
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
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
