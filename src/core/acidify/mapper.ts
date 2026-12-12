import {
  type MarketFaceTabType as AcidifyMarketFaceTabType,
  type RequestState as AcidifyRequestState,
  type BotEssenceMessage,
  type BotEssenceMessageResult,
  BotEssenceSegment,
  type BotFaceDetail,
  type BotForwardedMessage,
  type BotFriend,
  type BotFriendRequest,
  type BotGroup,
  type BotGroupAnnouncement,
  type BotGroupFileEntry,
  type BotGroupFileSystemList,
  type BotGroupFolderEntry,
  type BotGroupMember,
  type BotGroupMessageReactionUser,
  BotGroupNotification,
  type BotIncomingMessage,
  BotIncomingSegment,
  type BotInfoSyncResult,
  type BotMarketFace,
  type BotMarketFacePackage,
  type BotOnlineDevice,
  BotSyncCursor,
  type BotSyncFriendMessages,
  type BotSyncFriendSession,
  type BotSyncGroupMessages,
  type BotSyncGroupNode,
  type BotUserInfo,
  type FriendNudgeEvent,
  type GroupMemberRole,
  GroupMsgMask,
  type GroupNudgeEvent,
  ImageFormat,
  ImageSubType,
  type JsGroupNotifications,
  type KtList,
  MessageScene,
  type QRCodeState,
  type UserInfoGender,
} from '@acidify/core';

import type {
  Friend,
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
  type FaceDetail,
  type MarketFace,
  type MarketFacePackage,
  type MarketFaceTabType,
  marketFacePackageCoverUrl,
} from '#core/model/face.ts';
import type { GroupFile, GroupFileList, GroupFolder } from '#core/model/group-file.ts';
import type { QrCodeState } from '#core/model/login.ts';
import type { ForwardedMessage, NudgeEvent, RemoteMessage } from '#core/model/message.ts';
import type {
  FriendNotification,
  GroupNotification,
  GroupNotificationPage,
  GroupRequestType,
  RequestState,
} from '#core/model/notification.ts';
import type { Peer, Scene } from '#core/model/peer.ts';
import { type MessageReaction, type ReactionUser, reactionKey } from '#core/model/reaction.ts';
import {
  type ImageFormat as Format,
  mergeAdjacentTextSegments,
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

// The only module that reads acidify's Kotlin objects; everything past it sees plain data.

const list = <T>(items: KtList<T>): readonly T[] => items.asJsReadonlyArrayView();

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

export function toSegment(segment: BotIncomingSegment): Segment {
  if (segment instanceof BotIncomingSegment.Text) return { type: 'text', text: segment.text };
  if (segment instanceof BotIncomingSegment.Mention) {
    return { type: 'mention', uin: segment.uin == null ? null : Number(segment.uin), name: segment.name };
  }
  if (segment instanceof BotIncomingSegment.Face) {
    return { type: 'face', faceId: segment.faceId, summary: segment.summary, isLarge: segment.isLarge };
  }
  if (segment instanceof BotIncomingSegment.Reply) {
    return {
      type: 'reply',
      seq: Number(segment.sequence),
      senderUin: Number(segment.senderUin),
      senderName: segment.senderName ?? null,
      time: Number(segment.timestamp),
      segments: toSegments(segment.segments),
    };
  }
  if (segment instanceof BotIncomingSegment.Image) {
    return {
      type: 'image',
      fileId: segment.fileId,
      width: segment.width,
      height: segment.height,
      summary: segment.summary,
      subType: imageSubTypes[segment.subType.name],
    };
  }
  if (segment instanceof BotIncomingSegment.Record) {
    return { type: 'record', fileId: segment.fileId, duration: segment.duration };
  }
  if (segment instanceof BotIncomingSegment.Video) {
    return {
      type: 'video',
      fileId: segment.fileId,
      ...(segment.thumbFileId ? { thumbFileId: segment.thumbFileId } : {}),
      duration: segment.duration,
      width: segment.width,
      height: segment.height,
    };
  }
  if (segment instanceof BotIncomingSegment.File) {
    return {
      type: 'file',
      fileId: segment.fileId,
      name: segment.fileName,
      size: Number(segment.fileSize),
      hash: segment.fileHash ?? null,
    };
  }
  if (segment instanceof BotIncomingSegment.Forward) {
    return {
      type: 'forward',
      resId: segment.resId,
      title: segment.title,
      preview: [...list(segment.preview)],
      summary: segment.summary,
    };
  }
  if (segment instanceof BotIncomingSegment.MarketFace) {
    return {
      type: 'market-face',
      url: normalizeRemoteImageUrl(segment.url),
      summary: segment.summary,
      emojiId: segment.emojiId,
      emojiPackageId: segment.emojiPackageId,
      key: segment.key,
    };
  }
  if (segment instanceof BotIncomingSegment.LightApp) {
    return { type: 'light-app', appName: segment.appName, payload: segment.jsonPayload };
  }
  if (segment instanceof BotIncomingSegment.Markdown) return { type: 'markdown', content: segment.content };
  return { type: 'unknown', summary: '[不支持的消息]' };
}

function toSegments(segments: KtList<BotIncomingSegment>): Segment[] {
  return mergeAdjacentTextSegments(list(segments).map(toSegment));
}

const roles = { OWNER: 'owner', ADMIN: 'admin', MEMBER: 'member' } satisfies Record<
  GroupMemberRole['name'],
  MemberRole
>;

function toMessageReactions(reactions: KtList<BotIncomingMessage.Reaction>): MessageReaction[] {
  const result: MessageReaction[] = [];
  const seen = new Set<string>();
  for (const item of list(reactions)) {
    const code = item.faceId;
    if (!code || item.count <= 0) continue;
    const key = reactionKey(code, item.type);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ code, type: item.type, count: item.count, isAdded: item.isAdded, sampleUins: [] });
  }
  return result;
}

export function toReactionUser(user: BotGroupMessageReactionUser): ReactionUser {
  return { uin: Number(user.uin), nickname: user.nickname };
}

export function toRemoteMessage(message: BotIncomingMessage): RemoteMessage | undefined {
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

export function toForwardedMessage(message: BotForwardedMessage): ForwardedMessage {
  return {
    seq: Number(message.sequence),
    senderName: message.senderName,
    avatarUrl: normalizeRemoteImageUrl(message.avatarUrl),
    time: Number(message.timestamp),
    segments: toSegments(message.segments),
  };
}

export function toFriendNudgeEvent(event: FriendNudgeEvent, selfUin: number): NudgeEvent {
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

export function toGroupNudgeEvent(event: GroupNudgeEvent, selfUin: number): NudgeEvent {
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

function toGender(gender: UserInfoGender): Gender {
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
  NOTIFY: 'notify',
  ASSISTANT: 'assistant',
  SHIELD: 'shield',
  RECEIVE: 'receive',
} satisfies Record<GroupMsgMask['name'], MsgMask>;

export function toGroupMsgMask(mask: GroupMsgMask): MsgMask {
  return groupMsgMasks[mask.name];
}

export function fromGroupMsgMask(mask: MsgMask): GroupMsgMask {
  switch (mask) {
    case 'notify':
      return GroupMsgMask.NOTIFY;
    case 'assistant':
      return GroupMsgMask.ASSISTANT;
    case 'shield':
      return GroupMsgMask.SHIELD;
    case 'receive':
      return GroupMsgMask.RECEIVE;
  }
}

export function toFriend(friend: BotFriend): Friend {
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
  };
}

export function toGroup(group: BotGroup): Group {
  // `owner` is left out: acidify throws until the member list has been fetched.
  return {
    uin: Number(group.uin),
    name: group.name,
    remark: group.remark,
    memberCount: group.memberCount,
    capacity: group.capacity,
    createdAt: Number(group.createdAt),
    description: group.description,
    announcement: group.announcementPreview,
    msgMask: toGroupMsgMask(group.msgMask),
  };
}

export function toGroupMember(member: BotGroupMember): GroupMember {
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
  };
}

export function toGroupAnnouncement(announcement: BotGroupAnnouncement): GroupAnnouncement {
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
} satisfies Record<AcidifyRequestState['name'], RequestState>;

function toOptionalUin(uin: bigint | null | undefined): number | null {
  if (uin == null) return null;
  const value = Number(uin);
  return value > 0 ? value : null;
}

export function toFriendNotification(request: BotFriendRequest): FriendNotification {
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

function toGroupNotification(notification: BotGroupNotification, isFiltered: boolean): GroupNotification | undefined {
  if (notification instanceof BotGroupNotification.JoinRequest) {
    return {
      type: 'join-request',
      groupUin: Number(notification.groupUin),
      seq: notification.notificationSeq.toString(),
      isFiltered: notification.isFiltered,
      initiatorUin: Number(notification.initiatorUin),
      state: requestStates[notification.state.name],
      operatorUin: toOptionalUin(notification.operatorUin),
      comment: notification.comment,
    };
  }
  if (notification instanceof BotGroupNotification.InvitedJoinRequest) {
    return {
      type: 'invited-join-request',
      groupUin: Number(notification.groupUin),
      seq: notification.notificationSeq.toString(),
      isFiltered,
      initiatorUin: Number(notification.initiatorUin),
      targetUin: Number(notification.targetUserUin),
      state: requestStates[notification.state.name],
      operatorUin: toOptionalUin(notification.operatorUin),
    };
  }
  if (notification instanceof BotGroupNotification.AdminChange) {
    return {
      type: 'admin-change',
      groupUin: Number(notification.groupUin),
      seq: notification.notificationSeq.toString(),
      targetUin: Number(notification.targetUserUin),
      isSet: notification.isSet,
      operatorUin: Number(notification.operatorUin),
    };
  }
  if (notification instanceof BotGroupNotification.Kick) {
    return {
      type: 'kick',
      groupUin: Number(notification.groupUin),
      seq: notification.notificationSeq.toString(),
      targetUin: Number(notification.targetUserUin),
      operatorUin: Number(notification.operatorUin),
    };
  }
  if (notification instanceof BotGroupNotification.Quit) {
    return {
      type: 'quit',
      groupUin: Number(notification.groupUin),
      seq: notification.notificationSeq.toString(),
      targetUin: Number(notification.targetUserUin),
    };
  }
  return undefined;
}

export function toGroupNotificationPage(result: JsGroupNotifications, isFiltered: boolean): GroupNotificationPage {
  const notifications = result.notifications.flatMap((item) => toGroupNotification(item, isFiltered) ?? []);
  return {
    notifications,
    nextSequence: result.nextSequence == null || result.nextSequence === 0n ? null : result.nextSequence.toString(),
  };
}

function toGroupFile(file: BotGroupFileEntry): GroupFile {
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

function toGroupFolder(folder: BotGroupFolderEntry): GroupFolder {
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

export function toGroupFileList(folderId: string, result: BotGroupFileSystemList): GroupFileList {
  return {
    folderId,
    folders: list(result.folders).map(toGroupFolder),
    files: list(result.files).map(toGroupFile),
    isEnd: result.isEnd,
  };
}

function toEssenceSegment(segment: BotEssenceSegment): EssenceSegment | undefined {
  if (segment instanceof BotEssenceSegment.Text) return { type: 'text', text: segment.text };
  if (segment instanceof BotEssenceSegment.Face) return { type: 'face', faceId: segment.faceId, summary: '[表情]' };
  if (segment instanceof BotEssenceSegment.Image) {
    return { type: 'image', url: normalizeRemoteImageUrl(segment.imageUrl) };
  }
  if (segment instanceof BotEssenceSegment.Video) {
    return { type: 'video', thumbnailUrl: normalizeRemoteImageUrl(segment.thumbnailUrl) };
  }
  return undefined;
}

function toEssenceSegments(segments: KtList<BotEssenceSegment>): EssenceSegment[] {
  const result: EssenceSegment[] = [];
  for (const segment of list(segments)) {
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

function toGroupEssenceMessage(message: BotEssenceMessage): GroupEssenceMessage {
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

export function toGroupEssencePage(result: BotEssenceMessageResult): GroupEssencePage {
  const messages = list(result.messages).map(toGroupEssenceMessage);
  return {
    messages,
    isEnd: result.isEnd || messages.length === 0,
  };
}

export function toUserProfile(info: BotUserInfo): UserProfile {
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

export function toFaceDetail(detail: BotFaceDetail): FaceDetail {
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
    emojiNameAlias: [...list(detail.emojiNameAlias)],
    aniStickerWidth: detail.aniStickerWidth,
    aniStickerHeight: detail.aniStickerHeight,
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

export function toMarketFacePackage(pkg: BotMarketFacePackage): MarketFacePackage {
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

export function toMarketFace(face: BotMarketFace): MarketFace {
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

export function toUinList(uins: KtList<bigint>): number[] {
  return list(uins).map(Number);
}

export function fromSyncCursor(cursor: SyncCursor): BotSyncCursor {
  return new BotSyncCursor(
    cursor.c2cCookie,
    cursor.lastC2cCookie,
    BigInt(cursor.c2cLastMsgTime),
    BigInt(cursor.groupLastMsgTime),
  );
}

function toSyncCursor(cursor: BotSyncCursor): SyncCursor {
  return {
    c2cCookie: cursor.c2cCookie ?? null,
    lastC2cCookie: cursor.lastC2cCookie ?? null,
    c2cLastMsgTime: Number(cursor.c2cLastMsgTime),
    groupLastMsgTime: Number(cursor.groupLastMsgTime),
  };
}

function toSyncGroupNode(node: BotSyncGroupNode): SyncGroupNode {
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

export function toSyncGroupMessages(batch: BotSyncGroupMessages): SyncGroupMessages {
  const messages: RemoteMessage[] = [];
  for (const raw of list(batch.messages)) {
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

function toSyncFriendSession(session: BotSyncFriendSession): SyncFriendSession {
  const messages: RemoteMessage[] = [];
  for (const raw of list(session.messages)) {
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

export function toSyncFriendMessages(batch: BotSyncFriendMessages): SyncFriendMessages {
  const messages: RemoteMessage[] = [];
  for (const raw of list(batch.messages)) {
    const mapped = toRemoteMessage(raw);
    if (mapped) messages.push(mapped);
  }
  return {
    peerUin: Number(batch.peerUin),
    peerUid: batch.peerUid,
    messages,
  };
}

function toOnlineDevice(device: BotOnlineDevice): OnlineDevice {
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

export function toInfoSyncSnapshot(result: BotInfoSyncResult): InfoSyncSnapshot {
  const pinned = result.pinnedChats;
  return {
    cursor: toSyncCursor(result.cursor),
    groupNodes: list(result.groupNodes).map(toSyncGroupNode),
    groupMessages: list(result.groupMessages).map(toSyncGroupMessages),
    friendSessions: list(result.friendSessions).map(toSyncFriendSession),
    pinnedChats: pinned ? { friends: toUinList(pinned.friendUins), groups: toUinList(pinned.groupUins) } : null,
    onlineDevices: list(result.onlineDevices).map(toOnlineDevice),
    suggestSyncInterval: result.suggestSyncInterval,
    groupReplenishLimit: result.groupReplenishLimit,
    friendListSmallSeq: result.friendListSmallSeq,
    friendListBigSeq: result.friendListBigSeq,
    groupMsgStorageTime: Number(result.groupMsgStorageTime),
  };
}

/** Null for states that need no change on screen (the code was confirmed, or the state is unknown). */
export function toQrCodeState(state: QRCodeState): QrCodeState | null {
  switch (state.name) {
    case 'WAITING_FOR_SCAN':
      return 'waiting';
    case 'WAITING_FOR_CONFIRMATION':
      return 'scanned';
    case 'CODE_EXPIRED':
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
