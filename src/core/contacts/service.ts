import { serviceToken } from '@fraqjs/kernel';

import type { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import {
  type Friend,
  friendName,
  type Group,
  type GroupMember,
  isRobotUin,
  memberName,
  robotCategoryId,
  robotCategoryName,
  type UserProfile,
} from '#core/model/contact.ts';
import type { Peer } from '#core/model/peer.ts';

/** A member list is fetched again for an unknown member at most this often. */
const memberRefreshInterval = 60_000;

interface MemberFetch {
  at: number;
  done: Promise<void>;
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
    const done = this.client.getGroupMembers(group, previous !== undefined).then(
      (members) => {
        this.members.set(group, new Map(members.map((member) => [member.uin, member])));
        this.ctx.emit('contacts/members', { group });
      },
      (error) => this.ctx.logger.warn(`Cannot fetch members of group ${group}`, error),
    );
    this.memberFetches.set(group, { at: Date.now(), done });
    await done;
  }

  /** A group's members, fetched if they have not been yet. */
  async membersOf(group: number): Promise<GroupMember[]> {
    await this.loadMembers(group);
    const members = this.members.get(group);
    if (!members) throw new AppError('bad_gateway', '无法获取群成员');
    return [...members.values()];
  }

  /** Fetched from the server each time; the friend list does not carry it. */
  profile(uin: number): Promise<UserProfile> {
    return this.client.getUserProfile(uin);
  }

  /** Changes a member's group card, here as well as on the server, and announces the member list as changed. */
  async setMemberCard(group: number, uin: number, card: string) {
    await this.client.setMemberCard(group, uin, card);
    const members = this.members.get(group);
    const member = members?.get(uin);
    if (members && member) members.set(uin, { ...member, card });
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
