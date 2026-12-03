/** Static metadata for one QQ system face from the server's `getFaceDetails` catalog. */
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
}

/** Static PNG files extracted from a face's `baseUrl` package. */
export interface FaceBaseAsset {
  /** URL path served by the app protocol for normal face PNG preview. */
  png: string | null;
  /** Larger static PNG preview for super faces (`<id>_0.png`), when present. */
  largePng: string | null;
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
