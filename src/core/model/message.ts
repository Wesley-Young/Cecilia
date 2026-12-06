import type { MemberRole } from './contact.ts';
import type { Peer } from './peer.ts';
import type { MessageReaction } from './reaction.ts';
import type { NudgeSegment, Segment } from './segment.ts';

export interface Sender {
  uin: number;
  /** Group card, remark or nickname, whichever applies; may be empty when unknown. */
  name: string;
}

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
  /** Echoed back for messages this account sent, so a pending local copy can be matched. */
  clientSeq: number;
  random: number;
}

export type MessageStatus = 'sending' | 'sent' | 'failed' | 'recalled';

/** Who recalled a message, when known. */
export interface RecallOperator {
  uin: number;
  name: string;
  /** Recalled by this account. */
  self: boolean;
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

/** One message inside a forwarded bundle, as returned by the server. */
export interface ForwardedMessage {
  seq: number;
  senderName: string;
  avatarUrl: string;
  /** Unix time in seconds. */
  time: number;
  segments: Segment[];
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

/** What the server returns, in history it fetches, in place of a message recalled before this device saw it. */
const deletedText = '[已删除]';

/** The notice shown in place of a recalled message; undefined for any other message. */
export function recallNotice(
  message: ChatMessage,
  resolveName?: (uin: number) => string | undefined,
): string | undefined {
  if (message.status === 'recalled') {
    const senderName = resolveName?.(message.sender.uin) || message.sender.name;
    const operator = message.recalledBy;
    if (operator && operator.uin !== message.sender.uin) {
      const actor = operator.self ? '你' : resolveName?.(operator.uin) || operator.name;
      const target = message.outgoing ? '你' : senderName;
      return `${actor}撤回了${target}的消息`;
    }
    const actor =
      message.outgoing || operator?.self
        ? '你'
        : (operator && resolveName?.(operator.uin)) || operator?.name || senderName;
    return `${actor}撤回了一条消息`;
  }
  // The server no longer knows who sent it: it comes from uin 0 and reads `deletedText`.
  const [only] = message.segments;
  if (message.sender.uin === 0 && message.segments.length === 1 && only?.type === 'text' && only.text === deletedText) {
    return '有人撤回了一条消息';
  }
  return undefined;
}

/** Returns the nudge segment when this row is a nudge grey-tip notice; undefined otherwise. */
export function nudgeSegment(message: ChatMessage): NudgeSegment | undefined {
  const [only] = message.segments;
  return message.segments.length === 1 && only?.type === 'nudge' ? only : undefined;
}
