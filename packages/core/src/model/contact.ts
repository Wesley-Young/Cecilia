import {
  type Conversation,
  type Friend,
  type FriendCategory,
  type FriendCategoryMembersResult,
  friendCategoryLabel,
  friendName,
  type Gender,
  type Group,
  type GroupCategoriesState,
  type GroupCategory,
  type GroupMember,
  type GroupMsgMask,
  groupMsgMasks,
  groupName,
  isRobotUin,
  type MemberRole,
  maxFriendCategoryNameLength,
  maxGroupCategories,
  maxGroupCategoryNameLength,
  memberName,
  type SelfInfo,
  sortFriendCategories,
  sortGroupCategories,
  type UserProfile,
} from '@acidify/cecilia-model';

import type { ImageFormat } from './segment.ts';

export {
  type Conversation,
  type Friend,
  type FriendCategory,
  type FriendCategoryMembersResult,
  friendCategoryLabel,
  friendName,
  type Gender,
  type Group,
  type GroupCategoriesState,
  type GroupCategory,
  type GroupMember,
  type GroupMsgMask,
  groupMsgMasks,
  groupName,
  isRobotUin,
  type MemberRole,
  maxFriendCategoryNameLength,
  maxGroupCategories,
  maxGroupCategoryNameLength,
  memberName,
  type SelfInfo,
  sortFriendCategories,
  sortGroupCategories,
  type UserProfile,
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
  showEditCard: boolean;
  showTipWindow: boolean;
}

/** Maximum character length of a group announcement body. */
export const maxGroupAnnouncementLength = 5000;

/** Resolved image payload passed to `ChatClient.sendGroupAnnouncement`. */
export type GroupAnnouncementImageInput =
  | { kind: 'bytes'; data: Uint8Array; format: ImageFormat }
  | { kind: 'url'; url: string };

/** Fully normalized payload sent to `ChatClient.sendGroupAnnouncement`. */
export interface SendGroupAnnouncementInput {
  content: string;
  image?: GroupAnnouncementImageInput;
  isPinned: boolean;
  confirmRequired: boolean;
  showTipWindow: boolean;
  showEditCard: boolean;
}

/** Uploaded image bytes for creating or editing a group announcement. */
export interface GroupAnnouncementImageUpload {
  data: Uint8Array;
  format?: ImageFormat;
}

/** Options accepted when creating a new group announcement. */
export interface CreateGroupAnnouncementInput {
  content: string;
  image?: GroupAnnouncementImageUpload;
  isPinned?: boolean;
  confirmRequired?: boolean;
  showTipWindow?: boolean;
  showEditCard?: boolean;
}

/** Image instruction when editing (delete + recreate) a group announcement. */
export type EditGroupAnnouncementImageInput =
  | { kind: 'keep' }
  | { kind: 'none' }
  | { kind: 'upload'; data: Uint8Array; format?: ImageFormat };

/** Options accepted when editing (deleting and re-publishing) an existing group announcement. */
export interface EditGroupAnnouncementInput {
  content: string;
  image: EditGroupAnnouncementImageInput;
  isPinned?: boolean;
  confirmRequired?: boolean;
  showTipWindow?: boolean;
  showEditCard?: boolean;
}

/** Outcome of editing a group announcement via delete-then-publish. */
export type EditGroupAnnouncementResult =
  | { status: 'published'; id: string }
  | { status: 'deleted-only'; error: string };

/** Only the group owner and admins can create, edit, or delete group announcements. */
export function canManageGroupAnnouncements(me: Pick<GroupMember, 'role'> | undefined): boolean {
  return me?.role === 'owner' || me?.role === 'admin';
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

export interface FriendCategoryOption {
  id: number;
  name: string;
}
