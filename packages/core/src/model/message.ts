import {
  type ChatMessage,
  type ForwardedMessage,
  type InlineKeyboard,
  type InlineKeyboardAction,
  type InlineKeyboardButton,
  type InlineKeyboardClickResult,
  type InlineKeyboardModal,
  type InlineKeyboardPermission,
  type InlineKeyboardRow,
  isRepeatableMessage,
  type MessageStatus,
  type RecallOperator,
  type Sender,
  summarizeInlineKeyboard,
} from '@acidify/cecilia-model';

import type { MemberRole } from './contact.ts';
import type { Peer } from './peer.ts';
import type { MessageReaction } from './reaction.ts';
import {
  isForwardableSegments,
  isSingleForwardableSegments,
  type NoticeSegment,
  type NudgeSegment,
  type Segment,
} from './segment.ts';

export {
  type ChatMessage,
  type ForwardedMessage,
  type InlineKeyboard,
  type InlineKeyboardAction,
  type InlineKeyboardButton,
  type InlineKeyboardClickResult,
  type InlineKeyboardModal,
  type InlineKeyboardPermission,
  type InlineKeyboardRow,
  isRepeatableMessage,
  type MessageStatus,
  type RecallOperator,
  type Sender,
  summarizeInlineKeyboard,
};

/** Group member metadata carried on a live group message, mirroring acidify's ExtraInfo. */
export interface SenderMemberInfo {
  /** Nickname; empty when omitted. */
  nickname: string;
  /** Group card; empty when not set. */
  card: string;
  /** Custom group title; empty when not set. */
  title: string;
  /** Group level; 0 when omitted. */
  level: number;
  role: MemberRole;
}

/** A message as the server describes it. */
export interface RemoteMessage {
  peer: Peer;
  seq: number;
  /** Unix time in seconds. */
  time: number;
  sender: Sender;
  /** Present on group messages that carry sender member metadata. */
  senderMember?: SenderMemberInfo;
  segments: Segment[];
  /** Reactions carried by the server snapshot; empty on friend messages and newly pushed messages. */
  reactions: MessageReaction[];
  /** Optional QQ bot inline keyboard attached below the message bubble. */
  inlineKeyboard?: InlineKeyboard | undefined;
  /** Echoed back for messages this account sent, so a pending local copy can be matched. */
  clientSeq: number;
  random: number;
}

/** A cross-device Dataline (`0x211_0x7`) message received live or via RegisterProxy info sync. */
export interface RemoteDatalineMessage {
  peer: Peer;
  /** Stable deduplication key combining protocol identifiers so live pushes and info sync never duplicate rows. */
  dedupKey: string;
  /** Session-scoped dedup key (`session:c:<subCmd>:s:<sessionId>`) shared between local send results and echoed/synced copies. */
  sessionDedupKey?: string;
  /** Unix time in seconds. */
  time: number;
  /** True when echoed from this account's own PC side rather than sent by the remote device. */
  outgoing: boolean;
  segments: Segment[];
}

/** Builds a session-scoped dedup key matching Dataline send results with live echoes and InfoSync replays. */
export function datalineSessionDedupKey(subCmd: number, sessionId: bigint | string): string {
  return `session:c:${subCmd}:s:${sessionId.toString()}`;
}

/** Orders messages within a conversation: by server seq, with unsent messages anchored right after their `anchorSeq`. */
export function compareMessages(
  a: Pick<ChatMessage, 'id' | 'seq' | 'anchorSeq'>,
  b: Pick<ChatMessage, 'id' | 'seq' | 'anchorSeq'>,
): number {
  const aOrder = a.seq ?? a.anchorSeq ?? 0;
  const bOrder = b.seq ?? b.anchorSeq ?? 0;
  if (aOrder !== bOrder) return aOrder - bOrder;
  const aUnsent = a.seq === null ? 1 : 0;
  const bUnsent = b.seq === null ? 1 : 0;
  return aUnsent - bUnsent || a.id - b.id;
}

/** A poke / nudge grey-tip event pushed by the server. */
export interface NudgeEvent {
  peer: Peer;
  senderUin: number;
  receiverUin: number;
  senderSelf: boolean;
  receiverSelf: boolean;
  action: string;
  suffix: string;
  actionImgUrl: string;
}

/** A group member join (direct, approved, or invited) event pushed by the server. */
export interface GroupMemberIncreaseEvent {
  group: number;
  uin: number;
  operatorUin?: number;
  invitorUin?: number;
}

/** An individual group member mute or unmute event pushed by the server. */
export interface GroupMuteEvent {
  group: number;
  userUin: number;
  operatorUin: number;
  /** Mute duration in seconds; 0 means unmuted. */
  duration: number;
}

/** A whole-group mute toggle event pushed by the server. */
export interface GroupWholeMuteEvent {
  group: number;
  operatorUin: number;
  isMute: boolean;
}

/** A group essence message addition or removal event pushed by the server. */
export interface GroupEssenceEvent {
  group: number;
  seq: number;
  operatorUin: number;
  isSet: boolean;
}

/** What the server returns, in history it fetches, in place of a message recalled before this device saw it. */
const deletedText = '[已删除]';

/** Whether a message is the server's placeholder (`uin 0` + `[已删除]`) for an earlier recalled message. */
export function isDeletedPlaceholder(senderUin: number, segments: readonly Segment[]): boolean {
  const [only] = segments;
  return senderUin === 0 && segments.length === 1 && only?.type === 'text' && only.text === deletedText;
}

/** One participant named in a recall grey-tip: clickable when `uin` is present, plain text for '你' or unknown. */
export interface RecallNoticePerson {
  /** Non-zero QQ uin when the participant is another user; null for '你' or an unknown sender. */
  uin: number | null;
  name: string;
}

/** Structured parts of a recall grey-tip notice; undefined for any other message. */
export type RecallNoticeParts =
  | { kind: 'other'; actor: RecallNoticePerson; target: RecallNoticePerson }
  | { kind: 'single'; actor: RecallNoticePerson };

/** Resolves the actor (and target, when recalled by someone else) of a recalled message; undefined for other messages. */
export function recallNoticeParts(
  message: ChatMessage,
  resolveName?: (uin: number) => string | undefined,
): RecallNoticeParts | undefined {
  if (message.status === 'recalled') {
    const senderName = resolveName?.(message.sender.uin) || message.sender.name;
    const operator = message.recalledBy;
    if (operator && operator.uin !== message.sender.uin) {
      const actor: RecallNoticePerson = operator.self
        ? { uin: null, name: '你' }
        : {
            uin: operator.uin > 0 ? operator.uin : null,
            name: resolveName?.(operator.uin) || operator.name || String(operator.uin),
          };
      const target: RecallNoticePerson = message.outgoing
        ? { uin: null, name: '你' }
        : {
            uin: message.sender.uin > 0 ? message.sender.uin : null,
            name: senderName || (message.sender.uin > 0 ? String(message.sender.uin) : '有人'),
          };
      return { kind: 'other', actor, target };
    }
    if (message.outgoing || operator?.self) {
      return { kind: 'single', actor: { uin: null, name: '你' } };
    }
    const actorUin = operator?.uin ?? message.sender.uin;
    const actorName =
      (operator && resolveName?.(operator.uin)) ||
      operator?.name ||
      senderName ||
      (actorUin > 0 ? String(actorUin) : '有人');
    return {
      kind: 'single',
      actor: { uin: actorUin > 0 ? actorUin : null, name: actorName },
    };
  }
  // The server no longer knows who sent it: it comes from uin 0 and reads `deletedText`.
  if (isDeletedPlaceholder(message.sender.uin, message.segments)) {
    return { kind: 'single', actor: { uin: null, name: '有人' } };
  }
  return undefined;
}

/** Plain-text notice shown in place of a recalled message; undefined for any other message. */
export function recallNotice(
  message: ChatMessage,
  resolveName?: (uin: number) => string | undefined,
): string | undefined {
  const parts = recallNoticeParts(message, resolveName);
  if (!parts) return undefined;
  return parts.kind === 'other'
    ? `${parts.actor.name}撤回了${parts.target.name}的消息`
    : `${parts.actor.name}撤回了一条消息`;
}

/** Returns the nudge segment when this row is a nudge grey-tip notice; undefined otherwise. */
export function nudgeSegment(message: ChatMessage): NudgeSegment | undefined {
  const [only] = message.segments;
  return message.segments.length === 1 && only?.type === 'nudge' ? only : undefined;
}

/** Returns the notice segment when this row is any grey-tip notice segment; undefined otherwise. */
export function noticeSegment(message: ChatMessage): NoticeSegment | undefined {
  if (message.segments.length !== 1) return undefined;
  const [only] = message.segments;
  if (!only) return undefined;
  switch (only.type) {
    case 'nudge':
    case 'group-member-increase':
    case 'group-mute':
    case 'group-whole-mute':
    case 'group-essence':
      return only;
    default:
      return undefined;
  }
}

/**
 * Whether a message carries locally preserved user content that can be reused to send a new message (e.g. `+1` or
 * forwarding): either a normal sent message or a recalled message whose original segments remain locally, excluding
 * server `[已删除]` placeholders and grey-tip notices.
 */
export function hasPreservedMessageContent(message: ChatMessage): boolean {
  if (message.status === 'sent') {
    return !isDeletedPlaceholder(message.sender.uin, message.segments) && noticeSegment(message) === undefined;
  }
  if (message.status === 'recalled') {
    return (
      message.sender.uin > 0 &&
      message.segments.length > 0 &&
      !isDeletedPlaceholder(message.sender.uin, message.segments) &&
      noticeSegment(message) === undefined
    );
  }
  return false;
}

/** Whether a chat message can be included in a merged-forward bundle. */
export function isForwardableMessage(message: ChatMessage): boolean {
  if (message.seq === null || !hasPreservedMessageContent(message)) return false;
  return isForwardableSegments(message.segments);
}

/** Whether a chat message can be forwarded as a single standalone message. */
export function isSingleForwardableMessage(message: ChatMessage): boolean {
  if (message.seq === null || !hasPreservedMessageContent(message)) return false;
  return isSingleForwardableSegments(message.segments);
}
