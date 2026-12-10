import { serviceToken } from '@fraqjs/kernel';
import type { KyselyService } from '@fraqjs/plugin-kysely';

import type { ChatClient, PinnedPeers } from '#core/client/service.ts';
import type { ContactService } from '#core/contacts/service.ts';
import type { ChatContext } from '#core/context.ts';
import type { AlertMentionKind, MessageAlert } from '#core/model/alert.ts';
import { type Conversation, isGroupAssistant, isGroupMuted, isGroupShielded } from '#core/model/contact.ts';
import { type ChatMessage, noticeSegment, recallNotice } from '#core/model/message.ts';
import { type Peer, peerKey } from '#core/model/peer.ts';
import { formatNoticeText, summarize } from '#core/model/segment.ts';
import type { SyncFriendSession, SyncGroupNode } from '#core/model/sync.ts';
import { type ConversationRow, toConversation } from './schema.ts';

function preview(message: ChatMessage): string {
  const notice = recallNotice(message);
  if (notice !== undefined) return notice;
  const noticeSeg = noticeSegment(message);
  if (noticeSeg !== undefined) return formatNoticeText(noticeSeg);
  const text = summarize(message.segments);
  return message.peer.scene === 'group' && !message.outgoing ? `${message.sender.name}: ${text}` : text;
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

function maxSeq(messages: readonly ChatMessage[]): number {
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
  private enqueue<T>(peer: Peer, task: () => Promise<T>): Promise<T> {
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

  /** Pinned first, then by the time of the last message. */
  async list(): Promise<Conversation[]> {
    const rows = await this.db
      .selectFrom('cecilia_conversations')
      .selectAll()
      .orderBy('pinned', 'desc')
      .orderBy('time', 'desc')
      .execute();
    return rows.map(toConversation);
  }

  private find(peer: Peer) {
    return this.db
      .selectFrom('cecilia_conversations')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .executeTakeFirst();
  }

  private mutedFlag(peer: Peer, fallback = 0): number {
    const muted = this.contacts.isMuted(peer);
    return muted === undefined ? fallback : muted ? 1 : 0;
  }

  private assistantFlag(peer: Peer, fallback = 0): number {
    const assistant = this.contacts.isAssistant(peer);
    return assistant === undefined ? fallback : assistant ? 1 : 0;
  }

  private shieldedFlag(peer: Peer, fallback = 0): number {
    const shielded = this.contacts.isShielded(peer);
    return shielded === undefined ? fallback : shielded ? 1 : 0;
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
      const shielded = this.shieldedFlag(peer, existing?.shielded ?? 0);
      const isNew = message.seq !== null && message.seq > (existing?.last_seq ?? 0);
      const counts = isNew && !message.outgoing && message.status === 'sent' && shielded === 0;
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
      const row: ConversationRow = {
        scene: peer.scene,
        peer_uin: peer.uin,
        name: this.contacts.nameOf(peer) ?? existing?.name ?? String(peer.uin),
        summary: preview(message),
        summary_seq: nextSummarySeq,
        time: Math.max(message.time, existing?.time ?? 0),
        unread: shielded === 1 ? 0 : (existing?.unread ?? 0) + (counts ? 1 : 0),
        pinned: existing?.pinned ?? 0,
        muted: this.mutedFlag(peer, existing?.muted ?? 0),
        assistant: this.assistantFlag(peer, existing?.assistant ?? 0),
        shielded,
        last_seq: isNew ? (message.seq ?? 0) : (existing?.last_seq ?? 0),
        last_seq_time: isNew ? message.time : (existing?.last_seq_time ?? 0),
        at_me_seq: counts && atMe ? (message.seq ?? 0) : existingAtMe,
        reply_me_seq: counts && replyMe ? (message.seq ?? 0) : existingReplyMe,
        at_all_seq: counts && atAll ? (message.seq ?? 0) : existingAtAll,
      };
      await this.save(row);
      if (recalledSeq !== null) {
        this.ctx.emit('store/alert-dismiss', { peer, seq: recalledSeq });
        return;
      }
      if (counts && message.seq !== null) {
        const mention: AlertMentionKind | undefined = atMe
          ? 'at-me'
          : replyMe
            ? 'reply-me'
            : atAll
              ? 'at-all'
              : undefined;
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
          const alert: MessageAlert = {
            peer,
            seq: message.seq,
            time: message.time,
            conversationName: row.name,
            senderName: resolvedSenderName,
            senderUin: message.sender.uin,
            body: summarize(message.segments).trim() || '[新消息]',
            ...(mention !== undefined ? { mention } : {}),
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
        const summary = preview(latest);
        const time = latest.time;
        const summarySeq = latest.seq ?? latest.anchorSeq ?? existing.summary_seq;
        if (summary !== existing.summary || time !== existing.time || summarySeq !== existing.summary_seq) {
          await this.save({ ...existing, summary, summary_seq: summarySeq, time });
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
      if (existing.summary !== '' || existing.time !== existing.last_seq_time || existing.summary_seq !== 0) {
        await this.save({ ...existing, summary: '', summary_seq: 0, time: existing.last_seq_time });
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
      const nextSummary = preview(message);
      if (
        existing &&
        seq <= existing.last_seq &&
        seq <= existing.summary_seq &&
        (existing.summary !== '' || nextSummary === '')
      ) {
        return;
      }
      const advancesLastSeq = seq > (existing?.last_seq ?? 0);
      const nextLastSeq = advancesLastSeq ? seq : (existing?.last_seq ?? 0);
      const nextLastSeqTime = advancesLastSeq
        ? message.time
        : seq === existing?.last_seq
          ? Math.max(message.time, existing.last_seq_time)
          : (existing?.last_seq_time ?? 0);
      const row: ConversationRow = {
        scene: peer.scene,
        peer_uin: peer.uin,
        name: this.contacts.nameOf(peer) ?? existing?.name ?? String(peer.uin),
        summary: nextSummary,
        summary_seq: Math.max(existing?.summary_seq ?? 0, seq),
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
      };
      await this.save(row);
    });
  }

  async markRead(peer: Peer) {
    const marked = await this.enqueue(peer, async () => {
      const existing = await this.find(peer);
      if (
        !existing ||
        (existing.unread === 0 && existing.at_me_seq === 0 && existing.reply_me_seq === 0 && existing.at_all_seq === 0)
      ) {
        return undefined;
      }
      await this.save({ ...existing, unread: 0, at_me_seq: 0, reply_me_seq: 0, at_all_seq: 0 });
      return existing;
    });
    if (marked) {
      this.ctx.emit('store/alert-dismiss', { peer });
    }
    if (marked && marked.unread > 0 && this.client.loginState.kind === 'online' && marked.last_seq > 0) {
      try {
        await this.client.markRead(peer, marked.last_seq, marked.last_seq_time);
      } catch (error) {
        this.ctx.logger.warn(`Cannot mark ${peer.scene} ${peer.uin} as read on the server`, error);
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
      .where('pinned', '=', 0)
      .where('unread', '>', 0)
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
      if (
        name !== existing.name ||
        muted !== existing.muted ||
        assistant !== existing.assistant ||
        shielded !== existing.shielded ||
        unread !== existing.unread ||
        at_me_seq !== existing.at_me_seq ||
        reply_me_seq !== existing.reply_me_seq ||
        at_all_seq !== existing.at_all_seq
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
        });
      }
    });
  }

  /** Pins or unpins a conversation on the server and updates local state. */
  async updatePinned(peer: Peer, pinned: boolean): Promise<void> {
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
      await this.save({
        scene: peer.scene,
        peer_uin: peer.uin,
        name: this.contacts.nameOf(peer) ?? String(peer.uin),
        summary: '',
        summary_seq: 0,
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

      // A newer live message already landed while sync was in flight; only refresh metadata.
      if (existing && existing.last_seq > syncLastSeq) {
        const unread = shielded === 1 ? 0 : existing.unread;
        const at_me_seq = shielded === 1 ? 0 : existing.at_me_seq;
        const reply_me_seq = shielded === 1 ? 0 : existing.reply_me_seq;
        const at_all_seq = shielded === 1 ? 0 : existing.at_all_seq;
        if (
          name !== existing.name ||
          muted !== existing.muted ||
          assistant !== existing.assistant ||
          shielded !== existing.shielded ||
          unread !== existing.unread ||
          at_me_seq !== existing.at_me_seq ||
          reply_me_seq !== existing.reply_me_seq ||
          at_all_seq !== existing.at_all_seq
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
          });
        }
        return;
      }

      const latestSent = latest && latest.seq !== null ? latest : undefined;
      const nextLastSeq = Math.max(existing?.last_seq ?? 0, syncLastSeq, latestSent?.seq ?? 0);
      const nextLastSeqTime =
        latestSent && latestSent.seq === nextLastSeq
          ? latestSent.time
          : Math.max(existing?.last_seq_time ?? 0, node.lastMsgTime);
      const nextTime = Math.max(existing?.time ?? 0, nextLastSeqTime, latestSent?.time ?? 0);
      const nextPreview = latestSent ? preview(latestSent) : undefined;
      const shouldUpdateSummary =
        latestSent !== undefined &&
        latestSent.seq !== null &&
        (existing === undefined ||
          latestSent.seq > existing.summary_seq ||
          (existing.summary === '' && nextPreview !== ''));
      const nextSummary = shouldUpdateSummary && nextPreview !== undefined ? nextPreview : (existing?.summary ?? '');
      const nextSummarySeq = shouldUpdateSummary
        ? Math.max(existing?.summary_seq ?? 0, latestSent.seq ?? 0)
        : (existing?.summary_seq ?? 0);

      const readSeq = node.readSeq;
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

      const row: ConversationRow = {
        scene: peer.scene,
        peer_uin: peer.uin,
        name,
        summary: nextSummary,
        summary_seq: nextSummarySeq,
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

      // A newer live message already landed while sync was in flight; only refresh metadata.
      if (existing && existing.last_seq > syncLastSeq) {
        if (name !== existing.name || muted !== existing.muted) {
          await this.save({ ...existing, name, muted });
        }
        return;
      }

      const latestSent = latest && latest.seq !== null ? latest : undefined;
      const nextLastSeq = Math.max(existing?.last_seq ?? 0, syncLastSeq, latestSent?.seq ?? 0);
      const nextLastSeqTime =
        latestSent && latestSent.seq === nextLastSeq
          ? latestSent.time
          : Math.max(existing?.last_seq_time ?? 0, session.lastMsgTime);
      const nextTime = Math.max(existing?.time ?? 0, nextLastSeqTime, latestSent?.time ?? 0);
      const nextPreview = latestSent ? preview(latestSent) : undefined;
      const shouldUpdateSummary =
        latestSent !== undefined &&
        latestSent.seq !== null &&
        (existing === undefined ||
          latestSent.seq > existing.summary_seq ||
          (existing.summary === '' && nextPreview !== ''));
      const nextSummary = shouldUpdateSummary && nextPreview !== undefined ? nextPreview : (existing?.summary ?? '');
      const nextSummarySeq = shouldUpdateSummary
        ? Math.max(existing?.summary_seq ?? 0, latestSent.seq ?? 0)
        : (existing?.summary_seq ?? 0);

      const isReadBySeq = session.lastReadSeq > 0 && session.lastReadSeq >= nextLastSeq;
      const isReadByTime = session.lastReadTime > 0 && nextLastSeqTime > 0 && session.lastReadTime >= nextLastSeqTime;

      let unread: number;
      if (isReadBySeq || isReadByTime) {
        unread = 0;
      } else {
        const incomingAfterRead = batchMessages.filter(
          (message) =>
            message.seq !== null &&
            !message.outgoing &&
            message.status === 'sent' &&
            (session.lastReadSeq > 0 ? message.seq > session.lastReadSeq : message.time > session.lastReadTime),
        );
        if (session.isComplete && batchMessages.length > 0) {
          unread = incomingAfterRead.length;
        } else if (existing && existing.last_seq > 0 && existing.last_seq >= session.lastReadSeq) {
          const incomingPastLocal = batchMessages.filter(
            (message) =>
              message.seq !== null && message.seq > existing.last_seq && !message.outgoing && message.status === 'sent',
          ).length;
          unread = existing.unread + incomingPastLocal;
        } else if (incomingAfterRead.length > 0) {
          unread = incomingAfterRead.length;
        } else if (latestSent?.outgoing && latestSent.seq === nextLastSeq) {
          unread = 0;
        } else if (session.lastReadSeq > 0 && nextLastSeq > session.lastReadSeq) {
          unread = nextLastSeq - session.lastReadSeq;
        } else {
          unread = existing?.unread ?? 0;
        }
      }

      const row: ConversationRow = {
        scene: peer.scene,
        peer_uin: peer.uin,
        name,
        summary: nextSummary,
        summary_seq: nextSummarySeq,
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
      };
      await this.save(row);
      if (existing && existing.unread > 0 && unread === 0) {
        this.ctx.emit('store/alert-dismiss', { peer });
      }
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
        }),
      )
      .execute();
    this.ctx.emit('store/conversation', toConversation(row));
  }
}
