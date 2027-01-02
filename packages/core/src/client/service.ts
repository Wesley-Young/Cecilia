import { serviceToken } from '@fraqjs/kernel';

import type {
  CollectionContent,
  CollectionCreateResult,
  CollectionCustomGroupList,
  CollectionDeleteResult,
  CollectionEditResult,
  CollectionEmbeddedMediaUpload,
  CollectionFileDownloadInfo,
  CollectionFileInfo,
  CollectionFullItem,
  CollectionGroupMappingPage,
  CollectionItem,
  CollectionListOptions,
  CollectionPage,
  CollectionUserInfo,
  CreateMediaCollectionInput,
  CreateTextCollectionInput,
} from '#core/model/collection.ts';
import type {
  Friend,
  FriendCategory,
  Group,
  GroupAnnouncement,
  GroupAnnouncementImageInput,
  GroupMember,
  GroupMemberLevelInfo,
  GroupMsgMask,
  SelfInfo,
  SendGroupAnnouncementInput,
  UserProfile,
} from '#core/model/contact.ts';
import type { GroupEssencePage } from '#core/model/essence.ts';
import type {
  AddCustomFaceResult,
  CustomFace,
  FaceDetail,
  FaceDetailResult,
  MarketFace,
  MarketFacePackage,
  SystemFaceCatalog,
} from '#core/model/face.ts';
import type { GroupAlbumMediaPage, GroupAlbumPage } from '#core/model/group-album.ts';
import type { GroupFileList } from '#core/model/group-file.ts';
import type { LoginState, QuickLoginCredentials } from '#core/model/login.ts';
import type { MailNotifySnapshot } from '#core/model/mail.ts';
import type {
  ForwardedMessage,
  InlineKeyboardClickResult,
  RemoteDatalineMessage,
  RemoteMessage,
} from '#core/model/message.ts';
import type { FriendNotification, GroupNotificationPage, GroupRequestType } from '#core/model/notification.ts';
import type { Peer } from '#core/model/peer.ts';
import type { ProtocolContextSnapshot, RawSsoPushPacket, RawSsoResponse } from '#core/model/protocol.ts';
import type {
  QzoneCommentPage,
  QzoneCommentRef,
  QzoneFeedCursor,
  QzoneFeedDetail,
  QzoneFeedPage,
  QzoneFeedRef,
  QzoneFeedTarget,
  QzoneReplyPage,
} from '#core/model/qzone.ts';
import type { ReactionUser } from '#core/model/reaction.ts';
import { marketFaceStaticUrl, marketFaceUrl, type OutgoingSegment } from '#core/model/segment.ts';
import type { AccountSettings } from '#core/model/settings.ts';
import type {
  FriendSyncRange,
  GroupSyncRange,
  InfoSyncSnapshot,
  SyncCursor,
  SyncFriendMessages,
  SyncGroupMessages,
} from '#core/model/sync.ts';

export interface LogoutOptions {
  /** Also clears saved login credentials (while preserving the device identity), requiring a QR scan next time. */
  clearCredentials?: boolean | undefined;
}

export interface SendResult {
  seq: number;
  time: number;
  /** Server-assigned `resId` when the message contains a root merged-forward bundle. */
  forwardResId?: string;
  /** Session-scoped dedup key returned for Dataline sends so live echoes and InfoSync never duplicate the row. */
  datalineDedupKey?: string;
}

export interface PinnedPeers {
  friends: number[];
  groups: number[];
}

export interface RecallReceipt {
  clientSeq: number;
  random: number;
  time: number;
}

export type FaceDetailLookup = (faceId: string) => FaceDetail | null;

export interface MediaUrlOptions {
  /** Bypasses any cached `rkey` URL template and requests a fresh temporary URL from the server. */
  refresh?: boolean;
}

export interface FileDownloadTarget {
  peer: Peer;
  fileId: string;
  /** Required for friend files; omitted for group and dataline files. */
  hash: string | null;
  /** Whether this account sent the file; friend and dataline files use it to pick the right owner/recipient. */
  outgoing: boolean;
}

export interface FileDownloadLink {
  url: string;
  /** Optional HTTP Cookie header value required by FTN download endpoints. */
  cookie?: string | undefined;
}

export interface FileUploadResult {
  fileId: string;
  /** Authoritative Dataline file message built from the FTN send result so it appears immediately without waiting for an echo. */
  datalineMessage?: RemoteDatalineMessage;
}

export interface FileUploadTarget {
  peer: Peer;
  /** Display file name sent to the peer. */
  fileName: string;
  /** Total file size in bytes. */
  size: number;
  /** Opens a fresh readable byte stream for each protocol pass (hash scan, then Highway upload). */
  openStream: () => AsyncIterable<Uint8Array>;
  /** Target folder ID for group uploads (defaults to `'/'`); ignored for friend uploads. */
  folderId?: string;
  /** Optional byte-level progress callback invoked during transfer (or once at completion on instant upload). */
  onProgress?: (uploaded: number, total: number) => void;
}

/**
 * The connection to the IM service, in domain terms. The acidify plugin provides it for real accounts and the mock
 * plugin for development; exactly one of them is installed. Login state changes and incoming messages are reported
 * as `client/*` events on the context.
 */
export abstract class ChatClient {
  static readonly token = serviceToken<ChatClient>('cecilia/ChatClient');

  abstract get loginState(): LoginState;

  /** The logged-in account; undefined until the first login succeeds. */
  get self(): SelfInfo | undefined {
    const state = this.loginState;
    return state.kind === 'online' ? state.self : undefined;
  }

  /** The logged-in account's NT UID (`u_...`), when available. */
  get selfUid(): string | undefined {
    return undefined;
  }

  /** Records externally learned `(uin, uid)` pairs into the client's in-memory identity cache. */
  recordIdentities(_entries: readonly { uin: number; uid: string }[]): void {}

  /** True for the in-memory development mock client. */
  get isMock(): boolean {
    return false;
  }

  /** Logs in with the saved session, or shows a QR code when there is none. */
  abstract login(): Promise<void>;

  /**
   * Retries a dropped connection right away with the saved session, dropping any hung attempt and resetting the
   * reconnect backoff. Does nothing when online or without a saved session.
   */
  abstract reconnect(): Promise<void>;

  /** Goes offline and pauses auto-login; clears saved login credentials only when `clearCredentials` is true. */
  abstract logout(options?: LogoutOptions): Promise<void>;

  /** Reconnects with new account settings, going offline first. The mock has nothing to configure. */
  abstract applySettings(settings: AccountSettings): Promise<void>;

  /**
   * Notifies the client that the host machine resumed from system sleep (`sleepMs` is the elapsed sleep duration when
   * known). Real protocol clients drop stale sockets and re-authenticate so offline messages are synced immediately.
   */
  handleSystemResume(_sleepMs?: number): void {}

  /** Registers a fast local face-catalog lookup so the protocol layer never needs its own face cache or timer. */
  setFaceDetailLookup(_lookup: FaceDetailLookup): void {}

  abstract getFriends(): Promise<Friend[]>;
  /** Server friend categories ordered by `sortId`. */
  abstract getFriendCategories(): Promise<FriendCategory[]>;
  abstract createFriendCategory(name: string, sortId?: number): Promise<FriendCategory>;
  abstract renameFriendCategory(categoryId: number, name: string): Promise<void>;
  abstract deleteFriendCategory(categoryId: number): Promise<void>;
  abstract reorderFriendCategories(categoryIds: number[]): Promise<void>;
  abstract getGroups(): Promise<Group[]>;
  abstract getGroupWholeMute(group: number): Promise<boolean>;
  abstract getGroupMembers(group: number): Promise<GroupMember[]>;
  abstract getGroupMemberLevelInfo(group: number): Promise<GroupMemberLevelInfo>;
  abstract getGroupAnnouncements(group: number): Promise<GroupAnnouncement[]>;
  /** Resolves an existing announcement's image URL into a re-uploadable image input before editing. */
  abstract prepareGroupAnnouncementImage(url: string): Promise<GroupAnnouncementImageInput>;
  /** Publishes a new group announcement and returns its server-assigned announcement ID. */
  abstract sendGroupAnnouncement(group: number, input: SendGroupAnnouncementInput): Promise<string>;
  /** Permanently deletes one published group announcement. */
  abstract deleteGroupAnnouncement(group: number, announcementId: string): Promise<void>;
  /** Recent friend request notifications, newest first. */
  abstract getFriendRequests(isFiltered?: boolean, limit?: number): Promise<FriendNotification[]>;
  /** Accepts or rejects a pending friend request; filtered requests only support accepting. */
  abstract setFriendRequest(initiatorUid: string, accept: boolean, isFiltered?: boolean): Promise<void>;
  /** An empty `remark` clears the friend's remark. */
  abstract setFriendRemark(uin: number, remark: string): Promise<void>;
  /** Moves a friend into the given server friend category (`categoryId`). */
  abstract setFriendCategory(uin: number, categoryId: number): Promise<void>;
  /** One page of group notifications starting from `startSequence` (the latest when omitted). */
  abstract getGroupNotifications(
    startSequence?: string,
    isFiltered?: boolean,
    count?: number,
  ): Promise<GroupNotificationPage>;
  /** Accepts or rejects a pending group join or invited-join request. */
  abstract setGroupRequest(
    group: number,
    seq: string,
    type: GroupRequestType,
    accept: boolean,
    isFiltered?: boolean,
    reason?: string,
  ): Promise<void>;
  /** Accepts or rejects a pending group invitation addressed to the signed-in account. */
  abstract setGroupInvitation(group: number, seq: string, accept: boolean): Promise<void>;
  abstract getUserProfile(uin: number): Promise<UserProfile>;
  abstract getUserProfileByUid(uid: string): Promise<UserProfile>;
  /** An empty `card` clears it, so the member shows under their nickname. */
  abstract setMemberCard(group: number, uin: number, card: string): Promise<void>;
  /** An empty `title` clears the member's special title; QQ limits titles to 18 UTF-8 bytes. */
  abstract setMemberTitle(group: number, uin: number, title: string): Promise<void>;
  /** Mutes a group member for `duration` seconds (`0` unmutes); non-zero durations are 1 minute to 30 days. */
  abstract setMemberMute(group: number, uin: number, duration: number): Promise<void>;
  abstract setGroupMsgMask(group: number, msgMask: GroupMsgMask): Promise<void>;
  abstract getPinned(): Promise<PinnedPeers>;
  abstract setPinned(peer: Peer, pinned: boolean): Promise<void>;

  /** Runs a RegisterProxy info sync (`SsoInfoSync` / `InfoSyncPush`), returning conversations, messages, and updated cursor. */
  abstract syncInfo(cursor?: SyncCursor): Promise<InfoSyncSnapshot>;

  /** Batch-fetches missing sequence ranges for multiple groups (`SsoSyncGroupMsg` / `GroupMsgPush`). */
  abstract batchSyncGroupMessages(ranges: GroupSyncRange[]): Promise<SyncGroupMessages[]>;

  /** Batch-fetches missing sequence ranges for multiple friends (`SsoBatchGetC2cMsg` / `C2cMsgPush`). */
  abstract batchSyncFriendMessages(ranges: FriendSyncRange[]): Promise<SyncFriendMessages[]>;

  /** `clientSeq` and `random` come back on the echoed message, so the caller can match it to its pending copy. */
  abstract sendMessage(peer: Peer, segments: OutgoingSegment[], clientSeq: number, random: number): Promise<SendResult>;

  abstract recallMessage(peer: Peer, seq: number, receipt?: RecallReceipt): Promise<void>;

  /** Sends a poke / nudge in a friend or group chat. */
  abstract sendNudge(peer: Peer, targetUin: number): Promise<void>;

  /** Adds or removes an emoji reaction on a group message. */
  abstract setGroupMessageReaction(
    group: number,
    seq: number,
    code: string,
    type: number,
    isAdd: boolean,
  ): Promise<void>;

  /** All group members who reacted to a message with `(code, type)`. */
  abstract getGroupMessageReactionUsers(
    group: number,
    seq: number,
    code: string,
    type: number,
  ): Promise<ReactionUser[]>;

  /** Triggers a server callback (`0x112e_1`) for a callback-type inline keyboard button on a message. */
  abstract clickInlineKeyboardButton(
    peer: Peer,
    botAppId: string,
    seq: number,
    buttonId: string,
    callbackData?: string,
  ): Promise<InlineKeyboardClickResult>;

  /** Messages up to and including `startSeq` (the latest when omitted), oldest first. At most 30. */
  abstract getHistory(peer: Peer, limit: number, startSeq?: number): Promise<RemoteMessage[]>;

  abstract markRead(peer: Peer, seq: number, time: number): Promise<void>;

  /** A temporary URL for an image segment's `fileId`; it expires after a while. */
  abstract getImageUrl(fileId: string, options?: MediaUrlOptions): Promise<string>;

  /** A downloadable raster image URL used when re-uploading an existing image (`+1` / merged forward). */
  getUploadableImageUrl(fileId: string, options?: MediaUrlOptions): Promise<string> {
    return this.getImageUrl(fileId, options);
  }

  /** A temporary URL for a video segment's cover thumbnail; it expires after a while. */
  abstract getVideoThumbnailUrl(fileId: string, thumbFileId?: string, options?: MediaUrlOptions): Promise<string>;

  /** A downloadable raster thumbnail URL used when re-uploading an existing video in a merged forward. */
  getUploadableVideoThumbnailUrl(fileId: string, thumbFileId?: string, options?: MediaUrlOptions): Promise<string> {
    return this.getVideoThumbnailUrl(fileId, thumbFileId, options);
  }

  /** A temporary download URL for a video segment's `fileId`; it expires after a while. */
  abstract getVideoUrl(fileId: string, options?: MediaUrlOptions): Promise<string>;

  /** A temporary download URL for a voice (`record`) segment's `fileId`; it expires after a while. */
  abstract getRecordUrl(fileId: string, options?: MediaUrlOptions): Promise<string>;

  /** Transcribes a voice (`record`) message in a friend or group chat to text on demand. */
  abstract transcribeVoice(peer: Peer, seq: number): Promise<string>;

  /** A temporary download URL for a file segment; it expires after a while. */
  abstract getFileUrl(target: FileDownloadTarget): Promise<string>;

  /** Temporary download URL plus optional HTTP Cookie header for a file segment (needed by dataline FTN files). */
  async getFileDownload(target: FileDownloadTarget): Promise<FileDownloadLink> {
    return { url: await this.getFileUrl(target) };
  }

  /** Streams a local file to a friend, group, or dataline device (and broadcasts it), returning the server's file ID. */
  abstract uploadFile(target: FileUploadTarget): Promise<FileUploadResult>;

  /** One page of folders and files directly inside `folderId` (defaults to `'/'`), starting at `startIndex`. */
  abstract getGroupFiles(group: number, folderId?: string, startIndex?: number, limit?: number): Promise<GroupFileList>;

  /** One page of a group's photo albums, cursor-paginated via `attachInfo`. */
  abstract getGroupAlbums(group: number, attachInfo?: string): Promise<GroupAlbumPage>;

  /** One page of batches and media items inside one group album, cursor-paginated via `attachInfo`. */
  abstract getGroupAlbumMedia(group: number, albumId: string, attachInfo?: string): Promise<GroupAlbumMediaPage>;

  /** One 0-based page of a group's essence messages (`pageSize` items per page). */
  abstract getGroupEssenceMessages(group: number, pageIndex: number, pageSize: number): Promise<GroupEssencePage>;

  /** The messages inside a forwarded bundle identified by its `resId`. */
  abstract getForwardedMessages(resId: string): Promise<ForwardedMessage[]>;

  /** Structured system face catalog (`normalPanel`, `superPanel`, `redHeartPanel` with groups) from the server. */
  abstract getSystemFaceCatalog(): Promise<SystemFaceCatalog>;

  /** Metadata for a single system face by ID (`0x9155_1`), plus whether the server requests a panel catalog refresh. */
  abstract getFaceDetail(faceId: string): Promise<FaceDetailResult>;

  /** Account's favorited custom faces, including server-side remarks (`fetchCustomFaces` + `fetchCustomFaceDescs`). */
  abstract getCustomFaces(): Promise<CustomFace[]>;

  /** Uploads image bytes to the account's favorited custom faces (`ImgStore.BDHExpressionRoam`). */
  abstract addCustomFace(data: Uint8Array): Promise<AddCustomFaceResult>;

  /** Updates or clears (when `desc` is empty) the remark on one favorited custom face (`0x902e_1`). */
  abstract setCustomFaceDesc(resId: string, desc: string, md5?: string): Promise<void>;

  /** Removes one or more favorited custom faces from the account (`Faceroam.OpReq`). */
  abstract deleteCustomFaces(resIds: string[]): Promise<void>;

  /** Downloadable raster image URLs (in preference order) for adding a market face to favorited custom faces. */
  getUploadableMarketFaceUrls(emojiId: string): string[] {
    return [marketFaceUrl(emojiId), marketFaceStaticUrl(emojiId)];
  }

  /** Owned market face packages for this account (`getMarketFacePackages`). */
  abstract getMarketFacePackages(): Promise<MarketFacePackage[]>;

  /** Stickers inside one owned market face package (`getMarketFaces`). */
  abstract getMarketFaces(emojiPackageId: number, fetchKeys?: boolean): Promise<MarketFace[]>;

  /** Send keys for specific market faces inside `emojiPackageId` (`BQMallSvc.TabOpReq`). */
  abstract getMarketFaceKeys(emojiPackageId: number, emojiIds: string[]): Promise<string[]>;

  abstract getQzoneFeeds(target: QzoneFeedTarget, cursor?: QzoneFeedCursor): Promise<QzoneFeedPage>;
  abstract getQzoneFeedDetail(feed: QzoneFeedRef, attachInfo?: string): Promise<QzoneFeedDetail>;
  abstract getQzoneComments(feed: QzoneFeedRef, attachInfo?: string): Promise<QzoneCommentPage>;
  abstract getQzoneReplies(
    feed: QzoneFeedRef,
    comment: QzoneCommentRef,
    attachInfo?: string,
    commentAttachInfo?: string,
  ): Promise<QzoneReplyPage>;

  abstract getCollectionUserInfo(): Promise<CollectionUserInfo>;
  abstract getCollectionCustomGroups(
    modifyGroupIdTime?: number,
    modifyGroupTime?: number,
  ): Promise<CollectionCustomGroupList>;
  abstract getCollectionGroupMappings(startTime?: number, count?: number): Promise<CollectionGroupMappingPage>;
  abstract getCollectionItems(options?: CollectionListOptions): Promise<CollectionPage>;
  abstract getCollectionContents(cids: string[]): Promise<CollectionContent[]>;
  abstract getCollectionFullItems(cids: string[]): Promise<CollectionFullItem[]>;
  abstract applyCollectionFileDownload(
    cid: string,
    fileInfo: CollectionFileInfo,
    options?: { needThumb?: boolean; thumbSize?: number },
  ): Promise<CollectionFileDownloadInfo>;
  abstract createTextCollection(input: CreateTextCollectionInput): Promise<CollectionCreateResult>;
  abstract createMediaCollection(input: CreateMediaCollectionInput): Promise<CollectionCreateResult>;
  abstract editCollectionItem(
    item: CollectionItem,
    content: CollectionContent,
    mediaUploads?: readonly CollectionEmbeddedMediaUpload[],
  ): Promise<CollectionEditResult>;
  abstract deleteCollectionItems(cids: string[]): Promise<CollectionDeleteResult>;

  /** Fetches fresh `0x773_0` channel cipher and `0x102a_1` clientKey for the desktop web quick-login relay. */
  abstract getQuickLoginCredentials(): Promise<QuickLoginCredentials>;

  /** Exchanges an NTQQ local database header `ps_key` for its plaintext SQLCipher key (`OidbSvcTrpcTcp.0xcde_2`). */
  abstract requestDbDecryptKey(meta: Uint8Array): Promise<Uint8Array>;

  /** Fetches the lossless raw `CommonMessage` protobuf bytes for a friend or group message by `(peer, seq)`. */
  abstract getRawMessageProtobuf(peer: Peer, seq: number): Promise<Uint8Array | null>;

  /** Returns the non-sensitive static protocol and AppInfo metadata for the active online account, or `null` when offline. */
  abstract getProtocolContext(): ProtocolContextSnapshot | null;

  /** Sends a bounded, authenticated business SSO packet using default session encryption (no login/encrypt overrides). */
  abstract sendRawPacket(cmd: string, payload: Uint8Array, options?: { timeoutMs?: number }): Promise<RawSsoResponse>;

  /** Subscribes to incoming server SSO push packets for one exact command; survives reconnects until disposed. */
  abstract onPushPacket(command: string, listener: (packet: RawSsoPushPacket) => void): () => void;

  /** Resolves a QQ number to its NT UID (`u_...`), checking the local identity cache first. */
  abstract resolveUid(uin: number, options?: { groupHint?: number; cacheOnly?: boolean }): Promise<string | null>;

  /** Resolves an NT UID (`u_...`) to its QQ number, checking the local identity cache first. */
  abstract resolveUin(uid: string, options?: { cacheOnly?: boolean }): Promise<number | null>;

  /** Fetches the account's QQ Mail notification summary and any newly arrived mail items. */
  abstract fetchMailNotifyInfo(): Promise<MailNotifySnapshot>;

  /** Marks the given QQ Mail IDs as notified on the server. */
  abstract markMailsNotified(mailIds: string[]): Promise<void>;

  /** Moves the given QQ Mail IDs to the trash on the server. */
  abstract deleteMails(mailIds: string[]): Promise<void>;
}
