import type { Peer } from './peer.ts';

export type Gender = 'male' | 'female' | 'unknown';

export interface Friend {
  uin: number;
  nickname: string;
  remark: string;
  /** The friend's signature; empty when not set. */
  bio: string;
  /** The friend's QID; empty when not set. */
  qid: string;
  /** 0 when hidden. */
  age: number;
  gender: Gender;
  /** The friend group (分组) this friend is filed under. */
  categoryId: number;
  category: string;
  /** Whether message notifications are muted for this friend. */
  doNotDisturb: boolean;
}

/** In the order a menu offers them. */
export const groupMsgMasks = ['notify', 'receive', 'assistant', 'shield'] as const;
/** How a group's messages reach this account: notified, received silently, folded into the assistant, or dropped. */
export type GroupMsgMask = (typeof groupMsgMasks)[number];

export interface Group {
  uin: number;
  name: string;
  /** The signed-in user's own remark for this group; empty when not set. */
  remark: string;
  memberCount: number;
  capacity: number;
  /** Unix time in seconds; 0 when unknown. */
  createdAt: number;
  description: string;
  /** The start of the latest announcement; empty when there is none. */
  announcement: string;
  msgMask: GroupMsgMask;
}

export type MemberRole = 'owner' | 'admin' | 'member';

export interface GroupMember {
  uin: number;
  nickname: string;
  /** The member's name in this group; empty when not set. */
  card: string;
  /** The title the owner gave this member; empty when not set. */
  title: string;
  level: number;
  role: MemberRole;
  /** Unix time in seconds. */
  joinedAt: number;
  /** Unix time in seconds. */
  lastSpokeAt: number;
  /** Unix time in seconds when the member's mute expires; 0 when not muted. */
  mutedUntil: number;
}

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

/** What a user's profile adds to the friend list; fetched each time it is shown. */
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

export interface SelfInfo {
  uin: number;
  nickname: string;
}

export interface Conversation {
  peer: Peer;
  name: string;
  /** One-line preview of the last message, with the sender's name for groups. */
  summary: string;
  /** Unix time in seconds of the last message; 0 when there is none yet. */
  time: number;
  unread: number;
  pinned: boolean;
  muted: boolean;
  /** Whether this group is set to fold into the group assistant (`msgMask === 'assistant'`). */
  assistant: boolean;
  /** Whether this group is set to shield messages (`msgMask === 'shield'`). */
  shielded: boolean;
  /** Seq of the latest unread message mentioning the signed-in user; 0 when none. */
  atMeSeq: number;
  /** Seq of the latest unread message replying to the signed-in user; 0 when none. */
  replyMeSeq: number;
  /** Seq of the latest unread message mentioning everyone (@all); 0 when none. */
  atAllSeq: number;
  /** Seq of the oldest unread message; 0 when none or unknown. */
  firstUnreadSeq?: number;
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

export interface FriendCategoryOption {
  id: number;
  name: string;
}

export function friendCategoryLabel(id: number, name: string): string {
  return name || (id === 0 ? '未分组' : `分组 ${id}`);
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
