import { useQuery } from '@tanstack/react-query';

import { type FaceDetail, isOnDemandFaceId } from '#core/model/face.ts';
import { core } from './rpc.ts';

const catalogIndex = new WeakMap<readonly FaceDetail[], Map<string, FaceDetail>>();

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
