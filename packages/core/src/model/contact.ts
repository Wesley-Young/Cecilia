import {
  type Conversation,
  type Friend,
  type FriendCategory,
  friendName,
  type Gender,
  type Group,
  type GroupMember,
  type GroupMsgMask,
  groupMsgMasks,
  groupName,
  type MemberRole,
  memberName,
  type SelfInfo,
} from '@acidify/cecilia-model';

export {
  type Conversation,
  type Friend,
  type FriendCategory,
  friendName,
  type Gender,
  type Group,
  type GroupMember,
  type GroupMsgMask,
  groupMsgMasks,
  groupName,
  type MemberRole,
  memberName,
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

/** One entry in a group's configured member activity level title table. */
export interface GroupLevelName {
  level: number;
  name: string;
}

/** Display mode derived from a group's member level/title visibility flags. */
export type GroupMemberLevelDisplayMode = 'none' | 'level-only' | 'title-only' | 'level-and-title';

/** Whether a group displays member levels and/or titles in message headers, plus its configured level names. */
export interface GroupMemberLevelInfo {
  groupUin: number;
  showLevel: boolean;
  showTitle: boolean;
  displayMode: GroupMemberLevelDisplayMode;
  levelNames: GroupLevelName[];
}

/** Default QQ group activity level names (tiers 1..6) when the server omits or leaves a tier name empty. */
const defaultGroupLevelNames = ['潜水', '冒泡', '吐槽', '活跃', '话唠', '传说'] as const;
const groupLevelTierLowerBounds = [1, 11, 21, 41, 61, 81] as const;
const groupLevelTierUpperBounds = [10, 20, 40, 60, 80, 100] as const;

/**
 * Maps a numeric QQ group member level (`1..100`) to its 1-based activity tier (`1..6`):
 * `1~10 -> 1`, `11~20 -> 2`, `21~40 -> 3`, `41~60 -> 4`, `61~80 -> 5`, `81+ -> 6`.
 * Returns `0` when the level is non-positive or not finite.
 */
export function groupLevelTier(level: number): number {
  if (!Number.isFinite(level) || level <= 0) return 0;
  if (level <= 10) return 1;
  if (level <= 20) return 2;
  if (level <= 40) return 3;
  if (level <= 60) return 4;
  if (level <= 80) return 5;
  return 6;
}

/** Resolves a group member's activity title from the group's configured `levelNames` (with QQ defaults as fallback). */
export function resolveGroupLevelName(level: number, levelNames?: readonly GroupLevelName[]): string {
  const tier = groupLevelTier(level);
  if (tier === 0) return '';
  if (levelNames && levelNames.length > 0) {
    const isZeroBased =
      levelNames.some((entry) => entry.level === 0) &&
      levelNames.every((entry) => entry.level >= 0 && entry.level <= 5);
    const matched = isZeroBased
      ? levelNames.find((entry) => entry.level === tier - 1)
      : (levelNames.find((entry) => entry.level === tier) ??
        levelNames.find((entry) => entry.level === 100 + tier) ??
        levelNames.find((entry) => entry.level === groupLevelTierLowerBounds[tier - 1]) ??
        levelNames.find((entry) => entry.level === groupLevelTierUpperBounds[tier - 1]));
    const custom = matched?.name.trim();
    if (custom) return custom;
  }
  return defaultGroupLevelNames[tier - 1] ?? '';
}

/** One resolved tier entry in a group's 6-tier activity level title table. */
export interface GroupLevelTierEntry {
  tier: number;
  minLevel: number;
  maxLevel: number;
  name: string;
}

/** Resolves all six QQ group activity level tiers (`1~10`, `11~20`, `21~40`, `41~60`, `61~80`, `81~100`). */
export function resolveGroupLevelTiers(levelNames?: readonly GroupLevelName[]): GroupLevelTierEntry[] {
  return groupLevelTierLowerBounds.map((minLevel, index) => ({
    tier: index + 1,
    minLevel,
    maxLevel: groupLevelTierUpperBounds[index] ?? 100,
    name: resolveGroupLevelName(minLevel, levelNames),
  }));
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
