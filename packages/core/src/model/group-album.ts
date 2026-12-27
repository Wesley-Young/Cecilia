/** Size variant reported by QQ's group album image URL table. */
export type GroupAlbumPhotoSpec = 'origin' | 'big' | 'medium' | 'small' | 'thumb' | 'current' | 'download' | 'unknown';

export type GroupAlbumMediaType = 'image' | 'video' | 'unknown';

export interface GroupAlbumPicUrl {
  spec: GroupAlbumPhotoSpec;
  url: string;
  width: number;
  height: number;
}

export interface GroupAlbumImage {
  name: string;
  sloc: string;
  lloc: string;
  urls: GroupAlbumPicUrl[];
  defaultUrl: GroupAlbumPicUrl | null;
  isGif: boolean;
  hasRaw: boolean;
}

export interface GroupAlbumVideo {
  id: string;
  url: string;
  cover: GroupAlbumImage | null;
  width: number;
  height: number;
  /** Video duration in seconds (0 when unavailable). */
  duration: number;
  urls: GroupAlbumPicUrl[];
}

export interface GroupAlbumLbs {
  location: string;
  address: string;
}

export interface GroupAlbumUser {
  uin: number;
  uid?: string | undefined;
  nickname: string;
}

export interface GroupAlbumLikeInfo {
  key: string;
  count: number;
  liked: boolean;
}

export interface GroupAlbumMedia {
  type: GroupAlbumMediaType;
  image: GroupAlbumImage | null;
  video: GroupAlbumVideo | null;
  desc: string;
  lbs: GroupAlbumLbs | null;
  uploader: string;
  uploadUser: GroupAlbumUser | null;
  /** Server batch ID as decimal string (may exceed `Number.MAX_SAFE_INTEGER`). */
  batchId: string;
  /** Unix timestamp in seconds (0 when unavailable). */
  uploadTime: number;
  uploadOrder: number;
  /** Unix timestamp in seconds (0 when unavailable). */
  shootTime: number;
  like: GroupAlbumLikeInfo | null;
  commentCount: number;
  isLivePhoto: boolean;
  clientKey: string;
  fileSize: number;
}

export interface GroupAlbum {
  albumId: string;
  owner: string;
  name: string;
  desc: string;
  /** Unix timestamp in seconds (0 when unavailable). */
  createTime: number;
  /** Unix timestamp in seconds (0 when unavailable). */
  modifyTime: number;
  /** Unix timestamp in seconds (0 when unavailable). */
  lastUploadTime: number;
  uploadNumber: number;
  cover: GroupAlbumMedia | null;
  creator: GroupAlbumUser | null;
  topFlag: number;
  allowShare: boolean;
  sortType: number;
}

export interface GroupAlbumBatch {
  /** Server batch ID as decimal string (may exceed `Number.MAX_SAFE_INTEGER`). */
  batchId: string;
  desc: string;
  showTime: string;
  user: GroupAlbumUser | null;
  lbs: GroupAlbumLbs | null;
  medias: GroupAlbumMedia[];
  originUploadNumber: number;
  uploadNumber: number;
  subTitle: string;
  /** Unix timestamp in seconds (0 when unavailable). */
  dayTime: number;
}

export interface GroupAlbumPage {
  albums: GroupAlbum[];
  nextAttachInfo: string | null;
}

export interface GroupAlbumMediaPage {
  album: GroupAlbum | null;
  batches: GroupAlbumBatch[];
  medias: GroupAlbumMedia[];
  prevAttachInfo: string | null;
  nextAttachInfo: string | null;
  mediaIndex: number;
  totalCount: number;
}

const thumbSpecOrder: readonly GroupAlbumPhotoSpec[] = [
  'medium',
  'small',
  'big',
  'current',
  'thumb',
  'origin',
  'download',
  'unknown',
];

const fullSpecOrder: readonly GroupAlbumPhotoSpec[] = [
  'origin',
  'big',
  'download',
  'current',
  'medium',
  'small',
  'thumb',
  'unknown',
];

function pickImageVariant(
  image: GroupAlbumImage | null | undefined,
  order: readonly GroupAlbumPhotoSpec[],
): GroupAlbumPicUrl | null {
  if (!image) return null;
  const candidates = image.urls.filter((entry) => entry.url.length > 0);
  for (const spec of order) {
    const matched = candidates.find((entry) => entry.spec === spec);
    if (matched) return matched;
  }
  if (image.defaultUrl?.url) return image.defaultUrl;
  return candidates[0] ?? null;
}

/** Picks a balanced preview variant for album cover tiles and photo grids. */
export function pickGroupAlbumImageThumb(image: GroupAlbumImage | null | undefined): GroupAlbumPicUrl | null {
  return pickImageVariant(image, thumbSpecOrder);
}

/** Picks the highest-resolution variant suitable for the fullscreen image viewer. */
export function pickGroupAlbumImageFull(image: GroupAlbumImage | null | undefined): GroupAlbumPicUrl | null {
  return pickImageVariant(image, fullSpecOrder);
}

/** Resolves the cover thumbnail variant for either a photo or video album item. */
export function pickGroupAlbumMediaThumb(media: GroupAlbumMedia | null | undefined): GroupAlbumPicUrl | null {
  if (!media) return null;
  if (media.type === 'video') {
    return pickGroupAlbumImageThumb(media.video?.cover) ?? pickGroupAlbumImageThumb(media.image);
  }
  return pickGroupAlbumImageThumb(media.image) ?? pickGroupAlbumImageThumb(media.video?.cover);
}

/** Resolves the primary playback URL for a group album video, falling back to `video.urls`. */
export function pickGroupAlbumVideoUrl(video: GroupAlbumVideo | null | undefined): string {
  if (!video) return '';
  if (video.url) return video.url;
  return video.urls.find((entry) => entry.url.length > 0)?.url ?? '';
}

/** Builds a stable deduplication key for a group album media item across pages and batches. */
export function groupAlbumMediaKey(media: GroupAlbumMedia, fallbackIndex: number): string {
  const imageId = media.image?.lloc || media.image?.sloc;
  if (imageId) return `img:${imageId}`;
  if (media.video?.id) return `vid:${media.video.id}`;
  if (media.clientKey) return `key:${media.clientKey}`;
  const thumbUrl = pickGroupAlbumMediaThumb(media)?.url;
  if (thumbUrl) return `url:${thumbUrl}`;
  const videoUrl = pickGroupAlbumVideoUrl(media.video);
  if (videoUrl) return `vurl:${videoUrl}`;
  return `idx:${media.batchId}:${media.uploadTime}:${media.uploadOrder}:${fallbackIndex}`;
}
