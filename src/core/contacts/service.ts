import { serviceToken } from '@fraqjs/kernel';

import type { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import {
  type Friend,
  friendName,
  type Group,
  type GroupAnnouncement,
  type GroupMember,
  type GroupMsgMask,
  isGroupAssistant,
  isGroupMuted,
  isRobotUin,
  type MemberRole,
  maxMemberTitleBytes,
  memberName,
  robotCategoryId,
  robotCategoryName,
  type UserProfile,
  utf8ByteLength,
} from '#core/model/contact.ts';
import type { RemoteMessage } from '#core/model/message.ts';
import type { FriendNotification, GroupNotificationPage, GroupRequestType } from '#core/model/notification.ts';
import type { Peer } from '#core/model/peer.ts';

/** A member list is fetched again for an unknown member at most this often. */
const memberRefreshInterval = 60_000;

interface MemberFetch {
  at: number;
  done: Promise<void>;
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
  private groups = new Map<number, Group>();
  private members = new Map<number, Map<number, GroupMember>>();
  private memberFetches = new Map<number, MemberFetch>();
  private loaded = false;
  private refreshing: Promise<void> | undefined;
  private readonly ctx: ChatContext;
  private readonly client: ChatClient;

  constructor(ctx: ChatContext, client: ChatClient) {
    this.ctx = ctx;
    this.client = client;
  }

  async refresh(forceUpdate = false) {
    const task = (async () => {
      const [rawFriends, groups] = await Promise.all([
        this.client.getFriends(forceUpdate),
        this.client.getGroups(forceUpdate),
      ]);
      const friends = rawFriends.map((friend) =>
        isRobotUin(friend.uin) ? { ...friend, categoryId: robotCategoryId, category: robotCategoryName } : friend,
      );
      this.friends = new Map(friends.map((friend) => [friend.uin, friend]));
      this.groups = new Map(groups.map((group) => [group.uin, group]));
      this.members = new Map();
      this.memberFetches = new Map();
      this.loaded = true;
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
    this.friends = new Map();
    this.groups = new Map();
    this.members = new Map();
    this.memberFetches = new Map();
    this.loaded = false;
    this.refreshing = undefined;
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

  async listGroups(): Promise<Group[]> {
    await this.ensureLoaded();
    return [...this.groups.values()];
  }

  friend(uin: number): Friend | undefined {
    return this.friends.get(uin);
  }

  group(uin: number): Group | undefined {
    return this.groups.get(uin);
  }

  /** The display name of a conversation, when the contact is known. */
  nameOf(peer: Peer): string | undefined {
    if (peer.scene === 'group') return this.groups.get(peer.uin)?.name;
    const friend = this.friends.get(peer.uin);
    return friend ? friendName(friend) : undefined;
  }

  /** Whether notifications are muted for a conversation, when the contact is known. */
  isMuted(peer: Peer): boolean | undefined {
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
    await this.fetchMembers(group, previous !== undefined);
  }

  private fetchMembers(group: number, forceUpdate: boolean): Promise<void> {
    const entry: MemberFetch = { at: Date.now(), done: Promise.resolve() };
    const done = this.client.getGroupMembers(group, forceUpdate).then(
      (members) => {
        // Ignore a stale fetch if clear(), refresh(), or a newer fetch superseded it.
        if (this.memberFetches.get(group) !== entry) return;
        this.members.set(group, new Map(members.map((member) => [member.uin, member])));
        const currentGroup = this.groups.get(group);
        if (currentGroup && currentGroup.memberCount !== members.length) {
          const nextGroup: Group = { ...currentGroup, memberCount: members.length };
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

  private async refreshFriends() {
    try {
      const rawFriends = await this.client.getFriends(true);
      if (!this.loaded) return;
      const friends = rawFriends.map((friend) =>
        isRobotUin(friend.uin) ? { ...friend, categoryId: robotCategoryId, category: robotCategoryName } : friend,
      );
      this.friends = new Map(friends.map((friend) => [friend.uin, friend]));
      this.ctx.emit('contacts/updated', { friends, groups: [...this.groups.values()] });
    } catch (error) {
      this.ctx.logger.warn('Cannot refresh friends', error);
    }
  }

  private async refreshGroups() {
    try {
      const groups = await this.client.getGroups(true);
      if (!this.loaded) return;
      this.groups = new Map(groups.map((group) => [group.uin, group]));
      this.ctx.emit('contacts/updated', { friends: [...this.friends.values()], groups });
    } catch (error) {
      this.ctx.logger.warn('Cannot refresh groups', error);
    }
  }

  /**
   * Updates a loaded group member from the metadata carried on a live group message, mirroring acidify's cache
   * refresh. Must stay synchronous so ChatStore reads the updated card before saving the message.
   */
  applyMessageSender(message: RemoteMessage) {
    if (message.peer.scene !== 'group') return;
    const group = message.peer.uin;
    const members = this.members.get(group);
    const current = members?.get(message.sender.uin);
    if (!members || !current) return;
    const info = message.senderMember;
    const lastSpokeAt = Math.max(current.lastSpokeAt, message.time);
    const next: GroupMember = info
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
    const next: GroupMember = { ...current, role };
    members.set(uin, next);
    this.ctx.emit('contacts/member', { group, member: next });
  }

  /** Updates a loaded group member's title after a special title grant push. */
  applyGroupTitle(group: number, uin: number, title: string) {
    const members = this.members.get(group);
    const current = members?.get(uin);
    if (!members || !current || current.title === title) return;
    const next: GroupMember = { ...current, title };
    members.set(uin, next);
    this.ctx.emit('contacts/member', { group, member: next });
  }

  /** Updates a friend's do-not-disturb flag after a server push. */
  applyFriendDoNotDisturb(uin: number, doNotDisturb: boolean) {
    const current = this.friends.get(uin);
    if (!current || current.doNotDisturb === doNotDisturb) return;
    const next: Friend = { ...current, doNotDisturb };
    this.friends.set(uin, next);
    this.ctx.emit('contacts/friend', next);
  }

  /** Updates a group's cached name after a group name change push. */
  applyGroupName(group: number, name: string) {
    const current = this.groups.get(group);
    if (!current || current.name === name) return;
    const next: Group = { ...current, name };
    this.groups.set(group, next);
    this.ctx.emit('contacts/group', next);
  }

  /** Updates a group's message mask after a server push. */
  applyGroupMsgMask(group: number, msgMask: GroupMsgMask) {
    const current = this.groups.get(group);
    if (!current || current.msgMask === msgMask) return;
    const next: Group = { ...current, msgMask };
    this.groups.set(group, next);
    this.ctx.emit('contacts/group', next);
  }

  /** Updates a group's member count and reloads its loaded member list after a member joins. */
  async applyGroupMemberIncrease(group: number) {
    const current = this.groups.get(group);
    if (!current) {
      if (this.loaded) await this.refreshGroups();
      return;
    }
    const nextGroup: Group = { ...current, memberCount: current.memberCount + 1 };
    this.groups.set(group, nextGroup);
    this.ctx.emit('contacts/group', nextGroup);
    // acidify has already updated its internal memberCache before emitting GroupMemberIncreaseEvent.
    if (this.memberFetches.has(group)) await this.fetchMembers(group, false);
  }

  /** Removes a leaving member (or the group itself if this account left) and updates the member count. */
  applyGroupMemberDecrease(group: number, uin: number) {
    if (uin === this.client.self?.uin) {
      if (!this.groups.delete(group)) return;
      this.members.delete(group);
      this.memberFetches.delete(group);
      this.ctx.emit('contacts/updated', { friends: [...this.friends.values()], groups: [...this.groups.values()] });
      return;
    }
    const members = this.members.get(group);
    const removed = members?.delete(uin) ?? false;
    if (removed) this.ctx.emit('contacts/member-removed', { group, uin });
    const current = this.groups.get(group);
    if (!current) return;
    const memberCount = members ? members.size : Math.max(0, current.memberCount - 1);
    if (memberCount !== current.memberCount) {
      const nextGroup: Group = { ...current, memberCount };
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
        });
      } else {
        byId.set(item.id, item);
      }
    }
    return [...byId.values(), ...unnamed].sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || b.time - a.time);
  }

  /** Fetched from the server each time; the friend list does not carry it. */
  profile(uin: number): Promise<UserProfile> {
    return this.client.getUserProfile(uin);
  }

  /** Recent friend request notifications, newest first. */
  async friendNotifications(isFiltered = false, limit = 80): Promise<FriendNotification[]> {
    const items = await this.client.getFriendRequests(isFiltered, limit);
    return items.toSorted((a, b) => b.time - a.time);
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
    if (
      accept &&
      categoryId !== undefined &&
      (!Number.isInteger(categoryId) || categoryId < 0 || categoryId > 0x7fffffff)
    ) {
      throw new AppError('bad_request', '无效的好友分组');
    }
    await this.client.setFriendRequest(initiatorUid, accept, isFiltered);
    this.ctx.emit('contacts/friend-notifications', undefined);
    if (!accept) return {};

    const result: HandleFriendRequestResult = {};
    const uin = options?.initiatorUin;
    const remark = options?.remark?.trim() ?? '';
    if (uin !== undefined && uin > 0) {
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

    if (this.loaded) void this.refreshFriends();
    return result;
  }

  /** One page of group notifications starting from `startSequence` (the latest when omitted). */
  groupNotifications(startSequence?: string, isFiltered = false, count = 20): Promise<GroupNotificationPage> {
    return this.client.getGroupNotifications(startSequence, isFiltered, count);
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
  }

  /** Changes a member's group card, here as well as on the server, and announces the change. */
  async setMemberCard(group: number, uin: number, card: string) {
    await this.client.setMemberCard(group, uin, card);
    const members = this.members.get(group);
    const member = members?.get(uin);
    if (members && member) {
      const next: GroupMember = { ...member, card };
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
      const next: GroupMember = { ...member, title };
      members.set(uin, next);
      this.ctx.emit('contacts/member', { group, member: next });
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
