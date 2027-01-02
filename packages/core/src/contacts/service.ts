import { serviceToken } from '@fraqjs/kernel';

import type { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import type { RequestAlert } from '#core/model/alert.ts';
import {
  type CreateGroupAnnouncementInput,
  canManageGroupAnnouncements,
  canMuteMember,
  type EditGroupAnnouncementInput,
  type EditGroupAnnouncementResult,
  type Friend,
  type FriendCategory,
  friendName,
  type Group,
  type GroupAnnouncement,
  type GroupAnnouncementImageInput,
  type GroupAnnouncementImageUpload,
  type GroupCategoriesState,
  type GroupMember,
  type GroupMemberLevelInfo,
  type GroupMsgMask,
  groupName,
  isGroupAssistant,
  isGroupMuted,
  isGroupShielded,
  isRobotUin,
  isServerCategoryId,
  isValidMuteDuration,
  type MemberRole,
  maxFriendCategoryNameLength,
  maxGroupAnnouncementLength,
  maxMemberTitleBytes,
  memberName,
  robotCategoryId,
  robotCategoryName,
  sortFriendCategories,
  type UserProfile,
  utf8ByteLength,
} from '#core/model/contact.ts';
import type { GroupNotificationPushKind } from '#core/model/events.ts';
import type { RemoteMessage } from '#core/model/message.ts';
import {
  compareDecimalSeq,
  type FriendNotification,
  friendRequestIdentity,
  type GroupNotification,
  type GroupNotificationPage,
  type GroupRequestType,
  isActionableFriendRequest,
  isActionableGroupRequest,
  type NotificationReadCursor,
  type NotificationUnreadCounts,
} from '#core/model/notification.ts';
import { datalineNameOf, type NotificationScene, type Peer } from '#core/model/peer.ts';
import { maxImageSize, sniffImageFormat } from '#core/model/segment.ts';
import type { SettingsStore } from '#core/settings/service.ts';
import { GroupCategoryStore } from './group-categories.ts';

/** A member list is fetched again for an unknown member at most this often. */
const memberRefreshInterval = 60_000;
/** Minimum gap between automatic friend or group list refreshes triggered by unknown peers. */
const contactRefreshMinGap = 5_000;
/** How long an unknown peer stays on cooldown after a refresh or fallback lookup still could not find it. */
const missingPeerCooldown = 5 * 60_000;
/** Contacts older than this are silently refreshed in the background when the user returns to them. */
const contactStaleInterval = 10 * 60_000;
/** Debounce delay after a live request push so burst pushes coalesce and server lists catch up. */
const notificationPushDebounceMs = 350;
/** Maximum time to wait for a stranger's profile lookup before falling back to their QQ number in a desktop alert. */
const alertProfileTimeoutMs = 1_500;
/** Page size used when checking regular group notifications for unread counts and live request alerts. */
const groupNotificationUnreadScanCount = 30;
/** Page size used when checking regular friend notifications for unread counts and live request alerts. */
const friendNotificationUnreadScanLimit = 80;

type NotificationReconcileMode = 'count-only' | 'seed-alerted' | 'emit-alerts';

function friendAlertId(item: FriendNotification) {
  return `${item.initiatorUid}:${item.time}`;
}

function groupAlertId(item: GroupNotification) {
  return `${item.groupUin}:${item.seq}`;
}

function isFriendNotificationUnseen(item: FriendNotification, cursor: NotificationReadCursor) {
  if (cursor.friendSeenTime === null) return false;
  if (item.time > cursor.friendSeenTime) return true;
  if (item.time === cursor.friendSeenTime) {
    return !cursor.friendSeenKeys.includes(friendRequestIdentity(item));
  }
  return false;
}

function isGroupNotificationUnseen(item: GroupNotification, cursor: NotificationReadCursor) {
  if (cursor.groupSeenSeq === null) return false;
  return compareDecimalSeq(item.seq, cursor.groupSeenSeq) > 0;
}

function advanceFriendWatermark(
  items: readonly FriendNotification[],
  prev: NotificationReadCursor,
): NotificationReadCursor {
  let maxTime = 0;
  for (const item of items) {
    if (item.time > maxTime) maxTime = item.time;
  }
  const keysAtMaxTime = [
    ...new Set(items.filter((item) => item.time === maxTime).map((item) => friendRequestIdentity(item))),
  ];
  if (prev.friendSeenTime === null) {
    return { ...prev, friendSeenTime: maxTime, friendSeenKeys: keysAtMaxTime };
  }
  if (maxTime > prev.friendSeenTime) {
    return { ...prev, friendSeenTime: maxTime, friendSeenKeys: keysAtMaxTime };
  }
  if (maxTime === prev.friendSeenTime) {
    const merged = [...new Set([...prev.friendSeenKeys, ...keysAtMaxTime])];
    if (merged.length === prev.friendSeenKeys.length) return prev;
    return { ...prev, friendSeenKeys: merged };
  }
  return prev;
}

function advanceGroupWatermark(
  items: readonly GroupNotification[],
  prev: NotificationReadCursor,
): NotificationReadCursor {
  let maxSeq = '0';
  for (const item of items) {
    if (compareDecimalSeq(item.seq, maxSeq) > 0) maxSeq = item.seq;
  }
  if (prev.groupSeenSeq === null) {
    return { ...prev, groupSeenSeq: maxSeq };
  }
  if (compareDecimalSeq(maxSeq, prev.groupSeenSeq) > 0) {
    return { ...prev, groupSeenSeq: maxSeq };
  }
  return prev;
}

function sameReadCursor(a: NotificationReadCursor, b: NotificationReadCursor) {
  return (
    a.friendSeenTime === b.friendSeenTime &&
    a.groupSeenSeq === b.groupSeenSeq &&
    a.friendSeenKeys.length === b.friendSeenKeys.length &&
    a.friendSeenKeys.every((key, index) => key === b.friendSeenKeys[index])
  );
}

interface MemberFetch {
  at: number;
  done: Promise<void>;
}

interface ScheduledRefresh {
  timer: NodeJS.Timeout;
  done: Promise<boolean>;
  cancel: () => void;
}

export interface AcceptFriendOptions {
  initiatorUin?: number;
  remark?: string;
  categoryId?: number;
}

export interface HandleFriendRequestResult {
  remarkFailed?: boolean;
  categoryFailed?: boolean;
}

/**
 * The friend and group lists, kept in memory and refreshed each time the account comes online. Group member lists
 * are large, so each is fetched only once its group has been opened.
 */
export class ContactService {
  static readonly token = serviceToken<ContactService>('cecilia/ContactService');
  private friends = new Map<number, Friend>();
  private friendCategories: FriendCategory[] = [];
  private groups = new Map<number, Group>();
  private members = new Map<number, Map<number, GroupMember>>();
  /** Observed group card presence (`true` = explicit card, `false` = empty card) from live messages or edits. */
  private observedMemberCards = new Map<string, boolean>();
  private memberFetches = new Map<number, MemberFetch>();
  private memberLevelInfo = new Map<number, GroupMemberLevelInfo>();
  private memberLevelInfoFetches = new Map<number, Promise<GroupMemberLevelInfo>>();
  /** Fallback display names from user profiles for non-friend conversations (e.g. deleted friends). */
  private fallbackFriendNames = new Map<number, string>();
  private fallbackNameFetches = new Map<number, Promise<void>>();
  private fallbackNameMisses = new Map<number, number>();
  private ensuringFriends = new Map<number, Promise<void>>();
  private ensuringGroups = new Map<number, Promise<void>>();
  private missingFriends = new Map<number, number>();
  private missingGroups = new Map<number, number>();
  private friendsLastAttemptAt = 0;
  private groupsLastAttemptAt = 0;
  private friendsSyncedAt = 0;
  private groupsSyncedAt = 0;
  private friendsRefresh: Promise<boolean> | undefined;
  private groupsRefresh: Promise<boolean> | undefined;
  private friendsRefreshStartedAt = 0;
  private groupsRefreshStartedAt = 0;
  private friendsScheduled: ScheduledRefresh | undefined;
  private groupsScheduled: ScheduledRefresh | undefined;
  private readonly pendingProfiles = new Map<string, Promise<UserProfile>>();
  private activeProfileRequests = 0;
  private readonly profileWaitQueue: (() => void)[] = [];
  private loaded = false;
  private refreshing: Promise<void> | undefined;
  private sessionGeneration = 0;
  private notificationCursor: NotificationReadCursor | undefined;
  private notificationCursorLoading: Promise<NotificationReadCursor> | undefined;
  private notificationUnread: NotificationUnreadCounts = { friend: 0, group: 0 };
  private latestRegularFriends: FriendNotification[] | undefined;
  private latestRegularGroups: GroupNotification[] | undefined;
  private readonly alertedFriendIds = new Set<string>();
  private readonly alertedGroupIds = new Set<string>();
  private friendNotificationTimer: NodeJS.Timeout | undefined;
  private groupNotificationTimer: NodeJS.Timeout | undefined;
  private friendAlertPending = false;
  private groupAlertPending = false;
  private friendNotificationSync: Promise<void> | undefined;
  private groupNotificationSync: Promise<void> | undefined;
  private readonly ctx: ChatContext;
  private readonly client: ChatClient;
  private readonly settings: SettingsStore;
  private readonly groupCategories: GroupCategoryStore;

  constructor(ctx: ChatContext, client: ChatClient, settings: SettingsStore, profileDir: string | null = null) {
    this.ctx = ctx;
    this.client = client;
    this.settings = settings;
    this.groupCategories = new GroupCategoryStore(profileDir, ctx.logger);
  }

  /** Loads per-profile local contact state (such as local group categories) from disk. */
  async loadLocalState(): Promise<void> {
    await this.groupCategories.load();
  }

  private normalizeCategories(rawCategories: readonly FriendCategory[]) {
    const byId = new Map<number, FriendCategory>();
    for (const category of rawCategories) {
      if (!isServerCategoryId(category.id)) continue;
      byId.set(category.id, { id: category.id, name: category.name, sortId: category.sortId });
    }
    return sortFriendCategories([...byId.values()]);
  }

  private inferCategoriesFromFriends(friends: readonly Friend[]): FriendCategory[] {
    const byId = new Map<number, string>();
    for (const friend of friends) {
      if (!isServerCategoryId(friend.categoryId)) continue;
      if (friend.category || !byId.has(friend.categoryId)) {
        byId.set(friend.categoryId, friend.category);
      }
    }
    if (!byId.has(0)) byId.set(0, '');
    return [...byId.entries()].sort(([a], [b]) => a - b).map(([id, name], index) => ({ id, name, sortId: index }));
  }

  private normalizeFriends(rawFriends: readonly Friend[], categories: readonly FriendCategory[]) {
    const names = new Map(categories.filter((c) => c.name).map((c) => [c.id, c.name]));
    return rawFriends.map((friend) => {
      if (isRobotUin(friend.uin)) {
        return { ...friend, categoryId: robotCategoryId, category: robotCategoryName };
      }
      const resolved = names.get(friend.categoryId);
      if (resolved && resolved !== friend.category) {
        return { ...friend, category: resolved };
      }
      return friend;
    });
  }

  private async fetchCategoriesQuiet() {
    try {
      return await this.client.getFriendCategories();
    } catch (error) {
      this.ctx.logger.warn('Cannot fetch friend categories', error);
      return null;
    }
  }

  private resolveCategoryName(categoryId: number) {
    const known = this.friendCategories.find((category) => category.id === categoryId);
    if (known?.name) return known.name;
    for (const friend of this.friends.values()) {
      if (friend.categoryId === categoryId && friend.category) return friend.category;
    }
    return '';
  }

  private syncFriendNamesFromCategories(categories: readonly FriendCategory[]) {
    const names = new Map(categories.filter((c) => c.name).map((c) => [c.id, c.name]));
    let changed = false;
    for (const [uin, friend] of this.friends) {
      if (!isServerCategoryId(friend.categoryId)) continue;
      const nextName = names.get(friend.categoryId);
      if (nextName && nextName !== friend.category) {
        this.friends.set(uin, { ...friend, category: nextName });
        changed = true;
      }
    }
    return changed;
  }

  async refresh() {
    const generation = this.sessionGeneration;
    const task = (async () => {
      const [rawFriends, groups, rawCategories] = await Promise.all([
        this.client.getFriends(),
        this.client.getGroups(),
        this.fetchCategoriesQuiet(),
      ]);
      if (this.sessionGeneration !== generation) return;
      const categories =
        rawCategories !== null ? this.normalizeCategories(rawCategories) : this.inferCategoriesFromFriends(rawFriends);
      const friends = this.normalizeFriends(rawFriends, categories);
      const now = Date.now();
      this.friendCategories = categories;
      this.friends = new Map(friends.map((friend) => [friend.uin, friend]));
      this.groups = new Map(groups.map((group) => [group.uin, group]));
      this.members = new Map();
      this.memberFetches = new Map();
      this.memberLevelInfo = new Map();
      this.memberLevelInfoFetches = new Map();
      for (const friend of friends) {
        this.fallbackFriendNames.delete(friend.uin);
        this.fallbackNameMisses.delete(friend.uin);
        this.missingFriends.delete(friend.uin);
      }
      for (const group of groups) {
        this.missingGroups.delete(group.uin);
      }
      this.friendsLastAttemptAt = now;
      this.groupsLastAttemptAt = now;
      this.friendsSyncedAt = now;
      this.groupsSyncedAt = now;
      this.loaded = true;
      this.ctx.emit('contacts/categories', [...categories]);
      this.ctx.emit('contacts/updated', { friends, groups });
    })();
    this.refreshing = task;
    try {
      await task;
    } finally {
      if (this.refreshing === task) this.refreshing = undefined;
    }
  }

  /** Drops cached contacts when the account logs out, so another account never sees them. */
  clear() {
    this.sessionGeneration += 1;
    this.friendsScheduled?.cancel();
    this.groupsScheduled?.cancel();
    this.friendsScheduled = undefined;
    this.groupsScheduled = undefined;
    this.friendsRefresh = undefined;
    this.groupsRefresh = undefined;
    this.friendsRefreshStartedAt = 0;
    this.groupsRefreshStartedAt = 0;
    this.friendsLastAttemptAt = 0;
    this.groupsLastAttemptAt = 0;
    this.friendsSyncedAt = 0;
    this.groupsSyncedAt = 0;
    this.friends = new Map();
    this.friendCategories = [];
    this.groups = new Map();
    this.members = new Map();
    this.observedMemberCards = new Map();
    this.memberFetches = new Map();
    this.memberLevelInfo = new Map();
    this.memberLevelInfoFetches = new Map();
    this.fallbackFriendNames = new Map();
    this.fallbackNameFetches = new Map();
    this.fallbackNameMisses = new Map();
    this.ensuringFriends = new Map();
    this.ensuringGroups = new Map();
    this.missingFriends = new Map();
    this.missingGroups = new Map();
    this.loaded = false;
    this.refreshing = undefined;
    clearTimeout(this.friendNotificationTimer);
    clearTimeout(this.groupNotificationTimer);
    this.friendNotificationTimer = undefined;
    this.groupNotificationTimer = undefined;
    this.friendAlertPending = false;
    this.groupAlertPending = false;
    this.friendNotificationSync = undefined;
    this.groupNotificationSync = undefined;
    this.notificationCursor = undefined;
    this.notificationCursorLoading = undefined;
    this.latestRegularFriends = undefined;
    this.latestRegularGroups = undefined;
    this.alertedFriendIds.clear();
    this.alertedGroupIds.clear();
    if (this.notificationUnread.friend !== 0 || this.notificationUnread.group !== 0) {
      this.notificationUnread = { friend: 0, group: 0 };
      this.ctx.emit('contacts/notification-unread', { ...this.notificationUnread });
    }
  }

  async dispose(): Promise<void> {
    this.clear();
    await this.groupCategories.flush();
  }

  private async ensureLoaded() {
    if (this.refreshing) {
      await this.refreshing;
      return;
    }
    if (!this.loaded && this.client.loginState.kind === 'online') {
      await this.refresh();
    }
  }

  async listFriends(): Promise<Friend[]> {
    await this.ensureLoaded();
    return [...this.friends.values()];
  }

  async listFriendCategories(): Promise<FriendCategory[]> {
    await this.ensureLoaded();
    return [...this.friendCategories];
  }

  async listGroups(): Promise<Group[]> {
    await this.ensureLoaded();
    return [...this.groups.values()];
  }

  getGroupCategories(): GroupCategoriesState {
    return this.groupCategories.snapshot();
  }

  friend(uin: number): Friend | undefined {
    return this.friends.get(uin);
  }

  /** Whether the contact list has finished its initial load for the current online session. */
  get isLoaded(): boolean {
    return this.loaded;
  }

  /** Whether a peer is known to be a deleted or non-friend user after the friend list has loaded. */
  isDeletedFriend(peer: Peer): boolean {
    if (peer.scene !== 'friend' || !this.loaded) return false;
    const selfUin = this.client.self?.uin;
    if (selfUin !== undefined && peer.uin === selfUin) return false;
    return !this.friends.has(peer.uin);
  }

  group(uin: number): Group | undefined {
    return this.groups.get(uin);
  }

  /** Returns the currently cached member map for a group without triggering a network fetch. */
  cachedGroupMembers(group: number): ReadonlyMap<number, GroupMember> | undefined {
    return this.members.get(group);
  }

  /**
   * Whether a group member is known to have an explicit group card (`true`), known not to (`false`), or unknown
   * (`undefined`) because neither the group's member list nor a live message from them has been observed yet.
   */
  memberHasCard(group: number, uin: number): boolean | undefined {
    const cached = this.members.get(group)?.get(uin);
    if (cached) return Boolean(cached.card);
    return this.observedMemberCards.get(`${group}:${uin}`);
  }

  /** Returns the currently cached member list for a group, or `null` when not yet fetched. */
  cachedMembersOf(group: number): GroupMember[] | null {
    const members = this.members.get(group);
    return members ? [...members.values()] : null;
  }

  /** Lists group UINs whose member lists are currently cached in memory. */
  listCachedMemberGroupUins(): number[] {
    return [...this.members.keys()];
  }

  /** The display name of a conversation, when the contact or fallback profile is known. */
  nameOf(peer: Peer): string | undefined {
    if (peer.scene === 'dataline') return datalineNameOf(peer.uin);
    if (peer.scene === 'group') {
      const group = this.groups.get(peer.uin);
      return group ? groupName(group) : undefined;
    }
    const friend = this.friends.get(peer.uin);
    return friend ? friendName(friend) : this.fallbackFriendNames.get(peer.uin);
  }

  /** Whether notifications are muted for a conversation, when the contact is known. */
  isMuted(peer: Peer): boolean | undefined {
    if (peer.scene === 'dataline') return false;
    if (peer.scene === 'group') {
      const group = this.groups.get(peer.uin);
      return group ? isGroupMuted(group) : undefined;
    }
    return this.friends.get(peer.uin)?.doNotDisturb;
  }

  /** Whether a conversation is filed into the group assistant, when the contact is known. */
  isAssistant(peer: Peer): boolean | undefined {
    if (peer.scene !== 'group') return false;
    const group = this.groups.get(peer.uin);
    return group ? isGroupAssistant(group) : undefined;
  }

  /** Whether a conversation is set to shield messages, when the contact is known. */
  isShielded(peer: Peer): boolean | undefined {
    if (peer.scene !== 'group') return false;
    const group = this.groups.get(peer.uin);
    return group ? isGroupShielded(group) : undefined;
  }

  /**
   * Fetches a group's member list if it has not been yet. With `uin`, also refetches a list that does not have that
   * member, such as one who just joined.
   */
  async loadMembers(group: number, uin?: number) {
    const previous = this.memberFetches.get(group);
    if (previous) {
      await previous.done;
      const latest = this.memberFetches.get(group);
      if (latest !== previous) return latest?.done;
      // A list that failed to load is fetched again at once.
      const loaded = this.members.get(group);
      if (loaded && (uin === undefined || loaded.has(uin))) return;
      if (loaded && Date.now() - previous.at < memberRefreshInterval) return;
    }
    await this.fetchMembers(group);
  }

  private fetchMembers(group: number) {
    const entry: MemberFetch = { at: Date.now(), done: Promise.resolve() };
    const done = this.client.getGroupMembers(group).then(
      (members) => {
        // Ignore a stale fetch if clear(), refresh(), or a newer fetch superseded it.
        if (this.memberFetches.get(group) !== entry) return;
        this.members.set(group, new Map(members.map((member) => [member.uin, member])));
        const currentGroup = this.groups.get(group);
        if (currentGroup && currentGroup.memberCount !== members.length) {
          const nextGroup = { ...currentGroup, memberCount: members.length };
          this.groups.set(group, nextGroup);
          this.ctx.emit('contacts/group', nextGroup);
        }
        this.ctx.emit('contacts/members', { group });
      },
      (error) => this.ctx.logger.warn(`Cannot fetch members of group ${group}`, error),
    );
    entry.done = done;
    this.memberFetches.set(group, entry);
    return done;
  }

  /** Forces a fresh fetch of a group's member list from the server and announces the update. */
  async refreshMembers(group: number): Promise<GroupMember[]> {
    if (this.client.loginState.kind !== 'online') {
      throw new AppError('precondition_failed', '尚未登录');
    }
    const generation = this.sessionGeneration;
    const entry: MemberFetch = { at: Date.now(), done: Promise.resolve() };
    let resolveDone!: () => void;
    entry.done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    this.memberFetches.set(group, entry);
    try {
      const [members, wholeMuted, levelInfo] = await Promise.all([
        this.client.getGroupMembers(group),
        this.client.getGroupWholeMute(group).catch((error) => {
          this.ctx.logger.warn(`Cannot fetch whole mute state of group ${group}`, error);
          return undefined;
        }),
        this.client.getGroupMemberLevelInfo(group).catch((error) => {
          this.ctx.logger.warn(`Cannot fetch member level info of group ${group}`, error);
          return undefined;
        }),
      ]);
      if (levelInfo !== undefined && this.sessionGeneration === generation) {
        this.memberLevelInfo.set(group, levelInfo);
        this.ctx.emit('contacts/member-level-info', levelInfo);
      }
      if (this.memberFetches.get(group) !== entry) {
        return [...(this.members.get(group)?.values() ?? members)];
      }
      this.members.set(group, new Map(members.map((member) => [member.uin, member])));
      const currentGroup = this.groups.get(group);
      const nextWholeMuted = wholeMuted ?? currentGroup?.wholeMuted;
      if (
        currentGroup &&
        (currentGroup.memberCount !== members.length ||
          (nextWholeMuted !== undefined && currentGroup.wholeMuted !== nextWholeMuted))
      ) {
        const nextGroup = {
          ...currentGroup,
          memberCount: members.length,
          wholeMuted: nextWholeMuted ?? currentGroup.wholeMuted,
        };
        this.groups.set(group, nextGroup);
        this.ctx.emit('contacts/group', nextGroup);
      }
      this.ctx.emit('contacts/members', { group });
      return members;
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot refresh members of group ${group}`, error);
      throw new AppError('bad_gateway', '无法刷新群成员');
    } finally {
      resolveDone();
    }
  }

  /**
   * Refreshes the friend and/or group lists from the server without wiping loaded group members.
   * When `ifStale` is true, runs silently in the background only for lists older than `contactStaleInterval`.
   */
  async sync(options: { scope?: 'friends' | 'groups'; ifStale?: boolean } = {}): Promise<boolean> {
    const { scope, ifStale = false } = options;
    if (ifStale) {
      if (this.client.loginState.kind !== 'online' || !this.loaded) return false;
      const now = Date.now();
      const wantFriends =
        (scope === undefined || scope === 'friends') &&
        now - this.friendsSyncedAt >= contactStaleInterval &&
        now - this.friendsLastAttemptAt >= contactRefreshMinGap;
      const wantGroups =
        (scope === undefined || scope === 'groups') &&
        now - this.groupsSyncedAt >= contactStaleInterval &&
        now - this.groupsLastAttemptAt >= contactRefreshMinGap;
      if (!wantFriends && !wantGroups) return false;
      const results = await Promise.all([
        wantFriends ? this.refreshFriends(false) : Promise.resolve(false),
        wantGroups ? this.refreshGroups(false) : Promise.resolve(false),
      ]);
      return results.some(Boolean);
    }

    if (this.client.loginState.kind !== 'online') {
      throw new AppError('precondition_failed', '尚未登录');
    }
    const generation = this.sessionGeneration;
    if (!this.loaded) {
      try {
        await this.refresh();
      } catch (error) {
        if (error instanceof AppError) throw error;
        this.ctx.logger.warn('Cannot refresh contacts', error);
        throw new AppError('bad_gateway', '无法刷新联系人');
      }
      return this.sessionGeneration === generation && this.loaded;
    }

    const wantFriends = scope === undefined || scope === 'friends';
    const wantGroups = scope === undefined || scope === 'groups';
    const [friendsOk, groupsOk] = await Promise.all([
      wantFriends ? this.refreshFriends(true) : Promise.resolve(true),
      wantGroups ? this.refreshGroups(true) : Promise.resolve(true),
    ]);
    if (this.sessionGeneration !== generation || this.client.loginState.kind !== 'online') return false;
    if (wantFriends && wantGroups && !friendsOk && !groupsOk) {
      throw new AppError('bad_gateway', '无法刷新联系人');
    }
    if (wantFriends && !friendsOk) throw new AppError('bad_gateway', '无法刷新好友列表');
    if (wantGroups && !groupsOk) throw new AppError('bad_gateway', '无法刷新群列表');
    return true;
  }

  /**
   * Ensures an unknown conversation peer is refreshed from the server, with in-flight deduplication and cooldown.
   * Friends still absent after a refresh (e.g. deleted friends) fall back to a profile lookup for display naming.
   * Pass `{ force: true }` for live friend-only server pushes so a re-added friend bypasses the missing-peer cooldown.
   */
  ensurePeer(peer: Peer, options?: { force?: boolean }): Promise<void> {
    if (peer.uin <= 0 || peer.scene === 'dataline') return Promise.resolve();
    return peer.scene === 'friend' ? this.ensureFriend(peer.uin, options?.force === true) : this.ensureGroup(peer.uin);
  }

  private ensureFriend(uin: number, force = false) {
    if (this.friends.has(uin)) return Promise.resolve();
    if (this.client.loginState.kind !== 'online') return Promise.resolve();
    const existing = this.ensuringFriends.get(uin);
    if (existing && !force) return existing;
    const generation = this.sessionGeneration;
    const task = (async () => {
      if (existing) {
        await existing;
        if (!this.loaded || this.sessionGeneration !== generation || this.friends.has(uin)) return;
      }
      if (!this.loaded) {
        if (!this.refreshing) return;
        await this.refreshing;
        if (!this.loaded || this.sessionGeneration !== generation || this.friends.has(uin)) return;
      }
      const missedAt = this.missingFriends.get(uin);
      if (!force && missedAt !== undefined && Date.now() - missedAt < missingPeerCooldown) {
        await this.ensureFallbackFriendName(uin);
        return;
      }
      const requestedAt = Date.now();
      const startedBefore = this.friendsRefresh !== undefined && this.friendsRefreshStartedAt < requestedAt;
      let refreshed = await this.scheduleFriendsRefresh();
      if (!this.loaded || this.sessionGeneration !== generation || this.friends.has(uin)) return;
      if (startedBefore) {
        refreshed = await this.scheduleFriendsRefresh();
        if (!this.loaded || this.sessionGeneration !== generation || this.friends.has(uin)) return;
      }
      if (refreshed) {
        this.missingFriends.set(uin, Date.now());
        await this.ensureFallbackFriendName(uin);
      }
    })();
    const tracked = task.finally(() => {
      if (this.ensuringFriends.get(uin) === tracked) this.ensuringFriends.delete(uin);
    });
    this.ensuringFriends.set(uin, tracked);
    return tracked;
  }

  private ensureGroup(uin: number) {
    if (this.groups.has(uin)) return Promise.resolve();
    if (this.client.loginState.kind !== 'online') return Promise.resolve();
    const existing = this.ensuringGroups.get(uin);
    if (existing) return existing;
    const generation = this.sessionGeneration;
    const task = (async () => {
      if (!this.loaded) {
        if (!this.refreshing) return;
        await this.refreshing;
        if (!this.loaded || this.sessionGeneration !== generation || this.groups.has(uin)) return;
      }
      const missedAt = this.missingGroups.get(uin);
      if (missedAt !== undefined && Date.now() - missedAt < missingPeerCooldown) return;
      const requestedAt = Date.now();
      const startedBefore = this.groupsRefresh !== undefined && this.groupsRefreshStartedAt < requestedAt;
      let refreshed = await this.scheduleGroupsRefresh();
      if (!this.loaded || this.sessionGeneration !== generation || this.groups.has(uin)) return;
      if (startedBefore) {
        refreshed = await this.scheduleGroupsRefresh();
        if (!this.loaded || this.sessionGeneration !== generation || this.groups.has(uin)) return;
      }
      if (refreshed) this.missingGroups.set(uin, Date.now());
    })();
    const tracked = task.finally(() => {
      if (this.ensuringGroups.get(uin) === tracked) this.ensuringGroups.delete(uin);
    });
    this.ensuringGroups.set(uin, tracked);
    return tracked;
  }

  private ensureFallbackFriendName(uin: number) {
    if (this.friends.has(uin) || this.fallbackFriendNames.has(uin)) return Promise.resolve();
    if (this.client.loginState.kind !== 'online') return Promise.resolve();
    const existing = this.fallbackNameFetches.get(uin);
    if (existing) return existing;
    const missedAt = this.fallbackNameMisses.get(uin);
    if (missedAt !== undefined && Date.now() - missedAt < missingPeerCooldown) return Promise.resolve();
    const generation = this.sessionGeneration;
    const task = (async () => {
      try {
        const profile = await this.client.getUserProfile(uin);
        if (this.sessionGeneration !== generation || this.friends.has(uin)) return;
        const nickname = profile.nickname.trim();
        if (!nickname) {
          this.fallbackNameMisses.set(uin, Date.now());
          return;
        }
        if (this.fallbackFriendNames.get(uin) !== nickname) {
          this.fallbackFriendNames.set(uin, nickname);
          this.ctx.emit('contacts/peer-name', { peer: { scene: 'friend', uin }, name: nickname });
        }
      } catch (error) {
        if (this.sessionGeneration === generation) this.fallbackNameMisses.set(uin, Date.now());
        this.ctx.logger.warn(`Cannot fetch fallback profile for user ${uin}`, error);
      }
    })();
    const tracked = task.finally(() => {
      if (this.fallbackNameFetches.get(uin) === tracked) this.fallbackNameFetches.delete(uin);
    });
    this.fallbackNameFetches.set(uin, tracked);
    return tracked;
  }

  private scheduleFriendsRefresh() {
    if (this.friendsRefresh) return this.friendsRefresh;
    if (this.friendsScheduled) return this.friendsScheduled.done;
    const wait = contactRefreshMinGap - (Date.now() - this.friendsLastAttemptAt);
    if (wait <= 0) return this.refreshFriends();
    const generation = this.sessionGeneration;
    let resolveDone!: (refreshed: boolean) => void;
    const done = new Promise<boolean>((resolve) => {
      resolveDone = resolve;
    });
    const timer = setTimeout(() => {
      if (this.friendsScheduled?.timer === timer) this.friendsScheduled = undefined;
      if (!this.loaded || this.sessionGeneration !== generation || this.client.loginState.kind !== 'online') {
        resolveDone(false);
        return;
      }
      void this.refreshFriends().then(resolveDone);
    }, wait);
    this.friendsScheduled = {
      timer,
      done,
      cancel: () => {
        clearTimeout(timer);
        resolveDone(false);
      },
    };
    return done;
  }

  private scheduleGroupsRefresh() {
    if (this.groupsRefresh) return this.groupsRefresh;
    if (this.groupsScheduled) return this.groupsScheduled.done;
    const wait = contactRefreshMinGap - (Date.now() - this.groupsLastAttemptAt);
    if (wait <= 0) return this.refreshGroups();
    const generation = this.sessionGeneration;
    let resolveDone!: (refreshed: boolean) => void;
    const done = new Promise<boolean>((resolve) => {
      resolveDone = resolve;
    });
    const timer = setTimeout(() => {
      if (this.groupsScheduled?.timer === timer) this.groupsScheduled = undefined;
      if (!this.loaded || this.sessionGeneration !== generation || this.client.loginState.kind !== 'online') {
        resolveDone(false);
        return;
      }
      void this.refreshGroups().then(resolveDone);
    }, wait);
    this.groupsScheduled = {
      timer,
      done,
      cancel: () => {
        clearTimeout(timer);
        resolveDone(false);
      },
    };
    return done;
  }

  private async refreshFriends(force = false) {
    const generation = this.sessionGeneration;
    if (this.friendsRefresh) {
      if (!force) return this.friendsRefresh;
      await this.friendsRefresh;
      if (!this.loaded || this.sessionGeneration !== generation || this.client.loginState.kind !== 'online') {
        return false;
      }
    }
    this.friendsScheduled?.cancel();
    this.friendsScheduled = undefined;
    this.friendsRefreshStartedAt = Date.now();
    const task = (async () => {
      try {
        const [rawFriends, rawCategories] = await Promise.all([this.client.getFriends(), this.fetchCategoriesQuiet()]);
        if (!this.loaded || this.sessionGeneration !== generation) return false;
        const categories =
          rawCategories !== null
            ? this.normalizeCategories(rawCategories)
            : this.friendCategories.length > 0
              ? this.friendCategories
              : this.inferCategoriesFromFriends(rawFriends);
        const friends = this.normalizeFriends(rawFriends, categories);
        this.friendCategories = categories;
        this.friends = new Map(friends.map((friend) => [friend.uin, friend]));
        for (const friend of friends) {
          this.fallbackFriendNames.delete(friend.uin);
          this.fallbackNameMisses.delete(friend.uin);
          this.missingFriends.delete(friend.uin);
        }
        this.friendsSyncedAt = Date.now();
        this.ctx.emit('contacts/categories', [...categories]);
        this.ctx.emit('contacts/updated', { friends, groups: [...this.groups.values()], scope: 'friends' });
        return true;
      } catch (error) {
        this.ctx.logger.warn('Cannot refresh friends', error);
        return false;
      } finally {
        if (this.sessionGeneration === generation) this.friendsLastAttemptAt = Date.now();
      }
    })();
    this.friendsRefresh = task;
    try {
      return await task;
    } finally {
      if (this.friendsRefresh === task) this.friendsRefresh = undefined;
    }
  }

  private async refreshGroups(force = false) {
    const generation = this.sessionGeneration;
    if (this.groupsRefresh) {
      if (!force) return this.groupsRefresh;
      await this.groupsRefresh;
      if (!this.loaded || this.sessionGeneration !== generation || this.client.loginState.kind !== 'online') {
        return false;
      }
    }
    this.groupsScheduled?.cancel();
    this.groupsScheduled = undefined;
    this.groupsRefreshStartedAt = Date.now();
    const task = (async () => {
      try {
        const groups = await this.client.getGroups();
        if (!this.loaded || this.sessionGeneration !== generation) return false;
        this.groups = new Map(groups.map((group) => [group.uin, group]));
        for (const group of groups) {
          this.missingGroups.delete(group.uin);
        }
        this.groupsSyncedAt = Date.now();
        this.ctx.emit('contacts/updated', { friends: [...this.friends.values()], groups, scope: 'groups' });
        return true;
      } catch (error) {
        this.ctx.logger.warn('Cannot refresh groups', error);
        return false;
      } finally {
        if (this.sessionGeneration === generation) this.groupsLastAttemptAt = Date.now();
      }
    })();
    this.groupsRefresh = task;
    try {
      return await task;
    } finally {
      if (this.groupsRefresh === task) this.groupsRefresh = undefined;
    }
  }

  /**
   * Updates a loaded group member from the metadata carried on a live group message, mirroring acidify's cache
   * refresh. Must stay synchronous so ChatStore reads the updated card before saving the message.
   */
  applyMessageSender(message: RemoteMessage) {
    if (message.peer.scene !== 'group') return;
    const group = message.peer.uin;
    const info = message.senderMember;
    if (info) {
      this.observedMemberCards.set(`${group}:${message.sender.uin}`, Boolean(info.card));
    }
    const members = this.members.get(group);
    const current = members?.get(message.sender.uin);
    if (!members || !current) return;
    const lastSpokeAt = Math.max(current.lastSpokeAt, message.time);
    const next = info
      ? {
          ...current,
          nickname: info.nickname || current.nickname,
          card: info.card,
          title: info.title,
          level: info.level > 0 ? info.level : current.level,
          role: info.role,
          lastSpokeAt,
        }
      : { ...current, lastSpokeAt };
    const profileChanged =
      next.nickname !== current.nickname ||
      next.card !== current.card ||
      next.title !== current.title ||
      next.level !== current.level ||
      next.role !== current.role;
    const spokeMinuteChanged = Math.floor(next.lastSpokeAt / 60) !== Math.floor(current.lastSpokeAt / 60);
    if (!profileChanged && next.lastSpokeAt === current.lastSpokeAt) return;
    members.set(message.sender.uin, next);
    if (profileChanged || spokeMinuteChanged) {
      this.ctx.emit('contacts/member', { group, member: next });
    }
  }

  /** Updates a loaded group member's role after an admin change push. */
  applyGroupAdmin(group: number, uin: number, role: Extract<MemberRole, 'admin' | 'member'>) {
    const members = this.members.get(group);
    const current = members?.get(uin);
    if (!members || !current || current.role === role) return;
    const next = { ...current, role };
    members.set(uin, next);
    this.ctx.emit('contacts/member', { group, member: next });
  }

  /** Updates a loaded group member's title after a special title grant push. */
  applyGroupTitle(group: number, uin: number, title: string) {
    const members = this.members.get(group);
    const current = members?.get(uin);
    if (!members || !current || current.title === title) return;
    const next = { ...current, title };
    members.set(uin, next);
    this.ctx.emit('contacts/member', { group, member: next });
  }

  /** Updates a loaded group member's mute expiration after a server mute/unmute push. */
  applyGroupMute(group: number, uin: number, duration: number) {
    const members = this.members.get(group);
    const current = members?.get(uin);
    if (!members || !current) return;
    const mutedUntil = duration > 0 ? Math.floor(Date.now() / 1000) + duration : 0;
    if (current.mutedUntil === mutedUntil) return;
    const next = { ...current, mutedUntil };
    members.set(uin, next);
    this.ctx.emit('contacts/member', { group, member: next });
  }

  /** Updates a friend's do-not-disturb flag after a server push. */
  applyFriendDoNotDisturb(uin: number, doNotDisturb: boolean) {
    const current = this.friends.get(uin);
    if (!current) {
      void this.ensureFriend(uin, true);
      return;
    }
    if (current.doNotDisturb === doNotDisturb) return;
    const next = { ...current, doNotDisturb };
    this.friends.set(uin, next);
    this.ctx.emit('contacts/friend', next);
  }

  /** Updates a friend's special care flag after a server push. */
  applyFriendSpecialCare(uin: number, specialCare: boolean) {
    const current = this.friends.get(uin);
    if (!current) {
      void this.ensureFriend(uin, true);
      return;
    }
    if (current.specialCare === specialCare) return;
    const next = { ...current, specialCare };
    this.friends.set(uin, next);
    this.ctx.emit('contacts/friend', next);
  }

  /** Refreshes friend categories and friends after a server-side category change push. */
  applyFriendCategoriesChanged() {
    if (!this.loaded || this.client.loginState.kind !== 'online') return;
    void this.scheduleFriendsRefresh();
  }

  /** Removes a deleted friend from the cached friend list while retaining their nickname for read-only history. */
  applyFriendDeleted(uin: number) {
    const removed = this.friends.get(uin);
    const deleted = this.friends.delete(uin);
    this.missingFriends.set(uin, Date.now());
    const nickname = removed?.nickname.trim();
    if (nickname) {
      this.fallbackFriendNames.set(uin, nickname);
      this.fallbackNameMisses.delete(uin);
    }
    if (deleted) {
      this.ctx.emit('contacts/updated', {
        friends: [...this.friends.values()],
        groups: [...this.groups.values()],
        scope: 'friends',
      });
    }
    this.ctx.emit('contacts/friend-removed', { uin });
  }

  /** Updates a group's cached name after a group name change push. */
  applyGroupName(group: number, name: string) {
    const current = this.groups.get(group);
    if (!current) {
      void this.ensureGroup(group);
      return;
    }
    if (current.name === name) return;
    const next = { ...current, name };
    this.groups.set(group, next);
    this.ctx.emit('contacts/group', next);
  }

  /** Updates a group's whole-mute flag after a server push. */
  applyGroupWholeMute(group: number, wholeMuted: boolean) {
    const current = this.groups.get(group);
    if (!current) {
      void this.ensureGroup(group);
      return;
    }
    if (current.wholeMuted === wholeMuted) return;
    const next = { ...current, wholeMuted };
    this.groups.set(group, next);
    this.ctx.emit('contacts/group', next);
  }

  /** Updates a group's message mask after a server push. */
  applyGroupMsgMask(group: number, msgMask: GroupMsgMask) {
    const current = this.groups.get(group);
    if (!current) {
      void this.ensureGroup(group);
      return;
    }
    if (current.msgMask === msgMask) return;
    const next = { ...current, msgMask };
    this.groups.set(group, next);
    this.ctx.emit('contacts/group', next);
  }

  /** Changes how a group's messages reach this account. Applied here: the server pushes nothing for a shielded group. */
  async setGroupMsgMask(group: number, msgMask: GroupMsgMask) {
    await this.client.setGroupMsgMask(group, msgMask);
    this.applyGroupMsgMask(group, msgMask);
  }

  /** Updates a group's member count and reloads its loaded member list after a member joins. */
  async applyGroupMemberIncrease(group: number) {
    const current = this.groups.get(group);
    if (!current) {
      if (this.loaded) await this.refreshGroups(true);
      return;
    }
    const nextGroup = { ...current, memberCount: current.memberCount + 1 };
    this.groups.set(group, nextGroup);
    this.ctx.emit('contacts/group', nextGroup);
    // acidify has already updated its internal memberCache before emitting GroupMemberIncreaseEvent.
    if (this.memberFetches.has(group)) await this.fetchMembers(group);
    // Another admin may have approved a pending join request; refresh the badge quietly if any group requests are unread.
    if (this.notificationUnread.group > 0) this.scheduleGroupNotificationSync(false);
  }

  /** Removes a leaving member (or the group itself if this account left) and updates the member count. */
  applyGroupMemberDecrease(group: number, uin: number) {
    if (uin === this.client.self?.uin) {
      if (!this.groups.delete(group)) return;
      this.members.delete(group);
      const groupPrefix = `${group}:`;
      for (const key of this.observedMemberCards.keys()) {
        if (key.startsWith(groupPrefix)) this.observedMemberCards.delete(key);
      }
      this.memberFetches.delete(group);
      this.memberLevelInfo.delete(group);
      this.memberLevelInfoFetches.delete(group);
      this.ctx.emit('contacts/updated', {
        friends: [...this.friends.values()],
        groups: [...this.groups.values()],
        scope: 'groups',
      });
      return;
    }
    const members = this.members.get(group);
    const removed = members?.delete(uin) ?? false;
    if (removed) this.ctx.emit('contacts/member-removed', { group, uin });
    const current = this.groups.get(group);
    if (!current) return;
    const memberCount = members ? members.size : Math.max(0, current.memberCount - 1);
    if (memberCount !== current.memberCount) {
      const nextGroup = { ...current, memberCount };
      this.groups.set(group, nextGroup);
      this.ctx.emit('contacts/group', nextGroup);
    }
  }

  /** A group's members, fetched if they have not been yet. */
  async membersOf(group: number): Promise<GroupMember[]> {
    await this.loadMembers(group);
    const members = this.members.get(group);
    if (!members) throw new AppError('bad_gateway', '无法获取群成员');
    return [...members.values()];
  }

  /** A group's member level/title display settings and level names, cached per session. */
  memberLevelInfoOf(group: number): Promise<GroupMemberLevelInfo> {
    const cached = this.memberLevelInfo.get(group);
    if (cached) return Promise.resolve(cached);
    const existing = this.memberLevelInfoFetches.get(group);
    if (existing) return existing;
    const generation = this.sessionGeneration;
    const promise = this.client
      .getGroupMemberLevelInfo(group)
      .then(
        (info) => {
          if (this.sessionGeneration === generation) {
            this.memberLevelInfo.set(group, info);
          }
          return info;
        },
        (error) => {
          if (error instanceof AppError) throw error;
          this.ctx.logger.warn(`Cannot fetch member level info of group ${group}`, error);
          throw new AppError('bad_gateway', '无法获取群等级信息');
        },
      )
      .finally(() => {
        if (this.memberLevelInfoFetches.get(group) === promise) {
          this.memberLevelInfoFetches.delete(group);
        }
      });
    this.memberLevelInfoFetches.set(group, promise);
    return promise;
  }

  /** A group's published announcements, deduplicated with pinned announcements first and newest first. */
  async announcementsOf(group: number): Promise<GroupAnnouncement[]> {
    const raw = await this.client.getGroupAnnouncements(group);
    // QQ returns pinned items (`inst`) separately from regular feeds (`feeds`), and the two lists can overlap.
    const byId = new Map<string, GroupAnnouncement>();
    const unnamed: GroupAnnouncement[] = [];
    for (const item of raw) {
      if (!item.id) {
        unnamed.push(item);
        continue;
      }
      const existing = byId.get(item.id);
      if (existing) {
        byId.set(item.id, {
          ...existing,
          content: existing.content || item.content,
          imageUrl: existing.imageUrl ?? item.imageUrl,
          isPinned: existing.isPinned || item.isPinned,
          confirmRequired: existing.confirmRequired || item.confirmRequired,
          showToNewMember: existing.showToNewMember || item.showToNewMember,
          showEditCard: existing.showEditCard || item.showEditCard,
          showTipWindow: existing.showTipWindow || item.showTipWindow,
        });
      } else {
        byId.set(item.id, item);
      }
    }
    return [...byId.values(), ...unnamed].sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || b.time - a.time);
  }

  private assertCanManageAnnouncements(group: number) {
    if (this.client.loginState.kind !== 'online') {
      throw new AppError('precondition_failed', '尚未登录');
    }
    const selfUin = this.client.self?.uin;
    const me = selfUin === undefined ? undefined : this.members.get(group)?.get(selfUin);
    if (me && !canManageGroupAnnouncements(me)) {
      throw new AppError('forbidden', '只有群主和管理员才能管理群公告');
    }
  }

  private normalizeAnnouncementContent(content: string) {
    const trimmed = content.trim();
    if (!trimmed) throw new AppError('bad_request', '公告内容不能为空');
    if (trimmed.length > maxGroupAnnouncementLength) {
      throw new AppError('bad_request', `公告内容不能超过 ${maxGroupAnnouncementLength} 个字`);
    }
    return trimmed;
  }

  private resolveUploadedAnnouncementImage(upload: GroupAnnouncementImageUpload): GroupAnnouncementImageInput {
    if (upload.data.byteLength === 0) throw new AppError('bad_request', '无效的图片');
    if (upload.data.byteLength > maxImageSize) throw new AppError('bad_request', '公告图片不能超过 30 MB');
    const format = sniffImageFormat(upload.data) ?? upload.format;
    if (!format) throw new AppError('bad_request', '不支持这种图片格式');
    return { kind: 'bytes', data: upload.data, format };
  }

  /** Refreshes the cached group announcement preview after a create/edit/delete and notifies listeners. */
  private async syncAnnouncementsAfterMutation(group: number, fallbackPreview?: string) {
    let preview = fallbackPreview;
    try {
      const latest = await this.announcementsOf(group);
      preview = latest[0]?.content ?? '';
    } catch (error) {
      this.ctx.logger.warn(`Cannot refresh announcements after mutation in group ${group}`, error);
    }
    if (preview !== undefined) {
      const current = this.groups.get(group);
      if (current && current.announcement !== preview) {
        const next = { ...current, announcement: preview };
        this.groups.set(group, next);
        this.ctx.emit('contacts/group', next);
      }
    }
    this.ctx.emit('contacts/announcements', { group });
  }

  /** Publishes a new group announcement and returns its server-assigned ID. */
  async createAnnouncement(group: number, input: CreateGroupAnnouncementInput): Promise<{ id: string }> {
    this.assertCanManageAnnouncements(group);
    const content = this.normalizeAnnouncementContent(input.content);
    const image = input.image ? this.resolveUploadedAnnouncementImage(input.image) : undefined;
    const id = await this.client.sendGroupAnnouncement(group, {
      content,
      ...(image ? { image } : {}),
      isPinned: input.isPinned ?? false,
      confirmRequired: input.confirmRequired ?? true,
      showTipWindow: input.showTipWindow ?? true,
      showEditCard: input.showEditCard ?? false,
    });
    await this.syncAnnouncementsAfterMutation(group, content);
    return { id };
  }

  /**
   * Edits a group announcement by deleting the original and publishing a replacement. All inputs and any kept image
   * are validated/downloaded before deleting so pre-flight failures never remove the original announcement.
   */
  async editAnnouncement(
    group: number,
    announcementId: string,
    input: EditGroupAnnouncementInput,
  ): Promise<EditGroupAnnouncementResult> {
    this.assertCanManageAnnouncements(group);
    const targetId = announcementId.trim();
    if (!targetId) throw new AppError('bad_request', '无效的群公告');
    const content = this.normalizeAnnouncementContent(input.content);

    let resolvedImage: GroupAnnouncementImageInput | undefined;
    if (input.image.kind === 'upload') {
      resolvedImage = this.resolveUploadedAnnouncementImage(input.image);
    } else if (input.image.kind === 'keep') {
      const existingList = await this.announcementsOf(group);
      const existing = existingList.find((item) => item.id === targetId);
      if (!existing) throw new AppError('not_found', '原公告不存在或已被删除');
      if (existing.imageUrl) {
        resolvedImage = await this.client.prepareGroupAnnouncementImage(existing.imageUrl);
      }
    }

    await this.client.deleteGroupAnnouncement(group, targetId);

    try {
      const id = await this.client.sendGroupAnnouncement(group, {
        content,
        ...(resolvedImage ? { image: resolvedImage } : {}),
        isPinned: input.isPinned ?? false,
        confirmRequired: input.confirmRequired ?? true,
        showTipWindow: input.showTipWindow ?? true,
        showEditCard: input.showEditCard ?? false,
      });
      await this.syncAnnouncementsAfterMutation(group, content);
      return { status: 'published', id };
    } catch (error) {
      await this.syncAnnouncementsAfterMutation(group);
      const message = error instanceof AppError ? error.message : '无法发布群公告';
      return { status: 'deleted-only', error: `原公告已删除，但新公告发布失败：${message}` };
    }
  }

  /** Permanently deletes one published group announcement. */
  async deleteAnnouncement(group: number, announcementId: string): Promise<void> {
    this.assertCanManageAnnouncements(group);
    const targetId = announcementId.trim();
    if (!targetId) throw new AppError('bad_request', '无效的群公告');
    await this.client.deleteGroupAnnouncement(group, targetId);
    await this.syncAnnouncementsAfterMutation(group);
  }

  private async runThrottledProfile<T>(task: () => Promise<T>) {
    if (this.activeProfileRequests >= 4) {
      await new Promise<void>((resolve) => {
        this.profileWaitQueue.push(resolve);
      });
    }
    this.activeProfileRequests += 1;
    try {
      return await task();
    } finally {
      this.activeProfileRequests -= 1;
      const next = this.profileWaitQueue.shift();
      if (next) next();
    }
  }

  private deduplicatedProfile(key: string, fetcher: () => Promise<UserProfile>) {
    const existing = this.pendingProfiles.get(key);
    if (existing) return existing;
    const promise = this.runThrottledProfile(fetcher).finally(() => {
      if (this.pendingProfiles.get(key) === promise) this.pendingProfiles.delete(key);
    });
    this.pendingProfiles.set(key, promise);
    return promise;
  }

  /** Fetched from the server with in-flight deduplication and bounded concurrency. */
  profile(uin: number): Promise<UserProfile> {
    return this.deduplicatedProfile(`uin:${uin}`, () => this.client.getUserProfile(uin));
  }

  /** Fetches a user's profile by UID when their numeric UIN is unavailable. */
  profileByUid(uid: string): Promise<UserProfile> {
    return this.deduplicatedProfile(`uid:${uid}`, () => this.client.getUserProfileByUid(uid));
  }

  /** Current unread counts of unseen actionable friend and group requests. */
  notificationUnreadCounts(): NotificationUnreadCounts {
    return { ...this.notificationUnread };
  }

  private async ensureNotificationCursor() {
    if (this.notificationCursor) return this.notificationCursor;
    if (this.notificationCursorLoading) return this.notificationCursorLoading;
    const generation = this.sessionGeneration;
    const task = this.settings.loadNotificationReadCursor().then((loaded) => {
      if (this.sessionGeneration === generation) this.notificationCursor = loaded;
      return loaded;
    });
    this.notificationCursorLoading = task;
    try {
      return await task;
    } finally {
      if (this.notificationCursorLoading === task) this.notificationCursorLoading = undefined;
    }
  }

  private setNotificationUnread(scene: NotificationScene, count: number) {
    const normalized = Math.max(0, count);
    if (this.notificationUnread[scene] === normalized) return;
    this.notificationUnread = { ...this.notificationUnread, [scene]: normalized };
    this.ctx.emit('contacts/notification-unread', { ...this.notificationUnread });
    if (normalized === 0) {
      this.ctx.emit('contacts/alert-dismiss', { scene });
    }
  }

  private async persistNotificationCursor(next: NotificationReadCursor, generation: number) {
    if (this.sessionGeneration !== generation) return;
    this.notificationCursor = next;
    try {
      await this.settings.saveNotificationReadCursor(next);
    } catch (error) {
      this.ctx.logger.warn('Cannot save notification read cursor', error);
    }
  }

  private async resolveNotificationUserName(uin: number) {
    if (uin <= 0) return '未知用户';
    if (this.client.self?.uin === uin) return this.client.self.nickname || String(uin);
    const friend = this.friends.get(uin);
    if (friend) return friendName(friend);
    const fallback = this.fallbackFriendNames.get(uin);
    if (fallback) return fallback;
    let timer: NodeJS.Timeout | undefined;
    try {
      const profile = await Promise.race([
        this.profile(uin),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), alertProfileTimeoutMs);
        }),
      ]);
      const nickname = profile?.nickname.trim();
      return nickname || String(uin);
    } catch {
      return String(uin);
    } finally {
      clearTimeout(timer);
    }
  }

  private async reconcileFriendNotifications(
    items: readonly FriendNotification[],
    mode: NotificationReconcileMode,
    generation: number,
  ) {
    const previous = this.latestRegularFriends;
    const cursor = await this.ensureNotificationCursor();
    if (this.sessionGeneration !== generation) return;
    this.latestRegularFriends = [...items];

    const selfUin = this.client.self?.uin;
    if (previous !== undefined && this.loaded) {
      const prevAccepted = new Map<string, number>();
      for (const item of previous) {
        if (item.state !== 'accepted') continue;
        const key = friendRequestIdentity(item);
        prevAccepted.set(key, Math.max(prevAccepted.get(key) ?? -1, item.time));
      }
      let needFriendRefresh = false;
      for (const item of items) {
        if (item.state !== 'accepted') continue;
        const otherUin = selfUin !== undefined && item.initiatorUin === selfUin ? item.targetUin : item.initiatorUin;
        if (otherUin <= 0 || this.friends.has(otherUin)) continue;
        const key = friendRequestIdentity(item);
        if ((prevAccepted.get(key) ?? -1) < item.time) {
          this.missingFriends.delete(otherUin);
          needFriendRefresh = true;
        }
      }
      if (needFriendRefresh) void this.scheduleFriendsRefresh();
    }

    if (cursor.friendSeenTime === null) {
      const seeded = advanceFriendWatermark(items, cursor);
      if (!sameReadCursor(seeded, cursor)) await this.persistNotificationCursor(seeded, generation);
      if (this.sessionGeneration === generation) this.setNotificationUnread('friend', 0);
      return;
    }

    const unseen = items.filter(
      (item) => isActionableFriendRequest(item, selfUin) && isFriendNotificationUnseen(item, cursor),
    );
    this.setNotificationUnread('friend', unseen.length);

    if (mode === 'count-only') return;
    if (mode === 'seed-alerted') {
      for (const item of unseen) this.alertedFriendIds.add(friendAlertId(item));
      return;
    }

    // Emit alerts oldest-first so burst notifications preserve arrival order.
    const fresh = unseen.filter((item) => !this.alertedFriendIds.has(friendAlertId(item))).toReversed();
    for (const item of fresh) this.alertedFriendIds.add(friendAlertId(item));
    for (const item of fresh) {
      const initiatorName = await this.resolveNotificationUserName(item.initiatorUin);
      if (this.sessionGeneration !== generation) return;
      // Re-check in case the user opened Friend Notifications while resolving the applicant's profile.
      if (this.notificationCursor && !isFriendNotificationUnseen(item, this.notificationCursor)) continue;
      const alert: RequestAlert = {
        kind: 'friend-request',
        scene: 'friend',
        id: friendAlertId(item),
        avatarPeer: { scene: 'friend', uin: item.initiatorUin },
        initiatorName,
        ...(item.comment ? { comment: item.comment } : {}),
        ...(item.via ? { via: item.via } : {}),
      };
      this.ctx.emit('contacts/alert', alert);
    }
  }

  private async reconcileGroupNotifications(
    items: readonly GroupNotification[],
    mode: NotificationReconcileMode,
    generation: number,
  ) {
    const cursor = await this.ensureNotificationCursor();
    if (this.sessionGeneration !== generation) return;
    this.latestRegularGroups = [...items];

    if (cursor.groupSeenSeq === null) {
      const seeded = advanceGroupWatermark(items, cursor);
      if (!sameReadCursor(seeded, cursor)) await this.persistNotificationCursor(seeded, generation);
      if (this.sessionGeneration === generation) this.setNotificationUnread('group', 0);
      return;
    }

    const selfUin = this.client.self?.uin;
    const unseen = items.filter(
      (item) => isActionableGroupRequest(item, selfUin) && isGroupNotificationUnseen(item, cursor),
    );
    this.setNotificationUnread('group', unseen.length);

    if (mode === 'count-only') return;
    if (mode === 'seed-alerted') {
      for (const item of unseen) this.alertedGroupIds.add(groupAlertId(item));
      return;
    }

    const fresh = unseen.filter((item) => !this.alertedGroupIds.has(groupAlertId(item))).toReversed();
    for (const item of fresh) this.alertedGroupIds.add(groupAlertId(item));
    for (const item of fresh) {
      if (!isActionableGroupRequest(item, selfUin)) continue;
      const group = this.groups.get(item.groupUin);
      const resolvedGroupName = group ? groupName(group) : item.groupName || `群 ${item.groupUin}`;
      if (item.type === 'join-request') {
        const initiatorName = await this.resolveNotificationUserName(item.initiatorUin);
        if (this.sessionGeneration !== generation) return;
        if (this.notificationCursor && !isGroupNotificationUnseen(item, this.notificationCursor)) continue;
        const alert: RequestAlert = {
          kind: 'group-join-request',
          scene: 'group',
          id: groupAlertId(item),
          avatarPeer: { scene: 'group', uin: item.groupUin },
          initiatorName,
          groupName: resolvedGroupName,
          ...(item.comment ? { comment: item.comment } : {}),
        };
        this.ctx.emit('contacts/alert', alert);
      } else if (item.type === 'invitation') {
        const initiatorName = await this.resolveNotificationUserName(item.initiatorUin);
        if (this.sessionGeneration !== generation) return;
        if (this.notificationCursor && !isGroupNotificationUnseen(item, this.notificationCursor)) continue;
        const alert: RequestAlert = {
          kind: 'group-invitation',
          scene: 'group',
          id: groupAlertId(item),
          avatarPeer: { scene: 'group', uin: item.groupUin },
          initiatorName,
          groupName: resolvedGroupName,
          ...(item.comment ? { comment: item.comment } : {}),
        };
        this.ctx.emit('contacts/alert', alert);
      } else {
        const [initiatorName, targetName] = await Promise.all([
          this.resolveNotificationUserName(item.initiatorUin),
          this.resolveNotificationUserName(item.targetUin),
        ]);
        if (this.sessionGeneration !== generation) return;
        if (this.notificationCursor && !isGroupNotificationUnseen(item, this.notificationCursor)) continue;
        const alert: RequestAlert = {
          kind: 'group-invited-join-request',
          scene: 'group',
          id: groupAlertId(item),
          avatarPeer: { scene: 'group', uin: item.groupUin },
          initiatorName,
          targetName,
          groupName: resolvedGroupName,
          ...(item.comment ? { comment: item.comment } : {}),
        };
        this.ctx.emit('contacts/alert', alert);
      }
    }
  }

  /** Background post-login sync to compute offline unread request counts without firing a storm of OS alerts. */
  async syncNotificationUnread(): Promise<void> {
    if (this.client.loginState.kind !== 'online') return;
    await Promise.all([this.runFriendNotificationSync('seed-alerted'), this.runGroupNotificationSync('seed-alerted')]);
  }

  /** Handles a live friend-request server push: invalidates lists and schedules an authoritative unread/alert sync. */
  onFriendRequestPush() {
    this.ctx.emit('contacts/friend-notifications', undefined);
    this.scheduleFriendNotificationSync(true);
  }

  /** Handles a live group notification push: invalidates lists and schedules an unread/alert sync for requests. */
  onGroupNotificationPush(kind: GroupNotificationPushKind) {
    this.ctx.emit('contacts/group-notifications', undefined);
    if (kind === 'disband') return;
    this.scheduleGroupNotificationSync(true);
  }

  private scheduleFriendNotificationSync(emitAlerts: boolean) {
    if (emitAlerts) this.friendAlertPending = true;
    if (this.friendNotificationTimer !== undefined) return;
    const generation = this.sessionGeneration;
    this.friendNotificationTimer = setTimeout(() => {
      this.friendNotificationTimer = undefined;
      const shouldAlert = this.friendAlertPending;
      this.friendAlertPending = false;
      if (this.sessionGeneration !== generation || this.client.loginState.kind !== 'online') return;
      void this.runFriendNotificationSync(shouldAlert ? 'emit-alerts' : 'count-only');
    }, notificationPushDebounceMs);
  }

  private scheduleGroupNotificationSync(emitAlerts: boolean) {
    if (emitAlerts) this.groupAlertPending = true;
    if (this.groupNotificationTimer !== undefined) return;
    const generation = this.sessionGeneration;
    this.groupNotificationTimer = setTimeout(() => {
      this.groupNotificationTimer = undefined;
      const shouldAlert = this.groupAlertPending;
      this.groupAlertPending = false;
      if (this.sessionGeneration !== generation || this.client.loginState.kind !== 'online') return;
      void this.runGroupNotificationSync(shouldAlert ? 'emit-alerts' : 'count-only');
    }, notificationPushDebounceMs);
  }

  private runFriendNotificationSync(mode: NotificationReconcileMode) {
    const generation = this.sessionGeneration;
    const run = async () => {
      if (this.sessionGeneration !== generation || this.client.loginState.kind !== 'online') return;
      try {
        const items = (await this.client.getFriendRequests(false, friendNotificationUnreadScanLimit)).toSorted(
          (a, b) => b.time - a.time,
        );
        if (this.sessionGeneration !== generation) return;
        await this.reconcileFriendNotifications(items, mode, generation);
      } catch (error) {
        this.ctx.logger.warn('Cannot sync friend notification unread count', error);
      }
    };
    const next = (this.friendNotificationSync ?? Promise.resolve()).then(run);
    this.friendNotificationSync = next;
    return next.finally(() => {
      if (this.friendNotificationSync === next) this.friendNotificationSync = undefined;
    });
  }

  private runGroupNotificationSync(mode: NotificationReconcileMode) {
    const generation = this.sessionGeneration;
    const run = async () => {
      if (this.sessionGeneration !== generation || this.client.loginState.kind !== 'online') return;
      try {
        const page = await this.client.getGroupNotifications(undefined, false, groupNotificationUnreadScanCount);
        if (this.sessionGeneration !== generation) return;
        await this.reconcileGroupNotifications(page.notifications, mode, generation);
      } catch (error) {
        this.ctx.logger.warn('Cannot sync group notification unread count', error);
      }
    };
    const next = (this.groupNotificationSync ?? Promise.resolve()).then(run);
    this.groupNotificationSync = next;
    return next.finally(() => {
      if (this.groupNotificationSync === next) this.groupNotificationSync = undefined;
    });
  }

  /** Advances the read watermark for `scene` to the newest loaded regular notification and clears its unread badge. */
  async markNotificationsRead(scene: NotificationScene): Promise<NotificationUnreadCounts> {
    const generation = this.sessionGeneration;
    const cursor = await this.ensureNotificationCursor();
    if (this.sessionGeneration !== generation) return this.notificationUnreadCounts();

    let nextCursor: NotificationReadCursor;
    if (scene === 'friend') {
      const items = this.latestRegularFriends;
      if (items === undefined) return this.notificationUnreadCounts();
      nextCursor = advanceFriendWatermark(items, cursor);
      for (const item of items) this.alertedFriendIds.add(friendAlertId(item));
    } else {
      const items = this.latestRegularGroups;
      if (items === undefined) return this.notificationUnreadCounts();
      nextCursor = advanceGroupWatermark(items, cursor);
      for (const item of items) this.alertedGroupIds.add(groupAlertId(item));
    }

    if (!sameReadCursor(nextCursor, cursor)) {
      await this.persistNotificationCursor(nextCursor, generation);
    }
    if (this.sessionGeneration === generation) {
      this.setNotificationUnread(scene, 0);
      this.ctx.emit('contacts/alert-dismiss', { scene });
    }
    return this.notificationUnreadCounts();
  }

  /** Recent friend request notifications, newest first. */
  async friendNotifications(isFiltered = false, limit = 80): Promise<FriendNotification[]> {
    const generation = this.sessionGeneration;
    const items = (await this.client.getFriendRequests(isFiltered, limit)).toSorted((a, b) => b.time - a.time);
    if (!isFiltered && this.sessionGeneration === generation) {
      await this.reconcileFriendNotifications(items, 'count-only', generation);
    }
    return items;
  }

  /**
   * Accepts or rejects a pending friend request, optionally applying remark and category after acceptance, then
   * refreshes notifications and the friend list.
   */
  async handleFriendRequest(
    initiatorUid: string,
    accept: boolean,
    isFiltered = false,
    options?: AcceptFriendOptions,
  ): Promise<HandleFriendRequestResult> {
    const categoryId = options?.categoryId;
    if (accept && categoryId !== undefined && !isServerCategoryId(categoryId)) {
      throw new AppError('bad_request', '无效的好友分组');
    }
    await this.client.setFriendRequest(initiatorUid, accept, isFiltered);
    this.ctx.emit('contacts/friend-notifications', undefined);
    if (!isFiltered) this.scheduleFriendNotificationSync(false);
    if (!accept) return {};

    const result: HandleFriendRequestResult = {};
    const uin = options?.initiatorUin;
    const remark = options?.remark?.trim() ?? '';
    if (uin !== undefined && uin > 0) {
      this.missingFriends.delete(uin);
      if (remark) {
        try {
          await this.client.setFriendRemark(uin, remark);
        } catch (error) {
          this.ctx.logger.warn(`Cannot set remark after accepting friend ${uin}`, error);
          result.remarkFailed = true;
        }
      }
      if (categoryId !== undefined && categoryId !== 0) {
        try {
          await this.client.setFriendCategory(uin, categoryId);
        } catch (error) {
          this.ctx.logger.warn(`Cannot set category ${categoryId} after accepting friend ${uin}`, error);
          result.categoryFailed = true;
        }
      }
    }

    if (this.loaded) await this.refreshFriends(true);
    return result;
  }

  /** Changes a friend's remark on the server and locally, then announces the change. */
  async setFriendRemark(uin: number, remark: string): Promise<void> {
    const nextRemark = remark.trim();
    await this.client.setFriendRemark(uin, nextRemark);
    const current = this.friends.get(uin);
    if (current) {
      if (current.remark === nextRemark) return;
      const next = { ...current, remark: nextRemark };
      this.friends.set(uin, next);
      this.ctx.emit('contacts/friend', next);
      return;
    }
    if (this.loaded) void this.refreshFriends(true);
  }

  /** Moves a friend into another server category on the server and locally, then announces the change. */
  async setFriendCategory(uin: number, categoryId: number): Promise<void> {
    if (!isServerCategoryId(categoryId)) {
      throw new AppError('bad_request', '无效的好友分组');
    }
    if (isRobotUin(uin)) {
      throw new AppError('bad_request', '机器人不支持修改分组');
    }
    await this.client.setFriendCategory(uin, categoryId);
    const current = this.friends.get(uin);
    if (current) {
      const category = this.resolveCategoryName(categoryId);
      if (current.categoryId === categoryId && current.category === category) return;
      const next = { ...current, categoryId, category };
      this.friends.set(uin, next);
      this.ctx.emit('contacts/friend', next);
      return;
    }
    if (this.loaded) void this.refreshFriends(true);
  }

  /**
   * Replaces the set of non-robot friends assigned to `categoryId`. Friends added to `categoryId` are moved into it;
   * for non-default categories (`categoryId !== 0`), friends removed from `categoryId` are moved back to default (`0`).
   */
  async setFriendCategoryMembers(
    categoryId: number,
    friendUins: readonly number[],
  ): Promise<{ updated: number; failed: number }> {
    if (this.client.loginState.kind !== 'online') {
      throw new AppError('precondition_failed', '尚未登录');
    }
    if (!isServerCategoryId(categoryId)) {
      throw new AppError('bad_request', '无效的好友分组');
    }
    await this.ensureLoaded();

    const targetUins = new Set(friendUins);
    const operations: { uin: number; nextCategoryId: number }[] = [];
    for (const friend of this.friends.values()) {
      if (isRobotUin(friend.uin)) continue;
      const wantInCategory = targetUins.has(friend.uin);
      if (wantInCategory && friend.categoryId !== categoryId) {
        operations.push({ uin: friend.uin, nextCategoryId: categoryId });
      } else if (!wantInCategory && friend.categoryId === categoryId && categoryId !== 0) {
        operations.push({ uin: friend.uin, nextCategoryId: 0 });
      }
    }
    if (operations.length === 0) return { updated: 0, failed: 0 };

    const generation = this.sessionGeneration;
    const categoryName = this.resolveCategoryName(categoryId);
    const defaultCategoryName = categoryId === 0 ? categoryName : this.resolveCategoryName(0);
    let updated = 0;
    let failed = 0;
    let cursor = 0;
    const concurrency = Math.min(4, operations.length);

    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (cursor < operations.length) {
          const item = operations[cursor++];
          if (!item) break;
          if (this.sessionGeneration !== generation || this.client.loginState.kind !== 'online') {
            failed += 1;
            continue;
          }
          try {
            await this.client.setFriendCategory(item.uin, item.nextCategoryId);
            updated += 1;
            if (this.sessionGeneration === generation) {
              const current = this.friends.get(item.uin);
              if (current) {
                const nextName = item.nextCategoryId === categoryId ? categoryName : defaultCategoryName;
                this.friends.set(item.uin, { ...current, categoryId: item.nextCategoryId, category: nextName });
              }
            }
          } catch (error) {
            failed += 1;
            this.ctx.logger.warn(`Cannot set category ${item.nextCategoryId} for friend ${item.uin}`, error);
          }
        }
      }),
    );

    if (updated > 0 && this.sessionGeneration === generation) {
      this.ctx.emit('contacts/updated', {
        friends: [...this.friends.values()],
        groups: [...this.groups.values()],
        scope: 'friends',
      });
    }
    if (updated === 0 && failed > 0) {
      throw new AppError('bad_gateway', '无法设置好友分组');
    }
    return { updated, failed };
  }

  /** Forces a fresh fetch of server friend categories and updates cached category names on friends. */
  async refreshFriendCategories(): Promise<FriendCategory[]> {
    if (this.client.loginState.kind !== 'online') {
      throw new AppError('precondition_failed', '尚未登录');
    }
    const generation = this.sessionGeneration;
    const raw = await this.client.getFriendCategories();
    if (this.sessionGeneration !== generation) return [...this.friendCategories];
    const categories = this.normalizeCategories(raw);
    this.friendCategories = categories;
    const friendsChanged = this.syncFriendNamesFromCategories(categories);
    this.ctx.emit('contacts/categories', [...categories]);
    if (friendsChanged) {
      this.ctx.emit('contacts/updated', {
        friends: [...this.friends.values()],
        groups: [...this.groups.values()],
        scope: 'friends',
      });
    }
    return [...categories];
  }

  /** Creates a new server friend category and announces the updated category list. */
  async createFriendCategory(name: string): Promise<FriendCategory> {
    const trimmed = name.trim();
    if (!trimmed) throw new AppError('bad_request', '分组名称不能为空');
    if (trimmed.length > maxFriendCategoryNameLength) {
      throw new AppError('bad_request', `分组名称不能超过 ${maxFriendCategoryNameLength} 个字符`);
    }
    if (this.friendCategories.some((category) => category.name === trimmed)) {
      throw new AppError('bad_request', '已存在同名分组');
    }
    const created = await this.client.createFriendCategory(trimmed);
    const refreshed = await this.fetchCategoriesQuiet();
    const categories =
      refreshed !== null
        ? this.normalizeCategories(refreshed)
        : this.normalizeCategories([...this.friendCategories, created]);
    this.friendCategories = categories;
    this.ctx.emit('contacts/categories', [...categories]);
    return categories.find((category) => category.id === created.id) ?? created;
  }

  /** Renames an existing server friend category and updates cached friends in that category. */
  async renameFriendCategory(categoryId: number, name: string): Promise<FriendCategory[]> {
    if (!isServerCategoryId(categoryId)) {
      throw new AppError('bad_request', '无效的好友分组');
    }
    const trimmed = name.trim();
    if (!trimmed) throw new AppError('bad_request', '分组名称不能为空');
    if (trimmed.length > maxFriendCategoryNameLength) {
      throw new AppError('bad_request', `分组名称不能超过 ${maxFriendCategoryNameLength} 个字符`);
    }
    if (this.friendCategories.some((category) => category.id !== categoryId && category.name === trimmed)) {
      throw new AppError('bad_request', '已存在同名分组');
    }
    await this.client.renameFriendCategory(categoryId, trimmed);
    const exists = this.friendCategories.some((category) => category.id === categoryId);
    this.friendCategories = exists
      ? this.friendCategories.map((category) =>
          category.id === categoryId ? { ...category, name: trimmed } : category,
        )
      : this.normalizeCategories([
          ...this.friendCategories,
          { id: categoryId, name: trimmed, sortId: this.friendCategories.length },
        ]);
    const friendsChanged = this.syncFriendNamesFromCategories(this.friendCategories);
    this.ctx.emit('contacts/categories', [...this.friendCategories]);
    if (friendsChanged) {
      this.ctx.emit('contacts/updated', {
        friends: [...this.friends.values()],
        groups: [...this.groups.values()],
        scope: 'friends',
      });
    }
    return [...this.friendCategories];
  }

  /** Deletes a non-default server friend category and moves its cached friends back to the default category. */
  async deleteFriendCategory(categoryId: number): Promise<FriendCategory[]> {
    if (!isServerCategoryId(categoryId)) {
      throw new AppError('bad_request', '无效的好友分组');
    }
    if (categoryId === 0) {
      throw new AppError('bad_request', '默认分组不能删除');
    }
    await this.client.deleteFriendCategory(categoryId);
    this.friendCategories = this.friendCategories.filter((category) => category.id !== categoryId);
    const defaultName = this.resolveCategoryName(0);
    let friendsChanged = false;
    for (const [uin, friend] of this.friends) {
      if (friend.categoryId === categoryId) {
        this.friends.set(uin, { ...friend, categoryId: 0, category: defaultName });
        friendsChanged = true;
      }
    }
    this.ctx.emit('contacts/categories', [...this.friendCategories]);
    if (friendsChanged) {
      this.ctx.emit('contacts/updated', {
        friends: [...this.friends.values()],
        groups: [...this.groups.values()],
        scope: 'friends',
      });
    }
    if (this.loaded) void this.refreshFriends(true);
    return [...this.friendCategories];
  }

  /** Saves a new server friend category display order (`sortId = 0, 1, 2, ...`). */
  async reorderFriendCategories(categoryIds: number[]): Promise<FriendCategory[]> {
    if (categoryIds.length === 0) {
      throw new AppError('bad_request', '分组顺序不能为空');
    }
    const seen = new Set<number>();
    for (const id of categoryIds) {
      if (!isServerCategoryId(id) || seen.has(id)) {
        throw new AppError('bad_request', '无效的分组顺序');
      }
      seen.add(id);
    }
    await this.client.reorderFriendCategories(categoryIds);
    const byId = new Map(this.friendCategories.map((category) => [category.id, category]));
    const ordered: FriendCategory[] = [];
    for (const id of categoryIds) {
      const existing = byId.get(id);
      ordered.push(existing ?? { id, name: this.resolveCategoryName(id), sortId: ordered.length });
      byId.delete(id);
    }
    for (const remaining of sortFriendCategories([...byId.values()])) {
      ordered.push(remaining);
    }
    this.friendCategories = ordered.map((category, index) => ({ ...category, sortId: index }));
    this.ctx.emit('contacts/categories', [...this.friendCategories]);
    return [...this.friendCategories];
  }

  /** Creates a local group category and persists it to the profile's `group-categories.json`. */
  async createGroupCategory(name: string): Promise<GroupCategoriesState> {
    const state = await this.groupCategories.create(name);
    this.ctx.emit('contacts/group-categories', state);
    return state;
  }

  /** Renames a local group category and persists the updated state. */
  async renameGroupCategory(categoryId: string, name: string): Promise<GroupCategoriesState> {
    const state = await this.groupCategories.rename(categoryId, name);
    this.ctx.emit('contacts/group-categories', state);
    return state;
  }

  /** Deletes a local group category (moving its groups back to ungrouped) and persists the updated state. */
  async deleteGroupCategory(categoryId: string): Promise<GroupCategoriesState> {
    const state = await this.groupCategories.delete(categoryId);
    this.ctx.emit('contacts/group-categories', state);
    return state;
  }

  /** Saves a new display order for local group categories. */
  async reorderGroupCategories(categoryIds: string[]): Promise<GroupCategoriesState> {
    const state = await this.groupCategories.reorder(categoryIds);
    this.ctx.emit('contacts/group-categories', state);
    return state;
  }

  /** Assigns a group chat to a local category, or removes its assignment (`null` = ungrouped). */
  async setGroupCategory(groupUin: number, categoryId: string | null): Promise<GroupCategoriesState> {
    const state = await this.groupCategories.setGroupCategory(groupUin, categoryId);
    this.ctx.emit('contacts/group-categories', state);
    return state;
  }

  /** Replaces the set of group chats assigned to one local category in a single persisted write. */
  async setGroupCategoryMembers(categoryId: string, groupUins: number[]): Promise<GroupCategoriesState> {
    const state = await this.groupCategories.setCategoryMembers(categoryId, groupUins);
    this.ctx.emit('contacts/group-categories', state);
    return state;
  }

  /** One page of group notifications starting from `startSequence` (the latest when omitted). */
  async groupNotifications(startSequence?: string, isFiltered = false, count = 20): Promise<GroupNotificationPage> {
    const generation = this.sessionGeneration;
    const page = await this.client.getGroupNotifications(startSequence, isFiltered, count);
    if (!isFiltered && startSequence === undefined && this.sessionGeneration === generation) {
      await this.reconcileGroupNotifications(page.notifications, 'count-only', generation);
    }
    return page;
  }

  /** Accepts or rejects a pending group join or invited-join request and invalidates cached notification pages. */
  async handleGroupRequest(
    group: number,
    seq: string,
    type: GroupRequestType,
    accept: boolean,
    isFiltered = false,
    reason = '',
  ): Promise<void> {
    await this.client.setGroupRequest(group, seq, type, accept, isFiltered, reason);
    this.ctx.emit('contacts/group-notifications', undefined);
    if (!isFiltered) this.scheduleGroupNotificationSync(false);
  }

  /** Accepts or rejects a pending group invitation and refreshes the group list when accepted. */
  async handleGroupInvitation(group: number, seq: string, accept: boolean): Promise<void> {
    await this.client.setGroupInvitation(group, seq, accept);
    this.ctx.emit('contacts/group-notifications', undefined);
    this.scheduleGroupNotificationSync(false);
    if (accept && this.loaded) await this.refreshGroups(true);
  }

  /** Changes a member's group card, here as well as on the server, and announces the change. */
  async setMemberCard(group: number, uin: number, card: string) {
    await this.client.setMemberCard(group, uin, card);
    this.observedMemberCards.set(`${group}:${uin}`, Boolean(card));
    const members = this.members.get(group);
    const member = members?.get(uin);
    if (members && member) {
      const next = { ...member, card };
      members.set(uin, next);
      this.ctx.emit('contacts/member', { group, member: next });
      return;
    }
    this.ctx.emit('contacts/members', { group });
  }

  /** Grants or clears a member's special title, here as well as on the server, and announces the change. */
  async setMemberTitle(group: number, uin: number, title: string) {
    if (utf8ByteLength(title) > maxMemberTitleBytes) {
      throw new AppError('bad_request', `群头衔不能超过 ${maxMemberTitleBytes} 个字节`);
    }
    const selfUin = this.client.self?.uin;
    const me = selfUin === undefined ? undefined : this.members.get(group)?.get(selfUin);
    if (me && me.role !== 'owner') {
      throw new AppError('precondition_failed', '只有群主才能授予群头衔');
    }
    await this.client.setMemberTitle(group, uin, title);
    const members = this.members.get(group);
    const member = members?.get(uin);
    if (members && member) {
      const next = { ...member, title };
      members.set(uin, next);
      this.ctx.emit('contacts/member', { group, member: next });
      return;
    }
    this.ctx.emit('contacts/members', { group });
  }

  /** Mutes (`duration > 0`, in seconds) or unmutes (`duration === 0`) a group member and announces the change. */
  async setMemberMute(group: number, uin: number, duration: number) {
    if (!isValidMuteDuration(duration)) {
      throw new AppError('bad_request', '禁言时长须在 1 分钟至 30 天之间');
    }
    const selfUin = this.client.self?.uin;
    if (selfUin !== undefined && uin === selfUin) {
      throw new AppError('bad_request', '不能禁言自己');
    }
    const members = this.members.get(group);
    const me = selfUin === undefined ? undefined : members?.get(selfUin);
    const target = members?.get(uin);
    if (me && target && !canMuteMember(me, target)) {
      throw new AppError('precondition_failed', '无权禁言该成员');
    }
    await this.client.setMemberMute(group, uin, duration);
    const latestMembers = this.members.get(group);
    const latestTarget = latestMembers?.get(uin);
    if (latestMembers && latestTarget) {
      const mutedUntil = duration > 0 ? Math.floor(Date.now() / 1000) + duration : 0;
      if (latestTarget.mutedUntil !== mutedUntil) {
        const next = { ...latestTarget, mutedUntil };
        latestMembers.set(uin, next);
        this.ctx.emit('contacts/member', { group, member: next });
      }
      return;
    }
    this.ctx.emit('contacts/members', { group });
  }

  /** A member's group card or nickname; undefined until the group's member list has been loaded. */
  async memberName(group: number, uin: number): Promise<string | undefined> {
    if (!this.memberFetches.has(group)) return undefined;
    if (!this.members.get(group)?.has(uin)) await this.loadMembers(group, uin);
    const member = this.members.get(group)?.get(uin);
    return member && memberName(member);
  }
}
