// Canonical pure domain models shared between Cecilia and external plugins.
// Every type here is defined once and re-exported by Cecilia's `src/core/model/*` and `src/account/control.ts`.

export type Scene = 'friend' | 'group';

/** A conversation partner: a friend or a group, identified by its uin. */
export interface Peer {
  scene: Scene;
  uin: number;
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
  senderUin: number;
  /** Summarized one-line message body without any `"sender: "` prefix. */
  body: string;
  /** Present when a group message mentions or replies to the signed-in user, or mentions @all. */
  mention?: AlertMentionKind | undefined;
}

export type AccountLoginState = 'online' | 'offline' | 'logging-in' | 'logged-out';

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
  | { type: 'record'; fileId: string; duration: number }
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
}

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
    };
