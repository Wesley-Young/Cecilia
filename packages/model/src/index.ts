// Canonical pure domain models and zero-dependency helpers shared across Cecilia's packages and processes.
// `@acidify/cecilia-plugin-sdk/model` explicitly allowlist-re-exports the public subset and inlines it at build time.

export type Scene = 'friend' | 'group' | 'dataline';

/** A conversation partner: a friend, a group, or a cross-device dataline peer, identified by its uin/device id. */
export interface Peer {
  scene: Scene;
  uin: number;
}

/** Stable string key for a peer, suitable for maps and React list keys. */
export function peerKey(peer: Peer): string {
  return `${peer.scene}:${peer.uin}`;
}

/** Whether two peers refer to the same conversation target. */
export function samePeer(a: Peer, b: Peer): boolean {
  return a.scene === b.scene && a.uin === b.uin;
}

/** Why a group message triggered a high-priority desktop alert even when the group is muted. */
export type AlertMentionKind = 'at-me' | 'reply-me' | 'at-all';

/** A live incoming message that qualifies for an OS desktop notification. */
export interface MessageAlert {
  peer: Peer;
  seq: number;
  /** Unix time in seconds. */
  time: number;
  /** Display name of the conversation (friend remark/nickname, or group name). */
  conversationName: string;
  /** Display name of the message sender. */
  senderName: string;
  /** Optional friend remark fallback for a group sender without a group card. */
  senderFriendRemark?: string | undefined;
  senderUin: number;
  /** Summarized one-line message body without any `"sender: "` prefix. */
  body: string;
  /** Present when a group message mentions or replies to the signed-in user, or mentions @all. */
  mention?: AlertMentionKind | undefined;
  /** True when the friend conversation is marked as Special Care (特别关心). */
  specialCare?: boolean | undefined;
}

export type AccountLoginState = 'online' | 'offline' | 'logging-in' | 'logged-out';

export interface SelfInfo {
  uin: number;
  nickname: string;
}

export type Gender = 'male' | 'female' | 'unknown';

/** Public user profile for any QQ user (friend or non-friend). Empty strings and 0 mean unset. */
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

/** Supported avatar pixel sizes served by Cecilia's local avatar cache. */
export type AvatarSize = 100 | 640;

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
  /** Whether this friend is marked as Special Care (特别关心). */
  specialCare: boolean;
}

export interface FriendCategory {
  id: number;
  name: string;
  /** Display order reported by the server (ascending). */
  sortId: number;
}

/** Maximum character length for a server friend category name. */
export const maxFriendCategoryNameLength = 48;

/** Outcome summary of replacing the non-robot friend members of one server friend category. */
export interface FriendCategoryMembersResult {
  updated: number;
  failed: number;
}

/** Display label for a server friend category (`0` defaults to `我的好友`). */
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

/** Whether a QQ number belongs to an official QQ robot range (bots cannot be moved between friend categories). */
export function isRobotUin(uin: number): boolean {
  return robotUinRanges.some(([min, max]) => uin >= min && uin <= max);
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
  /** Whether whole-group mute (全员禁言) is currently active. */
  wholeMuted: boolean;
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
  /** Whether this group member is marked as Specially Concerned (特别关注). */
  specialConcerned: boolean;
}

/** High-level account status forwarded to the main process for the tray, Dock badge, and extensions. */
export interface AccountStatus {
  login: AccountLoginState;
  nickname?: string | undefined;
  uin?: number | undefined;
  /** Total unread messages across unmuted conversations. */
  unread: number;
}

export interface Conversation {
  peer: Peer;
  name: string;
  /** One-line preview of the last message, with the sender's name for groups. */
  summary: string;
  /** Optional sender metadata for an incoming group message preview, allowing client-side remark display. */
  summarySender?:
    | {
        uin: number;
        /** Sender name prefix embedded at the start of `summary` (followed by `": "`). */
        name: string;
        /** Whether the sender had an explicit group card when `summary` was built. */
        hasCard: boolean;
      }
    | undefined;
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

/** Aggregate summary of one emoji reaction on a group message. */
export interface MessageReaction {
  /** Protocol reaction code: QQ face `qSid` when `type === 1`, decimal Unicode code point when `type === 2`. */
  code: string;
  /** Protocol reaction type (`1` = QQ system face, `2` = Unicode emoji; numeric to preserve unknown protocol types). */
  type: number;
  count: number;
  /** Whether this account has reacted with this emoji. */
  isAdded: boolean;
  /** Up to 3 known reactor UINs (newest first), learned from live pushes, self toggles, or fetched user lists. */
  sampleUins: number[];
}

export interface Sender {
  uin: number;
  /** Group card, remark or nickname, whichever applies; may be empty when unknown. */
  name: string;
}

export type MessageStatus = 'sending' | 'sent' | 'failed' | 'recalled';

/** Who recalled a message, when known. */
export interface RecallOperator {
  uin: number;
  name: string;
  /** Recalled by this account. */
  self: boolean;
}

/** Whether an image is a normal picture or an animated sticker (`subType = 1` in the protocol). */
export type ImageSubType = 'normal' | 'sticker';

/** The image formats the server accepts. */
export const imageFormats = ['png', 'jpeg', 'gif', 'webp', 'bmp', 'tiff'] as const;
export type ImageFormat = (typeof imageFormats)[number];

/** A received message segment. Plain data only, so it survives structured clone and JSON. */
export type Segment =
  | { type: 'text'; text: string }
  /** `uin` is null for @all. `name` already starts with '@'. */
  | { type: 'mention'; uin: number | null; name: string }
  | { type: 'face'; faceId: number; summary: string; isLarge: boolean }
  | {
      type: 'reply';
      seq: number;
      senderUin: number;
      senderName: string | null;
      time: number;
      segments: Segment[];
    }
  | { type: 'image'; fileId: string; width: number; height: number; summary: string; subType?: ImageSubType }
  | { type: 'record'; fileId: string; duration: number; waveform?: number[] }
  | { type: 'video'; fileId: string; thumbFileId?: string; duration: number; width: number; height: number }
  | { type: 'file'; fileId: string; name: string; size: number; hash: string | null }
  | { type: 'forward'; resId: string; title: string; preview: string[]; summary: string }
  | {
      type: 'market-face';
      url: string;
      summary: string;
      /** Protocol metadata needed to resend (`+1`) a market face; absent on rows stored before it was recorded. */
      emojiId?: string;
      emojiPackageId?: number;
      key?: string;
    }
  | { type: 'light-app'; appName: string; payload: string }
  | { type: 'markdown'; content: string }
  | {
      type: 'nudge';
      senderUin: number;
      senderName: string;
      receiverUin: number;
      receiverName: string;
      senderSelf: boolean;
      receiverSelf: boolean;
      action: string;
      suffix: string;
      actionImgUrl: string;
    }
  | {
      type: 'group-member-increase';
      userUin: number;
      userName: string;
      userSelf: boolean;
      /** Inviter's QQ uin when the member joined via an invitation; null for direct or approved joins. */
      invitorUin: number | null;
      invitorName: string;
      invitorSelf: boolean;
    }
  | {
      type: 'group-mute';
      userUin: number;
      userName: string;
      userSelf: boolean;
      /** 0 when unknown. */
      operatorUin: number;
      operatorName: string;
      operatorSelf: boolean;
      /** Mute duration in seconds; 0 means unmuted. */
      duration: number;
    }
  | {
      type: 'group-whole-mute';
      /** 0 when unknown. */
      operatorUin: number;
      operatorName: string;
      operatorSelf: boolean;
      isMute: boolean;
    }
  | {
      type: 'group-essence';
      /** Server seq of the affected message. */
      seq: number;
      /** 0 when unknown. */
      operatorUin: number;
      operatorName: string;
      operatorSelf: boolean;
      /** Sender of the affected message when known locally; null when unavailable. */
      senderUin: number | null;
      senderName: string;
      senderSelf: boolean;
      /** True when added to essence; false when removed. */
      isSet: boolean;
    }
  /** A segment this version does not understand yet; `summary` is what to show. */
  | { type: 'unknown'; summary: string };

export type SegmentType = Segment['type'];
export type VideoSegment = Extract<Segment, { type: 'video' }>;
export type MarketFaceSegment = Extract<Segment, { type: 'market-face' }>;
export type NudgeSegment = Extract<Segment, { type: 'nudge' }>;
export type GroupMemberIncreaseSegment = Extract<Segment, { type: 'group-member-increase' }>;
export type GroupMuteSegment = Extract<Segment, { type: 'group-mute' }>;
export type GroupWholeMuteSegment = Extract<Segment, { type: 'group-whole-mute' }>;
export type GroupEssenceSegment = Extract<Segment, { type: 'group-essence' }>;
export type NoticeSegment =
  | NudgeSegment
  | GroupMemberIncreaseSegment
  | GroupMuteSegment
  | GroupWholeMuteSegment
  | GroupEssenceSegment;

/** Confirmation dialog shown before executing a QQ bot inline keyboard button action. */
export interface InlineKeyboardModal {
  content: string;
  confirmText: string;
  cancelText: string;
}

/** Permission scope controlling which users may click a QQ bot inline keyboard button. */
export interface InlineKeyboardPermission {
  /** `0` = specified users, `1` = group/channel managers, `2` = everyone, `3` = specified guild roles. */
  type: number;
  specifyRoleIds: string[];
  specifyUserIds: string[];
}

/** Action payload triggered when a QQ bot inline keyboard button is clicked. */
export interface InlineKeyboardAction {
  /** `0` = jump link, `1` = server callback, `2` = bot command / input. */
  type: number;
  data: string;
  unsupportTips: string;
  permission: InlineKeyboardPermission;
  isReply: boolean;
  enter: boolean;
  /** `1` = invoke media/image picker on command buttons. */
  anchor: number;
  clickLimit: number;
  modal: InlineKeyboardModal | null;
}

/** One interactive button inside a QQ bot inline keyboard row. */
export interface InlineKeyboardButton {
  id: string;
  label: string;
  visitedLabel: string;
  /** `0` = grey outline, `1` = blue outline, `3` = red outline/text, `4` = blue filled. */
  style: number;
  action: InlineKeyboardAction;
}

/** One horizontal row of inline keyboard buttons. */
export interface InlineKeyboardRow {
  buttons: InlineKeyboardButton[];
}

/** Interactive button grid attached below a QQ bot message. */
export interface InlineKeyboard {
  /** Bot application ID encoded as a decimal string (uint64 in the protocol). */
  botAppId: string;
  rows: InlineKeyboardRow[];
}

/** Server response returned after invoking a callback-type inline keyboard button (`0x112e_1`). */
export interface InlineKeyboardClickResult {
  /** `0` indicates success; non-zero indicates an error or rejection from the bot/server. */
  status: number;
  promptText: string;
  promptType: number;
  promptIcon: number;
}

/** One-line summary of an inline keyboard when a message carries no visible body segments. */
export function summarizeInlineKeyboard(keyboard: InlineKeyboard): string {
  const labels: string[] = [];
  for (const row of keyboard.rows) {
    for (const button of row.buttons) {
      const text = button.label.trim();
      if (text) labels.push(text);
      if (labels.length >= 3) break;
    }
    if (labels.length >= 3) break;
  }
  return labels.length > 0 ? `[按钮] ${labels.join(' / ')}` : '[交互按钮]';
}

/** A message as the local store keeps it. */
export interface ChatMessage {
  /** Local row id; stable from the moment a message is sent, before the server assigns `seq`. */
  id: number;
  peer: Peer;
  /** Null while sending, or when sending failed. */
  seq: number | null;
  /** Server seq an unsent message is anchored after (0 before any sent message); null once `seq` is assigned. */
  anchorSeq: number | null;
  time: number;
  sender: Sender;
  segments: Segment[];
  status: MessageStatus;
  /** Sent by this account, from this device or another. */
  outgoing: boolean;
  /** Who recalled the message; null when not recalled or unknown (e.g. recalled before this field existed). */
  recalledBy: RecallOperator | null;
  /** Group message emoji reactions in display order; always empty for friend messages. */
  reactions: MessageReaction[];
  /** Optional QQ bot inline keyboard attached below the message bubble. */
  inlineKeyboard?: InlineKeyboard | undefined;
}

/** One message inside a forwarded bundle, as returned by the server. */
export interface ForwardedMessage {
  seq: number;
  senderName: string;
  avatarUrl: string;
  /** Unix time in seconds. */
  time: number;
  segments: Segment[];
}

/** One history page returned by `ctx.chat.getMessages`. */
export interface MessagePage {
  messages: ChatMessage[];
  hasMore: boolean;
  nextCursor: number | null;
}

/** Bidirectional message window returned by `ctx.chat.getMessagesAround`. */
export interface MessageAroundPage {
  /** Oldest first. */
  messages: ChatMessage[];
  hasOlder: boolean;
  hasNewer: boolean;
  prevCursor: number | null;
  nextCursor: number | null;
}

/** Filterable message categories in chat history search. */
export const searchMessageTypes = ['all', 'image', 'video', 'file', 'record', 'forward', 'link'] as const;
export type SearchMessageType = (typeof searchMessageTypes)[number];

/** Cursor for keyset pagination over reverse-chronological search hits (`time DESC, id DESC`). */
export interface MessageSearchCursor {
  time: number;
  id: number;
}

/** One message matched by a full-text search query. */
export interface MessageSearchHit {
  id: number;
  peer: Peer;
  seq: number;
  /** Unix time in seconds. */
  time: number;
  sender: Sender;
  outgoing: boolean;
  /** Extracted plain searchable text from the message's segments. */
  text: string;
  /** Visible message segments for rich type previews (images, files, videos, voice, forwards, links). */
  segments: Segment[];
}

/** One page of full-text message search results. */
export interface MessageSearchPage {
  items: MessageSearchHit[];
  nextCursor: MessageSearchCursor | null;
  /** True while background FTS index backfill is still catching up on older local messages. */
  indexing: boolean;
}

/** Options for querying a bidirectional window around a target sequence number. */
export interface MessageAroundOptions {
  cursor?: number | null;
  direction?: 'forward' | 'backward';
}

/** Options for searching local chat history via FTS5. */
export interface MessageSearchOptions {
  query: string;
  peer?: Peer;
  type?: SearchMessageType;
  startTime?: number;
  endTime?: number;
  senderUins?: readonly number[];
  cursor?: MessageSearchCursor | null;
  limit?: number;
}

/** One speaker who has sent local messages in a conversation, for multi-select search filtering. */
export interface MessageSearchSender {
  uin: number;
  name: string;
  /** Searchable aliases (live card/remark/nickname plus stored fallback name) for client-side filtering. */
  searchNames: string[];
  /** Unix time in seconds of the speaker's latest sent local message in this conversation. */
  lastTime: number;
  /** Whether this speaker is the signed-in account. */
  isSelf: boolean;
}

/** One day-bucket window in the user's local timezone for querying message activity. */
export interface SearchDateWindow {
  /** Calendar date key (`YYYY-MM-DD`). */
  date: string;
  /** Inclusive Unix timestamp in seconds (local midnight). */
  startTime: number;
  /** Exclusive Unix timestamp in seconds (next local midnight). */
  endTime: number;
}

/** Options for querying which local day windows contain matching messages in a conversation. */
export interface SearchActiveDatesOptions {
  peer: Peer;
  windows: readonly SearchDateWindow[];
  type?: SearchMessageType;
  senderUins?: readonly number[];
}

/** Local message calendar availability for one conversation across requested day windows. */
export interface SearchActiveDatesResult {
  /** Earliest sent local message Unix timestamp in seconds, or `null` when empty. */
  minTime: number | null;
  /** Latest sent local message Unix timestamp in seconds, or `null` when empty. */
  maxTime: number | null;
  /** Subset of requested `date` keys that contain at least one sent local message. */
  activeDates: string[];
}

/** Default page size for bulk local message scanning. */
export const defaultLocalMessageScanLimit = 200;

/** Hard upper bound on rows returned per bulk local message scan request. */
export const maxLocalMessageScanLimit = 500;

/** Sort direction for scanning locally persisted messages by `(time, id)`. */
export type LocalMessageScanOrder = 'desc' | 'asc';

/** Keyset cursor for scanning locally persisted messages ordered by `(time, id)`. */
export interface LocalMessageScanCursor {
  time: number;
  id: number;
}

/** Structured participant metadata extracted from a stored grey-tip notice segment. */
export type LocalMessageNoticeSummary =
  | { type: 'nudge'; senderUin: number; receiverUin: number }
  | { type: 'group-member-increase'; userUin: number; invitorUin: number | null }
  | { type: 'group-mute'; userUin: number; operatorUin: number; duration: number }
  | { type: 'group-whole-mute'; operatorUin: number; isMute: boolean }
  | { type: 'group-essence'; seq: number; operatorUin: number; senderUin: number | null; isSet: boolean };

/** Compact metadata summary for one locally persisted message, optimized for analytics and bulk indexing. */
export interface LocalMessageSummary {
  id: number;
  peer: Peer;
  seq: number | null;
  /** Unix time in seconds. */
  time: number;
  senderUin: number;
  /** Stored sender display name snapshot (no live contact hydration). */
  senderName: string;
  outgoing: boolean;
  status: MessageStatus;
  /** Deduplicated segment types present in the message. */
  segmentTypes: SegmentType[];
  /** Deduplicated user UINs mentioned via `@` (excluding `@all`). */
  mentionUins: number[];
  /** True when the message contains an `@all` mention. */
  mentionAll: boolean;
  /** Quoted message server seq, or `null` when not a reply. */
  replyToSeq: number | null;
  /** Sender UIN of the quoted message, or `null` when unknown or not a reply. */
  replyToSenderUin: number | null;
  /** Combined visible text character count (excluding quoted reply previews). */
  textLength: number;
  /** Recall operator UIN when `status === 'recalled'` and known, otherwise `null`. */
  recalledByUin: number | null;
  /** Structured notice metadata when the message is a stored grey-tip notice. */
  notice?: LocalMessageNoticeSummary;
  /** Stored group emoji reactions when requested via `includeReactions: true`. */
  reactions?: MessageReaction[];
}

/** One page returned by `ctx.chat.scanLocalMessages`. */
export interface LocalMessageScanPage {
  items: LocalMessageSummary[];
  nextCursor: LocalMessageScanCursor | null;
}

/** Options for bulk read-only scanning of locally persisted messages without triggering server history fetches. */
export interface LocalMessageScanOptions {
  peer?: Peer;
  /** Inclusive Unix timestamp in seconds. */
  startTime?: number;
  /** Exclusive Unix timestamp in seconds. */
  endTime?: number;
  senderUins?: readonly number[];
  /** Include recalled messages (`status === 'recalled'`). Defaults to `false`. */
  includeRecalled?: boolean;
  /** Include locally stored grey-tip notices (`seq === null`, `status === 'sent'`). Defaults to `false`. */
  includeNotices?: boolean;
  /** Hydrate stored group emoji reactions from the local reaction table. Defaults to `false`. */
  includeReactions?: boolean;
  /** Sort direction by `(time, id)`. Defaults to `'desc'` (newest first). */
  order?: LocalMessageScanOrder;
  cursor?: LocalMessageScanCursor | null;
  /** Page size (`1..500`, defaults to `200`). */
  limit?: number;
}

/** Options for counting locally persisted messages without triggering server history fetches. */
export interface LocalMessageCountOptions {
  peer?: Peer;
  /** Restrict count to one conversation scene (`friend`, `group`, or `dataline`). */
  scene?: Scene;
  /** Inclusive Unix timestamp in seconds. */
  startTime?: number;
  /** Exclusive Unix timestamp in seconds. */
  endTime?: number;
  senderUins?: readonly number[];
  /** Include recalled messages (`status === 'recalled'`). Defaults to `false`. */
  includeRecalled?: boolean;
  /** Include locally stored grey-tip notices (`seq === null`, `status === 'sent'`). Defaults to `false`. */
  includeNotices?: boolean;
}

/** Options for counting locally persisted messages grouped by conversation peer. */
export interface LocalMessagePeerCountOptions {
  /** Restrict grouped counts to one conversation scene (`friend`, `group`, or `dataline`). */
  scene?: Scene;
  /** Inclusive Unix timestamp in seconds. */
  startTime?: number;
  /** Exclusive Unix timestamp in seconds. */
  endTime?: number;
  senderUins?: readonly number[];
  /** Include recalled messages (`status === 'recalled'`). Defaults to `false`. */
  includeRecalled?: boolean;
  /** Include locally stored grey-tip notices (`seq === null`, `status === 'sent'`). Defaults to `false`. */
  includeNotices?: boolean;
}

/** One peer's locally persisted message count returned by `ctx.chat.countLocalMessagesByPeer`. */
export interface LocalMessagePeerCount {
  peer: Peer;
  count: number;
}

/** Media segment kinds whose temporary download URL can be resolved via `ctx.media.resolveUrl`. */
export type ResolvableMediaSegment = Extract<Segment, { type: 'image' | 'video' | 'record' | 'file' }>;

/** One sendable content segment accepted by Cecilia's composer and `messages.send` RPC. */
export type OutgoingContentSegment =
  | { type: 'text'; text: string }
  /** `uin` is null for @all. `name` is without the '@', which the server adds. */
  | { type: 'mention'; uin: number | null; name: string }
  | { type: 'face'; faceId: number; isLarge?: boolean }
  | {
      type: 'image';
      data: Uint8Array;
      format: ImageFormat;
      width: number;
      height: number;
      subType?: ImageSubType;
      summary?: string;
    }
  | {
      type: 'market-face';
      emojiId: string;
      emojiPackageId: number;
      key: string;
      summary?: string;
    }
  | {
      type: 'record';
      data: Uint8Array;
      /** Voice duration in whole seconds (`>= 1`). */
      duration: number;
      /** Optional waveform amplitudes (`0..255` per sample). */
      waveform?: number[];
    };

/** The largest voice record that can be sent or re-uploaded, in bytes. */
export const maxRecordSize = 10 * 1024 * 1024;

/** Maximum number of waveform amplitude samples carried by a voice record segment. */
export const maxRecordWaveformSamples = 512;

/** Maximum recorded voice duration supported by the composer, in seconds. */
export const maxRecordDuration = 60;

/** Maximum length of a custom summary attached to an outgoing image. */
export const maxImageSummaryLength = 100;

/** Maximum combined text length allowed in one outgoing message. */
export const maxMessageTextLength = 5000;

const deletedPlaceholderText = '[已删除]';

function isNoticeSegment(segment: Segment) {
  switch (segment.type) {
    case 'nudge':
    case 'group-member-increase':
    case 'group-mute':
    case 'group-whole-mute':
    case 'group-essence':
      return true;
    default:
      return false;
  }
}

function hasMarketFaceSendMetadata(segment: MarketFaceSegment) {
  return (
    typeof segment.emojiId === 'string' &&
    segment.emojiId.length > 0 &&
    typeof segment.emojiPackageId === 'number' &&
    Number.isInteger(segment.emojiPackageId) &&
    segment.emojiPackageId > 0 &&
    typeof segment.key === 'string' &&
    segment.key.length > 0
  );
}

/**
 * Whether every segment in a message can be repeated via `+1` (an optional reply quote plus text, mentions, normal and
 * super faces, images, and market faces with protocol metadata — excluding media/card segments) and carries non-empty
 * sendable content.
 */
export function isRepeatableSegments(segments: readonly Segment[]): boolean {
  if (segments.length === 0) return false;
  let textLength = 0;
  let hasContent = false;
  let hasReply = false;
  for (const segment of segments) {
    switch (segment.type) {
      case 'reply':
        if (hasReply || !Number.isInteger(segment.seq) || segment.seq <= 0) return false;
        hasReply = true;
        break;
      case 'text':
        textLength += segment.text.length;
        if (segment.text.trim()) hasContent = true;
        break;
      case 'mention':
      case 'face':
      case 'image':
        hasContent = true;
        break;
      case 'market-face':
        if (!hasMarketFaceSendMetadata(segment)) return false;
        hasContent = true;
        break;
      default:
        return false;
    }
  }
  return hasContent && textLength <= maxMessageTextLength;
}

/** Whether a chat message can be repeated (`+1`) in a group chat. */
export function isRepeatableMessage(message: ChatMessage): boolean {
  const isDeleted =
    message.sender.uin === 0 &&
    message.segments.length === 1 &&
    message.segments[0]?.type === 'text' &&
    message.segments[0].text === deletedPlaceholderText;
  const isNotice =
    message.segments.length === 1 && message.segments[0] !== undefined && isNoticeSegment(message.segments[0]);
  const hasContent =
    message.status === 'sent'
      ? !isDeleted && !isNotice
      : message.status === 'recalled'
        ? message.sender.uin > 0 && message.segments.length > 0 && !isDeleted && !isNotice
        : false;
  return hasContent && isRepeatableSegments(message.segments);
}

/** Preferred display name for a friend: remark, then nickname, then UIN. */
export function friendName(friend: Pick<Friend, 'remark' | 'nickname' | 'uin'>): string {
  return friend.remark || friend.nickname || String(friend.uin);
}

/** Preferred display name for a group: the signed-in user's remark when set, otherwise the group's name or UIN. */
export function groupName(group: Pick<Group, 'name' | 'remark' | 'uin'>): string {
  return group.remark || group.name || String(group.uin);
}

/** Preferred display name for a group member: group card, optional friend remark, then nickname, then UIN. */
export function memberName(member: Pick<GroupMember, 'card' | 'nickname' | 'uin'>, friendRemark?: string): string {
  return member.card || friendRemark || member.nickname || String(member.uin);
}

/** One selectable normal QQ system face entry (filtered for active picker visibility). */
export interface SystemFaceItem {
  readonly faceId: number;
  readonly label: string;
  readonly summary: string;
  readonly aliases: readonly string[];
}

/** One favorited custom face (sticker) entry for an account. */
export interface CustomFace {
  url: string;
  resId: string;
  md5: string;
  /** Personal remark / description assigned to this favorite sticker, or `""` when unset. */
  desc: string;
  isMarketFace: boolean;
  emojiPackageId: number | null;
  emojiId: string | null;
  /** Official market face name resolved from its package metadata when `isMarketFace` is true. */
  marketName?: string;
}

/** Locally cached image asset for one favorited custom face (sticker). */
export interface CustomFaceAsset {
  /** URL path served by the app protocol (`/custom-faces/<profileId>/<hash>.<ext>`). */
  src: string;
  format: ImageFormat;
}

/** One sticker inside an owned QQ market face package. */
export interface MarketFace {
  emojiPackageId: number;
  emojiId: string;
  name: string;
  key: string;
  width: number;
  height: number;
  isApng: boolean;
  /** Full-size sticker image URL (`raw300.gif`). */
  url: string;
}

/** Static PNG preview URL for a market face (`200x200.png`), falling back to the original URL when non-standard. */
export function marketFacePreviewUrl(url: string): string {
  return url.endsWith('/raw300.gif') ? `${url.slice(0, -'/raw300.gif'.length)}/200x200.png` : url;
}

/** A piece of plain text or a detected http(s) link inside a message segment. */
export type TextPart = { type: 'text'; text: string } | { type: 'link'; text: string; href: string };

const textLinkPattern = /(?<![A-Za-z])https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi;
const textLinkTrailingPunctuation = /[.,;:!?]$/;
const textLinkValidHostname = /^(?:\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)$/i;

function countChar(text: string, target: string) {
  let count = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === target) count++;
  }
  return count;
}

function trimTrailingLinkDelimiters(raw: string) {
  let value = raw;
  while (value.length > 0) {
    if (textLinkTrailingPunctuation.test(value)) {
      value = value.slice(0, -1);
      continue;
    }
    if (value.endsWith(')') && countChar(value, ')') > countChar(value, '(')) {
      value = value.slice(0, -1);
      continue;
    }
    if (value.endsWith(']') && countChar(value, ']') > countChar(value, '[')) {
      value = value.slice(0, -1);
      continue;
    }
    if (value.endsWith("'") && countChar(value, "'") % 2 === 1) {
      value = value.slice(0, -1);
      continue;
    }
    break;
  }
  return value;
}

function parseHttpUrl(candidate: string) {
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
  if (!textLinkValidHostname.test(parsed.hostname)) return undefined;
  return parsed.href;
}

/** Splits message text into plain-text runs and valid http(s) links, preserving the original string losslessly. */
export function splitTextLinks(text: string): TextPart[] {
  if (!text) return [];
  const parts: TextPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(textLinkPattern)) {
    const start = match.index;
    const candidate = trimTrailingLinkDelimiters(match[0]);
    const href = parseHttpUrl(candidate);
    if (!href) continue;
    if (start > cursor) parts.push({ type: 'text', text: text.slice(cursor, start) });
    parts.push({ type: 'link', text: candidate, href });
    cursor = start + candidate.length;
  }
  if (cursor === 0) return [{ type: 'text', text }];
  if (cursor < text.length) parts.push({ type: 'text', text: text.slice(cursor) });
  return parts;
}
