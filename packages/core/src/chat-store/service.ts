import { serviceToken } from '@fraqjs/kernel';
import type { KyselyService } from '@fraqjs/plugin-kysely';

import type { ChatClient } from '#core/client/service.ts';
import type { ContactService } from '#core/contacts/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import type { FaceService } from '#core/faces/service.ts';
import type { GroupEssencePage } from '#core/model/essence.ts';
import type { GroupAlbumMediaPage, GroupAlbumPage } from '#core/model/group-album.ts';
import type { GroupFileList } from '#core/model/group-file.ts';
import {
  type ChatMessage,
  compareMessages,
  type ForwardedMessage,
  type GroupEssenceEvent,
  type GroupMemberIncreaseEvent,
  type GroupMuteEvent,
  type GroupWholeMuteEvent,
  type InlineKeyboardClickResult,
  type NudgeEvent,
  type RemoteDatalineMessage,
  type RemoteMessage,
} from '#core/model/message.ts';
import { datalineNameOf, type Peer } from '#core/model/peer.ts';
import type { GroupReactionEvent, ReactionUser } from '#core/model/reaction.ts';
import type {
  LocalMessagePeerCount,
  LocalMessageScanPage,
  MessageSearchIndexState,
  MessageSearchPage,
  MessageSearchSender,
  SearchActiveDatesResult,
  SearchDateWindow,
  SearchMessageType,
} from '#core/model/search.ts';
import {
  type GroupEssenceSegment,
  type GroupMemberIncreaseSegment,
  type GroupMuteSegment,
  type GroupWholeMuteSegment,
  hasMarketFaceMetadata,
  mergeAdjacentTextSegments,
  type NoticeSegment,
  type NudgeSegment,
  type OutgoingSegment,
  type Segment,
} from '#core/model/segment.ts';
import { FileUploadTransfer } from './files.ts';
import { hasLocalImage, ImageTransfer } from './images.ts';
import { OutgoingCoordinator } from './outgoing.ts';
import { matchesResolvedQuote, QuoteResolver, shouldReplaceReplySegments } from './quotes.ts';
import { ReactionCoordinator } from './reactions.ts';
import { hasLocalRecord, RecordTransfer } from './records.ts';
import { type MessageRow, toChatMessage } from './schema.ts';
import {
  type CountLocalMessagesByPeerOptions,
  type CountLocalMessagesOptions,
  MessageSearchIndex,
  type ScanLocalMessagesOptions,
  type SearchMessagesOptions,
} from './search.ts';
import { hasLocalVideo, VideoTransfer } from './videos.ts';

/** The server returns at most this many messages per history request. */
export const historyPageSize = 30;

export interface HistoryPage {
  /** Oldest first. */
  messages: ChatMessage[];
  /** Whether older messages may exist. */
  hasMore: boolean;
}

export interface HistoryWindowPage {
  /** Oldest first. */
  messages: ChatMessage[];
  /** Whether older messages may exist before this page. */
  hasOlder: boolean;
  /** Whether newer messages may exist after this page. */
  hasNewer: boolean;
  /** Cursor (`before`) for fetching the next older page, or null when none. */
  prevCursor: number | null;
  /** Cursor (`after`) for fetching the next newer page, or null when none. */
  nextCursor: number | null;
}

/** Whether an existing stored row holds a legacy market face without protocol metadata that the incoming copy supplies. */
function needsMarketFaceBackfill(existingJson: string, incoming: readonly Segment[]) {
  if (!existingJson.includes('"market-face"')) return false;
  if (!incoming.some((segment) => segment.type === 'market-face' && hasMarketFaceMetadata(segment))) return false;
  const existing = JSON.parse(existingJson) as Segment[];
  return existing.some((segment) => segment.type === 'market-face' && !hasMarketFaceMetadata(segment));
}

/** Whether an existing stored row holds an outgoing merged-forward card missing its server `resId`. */
function needsForwardResIdBackfill(existingJson: string, incoming: readonly Segment[]) {
  if (!existingJson.includes('"resId":""')) return false;
  return incoming.some((segment) => segment.type === 'forward' && segment.resId.length > 0);
}

const longMsgPlaceholderTitle = '标题';
const longMsgPlaceholderSummary = '点击查看完整消息';

/** Whether `segments` is a single QQ LongMsg degradation wrapper (`标题` / `点击查看完整消息`, empty preview). */
function isLongMsgPlaceholder(segments: readonly Segment[]) {
  if (segments.length !== 1) return false;
  const [only] = segments;
  return (
    only?.type === 'forward' &&
    only.preview.length === 0 &&
    only.title === longMsgPlaceholderTitle &&
    only.summary === longMsgPlaceholderSummary
  );
}

function parseStoredSegments(json: string) {
  try {
    return JSON.parse(json) as Segment[];
  } catch {
    return undefined;
  }
}

/**
 * Whether an existing stored row holds a QQ LongMsg degradation wrapper (saved before `@acidify/core` 2.0.0-rc.108
 * automatically expanded single-message LongMsg payloads) that the incoming copy now resolves to real content or a
 * non-empty `resId`.
 *
 * Introduced in v0.26.2 (2026-12-28) to self-heal historical LongMsg placeholder rows when history refreshes.
 */
function needsLongMsgPlaceholderBackfill(existingJson: string, incoming: readonly Segment[]) {
  if (!existingJson.includes('"forward"')) return false;
  const existing = parseStoredSegments(existingJson);
  if (!existing || !isLongMsgPlaceholder(existing)) return false;
  if (!isLongMsgPlaceholder(incoming)) return true;
  const existingForward = existing[0];
  const incomingForward = incoming[0];
  return (
    existingForward?.type === 'forward' &&
    incomingForward?.type === 'forward' &&
    existingForward.resId.length === 0 &&
    incomingForward.resId.length > 0
  );
}

/**
 * Whether a degraded LongMsg placeholder echo should not overwrite a locally authored non-forward outgoing message
 * (for example, when `SsoRecvLongMsg` transiently fails or races right after sending an image).
 */
function shouldPreserveOutgoingOverLongMsgPlaceholder(existingJson: string, incoming: readonly Segment[]) {
  if (!isLongMsgPlaceholder(incoming)) return false;
  const existing = parseStoredSegments(existingJson);
  if (!existing || existing.length === 0) return false;
  return !existing.some((segment) => segment.type === 'forward');
}

/**
 * The local message database. Messages from the server and messages sent from here end up as one row each: a sent
 * message is saved before it goes out, and the server's echo is matched to it by `random` (and `clientSeq`, which
 * group echoes leave at 0).
 */
export class ChatStore {
  static readonly token = serviceToken<ChatStore>('cecilia/ChatStore');
  readonly images: ImageTransfer;
  readonly records: RecordTransfer;
  readonly videos: VideoTransfer;
  readonly files: FileUploadTransfer;
  private readonly ctx: ChatContext;
  private readonly kysely: KyselyService;
  private readonly client: ChatClient;
  private readonly contacts: ContactService;
  private readonly faces: FaceService;
  private readonly quotes: QuoteResolver;
  private readonly reactions: ReactionCoordinator;
  private readonly searchIndex: MessageSearchIndex;
  private readonly outgoing: OutgoingCoordinator;
  private readonly datalineQueues = new Map<number, Promise<void>>();

  constructor(
    ctx: ChatContext,
    kysely: KyselyService,
    client: ChatClient,
    contacts: ContactService,
    faces: FaceService,
    mediaDir: string,
    uploadsDir: string,
    recordsDir = '',
    searchDbPath?: string,
    videosDir = '',
  ) {
    this.ctx = ctx;
    this.kysely = kysely;
    this.client = client;
    this.contacts = contacts;
    this.faces = faces;
    this.images = new ImageTransfer(ctx, kysely, client, mediaDir);
    this.records = new RecordTransfer(ctx, kysely, client, recordsDir);
    this.videos = new VideoTransfer(ctx, kysely, client, contacts, videosDir);
    this.files = new FileUploadTransfer(ctx, client, contacts, uploadsDir, async (peer, result) => {
      if (result.datalineMessage) {
        await this.receiveDataline(result.datalineMessage, true);
        return;
      }
      if (peer.scene === 'dataline') return;
      this.syncUploadedFileMessage(peer, result.fileId).catch((error: unknown) =>
        this.ctx.logger.warn(`Cannot sync uploaded file message ${result.fileId} for ${peer.scene} ${peer.uin}`, error),
      );
    });
    this.quotes = new QuoteResolver(ctx, kysely, client);
    this.reactions = new ReactionCoordinator(ctx, kysely, client, contacts);
    this.searchIndex = new MessageSearchIndex(ctx, kysely, client, contacts, searchDbPath);
    this.outgoing = new OutgoingCoordinator(
      ctx,
      kysely,
      client,
      contacts,
      faces,
      this.images,
      this.records,
      this.videos,
      this.reactions,
      {
        senderName: (peer, uin) => this.senderName(peer, uin),
        withSenderNames: (peer, messages, options) => this.withSenderNames(peer, messages, options),
        latestSeq: (peer) => this.latestSeq(peer),
        latestMessage: (peer) => this.latestMessage(peer),
        syncSearchRow: (row) => this.searchIndex.syncRow(row),
        finalizeSentDataline: (id, peer, time, dedupKey) => this.finalizeSentDataline(id, peer, time, dedupKey),
      },
    );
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
    this.quotes.invalidate(peer, message.seq);
    const segments = mergeAdjacentTextSegments(message.segments);
    const where = this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin);
    const existing = await where.where('seq', '=', message.seq).executeTakeFirst();
    const serializedKeyboard = message.inlineKeyboard ? JSON.stringify(message.inlineKeyboard) : null;
    if (existing) {
      const serialized = JSON.stringify(segments);
      const preserveLocal =
        existing.outgoing === 1 && shouldPreserveOutgoingOverLongMsgPlaceholder(existing.segments, segments);
      // `deliver` may have filled `seq` before the server's copy arrived, leaving local image or cross-session
      // forwarded fileIds/empty forward resIds behind; rows stored before market-face metadata, inline keyboards, or
      // LongMsg auto-expansion are also backfilled.
      const hadLocalRecord = hasLocalRecord(existing.segments);
      const hadLocalVideo = hasLocalVideo(existing.segments);
      const shouldRefreshSegments =
        !preserveLocal &&
        (hasLocalImage(existing.segments) ||
          hadLocalRecord ||
          hadLocalVideo ||
          needsMarketFaceBackfill(existing.segments, segments) ||
          needsForwardResIdBackfill(existing.segments, segments) ||
          needsLongMsgPlaceholderBackfill(existing.segments, segments) ||
          (live && existing.outgoing === 1 && existing.status === 'sent' && serialized !== existing.segments));
      const shouldRefreshKeyboard = serializedKeyboard !== null && existing.inline_keyboard !== serializedKeyboard;
      if (shouldRefreshSegments || shouldRefreshKeyboard) {
        const updated = await this.db
          .updateTable('cecilia_messages')
          .set({
            ...(shouldRefreshSegments ? { segments: serialized } : {}),
            ...(shouldRefreshKeyboard ? { inline_keyboard: serializedKeyboard } : {}),
          })
          .where('id', '=', existing.id)
          .returningAll()
          .executeTakeFirst();
        if (updated && shouldRefreshSegments) await this.searchIndex.syncRow(updated);
        if (updated && hadLocalRecord) {
          this.records
            .prune()
            .catch((error: unknown) => this.ctx.logger.warn('Cannot prune records after server echo refresh', error));
        }
        if (updated && hadLocalVideo) {
          this.videos
            .prune()
            .catch((error: unknown) => this.ctx.logger.warn('Cannot prune videos after server echo refresh', error));
        }
        if (updated && live) {
          const [hydrated] = await this.reactions.hydrate(peer, [toChatMessage(updated)]);
          const saved = hydrated ?? toChatMessage(updated);
          const [named] = await this.withSenderNames(peer, [saved], { resolveRemoteQuotes: true });
          this.ctx.emit('store/message', named ?? saved);
        }
      }
      if (!live && peer.scene === 'group' && existing.status !== 'recalled' && snapshotRev !== undefined) {
        await this.reactions.applySnapshot(peer.uin, message.seq, message.reactions, snapshotRev, true, message.time);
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
        const keepLocalSegments = shouldPreserveOutgoingOverLongMsgPlaceholder(match.segments, segments);
        const hadLocalRecord = !keepLocalSegments && hasLocalRecord(match.segments);
        const hadLocalVideo = !keepLocalSegments && hasLocalVideo(match.segments);
        row = await this.db
          .updateTable('cecilia_messages')
          .set({
            seq: message.seq,
            anchor_seq: null,
            time: message.time,
            ...(keepLocalSegments ? {} : { segments: JSON.stringify(segments) }),
            ...(serializedKeyboard !== null ? { inline_keyboard: serializedKeyboard } : {}),
            status: 'sent',
            client_seq: message.clientSeq,
          })
          .where('id', '=', match.id)
          .where((eb) => eb.or([eb('seq', 'is', null), eb('seq', '=', message.seq)]))
          .returningAll()
          .executeTakeFirst();
        if (row && hadLocalRecord) {
          this.records
            .prune()
            .catch((error: unknown) => this.ctx.logger.warn('Cannot prune records after server echo', error));
        }
        if (row && hadLocalVideo) {
          this.videos
            .prune()
            .catch((error: unknown) => this.ctx.logger.warn('Cannot prune videos after server echo', error));
        }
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
        inline_keyboard: serializedKeyboard,
      })
      .onConflict((conflict) => conflict.columns(['scene', 'peer_uin', 'seq']).doNothing())
      .returningAll()
      .executeTakeFirst();
    if (!row) return undefined;
    await this.searchIndex.syncRow(row);
    if (!live && peer.scene === 'group' && row.status !== 'recalled' && snapshotRev !== undefined) {
      await this.reactions.applySnapshot(peer.uin, message.seq, message.reactions, snapshotRev, false, message.time);
    }
    const [hydrated] = await this.reactions.hydrate(peer, [toChatMessage(row)]);
    const saved = hydrated ?? toChatMessage(row);
    if (live) {
      const [named] = await this.withSenderNames(peer, [saved], { resolveRemoteQuotes: true });
      this.ctx.emit('store/message', named ?? saved);
    }
    return saved;
  }

  private enqueueDataline<T>(deviceUin: number, task: () => Promise<T>) {
    const previous = this.datalineQueues.get(deviceUin) ?? Promise.resolve();
    const next = previous.then(task);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.datalineQueues.set(deviceUin, tail);
    void tail.finally(() => {
      if (this.datalineQueues.get(deviceUin) === tail) this.datalineQueues.delete(deviceUin);
    });
    return next;
  }

  /**
   * Saves a cross-device Dataline message under a locally synthesized monotonic `seq`, deduplicated via
   * `cecilia_dataline_dedup` so live pushes, local sends, and post-online info sync never create duplicate rows.
   */
  receiveDataline(message: RemoteDatalineMessage, live: boolean): Promise<ChatMessage | undefined> {
    const { peer } = message;
    const dedupKeys =
      message.sessionDedupKey && message.sessionDedupKey !== message.dedupKey
        ? [message.dedupKey, message.sessionDedupKey]
        : [message.dedupKey];
    return this.enqueueDataline(peer.uin, async () => {
      const existing = await this.db
        .selectFrom('cecilia_dataline_dedup')
        .select('seq')
        .where('peer_uin', '=', peer.uin)
        .where('dedup_key', 'in', dedupKeys)
        .executeTakeFirst();
      if (existing) return undefined;

      const segments = mergeAdjacentTextSegments(message.segments);
      if (segments.length === 0) return undefined;
      const self = this.client.self;
      const senderUin = message.outgoing ? (self?.uin ?? peer.uin) : peer.uin;
      const senderName = message.outgoing ? self?.nickname || '我' : datalineNameOf(peer.uin);

      const row = await this.db.transaction().execute(async (trx) => {
        const dup = await trx
          .selectFrom('cecilia_dataline_dedup')
          .select('seq')
          .where('peer_uin', '=', peer.uin)
          .where('dedup_key', 'in', dedupKeys)
          .executeTakeFirst();
        if (dup) return undefined;

        const latest = await trx
          .selectFrom('cecilia_messages')
          .select('seq')
          .where('scene', '=', 'dataline')
          .where('peer_uin', '=', peer.uin)
          .where('seq', 'is not', null)
          .orderBy('seq', 'desc')
          .limit(1)
          .executeTakeFirst();
        const seq = (latest?.seq ?? 0) + 1;

        const inserted = await trx
          .insertInto('cecilia_messages')
          .values({
            scene: 'dataline',
            peer_uin: peer.uin,
            seq,
            anchor_seq: null,
            time: message.time,
            sender_uin: senderUin,
            sender_name: senderName,
            segments: JSON.stringify(segments),
            status: 'sent',
            outgoing: message.outgoing ? 1 : 0,
            client_seq: null,
            random: null,
            recall_operator_uin: null,
            recall_operator_name: null,
            recall_by_self: null,
            inline_keyboard: null,
          })
          .returningAll()
          .executeTakeFirst();
        if (!inserted) return undefined;

        await trx
          .insertInto('cecilia_dataline_dedup')
          .values(dedupKeys.map((dedup_key) => ({ peer_uin: peer.uin, dedup_key, seq })))
          .onConflict((conflict) => conflict.columns(['peer_uin', 'dedup_key']).doNothing())
          .execute();
        return inserted;
      });
      if (!row) return undefined;

      await this.searchIndex.syncRow(row);
      const saved = toChatMessage(row);
      if (live) {
        const [named] = await this.withSenderNames(peer, [saved]);
        this.ctx.emit('store/message', named ?? saved);
      }
      return saved;
    });
  }

  /**
   * Assigns a locally synthesized monotonic `seq` to a pending outgoing Dataline message once `DatalineApi` confirms
   * delivery, and registers its session dedup key so any live echo or subsequent InfoSync replay is skipped.
   */
  private finalizeSentDataline(id: number, peer: Peer, time: number, dedupKey?: string) {
    return this.enqueueDataline(peer.uin, async () => {
      const outcome = await this.db.transaction().execute(async (trx) => {
        if (dedupKey) {
          const existing = await trx
            .selectFrom('cecilia_dataline_dedup')
            .select('seq')
            .where('peer_uin', '=', peer.uin)
            .where('dedup_key', '=', dedupKey)
            .executeTakeFirst();
          if (existing) {
            const deleted = await trx
              .deleteFrom('cecilia_messages')
              .where('id', '=', id)
              .where('seq', 'is', null)
              .returning('id')
              .executeTakeFirst();
            return { kind: 'dropped' as const, deleted: deleted !== undefined };
          }
        }
        const latest = await trx
          .selectFrom('cecilia_messages')
          .select('seq')
          .where('scene', '=', 'dataline')
          .where('peer_uin', '=', peer.uin)
          .where('seq', 'is not', null)
          .orderBy('seq', 'desc')
          .limit(1)
          .executeTakeFirst();
        const seq = (latest?.seq ?? 0) + 1;
        const row = await trx
          .updateTable('cecilia_messages')
          .set({
            seq,
            anchor_seq: null,
            time,
            status: 'sent',
          })
          .where('id', '=', id)
          .where('scene', '=', 'dataline')
          .where('peer_uin', '=', peer.uin)
          .where('seq', 'is', null)
          .returningAll()
          .executeTakeFirst();
        if (!row) return { kind: 'noop' as const };
        if (dedupKey) {
          await trx
            .insertInto('cecilia_dataline_dedup')
            .values({ peer_uin: peer.uin, dedup_key: dedupKey, seq })
            .onConflict((conflict) => conflict.columns(['peer_uin', 'dedup_key']).doNothing())
            .execute();
        }
        return { kind: 'saved' as const, row };
      });
      if (outcome.kind === 'dropped') {
        if (outcome.deleted) {
          const latest = await this.latestMessage(peer);
          this.ctx.emit('store/message-deleted', { peer, id, latest });
        }
        return;
      }
      if (outcome.kind !== 'saved') return;
      await this.searchIndex.syncRow(outcome.row);
      const saved = toChatMessage(outcome.row);
      const [named] = await this.withSenderNames(peer, [saved]);
      this.ctx.emit('store/message', named ?? saved);
    });
  }

  /**
   * Saves a batch of synced Dataline messages without emitting live-push events, returning the newly inserted rows
   * (oldest first) alongside the conversation's latest stored message.
   */
  async ingestSyncedDataline(
    peer: Peer,
    messages: readonly RemoteDatalineMessage[],
  ): Promise<{ insertedMessages: ChatMessage[]; latest: ChatMessage | undefined; inserted: boolean }> {
    const insertedMessages: ChatMessage[] = [];
    for (const message of messages) {
      const saved = await this.receiveDataline(message, false);
      if (saved) insertedMessages.push(saved);
    }
    const named = insertedMessages.length > 0 ? await this.withSenderNames(peer, insertedMessages) : [];
    const latest = await this.latestSentMessage(peer);
    return { insertedMessages: named, latest, inserted: insertedMessages.length > 0 };
  }

  /**
   * Saves a batch of synced server messages without emitting live-push events. Returns the hydrated messages
   * corresponding to the batch (oldest first, including rows already in SQLite) along with the peer's latest message.
   */
  async ingestSynced(
    peer: Peer,
    messages: RemoteMessage[],
  ): Promise<{ messages: ChatMessage[]; latest: ChatMessage | undefined; inserted: boolean }> {
    const savedBySeq = new Map<number, ChatMessage>();
    let inserted = false;
    if (messages.length > 0) {
      const snapshotRev = peer.scene === 'group' ? this.reactions.beginSnapshot() : undefined;
      for (const message of messages) {
        const saved = await this.receive(message, false, snapshotRev);
        if (saved && saved.seq !== null) savedBySeq.set(saved.seq, saved);
      }
      inserted = savedBySeq.size > 0;
      const missingSeqs = messages.map((message) => message.seq).filter((seq) => !savedBySeq.has(seq));
      if (missingSeqs.length > 0) {
        const rows = await this.db
          .selectFrom('cecilia_messages')
          .selectAll()
          .where('scene', '=', peer.scene)
          .where('peer_uin', '=', peer.uin)
          .where('seq', 'in', missingSeqs)
          .execute();
        const hydrated = await this.reactions.hydrate(peer, rows.map(toChatMessage));
        for (const msg of hydrated) {
          if (msg.seq !== null) savedBySeq.set(msg.seq, msg);
        }
      }
    }
    const ordered = [...savedBySeq.values()].sort(compareMessages);
    const named = ordered.length > 0 ? await this.withSenderNames(peer, ordered) : [];
    const latest = await this.latestSentMessage(peer);
    return { messages: named, latest, inserted };
  }

  /** Loads locally stored messages by row ID within one conversation, ordered chronologically with reactions and sender names resolved. */
  async getMessagesByIds(peer: Peer, messageIds: readonly number[]): Promise<ChatMessage[]> {
    const unique = [...new Set(messageIds.filter((id) => Number.isInteger(id) && id > 0))];
    if (unique.length === 0) return [];
    const rows = await this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('id', 'in', unique)
      .execute();
    if (rows.length === 0) return [];
    const messages = rows.map(toChatMessage).sort(compareMessages);
    const hydrated = await this.reactions.hydrate(peer, messages);
    return this.withSenderNames(peer, hydrated);
  }

  /** Saves the message as sending and returns it right away; the outcome follows as a `store/message` event. */
  send(peer: Peer, segments: OutgoingSegment[]): Promise<ChatMessage> {
    return this.outgoing.send(peer, segments);
  }

  /** Commits a staged video upload, persists an optimistic message, and streams delivery progress until completion. */
  sendStagedVideo(uploadId: string, onProgress?: (uploaded: number, total: number) => void): Promise<ChatMessage> {
    return this.outgoing.sendStagedVideo(uploadId, onProgress);
  }

  /** Repeats a sent group message whose segments can all be sent again (optional reply, text, mentions, faces, images, and market faces). */
  repeat(peer: Peer, messageId: number): Promise<ChatMessage> {
    return this.outgoing.repeat(peer, messageId);
  }

  /** Bundles selected messages from `sourcePeer` into a merged-forward message sent to one or more `targetPeers`. */
  forwardMerged(sourcePeer: Peer, messageIds: readonly number[], targetPeers: readonly Peer[]): Promise<ChatMessage[]> {
    return this.outgoing.forwardMerged(sourcePeer, messageIds, targetPeers);
  }

  /** Forwards a single message from `sourcePeer` to one or more `targetPeers`, re-uploading rich media per target. */
  forwardSingle(sourcePeer: Peer, messageId: number, targetPeers: readonly Peer[]): Promise<ChatMessage[]> {
    return this.outgoing.forwardSingle(sourcePeer, messageId, targetPeers);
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

  /** Starts incremental background FTS5 backfill for older persisted messages. */
  startSearchBackfill(): void {
    this.searchIndex.startBackfill();
  }

  /** Searches locally persisted sent messages via SQLite FTS5 and/or type filters, newest first. */
  searchMessages(options: SearchMessagesOptions): Promise<MessageSearchPage> {
    return this.searchIndex.search(options);
  }

  /** Bulk read-only scan over locally persisted messages without touching the server. */
  scanLocalMessages(options: ScanLocalMessagesOptions): Promise<LocalMessageScanPage> {
    return this.searchIndex.scanLocalMessages(options);
  }

  /** Counts locally persisted messages matching the given filters without touching the server. */
  countLocalMessages(options: CountLocalMessagesOptions = {}): Promise<number> {
    return this.searchIndex.countLocalMessages(options);
  }

  /** Counts locally persisted messages grouped by conversation peer, ordered by descending count. */
  countLocalMessagesByPeer(options: CountLocalMessagesByPeerOptions = {}): Promise<LocalMessagePeerCount[]> {
    return this.searchIndex.countLocalMessagesByPeer(options);
  }

  /** Returns earliest/latest message timestamps and active local-day keys for a peer's date-filter calendar. */
  getSearchActiveDates(
    peer: Peer,
    windows: readonly SearchDateWindow[],
    type: SearchMessageType = 'all',
    senderUins?: readonly number[],
    signal?: AbortSignal,
  ): Promise<SearchActiveDatesResult> {
    return this.searchIndex.getActiveDates(peer, windows, type, senderUins, signal);
  }

  /** Lists distinct speakers with sent local messages in `peer`, ordered by most recent message first. */
  getSearchSenders(peer: Peer, signal?: AbortSignal): Promise<MessageSearchSender[]> {
    return this.searchIndex.getSenders(peer, signal);
  }

  /** Loads the messages inside a forwarded bundle from the server. */
  forwarded(resId: string): Promise<ForwardedMessage[]> {
    return this.client.getForwardedMessages(resId);
  }

  /** Fetches the lossless raw `CommonMessage` protobuf bytes for a single friend or group message. */
  async getRawMessageProtobuf(peer: Peer, seq: number): Promise<Uint8Array> {
    const raw = await this.client.getRawMessageProtobuf(peer, seq);
    if (!raw || raw.byteLength === 0) {
      throw new AppError('not_found', '服务端未返回该消息的原始 Protobuf');
    }
    return raw;
  }

  /** Lists one page of folders and files in one directory of a group's shared file system. */
  groupFiles(group: number, folderId = '/', startIndex = 0, limit = 100): Promise<GroupFileList> {
    return this.client.getGroupFiles(group, folderId, startIndex, limit);
  }

  /** Lists one page of photo albums belonging to a group. */
  groupAlbums(group: number, attachInfo?: string): Promise<GroupAlbumPage> {
    return this.client.getGroupAlbums(group, attachInfo);
  }

  /** Lists one page of upload batches and media items inside a group photo album. */
  groupAlbumMedia(group: number, albumId: string, attachInfo?: string): Promise<GroupAlbumMediaPage> {
    return this.client.getGroupAlbumMedia(group, albumId, attachInfo);
  }

  /**
   * Pulls the server's authoritative message for an uploaded file when the push echo does not arrive (common for
   * self-sent private files on PC protocol). Deduplicates via `receive` if the live echo already landed.
   */
  private async syncUploadedFileMessage(peer: Peer, fileId: string) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    if (!this.client.self) return;
    const recent = await this.client.getHistory(peer, 5);
    for (const message of recent) {
      if (message.segments.some((segment) => segment.type === 'file' && segment.fileId === fileId)) {
        await this.receive(message, true);
      }
    }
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
    await this.searchIndex.removeRow(row.id);
    if (peer.scene === 'group') await this.reactions.clearMessage(peer.uin, seq);
    const saved = toChatMessage(row);
    const [named] = await this.withSenderNames(peer, [saved]);
    this.ctx.emit('store/message', named ?? saved);
  }

  /** Asks the server to recall a sent message, then marks the local copy recalled. */
  async recallMessage(peer: Peer, seq: number) {
    if (peer.scene === 'dataline') throw new AppError('bad_request', '此设备会话暂不支持撤回消息');
    if (this.contacts.isDeletedFriend(peer)) throw new AppError('precondition_failed', '已不是好友，无法撤回消息');
    const row = await this.db
      .selectFrom('cecilia_messages')
      .select(['client_seq', 'random', 'time'])
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', '=', seq)
      .executeTakeFirst();
    const receipt =
      row && row.client_seq !== null && row.random !== null && row.time > 0
        ? { clientSeq: row.client_seq, random: row.random, time: row.time }
        : undefined;
    await this.client.recallMessage(peer, seq, receipt);
    await this.recall(peer, seq, this.client.self?.uin);
  }

  /** Resolves a participant's display name for a grey-tip notice, falling back to friend/self names and UIN. */
  private async noticeName(peer: Peer, uin: number, isSelf: boolean) {
    if (uin <= 0) return '';
    return (
      (await this.senderName(peer, uin)) ||
      (peer.scene === 'group' ? this.contacts.nameOf({ scene: 'friend', uin }) : undefined) ||
      (isSelf ? this.client.self?.nickname : undefined) ||
      String(uin)
    );
  }

  /** Saves a server-pushed grey-tip notice anchored after the conversation's latest server seq. */
  private async recordNotice(
    peer: Peer,
    senderUin: number,
    senderName: string,
    outgoing: boolean,
    segment: NoticeSegment,
  ) {
    const anchorSeq = await this.latestSeq(peer);
    const row = await this.db
      .insertInto('cecilia_messages')
      .values({
        scene: peer.scene,
        peer_uin: peer.uin,
        seq: null,
        anchor_seq: anchorSeq,
        time: Math.floor(Date.now() / 1000),
        sender_uin: senderUin,
        sender_name: senderName,
        segments: JSON.stringify([segment]),
        status: 'sent',
        outgoing: outgoing ? 1 : 0,
        client_seq: null,
        random: null,
        recall_operator_uin: null,
        recall_operator_name: null,
        recall_by_self: null,
        inline_keyboard: null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const message = toChatMessage(row);
    this.ctx.emit('store/message', message);
    return message;
  }

  /** Saves a server-pushed poke / nudge grey-tip anchored after the conversation's latest server seq. */
  async recordNudge(event: NudgeEvent): Promise<ChatMessage> {
    const senderName = await this.noticeName(event.peer, event.senderUin, event.senderSelf);
    const receiverName = await this.noticeName(event.peer, event.receiverUin, event.receiverSelf);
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
    return this.recordNotice(event.peer, event.senderUin, senderName, event.senderSelf, segment);
  }

  /** Saves a group member join (direct or invited) grey-tip anchored after the group's latest server seq. */
  async recordGroupMemberIncrease(event: GroupMemberIncreaseEvent): Promise<ChatMessage> {
    const peer: Peer = { scene: 'group', uin: event.group };
    const selfUin = this.client.self?.uin;
    const userSelf = event.uin === selfUin;
    const invitorUin =
      event.invitorUin !== undefined && event.invitorUin > 0 && event.invitorUin !== event.uin
        ? event.invitorUin
        : null;
    const invitorSelf = invitorUin !== null && invitorUin === selfUin;
    const userName = await this.noticeName(peer, event.uin, userSelf);
    const invitorName = invitorUin !== null ? await this.noticeName(peer, invitorUin, invitorSelf) : '';
    const segment: GroupMemberIncreaseSegment = {
      type: 'group-member-increase',
      userUin: event.uin,
      userName,
      userSelf,
      invitorUin,
      invitorName,
      invitorSelf,
    };
    return this.recordNotice(
      peer,
      invitorUin ?? event.uin,
      invitorUin !== null ? invitorName : userName,
      invitorUin !== null ? invitorSelf : userSelf,
      segment,
    );
  }

  /** Saves an individual group member mute or unmute grey-tip anchored after the group's latest server seq. */
  async recordGroupMute(event: GroupMuteEvent): Promise<ChatMessage> {
    const peer: Peer = { scene: 'group', uin: event.group };
    const selfUin = this.client.self?.uin;
    const userSelf = event.userUin === selfUin;
    const operatorUin = Math.max(event.operatorUin, 0);
    const operatorSelf = operatorUin > 0 && operatorUin === selfUin;
    const userName = await this.noticeName(peer, event.userUin, userSelf);
    const operatorName = operatorUin > 0 ? await this.noticeName(peer, operatorUin, operatorSelf) : '';
    const segment: GroupMuteSegment = {
      type: 'group-mute',
      userUin: event.userUin,
      userName,
      userSelf,
      operatorUin,
      operatorName,
      operatorSelf,
      duration: Math.max(0, Math.floor(event.duration)),
    };
    return this.recordNotice(peer, operatorUin || event.userUin, operatorName || userName, operatorSelf, segment);
  }

  /** Saves a whole-group mute toggle grey-tip anchored after the group's latest server seq. */
  async recordGroupWholeMute(event: GroupWholeMuteEvent): Promise<ChatMessage> {
    const peer: Peer = { scene: 'group', uin: event.group };
    const selfUin = this.client.self?.uin;
    const operatorUin = Math.max(event.operatorUin, 0);
    const operatorSelf = operatorUin > 0 && operatorUin === selfUin;
    const operatorName = operatorUin > 0 ? await this.noticeName(peer, operatorUin, operatorSelf) : '';
    const segment: GroupWholeMuteSegment = {
      type: 'group-whole-mute',
      operatorUin,
      operatorName,
      operatorSelf,
      isMute: event.isMute,
    };
    return this.recordNotice(peer, operatorUin, operatorName, operatorSelf, segment);
  }

  /** Saves a group essence message change grey-tip anchored after the group's latest server seq. */
  async recordGroupEssence(event: GroupEssenceEvent): Promise<ChatMessage> {
    const peer: Peer = { scene: 'group', uin: event.group };
    const self = this.client.self;
    const operatorUin = Math.max(event.operatorUin, 0);
    const operatorSelf = operatorUin > 0 && operatorUin === self?.uin;
    const operatorName = operatorUin > 0 ? await this.noticeName(peer, operatorUin, operatorSelf) : '';
    const target =
      event.seq > 0
        ? await this.db
            .selectFrom('cecilia_messages')
            .select(['sender_uin', 'sender_name', 'outgoing'])
            .where('scene', '=', 'group')
            .where('peer_uin', '=', event.group)
            .where('seq', '=', event.seq)
            .executeTakeFirst()
        : undefined;
    const senderUin = target && target.sender_uin > 0 ? target.sender_uin : null;
    const senderSelf = senderUin !== null && (target?.outgoing === 1 || senderUin === self?.uin);
    const senderName =
      senderUin !== null
        ? (await this.senderName(peer, senderUin)) ||
          target?.sender_name ||
          (senderSelf ? self?.nickname : undefined) ||
          String(senderUin)
        : '';
    const segment: GroupEssenceSegment = {
      type: 'group-essence',
      seq: event.seq,
      operatorUin,
      operatorName,
      operatorSelf,
      senderUin,
      senderName,
      senderSelf,
      isSet: event.isSet,
    };
    return this.recordNotice(peer, operatorUin, operatorName, operatorSelf, segment);
  }

  /** Sends a poke / nudge in a friend or group chat; the server pushes the resulting grey-tip as `client/nudge`. */
  async sendNudge(peer: Peer, targetUin: number): Promise<void> {
    const self = this.client.self;
    if (!self) throw new AppError('precondition_failed', '尚未登录');
    if (peer.scene === 'dataline') throw new AppError('bad_request', '此设备会话暂不支持戳一戳');
    if (this.contacts.isDeletedFriend(peer)) throw new AppError('precondition_failed', '已不是好友，无法戳一戳');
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

  /** Invokes a callback-type inline keyboard button (`0x112e_1`) attached to a friend or group message. */
  async clickInlineKeyboardButton(
    peer: Peer,
    seq: number,
    botAppId: string,
    buttonId: string,
    callbackData?: string,
  ): Promise<InlineKeyboardClickResult> {
    if (!this.client.self) throw new AppError('precondition_failed', '尚未登录');
    if (peer.scene === 'dataline') throw new AppError('bad_request', '此设备会话暂不支持按钮回调');
    if (this.contacts.isDeletedFriend(peer)) throw new AppError('precondition_failed', '已不是好友，无法执行按钮操作');
    return this.client.clickInlineKeyboardButton(peer, botAppId, seq, buttonId, callbackData);
  }

  /**
   * A page of history before `before` (the newest when omitted). Local rows come first; the server is asked when
   * online and the newest page is requested (to catch up on what arrived while offline), when the local page is
   * short, or when a group's page has a hole in its seqs.
   */
  async history(peer: Peer, before?: number): Promise<HistoryPage> {
    const online = this.client.loginState.kind === 'online';
    const allowRemote = online && peer.scene !== 'dataline';
    // Fetched alongside the history; the names looked up below wait for it.
    if (allowRemote) {
      if (before === undefined) void this.contacts.ensurePeer(peer);
      if (peer.scene === 'group') void this.contacts.loadMembers(peer.uin);
    }
    let sent = await this.localSentPage(peer, before);
    let remoteCount: number | undefined;
    const canFetchRemoteOlder = before === undefined || before > 1;
    if (allowRemote && canFetchRemoteOlder && (before === undefined || this.incomplete(peer, sent, before))) {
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
    // Imported legacy rows without server seqs live at negative synthetic seqs, so allow paginating past seq 1 when present.
    const more = remoteCount === undefined ? sent.length === historyPageSize : remoteCount > 0;
    const hasMore =
      oldest !== undefined && ((more && oldest > 1) || (oldest <= 1 && (await this.hasLocalOlderSent(peer, oldest))));
    // Each unsent row falls into the unique page whose [oldest, before) range covers its anchor_seq; the oldest page
    // (`!hasMore`) omits the lower bound so rows anchored before the first sent message are always included.
    const unsent = await this.localUnsentRange(peer, hasMore ? oldest : undefined, before);
    const local = unsent.length > 0 ? [...sent, ...unsent].sort(compareMessages) : sent;
    const hydrated = await this.reactions.hydrate(peer, local);
    const messages = await this.withSenderNames(peer, hydrated, { resolveRemoteQuotes: true });
    if (before === undefined) {
      const latest = messages.findLast((message) => message.seq !== null);
      if (latest) this.ctx.emit('store/history-latest', latest);
    }
    return { messages, hasMore };
  }

  /**
   * A window of history centered around `targetSeq`, for jumping to a quoted message far from the newest page.
   * Local rows come first; the server is asked when online and `targetSeq` is missing, the window is short, or
   * the surrounding sequence range has a hole.
   */
  async historyAround(peer: Peer, targetSeq: number): Promise<HistoryWindowPage> {
    const online = this.client.loginState.kind === 'online';
    const allowRemote = online && peer.scene !== 'dataline';
    if (allowRemote) {
      void this.contacts.ensurePeer(peer);
      if (peer.scene === 'group') void this.contacts.loadMembers(peer.uin);
    }
    const half = Math.floor(historyPageSize / 2);
    let latest = await this.latestSeq(peer);
    const readLocal = async () => {
      const [upTo, after] = await Promise.all([
        this.localSentUpTo(peer, targetSeq, historyPageSize),
        this.localSentAfter(peer, targetSeq, historyPageSize),
      ]);
      const wantOlder = Math.min(upTo.length, Math.max(half, historyPageSize - after.length));
      const wantNewer = Math.min(after.length, historyPageSize - wantOlder);
      return {
        sent: [...upTo.slice(upTo.length - wantOlder), ...after.slice(0, wantNewer)],
        wantOlder,
        moreOlderLocal: upTo.length > wantOlder,
        moreNewerLocal: after.length > wantNewer,
      };
    };

    let { sent, wantOlder, moreOlderLocal, moreNewerLocal } = await readLocal();
    let remoteCount: number | undefined;
    const desiredUpper = Math.max(targetSeq + (historyPageSize - half), historyPageSize);
    const startSeq = latest > 0 ? Math.max(targetSeq, Math.min(latest, desiredUpper)) : desiredUpper;

    if (allowRemote && this.incompleteAround(peer, sent, targetSeq, wantOlder, half, latest)) {
      const snapshotRev = this.reactions.beginSnapshot();
      try {
        const remote = await this.client.getHistory(peer, historyPageSize, startSeq);
        remoteCount = remote.length;
        for (const message of remote) await this.receive(message, false, snapshotRev);
        ({ sent, wantOlder, moreOlderLocal, moreNewerLocal } = await readLocal());
        latest = await this.latestSeq(peer);
      } catch (error) {
        this.ctx.logger.warn(`Cannot fetch history around ${peer.scene} ${peer.uin}#${targetSeq}`, error);
      }
    }

    const oldest = sent[0]?.seq ?? undefined;
    const newest = sent.at(-1)?.seq ?? undefined;
    const hasOlder =
      oldest !== undefined &&
      (moreOlderLocal ||
        (oldest > 1 && (remoteCount === undefined ? allowRemote || sent.length === historyPageSize : remoteCount > 0)));
    const hasNewer = newest !== undefined && (moreNewerLocal || latest > newest);
    const unsent = await this.localUnsentRange(
      peer,
      hasOlder ? oldest : undefined,
      hasNewer && newest !== undefined ? newest + 1 : undefined,
    );
    const local = unsent.length > 0 ? [...sent, ...unsent].sort(compareMessages) : sent;
    const hydrated = await this.reactions.hydrate(peer, local);
    const messages = await this.withSenderNames(peer, hydrated, { resolveRemoteQuotes: true });
    return {
      messages,
      hasOlder,
      hasNewer,
      prevCursor: hasOlder && oldest !== undefined ? oldest : null,
      nextCursor: hasNewer && newest !== undefined ? newest : null,
    };
  }

  /**
   * A page of history strictly after `after` (oldest first), for scrolling forward out of an anchored window.
   */
  async historyAfter(peer: Peer, after: number): Promise<HistoryWindowPage> {
    const online = this.client.loginState.kind === 'online';
    const allowRemote = online && peer.scene !== 'dataline';
    if (allowRemote && peer.scene === 'group') void this.contacts.loadMembers(peer.uin);
    let latest = await this.latestSeq(peer);
    const upper = latest > after ? Math.min(latest, after + historyPageSize) : after;
    const maxSeq = allowRemote && upper < latest ? upper : undefined;
    let sent = await this.localSentAfter(peer, after, historyPageSize, maxSeq);

    if (allowRemote && upper > after && this.incompleteAfter(peer, sent, after, upper, latest)) {
      const snapshotRev = this.reactions.beginSnapshot();
      try {
        const limit = Math.min(historyPageSize, upper - after);
        const remote = await this.client.getHistory(peer, limit, upper);
        for (const message of remote) await this.receive(message, false, snapshotRev);
        latest = await this.latestSeq(peer);
        sent = await this.localSentAfter(peer, after, historyPageSize, upper < latest ? upper : undefined);
      } catch (error) {
        this.ctx.logger.warn(`Cannot fetch newer history of ${peer.scene} ${peer.uin} after #${after}`, error);
      }
    }

    const newest = sent.at(-1)?.seq ?? undefined;
    let hasNewer = false;
    let nextCursor: number | null = null;
    if (newest !== undefined) {
      const cursor = maxSeq !== undefined ? Math.max(newest, maxSeq) : newest;
      hasNewer = cursor < latest;
      nextCursor = hasNewer ? cursor : null;
    } else if (upper < latest) {
      hasNewer = true;
      nextCursor = upper;
    }
    const unsent = await this.localUnsentRange(
      peer,
      after + 1,
      hasNewer && nextCursor !== null ? nextCursor + 1 : undefined,
    );
    const local = unsent.length > 0 ? [...sent, ...unsent].sort(compareMessages) : sent;
    const hydrated = await this.reactions.hydrate(peer, local);
    const messages = await this.withSenderNames(peer, hydrated, { resolveRemoteQuotes: true });
    return {
      messages,
      hasOlder: true,
      hasNewer,
      prevCursor: null,
      nextCursor,
    };
  }

  /**
   * The sender's current name in this conversation. In groups it comes from the member list (when the group's has
   * been loaded) rather than the message, which acidify leaves without a name when it has a reply.
   */
  private async senderName(peer: Peer, uin: number) {
    // Recalled messages fetched from the server come from uin 0; looking it up would refetch the member list.
    if (uin === 0) return undefined;
    if (peer.scene === 'dataline') return datalineNameOf(peer.uin);
    if (peer.scene === 'group') return this.contacts.memberName(peer.uin, uin);
    return this.contacts.nameOf({ scene: 'friend', uin });
  }

  /**
   * Shows group members under their current names, with the name saved with a message as the fallback, resolves
   * missing or flattened quoted-message bodies via local SQLite and (when allowed) a single-seq server lookup, and
   * names the sender of each quoted message: by the current name, then the name the server sent with the reply, the
   * name saved with the quoted message, and the uin.
   */
  private async withSenderNames(
    peer: Peer,
    messages: ChatMessage[],
    options?: { resolveRemoteQuotes?: boolean },
  ): Promise<ChatMessage[]> {
    const names = new Map<number, string | undefined>();
    // One at a time, so a missing member refetches the member list once.
    const nameOf = async (uin: number) => {
      if (!names.has(uin)) names.set(uin, await this.senderName(peer, uin));
      return names.get(uin);
    };
    const quotes = await this.quotes.resolveForMessages(peer, messages, {
      allowRemote: options?.resolveRemoteQuotes ?? false,
    });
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
      } else if (peer.scene === 'dataline') {
        const name = message.outgoing ? self?.nickname || sender.name || '我' : datalineNameOf(peer.uin);
        if (name) sender = { ...sender, name };
      } else {
        const name = message.outgoing ? self?.nickname : await nameOf(sender.uin);
        if (name) sender = { ...sender, name };
        if (recalledBy) {
          const operatorName = recalledBy.self ? self?.nickname : await nameOf(recalledBy.uin);
          if (operatorName) recalledBy = { ...recalledBy, name: operatorName };
        }
      }
      if (
        segments.some(
          (segment) =>
            segment.type === 'reply' ||
            segment.type === 'nudge' ||
            segment.type === 'group-member-increase' ||
            segment.type === 'group-mute' ||
            segment.type === 'group-whole-mute' ||
            segment.type === 'group-essence',
        )
      ) {
        segments = [];
        const persisted: Segment[] = [];
        let backfilled = false;
        const resolveNoticeName = async (uin: number, stored: string, isSelf: boolean) =>
          (await nameOf(uin)) || stored || (isSelf && self ? self.nickname : '') || String(uin);
        for (const segment of message.segments) {
          if (segment.type === 'nudge') {
            const senderName = await resolveNoticeName(segment.senderUin, segment.senderName, segment.senderSelf);
            const receiverName = await resolveNoticeName(
              segment.receiverUin,
              segment.receiverName,
              segment.receiverSelf,
            );
            segments.push({ ...segment, senderName, receiverName });
            persisted.push(segment);
            continue;
          }
          if (segment.type === 'group-member-increase') {
            const userName = await resolveNoticeName(segment.userUin, segment.userName, segment.userSelf);
            const invitorName =
              segment.invitorUin !== null
                ? await resolveNoticeName(segment.invitorUin, segment.invitorName, segment.invitorSelf)
                : segment.invitorName;
            segments.push({ ...segment, userName, invitorName });
            persisted.push(segment);
            continue;
          }
          if (segment.type === 'group-mute') {
            const userName = await resolveNoticeName(segment.userUin, segment.userName, segment.userSelf);
            const operatorName =
              segment.operatorUin > 0
                ? await resolveNoticeName(segment.operatorUin, segment.operatorName, segment.operatorSelf)
                : segment.operatorName;
            segments.push({ ...segment, userName, operatorName });
            persisted.push(segment);
            continue;
          }
          if (segment.type === 'group-whole-mute') {
            const operatorName =
              segment.operatorUin > 0
                ? await resolveNoticeName(segment.operatorUin, segment.operatorName, segment.operatorSelf)
                : segment.operatorName;
            segments.push({ ...segment, operatorName });
            persisted.push(segment);
            continue;
          }
          if (segment.type === 'group-essence') {
            const operatorName =
              segment.operatorUin > 0
                ? await resolveNoticeName(segment.operatorUin, segment.operatorName, segment.operatorSelf)
                : segment.operatorName;
            const senderName =
              segment.senderUin !== null
                ? await resolveNoticeName(segment.senderUin, segment.senderName, segment.senderSelf)
                : segment.senderName;
            segments.push({ ...segment, operatorName, senderName });
            persisted.push(segment);
            continue;
          }
          if (segment.type !== 'reply') {
            segments.push(segment);
            persisted.push(segment);
            continue;
          }
          const candidate = segment.seq > 0 ? quotes.get(segment.seq) : undefined;
          const resolved = candidate && matchesResolvedQuote(message, segment, candidate) ? candidate : undefined;
          const fillSegments =
            resolved?.segments && shouldReplaceReplySegments(segment.segments, resolved.segments)
              ? resolved.segments
              : null;
          const senderUin = segment.senderUin || resolved?.senderUin || 0;
          const time = segment.time || resolved?.time || 0;
          const replySegments = fillSegments ?? segment.segments;
          if (fillSegments) {
            backfilled = true;
            persisted.push({
              ...segment,
              senderUin,
              senderName: segment.senderName || resolved?.senderName || null,
              time,
              segments: fillSegments,
            });
          } else {
            persisted.push(segment);
          }
          const senderName =
            (await nameOf(senderUin)) ||
            segment.senderName ||
            resolved?.senderName ||
            (senderUin === self?.uin ? self.nickname : '') ||
            String(senderUin);
          segments.push({ ...segment, senderUin, senderName, time, segments: replySegments });
        }
        if (backfilled && message.seq !== null && message.status !== 'recalled') {
          const json = JSON.stringify(persisted);
          if (!hasLocalImage(json) && !hasLocalRecord(json) && !hasLocalVideo(json)) {
            await this.db
              .updateTable('cecilia_messages')
              .set({ segments: json })
              .where('id', '=', message.id)
              .execute();
          }
        }
      }
      named.push({ ...message, sender, segments, recalledBy });
    }
    return named;
  }

  private incomplete(peer: Peer, sent: ChatMessage[], before: number) {
    if (sent.length < historyPageSize) return true;
    if (peer.scene !== 'group') return false;
    // Group seqs have no gaps, so a full page must cover a contiguous range ending right before `before`.
    const oldest = sent[0]?.seq ?? before;
    return before - oldest !== sent.length;
  }

  private incompleteAround(
    peer: Peer,
    sent: ChatMessage[],
    targetSeq: number,
    wantOlder: number,
    half: number,
    latest: number,
  ) {
    if (!sent.some((message) => message.seq === targetSeq)) return true;
    const oldest = sent[0]?.seq ?? targetSeq;
    const newest = sent.at(-1)?.seq ?? targetSeq;
    if (sent.length < historyPageSize && (oldest > 1 || (latest > 0 && newest < latest))) return true;
    if (peer.scene === 'group') return newest - oldest + 1 !== sent.length;
    return (wantOlder < half && oldest > 1) || newest - oldest >= historyPageSize * 2;
  }

  private incompleteAfter(peer: Peer, sent: ChatMessage[], after: number, upper: number, latest: number) {
    if (peer.scene === 'group') {
      const expected = upper - after;
      const first = sent[0]?.seq;
      const last = sent.at(-1)?.seq;
      return sent.length < expected || first !== after + 1 || last !== upper;
    }
    const last = sent.at(-1)?.seq ?? after;
    return (sent.length < historyPageSize && last < latest) || (sent.length > 0 && last - after > historyPageSize * 2);
  }

  async latestSeq(peer: Peer): Promise<number> {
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

  private async latestSentMessage(peer: Peer) {
    const row = await this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', 'is not', null)
      .orderBy('seq', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (!row) return undefined;
    const [named] = await this.withSenderNames(peer, [toChatMessage(row)]);
    return named ?? toChatMessage(row);
  }

  private async latestMessage(peer: Peer) {
    const row = await this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .orderBy((eb) => eb.fn.coalesce('seq', 'anchor_seq', eb.val(0)), 'desc')
      .orderBy((eb) => eb.case().when('seq', 'is', null).then(1).else(0).end(), 'desc')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (!row) return undefined;
    const [named] = await this.withSenderNames(peer, [toChatMessage(row)]);
    return named ?? toChatMessage(row);
  }

  private async localSentPage(peer: Peer, before?: number) {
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

  private async localSentUpTo(peer: Peer, upTo: number, limit: number) {
    const rows = await this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', 'is not', null)
      .where('seq', '<=', upTo)
      .orderBy('seq', 'desc')
      .limit(limit)
      .execute();
    return rows.reverse().map(toChatMessage);
  }

  private async localSentAfter(peer: Peer, after: number, limit: number, maxSeq?: number) {
    let query = this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', 'is not', null)
      .where('seq', '>', after);
    if (maxSeq !== undefined) query = query.where('seq', '<=', maxSeq);
    const rows = await query.orderBy('seq', 'asc').limit(limit).execute();
    return rows.map(toChatMessage);
  }

  private async localUnsentRange(peer: Peer, lower?: number, upper?: number) {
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

  /** Resets and schedules a non-blocking background rebuild of the FTS5 message search index. */
  scheduleSearchRebuild(): Promise<boolean> {
    return this.searchIndex.scheduleRebuild();
  }

  /** Clears cached S3 reaction user sets for the given peers after bulk history ingestion. */
  clearReactionCache(peers: readonly Peer[]): void {
    const groups = peers.filter((peer) => peer.scene === 'group').map((peer) => peer.uin);
    if (groups.length > 0) this.reactions.invalidateKnownUsersForGroups(groups);
  }

  /** Returns the current background FTS5 search index backfill status and remaining row count. */
  getSearchIndexState(): MessageSearchIndexState {
    return this.searchIndex.getIndexState();
  }

  private async hasLocalOlderSent(peer: Peer, oldestSeq: number) {
    const row = await this.db
      .selectFrom('cecilia_messages')
      .select('id')
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', 'is not', null)
      .where('seq', '<', oldestSeq)
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  async dispose(): Promise<void> {
    await this.searchIndex.dispose();
    await this.files.dispose();
    await this.videos.dispose();
  }
}
