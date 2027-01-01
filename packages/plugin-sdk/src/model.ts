// Curated public domain models exposed by `@acidify/cecilia-plugin-sdk/model`.
// Re-exported explicitly by allowlist from `@acidify/cecilia-model` and inlined into `dist/` by tsdown so the
// published SDK remains a single zero-dependency package.

import type { ChatMessage, Conversation, MessageReaction, Peer, SelfInfo } from '@acidify/cecilia-model';

export {
  type AccountLoginState,
  type AccountStatus,
  type AlertMentionKind,
  type AvatarSize,
  type ChatMessage,
  type Conversation,
  type CustomFace,
  type CustomFaceAsset,
  defaultLocalMessageScanLimit,
  type ForwardedMessage,
  type Friend,
  type FriendCategory,
  type FriendCategoryMembersResult,
  friendCategoryLabel,
  friendName,
  type Gender,
  type Group,
  type GroupCategoriesState,
  type GroupCategory,
  type GroupEssenceSegment,
  type GroupMember,
  type GroupMemberIncreaseSegment,
  type GroupMsgMask,
  type GroupMuteSegment,
  type GroupWholeMuteSegment,
  groupMsgMasks,
  groupName,
  type ImageFormat,
  type ImageSubType,
  imageFormats,
  isRepeatableMessage,
  isRepeatableSegments,
  isRobotUin,
  type LocalMessageNoticeSummary,
  type LocalMessageScanCursor,
  type LocalMessageScanOptions,
  type LocalMessageScanOrder,
  type LocalMessageScanPage,
  type LocalMessageSummary,
  type MarketFace,
  type MarketFaceSegment,
  type MemberRole,
  type MessageAlert,
  type MessageAroundOptions,
  type MessageAroundPage,
  type MessagePage,
  type MessageReaction,
  type MessageSearchCursor,
  type MessageSearchHit,
  type MessageSearchOptions,
  type MessageSearchPage,
  type MessageSearchSender,
  type MessageStatus,
  marketFacePreviewUrl,
  maxFriendCategoryNameLength,
  maxGroupCategories,
  maxGroupCategoryNameLength,
  maxImageSummaryLength,
  maxLocalMessageScanLimit,
  maxMessageTextLength,
  maxRecordDuration,
  maxRecordSize,
  memberName,
  type NoticeSegment,
  type NudgeSegment,
  type OutgoingContentSegment,
  type Peer,
  peerKey,
  type RecallOperator,
  type ResolvableMediaSegment,
  type Scene,
  type SearchActiveDatesOptions,
  type SearchActiveDatesResult,
  type SearchDateWindow,
  type SearchMessageType,
  type Segment,
  type SegmentType,
  type SelfInfo,
  type Sender,
  type SystemFaceItem,
  samePeer,
  searchMessageTypes,
  sortFriendCategories,
  sortGroupCategories,
  splitTextLinks,
  type TextPart,
  type UserProfile,
  type VideoSegment,
} from '@acidify/cecilia-model';

/** Fine-grained login lifecycle state reported to renderer extensions. */
export type ExtensionLoginStateKind =
  | 'idle'
  | 'unconfigured'
  | 'logging-in'
  | 'qrcode'
  | 'online'
  | 'offline'
  | 'failed';

/** Lightweight summary of the active saved account profile (available even before online login completes). */
export interface ExtensionAccountProfileSummary {
  readonly id: string;
  readonly uin: number | null;
  readonly nickname: string;
}

/** Current signed-in account state visible to extensions in both main and renderer processes. */
export interface ExtensionAccountSnapshot {
  readonly online: boolean;
  readonly self: SelfInfo | null;
  /** Active account profile directory id (e.g. `uin-123456` or `mock`), when known. */
  readonly profileId?: string | null;
  /** Fine-grained login lifecycle state when available in the renderer. */
  readonly loginState?: ExtensionLoginStateKind;
  /** Saved active profile metadata when known in the renderer. */
  readonly profile?: ExtensionAccountProfileSummary | null;
}

/** Live domain events dispatched to extensions from the active account session. */
export interface ExtensionDomainEventMap {
  'message:received': { peer: Peer; message: ChatMessage };
  'message:sent': { peer: Peer; message: ChatMessage };
  'message:recalled': { peer: Peer; message: ChatMessage };
  'message:reaction': { peer: Peer; seq: number; reactions: readonly MessageReaction[] };
  'conversation:updated': { conversation: Conversation };
  'conversation:deleted': { peer: Peer };
  'account:changed': ExtensionAccountSnapshot;
}

/** Media targets whose bounded binary content can be read via `ctx.media.read`. */
export type ReadableMediaTarget =
  | { type: 'image'; fileId: string }
  | { type: 'market-face'; url: string }
  | { type: 'url'; url: string; summary?: string };

/** Optional controls for reading bounded binary media via `ctx.media.read`. */
export interface MediaReadOptions {
  /** Optional upper bound in bytes (clamped to the host ceiling). */
  maxBytes?: number;
  signal?: AbortSignal;
}

/** Binary media payload returned by `ctx.media.read`. */
export interface MediaReadResult {
  readonly data: Uint8Array;
  readonly mimeType: string;
  readonly fileName?: string;
}

export type ExtensionDomainEventName = keyof ExtensionDomainEventMap;
