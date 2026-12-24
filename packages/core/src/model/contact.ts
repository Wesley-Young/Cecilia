import {
  type Conversation,
  type Friend,
  type FriendCategory,
  type Gender,
  type Group,
  type GroupMember,
  type GroupMsgMask,
  groupMsgMasks,
  type MemberRole,
  type SelfInfo,
} from '@acidify/cecilia-plugin-sdk/model';

export {
  type Conversation,
  type Friend,
  type FriendCategory,
  type Gender,
  type Group,
  type GroupMember,
  type GroupMsgMask,
  groupMsgMasks,
  type MemberRole,
  type SelfInfo,
};

/** One published announcement in a group. */
export interface GroupAnnouncement {
  id: string;
  senderUin: number;
  /** Unix time in seconds; 0 when unknown. */
  time: number;
  content: string;
  imageUrl: string | null;
  isPinned: boolean;
  confirmRequired: boolean;
  showToNewMember: boolean;
}

/** What anyone's public profile says, friend or not. Empty strings and 0 stand for what is not filled in. */
export interface UserProfile {
  uin: number;
  nickname: string;
  bio: string;
  gender: Gender;
  age: number;
  qid: string;
  level: number;
  country: string;
  city: string;
}

export function isGroupMuted(group: Pick<Group, 'msgMask'>): boolean {
  return group.msgMask !== 'notify';
}

export function isGroupAssistant(group: Pick<Group, 'msgMask'>): boolean {
  return group.msgMask === 'assistant';
}

export function isGroupShielded(group: Pick<Group, 'msgMask'>): boolean {
  return group.msgMask === 'shield';
}

/** Pinned conversations stay in the folder and sort first, as in QQ. */
export function isFoldedInAssistant(conversation: Pick<Conversation, 'assistant'>): boolean {
  return conversation.assistant;
}

/** Pinned conversations stay in the folder and sort first. */
export function isFoldedInShielded(conversation: Pick<Conversation, 'shielded'>): boolean {
  return Boolean(conversation.shielded);
}

export function friendName(friend: Friend): string {
  return friend.remark || friend.nickname || String(friend.uin);
}

/** The name to show for a group: the user's remark when there is one, the group's own name otherwise. */
export function groupName(group: Pick<Group, 'name' | 'remark' | 'uin'>): string {
  return group.remark || group.name || String(group.uin);
}

export function memberName(member: GroupMember): string {
  return member.card || member.nickname || String(member.uin);
}

/** Maximum UTF-8 byte length of a QQ group special title (enforced by QQ / acidify). */
export const maxMemberTitleBytes = 18;

/** Minimum non-zero group member mute duration in seconds (1 minute). */
export const minMemberMuteSeconds = 60;
/** Maximum group member mute duration in seconds (30 days). */
export const maxMemberMuteSeconds = 30 * 86_400;

/** Whether `duration` (seconds) is a valid mute duration: `0` to unmute, or 1 minute to 30 days. */
export function isValidMuteDuration(duration: number): boolean {
  return (
    Number.isInteger(duration) &&
    (duration === 0 || (duration >= minMemberMuteSeconds && duration <= maxMemberMuteSeconds))
  );
}

/** Whether the member is currently muted at `nowSeconds` (defaults to current Unix time in seconds). */
export function isMemberMuted(
  member: Pick<GroupMember, 'mutedUntil'> | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  return (member?.mutedUntil ?? 0) > nowSeconds;
}

/** The owner can mute or unmute admins and ordinary members; an admin can only mute or unmute ordinary members. */
export function canMuteMember(
  me: Pick<GroupMember, 'uin' | 'role'> | undefined,
  target: Pick<GroupMember, 'uin' | 'role'> | undefined,
): boolean {
  if (!me || !target || me.uin === target.uin) return false;
  if (me.role === 'owner') return target.role !== 'owner';
  if (me.role === 'admin') return target.role === 'member';
  return false;
}

const utf8Encoder = new TextEncoder();

/** UTF-8 byte length of a string, used for QQ protocol limits such as group special titles. */
export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).length;
}

/** Synthetic category id outside 32-bit integer range so it never collides with server category ids. */
export const robotCategoryId = 0x1_0000_0000;
export const robotCategoryName = '机器人';

/** Maximum server friend category ID accepted by QQ (signed 32-bit integer). */
export const maxServerCategoryId = 0x7fffffff;

export function isServerCategoryId(id: number): boolean {
  return Number.isInteger(id) && id >= 0 && id <= maxServerCategoryId;
}

/** Maximum character length for a server friend category name. */
export const maxFriendCategoryNameLength = 48;

export interface FriendCategoryOption {
  id: number;
  name: string;
}

export function friendCategoryLabel(id: number, name: string): string {
  return name || (id === 0 ? '我的好友' : `分组 ${id}`);
}

/** Sorts friend categories in server display order (`sortId` ascending, then `id` ascending). */
export function sortFriendCategories(categories: readonly FriendCategory[]): FriendCategory[] {
  return categories.toSorted((a, b) => a.sortId - b.sortId || a.id - b.id);
}

/** Maximum character length for a local group category name. */
export const maxGroupCategoryNameLength = 48;

/** Maximum number of local group categories per profile. */
export const maxGroupCategories = 100;

/** One user-defined local category for organizing group chats. */
export interface GroupCategory {
  /** Stable UUID identifier so categories can be synced across devices without ID collisions. */
  id: string;
  name: string;
  /** Display order (ascending, 0-based). */
  sortId: number;
}

/** Snapshot of local group categories and group-to-category assignments for the active profile. */
export interface GroupCategoriesState {
  categories: GroupCategory[];
  /** Mapping from decimal group UIN string (`String(group.uin)`) to `GroupCategory.id`. */
  assignments: Record<string, string>;
}

/** Sorts local group categories in display order (`sortId` ascending, then `id` ascending). */
export function sortGroupCategories(categories: readonly GroupCategory[]): GroupCategory[] {
  return categories.toSorted((a, b) => a.sortId - b.sortId || a.id.localeCompare(b.id));
}

/** Official QQ robot UIN ranges (`minUin`..`maxUin`, inclusive). */
const robotUinRanges: readonly (readonly [number, number])[] = [
  [66_600_000, 66_600_000],
  [2_854_196_301, 2_854_216_399],
  [3_328_144_510, 3_328_144_510],
  [3_889_000_000, 3_889_999_999],
  [4_010_000_000, 4_019_999_999],
];

export function isRobotUin(uin: number): boolean {
  return robotUinRanges.some(([min, max]) => uin >= min && uin <= max);
}
