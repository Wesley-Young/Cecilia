import type {
  GroupAlbum as AcidifyGroupAlbum,
  GroupAlbumMediaPageBatch as AcidifyGroupAlbumBatch,
  GroupAlbumMediaImage as AcidifyGroupAlbumImage,
  GroupAlbumLbs as AcidifyGroupAlbumLbs,
  GroupAlbumMediaLikeInfo as AcidifyGroupAlbumLikeInfo,
  GroupAlbumMedia as AcidifyGroupAlbumMedia,
  GroupAlbumMediaPage as AcidifyGroupAlbumMediaPage,
  GroupAlbumMediaType as AcidifyGroupAlbumMediaType,
  GroupAlbumPage as AcidifyGroupAlbumPage,
  GroupAlbumMediaPhotoSpec as AcidifyGroupAlbumPhotoSpec,
  GroupAlbumMediaPicUrl as AcidifyGroupAlbumPicUrl,
  GroupAlbumUser as AcidifyGroupAlbumUser,
  GroupAlbumMediaVideo as AcidifyGroupAlbumVideo,
} from '@acidify/core';

import type {
  GroupAlbum,
  GroupAlbumBatch,
  GroupAlbumImage,
  GroupAlbumLbs,
  GroupAlbumLikeInfo,
  GroupAlbumMedia,
  GroupAlbumMediaPage,
  GroupAlbumMediaType,
  GroupAlbumPage,
  GroupAlbumPhotoSpec,
  GroupAlbumPicUrl,
  GroupAlbumUser,
  GroupAlbumVideo,
} from '#core/model/group-album.ts';
import { normalizeQzoneNickname } from '#core/model/qzone.ts';
import { normalizeRemoteImageUrl } from './common.ts';
import type { QzoneIdentityHooks } from './qzone.ts';

const groupAlbumMediaTypes: Record<AcidifyGroupAlbumMediaType['name'], GroupAlbumMediaType> = {
  IMAGE: 'image',
  VIDEO: 'video',
  UNKNOWN: 'unknown',
};

const groupAlbumPhotoSpecs: Record<AcidifyGroupAlbumPhotoSpec['name'], GroupAlbumPhotoSpec> = {
  ORIGIN: 'origin',
  BIG: 'big',
  MEDIUM: 'medium',
  SMALL: 'small',
  THUMB: 'thumb',
  CURRENT: 'current',
  DOWNLOAD: 'download',
  UNKNOWN: 'unknown',
};

function parsePositiveUin(raw: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return 0;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

function toGroupAlbumUser(
  user: AcidifyGroupAlbumUser | null | undefined,
  fallbackUin: number,
  identities?: QzoneIdentityHooks,
): GroupAlbumUser | null {
  if (!user && fallbackUin <= 0) return null;
  const uid = user?.uid.trim() ?? '';
  let uin = user ? Number(user.uin) : 0;
  if (uin <= 0 && fallbackUin > 0) uin = fallbackUin;
  if (uin > 0 && uid) {
    identities?.recordIdentity?.(uin, uid);
  } else if (uin <= 0 && uid) {
    uin = identities?.resolveUin?.(uid) ?? 0;
  }
  const nickname = normalizeQzoneNickname(user?.nickname);
  if (uin <= 0 && !uid && !nickname) return null;
  return { uin, ...(uid ? { uid } : {}), nickname };
}

function toGroupAlbumPicUrl(item: AcidifyGroupAlbumPicUrl): GroupAlbumPicUrl | null {
  const url = normalizeRemoteImageUrl(item.url);
  if (!url) return null;
  return {
    spec: groupAlbumPhotoSpecs[item.spec.name],
    url,
    width: item.width,
    height: item.height,
  };
}

function toGroupAlbumImage(image: AcidifyGroupAlbumImage): GroupAlbumImage {
  const urls = image.urls.flatMap((entry) => {
    const mapped = toGroupAlbumPicUrl(entry);
    return mapped ? [mapped] : [];
  });
  const defaultUrl = image.defaultUrl ? toGroupAlbumPicUrl(image.defaultUrl) : null;
  return {
    name: image.name,
    sloc: image.sloc,
    lloc: image.lloc,
    urls,
    defaultUrl,
    isGif: image.isGif,
    hasRaw: image.hasRaw,
  };
}

function toGroupAlbumVideo(video: AcidifyGroupAlbumVideo): GroupAlbumVideo {
  const urls = video.urls.flatMap((entry) => {
    const mapped = toGroupAlbumPicUrl(entry);
    return mapped ? [mapped] : [];
  });
  return {
    id: video.id,
    url: normalizeRemoteImageUrl(video.url),
    cover: video.cover ? toGroupAlbumImage(video.cover) : null,
    width: video.width,
    height: video.height,
    duration: Number(video.duration),
    urls,
  };
}

function toGroupAlbumLbs(lbs: AcidifyGroupAlbumLbs): GroupAlbumLbs | null {
  const location = lbs.location.trim();
  const address = lbs.address.trim();
  if (!location && !address) return null;
  return { location, address };
}

function toGroupAlbumLikeInfo(like: AcidifyGroupAlbumLikeInfo): GroupAlbumLikeInfo {
  return {
    key: like.key,
    count: like.count,
    liked: like.liked,
  };
}

function toGroupAlbumMedia(media: AcidifyGroupAlbumMedia, identities?: QzoneIdentityHooks): GroupAlbumMedia {
  const fallbackUin = parsePositiveUin(media.uploader);
  return {
    type: groupAlbumMediaTypes[media.type.name],
    image: media.image ? toGroupAlbumImage(media.image) : null,
    video: media.video ? toGroupAlbumVideo(media.video) : null,
    desc: media.desc.trim(),
    lbs: media.lbs ? toGroupAlbumLbs(media.lbs) : null,
    uploader: media.uploader,
    uploadUser: toGroupAlbumUser(media.uploadUser, fallbackUin, identities),
    batchId: String(media.batchId),
    uploadTime: Number(media.uploadTime),
    uploadOrder: media.uploadOrder,
    shootTime: Number(media.shootTime),
    like: media.like ? toGroupAlbumLikeInfo(media.like) : null,
    commentCount: media.commentCount,
    isLivePhoto: media.isLivePhoto,
    clientKey: media.clientKey,
    fileSize: Number(media.fileSize),
  };
}

function toGroupAlbum(album: AcidifyGroupAlbum, identities?: QzoneIdentityHooks): GroupAlbum {
  return {
    albumId: album.albumId,
    owner: album.owner,
    name: album.name,
    desc: album.desc.trim(),
    createTime: Number(album.createTime),
    modifyTime: Number(album.modifyTime),
    lastUploadTime: Number(album.lastUploadTime),
    uploadNumber: Number(album.uploadNumber),
    cover: album.cover ? toGroupAlbumMedia(album.cover, identities) : null,
    creator: toGroupAlbumUser(album.creator, 0, identities),
    topFlag: Number(album.topFlag),
    allowShare: album.allowShare,
    sortType: album.sortType,
  };
}

function toGroupAlbumBatch(batch: AcidifyGroupAlbumBatch, identities?: QzoneIdentityHooks): GroupAlbumBatch {
  return {
    batchId: String(batch.batchId),
    desc: batch.desc.trim(),
    showTime: batch.showTime.trim(),
    user: toGroupAlbumUser(batch.user, 0, identities),
    lbs: batch.lbs ? toGroupAlbumLbs(batch.lbs) : null,
    medias: batch.medias.map((media) => toGroupAlbumMedia(media, identities)),
    originUploadNumber: Number(batch.originUploadNumber),
    uploadNumber: Number(batch.uploadNumber),
    subTitle: batch.subTitle.trim(),
    dayTime: Number(batch.dayTime),
  };
}

export function toGroupAlbumPage(page: AcidifyGroupAlbumPage, identities?: QzoneIdentityHooks): GroupAlbumPage {
  return {
    albums: page.albums.map((album) => toGroupAlbum(album, identities)),
    nextAttachInfo: page.nextAttachInfo ?? null,
  };
}

export function toGroupAlbumMediaPage(
  page: AcidifyGroupAlbumMediaPage,
  identities?: QzoneIdentityHooks,
): GroupAlbumMediaPage {
  return {
    album: page.album ? toGroupAlbum(page.album, identities) : null,
    batches: page.batches.map((batch) => toGroupAlbumBatch(batch, identities)),
    medias: page.medias.map((media) => toGroupAlbumMedia(media, identities)),
    prevAttachInfo: page.prevAttachInfo ?? null,
    nextAttachInfo: page.nextAttachInfo ?? null,
    mediaIndex: page.mediaIndex,
    totalCount: page.totalCount,
  };
}
