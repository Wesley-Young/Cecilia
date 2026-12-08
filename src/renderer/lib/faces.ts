import type { FaceDetail } from '#core/model/face.ts';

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
