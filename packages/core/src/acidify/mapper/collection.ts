import {
  type CollectionAuthor as AcidifyCollectionAuthor,
  type CollectionContent as AcidifyCollectionContent,
  type CollectionCreateResult as AcidifyCollectionCreateResult,
  type CollectionCustomGroupListGroup as AcidifyCollectionCustomGroup,
  type CollectionCustomGroupList as AcidifyCollectionCustomGroupList,
  type CollectionDeleteResult as AcidifyCollectionDeleteResult,
  type CollectionEditResult as AcidifyCollectionEditResult,
  type CollectionFileDownloadInfo as AcidifyCollectionFileDownloadInfo,
  type CollectionFileInfo as AcidifyCollectionFileInfo,
  type CollectionFullItem as AcidifyCollectionFullItem,
  type CollectionGroupMappingPageMapping as AcidifyCollectionGroupMapping,
  type CollectionGroupMappingPage as AcidifyCollectionGroupMappingPage,
  type CollectionItem as AcidifyCollectionItem,
  type CollectionPage as AcidifyCollectionPage,
  type CollectionPicInfo as AcidifyCollectionPicInfo,
  type CollectionContentRichMedia as AcidifyCollectionRichMediaContent,
  type CollectionContentRichMediaItem as AcidifyCollectionRichMediaItem,
  type CollectionContentRichMediaSection as AcidifyCollectionRichMediaSection,
  type CollectionSummary as AcidifyCollectionSummary,
  type CollectionUserInfo as AcidifyCollectionUserInfo,
  type CollectionAuthorInput,
  type CollectionContentInput,
  type CollectionFileInfoInput,
  type CollectionItemInput,
  CollectionItemType,
  type CollectionMediaAttachmentInput,
  CollectionOrderType,
  type CollectionPicInfoInput,
  type CollectionSummaryInput,
} from '@acidify/core';

import { fromBytesMediaSource } from '#core/acidify/spi.ts';
import type {
  CollectionAuthor,
  CollectionContent,
  CollectionCreateResult,
  CollectionCustomGroup,
  CollectionCustomGroupList,
  CollectionDeleteResult,
  CollectionEditResult,
  CollectionFileDownloadInfo,
  CollectionFileInfo,
  CollectionFullItem,
  CollectionGroupMapping,
  CollectionGroupMappingPage,
  CollectionItem,
  CollectionKind,
  CollectionMediaUpload,
  CollectionOrder,
  CollectionPage,
  CollectionPicInfo,
  CollectionRichMediaContent,
  CollectionRichMediaItem,
  CollectionRichMediaSection,
  CollectionSummary,
  CollectionUserInfo,
} from '#core/model/collection.ts';

export function fromCollectionOrder(order?: CollectionOrder): CollectionOrderType {
  return order === 'asc' ? CollectionOrderType.ASCENDING : CollectionOrderType.DESCENDING;
}

export function fromCollectionMediaUpload(media: CollectionMediaUpload): CollectionMediaAttachmentInput {
  switch (media.type) {
    case 'image':
      return {
        type: 'image',
        source: fromBytesMediaSource(media.data),
        width: Math.max(1, Math.trunc(media.width)),
        height: Math.max(1, Math.trunc(media.height)),
        fileName: media.fileName ?? '',
        note: media.note ?? '',
      };
    case 'file':
      return {
        type: 'file',
        source: fromBytesMediaSource(media.data),
        fileName: media.fileName,
      };
    case 'video':
      return {
        type: 'video',
        source: fromBytesMediaSource(media.data),
        fileName: media.fileName,
        duration: Math.max(0, Math.trunc(media.duration)),
        cover: media.cover ? fromBytesMediaSource(media.cover) : null,
        coverWidth: media.coverWidth ?? 0,
        coverHeight: media.coverHeight ?? 0,
        format: media.format ?? 0,
        title: media.title ?? '',
      };
    case 'audio':
      return {
        type: 'audio',
        source: fromBytesMediaSource(media.data),
        duration: Math.max(0, Math.trunc(media.duration)),
        fileName: media.fileName ?? '',
        note: media.note ?? '',
        stt: media.stt ?? '',
      };
  }
}

function toCollectionKind(type: CollectionItemType): CollectionKind {
  switch (type.name) {
    case 'TEXT':
      return 'text';
    case 'LINK':
      return 'link';
    case 'GALLERY':
      return 'gallery';
    case 'AUDIO':
      return 'audio';
    case 'VIDEO':
      return 'video';
    case 'FILE':
      return 'file';
    case 'LOCATION':
      return 'location';
    case 'RICH_MEDIA':
      return 'rich_media';
    default:
      return 'unknown';
  }
}

function fromCollectionKind(kind: CollectionKind): CollectionItemType {
  switch (kind) {
    case 'text':
      return CollectionItemType.TEXT;
    case 'link':
      return CollectionItemType.LINK;
    case 'gallery':
      return CollectionItemType.GALLERY;
    case 'audio':
      return CollectionItemType.AUDIO;
    case 'video':
      return CollectionItemType.VIDEO;
    case 'file':
      return CollectionItemType.FILE;
    case 'location':
      return CollectionItemType.LOCATION;
    case 'rich_media':
      return CollectionItemType.RICH_MEDIA;
    default:
      return CollectionItemType.UNKNOWN;
  }
}

function toCollectionAuthor(author: AcidifyCollectionAuthor): CollectionAuthor {
  return {
    type: author.type,
    numId: Number(author.numId),
    strId: author.strId,
    groupId: Number(author.groupId),
    groupName: author.groupName,
    uid: author.uid,
  };
}

function fromCollectionAuthor(author: CollectionAuthor): CollectionAuthorInput {
  return {
    type: author.type,
    numId: BigInt(Math.trunc(author.numId)),
    strId: author.strId,
    groupId: BigInt(Math.trunc(author.groupId)),
    groupName: author.groupName,
    uid: author.uid,
  };
}

function toCollectionPicInfo(pic: AcidifyCollectionPicInfo): CollectionPicInfo {
  return {
    uri: pic.uri,
    md5: pic.md5,
    sha1: pic.sha1,
    name: pic.name,
    note: pic.note,
    width: pic.width,
    height: pic.height,
    size: pic.size,
    type: pic.type,
    owner: pic.owner ? toCollectionAuthor(pic.owner) : null,
    picId: pic.picId,
  };
}

function fromCollectionPicInfo(pic: CollectionPicInfo): CollectionPicInfoInput {
  return {
    uri: pic.uri,
    md5: pic.md5,
    sha1: pic.sha1,
    name: pic.name,
    note: pic.note,
    width: pic.width,
    height: pic.height,
    size: pic.size,
    type: pic.type,
    owner: pic.owner ? fromCollectionAuthor(pic.owner) : null,
    picId: pic.picId,
  };
}

function toCollectionFileInfo(file: AcidifyCollectionFileInfo): CollectionFileInfo {
  return {
    src: file.src,
    uid: Number(file.uid),
    bid: file.bid,
    fid: file.fid,
    name: file.name,
    size: Number(file.size),
    md5: file.md5,
    sha1: file.sha1,
    category: file.category,
    ntUid: file.ntUid,
  };
}

export function fromCollectionFileInfo(file: CollectionFileInfo): CollectionFileInfoInput {
  return {
    src: file.src,
    uid: BigInt(Math.trunc(file.uid)),
    bid: file.bid,
    fid: file.fid,
    name: file.name,
    size: BigInt(Math.trunc(file.size)),
    md5: file.md5,
    sha1: file.sha1,
    category: file.category,
    ntUid: file.ntUid,
  };
}

function toCollectionSummary(summary: AcidifyCollectionSummary): CollectionSummary {
  return {
    text: summary.text ? { brief: summary.text.brief, hasEmoji: summary.text.hasEmoji } : null,
    link: summary.link
      ? {
          url: summary.link.url,
          title: summary.link.title,
          publisher: summary.link.publisher,
          brief: summary.link.brief,
          picList: summary.link.picList.map(toCollectionPicInfo),
          type: summary.link.type,
          resourceUrl: summary.link.resourceUrl,
        }
      : null,
    gallery: summary.gallery
      ? {
          picList: summary.gallery.picList.map(toCollectionPicInfo),
          notes: summary.gallery.notes,
        }
      : null,
    audio: summary.audio
      ? {
          duration: summary.audio.duration,
          stt: summary.audio.stt,
          note: summary.audio.note,
        }
      : null,
    video: summary.video
      ? {
          title: summary.video.title,
          duration: summary.video.duration,
          format: summary.video.format,
          category: summary.video.category,
          previewType: summary.video.previewType,
          previewPicInfo: summary.video.previewPicInfo ? toCollectionPicInfo(summary.video.previewPicInfo) : null,
          storeType: summary.video.storeType,
          storeFileInfo: summary.video.storeFileInfo ? toCollectionFileInfo(summary.video.storeFileInfo) : null,
        }
      : null,
    file: summary.file
      ? {
          fileInfo: summary.file.fileInfo ? toCollectionFileInfo(summary.file.fileInfo) : null,
          srcFileInfo: summary.file.srcFileInfo ? toCollectionFileInfo(summary.file.srcFileInfo) : null,
        }
      : null,
    location: summary.location
      ? {
          name: summary.location.name,
          latitude: summary.location.latitude,
          longitude: summary.location.longitude,
          altitude: summary.location.altitude,
          address: summary.location.address,
          note: summary.location.note,
        }
      : null,
    richMedia: summary.richMedia
      ? {
          title: summary.richMedia.title,
          subTitle: summary.richMedia.subTitle,
          brief: summary.richMedia.brief,
          picList: summary.richMedia.picList.map(toCollectionPicInfo),
          contentType: summary.richMedia.contentType,
          originalUri: summary.richMedia.originalUri,
          publisher: summary.richMedia.publisher,
          richMediaVersion: summary.richMedia.richMediaVersion,
        }
      : null,
  };
}

function fromCollectionSummary(summary: CollectionSummary): CollectionSummaryInput {
  return {
    text: summary.text ? { brief: summary.text.brief, hasEmoji: summary.text.hasEmoji } : null,
    link: summary.link
      ? {
          url: summary.link.url,
          title: summary.link.title,
          publisher: summary.link.publisher,
          brief: summary.link.brief,
          picList: summary.link.picList.map(fromCollectionPicInfo),
          type: summary.link.type,
          resourceUrl: summary.link.resourceUrl,
        }
      : null,
    gallery: summary.gallery
      ? {
          picList: summary.gallery.picList.map(fromCollectionPicInfo),
          notes: summary.gallery.notes,
        }
      : null,
    audio: summary.audio
      ? {
          duration: summary.audio.duration,
          stt: summary.audio.stt,
          note: summary.audio.note,
        }
      : null,
    video: summary.video
      ? {
          title: summary.video.title,
          duration: summary.video.duration,
          format: summary.video.format,
          category: summary.video.category,
          previewType: summary.video.previewType,
          previewPicInfo: summary.video.previewPicInfo ? fromCollectionPicInfo(summary.video.previewPicInfo) : null,
          storeType: summary.video.storeType,
          storeFileInfo: summary.video.storeFileInfo ? fromCollectionFileInfo(summary.video.storeFileInfo) : null,
        }
      : null,
    file: summary.file
      ? {
          fileInfo: summary.file.fileInfo ? fromCollectionFileInfo(summary.file.fileInfo) : null,
          srcFileInfo: summary.file.srcFileInfo ? fromCollectionFileInfo(summary.file.srcFileInfo) : null,
        }
      : null,
    location: summary.location
      ? {
          name: summary.location.name,
          latitude: summary.location.latitude,
          longitude: summary.location.longitude,
          altitude: summary.location.altitude,
          address: summary.location.address,
          note: summary.location.note,
        }
      : null,
    richMedia: summary.richMedia
      ? {
          title: summary.richMedia.title,
          subTitle: summary.richMedia.subTitle,
          brief: summary.richMedia.brief,
          picList: summary.richMedia.picList.map(fromCollectionPicInfo),
          contentType: summary.richMedia.contentType,
          originalUri: summary.richMedia.originalUri,
          publisher: summary.richMedia.publisher,
          richMediaVersion: summary.richMedia.richMediaVersion,
        }
      : null,
  };
}

function toCollectionItem(item: AcidifyCollectionItem): CollectionItem {
  return {
    cid: item.cid,
    type: toCollectionKind(item.type),
    rawType: item.rawType,
    status: item.status,
    author: toCollectionAuthor(item.author),
    bid: item.bid,
    category: item.category,
    createTime: Number(item.createTime),
    collectTime: Number(item.collectTime),
    modifyTime: Number(item.modifyTime),
    sequence: item.sequence.toString(),
    bizKey: item.bizKey,
    bizDataList: [...item.bizDataList],
    summary: item.summary ? toCollectionSummary(item.summary) : null,
    shareUrl: item.shareUrl,
    customGroupId: item.customGroupId,
    securityBeat: item.securityBeat,
    qzoneUgcKey: item.qzoneUgcKey,
  };
}

export function fromCollectionItem(item: CollectionItem): CollectionItemInput {
  let sequence = 0n;
  try {
    sequence = BigInt(item.sequence || '0');
  } catch {
    sequence = 0n;
  }
  return {
    cid: item.cid,
    type: fromCollectionKind(item.type),
    rawType: item.rawType,
    status: item.status,
    author: fromCollectionAuthor(item.author),
    bid: item.bid,
    category: item.category,
    createTime: BigInt(Math.trunc(item.createTime)),
    collectTime: BigInt(Math.trunc(item.collectTime)),
    modifyTime: BigInt(Math.trunc(item.modifyTime)),
    sequence,
    bizKey: item.bizKey,
    bizDataList: [...item.bizDataList],
    summary: item.summary ? fromCollectionSummary(item.summary) : null,
    shareUrl: item.shareUrl,
    customGroupId: item.customGroupId,
    securityBeat: item.securityBeat,
    qzoneUgcKey: item.qzoneUgcKey,
  };
}

function toCollectionRichMediaItem(item: AcidifyCollectionRichMediaItem): CollectionRichMediaItem {
  return {
    type: item.type,
    paragraph: item.paragraph
      ? {
          text: item.paragraph.text,
          style: item.paragraph.style
            ? {
                style1: item.paragraph.style.style1,
                style2: item.paragraph.style.style2,
                style3: item.paragraph.style.style3,
                style4: item.paragraph.style.style4,
              }
            : null,
        }
      : null,
    anchor: item.anchor ? { text: item.anchor.text, url: item.anchor.url } : null,
    picInfo: item.picInfo ? toCollectionPicInfo(item.picInfo) : null,
  };
}

function toCollectionRichMediaSection(section: AcidifyCollectionRichMediaSection): CollectionRichMediaSection {
  return { items: section.items.map(toCollectionRichMediaItem) };
}

function toCollectionRichMediaContent(content: AcidifyCollectionRichMediaContent): CollectionRichMediaContent {
  return {
    sections: content.sections.map(toCollectionRichMediaSection),
    rawData: content.rawData,
    bizDataList: [...content.bizDataList],
    picList: content.picList.map(toCollectionPicInfo),
    fileList: content.fileList.map(toCollectionFileInfo),
  };
}

export function toCollectionContent(content: AcidifyCollectionContent): CollectionContent {
  return {
    text: content.text ? { data: content.text.data, hasEmoji: content.text.hasEmoji } : null,
    audio: content.audio
      ? {
          dataBase64: Buffer.from(
            content.audio.data.buffer,
            content.audio.data.byteOffset,
            content.audio.data.byteLength,
          ).toString('base64'),
        }
      : null,
    richMedia: content.richMedia ? toCollectionRichMediaContent(content.richMedia) : null,
  };
}

export function fromCollectionContent(content: CollectionContent): CollectionContentInput {
  let audioData: Int8Array | null = null;
  if (content.audio) {
    const raw = Buffer.from(content.audio.dataBase64, 'base64');
    audioData = new Int8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  return {
    text: content.text ? { data: content.text.data, hasEmoji: content.text.hasEmoji } : null,
    audio: audioData ? { data: audioData } : null,
    richMedia: content.richMedia
      ? {
          sections: content.richMedia.sections.map((section) => ({
            items: section.items.map((item) => ({
              type: item.type,
              paragraph: item.paragraph
                ? {
                    text: item.paragraph.text,
                    style: item.paragraph.style ? { ...item.paragraph.style } : null,
                  }
                : null,
              anchor: item.anchor ? { text: item.anchor.text, url: item.anchor.url } : null,
              picInfo: item.picInfo ? fromCollectionPicInfo(item.picInfo) : null,
            })),
          })),
          rawData: content.richMedia.rawData,
          bizDataList: [...content.richMedia.bizDataList],
          picList: content.richMedia.picList.map(fromCollectionPicInfo),
          fileList: content.richMedia.fileList.map(fromCollectionFileInfo),
        }
      : null,
  };
}

export function toCollectionFullItem(full: AcidifyCollectionFullItem): CollectionFullItem {
  return {
    item: full.item ? toCollectionItem(full.item) : null,
    content: full.content ? toCollectionContent(full.content) : null,
  };
}

export function toCollectionPage(page: AcidifyCollectionPage): CollectionPage {
  return {
    items: page.items.map(toCollectionItem),
    totalCount: page.totalCount,
    hasMore: page.hasMore,
    nextStartTime: page.nextStartTime === null || page.nextStartTime === undefined ? null : Number(page.nextStartTime),
  };
}

function toCollectionCustomGroup(group: AcidifyCollectionCustomGroup): CollectionCustomGroup {
  return {
    groupId: group.groupId,
    name: group.name,
    createTime: Number(group.createTime),
    modifyTime: Number(group.modifyTime),
    totalCount: group.totalCount,
  };
}

export function toCollectionCustomGroupList(list: AcidifyCollectionCustomGroupList): CollectionCustomGroupList {
  return {
    groups: list.groups.map(toCollectionCustomGroup),
    modifyGroupTime: Number(list.modifyGroupTime),
    modifyGroupIdTime: Number(list.modifyGroupIdTime),
  };
}

function toCollectionGroupMapping(mapping: AcidifyCollectionGroupMapping): CollectionGroupMapping {
  return {
    cid: mapping.cid,
    groupId: mapping.groupId,
    modifyTime: Number(mapping.modifyTime),
  };
}

export function toCollectionGroupMappingPage(page: AcidifyCollectionGroupMappingPage): CollectionGroupMappingPage {
  return {
    items: page.items.map(toCollectionGroupMapping),
    nextTime: page.nextTime,
    hasMore: page.hasMore,
  };
}

export function toCollectionUserInfo(info: AcidifyCollectionUserInfo): CollectionUserInfo {
  return {
    totalSpace: Number(info.totalSpace),
    usedSpace: Number(info.usedSpace),
  };
}

export function toCollectionFileDownloadInfo(info: AcidifyCollectionFileDownloadInfo): CollectionFileDownloadInfo {
  return {
    url: info.url,
    cookie: info.cookie,
    cookieName: info.cookieName,
    cookieValue: info.cookieValue,
    downloadHost: info.downloadHost,
    downloadPort: info.downloadPort,
    isHttps: info.isHttps,
  };
}

export function toCollectionCreateResult(result: AcidifyCollectionCreateResult): CollectionCreateResult {
  return {
    cid: result.cid,
    modifyTime: Number(result.modifyTime),
    shareUrl: result.shareUrl,
  };
}

export function toCollectionDeleteResult(result: AcidifyCollectionDeleteResult): CollectionDeleteResult {
  return { results: [...result.results] };
}

export function toCollectionEditResult(result: AcidifyCollectionEditResult): CollectionEditResult {
  return { modifyTime: Number(result.modifyTime) };
}
