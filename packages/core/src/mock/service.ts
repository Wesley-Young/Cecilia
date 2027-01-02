import {
  ChatClient,
  type FileDownloadTarget,
  type FileUploadResult,
  type FileUploadTarget,
  type LogoutOptions,
  type PinnedPeers,
  type SendResult,
} from '#core/client/service.ts';
import { MockCollectionStore } from '#core/collections/mock.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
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
import {
  canManageGroupAnnouncements,
  canMuteMember,
  type Friend,
  type FriendCategory,
  type Group,
  type GroupAnnouncement,
  type GroupAnnouncementImageInput,
  type GroupMember,
  type GroupMemberLevelInfo,
  type GroupMsgMask,
  isValidMuteDuration,
  maxMemberTitleBytes,
  memberName,
  type SendGroupAnnouncementInput,
  sortFriendCategories,
  type UserProfile,
  utf8ByteLength,
} from '#core/model/contact.ts';
import type { GroupEssencePage } from '#core/model/essence.ts';
import {
  type AddCustomFaceResult,
  type CustomFace,
  type FaceDetailResult,
  faceSummary,
  type MarketFace,
  type MarketFacePackage,
  type SystemFaceCatalog,
} from '#core/model/face.ts';
import type { GroupAlbumMediaPage, GroupAlbumPage } from '#core/model/group-album.ts';
import type { GroupFile, GroupFileList } from '#core/model/group-file.ts';
import type { LoginState, QuickLoginCredentials } from '#core/model/login.ts';
import type { IncomingMail, MailNotifySnapshot } from '#core/model/mail.ts';
import {
  datalineSessionDedupKey,
  type ForwardedMessage,
  type InlineKeyboardClickResult,
  type RemoteMessage,
  type Sender,
  type SenderMemberInfo,
} from '#core/model/message.ts';
import type {
  FriendNotification,
  GroupNotification,
  GroupNotificationPage,
  GroupRequestType,
} from '#core/model/notification.ts';
import { isSendableDatalinePeer, type Peer, peerKey } from '#core/model/peer.ts';
import { concatBytes, encodeBytesField, encodeStringField, encodeVarintField } from '#core/model/protobuf.ts';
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
import {
  type MessageReaction,
  type ReactionUser,
  reactionKey,
  reactionTypeEmoji,
  reactionTypeFace,
} from '#core/model/reaction.ts';
import {
  defaultImageSummary,
  isDatalineSupportedFaceId,
  type OutgoingSegment,
  type Segment,
  sniffImageFormat,
  summarize,
  toLocalSegments,
} from '#core/model/segment.ts';
import type {
  FriendSyncRange,
  GroupSyncRange,
  InfoSyncSnapshot,
  SyncCursor,
  SyncFriendMessages,
  SyncGroupMessages,
} from '#core/model/sync.ts';
import {
  getMockQzoneComments,
  getMockQzoneFeedDetail,
  getMockQzonePage,
  getMockQzoneReplies,
} from '#core/qzone/mock.ts';
import {
  friends,
  getMockGroupAnnouncements,
  getMockGroupMemberLevelInfo,
  groups,
  initialFriendCategories,
  member,
  members,
  mockStrangers,
  self,
  speakers,
} from './contacts.ts';
import {
  buildMockMarketFacePackages,
  buildMockMarketFaces,
  buildMockSystemFaceCatalog,
  getMockCustomFaces,
  mockFaceDetails,
  mockFaceMessage,
  mockMarketFace,
  mockMarketFaceUrl,
} from './faces.ts';
import { getMockGroupAlbumMedia, getMockGroupAlbums } from './group-albums.ts';
import { getMockGroupEssenceMessages } from './group-essence.ts';
import { getMockGroupFiles } from './group-files.ts';
import {
  mockImage,
  mockImageMimeTypes,
  mockQrCodeUrl,
  mockRecord,
  mockVideo,
  mockVideoDurations,
  mockVoiceTranscripts,
  type Picture,
  placeholderImage,
  placeholderQrCode,
  synthesizeMockMarketFacePng,
  synthesizeMockPicturePng,
  synthesizeMockSilk,
  synthesizeMockWebm,
} from './media.ts';
import {
  createMockDatalineMessages,
  getMockForwardedMessages,
  initialConversationSeeds,
  initialHistory,
  lines,
  mockFile,
  mockForward,
  mockLightApp,
  mockNudgeTemplates,
  scriptedTails,
} from './messages.ts';
import {
  createMockFilteredFriendNotifications,
  createMockFriendNotifications,
  createMockGroupNotifications,
} from './notifications.ts';
import { delay, showcaseClock } from './utils.ts';

import { createHash } from 'node:crypto';

export interface MockOptions {
  /** Suppress periodic random group chatter (useful for capturing stable screenshots). */
  quiet?: boolean | undefined;
}

function sniffMockVideoMime(head: Uint8Array) {
  if (head.byteLength >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    const ascii = Buffer.from(head.subarray(0, Math.min(head.byteLength, 64))).toString('latin1');
    return ascii.includes('webm') ? 'video/webm' : 'video/x-matroska';
  }
  if (head.byteLength >= 12 && head[4] === 0x66 && head[5] === 0x74 && head[6] === 0x79 && head[7] === 0x70) {
    const brand = Buffer.from(head.subarray(8, 12)).toString('ascii');
    if (brand === 'qt  ') return 'video/quicktime';
    return 'video/mp4';
  }
  return 'video/mp4';
}

/** ChatClient with made-up contacts and replies, for developing the interface without an account. */
export class MockClient extends ChatClient {
  private state: LoginState = { kind: 'idle', withSession: true };
  private generation = 0;
  /** The newest seq per conversation. */
  private readonly latest = new Map<string, number>();
  /**
   * Where seqs start this run. It grows with the clock, so a restarted mock never reuses a seq an earlier run left
   * in the database (the store would take the new message for one it already has).
   */
  private readonly base = Math.floor(Date.now() / 1000) - 1_700_000_000;
  /** Fixed evening wall-clock anchor (20:30 today) so mock timelines are realistic and deterministic at any hour. */
  private readonly baseTime = showcaseClock(20, 30);
  private readonly quiet: boolean;
  private seeded = false;
  private readonly timers = new Set<NodeJS.Timeout>();
  /** Messages sent and received this run, by `peerKey:seq`; the others are made up from their seq. */
  private readonly recent = new Map<string, RemoteMessage>();
  /** Tracks `"失败一次"` messages that already failed once, so retrying them succeeds. */
  private readonly failedOnce = new Set<string>();
  private readonly pinnedFriends = new Set<number>();
  private readonly pinnedGroups = new Set([20001]);
  /** Authoritative mock reaction user lists, keyed by `group:seq` -> `type:code` -> ordered UIN list. */
  private readonly reactionUsers = new Map<string, Map<string, { code: string; type: number; uins: number[] }>>();
  private loggedInBefore = true;
  private nudgeCounter = 0;
  private uploadCounter = 0;
  private datalineSessionCounter = 0;
  private forwardCounter = 0;
  private videoCounter = 0;
  /** Merged-forward bundles sent during this mock session, keyed by synthetic `resId`. */
  private readonly sentForwards = new Map<string, ForwardedMessage[]>();
  /** Outgoing videos sent during this mock session, keyed by synthetic `fileId`. */
  private readonly sentVideos = new Map<string, { data: Uint8Array; mimeType: string }>();
  /** Group files uploaded during this mock session, keyed by `${group}:${folderId}`, newest first. */
  private readonly uploadedGroupFiles = new Map<string, GroupFile[]>();
  private readonly friendList = friends.map((friend) => ({ ...friend }));
  private readonly groupList = groups.map((group) => ({ ...group }));
  private readonly handledGroupInvitations = new Set<string>();
  private friendCategories = initialFriendCategories.map((category) => ({ ...category }));
  private nextCategoryId = 4;
  /** Per-group member lists; this account owns group 20002 so owner-only features can be exercised in mock mode. */
  private readonly membersByGroup = new Map<number, GroupMember[]>();
  /** Mutable per-group announcements for mock create/edit/delete flows. */
  private readonly announcementsByGroup = new Map<number, GroupAnnouncement[]>();
  private nextAnnouncementId = 100;
  private readonly friendNotificationsNormal: FriendNotification[];
  private readonly friendNotificationsFiltered: FriendNotification[];
  private readonly groupNotificationsNormal: GroupNotification[];
  private readonly groupNotificationsFiltered: GroupNotification[];
  private readonly customFaces = getMockCustomFaces();
  private readonly collectionStore = new MockCollectionStore(self.uin);
  private mockMails: IncomingMail[];
  private readonly notifiedMailIds = new Set<string>();
  private readonly ctx: ChatContext;

  constructor(ctx: ChatContext, options: MockOptions = {}) {
    super();
    this.ctx = ctx;
    this.quiet = options.quiet === true;
    const now = this.baseTime;
    this.friendNotificationsNormal = createMockFriendNotifications(now);
    this.friendNotificationsFiltered = createMockFilteredFriendNotifications(now);
    const groupNotifications = createMockGroupNotifications(now);
    this.groupNotificationsNormal = groupNotifications.normal;
    this.groupNotificationsFiltered = groupNotifications.filtered;
    this.mockMails = [
      {
        uin: self.uin,
        mailId: 'mock-mail-1',
        sender: 'noreply@github.com',
        name: 'GitHub',
        subject: '[Wesley-Young/Cecilia] Pull request #58: Integrate QQ Mail API',
        preview: 'All checks have passed on the latest commit. Ready for final review.',
        time: now - 180,
        readUrl: 'https://mail.qq.com/',
      },
      {
        uin: self.uin,
        mailId: 'mock-mail-2',
        sender: 'service@qq.com',
        name: 'QQ 邮箱团队',
        subject: '欢迎使用 QQ 邮箱网页版与桌面提醒',
        preview: '新邮件到达时将即时推送摘要到 Cecilia 会话列表中，点击卡片即可跳转阅读。',
        time: now - 3600,
        readUrl: 'https://mail.qq.com/',
      },
      {
        uin: self.uin,
        mailId: 'mock-mail-3',
        sender: 'weekly@typescript.dev',
        name: 'TypeScript Weekly',
        subject: 'TypeScript 7 native compiler preview & workspace updates',
        preview: 'Highlights from this week include faster type checking across monorepos and improved diagnostics.',
        time: now - 86_400,
        readUrl: 'https://mail.qq.com/',
      },
    ];
  }

  get loginState(): LoginState {
    return this.state;
  }

  async login() {
    if (this.state.kind === 'online' || this.state.kind === 'logging-in' || this.state.kind === 'qrcode') return;
    const generation = this.generation;
    if (this.loggedInBefore) {
      this.setState({ kind: 'logging-in', withSession: true });
      await delay(400);
    } else {
      this.setState({ kind: 'qrcode', image: placeholderQrCode(), url: mockQrCodeUrl, state: 'waiting' });
      await delay(1500);
      if (this.generation !== generation) return;
      this.setState({ kind: 'qrcode', image: placeholderQrCode(), url: mockQrCodeUrl, state: 'scanned' });
      await delay(1000);
    }
    if (this.generation !== generation) return;
    this.loggedInBefore = true;
    this.setState({ kind: 'online', self });
    if (!this.seeded) {
      this.later(250, () => {
        if (this.state.kind !== 'online' || this.seeded) return;
        this.seeded = true;
        this.seedInitialConversations();
      });
    }
  }

  async logout(options: LogoutOptions = {}) {
    this.generation += 1;
    if (options.clearCredentials) this.loggedInBefore = false;
    this.setState({ kind: 'idle', withSession: this.loggedInBefore });
  }

  async applySettings() {}

  async reconnect() {}

  async getFriends(): Promise<Friend[]> {
    return this.friendList.map((friend) => ({ ...friend }));
  }

  async getFriendCategories(): Promise<FriendCategory[]> {
    return sortFriendCategories(this.friendCategories).map((category) => ({ ...category }));
  }

  async createFriendCategory(name: string, sortId?: number): Promise<FriendCategory> {
    this.ensureOnline();
    await delay(180);
    const maxSort = this.friendCategories.reduce((max, item) => Math.max(max, item.sortId), -1);
    const created: FriendCategory = {
      id: this.nextCategoryId++,
      name,
      sortId: sortId ?? maxSort + 1,
    };
    this.friendCategories.push(created);
    return { ...created };
  }

  async renameFriendCategory(categoryId: number, name: string): Promise<void> {
    this.ensureOnline();
    await delay(180);
    const target = this.friendCategories.find((item) => item.id === categoryId);
    if (!target) throw new AppError('not_found', '好友分组不存在');
    target.name = name;
    for (const friend of this.friendList) {
      if (friend.categoryId === categoryId) friend.category = name;
    }
  }

  async deleteFriendCategory(categoryId: number): Promise<void> {
    this.ensureOnline();
    await delay(180);
    if (categoryId === 0) throw new AppError('bad_request', '默认分组不能删除');
    const index = this.friendCategories.findIndex((item) => item.id === categoryId);
    if (index === -1) throw new AppError('not_found', '好友分组不存在');
    this.friendCategories.splice(index, 1);
    const defaultName = this.friendCategories.find((item) => item.id === 0)?.name ?? '我的好友';
    for (const friend of this.friendList) {
      if (friend.categoryId === categoryId) {
        friend.categoryId = 0;
        friend.category = defaultName;
      }
    }
  }

  async reorderFriendCategories(categoryIds: number[]): Promise<void> {
    this.ensureOnline();
    await delay(180);
    const byId = new Map(this.friendCategories.map((item) => [item.id, item]));
    const ordered: FriendCategory[] = [];
    for (const id of categoryIds) {
      const category = byId.get(id);
      if (!category) continue;
      ordered.push(category);
      byId.delete(id);
    }
    for (const remaining of sortFriendCategories([...byId.values()])) {
      ordered.push(remaining);
    }
    this.friendCategories = ordered.map((category, index) => ({ ...category, sortId: index }));
  }

  async getGroups(): Promise<Group[]> {
    return this.groupList.map((group) => ({ ...group }));
  }

  async getGroupWholeMute(group: number): Promise<boolean> {
    this.ensureOnline();
    return this.groupList.find((candidate) => candidate.uin === group)?.wholeMuted ?? false;
  }

  private groupMembersOf(group: number): GroupMember[] {
    let list = this.membersByGroup.get(group);
    if (!list) {
      const initialMutedUntil = Math.floor(Date.now() / 1000) + 2 * 3600;
      list = members.map((entry) => {
        const specialConcerned = entry.uin === 10001 || entry.uin === 10003;
        const base =
          entry.uin === 10006
            ? { ...entry, mutedUntil: initialMutedUntil, specialConcerned }
            : { ...entry, specialConcerned };
        if (group === 20002) {
          if (base.uin === self.uin) return { ...base, role: 'owner', title: '群主大人' };
          if (base.uin === 10001) return { ...base, role: 'admin' };
          return base;
        }
        if (group !== 20001 && base.uin === self.uin) {
          return { ...base, role: 'member' };
        }
        return base;
      });
      this.membersByGroup.set(group, list);
    }
    return list;
  }

  async getGroupMembers(group: number): Promise<GroupMember[]> {
    await delay(300);
    return this.groupMembersOf(group).map((entry) => ({ ...entry }));
  }

  async getGroupMemberLevelInfo(group: number): Promise<GroupMemberLevelInfo> {
    this.ensureOnline();
    await delay(120);
    return getMockGroupMemberLevelInfo(group);
  }

  private groupAnnouncementsOf(group: number) {
    let list = this.announcementsByGroup.get(group);
    if (!list) {
      list = getMockGroupAnnouncements(group, Math.floor(Date.now() / 1000)).map((item) => ({ ...item }));
      this.announcementsByGroup.set(group, list);
    }
    return list;
  }

  private syncMockGroupAnnouncementPreview(group: number) {
    const sorted = [...this.groupAnnouncementsOf(group)].sort(
      (a, b) => Number(b.isPinned) - Number(a.isPinned) || b.time - a.time,
    );
    const target = this.groupList.find((item) => item.uin === group);
    if (target) target.announcement = sorted[0]?.content ?? '';
  }

  async getGroupAnnouncements(group: number): Promise<GroupAnnouncement[]> {
    this.ensureOnline();
    await delay(250);
    return this.groupAnnouncementsOf(group).map((item) => ({ ...item }));
  }

  async prepareGroupAnnouncementImage(url: string): Promise<GroupAnnouncementImageInput> {
    this.ensureOnline();
    await delay(80);
    return { kind: 'url', url };
  }

  async sendGroupAnnouncement(group: number, input: SendGroupAnnouncementInput): Promise<string> {
    this.ensureOnline();
    const me = this.groupMembersOf(group).find((candidate) => candidate.uin === self.uin);
    if (!canManageGroupAnnouncements(me)) {
      throw new AppError('forbidden', '只有群主和管理员才能管理群公告');
    }
    await delay(260);
    const id = `mock-announce-${++this.nextAnnouncementId}`;
    let imageUrl: string | null = null;
    if (input.image?.kind === 'url') {
      imageUrl = input.image.url;
    } else if (input.image?.kind === 'bytes') {
      const mime = mockImageMimeTypes[input.image.format];
      imageUrl = `data:${mime};base64,${Buffer.from(input.image.data).toString('base64')}`;
    }
    const list = this.groupAnnouncementsOf(group);
    list.unshift({
      id,
      senderUin: self.uin,
      time: Math.floor(Date.now() / 1000),
      content: input.content,
      imageUrl,
      isPinned: input.isPinned,
      confirmRequired: input.confirmRequired,
      showToNewMember: false,
      showEditCard: input.showEditCard,
      showTipWindow: input.showTipWindow,
    });
    this.syncMockGroupAnnouncementPreview(group);
    return id;
  }

  async deleteGroupAnnouncement(group: number, announcementId: string): Promise<void> {
    this.ensureOnline();
    const me = this.groupMembersOf(group).find((candidate) => candidate.uin === self.uin);
    if (!canManageGroupAnnouncements(me)) {
      throw new AppError('forbidden', '只有群主和管理员才能管理群公告');
    }
    await delay(220);
    const list = this.groupAnnouncementsOf(group);
    const index = list.findIndex((item) => item.id === announcementId);
    if (index === -1) throw new AppError('not_found', '原公告不存在或已被删除');
    list.splice(index, 1);
    this.syncMockGroupAnnouncementPreview(group);
  }

  async getFriendRequests(isFiltered = false, limit = 80): Promise<FriendNotification[]> {
    this.ensureOnline();
    await delay(220);
    const source = isFiltered ? this.friendNotificationsFiltered : this.friendNotificationsNormal;
    return source.slice(0, limit).map((item) => ({ ...item }));
  }

  async setFriendRequest(initiatorUid: string, accept: boolean, isFiltered = false): Promise<void> {
    this.ensureOnline();
    if (isFiltered && !accept) {
      throw new AppError('bad_request', '已过滤的好友申请仅支持同意');
    }
    await delay(250);
    const source = isFiltered ? this.friendNotificationsFiltered : this.friendNotificationsNormal;
    const target = source.find((item) => item.initiatorUid === initiatorUid && item.state === 'pending');
    if (!target) throw new AppError('not_found', '好友申请不存在或已处理');
    target.state = accept ? 'accepted' : 'rejected';
    if (accept && !this.friendList.some((friend) => friend.uin === target.initiatorUin)) {
      const profile = mockStrangers.get(target.initiatorUin);
      this.friendList.push({
        uin: target.initiatorUin,
        nickname: profile?.nickname ?? String(target.initiatorUin),
        remark: '',
        bio: profile?.bio ?? '',
        qid: '',
        age: 18 + (target.initiatorUin % 15),
        gender: (['male', 'female', 'unknown'] as const)[target.initiatorUin % 3] ?? 'unknown',
        categoryId: 0,
        category: this.friendCategories.find((item) => item.id === 0)?.name ?? '我的好友',
        doNotDisturb: false,
        specialCare: false,
      });
    }
  }

  async setFriendRemark(uin: number, remark: string): Promise<void> {
    this.ensureOnline();
    await delay(200);
    const friend = this.friendList.find((item) => item.uin === uin);
    if (!friend) throw new AppError('not_found', '好友不存在');
    friend.remark = remark;
  }

  async setFriendCategory(uin: number, categoryId: number): Promise<void> {
    this.ensureOnline();
    await delay(200);
    const friend = this.friendList.find((item) => item.uin === uin);
    if (!friend) throw new AppError('not_found', '好友不存在');
    const existingName =
      this.friendCategories.find((item) => item.id === categoryId)?.name ??
      this.friendList.find((item) => item.categoryId === categoryId && item.category)?.category;
    friend.categoryId = categoryId;
    friend.category = existingName ?? (categoryId === 0 ? '我的好友' : `分组 ${categoryId}`);
  }

  async getGroupNotifications(startSequence?: string, isFiltered = false, count = 20): Promise<GroupNotificationPage> {
    this.ensureOnline();
    await delay(260);
    const source = isFiltered ? this.groupNotificationsFiltered : this.groupNotificationsNormal;
    const startIndex = startSequence ? source.findIndex((item) => BigInt(item.seq) < BigInt(startSequence)) : 0;
    if (startIndex === -1) return { notifications: [], nextSequence: null };
    const page = source.slice(startIndex, startIndex + count);
    const hasMore = startIndex + count < source.length;
    const last = page.at(-1);
    return {
      notifications: page.map((item) => ({ ...item })),
      nextSequence: hasMore && last ? last.seq : null,
    };
  }

  async setGroupRequest(
    group: number,
    seq: string,
    type: GroupRequestType,
    accept: boolean,
    isFiltered = false,
  ): Promise<void> {
    this.ensureOnline();
    await delay(250);
    const source = isFiltered ? this.groupNotificationsFiltered : this.groupNotificationsNormal;
    const target = source.find(
      (item): item is Extract<GroupNotification, { type: GroupRequestType }> =>
        item.type === type && item.groupUin === group && item.seq === seq && item.state === 'pending',
    );
    if (!target) throw new AppError('not_found', '入群申请不存在或已处理');
    target.state = accept ? 'accepted' : 'rejected';
    target.operatorUin = self.uin;
    if (accept) {
      const joiningUin = target.type === 'invited-join-request' ? target.targetUin : target.initiatorUin;
      const list = this.groupMembersOf(group);
      if (!list.some((candidate) => candidate.uin === joiningUin)) {
        const friend = this.friendList.find((candidate) => candidate.uin === joiningUin);
        const stranger = mockStrangers.get(joiningUin);
        list.push(
          member(joiningUin, friend?.nickname ?? stranger?.nickname ?? `用户 ${joiningUin}`, {
            joinedAt: this.mockNow(),
          }),
        );
      }
      this.ctx.emit('client/group-member-increase', {
        group,
        uin: joiningUin,
        ...(target.type === 'invited-join-request' ? { invitorUin: target.initiatorUin } : { operatorUin: self.uin }),
      });
    }
  }

  async setGroupInvitation(group: number, seq: string, accept: boolean): Promise<void> {
    this.ensureOnline();
    await delay(250);
    const key = `${group}:${seq}`;
    const target = this.groupNotificationsNormal.find(
      (item): item is Extract<GroupNotification, { type: 'invitation' }> =>
        item.type === 'invitation' && item.groupUin === group && item.seq === seq,
    );
    if (this.handledGroupInvitations.has(key) || (target && target.state !== 'pending')) {
      throw new AppError('not_found', '群邀请已失效或已处理');
    }
    this.handledGroupInvitations.add(key);
    if (target) {
      target.state = accept ? 'accepted' : 'rejected';
      target.waitStatus = accept ? 'joined' : null;
    }
    if (accept && !this.groupList.some((item) => item.uin === group)) {
      this.groupList.push({
        uin: group,
        name: target?.groupName || (group === 20099 ? 'Cecilia 体验群' : `QQ 群 ${group}`),
        remark: '',
        memberCount: 42,
        capacity: 200,
        createdAt: this.mockNow() - 86_400 * 120,
        description: '通过群邀请加入的模拟群聊',
        announcement: '',
        msgMask: 'notify',
        wholeMuted: false,
      });
    }
  }

  async getUserProfile(uin: number): Promise<UserProfile> {
    this.ensureOnline();
    await delay(250);
    const friend = this.friendList.find((candidate) => candidate.uin === uin);
    const foundMember = members.find((candidate) => candidate.uin === uin);
    const stranger = mockStrangers.get(uin);
    return {
      uin,
      nickname:
        friend?.nickname ??
        foundMember?.nickname ??
        stranger?.nickname ??
        (uin === self.uin ? self.nickname : `用户 ${uin}`),
      bio: friend?.bio ?? stranger?.bio ?? (uin % 2 === 0 ? '这个人很懒，什么都没写。' : ''),
      gender: friend?.gender ?? (['male', 'female', 'unknown'] as const)[uin % 3] ?? 'unknown',
      age: friend?.age ?? 18 + (uin % 20),
      qid: friend?.qid ?? '',
      level: 1 + ((uin * 37) % 160),
      country: '中国',
      city: ['上海', '杭州', '成都'][uin % 3] ?? '',
    };
  }

  async getUserProfileByUid(uid: string): Promise<UserProfile> {
    const match = /^u_mock_(\d+)$/.exec(uid);
    const uin = match ? Number(match[1]) : 0;
    if (uin > 0) return this.getUserProfile(uin);
    this.ensureOnline();
    await delay(250);
    return {
      uin: 0,
      nickname: '',
      bio: '',
      gender: 'unknown',
      age: 0,
      qid: '',
      level: 0,
      country: '',
      city: '',
    };
  }

  async setMemberCard(group: number, uin: number, card: string) {
    this.ensureOnline();
    await delay(300);
    if (card.includes('失败')) throw new AppError('bad_gateway', '模拟的修改失败');
    const list = this.groupMembersOf(group);
    const index = list.findIndex((candidate) => candidate.uin === uin);
    const found = list[index];
    if (found) list[index] = { ...found, card };
  }

  async setMemberTitle(group: number, uin: number, title: string) {
    this.ensureOnline();
    await delay(300);
    if (utf8ByteLength(title) > maxMemberTitleBytes) {
      throw new AppError('bad_request', `群头衔不能超过 ${maxMemberTitleBytes} 个字节`);
    }
    if (title.includes('失败')) throw new AppError('bad_gateway', '模拟的设置失败');
    const list = this.groupMembersOf(group);
    const me = list.find((candidate) => candidate.uin === self.uin);
    if (me?.role !== 'owner') throw new AppError('precondition_failed', '只有群主才能授予群头衔');
    const index = list.findIndex((candidate) => candidate.uin === uin);
    const found = list[index];
    if (found) list[index] = { ...found, title };
  }

  async setMemberMute(group: number, uin: number, duration: number) {
    this.ensureOnline();
    await delay(300);
    if (!isValidMuteDuration(duration)) {
      throw new AppError('bad_request', '禁言时长须在 1 分钟至 30 天之间');
    }
    const list = this.groupMembersOf(group);
    const me = list.find((candidate) => candidate.uin === self.uin);
    const index = list.findIndex((candidate) => candidate.uin === uin);
    const target = list[index];
    if (!target) throw new AppError('not_found', '群成员不存在');
    if (!canMuteMember(me, target)) {
      throw new AppError('precondition_failed', '权限不足，无法调整该成员的禁言状态');
    }
    const mutedUntil = duration > 0 ? Math.floor(Date.now() / 1000) + duration : 0;
    list[index] = { ...target, mutedUntil };
    this.ctx.emit('client/group-mute', { group, userUin: uin, operatorUin: self.uin, duration });
  }

  async setGroupMsgMask(group: number, msgMask: GroupMsgMask): Promise<void> {
    this.ensureOnline();
    const index = this.groupList.findIndex((candidate) => candidate.uin === group);
    const target = this.groupList[index];
    if (!target) throw new AppError('not_found', '群不存在');
    this.groupList[index] = { ...target, msgMask };
  }

  async getPinned(): Promise<PinnedPeers> {
    return { friends: [...this.pinnedFriends], groups: [...this.pinnedGroups] };
  }

  async setPinned(peer: Peer, pinned: boolean): Promise<void> {
    this.ensureOnline();
    if (peer.scene === 'dataline') return;
    const target = peer.scene === 'friend' ? this.pinnedFriends : this.pinnedGroups;
    if (pinned) target.add(peer.uin);
    else target.delete(peer.uin);
  }

  async syncInfo(cursor?: SyncCursor): Promise<InfoSyncSnapshot> {
    this.ensureOnline();
    return {
      cursor: cursor ?? { c2cCookie: null, lastC2cCookie: null, c2cLastMsgTime: 0, groupLastMsgTime: 0 },
      groupNodes: [],
      groupMessages: [],
      friendSessions: [],
      datalineMessages: createMockDatalineMessages(this.baseTime),
      pinnedChats: await this.getPinned(),
      onlineDevices: [
        {
          instanceId: 1001,
          clientType: 1,
          newClientType: 1,
          platformId: 1,
          state: 1,
          lockStatus: 0,
          deviceName: 'iPhone 17 Pro',
          subInfo: 'Wi-Fi 在线',
        },
      ],
      suggestSyncInterval: 0,
      groupReplenishLimit: 0,
      friendListSmallSeq: 0,
      friendListBigSeq: 0,
      groupMsgStorageTime: 0,
    };
  }

  async batchSyncGroupMessages(_ranges: GroupSyncRange[]): Promise<SyncGroupMessages[]> {
    this.ensureOnline();
    return [];
  }

  async batchSyncFriendMessages(_ranges: FriendSyncRange[]): Promise<SyncFriendMessages[]> {
    this.ensureOnline();
    return [];
  }

  private materializeOutgoingSegments(
    peer: Peer,
    segments: readonly OutgoingSegment[],
    inForward: boolean,
  ): { segments: Segment[]; rootForwardResId?: string } {
    let rootForwardResId: string | undefined;
    const echoed = segments.flatMap((segment): Segment[] => {
      switch (segment.type) {
        case 'reply':
          if (inForward) {
            if (!segment.quote) return [];
            return [
              {
                type: 'reply',
                seq: Math.max(0, Math.trunc(segment.seq)),
                senderUin: segment.quote.senderUin ?? 0,
                senderName: segment.quote.senderName ?? null,
                time: segment.quote.timestamp ?? 0,
                segments: this.materializeOutgoingSegments(peer, segment.quote.segments ?? [], true).segments,
              },
            ];
          }
          return [this.quote(peer, segment.seq)];
        case 'mention':
          if (inForward) {
            const label = segment.name.startsWith('@') ? segment.name : `@${segment.name}`;
            return [{ type: 'text', text: label }];
          }
          return toLocalSegments([segment]);
        case 'face': {
          const detail = mockFaceDetails.find((candidate) => candidate.qSid === String(segment.faceId));
          return [
            {
              type: 'face',
              faceId: segment.faceId,
              summary: detail ? faceSummary(detail) : '[表情]',
              isLarge: segment.isLarge ?? false,
            },
          ];
        }
        case 'market-face':
          return [
            {
              type: 'market-face',
              url: mockMarketFaceUrl(segment.emojiId),
              summary: segment.summary?.trim() || '[商城表情]',
              emojiId: segment.emojiId,
              emojiPackageId: segment.emojiPackageId,
              key: segment.key,
            },
          ];
        case 'image': {
          // Where the server would store the image, the mock keeps it in the file id.
          const fileId = `data:image/${segment.format};base64,${Buffer.from(segment.data).toString('base64')}`;
          const subType = segment.subType ?? 'normal';
          return [
            {
              type: 'image',
              fileId,
              width: segment.width,
              height: segment.height,
              summary: segment.summary?.trim() || defaultImageSummary(subType),
              subType,
            },
          ];
        }
        case 'record': {
          const fileId = `data:audio/silk;base64,${Buffer.from(segment.data).toString('base64')}`;
          return [
            {
              type: 'record',
              fileId,
              duration: segment.duration,
              ...(segment.waveform && segment.waveform.length > 0 ? { waveform: [...segment.waveform] } : {}),
            },
          ];
        }
        case 'video': {
          const data = segment.data ?? new Uint8Array(0);
          const mimeType = sniffMockVideoMime(data);
          const fileId = `mock-sent-video:${++this.videoCounter}`;
          this.sentVideos.set(fileId, { data, mimeType });
          while (this.sentVideos.size > 12) {
            const oldest = this.sentVideos.keys().next().value;
            if (oldest === undefined) break;
            this.sentVideos.delete(oldest);
          }
          const thumbFileId = `data:image/${segment.thumbFormat};base64,${Buffer.from(segment.thumb).toString('base64')}`;
          return [
            {
              type: 'video',
              fileId,
              thumbFileId,
              duration: segment.duration,
              width: segment.width,
              height: segment.height,
            },
          ];
        }
        case 'light-app': {
          let appName = '';
          try {
            const parsed = JSON.parse(segment.payload) as { app?: unknown };
            if (typeof parsed.app === 'string') appName = parsed.app;
          } catch {
            // Keep empty appName on malformed payloads.
          }
          return [{ type: 'light-app', appName, payload: segment.payload }];
        }
        case 'forward': {
          const resId = `mock-forward-sent-${++this.forwardCounter}`;
          if (!inForward && rootForwardResId === undefined) rootForwardResId = resId;
          const items: ForwardedMessage[] = segment.nodes.map((node, index) => ({
            seq: node.sequence != null && node.sequence > 0 ? node.sequence : index + 1,
            senderName: node.senderName,
            avatarUrl: node.avatarUrl ?? '',
            time: node.timestamp,
            segments: this.materializeOutgoingSegments(peer, node.segments, true).segments,
          }));
          this.sentForwards.set(resId, items);
          return [
            {
              type: 'forward',
              resId,
              title: segment.title,
              preview: [...segment.preview],
              summary: segment.summary,
            },
          ];
        }
        default:
          return toLocalSegments([segment]);
      }
    });
    return { segments: echoed, ...(rootForwardResId ? { rootForwardResId } : {}) };
  }

  async sendMessage(peer: Peer, segments: OutgoingSegment[], clientSeq: number, random: number): Promise<SendResult> {
    this.ensureOnline();
    const materializedInput: OutgoingSegment[] = [];
    for (const segment of segments) {
      if (segment.type === 'video' && segment.stream) {
        const chunks: Uint8Array[] = [];
        let read = 0;
        const total = segment.stream.size;
        for await (const chunk of segment.stream.openStream()) {
          chunks.push(chunk);
          read += chunk.byteLength;
        }
        const combined = new Uint8Array(read);
        let offset = 0;
        for (const chunk of chunks) {
          combined.set(chunk, offset);
          offset += chunk.byteLength;
        }
        const steps = 6;
        for (let step = 1; step <= steps; step++) {
          await delay(90);
          segment.onProgress?.(Math.round((total * step) / steps), total);
        }
        materializedInput.push({
          type: 'video',
          data: combined,
          width: segment.width,
          height: segment.height,
          duration: segment.duration,
          thumb: segment.thumb,
          thumbFormat: segment.thumbFormat,
        });
      } else {
        materializedInput.push(segment);
      }
    }
    await delay(250);
    const text = materializedInput.map((segment) => (segment.type === 'text' ? segment.text : '')).join('');
    if (text.includes('失败一次')) {
      const key = `${peerKey(peer)}:${text}`;
      if (!this.failedOnce.has(key)) {
        this.failedOnce.add(key);
        throw new AppError('bad_gateway', '模拟的首次发送失败');
      }
      this.failedOnce.delete(key);
    } else if (text.includes('失败')) {
      throw new AppError('bad_gateway', '模拟的发送失败');
    }
    if (peer.scene === 'dataline') {
      if (!isSendableDatalinePeer(peer)) {
        throw new AppError('bad_request', '暂不支持向此设备发送消息');
      }
      for (const segment of materializedInput) {
        if (segment.type === 'text') continue;
        if (segment.type === 'face' && !segment.isLarge && isDatalineSupportedFaceId(segment.faceId)) continue;
        throw new AppError('bad_request', '此设备会话仅支持发送文字、经典表情和文件');
      }
      const time = this.mockNow();
      const sessionId = BigInt(time) * 1000n + BigInt(++this.datalineSessionCounter);
      const dedupKey = datalineSessionDedupKey(4, sessionId);
      const { segments: echoed } = this.materializeOutgoingSegments(peer, materializedInput, false);
      const replyPreview = text || summarize(echoed);
      this.later(1200, () => {
        if (this.state.kind !== 'online') return;
        const replyTime = this.mockNow();
        const replySession = BigInt(replyTime) * 1000n + BigInt(++this.datalineSessionCounter);
        const replyKey = datalineSessionDedupKey(4, replySession);
        this.ctx.emit('client/dataline-message', {
          peer,
          dedupKey: replyKey,
          sessionDedupKey: replyKey,
          time: replyTime,
          outgoing: false,
          segments: [{ type: 'text', text: `收到：${replyPreview}` }],
        });
      });
      return { seq: 0, time, datalineDedupKey: dedupKey };
    }
    const seq = this.nextSeq(peer);
    const time = this.mockNow();
    // Like the server, it sends the quoted message along with a reply.
    const { segments: echoed, rootForwardResId } = this.materializeOutgoingSegments(peer, materializedInput, false);
    // The server echoes messages sent from this account back to every device, this one included.
    const selfMember =
      peer.scene === 'group'
        ? this.groupMembersOf(peer.uin).find((candidate) => candidate.uin === self.uin)
        : undefined;
    this.emitMessage({
      peer,
      seq,
      time,
      sender: { uin: self.uin, name: selfMember ? memberName(selfMember) : self.nickname },
      ...(selfMember ? { senderMember: this.toSenderMember(selfMember) } : {}),
      segments: echoed,
      reactions: [],
      clientSeq,
      random,
    });
    const replyPreview = text || summarize(echoed);
    if (text.trim() === '/remote-read') {
      this.simulateRemoteRead(peer);
      return { seq, time, ...(rootForwardResId ? { forwardResId: rootForwardResId } : {}) };
    }
    if (this.triggerMockUnreadBurst(peer, text.trim())) {
      return { seq, time, ...(rootForwardResId ? { forwardResId: rootForwardResId } : {}) };
    }
    if (peer.scene === 'group' && this.triggerMockGroupNotice(peer.uin, seq, text.trim())) {
      return { seq, time, ...(rootForwardResId ? { forwardResId: rootForwardResId } : {}) };
    }
    this.later(1200, () => this.receive(peer, [{ type: 'text', text: `收到：${replyPreview}` }]));
    if (peer.scene === 'group') {
      this.later(2000, () => this.simulateIncomingReaction(peer.uin, seq));
    }
    return { seq, time, ...(rootForwardResId ? { forwardResId: rootForwardResId } : {}) };
  }

  /**
   * Simulates a burst of unread messages in another group when a developer sends `/unread [count] [@me|@all|reply]`
   * in mock mode so the top-right unread jump button and mention priority can be exercised easily.
   */
  private triggerMockUnreadBurst(exclude: Peer, command: string) {
    const match = /^\/unread(?:\s+(\d+))?(?:\s+(@me|@all|reply))?$/i.exec(command);
    if (!match) return false;
    const count = Math.min(250, Math.max(1, Number(match[1] ?? 45)));
    const mentionKind = match[2]?.toLowerCase() as '@me' | '@all' | 'reply' | undefined;
    const targetGroup = exclude.scene === 'group' && exclude.uin === 20002 ? 20005 : 20002;
    const target: Peer = { scene: 'group', uin: targetGroup };
    const mentionIndex = mentionKind ? Math.floor(count * 0.6) : -1;
    this.later(200, () => {
      if (this.state.kind !== 'online') return;
      for (let i = 0; i < count; i += 1) {
        const label = `未读测试消息 #${i + 1}/${count}：${lines[i % lines.length] ?? ''}`;
        let segments: Segment[];
        if (i === mentionIndex && mentionKind === '@me') {
          segments = [
            { type: 'mention', uin: self.uin, name: self.nickname },
            { type: 'text', text: ` ${label}` },
          ];
        } else if (i === mentionIndex && mentionKind === '@all') {
          segments = [
            { type: 'mention', uin: null, name: '全体成员' },
            { type: 'text', text: ` ${label}` },
          ];
        } else if (i === mentionIndex && mentionKind === 'reply') {
          segments = [
            {
              type: 'reply',
              seq: Math.max(1, this.latestSeq(target)),
              senderUin: self.uin,
              senderName: self.nickname,
              time: this.mockNow() - 60,
              segments: [{ type: 'text', text: '之前发过的一条消息' }],
            },
            { type: 'text', text: label },
          ];
        } else {
          segments = [{ type: 'text', text: label }];
        }
        this.receive(target, segments);
      }
    });
    return true;
  }

  /** Emits mock group grey-tip events when a developer sends a `/…` trigger phrase in a group chat. */
  private triggerMockGroupNotice(group: number, seq: number, command: string) {
    const groupMembers = this.groupMembersOf(group);
    const admin = groupMembers.find((candidate) => candidate.role === 'owner' || candidate.role === 'admin');
    const other = groupMembers.find((candidate) => candidate.uin !== self.uin && candidate.uin !== admin?.uin);
    const operatorUin = admin?.uin ?? 10001;
    const targetUin = other?.uin ?? 10002;
    const joinerUin = 10008;
    const invitorUin = other?.uin ?? 10003;

    const emit = (delayMs: number, run: () => void) => {
      this.later(delayMs, () => {
        if (this.state.kind !== 'online') return;
        run();
      });
    };
    const emitMute = (delayMs: number, userUin: number, duration: number) => {
      emit(delayMs, () => {
        const index = groupMembers.findIndex((candidate) => candidate.uin === userUin);
        const target = groupMembers[index];
        if (target) {
          const mutedUntil = duration > 0 ? Math.floor(Date.now() / 1000) + duration : 0;
          groupMembers[index] = { ...target, mutedUntil };
        }
        this.ctx.emit('client/group-mute', { group, userUin, operatorUin, duration });
      });
    };
    const emitWholeMute = (delayMs: number, isMute: boolean) => {
      emit(delayMs, () => {
        const index = this.groupList.findIndex((candidate) => candidate.uin === group);
        const target = this.groupList[index];
        if (target) {
          this.groupList[index] = { ...target, wholeMuted: isMute };
        }
        this.ctx.emit('client/group-whole-mute', { group, operatorUin, isMute });
      });
    };

    switch (command) {
      case '/join':
        emit(200, () => this.ctx.emit('client/group-member-increase', { group, uin: joinerUin, operatorUin }));
        return true;
      case '/invite':
        emit(200, () => this.ctx.emit('client/group-member-increase', { group, uin: joinerUin, invitorUin }));
        return true;
      case '/mute':
        emitMute(200, targetUin, 600);
        return true;
      case '/unmute':
        emitMute(200, targetUin, 0);
        return true;
      case '/mute-self':
        emitMute(200, self.uin, 60);
        return true;
      case '/whole-mute':
        emitWholeMute(200, true);
        return true;
      case '/whole-unmute':
        emitWholeMute(200, false);
        return true;
      case '/essence':
        emit(200, () => this.ctx.emit('client/group-essence', { group, seq, operatorUin, isSet: true }));
        return true;
      case '/unessence':
        emit(200, () => this.ctx.emit('client/group-essence', { group, seq, operatorUin, isSet: false }));
        return true;
      case '/greytip':
        emit(200, () => this.ctx.emit('client/group-member-increase', { group, uin: joinerUin, operatorUin }));
        emit(350, () => this.ctx.emit('client/group-member-increase', { group, uin: joinerUin, invitorUin }));
        emitMute(500, targetUin, 600);
        emitMute(650, self.uin, 93_600);
        emitMute(800, targetUin, 0);
        emitWholeMute(950, true);
        emitWholeMute(1100, false);
        emit(1250, () => this.ctx.emit('client/group-essence', { group, seq, operatorUin, isSet: true }));
        emit(1400, () =>
          this.ctx.emit('client/group-essence', {
            group,
            seq: Math.max(1, seq - 1),
            operatorUin: self.uin,
            isSet: false,
          }),
        );
        return true;
      default:
        return false;
    }
  }

  async getHistory(peer: Peer, limit: number, startSeq?: number): Promise<RemoteMessage[]> {
    this.ensureOnline();
    await delay(150);
    const end = Math.min(startSeq ?? this.latestSeq(peer), this.latestSeq(peer));
    const messages: RemoteMessage[] = [];
    // Only `initialHistory` messages exist before this run's first seq.
    for (let seq = Math.max(this.base - initialHistory + 1, end - limit + 1); seq <= end; seq++) {
      const base = this.recent.get(`${peerKey(peer)}:${seq}`) ?? this.generated(peer, seq);
      messages.push(peer.scene === 'group' ? { ...base, reactions: this.snapshotReactions(peer.uin, seq) } : base);
    }
    return messages;
  }

  /** Emits the latest scripted message(s) for each showcase peer once after login to populate the sidebar. */
  private seedInitialConversations() {
    for (const seed of initialConversationSeeds) {
      for (const offset of seed.offsets) {
        const message = this.scriptedMessage(seed.peer, this.base - offset);
        if (message) this.emitMessage(message);
      }
    }
  }

  /** Builds a hand-crafted tail message if the peer and seq match `scriptedTails`. */
  private scriptedMessage(peer: Peer, seq: number): RemoteMessage | undefined {
    const offset = this.base - seq;
    if (offset < 0) return undefined;
    const entries = scriptedTails.get(peerKey(peer));
    const entry = entries?.find((candidate) => candidate.offset === offset);
    if (!entry) return undefined;
    const segments = entry.segments.map((segment) => ({ ...segment }));
    if (entry.replyOffset !== undefined) {
      const quoted = entries?.find((candidate) => candidate.offset === entry.replyOffset);
      if (quoted) {
        const quotedSeq = this.base - quoted.offset;
        segments.unshift({
          type: 'reply',
          seq: quotedSeq,
          senderUin: quoted.senderUin,
          senderName: this.displayNameFor(peer, quoted.senderUin),
          time: showcaseClock(quoted.hour, quoted.minute, quoted.dayOffset),
          segments: quoted.segments.map((segment) => ({ ...segment })),
        });
      }
    }
    const senderMember =
      peer.scene === 'group'
        ? this.groupMembersOf(peer.uin).find((candidate) => candidate.uin === entry.senderUin)
        : undefined;
    return {
      peer,
      seq,
      time: showcaseClock(entry.hour, entry.minute, entry.dayOffset),
      sender: { uin: entry.senderUin, name: this.displayNameFor(peer, entry.senderUin) },
      ...(senderMember ? { senderMember: this.toSenderMember(senderMember) } : {}),
      segments,
      reactions: peer.scene === 'group' ? this.snapshotReactions(peer.uin, seq) : [],
      ...(entry.inlineKeyboard ? { inlineKeyboard: structuredClone(entry.inlineKeyboard) } : {}),
      clientSeq: 0,
      random: 0,
    };
  }

  private displayNameFor(peer: Peer, uin: number) {
    if (peer.scene === 'group') {
      const found = this.groupMembersOf(peer.uin).find((candidate) => candidate.uin === uin);
      if (found) return memberName(found);
    }
    if (uin === self.uin) return self.nickname;
    const friend = this.friendList.find((candidate) => candidate.uin === uin);
    return friend ? friend.remark || friend.nickname : `用户 ${uin}`;
  }

  /** A message from before this run, made up from its seq, so asking twice gives the same one. */
  private generated(peer: Peer, seq: number): RemoteMessage {
    const scripted = this.scriptedMessage(peer, seq);
    if (scripted) return scripted;
    const sender = this.senderOf(peer, seq);
    const time = (at: number) => this.baseTime - (this.latestSeq(peer) - at + 1) * 300;
    const text = (at: number): Segment => ({ type: 'text', text: lines[at % lines.length] ?? '' });
    // A few messages are a picture, face, light-app card, forward card, market face, file, or mixed text and media.
    const content = (at: number): Segment[] => {
      if (at % 20 === 11) return [mockVideo(at)];
      if (at % 10 === 1) return [mockImage(at)];
      if (at % 10 === 2) return mockFaceMessage(at, lines);
      if (at % 10 === 3) return [mockLightApp(at)];
      if (at % 10 === 4) return [mockForward(at)];
      if (at % 10 === 5) return [mockMarketFace(at)];
      if (at % 10 === 6) return [mockRecord(at)];
      if (at % 10 === 7) return [mockFile(at)];
      if (at % 10 === 8) return [text(at), mockImage(at), text(at + 1)];
      if (at % 10 === 9) return [text(at), { type: 'face', faceId: 178, summary: '[斜眼笑]', isLarge: false }];
      return [text(at)];
    };
    // Now and then, a message recalled before this run, as the server returns it (uin 0, timestamp 0, `[已删除]`).
    if (seq % 17 === 0) {
      const deleted: Segment[] = [{ type: 'text', text: '[已删除]' }];
      return {
        peer,
        seq,
        time: 0,
        sender: { uin: 0, name: '' },
        segments: deleted,
        reactions: [],
        clientSeq: 0,
        random: 0,
      };
    }
    const segments = content(seq);
    // Group messages include immediate, near-gap, far-context, and expired reply samples near the live tail.
    if (peer.scene === 'group') {
      const offset = this.base - seq;
      const quotedSeq =
        offset === 2
          ? seq - 45
          : offset === 5
            ? seq - 200
            : offset === 8
              ? this.base - initialHistory - 10
              : seq % 3 === 0
                ? seq - 1
                : undefined;
      if (quotedSeq !== undefined && quotedSeq > 0) {
        segments.unshift({
          type: 'reply',
          seq: quotedSeq,
          senderUin: this.senderOf(peer, quotedSeq).uin,
          senderName: null,
          time: time(quotedSeq),
          segments: content(quotedSeq),
        });
      }
    }
    return {
      peer,
      seq,
      time: time(seq),
      sender,
      segments,
      reactions: peer.scene === 'group' ? this.snapshotReactions(peer.uin, seq) : [],
      clientSeq: 0,
      random: 0,
    };
  }

  /** The reply segment quoting `seq`, as the server sends it: without a reply of its own. */
  private quote(peer: Peer, seq: number): Segment {
    const quoted = this.recent.get(`${peerKey(peer)}:${seq}`) ?? this.generated(peer, seq);
    return {
      type: 'reply',
      seq,
      senderUin: quoted.sender.uin,
      senderName: quoted.sender.name || null,
      time: quoted.time,
      segments: quoted.segments.filter((segment) => segment.type !== 'reply'),
    };
  }

  async markRead(peer: Peer, seq: number, time: number) {
    this.ensureOnline();
    // Simulate the server's asynchronous cross-device read echo so idempotency is exercised in mock mode.
    this.later(120, () => {
      if (this.state.kind !== 'online') return;
      this.ctx.emit('client/read', { peer, readSeq: seq, readTime: peer.scene === 'friend' ? time : 0 });
    });
  }

  /** Simulates another logged-in device reading every other conversation so cross-device read sync can be tested in mock mode. */
  private simulateRemoteRead(exclude: Peer) {
    const excludeKey = peerKey(exclude);
    const now = this.mockNow();
    this.later(250, () => {
      if (this.state.kind !== 'online') return;
      for (const [key, latestSeq] of this.latest) {
        if (key === excludeKey || latestSeq <= 0) continue;
        const [scene, rawUin] = key.split(':');
        const uin = Number(rawUin);
        if ((scene !== 'friend' && scene !== 'group') || !Number.isFinite(uin) || uin <= 0) continue;
        const target: Peer = { scene, uin };
        const latestMessage = this.recent.get(`${key}:${latestSeq}`);
        this.ctx.emit('client/read', {
          peer: target,
          readSeq: latestSeq,
          readTime: scene === 'friend' ? (latestMessage?.time ?? now) : 0,
        });
      }
    });
  }

  async recallMessage(peer: Peer, seq: number) {
    this.ensureOnline();
    await delay(200);
    if (peer.scene === 'group') this.reactionUsers.delete(`${peer.uin}:${seq}`);
    this.ctx.emit('client/recall', { peer, seq, operatorUin: self.uin });
  }

  async sendNudge(peer: Peer, targetUin: number) {
    this.ensureOnline();
    await delay(150);
    const index = this.nudgeCounter++ % mockNudgeTemplates.length;
    const template = mockNudgeTemplates[index] ?? mockNudgeTemplates[0];
    this.ctx.emit('client/nudge', {
      peer,
      senderUin: self.uin,
      receiverUin: targetUin,
      senderSelf: true,
      receiverSelf: targetUin === self.uin,
      action: template.action,
      suffix: template.suffix,
      actionImgUrl: template.actionImgUrl,
    });
  }

  async setGroupMessageReaction(group: number, seq: number, code: string, type: number, isAdd: boolean) {
    this.ensureOnline();
    await delay(180);
    const bucket = this.ensureMockReactions(group, seq);
    const key = reactionKey(code, type);
    const entry = bucket.get(key);
    if (isAdd) {
      if (entry) {
        if (!entry.uins.includes(self.uin)) entry.uins.push(self.uin);
      } else {
        bucket.set(key, { code, type, uins: [self.uin] });
      }
    } else if (entry) {
      entry.uins = entry.uins.filter((uin) => uin !== self.uin);
      if (entry.uins.length === 0) bucket.delete(key);
    }
    // Simulate the server's asynchronous echo so S4 + S2 deduplication is exercised in mock mode.
    this.later(120, () => {
      if (this.state.kind !== 'online') return;
      this.ctx.emit('client/group-reaction', { group, seq, userUin: self.uin, code, type, isAdd });
    });
  }

  async getGroupMessageReactionUsers(group: number, seq: number, code: string, type: number): Promise<ReactionUser[]> {
    this.ensureOnline();
    await delay(220);
    const bucket = this.ensureMockReactions(group, seq);
    const entry = bucket.get(reactionKey(code, type));
    if (!entry) return [];
    return entry.uins.map((uin) => {
      const found = members.find((candidate) => candidate.uin === uin);
      return { uin, nickname: found?.nickname ?? (uin === 99999 ? '已退群的老群友' : `用户 ${uin}`) };
    });
  }

  async clickInlineKeyboardButton(
    peer: Peer,
    _botAppId: string,
    _seq: number,
    buttonId: string,
    callbackData?: string,
  ): Promise<InlineKeyboardClickResult> {
    if (peer.scene === 'dataline') throw new AppError('bad_request', '此设备会话暂不支持按钮回调');
    this.ensureOnline();
    await delay(280);
    const key = callbackData || buttonId;
    if (key === 'release:confirm') {
      return { status: 0, promptText: '已提交发布流水线', promptType: 0, promptIcon: 2 };
    }
    if (key === 'release:recheck') {
      return { status: 0, promptText: '所有构建项检查正常', promptType: 0, promptIcon: 2 };
    }
    if (key === 'release:abort') {
      return { status: 1, promptText: '仅群主或管理员可中止流水线', promptType: 0, promptIcon: 1 };
    }
    return { status: 0, promptText: '操作已提交', promptType: 0, promptIcon: 0 };
  }

  private ensureMockReactions(group: number, seq: number) {
    const msgKey = `${group}:${seq}`;
    const existing = this.reactionUsers.get(msgKey);
    if (existing) return existing;
    const map = new Map<string, { code: string; type: number; uins: number[] }>();
    // Pre-populate realistic reactions on several recent messages (skipping deleted messages and messages sent this run).
    if (seq <= this.base) {
      const offset = this.base - seq;
      if (group === 20001 && offset <= 8) {
        if (offset === 1) {
          map.set(reactionKey('127881', reactionTypeEmoji), {
            code: '127881',
            type: reactionTypeEmoji,
            uins: [10001, 10003],
          });
        } else if (offset === 2) {
          map.set(reactionKey('128077', reactionTypeEmoji), {
            code: '128077',
            type: reactionTypeEmoji,
            uins: [10001, 10002, 10004],
          });
          map.set(reactionKey('10084', reactionTypeEmoji), {
            code: '10084',
            type: reactionTypeEmoji,
            uins: [10001, 10004],
          });
        } else if (offset === 3) {
          map.set(reactionKey('128293', reactionTypeEmoji), {
            code: '128293',
            type: reactionTypeEmoji,
            uins: [10002, 10003, 10004, self.uin],
          });
          map.set(reactionKey('128077', reactionTypeEmoji), {
            code: '128077',
            type: reactionTypeEmoji,
            uins: [10003, 10004, self.uin],
          });
        } else if (offset === 6) {
          map.set(reactionKey('10084', reactionTypeEmoji), {
            code: '10084',
            type: reactionTypeEmoji,
            uins: [10001, 10002, 10004, self.uin],
          });
          map.set(reactionKey('128293', reactionTypeEmoji), {
            code: '128293',
            type: reactionTypeEmoji,
            uins: [10001, 10004],
          });
        }
      } else if (seq % 17 !== 0) {
        if (offset === 0) {
          map.set(reactionKey('128077', reactionTypeEmoji), {
            code: '128077',
            type: reactionTypeEmoji,
            uins: [10001, 10002, 10004, self.uin],
          });
          map.set(reactionKey('178', reactionTypeFace), {
            code: '178',
            type: reactionTypeFace,
            uins: [10003, 10005, 99999],
          });
          map.set(reactionKey('10084', reactionTypeEmoji), {
            code: '10084',
            type: reactionTypeEmoji,
            uins: [10001, 10004],
          });
        } else if (offset === 2) {
          map.set(reactionKey('66', reactionTypeFace), {
            code: '66',
            type: reactionTypeFace,
            uins: [
              10001,
              10002,
              10003,
              10004,
              10005,
              self.uin,
              10100,
              10101,
              10102,
              10103,
              10104,
              10105,
              10106,
              10107,
              10108,
              99999,
            ],
          });
          map.set(reactionKey('128293', reactionTypeEmoji), {
            code: '128293',
            type: reactionTypeEmoji,
            uins: [10001, 10003],
          });
        } else if (offset % 7 === 4) {
          map.set(reactionKey('277', reactionTypeFace), {
            code: '277',
            type: reactionTypeFace,
            uins: [10002, 10004],
          });
        } else if (offset % 9 === 5) {
          map.set(reactionKey('14', reactionTypeFace), {
            code: '14',
            type: reactionTypeFace,
            uins: [10001],
          });
          map.set(reactionKey('128514', reactionTypeEmoji), {
            code: '128514',
            type: reactionTypeEmoji,
            uins: [10003, self.uin],
          });
        }
      }
    }
    this.reactionUsers.set(msgKey, map);
    return map;
  }

  private snapshotReactions(group: number, seq: number) {
    const bucket = this.ensureMockReactions(group, seq);
    const result: MessageReaction[] = [];
    for (const entry of bucket.values()) {
      if (entry.uins.length === 0) continue;
      result.push({
        code: entry.code,
        type: entry.type,
        count: entry.uins.length,
        isAdded: entry.uins.includes(self.uin),
        sampleUins: [],
      });
    }
    return result;
  }

  private simulateIncomingReaction(group: number, seq: number) {
    if (this.state.kind !== 'online') return;
    const bucket = this.ensureMockReactions(group, seq);
    const reactorUin = 10001;
    const code = seq % 2 === 0 ? '128077' : '178';
    const type = seq % 2 === 0 ? reactionTypeEmoji : reactionTypeFace;
    const key = reactionKey(code, type);
    const entry = bucket.get(key);
    if (entry) {
      if (entry.uins.includes(reactorUin)) return;
      entry.uins.push(reactorUin);
    } else {
      bucket.set(key, { code, type, uins: [reactorUin] });
    }
    this.ctx.emit('client/group-reaction', { group, seq, userUin: reactorUin, code, type, isAdd: true });
  }

  async getImageUrl(fileId: string): Promise<string> {
    this.ensureOnline();
    await delay(300);
    if (fileId.startsWith('data:')) return fileId;
    return placeholderImage(JSON.parse(fileId) as Picture);
  }

  override async getUploadableImageUrl(fileId: string): Promise<string> {
    this.ensureOnline();
    await delay(120);
    if (fileId.startsWith('data:') && !fileId.startsWith('data:image/svg+xml')) return fileId;
    if (fileId.startsWith('{')) return synthesizeMockPicturePng(JSON.parse(fileId) as Picture);
    return synthesizeMockPicturePng({ width: 120, height: 90, hue: 205 });
  }

  async getVideoThumbnailUrl(fileId: string, thumbFileId?: string): Promise<string> {
    this.ensureOnline();
    await delay(260);
    const resourceId = thumbFileId ?? fileId;
    if (resourceId.includes('fail')) throw new AppError('bad_gateway', '模拟的视频封面加载失败');
    if (resourceId.startsWith('data:')) return resourceId;
    if (resourceId.startsWith('{')) return placeholderImage(JSON.parse(resourceId) as Picture);
    return placeholderImage({ width: 1280, height: 720, sticker: false, hue: 205 });
  }

  override async getUploadableVideoThumbnailUrl(fileId: string, thumbFileId?: string): Promise<string> {
    this.ensureOnline();
    await delay(120);
    const resourceId = thumbFileId ?? fileId;
    if (resourceId.includes('fail')) throw new AppError('bad_gateway', '模拟的视频封面加载失败');
    if (resourceId.startsWith('data:') && !resourceId.startsWith('data:image/svg+xml')) return resourceId;
    if (resourceId.startsWith('{')) return synthesizeMockPicturePng(JSON.parse(resourceId) as Picture);
    return synthesizeMockPicturePng({ width: 1280, height: 720, hue: 205 });
  }

  async getVideoUrl(fileId: string): Promise<string> {
    this.ensureOnline();
    await delay(260);
    if (fileId.includes('fail')) throw new AppError('bad_gateway', '模拟的视频下载失败');
    if (fileId.startsWith('data:')) return fileId;
    const sent = this.sentVideos.get(fileId);
    if (sent) {
      return `data:${sent.mimeType};base64,${Buffer.from(sent.data.buffer, sent.data.byteOffset, sent.data.byteLength).toString('base64')}`;
    }
    let portrait = false;
    let duration = 14;
    if (fileId === 'mock-video:showcase-sunset') {
      duration = 24;
    } else if (fileId.startsWith('mock-video:')) {
      const at = Number(fileId.slice('mock-video:'.length));
      if (Number.isFinite(at)) {
        const index = Math.floor(Math.abs(at) / 10) % mockVideoDurations.length;
        portrait = index % 2 === 1;
        duration = mockVideoDurations[index] ?? 14;
      }
    }
    const webm = synthesizeMockWebm(portrait, duration);
    return `data:video/webm;base64,${Buffer.from(webm.buffer, webm.byteOffset, webm.byteLength).toString('base64')}`;
  }

  async getRecordUrl(fileId: string): Promise<string> {
    this.ensureOnline();
    await delay(250);
    if (fileId.includes('fail')) throw new AppError('bad_gateway', '模拟的语音下载失败');
    if (fileId.startsWith('data:')) return fileId;
    const [, rawDuration, rawVariant] = fileId.split(':');
    const duration = Number(rawDuration) || 4;
    const variant = Number(rawVariant) || 0;
    const silk = await synthesizeMockSilk(duration, variant);
    return `data:audio/silk;base64,${Buffer.from(silk.buffer, silk.byteOffset, silk.byteLength).toString('base64')}`;
  }

  async transcribeVoice(peer: Peer, seq: number): Promise<string> {
    this.ensureOnline();
    const [message] = await this.getHistory(peer, 1, seq);
    const records = message?.seq === seq ? message.segments.filter((segment) => segment.type === 'record') : [];
    const [record] = records;
    if (records.length !== 1 || !record) {
      throw new AppError('not_found', '找不到这条语音消息');
    }
    await delay(500);
    if (record.fileId.includes('fail')) {
      throw new AppError('bad_gateway', '模拟的语音转文字失败');
    }
    const rawVariant = Number(record.fileId.split(':')[2]);
    const index = Number.isFinite(rawVariant) ? Math.abs(rawVariant) : seq;
    return mockVoiceTranscripts[index % mockVoiceTranscripts.length] ?? mockVoiceTranscripts[0];
  }

  async getFileUrl(target: FileDownloadTarget): Promise<string> {
    this.ensureOnline();
    await delay(400);
    if (target.fileId.includes('fail')) throw new AppError('bad_gateway', '模拟的文件下载失败');
    const body = `Cecilia mock file\nfileId: ${target.fileId}\npeer: ${peerKey(target.peer)}\n`;
    return `data:application/octet-stream;base64,${Buffer.from(body, 'utf-8').toString('base64')}`;
  }

  async uploadFile(target: FileUploadTarget): Promise<FileUploadResult> {
    this.ensureOnline();
    if (target.peer.scene === 'dataline' && !isSendableDatalinePeer(target.peer)) {
      throw new AppError('bad_request', '暂不支持向此设备发送文件');
    }
    const fileName = target.fileName.trim();
    if (!fileName) throw new AppError('bad_request', '文件名不能为空');
    if (!Number.isSafeInteger(target.size) || target.size <= 0) {
      throw new AppError('bad_request', '不能发送空文件');
    }
    let received = 0;
    for await (const chunk of target.openStream()) {
      received += chunk.byteLength;
    }
    if (received !== target.size) {
      throw new AppError('bad_request', '文件数据不完整');
    }
    // Simulate progressive transfer for mock uploads so the progress and speed UI can be exercised.
    const steps = 12;
    const shouldFail = fileName.includes('失败');
    for (let step = 1; step <= steps; step++) {
      await delay(90 + (step % 3) * 35);
      if (shouldFail && step === 4) throw new AppError('bad_gateway', '模拟的文件上传失败');
      target.onProgress?.(Math.round((target.size * step) / steps), target.size);
    }

    const now = Math.floor(Date.now() / 1000);
    const fileId = `/mock-upload-${now}-${++this.uploadCounter}`;
    if (target.peer.scene === 'dataline') {
      const sessionId = BigInt(now) * 1000n + BigInt(++this.datalineSessionCounter);
      const dedupKey = datalineSessionDedupKey(1, sessionId);
      return {
        fileId,
        datalineMessage: {
          peer: { scene: 'dataline', uin: target.peer.uin },
          dedupKey,
          sessionDedupKey: dedupKey,
          time: now,
          outgoing: true,
          segments: [
            {
              type: 'file',
              fileId,
              name: fileName,
              size: target.size,
              hash: `mock-hash-${this.uploadCounter}`,
            },
          ],
        },
      };
    }
    const seq = this.nextSeq(target.peer);
    const selfMember =
      target.peer.scene === 'group'
        ? this.groupMembersOf(target.peer.uin).find((candidate) => candidate.uin === self.uin)
        : undefined;
    this.emitMessage({
      peer: target.peer,
      seq,
      time: now,
      sender: { uin: self.uin, name: selfMember ? memberName(selfMember) : self.nickname },
      ...(selfMember ? { senderMember: this.toSenderMember(selfMember) } : {}),
      segments: [
        {
          type: 'file',
          fileId,
          name: fileName,
          size: target.size,
          hash: target.peer.scene === 'friend' ? `mock-hash-${this.uploadCounter}` : null,
        },
      ],
      reactions: [],
      clientSeq: 0,
      random: 0,
    });

    if (target.peer.scene === 'group') {
      const folderId = target.folderId ?? '/';
      const key = `${target.peer.uin}:${folderId}`;
      const entry: GroupFile = {
        fileId,
        name: fileName,
        parentFolderId: folderId,
        size: target.size,
        expireTime: 0,
        modifiedTime: now,
        uploaderUin: self.uin,
        uploadedTime: now,
        downloadCount: 0,
      };
      const bucket = this.uploadedGroupFiles.get(key) ?? [];
      this.uploadedGroupFiles.set(key, [entry, ...bucket]);
      this.ctx.emit('client/group-files', { group: target.peer.uin });
    }
    return { fileId };
  }

  async getGroupFiles(group: number, folderId = '/', startIndex = 0, limit = 100): Promise<GroupFileList> {
    this.ensureOnline();
    await delay(250);
    return getMockGroupFiles(
      group,
      folderId,
      startIndex,
      limit,
      (targetFolderId) => this.uploadedGroupFiles.get(`${group}:${targetFolderId}`) ?? [],
      Math.floor(Date.now() / 1000),
    );
  }

  async getGroupAlbums(group: number, attachInfo?: string): Promise<GroupAlbumPage> {
    this.ensureOnline();
    await delay(220);
    return getMockGroupAlbums(group, attachInfo, Math.floor(Date.now() / 1000));
  }

  async getGroupAlbumMedia(group: number, albumId: string, attachInfo?: string): Promise<GroupAlbumMediaPage> {
    this.ensureOnline();
    await delay(240);
    return getMockGroupAlbumMedia(group, albumId, attachInfo, Math.floor(Date.now() / 1000));
  }

  async getGroupEssenceMessages(group: number, pageIndex: number, pageSize: number): Promise<GroupEssencePage> {
    this.ensureOnline();
    await delay(250);
    return getMockGroupEssenceMessages(group, pageIndex, pageSize, Math.floor(Date.now() / 1000));
  }

  async getForwardedMessages(resId: string): Promise<ForwardedMessage[]> {
    this.ensureOnline();
    await delay(250);
    const sent = this.sentForwards.get(resId);
    if (sent) return sent;
    return getMockForwardedMessages(resId, Math.floor(Date.now() / 1000));
  }

  async getSystemFaceCatalog(): Promise<SystemFaceCatalog> {
    this.ensureOnline();
    return buildMockSystemFaceCatalog();
  }

  async getFaceDetail(faceId: string): Promise<FaceDetailResult> {
    this.ensureOnline();
    const detail = mockFaceDetails.find((entry) => entry.qSid === faceId) ?? null;
    return { detail, needRefreshPanel: false };
  }

  async getCustomFaces(): Promise<CustomFace[]> {
    this.ensureOnline();
    await delay(200);
    return this.customFaces.map((face) => ({ ...face }));
  }

  async addCustomFace(data: Uint8Array): Promise<AddCustomFaceResult> {
    this.ensureOnline();
    await delay(240);
    const format = sniffImageFormat(data);
    if (!format) throw new AppError('bad_request', '不支持这种图片格式');
    const md5 = createHash('md5').update(data).digest('hex');
    const resId = `mock_${md5}`;
    const dataUrl = `data:${mockImageMimeTypes[format]};base64,${Buffer.from(data).toString('base64')}`;
    const existing = this.customFaces.find((face) => face.resId === resId || face.url === dataUrl);
    if (existing) {
      return { resId: existing.resId, alreadyExists: true };
    }
    this.customFaces.push({
      url: dataUrl,
      resId,
      md5,
      desc: '',
      isMarketFace: false,
      emojiPackageId: null,
      emojiId: null,
    });
    return { resId, alreadyExists: false };
  }

  async setCustomFaceDesc(resId: string, desc: string): Promise<void> {
    this.ensureOnline();
    await delay(140);
    const target = this.customFaces.find((face) => face.resId === resId);
    if (!target) throw new AppError('not_found', '收藏表情不存在');
    target.desc = desc;
  }

  async deleteCustomFaces(resIds: string[]): Promise<void> {
    this.ensureOnline();
    await delay(160);
    const toDelete = new Set(resIds);
    for (let i = this.customFaces.length - 1; i >= 0; i--) {
      const face = this.customFaces[i];
      if (face && toDelete.has(face.resId)) this.customFaces.splice(i, 1);
    }
  }

  override getUploadableMarketFaceUrls(emojiId: string): string[] {
    return [synthesizeMockMarketFacePng(emojiId)];
  }

  async getMarketFacePackages(): Promise<MarketFacePackage[]> {
    this.ensureOnline();
    await delay(180);
    return buildMockMarketFacePackages();
  }

  async getMarketFaces(emojiPackageId: number, fetchKeys = true): Promise<MarketFace[]> {
    this.ensureOnline();
    await delay(180);
    return buildMockMarketFaces(emojiPackageId, fetchKeys);
  }

  async getMarketFaceKeys(emojiPackageId: number, emojiIds: string[]): Promise<string[]> {
    this.ensureOnline();
    await delay(100);
    const faces = buildMockMarketFaces(emojiPackageId, true);
    const keyById = new Map(faces.map((face) => [face.emojiId.toLowerCase(), face.key]));
    return emojiIds.map((id) => keyById.get(id.toLowerCase()) ?? '');
  }

  /** Some group chatter now and then, so there is something to receive. */
  startChatter() {
    if (this.quiet) return;
    this.later(
      4000,
      () => {
        if (this.state.kind === 'online') {
          const activeGroups = this.groupList.filter((candidate) => candidate.msgMask !== 'shield');
          const group = activeGroups[Math.floor(Math.random() * activeGroups.length)];
          if (group) {
            const text = lines[Math.floor(Math.random() * lines.length)] ?? '';
            this.receive({ scene: 'group', uin: group.uin }, [{ type: 'text', text }]);
          }
        }
        this.startChatter();
      },
      20_000,
    );
  }

  private receive(peer: Peer, segments: Segment[]) {
    if (this.state.kind !== 'online') return;
    const seq = this.nextSeq(peer);
    const sender = this.senderOf(peer, seq);
    const foundMember =
      peer.scene === 'group' && seq % 3 !== 0
        ? this.groupMembersOf(peer.uin).find((item) => item.uin === sender.uin)
        : undefined;
    this.emitMessage({
      peer,
      seq,
      time: this.mockNow(),
      sender,
      ...(foundMember ? { senderMember: this.toSenderMember(foundMember) } : {}),
      segments,
      reactions: [],
      clientSeq: 0,
      random: 0,
    });
  }

  private toSenderMember(foundMember: GroupMember): SenderMemberInfo {
    return {
      nickname: foundMember.nickname,
      card: foundMember.card,
      title: foundMember.title,
      level: foundMember.level,
      role: foundMember.role,
    };
  }

  private emitMessage(message: RemoteMessage) {
    this.recent.set(`${peerKey(message.peer)}:${message.seq}`, message);
    this.ctx.emit('client/message', message);
  }

  private senderOf(peer: Peer, seq: number): Sender {
    if (peer.scene === 'friend') {
      // Every fourth message is from this account.
      if (seq % 4 === 0) return { uin: self.uin, name: self.nickname };
      return { uin: peer.uin, name: '' };
    }
    const foundMember = members[seq % speakers] ?? members[0];
    // Like acidify, every third message (one with a reply) comes without the sender's name.
    return { uin: foundMember?.uin ?? 0, name: foundMember && seq % 3 !== 0 ? memberName(foundMember) : '' };
  }

  private latestSeq(peer: Peer) {
    return this.latest.get(peerKey(peer)) ?? this.base;
  }

  private nextSeq(peer: Peer) {
    const seq = this.latestSeq(peer) + 1;
    this.latest.set(peerKey(peer), seq);
    return seq;
  }

  private mockNow() {
    return Math.max(Math.floor(Date.now() / 1000), this.baseTime + 60);
  }

  private ensureOnline() {
    if (this.state.kind !== 'online') throw new AppError('precondition_failed', '尚未登录');
  }

  private later(ms: number, callback: () => void, jitter = 0) {
    const timer = setTimeout(
      () => {
        this.timers.delete(timer);
        callback();
      },
      ms + Math.random() * jitter,
    );
    this.timers.add(timer);
  }

  override get isMock(): boolean {
    return true;
  }

  override get selfUid(): string | undefined {
    return this.state.kind === 'online' ? 'u_mock_self_account' : undefined;
  }

  async getQzoneFeeds(target: QzoneFeedTarget, cursor?: QzoneFeedCursor): Promise<QzoneFeedPage> {
    this.ensureOnline();
    return getMockQzonePage(target, cursor?.attachInfo);
  }

  async getQzoneFeedDetail(feed: QzoneFeedRef, attachInfo?: string): Promise<QzoneFeedDetail> {
    this.ensureOnline();
    return getMockQzoneFeedDetail(feed, attachInfo);
  }

  async getQzoneComments(feed: QzoneFeedRef, attachInfo?: string): Promise<QzoneCommentPage> {
    this.ensureOnline();
    return getMockQzoneComments(feed, attachInfo);
  }

  async getQzoneReplies(
    feed: QzoneFeedRef,
    comment: QzoneCommentRef,
    attachInfo?: string,
    _commentAttachInfo?: string,
  ): Promise<QzoneReplyPage> {
    this.ensureOnline();
    return getMockQzoneReplies(feed, comment, attachInfo);
  }

  async getCollectionUserInfo(): Promise<CollectionUserInfo> {
    this.ensureOnline();
    return this.collectionStore.userInfo();
  }

  async getCollectionCustomGroups(): Promise<CollectionCustomGroupList> {
    this.ensureOnline();
    return this.collectionStore.customGroups();
  }

  async getCollectionGroupMappings(): Promise<CollectionGroupMappingPage> {
    this.ensureOnline();
    return this.collectionStore.groupMappings();
  }

  async getCollectionItems(options?: CollectionListOptions): Promise<CollectionPage> {
    this.ensureOnline();
    return this.collectionStore.list(options);
  }

  async getCollectionContents(cids: string[]): Promise<CollectionContent[]> {
    this.ensureOnline();
    const items = await this.getCollectionFullItems(cids);
    return items.map((entry) => entry.content).filter((content): content is CollectionContent => content !== null);
  }

  async getCollectionFullItems(cids: string[]): Promise<CollectionFullItem[]> {
    this.ensureOnline();
    const items = this.collectionStore.fullItems(cids);
    return Promise.all(
      items.map(async (entry) => {
        if (entry.item?.type !== 'audio' || entry.content?.audio?.dataBase64) return entry;
        const durationSec = Math.max(1, Math.min(8, Math.round((entry.item.summary?.audio?.duration ?? 4000) / 1000)));
        const silk = await synthesizeMockSilk(durationSec, entry.item.cid.length);
        const dataBase64 = Buffer.from(silk.buffer, silk.byteOffset, silk.byteLength).toString('base64');
        const content: CollectionContent = {
          text: entry.content?.text ?? null,
          audio: { dataBase64 },
          richMedia: entry.content?.richMedia ?? null,
        };
        return { item: entry.item, content };
      }),
    );
  }

  async applyCollectionFileDownload(cid: string, fileInfo: CollectionFileInfo): Promise<CollectionFileDownloadInfo> {
    this.ensureOnline();
    return this.collectionStore.applyFileDownload(cid, fileInfo);
  }

  async createTextCollection(input: CreateTextCollectionInput): Promise<CollectionCreateResult> {
    this.ensureOnline();
    return this.collectionStore.createText(input);
  }

  async createMediaCollection(input: CreateMediaCollectionInput): Promise<CollectionCreateResult> {
    this.ensureOnline();
    return this.collectionStore.createMedia(input);
  }

  async editCollectionItem(
    item: CollectionItem,
    content: CollectionContent,
    mediaUploads?: readonly CollectionEmbeddedMediaUpload[],
  ): Promise<CollectionEditResult> {
    this.ensureOnline();
    return this.collectionStore.editItem(item, content, mediaUploads);
  }

  async deleteCollectionItems(cids: string[]): Promise<CollectionDeleteResult> {
    this.ensureOnline();
    return this.collectionStore.deleteItems(cids);
  }

  getQuickLoginCredentials(): Promise<QuickLoginCredentials> {
    return Promise.reject(new AppError('precondition_failed', '模拟账号不支持网页快捷登录'));
  }

  requestDbDecryptKey(_meta: Uint8Array): Promise<Uint8Array> {
    return Promise.reject(new AppError('precondition_failed', '模拟账号不支持导入本机原版 QQ 聊天记录'));
  }

  async getRawMessageProtobuf(peer: Peer, seq: number): Promise<Uint8Array | null> {
    this.ensureOnline();
    if (peer.scene === 'dataline') {
      throw new AppError('bad_request', '暂不支持获取文件传输助手消息的 Protobuf');
    }
    await delay(120);
    const message = this.recent.get(`${peerKey(peer)}:${seq}`) ?? this.generated(peer, seq);
    const groupName =
      peer.scene === 'group' ? this.groupList.find((candidate) => candidate.uin === peer.uin)?.name : undefined;
    return encodeMockCommonMessage(peer, message, this.self?.uin ?? 10001, groupName);
  }

  getProtocolContext(): ProtocolContextSnapshot | null {
    const self = this.self;
    if (!self) return null;
    return {
      self: { uin: self.uin, uid: `u_mock_${self.uin}` },
      protocol: { kind: 'pc', ssoVersion: 12 },
      app: {
        os: 'Linux',
        vendorOs: 'linux',
        kernel: 'Linux',
        currentVersion: '3.2.15-30366',
        buildVersion: 30366,
        appId: 1600001615,
        subAppId: 537258424,
        packageName: 'com.tencent.qq',
        qua: 'V1_LNX_NQ_3.2.15_30366_GW_B',
      },
    };
  }

  sendRawPacket(_cmd: string, _payload: Uint8Array, _options?: { timeoutMs?: number }): Promise<RawSsoResponse> {
    return Promise.reject(new AppError('precondition_failed', '模拟账号不支持发送底层 QQ 协议包'));
  }

  onPushPacket(_command: string, _listener: (packet: RawSsoPushPacket) => void): () => void {
    return () => {};
  }

  async resolveUid(uin: number): Promise<string | null> {
    this.ensureOnline();
    if (!Number.isSafeInteger(uin) || uin <= 0) return null;
    return `u_mock_${uin}`;
  }

  async resolveUin(uid: string): Promise<number | null> {
    this.ensureOnline();
    const match = /^u_mock_([1-9]\d{3,10})$/.exec(uid.trim());
    return match ? Number(match[1]) : null;
  }

  async fetchMailNotifyInfo(): Promise<MailNotifySnapshot> {
    this.ensureOnline();
    await delay(120);
    const newMails = this.mockMails.filter((mail) => !this.notifiedMailIds.has(mail.mailId));
    return {
      unreadCount: newMails.length,
      newCount: newMails.length,
      newMails,
      nextSyncIntervalSeconds: 600,
    };
  }

  async markMailsNotified(mailIds: string[]): Promise<void> {
    this.ensureOnline();
    for (const id of mailIds) this.notifiedMailIds.add(id);
  }

  async deleteMails(mailIds: string[]): Promise<void> {
    this.ensureOnline();
    await delay(100);
    const deleted = new Set(mailIds);
    this.mockMails = this.mockMails.filter((mail) => !deleted.has(mail.mailId));
    for (const id of mailIds) this.notifiedMailIds.add(id);
  }

  private setState(state: LoginState) {
    this.state = state;
    this.ctx.emit('client/login', state);
  }

  dispose() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }
}

function encodeMockElem(segment: Segment) {
  switch (segment.type) {
    case 'text':
      return encodeBytesField(1, encodeStringField(1, segment.text));
    case 'mention': {
      const label = segment.uin === null ? '@全体成员' : `@${segment.name}`;
      const pbReserve = concatBytes([
        encodeVarintField(3, segment.uin === null ? 1 : 2),
        ...(segment.uin !== null
          ? [encodeVarintField(4, segment.uin), encodeStringField(9, `u_mock_${segment.uin}`)]
          : []),
      ]);
      return encodeBytesField(1, concatBytes([encodeStringField(1, label), encodeBytesField(12, pbReserve)]));
    }
    case 'face':
      if (segment.isLarge) {
        const pbElem = concatBytes([
          encodeVarintField(1, 1),
          encodeVarintField(2, segment.faceId),
          encodeStringField(3, segment.summary || `[${segment.faceId}]`),
        ]);
        return encodeBytesField(
          53,
          concatBytes([encodeVarintField(1, 37), encodeBytesField(2, pbElem), encodeVarintField(3, 1)]),
        );
      }
      return encodeBytesField(2, encodeVarintField(1, segment.faceId));
    case 'reply': {
      const srcMsg = concatBytes([
        encodeVarintField(1, segment.seq),
        encodeVarintField(2, segment.senderUin),
        encodeVarintField(3, segment.time),
        encodeBytesField(6, encodeBytesField(1, encodeStringField(1, summarize(segment.segments)))),
      ]);
      return encodeBytesField(45, srcMsg);
    }
    case 'image': {
      const msgInfo = concatBytes([
        encodeBytesField(
          1,
          concatBytes([
            encodeStringField(1, segment.fileId),
            encodeVarintField(3, segment.width),
            encodeVarintField(4, segment.height),
          ]),
        ),
        encodeBytesField(2, encodeStringField(1, segment.summary || defaultImageSummary(segment.subType))),
      ]);
      return encodeBytesField(
        53,
        concatBytes([encodeVarintField(1, 48), encodeBytesField(2, msgInfo), encodeVarintField(3, 20)]),
      );
    }
    case 'market-face': {
      const market = concatBytes([
        encodeStringField(1, segment.summary || '[表情]'),
        encodeVarintField(2, 1),
        encodeVarintField(3, 3),
        ...(segment.emojiId ? [encodeStringField(4, segment.emojiId)] : []),
        ...(segment.emojiPackageId !== undefined ? [encodeVarintField(5, segment.emojiPackageId)] : []),
        ...(segment.key ? [encodeStringField(7, segment.key)] : []),
      ]);
      return encodeBytesField(6, market);
    }
    case 'light-app':
      return encodeBytesField(51, encodeStringField(1, segment.payload));
    case 'forward': {
      const inner = concatBytes([
        encodeStringField(1, segment.resId),
        encodeStringField(2, segment.title),
        encodeStringField(3, segment.summary),
      ]);
      return encodeBytesField(
        53,
        concatBytes([encodeVarintField(1, 35), encodeBytesField(2, inner), encodeVarintField(3, 1)]),
      );
    }
    case 'file': {
      const inner = concatBytes([
        encodeStringField(1, segment.fileId),
        encodeStringField(2, segment.name),
        encodeVarintField(3, segment.size),
      ]);
      return encodeBytesField(
        53,
        concatBytes([encodeVarintField(1, 48), encodeBytesField(2, inner), encodeVarintField(3, 30)]),
      );
    }
    case 'video': {
      const inner = concatBytes([
        encodeStringField(1, segment.fileId),
        encodeVarintField(2, segment.width),
        encodeVarintField(3, segment.height),
        encodeVarintField(4, segment.duration),
      ]);
      return encodeBytesField(
        53,
        concatBytes([encodeVarintField(1, 48), encodeBytesField(2, inner), encodeVarintField(3, 21)]),
      );
    }
    case 'record': {
      const inner = concatBytes([encodeStringField(1, segment.fileId), encodeVarintField(2, segment.duration)]);
      return encodeBytesField(
        53,
        concatBytes([encodeVarintField(1, 48), encodeBytesField(2, inner), encodeVarintField(3, 22)]),
      );
    }
    case 'markdown':
      return encodeBytesField(
        53,
        concatBytes([
          encodeVarintField(1, 45),
          encodeBytesField(2, encodeStringField(1, segment.content)),
          encodeVarintField(3, 1),
        ]),
      );
    default:
      return encodeBytesField(1, encodeStringField(1, `[${segment.type}]`));
  }
}

function encodeMockCommonMessage(peer: Peer, message: RemoteMessage, selfUin: number, groupName?: string) {
  const isGroup = peer.scene === 'group';
  const toUin = isGroup ? selfUin : message.sender.uin === selfUin ? peer.uin : selfUin;
  const routingParts = [
    encodeVarintField(1, message.sender.uin),
    encodeStringField(2, `u_mock_${message.sender.uin}`),
    encodeVarintField(3, 10001),
    encodeVarintField(4, 1),
    encodeVarintField(5, toUin),
    encodeStringField(6, `u_mock_${toUin}`),
  ];
  if (isGroup) {
    const groupParts = [
      encodeVarintField(1, peer.uin),
      encodeVarintField(2, 1),
      ...(message.senderMember?.card || message.sender.name
        ? [encodeStringField(4, message.senderMember?.card || message.sender.name)]
        : []),
      ...(message.senderMember?.level ? [encodeVarintField(6, message.senderMember.level)] : []),
      ...(groupName ? [encodeStringField(7, groupName)] : []),
    ];
    routingParts.push(encodeBytesField(8, concatBytes(groupParts)));
  } else {
    routingParts.push(encodeBytesField(7, concatBytes([encodeVarintField(1, 1), encodeVarintField(2, 0)])));
  }

  const contentParts = [
    encodeVarintField(1, isGroup ? 82 : 166),
    encodeVarintField(2, 0),
    encodeVarintField(4, message.random),
    encodeVarintField(5, isGroup ? message.seq : message.clientSeq),
    encodeVarintField(6, message.time),
    encodeVarintField(7, 1),
    encodeVarintField(8, 0),
    encodeVarintField(11, isGroup ? message.clientSeq : message.seq),
    encodeVarintField(12, BigInt(`${message.time}${String(message.seq).padStart(6, '0')}`)),
  ];

  const elemBytes = message.segments.map((segment) => encodeBytesField(2, encodeMockElem(segment)));
  // Include a trailing GeneralFlags elem (field 37) to mirror real NTQQ messages.
  elemBytes.push(
    encodeBytesField(
      2,
      encodeBytesField(
        37,
        concatBytes([encodeVarintField(1, 0), encodeVarintField(14, 0), encodeBytesField(19, encodeVarintField(1, 1))]),
      ),
    ),
  );

  const richText = concatBytes([encodeBytesField(1, encodeVarintField(1, 0)), ...elemBytes]);
  const body = encodeBytesField(1, richText);

  return concatBytes([
    encodeBytesField(1, concatBytes(routingParts)),
    encodeBytesField(2, concatBytes(contentParts)),
    encodeBytesField(3, body),
  ]);
}
