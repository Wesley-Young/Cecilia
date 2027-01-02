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
  type InlineKeyboard,
  type InlineKeyboardAction,
  type InlineKeyboardButton,
  type InlineKeyboardClickResult,
  type InlineKeyboardModal,
  type InlineKeyboardPermission,
  type InlineKeyboardRow,
  imageFormats,
  isRepeatableMessage,
  isRepeatableSegments,
  isRobotUin,
  type LocalMessageCountOptions,
  type LocalMessageNoticeSummary,
  type LocalMessagePeerCount,
  type LocalMessagePeerCountOptions,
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
  maxRecordWaveformSamples,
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
  summarizeInlineKeyboard,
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
  /** Reads a voice message, returning host-cached decoded `audio/wav` audio (including offline archives). */
  | { type: 'record'; fileId: string }
  | { type: 'market-face'; url: string }
  | { type: 'url'; url: string; summary?: string };

/** Supported sample rates (Hz) for Cecilia's host SILK V3 voice encoder and decoder. */
export const voiceCodecSampleRates = [8000, 12000, 16000, 24000, 32000, 44100, 48000] as const;
export type VoiceCodecSampleRate = (typeof voiceCodecSampleRates)[number];

/** Input options for `ctx.media.encodeVoice`: either mono `pcm_s16le` with its sample rate, or a standard RIFF/WAVE file. */
export type VoiceEncodeOptions =
  | { readonly format?: 'pcm'; readonly sampleRate: VoiceCodecSampleRate }
  | { readonly format: 'wav' };

/** Tencent SILK V3 voice payload returned by `ctx.media.encodeVoice`, ready to send as an outgoing `record` segment. */
export interface VoiceEncodeResult {
  readonly data: Uint8Array;
  /** Duration rounded to whole seconds (`>= 1`). */
  readonly duration: number;
  /** Extracted waveform amplitudes (`0..255` per sample), when available from the input audio. */
  readonly waveform?: readonly number[];
}

/** Output container/sample format for `ctx.media.decodeVoice`. */
export type VoiceDecodeFormat = 'wav' | 'pcm';

/** Output options for `ctx.media.decodeVoice`. Defaults to 24 kHz mono RIFF/WAVE (`format: 'wav'`). */
export interface VoiceDecodeOptions {
  readonly sampleRate?: VoiceCodecSampleRate;
  readonly format?: VoiceDecodeFormat;
}

/** Decoded audio returned by `ctx.media.decodeVoice`. */
export interface VoiceDecodeResult {
  readonly data: Uint8Array;
  /** Decoded duration in seconds. */
  readonly duration: number;
  readonly sampleRate: VoiceCodecSampleRate;
  readonly format: VoiceDecodeFormat;
}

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
