import {
  type CollectionAuthor as AcidifyCollectionAuthor,
  type CollectionContent as AcidifyCollectionContent,
  type CollectionCreateResult as AcidifyCollectionCreateResult,
  type CollectionCustomGroup as AcidifyCollectionCustomGroup,
  type CollectionCustomGroupList as AcidifyCollectionCustomGroupList,
  type CollectionDeleteResult as AcidifyCollectionDeleteResult,
  type CollectionEditResult as AcidifyCollectionEditResult,
  type CollectionFileDownloadInfo as AcidifyCollectionFileDownloadInfo,
  type CollectionFileInfo as AcidifyCollectionFileInfo,
  type CollectionFullItem as AcidifyCollectionFullItem,
  type CollectionGroupMapping as AcidifyCollectionGroupMapping,
  type CollectionGroupMappingPage as AcidifyCollectionGroupMappingPage,
  type CollectionItem as AcidifyCollectionItem,
  type CollectionPage as AcidifyCollectionPage,
  type CollectionPicInfo as AcidifyCollectionPicInfo,
  type CollectionRichMediaContent as AcidifyCollectionRichMediaContent,
  type CollectionRichMediaItem as AcidifyCollectionRichMediaItem,
  type CollectionRichMediaSection as AcidifyCollectionRichMediaSection,
  type CollectionSummary as AcidifyCollectionSummary,
  type CollectionUserInfo as AcidifyCollectionUserInfo,
  type CustomFace as AcidifyCustomFace,
  type EssenceSegment as AcidifyEssenceSegment,
  type FaceDetail as AcidifyFaceDetail,
  type ForwardedMessage as AcidifyForwardedMessage,
  type FriendCategory as AcidifyFriendCategory,
  type GroupAlbum as AcidifyGroupAlbum,
  type GroupAlbumBatch as AcidifyGroupAlbumBatch,
  type GroupAlbumImage as AcidifyGroupAlbumImage,
  type GroupAlbumLbs as AcidifyGroupAlbumLbs,
  type GroupAlbumLikeInfo as AcidifyGroupAlbumLikeInfo,
  type GroupAlbumMedia as AcidifyGroupAlbumMedia,
  type GroupAlbumMediaPage as AcidifyGroupAlbumMediaPage,
  type GroupAlbumMediaType as AcidifyGroupAlbumMediaType,
  type GroupAlbumPage as AcidifyGroupAlbumPage,
  type GroupAlbumPhotoSpec as AcidifyGroupAlbumPhotoSpec,
  type GroupAlbumPicUrl as AcidifyGroupAlbumPicUrl,
  type GroupAlbumUser as AcidifyGroupAlbumUser,
  type GroupAlbumVideo as AcidifyGroupAlbumVideo,
  type GroupAnnouncement as AcidifyGroupAnnouncement,
  type GroupInvitationWaitStatus as AcidifyGroupInvitationWaitStatus,
  type GroupNotification as AcidifyGroupNotification,
  type MarketFace as AcidifyMarketFace,
  type MarketFacePackage as AcidifyMarketFacePackage,
  type MarketFaceTabType as AcidifyMarketFaceTabType,
  type OnlineDevice as AcidifyOnlineDevice,
  type Peer as AcidifyPeer,
  type QzoneComment as AcidifyQzoneComment,
  type QzoneCommentPage as AcidifyQzoneCommentPage,
  type QzoneFeed as AcidifyQzoneFeed,
  type QzoneFeedDetail as AcidifyQzoneFeedDetail,
  type QzoneFeedRef as AcidifyQzoneFeedRef,
  type QzoneReplyPage as AcidifyQzoneReplyPage,
  type RequestState as AcidifyRequestState,
  type SyncCursor as AcidifySyncCursor,
  type SyncFriendMessages as AcidifySyncFriendMessages,
  type SyncFriendSession as AcidifySyncFriendSession,
  type SyncGroupMessages as AcidifySyncGroupMessages,
  type SyncGroupNode as AcidifySyncGroupNode,
  type SystemFaceCatalog as AcidifySystemFaceCatalog,
  type SystemFaceDetailResult as AcidifySystemFaceDetailResult,
  type SystemFaceExtButton as AcidifySystemFaceExtButton,
  type SystemFaceGroup as AcidifySystemFaceGroup,
  type SystemFaceGroupType as AcidifySystemFaceGroupType,
  type SystemFacePanel as AcidifySystemFacePanel,
  type SystemFacePanelCategory as AcidifySystemFacePanelCategory,
  type CollectionAuthorInput,
  type CollectionContentInput,
  type CollectionFileInfoInput,
  type CollectionItemInput,
  type CollectionMediaAttachmentInput,
  CollectionOrderType,
  type CollectionPicInfoInput,
  type CollectionSummaryInput,
  CollectionType,
  DatalineDeviceType,
  type DatalineMessage,
  type EssenceMessage,
  type EssenceMessageResult,
  EssenceSegmentFace,
  EssenceSegmentImage,
  EssenceSegmentText,
  EssenceSegmentVideo,
  type FaceDetailInput,
  type FriendInfo,
  type FriendRequest,
  type GroupFileEntry,
  type GroupFileSystemList,
  type GroupFolderEntry,
  type GroupInfo,
  type GroupMemberInfo,
  type GroupMemberRole,
  type GroupMessageReactionUser,
  GroupMsgMask,
  GroupNotificationAdminChange,
  GroupNotificationDisband,
  GroupNotificationInvitation,
  GroupNotificationInvitationRefused,
  GroupNotificationInvitedJoinRequest,
  GroupNotificationJoined,
  GroupNotificationJoinRequest,
  GroupNotificationJoinRequestRefused,
  GroupNotificationKick,
  GroupNotificationQuit,
  GroupNotificationTransfer,
  ImageFormat,
  ImageSubType,
  type IncomingMessage,
  type IncomingMessageReaction,
  type IncomingSegment,
  IncomingSegmentFace,
  IncomingSegmentFile,
  IncomingSegmentForward,
  IncomingSegmentImage,
  IncomingSegmentLightApp,
  IncomingSegmentMarkdown,
  IncomingSegmentMarketFace,
  IncomingSegmentMention,
  IncomingSegmentRecord,
  IncomingSegmentReply,
  IncomingSegmentText,
  IncomingSegmentVideo,
  type InfoSyncResult,
  type KickedType,
  type MessageRecallReceiptInput,
  MessageScene,
  type OutgoingSegmentForwardNodeInput,
  type OutgoingSegmentInput,
  type OutgoingSegmentReplyQuoteInput,
  type Pair,
  PeerFriend,
  PeerGroup,
  type PeerInput,
  type ProtocolEventDisconnected,
  type ProtocolEventFriendNudge,
  type ProtocolEventGroupNudge,
  type QrCodeStatus,
  type QzoneCommentRefInput,
  type QzoneContentPart,
  type QzoneFeedRefInput,
  type QzoneMedia,
  type QzoneUser,
  type SyncCursorInput,
  type UserGender,
  type UserInfo,
} from '@acidify/core';

import type { RecallReceipt } from '#core/client/service.ts';
import { AppError } from '#core/errors.ts';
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
import type {
  Friend,
  FriendCategory,
  Gender,
  Group,
  GroupAnnouncement,
  GroupMember,
  MemberRole,
  GroupMsgMask as MsgMask,
  UserProfile,
} from '#core/model/contact.ts';
import type { EssenceSegment, GroupEssenceMessage, GroupEssencePage } from '#core/model/essence.ts';
import {
  type CustomFace,
  type FaceDetail,
  type FaceDetailResult,
  type MarketFace,
  type MarketFacePackage,
  type MarketFaceTabType,
  marketFacePackageCoverUrl,
  type SystemFaceCatalog,
  type SystemFaceExtButton,
  type SystemFaceGroup,
  type SystemFaceGroupType,
  type SystemFacePanel,
  type SystemFacePanelCategory,
} from '#core/model/face.ts';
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
import type { GroupFile, GroupFileList, GroupFolder } from '#core/model/group-file.ts';
import type { DisconnectNotice, KickReason, QrCodeState } from '#core/model/login.ts';
import {
  datalineSessionDedupKey,
  type ForwardedMessage,
  type NudgeEvent,
  type RemoteDatalineMessage,
  type RemoteMessage,
} from '#core/model/message.ts';
import {
  type FriendNotification,
  type GroupInvitationWaitStatus,
  type GroupNotification,
  type GroupNotificationPage,
  type GroupRequestType,
  groupNotificationTime,
  type RequestState,
} from '#core/model/notification.ts';
import { type DatalineDevice, datalineDeviceOf, datalinePeer, type Peer, type Scene } from '#core/model/peer.ts';
import {
  hasQzoneFeedRef,
  normalizeQzoneNickname,
  type QzoneComment,
  type QzoneCommentPage,
  type QzoneCommentRef,
  type QzoneFeed,
  type QzoneFeedDetail,
  type QzoneFeedRef,
  type QzoneInlineNode,
  type QzoneMediaItem,
  type QzoneReplyPage,
  qzoneSpaceUrl,
} from '#core/model/qzone.ts';
import { type MessageReaction, type ReactionUser, reactionKey } from '#core/model/reaction.ts';
import {
  defaultImageSummary,
  type ImageFormat as Format,
  isDatalineSupportedFaceId,
  mergeAdjacentTextSegments,
  type OutgoingSegment,
  type Segment,
  type ImageSubType as SubType,
} from '#core/model/segment.ts';
import type {
  InfoSyncSnapshot,
  OnlineDevice,
  SyncCursor,
  SyncFriendMessages,
  SyncFriendSession,
  SyncGroupMessages,
  SyncGroupNode,
} from '#core/model/sync.ts';
import { parseInlineNodes } from '#core/qzone/inline.ts';
import { fromBytesMediaSource } from './spi.ts';

import { createHash } from 'node:crypto';

// The only module that maps acidify's Kotlin/JS objects; everything past `core/acidify/` sees plain data.

export function fromImageFormat(format: Format): ImageFormat {
  const formats = {
    png: ImageFormat.PNG,
    jpeg: ImageFormat.JPEG,
    gif: ImageFormat.GIF,
    webp: ImageFormat.WEBP,
    bmp: ImageFormat.BMP,
    tiff: ImageFormat.TIFF,
  } satisfies Record<Format, ImageFormat>;
  return formats[format];
}

const imageSubTypes = { NORMAL: 'normal', STICKER: 'sticker' } satisfies Record<ImageSubType['name'], SubType>;

export function fromImageSubType(subType: SubType): ImageSubType {
  const subTypes = {
    normal: ImageSubType.NORMAL,
    sticker: ImageSubType.STICKER,
  } satisfies Record<SubType, ImageSubType>;
  return subTypes[subType];
}

/** Temporary sessions are not shown. */
function toScene(scene: MessageScene): Scene | undefined {
  if (scene === MessageScene.FRIEND) return 'friend';
  if (scene === MessageScene.GROUP) return 'group';
  return undefined;
}

export function toPeer(scene: MessageScene, uin: bigint): Peer | undefined {
  const mapped = toScene(scene);
  return mapped ? { scene: mapped, uin: Number(uin) } : undefined;
}

export function toPeerFromModel(peer: AcidifyPeer): Peer | undefined {
  if (peer instanceof PeerFriend) return { scene: 'friend', uin: Number(peer.uin) };
  if (peer instanceof PeerGroup) return { scene: 'group', uin: Number(peer.uin) };
  return undefined;
}

export function toPeerInput(peer: Peer, uid?: string): PeerInput {
  if (peer.scene === 'friend') {
    return { type: 'friend', uin: BigInt(peer.uin), ...(uid ? { uid } : {}) };
  }
  if (peer.scene === 'group') {
    return { type: 'group', uin: BigInt(peer.uin) };
  }
  throw new AppError('bad_request', '此设备会话暂不支持该操作');
}

export function toDatalineDeviceType(uin: number): DatalineDeviceType {
  switch (datalineDeviceOf(uin)) {
    case 'phone':
      return DatalineDeviceType.PHONE;
    case 'pad':
      return DatalineDeviceType.PAD;
    case 'pc':
      return DatalineDeviceType.PC;
    default:
      throw new AppError('bad_request', '暂不支持向此设备发送消息');
  }
}

/** Validates and converts outgoing segments for QQ Dataline (`0x211_0x7`), which only supports text and classic faces (`0..255`). */
export function toDatalineOutgoingSegments(segments: readonly OutgoingSegment[]): OutgoingSegmentInput[] {
  return segments.map((segment): OutgoingSegmentInput => {
    if (segment.type === 'text') return { type: 'text', text: segment.text };
    if (segment.type === 'face') {
      if (segment.isLarge || !isDatalineSupportedFaceId(segment.faceId)) {
        throw new AppError('bad_request', '此设备会话暂不支持该表情');
      }
      return { type: 'face', faceId: segment.faceId, isLarge: false };
    }
    if (segment.type === 'reply') {
      throw new AppError('bad_request', '此设备会话暂不支持引用回复');
    }
    if (segment.type === 'image') {
      throw new AppError('bad_request', '此设备会话请以文件方式发送图片');
    }
    throw new AppError('bad_request', '此设备会话仅支持发送文字、经典表情和文件');
  });
}

export function fromRecallReceipt(receipt: RecallReceipt): MessageRecallReceiptInput {
  return {
    clientSequence: BigInt(receipt.clientSeq),
    random: receipt.random,
    timestamp: BigInt(receipt.time),
  };
}

export function toOutgoingSegments(segments: readonly OutgoingSegment[]): OutgoingSegmentInput[] {
  return segments.map((segment): OutgoingSegmentInput => {
    switch (segment.type) {
      case 'text':
        return { type: 'text', text: segment.text };
      case 'mention':
        return {
          type: 'mention',
          uin: segment.uin == null ? null : BigInt(segment.uin),
          name: segment.name,
        };
      case 'face':
        return {
          type: 'face',
          faceId: segment.faceId,
          isLarge: segment.isLarge ?? false,
        };
      case 'reply':
        return {
          type: 'reply',
          sequence: BigInt(segment.seq),
          ...(segment.quote
            ? {
                quote: {
                  ...(segment.quote.senderUin != null ? { senderUin: BigInt(segment.quote.senderUin) } : {}),
                  senderName: segment.quote.senderName ?? null,
                  senderUid: segment.quote.senderUid ?? null,
                  ...(segment.quote.timestamp != null ? { timestamp: BigInt(segment.quote.timestamp) } : {}),
                  ...(segment.quote.segments ? { segments: toOutgoingSegments(segment.quote.segments) } : {}),
                } satisfies OutgoingSegmentReplyQuoteInput,
              }
            : {}),
        };
      case 'image': {
        const subType = segment.subType ?? 'normal';
        const summary = segment.summary?.trim() || defaultImageSummary(subType);
        return {
          type: 'image',
          raw: fromBytesMediaSource(segment.data),
          format: fromImageFormat(segment.format),
          width: segment.width,
          height: segment.height,
          subType: fromImageSubType(subType),
          summary,
        };
      }
      case 'record':
        return {
          type: 'record',
          rawSilk: fromBytesMediaSource(segment.data),
          duration: BigInt(Math.max(1, Math.round(segment.duration))),
        };
      case 'video':
        return {
          type: 'video',
          raw: fromBytesMediaSource(segment.data),
          width: Math.max(1, Math.round(segment.width)),
          height: Math.max(1, Math.round(segment.height)),
          duration: BigInt(Math.max(1, Math.round(segment.duration))),
          thumb: fromBytesMediaSource(segment.thumb),
          thumbFormat: fromImageFormat(segment.thumbFormat),
        };
      case 'market-face':
        return {
          type: 'marketFace',
          emojiId: segment.emojiId,
          emojiPackageId: segment.emojiPackageId,
          key: segment.key,
          ...(segment.summary?.trim() ? { summary: segment.summary.trim() } : {}),
        };
      case 'light-app':
        return { type: 'lightApp', jsonPayload: segment.payload };
      case 'forward':
        return {
          type: 'forward',
          title: segment.title,
          preview: [...segment.preview],
          summary: segment.summary,
          prompt: segment.prompt,
          nodes: segment.nodes.map(
            (node): OutgoingSegmentForwardNodeInput => ({
              senderUin: BigInt(node.senderUin),
              senderName: node.senderName,
              segments: toOutgoingSegments(node.segments),
              timestamp: BigInt(node.timestamp),
              senderUid: node.senderUid ?? null,
              avatarUrl: node.avatarUrl ?? null,
              sourceGroupUin: node.sourceGroupUin != null ? BigInt(node.sourceGroupUin) : null,
              sequence: node.sequence != null ? BigInt(node.sequence) : null,
            }),
          ),
        };
      default: {
        const exhaustive: never = segment;
        throw new Error(`Unsupported outgoing segment: ${JSON.stringify(exhaustive)}`);
      }
    }
  });
}

export function toSegment(segment: IncomingSegment): Segment {
  if (segment instanceof IncomingSegmentText) return { type: 'text', text: segment.text };
  if (segment instanceof IncomingSegmentMention) {
    return { type: 'mention', uin: segment.uin == null ? null : Number(segment.uin), name: segment.name };
  }
  if (segment instanceof IncomingSegmentFace) {
    return { type: 'face', faceId: segment.faceId, summary: segment.summary, isLarge: segment.isLarge };
  }
  if (segment instanceof IncomingSegmentReply) {
    return {
      type: 'reply',
      seq: Number(segment.sequence),
      senderUin: Number(segment.senderUin),
      senderName: segment.senderName ?? null,
      time: Number(segment.timestamp),
      segments: toSegments(segment.segments),
    };
  }
  if (segment instanceof IncomingSegmentImage) {
    return {
      type: 'image',
      fileId: segment.fileId,
      width: segment.width,
      height: segment.height,
      summary: segment.summary,
      subType: imageSubTypes[segment.subType.name],
    };
  }
  if (segment instanceof IncomingSegmentRecord) {
    return { type: 'record', fileId: segment.fileId, duration: segment.duration };
  }
  if (segment instanceof IncomingSegmentVideo) {
    return {
      type: 'video',
      fileId: segment.fileId,
      ...(segment.thumbFileId ? { thumbFileId: segment.thumbFileId } : {}),
      duration: segment.duration,
      width: segment.width,
      height: segment.height,
    };
  }
  if (segment instanceof IncomingSegmentFile) {
    return {
      type: 'file',
      fileId: segment.fileId,
      name: segment.fileName,
      size: Number(segment.fileSize),
      hash: segment.fileHash ?? null,
    };
  }
  if (segment instanceof IncomingSegmentForward) {
    return {
      type: 'forward',
      resId: segment.resId,
      title: segment.title,
      preview: [...segment.preview],
      summary: segment.summary,
    };
  }
  if (segment instanceof IncomingSegmentMarketFace) {
    return {
      type: 'market-face',
      url: normalizeRemoteImageUrl(segment.url),
      summary: segment.summary,
      emojiId: segment.emojiId,
      emojiPackageId: segment.emojiPackageId,
      key: segment.key,
    };
  }
  if (segment instanceof IncomingSegmentLightApp) {
    return { type: 'light-app', appName: segment.appName, payload: segment.jsonPayload };
  }
  if (segment instanceof IncomingSegmentMarkdown) return { type: 'markdown', content: segment.content };
  return { type: 'unknown', summary: '[不支持的消息]' };
}

function toSegments(segments: readonly IncomingSegment[]): Segment[] {
  return mergeAdjacentTextSegments(segments.map(toSegment));
}

const roles = { OWNER: 'owner', ADMIN: 'admin', MEMBER: 'member' } satisfies Record<
  GroupMemberRole['name'],
  MemberRole
>;

function toMessageReactions(reactions: readonly IncomingMessageReaction[]): MessageReaction[] {
  const result: MessageReaction[] = [];
  const seen = new Set<string>();
  for (const item of reactions) {
    const code = item.faceId;
    if (!code || item.count <= 0) continue;
    const key = reactionKey(code, item.type);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ code, type: item.type, count: item.count, isAdded: item.isAdded, sampleUins: [] });
  }
  return result;
}

export function toReactionUser(user: GroupMessageReactionUser): ReactionUser {
  return { uin: Number(user.uin), nickname: user.nickname };
}

/** Official QQ NT virtual UIDs (`com.tencent.qqnt.kernel.nativeinterface.PeerUid`). */
const datalinePcUid = 'u_rK7NMsbv2ZjEGPdCuOiCfw';
const datalinePhoneUid = 'u_Wcc5rknRRqRO8y5gxMD6sA';
const datalinePadUid = 'u_l7jpPIZxQo0mzJwoEt-SKw';

function toDatalineDevice(device: DatalineDeviceType): DatalineDevice {
  switch (device.name) {
    case 'PHONE':
      return 'phone';
    case 'PAD':
      return 'pad';
    case 'PC':
      return 'pc';
    default:
      return 'unknown';
  }
}

/**
 * Workaround for `@acidify/core` 2.0.0-rc.99 (`DatalineDeviceType.kt`), which rotated `terType` / `clientType` /
 * `virtualUid` across `PC` (1) -> `PHONE`, `PHONE` (2) -> `PAD`, and `PAD` (3) -> `PC`.
 * Detects the mismatch via `peerUid` so this automatically becomes a no-op once upstream fixes the enum.
 */
function hasRotatedDatalineDeviceEnum(message: DatalineMessage): boolean {
  const name = message.peerDevice.name;
  return (
    (name === 'PHONE' && message.peerUid === datalinePcUid) ||
    (name === 'PAD' && message.peerUid === datalinePhoneUid) ||
    (name === 'PC' && message.peerUid === datalinePadUid)
  );
}

function unrotateDatalineDevice(device: DatalineDeviceType): DatalineDevice {
  switch (device.name) {
    case 'PHONE':
      return 'pc';
    case 'PAD':
      return 'phone';
    case 'PC':
      return 'pad';
    default:
      return 'unknown';
  }
}

export function toDatalineMessage(message: DatalineMessage): RemoteDatalineMessage | undefined {
  // Ignore thumbnail (`subCmd = 9 / 10`) and NFC LAN file (`subCmd = 2`) notifications, which carry no segments.
  if (message.isThumb || message.segments.length === 0) return undefined;
  const segments = toSegments(message.segments);
  if (segments.length === 0) return undefined;
  let peerDevice: DatalineDevice;
  let outgoing: boolean;
  if (hasRotatedDatalineDeviceEnum(message)) {
    const srcDevice = unrotateDatalineDevice(message.header.srcDevice);
    const dstDevice = unrotateDatalineDevice(message.header.dstDevice);
    outgoing = srcDevice === 'pc';
    peerDevice = outgoing ? dstDevice : srcDevice;
  } else {
    peerDevice = toDatalineDevice(message.peerDevice);
    outgoing = message.isSelfSend;
  }
  const uidPart =
    message.messageUid !== 0n
      ? `uid:${message.messageUid.toString()}`
      : `seq:${message.sequence.toString()}:r:${message.random}:t:${message.timestamp.toString()}`;
  const dedupKey = `${uidPart}:c:${message.subCmd}:s:${message.sessionId.toString()}`;
  const sessionDedupKey =
    message.sessionId !== 0n ? datalineSessionDedupKey(message.subCmd, message.sessionId) : undefined;
  return {
    peer: datalinePeer(peerDevice),
    dedupKey,
    ...(sessionDedupKey ? { sessionDedupKey } : {}),
    time: Number(message.timestamp) || Math.floor(Date.now() / 1000),
    outgoing,
    segments,
  };
}

export function toRemoteMessage(message: IncomingMessage): RemoteMessage | undefined {
  const peer = toPeer(message.scene, message.peerUin);
  if (!peer) return undefined;
  const extra = message.extraInfo;
  const senderMember =
    peer.scene === 'group' && extra
      ? {
          nickname: extra.nick,
          card: extra.groupCard,
          title: extra.specialTitle,
          level: extra.level,
          role: roles[extra.role.name],
        }
      : undefined;
  return {
    peer,
    seq: Number(message.sequence),
    time: Number(message.timestamp),
    // Friend messages carry no name; the store fills it in from the contact list.
    sender: { uin: Number(message.senderUin), name: extra ? extra.groupCard || extra.nick : '' },
    ...(senderMember ? { senderMember } : {}),
    segments: toSegments(message.segments),
    reactions: peer.scene === 'group' ? toMessageReactions(message.reactions) : [],
    clientSeq: Number(message.clientSequence),
    random: message.random,
  };
}

/**
 * Normalizes a server-supplied image URL for Cecilia's production CSP (`img-src 'self' data: blob: https:`):
 * upgrades `http:` and scheme-less URLs to `https:`, and drops invalid or non-HTTP(S) URLs.
 */
function normalizeRemoteImageUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const candidate = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'http:') parsed.protocol = 'https:';
    if (parsed.protocol === 'https:' && parsed.hostname) return parsed.href;
  } catch {
    // Ignore malformed URLs so the renderer falls back cleanly.
  }
  return '';
}

export function toForwardedMessage(message: AcidifyForwardedMessage): ForwardedMessage {
  return {
    seq: Number(message.sequence),
    senderName: message.senderName,
    avatarUrl: normalizeRemoteImageUrl(message.avatarUrl),
    time: Number(message.timestamp),
    segments: toSegments(message.segments),
  };
}

export function toFriendNudgeEvent(event: ProtocolEventFriendNudge, selfUin: number): NudgeEvent {
  const friendUin = Number(event.userUin);
  return {
    peer: { scene: 'friend', uin: friendUin },
    senderUin: event.isSelfSend ? selfUin : friendUin,
    receiverUin: event.isSelfReceive ? selfUin : friendUin,
    senderSelf: event.isSelfSend,
    receiverSelf: event.isSelfReceive,
    action: event.displayAction,
    suffix: event.displaySuffix,
    actionImgUrl: normalizeRemoteImageUrl(event.displayActionImgUrl),
  };
}

export function toGroupNudgeEvent(event: ProtocolEventGroupNudge, selfUin: number): NudgeEvent {
  const senderUin = Number(event.senderUin);
  const receiverUin = Number(event.receiverUin);
  return {
    peer: { scene: 'group', uin: Number(event.groupUin) },
    senderUin,
    receiverUin,
    senderSelf: senderUin === selfUin,
    receiverSelf: receiverUin === selfUin,
    action: event.displayAction,
    suffix: event.displaySuffix,
    actionImgUrl: normalizeRemoteImageUrl(event.displayActionImgUrl),
  };
}

function toGender(gender: UserGender): Gender {
  switch (gender.name) {
    case 'MALE':
      return 'male';
    case 'FEMALE':
      return 'female';
    default:
      return 'unknown';
  }
}

const groupMsgMasks = {
  RECEIVE_AND_NOTIFY: 'notify',
  RECEIVE_FOLDED: 'assistant',
  BLOCK: 'shield',
  RECEIVE_SILENT: 'receive',
} satisfies Record<GroupMsgMask['name'], MsgMask>;

export function toGroupMsgMask(mask: GroupMsgMask): MsgMask {
  return groupMsgMasks[mask.name];
}

export function fromGroupMsgMask(mask: MsgMask): GroupMsgMask {
  switch (mask) {
    case 'notify':
      return GroupMsgMask.RECEIVE_AND_NOTIFY;
    case 'assistant':
      return GroupMsgMask.RECEIVE_FOLDED;
    case 'shield':
      return GroupMsgMask.BLOCK;
    case 'receive':
      return GroupMsgMask.RECEIVE_SILENT;
  }
}

export function toFriend(friend: FriendInfo): Friend {
  return {
    uin: Number(friend.uin),
    nickname: friend.nickname,
    remark: friend.remark,
    bio: friend.bio,
    qid: friend.qid,
    age: friend.age,
    gender: toGender(friend.gender),
    categoryId: friend.categoryId,
    category: friend.categoryName,
    doNotDisturb: friend.isDoNotDisturb,
    specialCare: friend.isSpecialCare,
  };
}

export function toFriendCategory(category: AcidifyFriendCategory): FriendCategory {
  return {
    id: category.id,
    name: category.name,
    sortId: category.sortId,
  };
}

const htmlEntities = new Map<string, string>([
  ['nbsp', ' '],
  ['lt', '<'],
  ['gt', '>'],
  ['amp', '&'],
  ['quot', '"'],
  ['apos', "'"],
]);

const htmlEntityPattern = /&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi;

/** Decodes HTML entities returned in QQ group descriptions without double-unescaping. */
function unescapeHtmlEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(
    htmlEntityPattern,
    (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (named) {
        return htmlEntities.get(named.toLowerCase()) ?? match;
      }
      const code = hex ? Number.parseInt(hex, 16) : Number.parseInt(dec ?? '', 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
        return match;
      }
      return code === 0xa0 ? ' ' : String.fromCodePoint(code);
    },
  );
}

export function toGroup(group: GroupInfo): Group {
  return {
    uin: Number(group.uin),
    name: group.name,
    remark: group.remark,
    memberCount: group.memberCount,
    capacity: group.capacity,
    createdAt: Number(group.createdAt),
    description: unescapeHtmlEntities(group.description),
    announcement: group.announcementPreview,
    msgMask: toGroupMsgMask(group.msgMask),
    wholeMuted: group.isWholeMuted,
  };
}

export function toGroupMember(member: GroupMemberInfo): GroupMember {
  return {
    uin: Number(member.uin),
    nickname: member.nickname,
    card: member.card,
    title: member.specialTitle,
    level: member.level,
    role: roles[member.role.name],
    joinedAt: Number(member.joinedAt),
    lastSpokeAt: Number(member.lastSpokeAt),
    mutedUntil: member.mutedUntil == null ? 0 : Number(member.mutedUntil),
    specialConcerned: member.isSpecialConcerned,
  };
}

export function toGroupAnnouncement(announcement: AcidifyGroupAnnouncement): GroupAnnouncement {
  return {
    id: announcement.announcementId,
    senderUin: Number(announcement.senderId),
    time: Number(announcement.time),
    content: announcement.content,
    imageUrl: announcement.imageUrl ?? null,
    isPinned: announcement.isPinned,
    confirmRequired: announcement.confirmRequired,
    showToNewMember: announcement.showToNewMember,
  };
}

const requestStates = {
  DEFAULT: 'default',
  PENDING: 'pending',
  ACCEPTED: 'accepted',
  REJECTED: 'rejected',
  IGNORED: 'ignored',
  HANDLED: 'handled',
} satisfies Record<AcidifyRequestState['name'], RequestState>;

const invitationWaitStates = {
  INIT: 'init',
  WAIT_TO_APPROVE: 'wait-to-approve',
  JOINED: 'joined',
  REFUSED_BY_ADMIN: 'refused-by-admin',
  AUTO_JOINED: 'auto-joined',
} satisfies Record<AcidifyGroupInvitationWaitStatus['name'], GroupInvitationWaitStatus>;

function toOptionalUin(uin: bigint | null | undefined): number | null {
  if (uin == null) return null;
  const value = Number(uin);
  return value > 0 ? value : null;
}

function toGroupNotificationTime(time: bigint, seq: string): number {
  const seconds = Number(time);
  if (seconds >= 946_684_800 && seconds <= 4_102_444_800) return seconds;
  return groupNotificationTime(seq);
}

function toInvitationWaitStatus(
  ext: { waitStatus: AcidifyGroupInvitationWaitStatus } | null | undefined,
): GroupInvitationWaitStatus | null {
  return ext ? invitationWaitStates[ext.waitStatus.name] : null;
}

export function toFriendNotification(request: FriendRequest): FriendNotification {
  return {
    time: Number(request.time),
    initiatorUin: Number(request.initiatorUin),
    initiatorUid: request.initiatorUid,
    targetUin: Number(request.targetUserUin),
    targetUid: request.targetUserUid,
    state: requestStates[request.state.name],
    comment: request.comment,
    via: request.via,
    isFiltered: request.isFiltered,
  };
}

const groupRequestEventTypes = {
  'join-request': 1,
  'invited-join-request': 22,
} satisfies Record<GroupRequestType, number>;

export function fromGroupRequestType(type: GroupRequestType): number {
  return groupRequestEventTypes[type];
}

function toGroupNotification(
  notification: AcidifyGroupNotification,
  isFiltered: boolean,
): GroupNotification | undefined {
  const seq = notification.notificationSeq.toString();
  const base = {
    groupUin: Number(notification.groupUin),
    groupName: notification.groupName,
    seq,
    time: toGroupNotificationTime(notification.time, seq),
    isFiltered: notification.isFiltered || isFiltered,
    warningTips: notification.warningTips,
  };

  if (notification instanceof GroupNotificationJoinRequest) {
    return {
      ...base,
      type: 'join-request',
      initiatorUin: Number(notification.initiatorUin),
      state: requestStates[notification.state.name],
      operatorUin: toOptionalUin(notification.operatorUin),
      comment: notification.comment,
    };
  }
  if (notification instanceof GroupNotificationInvitedJoinRequest) {
    return {
      ...base,
      type: 'invited-join-request',
      initiatorUin: Number(notification.initiatorUin),
      targetUin: Number(notification.targetUserUin),
      state: requestStates[notification.state.name],
      operatorUin: toOptionalUin(notification.operatorUin),
      comment: notification.comment,
      waitStatus: toInvitationWaitStatus(notification.invitationExt),
    };
  }
  if (notification instanceof GroupNotificationInvitation) {
    return {
      ...base,
      type: 'invitation',
      initiatorUin: Number(notification.initiatorUin),
      state: requestStates[notification.state.name],
      operatorUin: toOptionalUin(notification.operatorUin),
      comment: notification.comment,
      waitStatus: toInvitationWaitStatus(notification.invitationExt),
    };
  }
  if (notification instanceof GroupNotificationJoined) {
    return {
      ...base,
      type: 'joined',
      targetUin: Number(notification.targetUserUin),
      byAdministrator: notification.byAdministrator,
      invitorUin: toOptionalUin(notification.invitorUin),
      operatorUin: toOptionalUin(notification.operatorUin),
      comment: notification.comment,
      waitStatus: toInvitationWaitStatus(notification.invitationExt),
    };
  }
  if (notification instanceof GroupNotificationJoinRequestRefused) {
    return {
      ...base,
      type: 'join-request-refused',
      targetUin: Number(notification.targetUserUin),
      operatorUin: toOptionalUin(notification.operatorUin),
      comment: notification.comment,
    };
  }
  if (notification instanceof GroupNotificationInvitationRefused) {
    return {
      ...base,
      type: 'invitation-refused',
      targetUin: Number(notification.targetUserUin),
      initiatorUin: toOptionalUin(notification.initiatorUin),
      comment: notification.comment,
    };
  }
  if (notification instanceof GroupNotificationAdminChange) {
    return {
      ...base,
      type: 'admin-change',
      targetUin: Number(notification.targetUserUin),
      isSet: notification.isSet,
      operatorUin: toOptionalUin(notification.operatorUin),
    };
  }
  if (notification instanceof GroupNotificationKick) {
    return {
      ...base,
      type: 'kick',
      targetUin: Number(notification.targetUserUin),
      operatorUin: toOptionalUin(notification.operatorUin),
    };
  }
  if (notification instanceof GroupNotificationQuit) {
    return {
      ...base,
      type: 'quit',
      targetUin: Number(notification.targetUserUin),
    };
  }
  if (notification instanceof GroupNotificationDisband) {
    return {
      ...base,
      type: 'disband',
      operatorUin: toOptionalUin(notification.operatorUin),
    };
  }
  if (notification instanceof GroupNotificationTransfer) {
    return {
      ...base,
      type: 'transfer',
      oldOwnerUin: Number(notification.oldOwnerUin),
      newOwnerUin: Number(notification.newOwnerUin),
    };
  }
  return undefined;
}

export function toGroupNotificationPage(
  result: Pair<Array<AcidifyGroupNotification>, bigint | null | undefined>,
  isFiltered: boolean,
): GroupNotificationPage {
  const notifications = result.first.flatMap((item) => toGroupNotification(item, isFiltered) ?? []);
  const next = result.second;
  return {
    notifications,
    nextSequence: next == null || next === 0n ? null : next.toString(),
  };
}

function toGroupFile(file: GroupFileEntry): GroupFile {
  return {
    fileId: file.fileId,
    name: file.fileName,
    parentFolderId: file.parentFolderId,
    size: Number(file.fileSize),
    expireTime: Number(file.expireTime),
    modifiedTime: Number(file.modifiedTime),
    uploaderUin: Number(file.uploaderUin),
    uploadedTime: Number(file.uploadedTime),
    downloadCount: file.downloadedTimes,
  };
}

function toGroupFolder(folder: GroupFolderEntry): GroupFolder {
  return {
    folderId: folder.folderId,
    parentFolderId: folder.parentFolderId,
    name: folder.folderName,
    createdAt: Number(folder.createTime),
    modifiedAt: Number(folder.modifiedTime),
    creatorUin: Number(folder.creatorUin),
    fileCount: folder.totalFileCount,
  };
}

export function toGroupFileList(folderId: string, result: GroupFileSystemList): GroupFileList {
  return {
    folderId,
    folders: result.folders.map(toGroupFolder),
    files: result.files.map(toGroupFile),
    isEnd: result.isEnd,
  };
}

function toEssenceSegment(segment: AcidifyEssenceSegment): EssenceSegment | undefined {
  if (segment instanceof EssenceSegmentText) return { type: 'text', text: segment.text };
  if (segment instanceof EssenceSegmentFace) return { type: 'face', faceId: segment.faceId, summary: '[表情]' };
  if (segment instanceof EssenceSegmentImage) {
    return { type: 'image', url: normalizeRemoteImageUrl(segment.imageUrl) };
  }
  if (segment instanceof EssenceSegmentVideo) {
    return { type: 'video', thumbnailUrl: normalizeRemoteImageUrl(segment.thumbnailUrl) };
  }
  return undefined;
}

function toEssenceSegments(segments: readonly AcidifyEssenceSegment[]): EssenceSegment[] {
  const result: EssenceSegment[] = [];
  for (const segment of segments) {
    const mapped = toEssenceSegment(segment);
    if (!mapped) continue;
    const previous = result.at(-1);
    if (mapped.type === 'text' && previous?.type === 'text') {
      previous.text += mapped.text;
    } else {
      result.push(mapped);
    }
  }
  return result;
}

function toGroupEssenceMessage(message: EssenceMessage): GroupEssenceMessage {
  return {
    groupUin: Number(message.groupUin),
    seq: Number(message.messageSeq),
    messageTime: Number(message.messageTime),
    senderUin: Number(message.senderUin),
    senderName: message.senderName,
    operatorUin: Number(message.operatorUin),
    operatorName: message.operatorName,
    operationTime: Number(message.operationTime),
    segments: toEssenceSegments(message.segments),
  };
}

export function toGroupEssencePage(result: EssenceMessageResult): GroupEssencePage {
  const messages = result.messages.map(toGroupEssenceMessage);
  return {
    messages,
    isEnd: result.isEnd || messages.length === 0,
  };
}

export function toUserProfile(info: UserInfo): UserProfile {
  return {
    uin: Number(info.uin),
    nickname: info.nickname,
    bio: info.bio,
    gender: toGender(info.gender),
    age: info.age,
    qid: info.qid,
    level: info.level,
    country: info.country,
    city: info.city,
  };
}

export function toCustomFace(face: AcidifyCustomFace): CustomFace {
  return {
    url: normalizeRemoteImageUrl(face.url),
    resId: face.resId,
    md5: face.md5,
    desc: face.desc,
    isMarketFace: face.isMarketFace,
    emojiPackageId: face.emojiPackageId ?? null,
    emojiId: face.emojiId ?? null,
  };
}

export function toFaceDetail(detail: AcidifyFaceDetail): FaceDetail {
  return {
    qSid: detail.qSid,
    qDes: detail.qDes,
    emCode: detail.emCode,
    qCid: detail.qCid,
    aniStickerType: detail.aniStickerType,
    aniStickerPackId: detail.aniStickerPackId,
    aniStickerId: detail.aniStickerId,
    baseUrl: detail.baseUrl,
    advUrl: detail.advUrl,
    emojiNameAlias: [...detail.emojiNameAlias],
    aniStickerWidth: detail.aniStickerWidth,
    aniStickerHeight: detail.aniStickerHeight,
    isHide: detail.isHide,
    startTime: Number(detail.startTime),
    endTime: Number(detail.endTime),
    interactStickerPackId: detail.interactStickerPackId,
    interactStickerId: detail.interactStickerId,
  };
}

export function fromFaceDetail(detail: FaceDetail): FaceDetailInput {
  return {
    qSid: detail.qSid,
    qDes: detail.qDes,
    emCode: detail.emCode,
    qCid: detail.qCid,
    aniStickerType: detail.aniStickerType,
    aniStickerPackId: detail.aniStickerPackId,
    aniStickerId: detail.aniStickerId,
    baseUrl: detail.baseUrl,
    advUrl: detail.advUrl,
    emojiNameAlias: [...detail.emojiNameAlias],
    aniStickerWidth: detail.aniStickerWidth,
    aniStickerHeight: detail.aniStickerHeight,
    isHide: detail.isHide,
    startTime: BigInt(detail.startTime),
    endTime: BigInt(detail.endTime),
    interactStickerPackId: detail.interactStickerPackId,
    interactStickerId: detail.interactStickerId,
  };
}

const systemFacePanelCategories = {
  OTHER: 'other',
  NORMAL: 'normal',
  SUPER: 'super',
  RED_HEART: 'red-heart',
  UNKNOWN: 'unknown',
} satisfies Record<AcidifySystemFacePanelCategory['name'], SystemFacePanelCategory>;

const systemFaceGroupTypes = {
  UNSPECIFIED: 'unspecified',
  LIMITED_EMOJI: 'limited-emoji',
  UNKNOWN: 'unknown',
} satisfies Record<AcidifySystemFaceGroupType['name'], SystemFaceGroupType>;

function toSystemFaceExtButton(button: AcidifySystemFaceExtButton): SystemFaceExtButton {
  return {
    enableButton: button.enableButton,
    iconUrl: button.iconUrl,
    iconScheme: button.iconScheme,
    maxLineLength: button.maxLineLength,
  };
}

function toSystemFaceGroup(group: AcidifySystemFaceGroup): SystemFaceGroup {
  return {
    groupName: group.groupName,
    emojis: group.emojis.map(toFaceDetail),
    extButton: group.extButton ? toSystemFaceExtButton(group.extButton) : null,
    startTime: Number(group.startTime),
    endTime: Number(group.endTime),
    groupType: systemFaceGroupTypes[group.groupType.name],
  };
}

function toSystemFacePanel(panel: AcidifySystemFacePanel): SystemFacePanel {
  return {
    category: systemFacePanelCategories[panel.category.name],
    groups: panel.groups.map(toSystemFaceGroup),
    baseUrl: panel.baseUrl,
    advUrl: panel.advUrl,
  };
}

export function toSystemFaceCatalog(catalog: AcidifySystemFaceCatalog): SystemFaceCatalog {
  return {
    normalPanel: toSystemFacePanel(catalog.normalPanel),
    superPanel: toSystemFacePanel(catalog.superPanel),
    redHeartPanel: toSystemFacePanel(catalog.redHeartPanel),
  };
}

export function toFaceDetailResult(result: AcidifySystemFaceDetailResult): FaceDetailResult {
  return {
    detail: result.face ? toFaceDetail(result.face) : null,
    needRefreshPanel: result.needRefreshPanel,
  };
}

const marketFaceTabTypes = {
  NORMAL: 'normal',
  MAGIC: 'magic',
  SMALL: 'small',
  H5_MAGIC: 'h5-magic',
  OFFICIAL: 'official',
  UNKNOWN: 'unknown',
} satisfies Record<AcidifyMarketFaceTabType['name'], MarketFaceTabType>;

export function toMarketFacePackage(pkg: AcidifyMarketFacePackage): MarketFacePackage {
  return {
    emojiPackageId: pkg.emojiPackageId,
    name: pkg.name,
    expireTime: Number(pkg.expireTime),
    flags: pkg.flags,
    wordingId: pkg.wordingId,
    tabType: marketFaceTabTypes[pkg.tabType.name],
    isHide: pkg.isHide,
    coverUrl: marketFacePackageCoverUrl(pkg.emojiPackageId),
  };
}

export function toMarketFace(face: AcidifyMarketFace): MarketFace {
  return {
    emojiPackageId: face.emojiPackageId,
    emojiId: face.emojiId,
    name: face.name,
    key: face.key,
    width: face.width,
    height: face.height,
    isApng: face.isApng,
    url: normalizeRemoteImageUrl(face.url),
  };
}

export interface QzoneIdentityHooks {
  resolveUin?: ((uid: string) => number | undefined) | undefined;
  recordIdentity?: ((uin: number, uid: string) => void) | undefined;
}

function qzoneUser(user: QzoneUser, identities?: QzoneIdentityHooks) {
  const uid = user.uid.trim();
  let uin = Number(user.uin);
  if (uin > 0 && uid) {
    identities?.recordIdentity?.(uin, uid);
  } else if (uin <= 0 && uid) {
    uin = identities?.resolveUin?.(uid) ?? 0;
  }
  const name = normalizeQzoneNickname(user.nickname);
  return { uin, ...(uid ? { uid } : {}), name };
}

function qzoneContent(parts: QzoneContentPart[]): QzoneInlineNode[] {
  return parts.flatMap<QzoneInlineNode>((part) => {
    const name = part.name || part.content;
    if (part.uin > 0n && name) {
      return [{ type: 'mention', uin: Number(part.uin), name: name.replace(/^@/, '') }];
    }
    const url = normalizeRemoteImageUrl(part.url);
    if (url) return [{ type: 'link', url, label: part.content || name || url }];
    return parseInlineNodes(part.content || name);
  });
}

function qzoneMedia(items: QzoneMedia[]): QzoneMediaItem[] {
  return items.flatMap<QzoneMediaItem>((item) => {
    const images = item.images
      .map((image) => ({ url: normalizeRemoteImageUrl(image.url), width: image.width, height: image.height }))
      .filter((image) => image.url)
      .sort((a, b) => a.width * a.height - b.width * b.height);
    const full = images.at(-1);
    if (!full) return [];
    if (item.isVideo) {
      return [
        {
          type: 'video',
          coverUrl: full.url,
          url: normalizeRemoteImageUrl(item.videoUrl),
          duration: Number(item.duration),
        },
      ];
    }
    const thumb = images.find((image) => image.width >= 320) ?? full;
    return [{ type: 'image', ...full, thumbUrl: thumb.url }];
  });
}

function toQzoneFeedRef(ref: AcidifyQzoneFeedRef): QzoneFeedRef | undefined {
  const mapped: QzoneFeedRef = {
    feedId: ref.feedId,
    ugcId: ref.ugcId,
    ufKey: ref.ufKey,
    rawUnionId: ref.rawUnionId ?? null,
    cellFeedTransfer: ref.cellFeedTransfer ?? null,
  };
  return hasQzoneFeedRef(mapped) ? mapped : undefined;
}

export function fromQzoneFeedRef(ref: QzoneFeedRef): QzoneFeedRefInput {
  return {
    feedId: ref.feedId || null,
    ugcId: ref.ugcId || null,
    ufKey: ref.ufKey || null,
    rawUnionId: ref.rawUnionId,
    cellFeedTransfer: ref.cellFeedTransfer,
  };
}

export function fromQzoneCommentRef(ref: QzoneCommentRef): QzoneCommentRefInput {
  return {
    id: ref.id,
    author: ref.author
      ? {
          uin: BigInt(ref.author.uin),
          uid: ref.author.uid,
          nickname: ref.author.name,
        }
      : null,
    time: ref.time != null ? BigInt(ref.time) : null,
    clientKey: ref.clientKey ?? null,
  };
}

function toQzoneComment(
  comment: AcidifyQzoneComment,
  index: number,
  isReply = false,
  identities?: QzoneIdentityHooks,
): QzoneComment {
  const author = qzoneUser(comment.author, identities);
  const time = Number(comment.time);
  const replyTo = comment.replyTo ? qzoneUser(comment.replyTo, identities) : undefined;
  const replyToUin = replyTo && replyTo.uin > 0 ? replyTo.uin : undefined;
  const replyToUid = replyTo?.uid;
  const replyToName = replyTo ? replyTo.name : undefined;
  const replies = isReply ? [] : comment.replies.map((reply, i) => toQzoneComment(reply, i, true, identities));
  const replyCount = isReply ? 0 : Math.max(comment.replyCount, replies.length);
  const ref: QzoneCommentRef | undefined =
    !isReply && comment.id
      ? {
          id: comment.id,
          author: {
            uin: author.uin,
            uid: comment.author.uid,
            name: comment.author.nickname,
          },
          ...(time > 0 ? { time } : {}),
          ...(comment.clientKey ? { clientKey: comment.clientKey } : {}),
        }
      : undefined;
  return {
    id: comment.id || `${isReply ? 'reply' : 'comment'}:${index}:${time}:${author.uin}`,
    authorUin: author.uin,
    ...(author.uid ? { authorUid: author.uid } : {}),
    authorName: author.name,
    ...(replyToUin != null ? { replyToUin } : {}),
    ...(replyToUid ? { replyToUid } : {}),
    ...(replyToName !== undefined ? { replyToName } : {}),
    time,
    content: qzoneContent(comment.content),
    replies,
    replyCount,
    ...(ref ? { ref } : {}),
  };
}

function qzoneBody(feed: AcidifyQzoneFeed, identities?: QzoneIdentityHooks) {
  const { uin: authorUin, uid: authorUid, name: authorName } = qzoneUser(feed.author, identities);
  const time = Number(feed.time);
  const ref = toQzoneFeedRef(feed.ref);
  return {
    authorUin,
    ...(authorUid ? { authorUid } : {}),
    authorName,
    ...(time > 0 ? { time } : {}),
    content: qzoneContent(feed.summary.length ? feed.summary : feed.title),
    media: qzoneMedia(feed.media),
    ...(ref ? { ref } : {}),
  };
}

export function toQzoneFeed(feed: AcidifyQzoneFeed, identities?: QzoneIdentityHooks): QzoneFeed {
  const { authorUin: uin, authorUid: uid, authorName: name, content, media, ref } = qzoneBody(feed, identities);
  const quote = feed.origin ? qzoneBody(feed.origin, identities) : undefined;
  const tid = feed.ugcId || feed.feedId;
  const time = Number(feed.time);
  const key =
    feed.feedId ||
    feed.ufKey ||
    tid ||
    createHash('sha256')
      .update(JSON.stringify([time, content, media, quote]))
      .digest('hex');
  const comments = feed.comments.map((comment, index) => toQzoneComment(comment, index, false, identities));
  return {
    id: `${uin}_${key}`,
    tid,
    appid: feed.appId,
    author: { uin, ...(uid ? { uid } : {}), name },
    time,
    content,
    media,
    quote,
    liked: feed.liked,
    likeCount: feed.likeCount,
    likePreview: feed.likes.map((user) => qzoneUser(user, identities)),
    commentCount: feed.commentCount,
    comments,
    webUrl: uin ? qzoneSpaceUrl(uin, feed.appId === 311 ? tid : undefined) : 'https://user.qzone.qq.com/',
    unsupportedSummary: !content.length && !media.length && !quote ? '请在浏览器中查看这条动态' : undefined,
    ...(ref ? { ref } : {}),
  };
}

export function toQzoneFeedDetail(detail: AcidifyQzoneFeedDetail, identities?: QzoneIdentityHooks): QzoneFeedDetail {
  return {
    feed: detail.feed ? toQzoneFeed(detail.feed, identities) : null,
    nextAttachInfo: detail.nextAttachInfo ?? null,
  };
}

export function toQzoneCommentPage(page: AcidifyQzoneCommentPage, identities?: QzoneIdentityHooks): QzoneCommentPage {
  const comments = page.comments.map((comment, index) => toQzoneComment(comment, index, false, identities));
  return {
    totalCount: Math.max(page.totalCount, comments.length),
    comments,
    nextAttachInfo: page.nextAttachInfo ?? null,
  };
}

export function toQzoneReplyPage(page: AcidifyQzoneReplyPage, identities?: QzoneIdentityHooks): QzoneReplyPage {
  const replies = page.replies.map((reply, index) => toQzoneComment(reply, index, true, identities));
  return {
    totalCount: Math.max(page.totalCount, replies.length),
    replies,
    nextAttachInfo: page.nextAttachInfo ?? null,
  };
}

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

export function toUinList(uins: readonly bigint[]): number[] {
  return uins.map(Number);
}

export function fromSyncCursor(cursor: SyncCursor): SyncCursorInput {
  return {
    c2cCookie: cursor.c2cCookie,
    lastC2cCookie: cursor.lastC2cCookie,
    c2cLastMsgTime: BigInt(cursor.c2cLastMsgTime),
    groupLastMsgTime: BigInt(cursor.groupLastMsgTime),
  };
}

function toSyncCursor(cursor: AcidifySyncCursor): SyncCursor {
  return {
    c2cCookie: cursor.c2cCookie ?? null,
    lastC2cCookie: cursor.lastC2cCookie ?? null,
    c2cLastMsgTime: Number(cursor.c2cLastMsgTime),
    groupLastMsgTime: Number(cursor.groupLastMsgTime),
  };
}

function toSyncGroupNode(node: AcidifySyncGroupNode): SyncGroupNode {
  return {
    groupUin: Number(node.groupUin),
    groupName: node.groupName,
    lastMsgSeq: Number(node.lastMsgSeq),
    totalSeq: Number(node.totalSeq),
    lastMsgTime: Number(node.lastMsgTime),
    readSeq: Number(node.readSeq),
    msgMask: toGroupMsgMask(node.msgMask),
    allMsgExpired: node.allMsgExpired,
    noFurtherMsgs: node.noFurtherMsgs,
    serviceMaxEventSeq: Number(node.serviceMaxEventSeq),
    needCheckSeqOnOpen: node.needCheckSeqOnOpen,
  };
}

export function toSyncGroupMessages(batch: AcidifySyncGroupMessages): SyncGroupMessages {
  const messages: RemoteMessage[] = [];
  for (const raw of batch.messages) {
    const mapped = toRemoteMessage(raw);
    if (mapped) messages.push(mapped);
  }
  return {
    groupUin: Number(batch.groupUin),
    beginSeq: Number(batch.beginSeq),
    endSeq: Number(batch.endSeq),
    messages,
  };
}

function toSyncFriendSession(session: AcidifySyncFriendSession): SyncFriendSession {
  const messages: RemoteMessage[] = [];
  for (const raw of session.messages) {
    const mapped = toRemoteMessage(raw);
    if (mapped) messages.push(mapped);
  }
  return {
    peerUin: Number(session.peerUin),
    peerUid: session.peerUid,
    lastMsgSeq: Number(session.lastMsgSeq),
    lastMsgTime: Number(session.lastMsgTime),
    lastReadSeq: Number(session.lastReadSeq),
    lastReadTime: Number(session.lastReadTime),
    isComplete: session.isComplete,
    c2cType: session.c2cType,
    serviceType: session.serviceType,
    messages,
  };
}

export function toSyncFriendMessages(batch: AcidifySyncFriendMessages): SyncFriendMessages {
  const messages: RemoteMessage[] = [];
  for (const raw of batch.messages) {
    const mapped = toRemoteMessage(raw);
    if (mapped) messages.push(mapped);
  }
  return {
    peerUin: Number(batch.peerUin),
    peerUid: batch.peerUid,
    messages,
  };
}

function toOnlineDevice(device: AcidifyOnlineDevice): OnlineDevice {
  return {
    instanceId: device.instanceId,
    clientType: device.clientType,
    newClientType: device.newClientType,
    platformId: device.platformId,
    state: device.state,
    lockStatus: device.lockStatus,
    deviceName: device.deviceName,
    subInfo: device.subInfo,
  };
}

export function toInfoSyncSnapshot(result: InfoSyncResult): InfoSyncSnapshot {
  const pinned = result.pinnedChats;
  return {
    cursor: toSyncCursor(result.cursor),
    groupNodes: result.groupNodes.map(toSyncGroupNode),
    groupMessages: result.groupMessages.map(toSyncGroupMessages),
    friendSessions: result.friendSessions.map(toSyncFriendSession),
    datalineMessages: result.datalineMessages.flatMap((message) => toDatalineMessage(message) ?? []),
    pinnedChats: pinned ? { friends: toUinList(pinned.friendUins), groups: toUinList(pinned.groupUins) } : null,
    onlineDevices: result.onlineDevices.map(toOnlineDevice),
    suggestSyncInterval: result.suggestSyncInterval,
    groupReplenishLimit: result.groupReplenishLimit,
    friendListSmallSeq: result.friendListSmallSeq,
    friendListBigSeq: result.friendListBigSeq,
    groupMsgStorageTime: Number(result.groupMsgStorageTime),
  };
}

const kickDefaultMessages = {
  'multi-instance': '你的账号已在其他客户端登录，当前设备已下线。',
  mobile: '你的账号已在手机端操作下线。',
  'password-change': '你的账号密码已变更，当前设备已下线，请重新登录。',
  'low-version': '当前协议版本过低，已被服务器要求下线。',
  unknown: '账号已被服务器强制下线。',
} satisfies Record<KickReason, string>;

function toKickReason(type: KickedType): KickReason {
  switch (type.name) {
    case 'MULTI_INST':
      return 'multi-instance';
    case 'MOBILE':
      return 'mobile';
    case 'PASSWORD_CHANGE':
      return 'password-change';
    case 'LOW_VERSION':
      return 'low-version';
    default:
      return 'unknown';
  }
}

/** Maps a non-reconnectable `@acidify/core` disconnect event into a user-facing notice for the login dialog. */
export function toDisconnectNotice(event: ProtocolEventDisconnected, at: number): DisconnectNotice {
  const kick = event.kickInfo;
  if (kick) {
    const kickReason = toKickReason(kick.kickedType);
    const title = kick.title.trim() || '下线通知';
    const message = kick.tip.trim() || kickDefaultMessages[kickReason];
    return { at, title, message, kickReason };
  }
  const rawReason = event.reason.trim();
  if (!rawReason || rawReason === 'Kicked by server') {
    return {
      at,
      title: '下线通知',
      message: '你的账号已在其他设备登录或被服务器强制下线。',
      kickReason: 'unknown',
    };
  }
  return {
    at,
    title: '连接已断开',
    message: rawReason,
  };
}

/** Null for states that need no change on screen (the code was confirmed, or the state is unknown). */
export function toQrCodeState(state: QrCodeStatus): QrCodeState | null {
  switch (state.name) {
    case 'WAITING_FOR_SCAN':
      return 'waiting';
    case 'WAITING_FOR_CONFIRMATION':
      return 'scanned';
    case 'EXPIRED':
      return 'expired';
    case 'CANCELLED':
      return 'canceled';
    default:
      return null;
  }
}

export function toDataUrl(png: Int8Array): string {
  return `data:image/png;base64,${Buffer.from(png.buffer, png.byteOffset, png.byteLength).toString('base64')}`;
}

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

function toCollectionKind(type: CollectionType): CollectionKind {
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

function fromCollectionKind(kind: CollectionKind): CollectionType {
  switch (kind) {
    case 'text':
      return CollectionType.TEXT;
    case 'link':
      return CollectionType.LINK;
    case 'gallery':
      return CollectionType.GALLERY;
    case 'audio':
      return CollectionType.AUDIO;
    case 'video':
      return CollectionType.VIDEO;
    case 'file':
      return CollectionType.FILE;
    case 'location':
      return CollectionType.LOCATION;
    case 'rich_media':
      return CollectionType.RICH_MEDIA;
    default:
      return CollectionType.UNKNOWN;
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

export function toCollectionItem(item: AcidifyCollectionItem): CollectionItem {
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
