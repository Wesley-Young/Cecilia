import { serviceToken } from '@fraqjs/kernel';
import type { KyselyService } from '@fraqjs/plugin-kysely';

import type {} from '#core/chat-store/schema.ts';
import type { ChatClient, PinnedPeers } from '#core/client/service.ts';
import type { ContactService } from '#core/contacts/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import type { MessageAlert } from '#core/model/alert.ts';
import {
  type Conversation,
  type GroupMember,
  isGroupAssistant,
  isGroupMuted,
  isGroupShielded,
  memberName,
} from '#core/model/contact.ts';
import { type ChatMessage, noticeSegment, recallNotice, summarizeInlineKeyboard } from '#core/model/message.ts';
import { datalineNameOf, type Peer, peerKey, type Scene } from '#core/model/peer.ts';
import { formatNoticeText, summarize } from '#core/model/segment.ts';
import type { SyncFriendSession, SyncGroupNode } from '#core/model/sync.ts';
import { type ConversationRow, toConversation } from './schema.ts';

/** Coalescing cooldown between consecutive `SsoReadedReport` RPCs for the same conversation, in ms. */
const readReportCooldownMs = 1_000;
/** Maximum pending remote read cursors cached in memory for conversations without a DB row yet. */
const maxPendingRemoteReads = 500;
/** Number of dirty read cursors flushed concurrently to the server upon coming online. */
const readFlushConcurrency = 4;

interface ReadReportState {
  inFlight: boolean;
  dirty: boolean;
  lastSentAt: number;
  timer: NodeJS.Timeout | undefined;
}

interface PendingRemoteRead {
  readSeq: number;
  readTime: number;
}

/**
 * Whether a newly arriving message at `(seq, time)` is already covered by a stored read cursor `(readSeq, readTime)`.
 * Prefers exact sequence ordering whenever `readSeq` is known, and only falls back to `readTime` for friend chats when
 * `readSeq` is absent or a time-only remote read moved ahead of the prior `last_seq_time`.
 */
function isCoveredByRead(
  scene: Scene,
  seq: number,
  time: number,
  readSeq: number,
  readTime: number,
  previousLastSeqTime = 0,
) {
  if (readSeq > 0 && seq <= readSeq) return true;
  if (scene !== 'friend' || readTime <= 0 || time <= 0) return false;
  if (readSeq === 0 || readTime > previousLastSeqTime) return time <= readTime;
  return false;
}

interface PreviewInfo {
  summary: string;
  senderUin: number;
  senderName: string;
  /** 1 = explicit group card, 0 = known empty group card, -1 = unknown or not applicable. */
  senderHasCard: number;
}

function preview(message: ChatMessage, knownHasCard?: boolean): PreviewInfo {
  const notice = recallNotice(message);
  if (notice !== undefined) return { summary: notice, senderUin: 0, senderName: '', senderHasCard: -1 };
  const noticeSeg = noticeSegment(message);
  if (noticeSeg !== undefined) {
    return { summary: formatNoticeText(noticeSeg), senderUin: 0, senderName: '', senderHasCard: -1 };
  }
  const text =
    summarize(message.segments) || (message.inlineKeyboard ? summarizeInlineKeyboard(message.inlineKeyboard) : '');
  if (message.peer.scene === 'group' && !message.outgoing) {
    return {
      summary: `${message.sender.name}: ${text}`,
      senderUin: Math.max(message.sender.uin, 0),
      senderName: message.sender.name,
      senderHasCard: knownHasCard === undefined ? -1 : knownHasCard ? 1 : 0,
    };
  }
  return { summary: text, senderUin: 0, senderName: '', senderHasCard: -1 };
}

function detectMentions(
  message: ChatMessage,
  selfUin: number | undefined,
): { atMe: boolean; replyMe: boolean; atAll: boolean } {
  if (message.peer.scene !== 'group') return { atMe: false, replyMe: false, atAll: false };
  let atMe = false;
  let replyMe = false;
  let atAll = false;
  for (const segment of message.segments) {
    if (segment.type === 'mention') {
      if (segment.uin === null) atAll = true;
      else if (selfUin !== undefined && segment.uin === selfUin) atMe = true;
    } else if (segment.type === 'reply') {
      if (selfUin !== undefined && segment.senderUin === selfUin) replyMe = true;
    }
    if (atMe && replyMe && atAll) break;
  }
  return { atMe, replyMe, atAll };
}

function maxSeq(messages: readonly ChatMessage[]) {
  let max = 0;
  for (const message of messages) {
    if (message.seq !== null && message.seq > max) max = message.seq;
  }
  return max;
}

/** The conversation list: one row per peer, updated from the messages the store saves. */
export class ConversationService {
  static readonly token = serviceToken<ConversationService>('cecilia/ConversationService');
  private readonly ctx: ChatContext;
  private readonly kysely: KyselyService;
  private readonly client: ChatClient;
  private readonly contacts: ContactService;
  private readonly queues = new Map<string, Promise<void>>();
  private readonly readReports = new Map<string, ReadReportState>();
  private readonly pendingRemoteReads = new Map<string, PendingRemoteRead>();
  private disposed = false;

  constructor(ctx: ChatContext, kysely: KyselyService, client: ChatClient, contacts: ContactService) {
    this.ctx = ctx;
    this.kysely = kysely;
    this.client = client;
    this.contacts = contacts;
  }

  private get db() {
    return this.kysely.db;
  }

  /** Serializes row updates per peer so concurrent events do not overwrite each other. */
  private enqueue<T>(peer: Peer, task: () => Promise<T>) {
    const key = peerKey(peer);
    const previous = this.queues.get(key) ?? Promise.resolve();
    const next = previous.then(task);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(key, tail);
    void tail.finally(() => {
      if (this.queues.get(key) === tail) this.queues.delete(key);
    });
    return next;
  }

  private previewOf(message: ChatMessage) {
    const knownHasCard =
      message.peer.scene === 'group' && !message.outgoing && message.sender.uin > 0
        ? this.contacts.memberHasCard(message.peer.uin, message.sender.uin)
        : undefined;
    return preview(message, knownHasCard);
  }

  private toPublicConversation(row: ConversationRow): Conversation {
    if (row.scene !== 'group' || row.summary_sender_uin <= 0 || !row.summary_sender_name) {
      return toConversation(row);
    }
    const knownHasCard = this.contacts.memberHasCard(row.peer_uin, row.summary_sender_uin);
    let hasCard: boolean;
    if (knownHasCard !== undefined) {
      hasCard = knownHasCard;
    } else if (row.summary_sender_has_card >= 0) {
      hasCard = row.summary_sender_has_card === 1;
    } else {
      const friend = this.contacts.friend(row.summary_sender_uin);
      hasCard =
        friend !== undefined &&
        row.summary_sender_name !== friend.nickname &&
        row.summary_sender_name !== String(row.summary_sender_uin);
    }
    return toConversation(row, {
      uin: row.summary_sender_uin,
      name: row.summary_sender_name,
      hasCard,
    });
  }

  /** Pinned first, then by the time of the last message. */
  async list(): Promise<Conversation[]> {
    const rows = await this.db
      .selectFrom('cecilia_conversations')
      .selectAll()
      .orderBy('pinned', 'desc')
      .orderBy('time', 'desc')
      .execute();
    return rows.map((row) => this.toPublicConversation(row));
  }

  private find(peer: Peer) {
    return this.db
      .selectFrom('cecilia_conversations')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .executeTakeFirst();
  }

  private mutedFlag(peer: Peer, fallback = 0) {
    const muted = this.contacts.isMuted(peer);
    return muted === undefined ? fallback : muted ? 1 : 0;
  }

  private assistantFlag(peer: Peer, fallback = 0) {
    const assistant = this.contacts.isAssistant(peer);
    return assistant === undefined ? fallback : assistant ? 1 : 0;
  }

  private shieldedFlag(peer: Peer, fallback = 0) {
    const shielded = this.contacts.isShielded(peer);
    return shielded === undefined ? fallback : shielded ? 1 : 0;
  }

  private rememberPendingRemoteRead(peer: Peer, readSeq: number, readTime: number) {
    const key = peerKey(peer);
    const prev = this.pendingRemoteReads.get(key);
    const nextReadSeq = Math.max(prev?.readSeq ?? 0, readSeq);
    const nextReadTime = peer.scene === 'friend' ? Math.max(prev?.readTime ?? 0, readTime) : 0;
    if (nextReadSeq === 0 && nextReadTime === 0) return;
    this.pendingRemoteReads.delete(key);
    this.pendingRemoteReads.set(key, { readSeq: nextReadSeq, readTime: nextReadTime });
    while (this.pendingRemoteReads.size > maxPendingRemoteReads) {
      const oldest = this.pendingRemoteReads.keys().next().value;
      if (oldest === undefined) break;
      this.pendingRemoteReads.delete(oldest);
    }
  }

  private takePendingRemoteRead(peer: Peer) {
    const key = peerKey(peer);
    const pending = this.pendingRemoteReads.get(key);
    if (pending) this.pendingRemoteReads.delete(key);
    return pending;
  }

  private async latestSeqAtOrBeforeTime(peer: Peer, time: number) {
    const row = await this.db
      .selectFrom('cecilia_messages')
      .select('seq')
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', 'is not', null)
      .where('time', '>', 0)
      .where('time', '<=', time)
      .orderBy('seq', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row?.seq ?? 0;
  }

  private async countUnreadAfter(peer: Peer, readSeq: number, lastSeq: number, currentUnread: number) {
    const rawGap = Math.max(0, lastSeq - readSeq);
    if (rawGap === 0) return 0;
    const stats = await this.db
      .selectFrom('cecilia_messages')
      .select((eb) => [
        eb.fn.min('seq').as('min_seq'),
        eb.fn.countAll<number>().as('total'),
        eb.fn.countAll<number>().filterWhere('outgoing', '=', 0).filterWhere('status', '=', 'sent').as('incoming'),
      ])
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', '>', readSeq)
      .where('seq', '<=', lastSeq)
      .executeTakeFirst();
    if (!stats || stats.total === 0 || stats.min_seq === null) {
      return Math.min(currentUnread, rawGap);
    }
    const unfetchedGap = Math.max(0, stats.min_seq - readSeq - 1);
    return Math.min(currentUnread, rawGap, stats.incoming + unfetchedGap);
  }

  /**
   * Resolves the earliest unread message seq strictly after `readSeq` up to `lastSeq`.
   * Prefers the earliest local incoming message when there is no unfetched gap right after `readSeq`;
   * otherwise returns `readSeq + 1` so jumping fetches from the start of the gap.
   */
  private async firstUnreadAfter(peer: Peer, readSeq: number, lastSeq: number) {
    if (lastSeq <= readSeq) return 0;
    const stats = await this.db
      .selectFrom('cecilia_messages')
      .select((eb) => [
        eb.fn.min('seq').as('min_seq'),
        eb.fn.min('seq').filterWhere('outgoing', '=', 0).filterWhere('status', '=', 'sent').as('min_incoming'),
      ])
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', '>', readSeq)
      .where('seq', '<=', lastSeq)
      .executeTakeFirst();
    if (!stats || stats.min_seq === null) return readSeq > 0 ? readSeq + 1 : 0;
    if (readSeq > 0 && stats.min_seq > readSeq + 1) return readSeq + 1;
    return stats.min_incoming ?? (readSeq > 0 ? readSeq + 1 : 0);
  }

  /** Takes in a message the store saved live: a new one, or one whose status changed. */
  update(message: ChatMessage) {
    const { peer } = message;
    return this.enqueue(peer, async () => {
      const existing = await this.find(peer);
      // Only the newest message shows in the list; prefer server seq over timestamps so clock skew never drops messages.
      if (existing) {
        if (message.status === 'recalled') {
          const clearedAtMe = message.seq !== null && message.seq === existing.at_me_seq;
          const clearedReplyMe = message.seq !== null && message.seq === existing.reply_me_seq;
          const clearedAtAll = message.seq !== null && message.seq === existing.at_all_seq;
          const matchesDisplayed =
            message.seq !== null &&
            (message.seq === existing.last_seq || (existing.summary_seq > 0 && message.seq === existing.summary_seq));
          if (!matchesDisplayed) {
            if (clearedAtMe || clearedReplyMe || clearedAtAll) {
              await this.save({
                ...existing,
                at_me_seq: clearedAtMe ? 0 : existing.at_me_seq,
                reply_me_seq: clearedReplyMe ? 0 : existing.reply_me_seq,
                at_all_seq: clearedAtAll ? 0 : existing.at_all_seq,
              });
            }
            if (message.seq !== null) {
              this.ctx.emit('store/alert-dismiss', { peer, seq: message.seq });
            }
            return;
          }
        } else if (message.seq !== null) {
          if (message.seq < existing.last_seq) return;
        } else {
          if (message.anchorSeq !== null && message.anchorSeq < existing.last_seq) return;
          if (message.time < existing.time) return;
        }
      }
      const pendingRead = existing ? undefined : this.takePendingRemoteRead(peer);
      const baseReadSeq = Math.max(existing?.read_seq ?? 0, pendingRead?.readSeq ?? 0);
      const baseReadTime = Math.max(existing?.read_time ?? 0, pendingRead?.readTime ?? 0);
      const shielded = this.shieldedFlag(peer, existing?.shielded ?? 0);
      const isNew = message.seq !== null && message.seq > (existing?.last_seq ?? 0);
      const alreadyRead =
        message.seq !== null &&
        isCoveredByRead(peer.scene, message.seq, message.time, baseReadSeq, baseReadTime, existing?.last_seq_time ?? 0);
      const counts = isNew && !message.outgoing && message.status === 'sent' && shielded === 0 && !alreadyRead;
      const { atMe, replyMe, atAll } = counts
        ? detectMentions(message, this.client.self?.uin)
        : { atMe: false, replyMe: false, atAll: false };
      const recalledSeq = message.status === 'recalled' ? message.seq : null;
      const existingAtMe =
        shielded === 1 || (existing && recalledSeq === existing.at_me_seq) ? 0 : (existing?.at_me_seq ?? 0);
      const existingReplyMe =
        shielded === 1 || (existing && recalledSeq === existing.reply_me_seq) ? 0 : (existing?.reply_me_seq ?? 0);
      const existingAtAll =
        shielded === 1 || (existing && recalledSeq === existing.at_all_seq) ? 0 : (existing?.at_all_seq ?? 0);
      const nextSummarySeq =
        message.seq !== null
          ? Math.max(existing?.summary_seq ?? 0, message.seq)
          : Math.max(existing?.summary_seq ?? 0, message.anchorSeq ?? existing?.last_seq ?? 0);
      const nextUnread = shielded === 1 ? 0 : (existing?.unread ?? 0) + (counts ? 1 : 0);
      const nextFirstUnreadSeq =
        nextUnread === 0
          ? 0
          : counts && ((existing?.unread ?? 0) === 0 || (existing?.first_unread_seq ?? 0) === 0)
            ? (message.seq ?? 0)
            : (existing?.first_unread_seq ?? 0);
      const advancesReadCursor =
        message.seq !== null && (alreadyRead || (message.outgoing && message.status === 'sent' && nextUnread === 0));
      const nextReadSeq = advancesReadCursor && message.seq !== null ? Math.max(baseReadSeq, message.seq) : baseReadSeq;
      const nextReadTime = advancesReadCursor ? Math.max(baseReadTime, message.time) : baseReadTime;
      const nextPreview = this.previewOf(message);
      const row: ConversationRow = {
        scene: peer.scene,
        peer_uin: peer.uin,
        name: this.contacts.nameOf(peer) ?? existing?.name ?? String(peer.uin),
        summary: nextPreview.summary,
        summary_seq: nextSummarySeq,
        summary_sender_uin: nextPreview.senderUin,
        summary_sender_name: nextPreview.senderName,
        summary_sender_has_card: nextPreview.senderHasCard,
        time: Math.max(message.time, existing?.time ?? 0),
        unread: nextUnread,
        pinned: existing?.pinned ?? 0,
        muted: this.mutedFlag(peer, existing?.muted ?? 0),
        assistant: this.assistantFlag(peer, existing?.assistant ?? 0),
        shielded,
        last_seq: isNew ? (message.seq ?? 0) : (existing?.last_seq ?? 0),
        last_seq_time: isNew
          ? message.time > 0
            ? message.time
            : (existing?.last_seq_time ?? 0)
          : (existing?.last_seq_time ?? 0),
        at_me_seq: counts && atMe ? (message.seq ?? 0) : existingAtMe,
        reply_me_seq: counts && replyMe ? (message.seq ?? 0) : existingReplyMe,
        at_all_seq: counts && atAll ? (message.seq ?? 0) : existingAtAll,
        first_unread_seq: nextFirstUnreadSeq,
        read_seq: nextReadSeq,
        read_time: nextReadTime,
        read_dirty: existing?.read_dirty ?? 0,
      };
      await this.save(row);
      if (recalledSeq !== null) {
        this.ctx.emit('store/alert-dismiss', { peer, seq: recalledSeq });
        return;
      }
      if (counts && message.seq !== null) {
        const mention = atMe ? 'at-me' : replyMe ? 'reply-me' : atAll ? 'at-all' : undefined;
        if (row.muted === 0 || (peer.scene === 'group' && mention !== undefined)) {
          const fallbackUin = String(message.sender.uin);
          const rawSenderName = message.sender.name;
          const resolvedSenderName =
            rawSenderName && rawSenderName !== fallbackUin
              ? rawSenderName
              : (peer.scene === 'group'
                  ? this.contacts.nameOf({ scene: 'friend', uin: message.sender.uin })
                  : undefined) ||
                rawSenderName ||
                fallbackUin;
          const senderFriend = peer.scene === 'group' ? this.contacts.friend(message.sender.uin) : undefined;
          const knownHasCard =
            peer.scene === 'group' ? this.contacts.memberHasCard(peer.uin, message.sender.uin) : undefined;
          const senderHasCard =
            knownHasCard ??
            (senderFriend !== undefined &&
              Boolean(rawSenderName) &&
              rawSenderName !== fallbackUin &&
              rawSenderName !== senderFriend.nickname);
          const senderFriendRemark = !senderHasCard && senderFriend?.remark ? senderFriend.remark : undefined;
          const specialCare = peer.scene === 'friend' && this.contacts.friend(peer.uin)?.specialCare === true;
          const alert: MessageAlert = {
            peer,
            seq: message.seq,
            time: message.time,
            conversationName: row.name,
            senderName: resolvedSenderName,
            ...(senderFriendRemark ? { senderFriendRemark } : {}),
            senderUin: message.sender.uin,
            body: summarize(message.segments).trim() || '[新消息]',
            ...(mention !== undefined ? { mention } : {}),
            ...(specialCare ? { specialCare: true } : {}),
          };
          this.ctx.emit('store/alert', alert);
        }
      }
    });
  }

  /** Recomputes or removes the conversation row after a locally unsent message was deleted. */
  onMessageDeleted(peer: Peer, latest: ChatMessage | undefined) {
    return this.enqueue(peer, async () => {
      const existing = await this.find(peer);
      if (!existing) return;
      if (latest) {
        const nextPreview = this.previewOf(latest);
        const time = latest.time > 0 ? latest.time : existing.last_seq_time;
        const summarySeq = latest.seq ?? latest.anchorSeq ?? existing.summary_seq;
        if (
          nextPreview.summary !== existing.summary ||
          nextPreview.senderUin !== existing.summary_sender_uin ||
          nextPreview.senderName !== existing.summary_sender_name ||
          nextPreview.senderHasCard !== existing.summary_sender_has_card ||
          time !== existing.time ||
          summarySeq !== existing.summary_seq
        ) {
          await this.save({
            ...existing,
            summary: nextPreview.summary,
            summary_seq: summarySeq,
            summary_sender_uin: nextPreview.senderUin,
            summary_sender_name: nextPreview.senderName,
            summary_sender_has_card: nextPreview.senderHasCard,
            time,
          });
        }
        return;
      }
      if (existing.pinned === 0 && existing.last_seq === 0) {
        await this.db
          .deleteFrom('cecilia_conversations')
          .where('scene', '=', peer.scene)
          .where('peer_uin', '=', peer.uin)
          .execute();
        this.ctx.emit('store/conversation-deleted', { peer });
        return;
      }
      if (
        existing.summary !== '' ||
        existing.summary_sender_uin !== 0 ||
        existing.summary_sender_name !== '' ||
        existing.summary_sender_has_card !== -1 ||
        existing.time !== existing.last_seq_time ||
        existing.summary_seq !== 0
      ) {
        await this.save({
          ...existing,
          summary: '',
          summary_seq: 0,
          summary_sender_uin: 0,
          summary_sender_name: '',
          summary_sender_has_card: -1,
          time: existing.last_seq_time,
        });
      }
    });
  }

  /** Advances the conversation preview from the newest server message in loaded history, without counting unread. */
  syncHistory(message: ChatMessage) {
    if (message.seq === null) return Promise.resolve();
    const { peer } = message;
    const seq = message.seq;
    return this.enqueue(peer, async () => {
      const existing = await this.find(peer);
      const nextPreview = this.previewOf(message);
      if (
        existing &&
        seq <= existing.last_seq &&
        seq <= existing.summary_seq &&
        (existing.summary !== '' || nextPreview.summary === '')
      ) {
        return;
      }
      const advancesLastSeq = seq > (existing?.last_seq ?? 0);
      const nextLastSeq = advancesLastSeq ? seq : (existing?.last_seq ?? 0);
      const nextLastSeqTime = advancesLastSeq
        ? message.time > 0
          ? message.time
          : (existing?.last_seq_time ?? 0)
        : seq === existing?.last_seq
          ? Math.max(message.time, existing.last_seq_time)
          : (existing?.last_seq_time ?? 0);
      const pendingRead = existing ? undefined : this.takePendingRemoteRead(peer);
      const row: ConversationRow = {
        scene: peer.scene,
        peer_uin: peer.uin,
        name: this.contacts.nameOf(peer) ?? existing?.name ?? String(peer.uin),
        summary: nextPreview.summary,
        summary_seq: Math.max(existing?.summary_seq ?? 0, seq),
        summary_sender_uin: nextPreview.senderUin,
        summary_sender_name: nextPreview.senderName,
        summary_sender_has_card: nextPreview.senderHasCard,
        time: Math.max(message.time, existing?.time ?? 0),
        unread: existing?.unread ?? 0,
        pinned: existing?.pinned ?? 0,
        muted: this.mutedFlag(peer, existing?.muted ?? 0),
        assistant: this.assistantFlag(peer, existing?.assistant ?? 0),
        shielded: this.shieldedFlag(peer, existing?.shielded ?? 0),
        last_seq: nextLastSeq,
        last_seq_time: nextLastSeqTime,
        at_me_seq: existing?.at_me_seq ?? 0,
        reply_me_seq: existing?.reply_me_seq ?? 0,
        at_all_seq: existing?.at_all_seq ?? 0,
        first_unread_seq: existing?.first_unread_seq ?? 0,
        read_seq: Math.max(existing?.read_seq ?? 0, pendingRead?.readSeq ?? 0),
        read_time: Math.max(existing?.read_time ?? 0, pendingRead?.readTime ?? 0),
        read_dirty: existing?.read_dirty ?? 0,
      };
      await this.save(row);
    });
  }

  async markRead(peer: Peer) {
    const result = await this.enqueue(peer, async () => {
      const existing = await this.find(peer);
      if (!existing) return undefined;
      const hadUnreadOrMention =
        existing.unread > 0 || existing.at_me_seq > 0 || existing.reply_me_seq > 0 || existing.at_all_seq > 0;
      const nextReadSeq = Math.max(existing.read_seq, existing.last_seq);
      const nextReadTime = Math.max(existing.read_time, existing.last_seq_time);
      const deletedFriend = this.contacts.isDeletedFriend(peer);
      const localOnly = peer.scene === 'dataline' || deletedFriend;
      const needsReport =
        !localOnly &&
        nextReadSeq > 0 &&
        (existing.unread > 0 || nextReadSeq > existing.read_seq || existing.read_dirty === 1);
      if (!hadUnreadOrMention && !needsReport && !(localOnly && existing.read_dirty === 1)) return undefined;
      await this.save({
        ...existing,
        unread: 0,
        at_me_seq: 0,
        reply_me_seq: 0,
        at_all_seq: 0,
        first_unread_seq: 0,
        read_seq: nextReadSeq,
        read_time: nextReadTime,
        read_dirty: localOnly ? 0 : needsReport ? 1 : existing.read_dirty,
      });
      return { hadUnreadOrMention, needsReport };
    });
    if (!result) return;
    if (result.hadUnreadOrMention) {
      this.ctx.emit('store/alert-dismiss', { peer });
    }
    if (result.needsReport) {
      this.scheduleReadReport(peer);
    }
  }

  /** Reconciles local unread and mention state with a server-pushed cross-device read receipt. */
  applyRemoteRead(peer: Peer, readSeq: number, readTime = 0) {
    if (readSeq <= 0 && (peer.scene !== 'friend' || readTime <= 0)) return Promise.resolve();
    return this.enqueue(peer, async () => {
      const existing = await this.find(peer);
      if (!existing) {
        this.rememberPendingRemoteRead(peer, readSeq, readTime);
        return;
      }

      const incomingReadTime = peer.scene === 'friend' ? readTime : 0;
      let resolvedSeq = Math.max(readSeq, 0);
      if (peer.scene === 'friend' && resolvedSeq === 0 && incomingReadTime > 0) {
        if (existing.last_seq > 0 && existing.last_seq_time > 0 && incomingReadTime >= existing.last_seq_time) {
          resolvedSeq = existing.last_seq;
        } else {
          resolvedSeq = await this.latestSeqAtOrBeforeTime(peer, incomingReadTime);
        }
      }

      const nextReadSeq = Math.max(existing.read_seq, resolvedSeq);
      const nextReadTime =
        peer.scene === 'friend' ? Math.max(existing.read_time, incomingReadTime) : existing.read_time;
      const serverCaughtUp =
        (resolvedSeq > 0 && resolvedSeq >= existing.read_seq) ||
        (peer.scene === 'friend' &&
          readSeq === 0 &&
          incomingReadTime > 0 &&
          (existing.read_time === 0 || incomingReadTime >= existing.read_time) &&
          (existing.last_seq === 0 || (existing.last_seq_time > 0 && incomingReadTime >= existing.last_seq_time)));
      const nextReadDirty = serverCaughtUp ? 0 : existing.read_dirty;

      const fullyRead =
        existing.shielded === 1 ||
        existing.last_seq === 0 ||
        (nextReadSeq > 0 && nextReadSeq >= existing.last_seq) ||
        (peer.scene === 'friend' &&
          readSeq === 0 &&
          nextReadTime > 0 &&
          existing.last_seq_time > 0 &&
          nextReadTime >= existing.last_seq_time);

      let nextUnread = existing.unread;
      let nextAtMeSeq = existing.at_me_seq;
      let nextReplyMeSeq = existing.reply_me_seq;
      let nextAtAllSeq = existing.at_all_seq;
      let nextFirstUnreadSeq = existing.first_unread_seq;

      if (fullyRead) {
        nextUnread = 0;
        nextAtMeSeq = 0;
        nextReplyMeSeq = 0;
        nextAtAllSeq = 0;
        nextFirstUnreadSeq = 0;
      } else if (nextReadSeq > 0) {
        if (nextAtMeSeq > 0 && nextAtMeSeq <= nextReadSeq) nextAtMeSeq = 0;
        if (nextReplyMeSeq > 0 && nextReplyMeSeq <= nextReadSeq) nextReplyMeSeq = 0;
        if (nextAtAllSeq > 0 && nextAtAllSeq <= nextReadSeq) nextAtAllSeq = 0;
        if (existing.unread > 0) {
          nextUnread = await this.countUnreadAfter(peer, nextReadSeq, existing.last_seq, existing.unread);
          if (nextUnread === 0) {
            nextAtMeSeq = 0;
            nextReplyMeSeq = 0;
            nextAtAllSeq = 0;
            nextFirstUnreadSeq = 0;
          } else if (nextFirstUnreadSeq === 0 || nextFirstUnreadSeq <= nextReadSeq) {
            nextFirstUnreadSeq = await this.firstUnreadAfter(peer, nextReadSeq, existing.last_seq);
          }
        }
      }

      if (
        nextReadSeq === existing.read_seq &&
        nextReadTime === existing.read_time &&
        nextReadDirty === existing.read_dirty &&
        nextUnread === existing.unread &&
        nextAtMeSeq === existing.at_me_seq &&
        nextReplyMeSeq === existing.reply_me_seq &&
        nextAtAllSeq === existing.at_all_seq &&
        nextFirstUnreadSeq === existing.first_unread_seq
      ) {
        return;
      }

      await this.save({
        ...existing,
        unread: nextUnread,
        at_me_seq: nextAtMeSeq,
        reply_me_seq: nextReplyMeSeq,
        at_all_seq: nextAtAllSeq,
        first_unread_seq: nextFirstUnreadSeq,
        read_seq: nextReadSeq,
        read_time: nextReadTime,
        read_dirty: nextReadDirty,
      });

      if (
        nextUnread === 0 &&
        (existing.unread > 0 || existing.at_me_seq > 0 || existing.reply_me_seq > 0 || existing.at_all_seq > 0)
      ) {
        this.ctx.emit('store/alert-dismiss', { peer });
      }
    });
  }

  /** Re-reports any local reads made while offline or whose previous server report failed. */
  async flushPendingReads() {
    if (this.disposed || this.client.loginState.kind !== 'online') return;
    const rows = await this.db
      .selectFrom('cecilia_conversations')
      .select(['scene', 'peer_uin'])
      .where('read_dirty', '=', 1)
      .where('read_seq', '>', 0)
      .execute();
    for (let i = 0; i < rows.length; i += readFlushConcurrency) {
      if (this.disposed || this.client.loginState.kind !== 'online') return;
      const chunk = rows.slice(i, i + readFlushConcurrency);
      await Promise.all(chunk.map((row) => this.reportPendingRead({ scene: row.scene, uin: row.peer_uin })));
    }
  }

  private getReadReportState(key: string) {
    let state = this.readReports.get(key);
    if (!state) {
      state = { inFlight: false, dirty: false, lastSentAt: 0, timer: undefined };
      this.readReports.set(key, state);
    }
    return state;
  }

  /** Reports a local read to the server immediately on the leading edge, coalescing rapid bursts on the trailing edge. */
  private scheduleReadReport(peer: Peer) {
    if (this.disposed || this.client.loginState.kind !== 'online') return;
    const key = peerKey(peer);
    const state = this.getReadReportState(key);
    state.dirty = true;
    if (state.inFlight || state.timer !== undefined) return;
    const elapsed = Date.now() - state.lastSentAt;
    if (state.lastSentAt === 0 || elapsed >= readReportCooldownMs) {
      void this.runReadReport(peer, state);
      return;
    }
    state.timer = setTimeout(() => {
      state.timer = undefined;
      void this.runReadReport(peer, state);
    }, readReportCooldownMs - elapsed);
  }

  private async reportPendingRead(peer: Peer) {
    if (this.disposed || this.client.loginState.kind !== 'online') return;
    const key = peerKey(peer);
    const state = this.getReadReportState(key);
    state.dirty = true;
    if (state.inFlight) return;
    if (state.timer !== undefined) {
      clearTimeout(state.timer);
      state.timer = undefined;
    }
    await this.runReadReport(peer, state);
  }

  private async runReadReport(peer: Peer, state: ReadReportState) {
    if (this.disposed || state.inFlight) return;
    state.inFlight = true;
    state.dirty = false;
    try {
      const snapshot = await this.enqueue(peer, () => this.find(peer));
      if (
        this.disposed ||
        this.client.loginState.kind !== 'online' ||
        !snapshot ||
        snapshot.read_dirty === 0 ||
        snapshot.read_seq <= 0
      ) {
        return;
      }
      const targetSeq = snapshot.read_seq;
      const targetTime = snapshot.read_time || snapshot.last_seq_time || snapshot.time || Math.floor(Date.now() / 1000);
      state.lastSentAt = Date.now();
      await this.client.markRead(peer, targetSeq, targetTime);
      await this.enqueue(peer, async () => {
        const latest = await this.find(peer);
        if (!latest || latest.read_dirty === 0 || latest.read_seq > targetSeq) return;
        await this.db
          .updateTable('cecilia_conversations')
          .set({ read_dirty: 0 })
          .where('scene', '=', peer.scene)
          .where('peer_uin', '=', peer.uin)
          .execute();
      });
    } catch (error) {
      this.ctx.logger.warn(`Cannot mark ${peer.scene} ${peer.uin} as read on the server`, error);
    } finally {
      state.inFlight = false;
      if (!this.disposed && state.dirty && this.client.loginState.kind === 'online' && state.timer === undefined) {
        const wait = Math.max(0, readReportCooldownMs - (Date.now() - state.lastSentAt));
        if (wait === 0) {
          void this.runReadReport(peer, state);
        } else {
          state.timer = setTimeout(() => {
            state.timer = undefined;
            void this.runReadReport(peer, state);
          }, wait);
        }
      }
    }
  }

  /** Marks every unread conversation currently folded into the group assistant as read. */
  async markAssistantRead() {
    const rows = await this.db
      .selectFrom('cecilia_conversations')
      .select(['scene', 'peer_uin'])
      .where('scene', '=', 'group')
      .where('assistant', '=', 1)
      .where((eb) =>
        eb.or([eb('unread', '>', 0), eb('at_me_seq', '>', 0), eb('reply_me_seq', '>', 0), eb('at_all_seq', '>', 0)]),
      )
      .execute();
    await Promise.all(rows.map((row) => this.markRead({ scene: row.scene, uin: row.peer_uin })));
  }

  /** Updates conversation names, mute states, and group mask flags after the contact list changed. */
  async syncContacts(scope?: 'friends' | 'groups') {
    let query = this.db.selectFrom('cecilia_conversations').select(['scene', 'peer_uin']);
    if (scope === 'friends') query = query.where('scene', '=', 'friend');
    else if (scope === 'groups') query = query.where('scene', '=', 'group');
    const rows = await query.execute();
    for (const row of rows) {
      await this.syncContact({ scene: row.scene, uin: row.peer_uin });
    }
  }

  /** Updates one conversation's name, mute state, and group mask flags after its contact changed. */
  syncContact(peer: Peer) {
    return this.enqueue(peer, async () => {
      const existing = await this.find(peer);
      if (!existing) return;
      const name = this.contacts.nameOf(peer) || existing.name;
      const muted = this.mutedFlag(peer, existing.muted);
      const assistant = this.assistantFlag(peer, existing.assistant);
      const shielded = this.shieldedFlag(peer, existing.shielded);
      const unread = shielded === 1 ? 0 : existing.unread;
      const at_me_seq = shielded === 1 ? 0 : existing.at_me_seq;
      const reply_me_seq = shielded === 1 ? 0 : existing.reply_me_seq;
      const at_all_seq = shielded === 1 ? 0 : existing.at_all_seq;
      const first_unread_seq = shielded === 1 ? 0 : existing.first_unread_seq;
      if (
        name !== existing.name ||
        muted !== existing.muted ||
        assistant !== existing.assistant ||
        shielded !== existing.shielded ||
        unread !== existing.unread ||
        at_me_seq !== existing.at_me_seq ||
        reply_me_seq !== existing.reply_me_seq ||
        at_all_seq !== existing.at_all_seq ||
        first_unread_seq !== existing.first_unread_seq
      ) {
        await this.save({
          ...existing,
          name,
          muted,
          assistant,
          shielded,
          unread,
          at_me_seq,
          reply_me_seq,
          at_all_seq,
          first_unread_seq,
        });
      }
    });
  }

  /** Updates a group conversation's summary sender metadata when that member's card or nickname changes. */
  syncGroupMember(group: number, member: GroupMember) {
    const peer: Peer = { scene: 'group', uin: group };
    return this.enqueue(peer, async () => {
      const existing = await this.find(peer);
      if (!existing || existing.summary_sender_uin !== member.uin || !existing.summary_sender_name) return;
      const oldPrefix = `${existing.summary_sender_name}: `;
      if (!existing.summary.startsWith(oldPrefix)) return;
      const nextName = memberName(member);
      const nextHasCard = member.card ? 1 : 0;
      const nextSummary = `${nextName}: ${existing.summary.slice(oldPrefix.length)}`;
      if (
        nextSummary === existing.summary &&
        nextName === existing.summary_sender_name &&
        nextHasCard === existing.summary_sender_has_card
      ) {
        return;
      }
      await this.save({
        ...existing,
        summary: nextSummary,
        summary_sender_name: nextName,
        summary_sender_has_card: nextHasCard,
      });
    });
  }

  /** Clears active interaction flags on a deleted friend's conversation while keeping it in the list for history. */
  onFriendRemoved(uin: number) {
    const peer: Peer = { scene: 'friend', uin };
    return this.enqueue(peer, async () => {
      const existing = await this.find(peer);
      if (!existing) return;
      const name = this.contacts.nameOf(peer) || existing.name;
      const hadUnread = existing.unread > 0;
      if (
        name === existing.name &&
        existing.pinned === 0 &&
        existing.muted === 0 &&
        existing.unread === 0 &&
        existing.first_unread_seq === 0 &&
        existing.read_dirty === 0
      ) {
        return;
      }
      await this.save({
        ...existing,
        name,
        pinned: 0,
        muted: 0,
        unread: 0,
        first_unread_seq: 0,
        read_dirty: 0,
      });
      if (hadUnread) {
        this.ctx.emit('store/alert-dismiss', { peer });
      }
    });
  }

  /** Pins or unpins a conversation on the server (or locally for dataline devices) and updates local state. */
  async updatePinned(peer: Peer, pinned: boolean): Promise<void> {
    if (peer.scene === 'dataline') {
      await this.setPinned(peer, pinned);
      return;
    }
    if (pinned && this.contacts.isDeletedFriend(peer)) {
      throw new AppError('precondition_failed', '已不是好友，无法置顶会话');
    }
    await this.client.setPinned(peer, pinned);
    await this.setPinned(peer, pinned);
  }

  /** Updates a conversation's pinned state from a server push. */
  setPinned(peer: Peer, pinned: boolean) {
    return this.enqueue(peer, async () => {
      const existing = await this.find(peer);
      const flag = pinned ? 1 : 0;
      if (existing) {
        if (existing.pinned !== flag) await this.save({ ...existing, pinned: flag });
        return;
      }
      if (!pinned) return;
      const pendingRead = this.takePendingRemoteRead(peer);
      await this.save({
        scene: peer.scene,
        peer_uin: peer.uin,
        name: this.contacts.nameOf(peer) ?? String(peer.uin),
        summary: '',
        summary_seq: 0,
        summary_sender_uin: 0,
        summary_sender_name: '',
        summary_sender_has_card: -1,
        time: 0,
        unread: 0,
        pinned: 1,
        muted: this.mutedFlag(peer),
        assistant: this.assistantFlag(peer),
        shielded: this.shieldedFlag(peer),
        last_seq: 0,
        last_seq_time: 0,
        at_me_seq: 0,
        reply_me_seq: 0,
        at_all_seq: 0,
        first_unread_seq: 0,
        read_seq: pendingRead?.readSeq ?? 0,
        read_time: pendingRead?.readTime ?? 0,
        read_dirty: 0,
      });
    });
  }

  /** Takes in which conversations are pinned on the server. */
  async syncPinned() {
    await this.applyPinned(await this.client.getPinned());
  }

  /** Reconciles local conversation pin flags against a server-supplied pinned list. */
  async applyPinned(pinned: PinnedPeers) {
    const isPinned = (peer: Peer) => (peer.scene === 'friend' ? pinned.friends : pinned.groups).includes(peer.uin);
    const rows = await this.db.selectFrom('cecilia_conversations').select(['scene', 'peer_uin', 'pinned']).execute();
    for (const row of rows) {
      // Dataline pins are local-only because QQ's server pin list only covers friends and groups.
      if (row.scene === 'dataline') continue;
      const peer: Peer = { scene: row.scene, uin: row.peer_uin };
      const shouldPin = isPinned(peer);
      if ((row.pinned === 1) !== shouldPin) await this.setPinned(peer, shouldPin);
    }
    // Pinned conversations show up even before they have a message here.
    const known = new Set(rows.map((row) => `${row.scene}:${row.peer_uin}`));
    const missing: Peer[] = [
      ...pinned.friends.map((uin): Peer => ({ scene: 'friend', uin })),
      ...pinned.groups.map((uin): Peer => ({ scene: 'group', uin })),
    ].filter((peer) => !known.has(`${peer.scene}:${peer.uin}`));
    for (const peer of missing) {
      await this.setPinned(peer, true);
    }
  }

  /** Reconciles one group conversation row with a RegisterProxy `GroupNode` and its synced messages. */
  applySyncGroup(node: SyncGroupNode, latest: ChatMessage | undefined, batchMessages: ChatMessage[]) {
    const peer: Peer = { scene: 'group', uin: node.groupUin };
    return this.enqueue(peer, async () => {
      const existing = await this.find(peer);
      const syncLastSeq = Math.max(node.lastMsgSeq, maxSeq(batchMessages));
      if (!existing && syncLastSeq === 0 && node.lastMsgTime === 0 && batchMessages.length === 0) return;

      const name = this.contacts.nameOf(peer) ?? (node.groupName || existing?.name || String(peer.uin));
      const muted = this.mutedFlag(peer, isGroupMuted({ msgMask: node.msgMask }) ? 1 : 0);
      const assistant = this.assistantFlag(peer, isGroupAssistant({ msgMask: node.msgMask }) ? 1 : 0);
      const shielded = this.shieldedFlag(peer, isGroupShielded({ msgMask: node.msgMask }) ? 1 : 0);

      const pendingRead = existing ? undefined : this.takePendingRemoteRead(peer);
      const existingReadSeq = Math.max(existing?.read_seq ?? 0, pendingRead?.readSeq ?? 0);
      const existingReadTime = Math.max(existing?.read_time ?? 0, pendingRead?.readTime ?? 0);
      const readSeq = Math.max(existingReadSeq, node.readSeq);
      const nextReadDirty = node.readSeq >= existingReadSeq ? 0 : (existing?.read_dirty ?? 0);

      // A newer live message already landed while sync was in flight; refresh metadata and reconcile read state.
      if (existing && existing.last_seq > syncLastSeq) {
        let unread = shielded === 1 ? 0 : existing.unread;
        let at_me_seq = shielded === 1 ? 0 : existing.at_me_seq;
        let reply_me_seq = shielded === 1 ? 0 : existing.reply_me_seq;
        let at_all_seq = shielded === 1 ? 0 : existing.at_all_seq;
        let first_unread_seq = shielded === 1 ? 0 : existing.first_unread_seq;
        if (shielded === 0 && readSeq >= existing.last_seq) {
          unread = 0;
          at_me_seq = 0;
          reply_me_seq = 0;
          at_all_seq = 0;
          first_unread_seq = 0;
        } else if (shielded === 0 && readSeq > existing.read_seq) {
          if (at_me_seq > 0 && at_me_seq <= readSeq) at_me_seq = 0;
          if (reply_me_seq > 0 && reply_me_seq <= readSeq) reply_me_seq = 0;
          if (at_all_seq > 0 && at_all_seq <= readSeq) at_all_seq = 0;
          if (unread > 0) {
            unread = await this.countUnreadAfter(peer, readSeq, existing.last_seq, unread);
            if (unread === 0) {
              at_me_seq = 0;
              reply_me_seq = 0;
              at_all_seq = 0;
              first_unread_seq = 0;
            } else if (first_unread_seq === 0 || first_unread_seq <= readSeq) {
              first_unread_seq = await this.firstUnreadAfter(peer, readSeq, existing.last_seq);
            }
          }
        }
        if (
          name !== existing.name ||
          muted !== existing.muted ||
          assistant !== existing.assistant ||
          shielded !== existing.shielded ||
          unread !== existing.unread ||
          at_me_seq !== existing.at_me_seq ||
          reply_me_seq !== existing.reply_me_seq ||
          at_all_seq !== existing.at_all_seq ||
          first_unread_seq !== existing.first_unread_seq ||
          readSeq !== existing.read_seq ||
          nextReadDirty !== existing.read_dirty
        ) {
          await this.save({
            ...existing,
            name,
            muted,
            assistant,
            shielded,
            unread,
            at_me_seq,
            reply_me_seq,
            at_all_seq,
            first_unread_seq,
            read_seq: readSeq,
            read_dirty: nextReadDirty,
          });
          if (existing.unread > 0 && unread === 0) {
            this.ctx.emit('store/alert-dismiss', { peer });
          }
        }
        return;
      }

      const latestSent = latest && latest.seq !== null ? latest : undefined;
      const nextLastSeq = Math.max(existing?.last_seq ?? 0, syncLastSeq, latestSent?.seq ?? 0);
      const nextLastSeqTime =
        latestSent && latestSent.seq === nextLastSeq && latestSent.time > 0
          ? latestSent.time
          : Math.max(existing?.last_seq_time ?? 0, node.lastMsgTime);
      const nextTime = Math.max(existing?.time ?? 0, nextLastSeqTime, latestSent?.time ?? 0);
      const nextPreview = latestSent ? this.previewOf(latestSent) : undefined;
      const shouldUpdateSummary =
        latestSent !== undefined &&
        latestSent.seq !== null &&
        (existing === undefined ||
          latestSent.seq > existing.summary_seq ||
          (existing.summary === '' && nextPreview !== undefined && nextPreview.summary !== ''));
      const nextSummary =
        shouldUpdateSummary && nextPreview !== undefined ? nextPreview.summary : (existing?.summary ?? '');
      const nextSummarySeq = shouldUpdateSummary
        ? Math.max(existing?.summary_seq ?? 0, latestSent.seq ?? 0)
        : (existing?.summary_seq ?? 0);
      const nextSummarySenderUin =
        shouldUpdateSummary && nextPreview !== undefined ? nextPreview.senderUin : (existing?.summary_sender_uin ?? 0);
      const nextSummarySenderName =
        shouldUpdateSummary && nextPreview !== undefined
          ? nextPreview.senderName
          : (existing?.summary_sender_name ?? '');
      const nextSummarySenderHasCard =
        shouldUpdateSummary && nextPreview !== undefined
          ? nextPreview.senderHasCard
          : (existing?.summary_sender_has_card ?? -1);

      const rawGap = Math.max(0, nextLastSeq - readSeq);
      const incomingAfterRead = batchMessages.filter(
        (message) => message.seq !== null && message.seq > readSeq && !message.outgoing && message.status === 'sent',
      );

      let unread: number;
      if (rawGap === 0 || node.allMsgExpired || shielded === 1) {
        unread = 0;
      } else if (batchMessages.length > 0 && (batchMessages[0]?.seq ?? nextLastSeq) <= readSeq + 1) {
        unread = incomingAfterRead.length;
      } else if (existing && existing.last_seq > 0 && existing.last_seq >= readSeq) {
        const incomingPastLocal = batchMessages.filter(
          (message) =>
            message.seq !== null && message.seq > existing.last_seq && !message.outgoing && message.status === 'sent',
        ).length;
        const delta = batchMessages.length > 0 ? incomingPastLocal : Math.max(0, nextLastSeq - existing.last_seq);
        unread = Math.min(rawGap, existing.unread + delta);
      } else if (latestSent?.outgoing && latestSent.seq === nextLastSeq && rawGap === 1) {
        unread = 0;
      } else {
        unread = Math.max(incomingAfterRead.length, rawGap);
      }

      let atMeSeq = existing && existing.at_me_seq > readSeq ? existing.at_me_seq : 0;
      let replyMeSeq = existing && existing.reply_me_seq > readSeq ? existing.reply_me_seq : 0;
      let atAllSeq = existing && existing.at_all_seq > readSeq ? existing.at_all_seq : 0;
      if (unread === 0) {
        atMeSeq = 0;
        replyMeSeq = 0;
        atAllSeq = 0;
      } else {
        const selfUin = this.client.self?.uin;
        for (const message of incomingAfterRead) {
          if (message.seq === null) continue;
          const { atMe, replyMe, atAll } = detectMentions(message, selfUin);
          if (atMe && message.seq > atMeSeq) atMeSeq = message.seq;
          if (replyMe && message.seq > replyMeSeq) replyMeSeq = message.seq;
          if (atAll && message.seq > atAllSeq) atAllSeq = message.seq;
        }
      }

      let firstUnreadSeq = 0;
      if (unread > 0) {
        const earliestIncoming = incomingAfterRead[0]?.seq ?? 0;
        if (existing && existing.unread > 0 && existing.first_unread_seq > readSeq) {
          firstUnreadSeq =
            readSeq === 0 && earliestIncoming > 0
              ? Math.min(existing.first_unread_seq, earliestIncoming)
              : existing.first_unread_seq;
        } else if (batchMessages.length > 0 && (batchMessages[0]?.seq ?? nextLastSeq) <= readSeq + 1) {
          firstUnreadSeq = earliestIncoming || (readSeq > 0 ? readSeq + 1 : 0);
        } else if (readSeq > 0) {
          firstUnreadSeq = readSeq + 1;
        } else if (existing && existing.last_seq > 0 && nextLastSeq > existing.last_seq) {
          const earliestPastLocal = batchMessages.find(
            (message) =>
              message.seq !== null && message.seq > existing.last_seq && !message.outgoing && message.status === 'sent',
          )?.seq;
          firstUnreadSeq =
            batchMessages.length > 0 && (batchMessages[0]?.seq ?? nextLastSeq) <= existing.last_seq + 1
              ? (earliestPastLocal ?? existing.last_seq + 1)
              : existing.last_seq + 1;
        } else {
          firstUnreadSeq = earliestIncoming || Math.max(1, nextLastSeq - unread + 1);
        }
      }

      const row: ConversationRow = {
        scene: peer.scene,
        peer_uin: peer.uin,
        name,
        summary: nextSummary,
        summary_seq: nextSummarySeq,
        summary_sender_uin: nextSummarySenderUin,
        summary_sender_name: nextSummarySenderName,
        summary_sender_has_card: nextSummarySenderHasCard,
        time: nextTime,
        unread,
        pinned: existing?.pinned ?? 0,
        muted,
        assistant,
        shielded,
        last_seq: nextLastSeq,
        last_seq_time: nextLastSeqTime,
        at_me_seq: atMeSeq,
        reply_me_seq: replyMeSeq,
        at_all_seq: atAllSeq,
        first_unread_seq: firstUnreadSeq,
        read_seq: readSeq,
        read_time: existingReadTime,
        read_dirty: nextReadDirty,
      };
      await this.save(row);
      if (existing && existing.unread > 0 && unread === 0) {
        this.ctx.emit('store/alert-dismiss', { peer });
      }
    });
  }

  /** Reconciles one friend conversation row with a RegisterProxy `C2CUinPair` and its synced messages. */
  applySyncFriend(session: SyncFriendSession, latest: ChatMessage | undefined, batchMessages: ChatMessage[]) {
    const peer: Peer = { scene: 'friend', uin: session.peerUin };
    return this.enqueue(peer, async () => {
      const existing = await this.find(peer);
      const syncLastSeq = Math.max(session.lastMsgSeq, maxSeq(batchMessages));
      if (!existing && syncLastSeq === 0 && session.lastMsgTime === 0 && batchMessages.length === 0) return;

      const name = this.contacts.nameOf(peer) ?? existing?.name ?? String(peer.uin);
      const muted = this.mutedFlag(peer, existing?.muted ?? 0);

      const pendingRead = existing ? undefined : this.takePendingRemoteRead(peer);
      const existingReadSeq = Math.max(existing?.read_seq ?? 0, pendingRead?.readSeq ?? 0);
      const existingReadTime = Math.max(existing?.read_time ?? 0, pendingRead?.readTime ?? 0);

      // A newer live message already landed while sync was in flight; refresh metadata and reconcile read state.
      if (existing && existing.last_seq > syncLastSeq) {
        let sessionReadSeq = Math.max(session.lastReadSeq, 0);
        if (sessionReadSeq === 0 && session.lastReadTime > 0) {
          sessionReadSeq =
            existing.last_seq_time > 0 && session.lastReadTime >= existing.last_seq_time
              ? existing.last_seq
              : await this.latestSeqAtOrBeforeTime(peer, session.lastReadTime);
        }
        let nextReadSeq = Math.max(existingReadSeq, sessionReadSeq);
        const nextReadTime = Math.max(existingReadTime, session.lastReadTime);
        const serverCaughtUp =
          (sessionReadSeq > 0 && sessionReadSeq >= existingReadSeq) ||
          (session.lastReadSeq === 0 &&
            session.lastReadTime > 0 &&
            session.lastReadTime >= existingReadTime &&
            existing.last_seq_time > 0 &&
            session.lastReadTime >= existing.last_seq_time);
        const nextReadDirty = serverCaughtUp ? 0 : existing.read_dirty;
        const fullyRead =
          (nextReadSeq > 0 && nextReadSeq >= existing.last_seq) ||
          (nextReadTime > 0 &&
            existing.last_seq_time > 0 &&
            (nextReadSeq === 0 ? nextReadTime >= existing.last_seq_time : nextReadTime > existing.last_seq_time));
        let unread = existing.unread;
        let firstUnreadSeq = existing.first_unread_seq;
        if (fullyRead) {
          unread = 0;
          firstUnreadSeq = 0;
          nextReadSeq = Math.max(nextReadSeq, existing.last_seq);
        } else if (nextReadSeq > existing.read_seq && unread > 0) {
          unread = await this.countUnreadAfter(peer, nextReadSeq, existing.last_seq, unread);
          if (unread === 0) {
            firstUnreadSeq = 0;
          } else if (firstUnreadSeq === 0 || firstUnreadSeq <= nextReadSeq) {
            firstUnreadSeq = await this.firstUnreadAfter(peer, nextReadSeq, existing.last_seq);
          }
        }
        if (
          name !== existing.name ||
          muted !== existing.muted ||
          unread !== existing.unread ||
          firstUnreadSeq !== existing.first_unread_seq ||
          nextReadSeq !== existing.read_seq ||
          nextReadTime !== existing.read_time ||
          nextReadDirty !== existing.read_dirty
        ) {
          await this.save({
            ...existing,
            name,
            muted,
            unread,
            first_unread_seq: firstUnreadSeq,
            read_seq: nextReadSeq,
            read_time: nextReadTime,
            read_dirty: nextReadDirty,
          });
          if (existing.unread > 0 && unread === 0) {
            this.ctx.emit('store/alert-dismiss', { peer });
          }
        }
        return;
      }

      const latestSent = latest && latest.seq !== null ? latest : undefined;
      const nextLastSeq = Math.max(existing?.last_seq ?? 0, syncLastSeq, latestSent?.seq ?? 0);
      const nextLastSeqTime =
        latestSent && latestSent.seq === nextLastSeq && latestSent.time > 0
          ? latestSent.time
          : Math.max(existing?.last_seq_time ?? 0, session.lastMsgTime);
      const nextTime = Math.max(existing?.time ?? 0, nextLastSeqTime, latestSent?.time ?? 0);
      const nextPreview = latestSent ? this.previewOf(latestSent) : undefined;
      const shouldUpdateSummary =
        latestSent !== undefined &&
        latestSent.seq !== null &&
        (existing === undefined ||
          latestSent.seq > existing.summary_seq ||
          (existing.summary === '' && nextPreview !== undefined && nextPreview.summary !== ''));
      const nextSummary =
        shouldUpdateSummary && nextPreview !== undefined ? nextPreview.summary : (existing?.summary ?? '');
      const nextSummarySeq = shouldUpdateSummary
        ? Math.max(existing?.summary_seq ?? 0, latestSent.seq ?? 0)
        : (existing?.summary_seq ?? 0);
      const nextSummarySenderUin =
        shouldUpdateSummary && nextPreview !== undefined ? nextPreview.senderUin : (existing?.summary_sender_uin ?? 0);
      const nextSummarySenderName =
        shouldUpdateSummary && nextPreview !== undefined
          ? nextPreview.senderName
          : (existing?.summary_sender_name ?? '');
      const nextSummarySenderHasCard =
        shouldUpdateSummary && nextPreview !== undefined
          ? nextPreview.senderHasCard
          : (existing?.summary_sender_has_card ?? -1);

      let sessionReadSeq = Math.max(session.lastReadSeq, 0);
      if (sessionReadSeq === 0 && session.lastReadTime > 0) {
        sessionReadSeq =
          nextLastSeq > 0 && nextLastSeqTime > 0 && session.lastReadTime >= nextLastSeqTime
            ? nextLastSeq
            : await this.latestSeqAtOrBeforeTime(peer, session.lastReadTime);
      }
      let effectiveReadSeq = Math.max(existingReadSeq, sessionReadSeq);
      const effectiveReadTime = Math.max(existingReadTime, session.lastReadTime);
      const serverCaughtUp =
        (sessionReadSeq > 0 && sessionReadSeq >= existingReadSeq) ||
        (session.lastReadSeq === 0 &&
          session.lastReadTime > 0 &&
          session.lastReadTime >= existingReadTime &&
          (nextLastSeq === 0 || (nextLastSeqTime > 0 && session.lastReadTime >= nextLastSeqTime)));
      const nextReadDirty = serverCaughtUp ? 0 : (existing?.read_dirty ?? 0);

      const isReadBySeq = effectiveReadSeq > 0 && effectiveReadSeq >= nextLastSeq;
      const isReadByTime =
        effectiveReadTime > 0 &&
        nextLastSeqTime > 0 &&
        (effectiveReadSeq === 0 ? effectiveReadTime >= nextLastSeqTime : effectiveReadTime > nextLastSeqTime);

      let unread: number;
      let firstUnreadSeq = 0;
      if (isReadBySeq || isReadByTime) {
        unread = 0;
        if (nextLastSeq > 0) effectiveReadSeq = Math.max(effectiveReadSeq, nextLastSeq);
      } else {
        const incomingAfterRead = batchMessages.filter(
          (message) =>
            message.seq !== null &&
            !message.outgoing &&
            message.status === 'sent' &&
            (effectiveReadSeq > 0 ? message.seq > effectiveReadSeq : message.time > effectiveReadTime),
        );
        if (session.isComplete && batchMessages.length > 0) {
          unread = incomingAfterRead.length;
        } else if (existing && existing.last_seq > 0 && existing.last_seq >= effectiveReadSeq) {
          const incomingPastLocal = batchMessages.filter(
            (message) =>
              message.seq !== null && message.seq > existing.last_seq && !message.outgoing && message.status === 'sent',
          ).length;
          unread = existing.unread + incomingPastLocal;
        } else if (incomingAfterRead.length > 0) {
          unread = incomingAfterRead.length;
        } else if (latestSent?.outgoing && latestSent.seq === nextLastSeq) {
          unread = 0;
        } else if (effectiveReadSeq > 0 && nextLastSeq > effectiveReadSeq) {
          unread = nextLastSeq - effectiveReadSeq;
        } else {
          unread = existing?.unread ?? 0;
        }

        if (unread > 0) {
          const earliestIncoming = incomingAfterRead[0]?.seq ?? 0;
          if (existing && existing.unread > 0 && existing.first_unread_seq > effectiveReadSeq) {
            firstUnreadSeq =
              effectiveReadSeq === 0 && earliestIncoming > 0
                ? Math.min(existing.first_unread_seq, earliestIncoming)
                : existing.first_unread_seq;
          } else if (session.isComplete && batchMessages.length > 0) {
            firstUnreadSeq = earliestIncoming || (effectiveReadSeq > 0 ? effectiveReadSeq + 1 : 0);
          } else if (existing && existing.last_seq > 0 && existing.last_seq >= effectiveReadSeq) {
            const earliestPastLocal = batchMessages.find(
              (message) =>
                message.seq !== null &&
                message.seq > existing.last_seq &&
                !message.outgoing &&
                message.status === 'sent',
            )?.seq;
            firstUnreadSeq =
              earliestPastLocal ??
              (nextLastSeq > existing.last_seq
                ? existing.last_seq + 1
                : effectiveReadSeq > 0
                  ? effectiveReadSeq + 1
                  : 0);
          } else if (
            effectiveReadSeq > 0 &&
            (batchMessages.length === 0 || (batchMessages[0]?.seq ?? nextLastSeq) > effectiveReadSeq + 1)
          ) {
            firstUnreadSeq = effectiveReadSeq + 1;
          } else {
            firstUnreadSeq = earliestIncoming || (effectiveReadSeq > 0 ? effectiveReadSeq + 1 : 0);
          }
        }
      }

      const row: ConversationRow = {
        scene: peer.scene,
        peer_uin: peer.uin,
        name,
        summary: nextSummary,
        summary_seq: nextSummarySeq,
        summary_sender_uin: nextSummarySenderUin,
        summary_sender_name: nextSummarySenderName,
        summary_sender_has_card: nextSummarySenderHasCard,
        time: nextTime,
        unread,
        pinned: existing?.pinned ?? 0,
        muted,
        assistant: 0,
        shielded: 0,
        last_seq: nextLastSeq,
        last_seq_time: nextLastSeqTime,
        at_me_seq: 0,
        reply_me_seq: 0,
        at_all_seq: 0,
        first_unread_seq: firstUnreadSeq,
        read_seq: effectiveReadSeq,
        read_time: effectiveReadTime,
        read_dirty: nextReadDirty,
      };
      await this.save(row);
      if (existing && existing.unread > 0 && unread === 0) {
        this.ctx.emit('store/alert-dismiss', { peer });
      }
    });
  }

  /** Reconciles one cross-device Dataline conversation row after offline sync ingested new messages. */
  applySyncDataline(peer: Peer, insertedMessages: ChatMessage[], latest: ChatMessage | undefined) {
    return this.enqueue(peer, async () => {
      const existing = await this.find(peer);
      if (!existing && !latest && insertedMessages.length === 0) return;

      const latestSent = latest && latest.seq !== null ? latest : undefined;
      const nextLastSeq = Math.max(existing?.last_seq ?? 0, latestSent?.seq ?? 0);
      const nextLastSeqTime =
        latestSent && latestSent.seq === nextLastSeq && latestSent.time > 0
          ? latestSent.time
          : (existing?.last_seq_time ?? 0);
      const nextTime = Math.max(existing?.time ?? 0, nextLastSeqTime, latestSent?.time ?? 0);
      const nextPreview = latestSent ? this.previewOf(latestSent) : undefined;
      const shouldUpdateSummary =
        latestSent !== undefined &&
        latestSent.seq !== null &&
        (existing === undefined ||
          latestSent.seq > existing.summary_seq ||
          (existing.summary === '' && nextPreview !== undefined && nextPreview.summary !== ''));
      const nextSummary =
        shouldUpdateSummary && nextPreview !== undefined ? nextPreview.summary : (existing?.summary ?? '');
      const nextSummarySeq = shouldUpdateSummary
        ? Math.max(existing?.summary_seq ?? 0, latestSent.seq ?? 0)
        : (existing?.summary_seq ?? 0);

      const newIncoming = insertedMessages.filter(
        (message) => message.seq !== null && !message.outgoing && message.status === 'sent',
      );
      const unread = (existing?.unread ?? 0) + newIncoming.length;
      const firstUnreadSeq =
        unread === 0
          ? 0
          : existing && existing.unread > 0 && existing.first_unread_seq > 0
            ? existing.first_unread_seq
            : (newIncoming[0]?.seq ?? 0);
      const readSeq =
        unread === 0 && nextLastSeq > 0 ? Math.max(existing?.read_seq ?? 0, nextLastSeq) : (existing?.read_seq ?? 0);
      const readTime =
        unread === 0 && nextLastSeqTime > 0
          ? Math.max(existing?.read_time ?? 0, nextLastSeqTime)
          : (existing?.read_time ?? 0);

      await this.save({
        scene: 'dataline',
        peer_uin: peer.uin,
        name: datalineNameOf(peer.uin),
        summary: nextSummary,
        summary_seq: nextSummarySeq,
        summary_sender_uin: 0,
        summary_sender_name: '',
        summary_sender_has_card: -1,
        time: nextTime,
        unread,
        pinned: existing?.pinned ?? 0,
        muted: 0,
        assistant: 0,
        shielded: 0,
        last_seq: nextLastSeq,
        last_seq_time: nextLastSeqTime,
        at_me_seq: 0,
        reply_me_seq: 0,
        at_all_seq: 0,
        first_unread_seq: firstUnreadSeq,
        read_seq: readSeq,
        read_time: readTime,
        read_dirty: 0,
      });
    });
  }

  private async save(row: ConversationRow) {
    await this.db
      .insertInto('cecilia_conversations')
      .values(row)
      .onConflict((conflict) =>
        conflict.columns(['scene', 'peer_uin']).doUpdateSet({
          name: row.name,
          summary: row.summary,
          summary_seq: row.summary_seq,
          summary_sender_uin: row.summary_sender_uin,
          summary_sender_name: row.summary_sender_name,
          summary_sender_has_card: row.summary_sender_has_card,
          time: row.time,
          unread: row.unread,
          pinned: row.pinned,
          muted: row.muted,
          assistant: row.assistant,
          shielded: row.shielded,
          last_seq: row.last_seq,
          last_seq_time: row.last_seq_time,
          at_me_seq: row.at_me_seq,
          reply_me_seq: row.reply_me_seq,
          at_all_seq: row.at_all_seq,
          first_unread_seq: row.first_unread_seq,
          read_seq: row.read_seq,
          read_time: row.read_time,
          read_dirty: row.read_dirty,
        }),
      )
      .execute();
    this.ctx.emit('store/conversation', this.toPublicConversation(row));
  }

  dispose() {
    this.disposed = true;
    for (const state of this.readReports.values()) {
      clearTimeout(state.timer);
      state.timer = undefined;
    }
    this.readReports.clear();
    this.pendingRemoteReads.clear();
  }
}
