import { serviceToken } from '@fraqjs/kernel';
import type { KyselyService } from '@fraqjs/plugin-kysely';
import { sql } from 'kysely';

import type { ChatClient } from '#core/client/service.ts';
import type { ContactService } from '#core/contacts/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import type { FaceService } from '#core/faces/service.ts';
import type { GroupEssencePage } from '#core/model/essence.ts';
import type { GroupFileList } from '#core/model/group-file.ts';
import {
  type ChatMessage,
  compareMessages,
  type ForwardedMessage,
  type NudgeEvent,
  type RemoteMessage,
} from '#core/model/message.ts';
import type { Peer } from '#core/model/peer.ts';
import type { GroupReactionEvent, ReactionUser } from '#core/model/reaction.ts';
import { mergeAdjacentTextSegments, type NudgeSegment, type OutgoingSegment } from '#core/model/segment.ts';
import { FileDownloadManager } from './downloads.ts';
import { hasLocalImage, ImageTransfer } from './images.ts';
import { OutgoingCoordinator } from './outgoing.ts';
import { ReactionCoordinator } from './reactions.ts';
import { type MessageRow, toChatMessage } from './schema.ts';

/** The server returns at most this many messages per history request. */
export const historyPageSize = 30;

export interface HistoryPage {
  /** Oldest first. */
  messages: ChatMessage[];
  /** Whether older messages may exist. */
  hasMore: boolean;
}

/**
 * The local message database. Messages from the server and messages sent from here end up as one row each: a sent
 * message is saved before it goes out, and the server's echo is matched to it by `random` (and `clientSeq`, which
 * group echoes leave at 0).
 */
export class ChatStore {
  static readonly token = serviceToken<ChatStore>('cecilia/ChatStore');
  readonly images: ImageTransfer;
  readonly downloads: FileDownloadManager;
  private readonly ctx: ChatContext;
  private readonly kysely: KyselyService;
  private readonly client: ChatClient;
  private readonly contacts: ContactService;
  private readonly faces: FaceService;
  private readonly reactions: ReactionCoordinator;
  private readonly outgoing: OutgoingCoordinator;

  constructor(
    ctx: ChatContext,
    kysely: KyselyService,
    client: ChatClient,
    contacts: ContactService,
    faces: FaceService,
    mediaDir: string,
    downloadsDir: string,
  ) {
    this.ctx = ctx;
    this.kysely = kysely;
    this.client = client;
    this.contacts = contacts;
    this.faces = faces;
    this.images = new ImageTransfer(ctx, kysely, client, mediaDir);
    this.downloads = new FileDownloadManager(ctx, kysely, client, downloadsDir);
    this.reactions = new ReactionCoordinator(ctx, kysely, client, contacts);
    this.outgoing = new OutgoingCoordinator(ctx, kysely, client, faces, this.images, this.reactions, {
      senderName: (peer, uin) => this.senderName(peer, uin),
      withSenderNames: (peer, messages) => this.withSenderNames(peer, messages),
      latestSeq: (peer) => this.latestSeq(peer),
      latestMessage: (peer) => this.latestMessage(peer),
    });
  }

  private get db() {
    return this.kysely.db;
  }

  /**
   * Saves a message from the server. Returns the row when it is new or changed; `live` messages are also announced,
   * while history the caller asked for is not.
   */
  async receive(message: RemoteMessage, live: boolean, snapshotRev?: number): Promise<ChatMessage | undefined> {
    const { peer } = message;
    const segments = mergeAdjacentTextSegments(message.segments);
    const where = this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin);
    const existing = await where.where('seq', '=', message.seq).executeTakeFirst();
    if (existing) {
      // `deliver` may have filled `seq` before the server's copy arrived, leaving local image fileIds behind.
      if (hasLocalImage(existing.segments)) {
        const updated = await this.db
          .updateTable('cecilia_messages')
          .set({ segments: JSON.stringify(segments) })
          .where('id', '=', existing.id)
          .returningAll()
          .executeTakeFirst();
        if (updated && live) {
          const [hydrated] = await this.reactions.hydrate(peer, [toChatMessage(updated)]);
          const saved = hydrated ?? toChatMessage(updated);
          const [named] = await this.withSenderNames(peer, [saved]);
          this.ctx.emit('store/message', named ?? saved);
        }
      }
      if (!live && peer.scene === 'group' && existing.status !== 'recalled' && snapshotRev !== undefined) {
        await this.reactions.applySnapshot(peer.uin, message.seq, message.reactions, snapshotRev, true);
      }
      return undefined;
    }

    const self = this.client.self;
    const outgoing = message.sender.uin === self?.uin;
    let row: MessageRow | undefined;
    if (outgoing && message.random !== 0) {
      let pending = where.where('seq', 'is', null).where('random', '=', message.random);
      if (message.clientSeq !== 0) pending = pending.where('client_seq', '=', message.clientSeq);
      const match = await pending.executeTakeFirst();
      if (match) {
        row = await this.db
          .updateTable('cecilia_messages')
          .set({
            seq: message.seq,
            anchor_seq: null,
            time: message.time,
            segments: JSON.stringify(segments),
            status: 'sent',
            client_seq: message.clientSeq,
          })
          .where('id', '=', match.id)
          .where('seq', 'is', null)
          .returningAll()
          .executeTakeFirst();
      }
    }
    row ??= await this.db
      .insertInto('cecilia_messages')
      .values({
        scene: peer.scene,
        peer_uin: peer.uin,
        seq: message.seq,
        anchor_seq: null,
        time: message.time,
        sender_uin: message.sender.uin,
        sender_name:
          (await this.senderName(peer, message.sender.uin)) ||
          message.sender.name ||
          (outgoing ? self?.nickname : undefined) ||
          String(message.sender.uin),
        segments: JSON.stringify(segments),
        status: 'sent',
        outgoing: outgoing ? 1 : 0,
        client_seq: message.clientSeq,
        random: message.random,
        recall_operator_uin: null,
        recall_operator_name: null,
        recall_by_self: null,
      })
      .onConflict((conflict) => conflict.columns(['scene', 'peer_uin', 'seq']).doNothing())
      .returningAll()
      .executeTakeFirst();
    if (!row) return undefined;
    if (!live && peer.scene === 'group' && row.status !== 'recalled' && snapshotRev !== undefined) {
      await this.reactions.applySnapshot(peer.uin, message.seq, message.reactions, snapshotRev, false);
    }
    const [hydrated] = await this.reactions.hydrate(peer, [toChatMessage(row)]);
    const saved = hydrated ?? toChatMessage(row);
    if (live) {
      const [named] = await this.withSenderNames(peer, [saved]);
      this.ctx.emit('store/message', named ?? saved);
    }
    return saved;
  }

  /** Saves the message as sending and returns it right away; the outcome follows as a `store/message` event. */
  send(peer: Peer, segments: OutgoingSegment[]): Promise<ChatMessage> {
    return this.outgoing.send(peer, segments);
  }

  /** Repeats a sent group message whose segments can all be composed (text, mentions, normal faces, and images). */
  repeat(peer: Peer, messageId: number): Promise<ChatMessage> {
    return this.outgoing.repeat(peer, messageId);
  }

  /** Resends a locally failed outgoing message, moving it to the current tail while delivering. */
  retry(peer: Peer, messageId: number): Promise<ChatMessage> {
    return this.outgoing.retry(peer, messageId);
  }

  /** Deletes a locally failed outgoing message and prunes any unreferenced local image files. */
  deleteFailed(peer: Peer, messageId: number): Promise<void> {
    return this.outgoing.deleteFailed(peer, messageId);
  }

  /** Marks any messages left in `sending` from a previous run as `failed`, since their network requests are gone. */
  failInterrupted(): Promise<void> {
    return this.outgoing.failInterrupted();
  }

  /** Loads the messages inside a forwarded bundle from the server. */
  forwarded(resId: string): Promise<ForwardedMessage[]> {
    return this.client.getForwardedMessages(resId);
  }

  /** Lists folders and files in one directory of a group's shared file system. */
  groupFiles(group: number, folderId = '/'): Promise<GroupFileList> {
    return this.client.getGroupFiles(group, folderId);
  }

  /** Lists one 0-based page of a group's essence messages, filling in system face summaries from the local catalog. */
  async groupEssenceMessages(group: number, pageIndex: number, pageSize: number): Promise<GroupEssencePage> {
    const page = await this.client.getGroupEssenceMessages(group, pageIndex, pageSize);
    return {
      isEnd: page.isEnd,
      messages: page.messages.map((message) => ({
        ...message,
        segments: message.segments.map((segment) =>
          segment.type === 'face' ? { ...segment, summary: this.faces.summaryOf(segment.faceId) } : segment,
        ),
      })),
    };
  }

  async recall(peer: Peer, seq: number, operatorUin?: number) {
    const self = this.client.self;
    const bySelf = operatorUin !== undefined && operatorUin === self?.uin;
    const operatorName =
      operatorUin === undefined
        ? null
        : (await this.senderName(peer, operatorUin)) || (bySelf ? self?.nickname : undefined) || String(operatorUin);
    const row = await this.db
      .updateTable('cecilia_messages')
      .set({
        status: 'recalled',
        recall_operator_uin: operatorUin ?? null,
        recall_operator_name: operatorName,
        recall_by_self: operatorUin === undefined ? null : bySelf ? 1 : 0,
      })
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', '=', seq)
      .where('status', '!=', 'recalled')
      .returningAll()
      .executeTakeFirst();
    if (!row) return;
    if (peer.scene === 'group') await this.reactions.clearMessage(peer.uin, seq);
    const saved = toChatMessage(row);
    const [named] = await this.withSenderNames(peer, [saved]);
    this.ctx.emit('store/message', named ?? saved);
  }

  /** Asks the server to recall a sent message, then marks the local copy recalled. */
  async recallMessage(peer: Peer, seq: number) {
    await this.client.recallMessage(peer, seq);
    await this.recall(peer, seq, this.client.self?.uin);
  }

  /** Saves a server-pushed poke / nudge grey-tip anchored after the conversation's latest server seq. */
  async recordNudge(event: NudgeEvent): Promise<ChatMessage> {
    const self = this.client.self;
    const senderName =
      (await this.senderName(event.peer, event.senderUin)) ||
      (event.senderSelf ? self?.nickname : undefined) ||
      String(event.senderUin);
    const receiverName =
      (await this.senderName(event.peer, event.receiverUin)) ||
      (event.receiverSelf ? self?.nickname : undefined) ||
      String(event.receiverUin);
    const segment: NudgeSegment = {
      type: 'nudge',
      senderUin: event.senderUin,
      senderName,
      receiverUin: event.receiverUin,
      receiverName,
      senderSelf: event.senderSelf,
      receiverSelf: event.receiverSelf,
      action: event.action,
      suffix: event.suffix,
      actionImgUrl: event.actionImgUrl,
    };
    const anchorSeq = await this.latestSeq(event.peer);
    const row = await this.db
      .insertInto('cecilia_messages')
      .values({
        scene: event.peer.scene,
        peer_uin: event.peer.uin,
        seq: null,
        anchor_seq: anchorSeq,
        time: Math.floor(Date.now() / 1000),
        sender_uin: event.senderUin,
        sender_name: senderName,
        segments: JSON.stringify([segment]),
        status: 'sent',
        outgoing: event.senderSelf ? 1 : 0,
        client_seq: null,
        random: null,
        recall_operator_uin: null,
        recall_operator_name: null,
        recall_by_self: null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const message = toChatMessage(row);
    this.ctx.emit('store/message', message);
    return message;
  }

  /** Sends a poke / nudge in a friend or group chat; the server pushes the resulting grey-tip as `client/nudge`. */
  async sendNudge(peer: Peer, targetUin: number): Promise<void> {
    const self = this.client.self;
    if (!self) throw new AppError('precondition_failed', '尚未登录');
    if (peer.scene === 'friend' && targetUin !== peer.uin && targetUin !== self.uin) {
      throw new AppError('bad_request', '只能戳一戳当前好友或自己');
    }
    await this.client.sendNudge(peer, targetUin);
  }

  /** Applies a server-pushed group message reaction delta. */
  applyReactionEvent(event: GroupReactionEvent): Promise<void> {
    return this.reactions.applyPushEvent(event);
  }

  /** Adds or removes this account's emoji reaction on a group message. */
  setReaction(peer: Peer, seq: number, code: string, type: number, isAdd: boolean): Promise<void> {
    if (peer.scene !== 'group') throw new AppError('bad_request', '仅支持群聊消息表情回应');
    return this.reactions.toggleReaction(peer.uin, seq, code, type, isAdd);
  }

  /** Lists the group members who reacted to a message with `(code, type)`, reconciling local summary counts. */
  reactionUsers(peer: Peer, seq: number, code: string, type: number): Promise<ReactionUser[]> {
    if (peer.scene !== 'group') throw new AppError('bad_request', '仅支持群聊消息表情回应');
    return this.reactions.getReactionUsers(peer.uin, seq, code, type);
  }

  dispose() {
    this.downloads.dispose();
  }

  /**
   * A page of history before `before` (the newest when omitted). Local rows come first; the server is asked when
   * online and the newest page is requested (to catch up on what arrived while offline), when the local page is
   * short, or when a group's page has a hole in its seqs.
   */
  async history(peer: Peer, before?: number): Promise<HistoryPage> {
    const online = this.client.loginState.kind === 'online';
    // Fetched alongside the history; the names looked up below wait for it.
    if (online && peer.scene === 'group') void this.contacts.loadMembers(peer.uin);
    let sent = await this.localSentPage(peer, before);
    let remoteCount: number | undefined;
    if (online && (before === undefined || this.incomplete(peer, sent, before))) {
      const snapshotRev = this.reactions.beginSnapshot();
      try {
        const remote = await this.client.getHistory(
          peer,
          historyPageSize,
          before === undefined ? undefined : before - 1,
        );
        remoteCount = remote.length;
        for (const message of remote) await this.receive(message, false, snapshotRev);
        sent = await this.localSentPage(peer, before);
      } catch (error) {
        this.ctx.logger.warn(`Cannot fetch history of ${peer.scene} ${peer.uin}`, error);
      }
    }
    const oldest = sent[0]?.seq ?? undefined;
    // Without an answer from the server, only a full local page suggests there is more.
    const more = remoteCount === undefined ? sent.length === historyPageSize : remoteCount > 0;
    const hasMore = more && oldest !== undefined && oldest > 1;
    // Each unsent row falls into the unique page whose [oldest, before) range covers its anchor_seq; the oldest page
    // (`!hasMore`) omits the lower bound so rows anchored before the first sent message are always included.
    const unsent = await this.localUnsentRange(peer, hasMore ? oldest : undefined, before);
    const local = unsent.length > 0 ? [...sent, ...unsent].sort(compareMessages) : sent;
    const hydrated = await this.reactions.hydrate(peer, local);
    const messages = await this.withSenderNames(peer, hydrated);
    if (before === undefined) {
      const latest = messages.findLast((message) => message.seq !== null);
      if (latest) this.ctx.emit('store/history-latest', latest);
    }
    return { messages, hasMore };
  }

  /**
   * The sender's current name in this conversation. In groups it comes from the member list (when the group's has
   * been loaded) rather than the message, which acidify leaves without a name when it has a reply.
   */
  private async senderName(peer: Peer, uin: number): Promise<string | undefined> {
    // Recalled messages fetched from the server come from uin 0; looking it up would refetch the member list.
    if (uin === 0) return undefined;
    if (peer.scene === 'group') return this.contacts.memberName(peer.uin, uin);
    return this.contacts.nameOf({ scene: 'friend', uin });
  }

  /**
   * Shows group members under their current names, with the name saved with a message as the fallback, and names
   * the sender of each quoted message: by the current name, then the name the server sent with the reply, the name
   * saved with the quoted message, and the uin.
   */
  private async withSenderNames(peer: Peer, messages: ChatMessage[]): Promise<ChatMessage[]> {
    const names = new Map<number, string | undefined>();
    // One at a time, so a missing member refetches the member list once.
    const nameOf = async (uin: number) => {
      if (!names.has(uin)) names.set(uin, await this.senderName(peer, uin));
      return names.get(uin);
    };
    const quoted = messages.flatMap((message) =>
      message.segments.flatMap((segment) => (segment.type === 'reply' ? [segment.seq] : [])),
    );
    const saved = await this.savedSenderNames(peer, quoted);
    const self = this.client.self;
    const named: ChatMessage[] = [];
    for (const message of messages) {
      let { sender, segments, recalledBy } = message;
      if (peer.scene === 'group') {
        const name = await nameOf(sender.uin);
        if (name) sender = { ...sender, name };
        if (recalledBy) {
          const operatorName = await nameOf(recalledBy.uin);
          if (operatorName) recalledBy = { ...recalledBy, name: operatorName };
        }
      }
      if (segments.some((segment) => segment.type === 'reply' || segment.type === 'nudge')) {
        segments = [];
        for (const segment of message.segments) {
          if (segment.type === 'nudge') {
            const senderName =
              (await nameOf(segment.senderUin)) ||
              segment.senderName ||
              (segment.senderSelf && self ? self.nickname : '') ||
              String(segment.senderUin);
            const receiverName =
              (await nameOf(segment.receiverUin)) ||
              segment.receiverName ||
              (segment.receiverSelf && self ? self.nickname : '') ||
              String(segment.receiverUin);
            segments.push({ ...segment, senderName, receiverName });
            continue;
          }
          if (segment.type !== 'reply') {
            segments.push(segment);
            continue;
          }
          const senderName =
            (await nameOf(segment.senderUin)) ||
            segment.senderName ||
            saved.get(segment.seq) ||
            (segment.senderUin === self?.uin ? self.nickname : '') ||
            String(segment.senderUin);
          segments.push({ ...segment, senderName });
        }
      }
      named.push({ ...message, sender, segments, recalledBy });
    }
    return named;
  }

  /** The names saved with the messages of these seqs, by seq. */
  private async savedSenderNames(peer: Peer, seqs: number[]): Promise<Map<number, string>> {
    if (seqs.length === 0) return new Map();
    const rows = await this.db
      .selectFrom('cecilia_messages')
      .select(['seq', 'sender_name'])
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', 'in', seqs)
      .execute();
    return new Map(rows.flatMap((row) => (row.seq === null ? [] : [[row.seq, row.sender_name] as const])));
  }

  private incomplete(peer: Peer, sent: ChatMessage[], before: number): boolean {
    if (sent.length < historyPageSize) return true;
    if (peer.scene !== 'group') return false;
    // Group seqs have no gaps, so a full page must cover a contiguous range ending right before `before`.
    const oldest = sent[0]?.seq ?? before;
    return before - oldest !== sent.length;
  }

  private async latestSeq(peer: Peer): Promise<number> {
    const row = await this.db
      .selectFrom('cecilia_messages')
      .select('seq')
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', 'is not', null)
      .orderBy('seq', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row?.seq ?? 0;
  }

  private async latestMessage(peer: Peer): Promise<ChatMessage | undefined> {
    const row = await this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .orderBy(sql`coalesce(seq, anchor_seq, 0)`, 'desc')
      .orderBy(sql`case when seq is null then 1 else 0 end`, 'desc')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (!row) return undefined;
    const [named] = await this.withSenderNames(peer, [toChatMessage(row)]);
    return named ?? toChatMessage(row);
  }

  private async localSentPage(peer: Peer, before?: number): Promise<ChatMessage[]> {
    let query = this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', 'is not', null);
    if (before !== undefined) query = query.where('seq', '<', before);
    const rows = await query.orderBy('seq', 'desc').limit(historyPageSize).execute();
    return rows.reverse().map(toChatMessage);
  }

  private async localUnsentRange(peer: Peer, lower?: number, upper?: number): Promise<ChatMessage[]> {
    let query = this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', 'is', null);
    if (lower !== undefined) query = query.where('anchor_seq', '>=', lower);
    if (upper !== undefined) query = query.where('anchor_seq', '<', upper);
    const rows = await query.orderBy('anchor_seq', 'asc').orderBy('id', 'asc').execute();
    return rows.map(toChatMessage);
  }
}
