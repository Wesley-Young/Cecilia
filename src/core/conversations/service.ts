import { serviceToken } from '@fraqjs/kernel';
import type { KyselyService } from '@fraqjs/plugin-kysely';

import type { ChatClient } from '#core/client/service.ts';
import type { ContactService } from '#core/contacts/service.ts';
import type { ChatContext } from '#core/context.ts';
import type { Conversation } from '#core/model/contact.ts';
import { type ChatMessage, nudgeSegment, recallNotice } from '#core/model/message.ts';
import { type Peer, peerKey } from '#core/model/peer.ts';
import { formatNudgeText, summarize } from '#core/model/segment.ts';
import { type ConversationRow, toConversation } from './schema.ts';

function preview(message: ChatMessage): string {
  const notice = recallNotice(message);
  if (notice !== undefined) return notice;
  const nudge = nudgeSegment(message);
  if (nudge !== undefined) return formatNudgeText(nudge);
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
          if (message.seq !== existing.last_seq) {
            if (!clearedAtMe && !clearedReplyMe && !clearedAtAll) return;
            await this.save({
              ...existing,
              at_me_seq: clearedAtMe ? 0 : existing.at_me_seq,
              reply_me_seq: clearedReplyMe ? 0 : existing.reply_me_seq,
              at_all_seq: clearedAtAll ? 0 : existing.at_all_seq,
            });
            return;
          }
        } else if (message.seq !== null) {
          if (message.seq < existing.last_seq) return;
        } else {
          if (message.anchorSeq !== null && message.anchorSeq < existing.last_seq) return;
          if (message.time < existing.time) return;
        }
      }
      const isNew = message.seq !== null && message.seq > (existing?.last_seq ?? 0);
      const counts = isNew && !message.outgoing && message.status === 'sent';
      const { atMe, replyMe, atAll } = counts
        ? detectMentions(message, this.client.self?.uin)
        : { atMe: false, replyMe: false, atAll: false };
      const recalledSeq = message.status === 'recalled' ? message.seq : null;
      const existingAtMe = existing && recalledSeq === existing.at_me_seq ? 0 : (existing?.at_me_seq ?? 0);
      const existingReplyMe = existing && recalledSeq === existing.reply_me_seq ? 0 : (existing?.reply_me_seq ?? 0);
      const existingAtAll = existing && recalledSeq === existing.at_all_seq ? 0 : (existing?.at_all_seq ?? 0);
      const row: ConversationRow = {
        scene: peer.scene,
        peer_uin: peer.uin,
        name: this.contacts.nameOf(peer) ?? existing?.name ?? String(peer.uin),
        summary: preview(message),
        time: Math.max(message.time, existing?.time ?? 0),
        unread: (existing?.unread ?? 0) + (counts ? 1 : 0),
        pinned: existing?.pinned ?? 0,
        muted: this.mutedFlag(peer, existing?.muted ?? 0),
        assistant: this.assistantFlag(peer, existing?.assistant ?? 0),
        last_seq: isNew ? (message.seq ?? 0) : (existing?.last_seq ?? 0),
        last_seq_time: isNew ? message.time : (existing?.last_seq_time ?? 0),
        at_me_seq: counts && atMe ? (message.seq ?? 0) : existingAtMe,
        reply_me_seq: counts && replyMe ? (message.seq ?? 0) : existingReplyMe,
        at_all_seq: counts && atAll ? (message.seq ?? 0) : existingAtAll,
      };
      await this.save(row);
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
        if (summary !== existing.summary || time !== existing.time) {
          await this.save({ ...existing, summary, time });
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
      if (existing.summary !== '' || existing.time !== existing.last_seq_time) {
        await this.save({ ...existing, summary: '', time: existing.last_seq_time });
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
      if (existing && seq <= existing.last_seq) return;
      const row: ConversationRow = {
        scene: peer.scene,
        peer_uin: peer.uin,
        name: this.contacts.nameOf(peer) ?? existing?.name ?? String(peer.uin),
        summary: preview(message),
        time: Math.max(message.time, existing?.time ?? 0),
        unread: existing?.unread ?? 0,
        pinned: existing?.pinned ?? 0,
        muted: this.mutedFlag(peer, existing?.muted ?? 0),
        assistant: this.assistantFlag(peer, existing?.assistant ?? 0),
        last_seq: seq,
        last_seq_time: message.time,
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

  /** Updates conversation names, mute states, and assistant flags after the contact list changed. */
  async syncContacts() {
    const rows = await this.db.selectFrom('cecilia_conversations').select(['scene', 'peer_uin']).execute();
    for (const row of rows) {
      await this.syncContact({ scene: row.scene, uin: row.peer_uin });
    }
  }

  /** Updates one conversation's name, mute state, and assistant flag after its contact changed. */
  syncContact(peer: Peer) {
    return this.enqueue(peer, async () => {
      const existing = await this.find(peer);
      if (!existing) return;
      const name = this.contacts.nameOf(peer) || existing.name;
      const muted = this.mutedFlag(peer, existing.muted);
      const assistant = this.assistantFlag(peer, existing.assistant);
      if (name !== existing.name || muted !== existing.muted || assistant !== existing.assistant) {
        await this.save({ ...existing, name, muted, assistant });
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
        time: 0,
        unread: 0,
        pinned: 1,
        muted: this.mutedFlag(peer),
        assistant: this.assistantFlag(peer),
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
    const pinned = await this.client.getPinned();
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

  private async save(row: ConversationRow) {
    await this.db
      .insertInto('cecilia_conversations')
      .values(row)
      .onConflict((conflict) =>
        conflict.columns(['scene', 'peer_uin']).doUpdateSet({
          name: row.name,
          summary: row.summary,
          time: row.time,
          unread: row.unread,
          pinned: row.pinned,
          muted: row.muted,
          assistant: row.assistant,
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
