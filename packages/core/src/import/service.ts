import { serviceToken } from '@fraqjs/kernel';
import type { KyselyService } from '@fraqjs/plugin-kysely';

import type {} from '#core/acidify/schema.ts';
import type {} from '#core/chat-store/schema.ts';
import { toChatMessage } from '#core/chat-store/schema.ts';
import type { ChatStore } from '#core/chat-store/service.ts';
import type { ChatClient } from '#core/client/service.ts';
import type { ContactService } from '#core/contacts/service.ts';
import type { ChatContext } from '#core/context.ts';
import type {} from '#core/conversations/schema.ts';
import { toConversation } from '#core/conversations/schema.ts';
import { AppError } from '#core/errors.ts';
import type {
  ImportAccountContext,
  ImportBatchInput,
  ImportBatchResult,
  ImportedConversationMeta,
  ImportFinalizeResult,
} from '#core/model/import.ts';
import { type ChatMessage, noticeSegment, recallNotice, summarizeInlineKeyboard } from '#core/model/message.ts';
import { datalineNameOf, type Peer, peerKey } from '#core/model/peer.ts';
import { formatNoticeText, mergeAdjacentTextSegments, summarize } from '#core/model/segment.ts';

function previewInfo(message: ChatMessage) {
  const recall = recallNotice(message);
  if (recall !== undefined) return { summary: recall, senderUin: 0, senderName: '' };
  const notice = noticeSegment(message);
  if (notice !== undefined) return { summary: formatNoticeText(notice), senderUin: 0, senderName: '' };
  const text =
    summarize(message.segments) || (message.inlineKeyboard ? summarizeInlineKeyboard(message.inlineKeyboard) : '');
  if (message.peer.scene === 'group' && !message.outgoing) {
    return {
      summary: `${message.sender.name}: ${text}`,
      senderUin: Math.max(message.sender.uin, 0),
      senderName: message.sender.name,
    };
  }
  return { summary: text, senderUin: 0, senderName: '' };
}

/**
 * Account-side ingestion service for historical chat records imported from an external source such as local NTQQ
 * databases. Handles `OidbSvcTrpcTcp.0xcde_2` decryption key requests, transactional idempotent message ingestion,
 * missing-conversation synthesis without disturbing unread state, and deferred FTS5 rebuilds.
 */
export class ImportService {
  static readonly token = serviceToken<ImportService>('cecilia/ImportService');
  private readonly ctx: ChatContext;
  private readonly kysely: KyselyService;
  private readonly client: ChatClient;
  private readonly store: ChatStore;
  private readonly contacts: ContactService;
  private readonly pendingPeers = new Map<string, Peer>();
  private readonly pendingNames = new Map<string, string>();
  private hasInsertedMessages = false;

  constructor(ctx: ChatContext, kysely: KyselyService, client: ChatClient, store: ChatStore, contacts: ContactService) {
    this.ctx = ctx;
    this.kysely = kysely;
    this.client = client;
    this.store = store;
    this.contacts = contacts;
  }

  private get db() {
    return this.kysely.db;
  }

  /** Returns the currently online account's UIN, UID, and nickname. */
  getAccountContext(): ImportAccountContext {
    const self = this.client.self;
    if (!self) throw new AppError('precondition_failed', '请先登录账号后再导入历史聊天记录');
    const uid = this.client.selfUid;
    if (!uid) throw new AppError('precondition_failed', '无法获取当前账号 UID');
    return { uin: self.uin, uid, nickname: self.nickname || String(self.uin) };
  }

  /** Exchanges an NTQQ `QQ_NT DB` ExtHeader `ps_key` for the plaintext SQLCipher key via `OidbSvcTrpcTcp.0xcde_2`. */
  requestDbKey(meta: Uint8Array): Promise<Uint8Array> {
    if (meta.byteLength === 0) {
      throw new AppError('bad_request', '数据库密钥元数据为空');
    }
    return this.client.requestDbDecryptKey(meta);
  }

  /**
   * Idempotently inserts a batch of historical messages, identity mappings, and group reactions in a single SQLite
   * transaction. Existing rows sharing `(scene, peer_uin, seq)` are preserved untouched.
   */
  async ingestBatch(input: ImportBatchInput): Promise<ImportBatchResult> {
    if (!this.client.self) throw new AppError('precondition_failed', '请先登录账号后再导入历史聊天记录');

    const identities = input.identities ?? [];
    const conversations = input.conversations ?? [];
    const messages = input.messages;

    for (const meta of conversations) {
      const trimmed = meta.name.trim();
      if (trimmed) this.pendingNames.set(peerKey(meta.peer), trimmed);
    }

    if (identities.length > 0) {
      this.client.recordIdentities(identities);
    }

    let inserted = 0;
    let skipped = 0;
    let reactionsInserted = 0;
    const now = Math.floor(Date.now() / 1000);

    await this.db.transaction().execute(async (trx) => {
      for (const entry of identities) {
        const uid = entry.uid.trim();
        if (!Number.isSafeInteger(entry.uin) || entry.uin <= 0 || !uid) continue;
        await trx.deleteFrom('cecilia_identities').where('uid', '=', uid).where('uin', '!=', entry.uin).execute();
        await trx
          .insertInto('cecilia_identities')
          .values({ uin: entry.uin, uid, updated_at: now })
          .onConflict((oc) => oc.column('uin').doUpdateSet({ uid, updated_at: now }))
          .execute();
      }

      for (const message of messages) {
        if (!Number.isSafeInteger(message.peer.uin) || message.peer.uin <= 0 || !Number.isSafeInteger(message.seq)) {
          skipped += 1;
          continue;
        }
        const segments = mergeAdjacentTextSegments(message.segments);
        const row = await trx
          .insertInto('cecilia_messages')
          .values({
            scene: message.peer.scene,
            peer_uin: message.peer.uin,
            seq: message.seq,
            anchor_seq: null,
            time: message.time,
            sender_uin: message.senderUin,
            sender_name: message.senderName || (message.senderUin > 0 ? String(message.senderUin) : ''),
            segments: JSON.stringify(segments),
            status: message.status,
            outgoing: message.outgoing ? 1 : 0,
            client_seq: message.clientSeq,
            random: message.random,
            recall_operator_uin: message.recallOperatorUin,
            recall_operator_name: message.recallOperatorName,
            recall_by_self: message.recallBySelf === null ? null : message.recallBySelf ? 1 : 0,
            inline_keyboard: null,
          })
          .onConflict((oc) => oc.columns(['scene', 'peer_uin', 'seq']).doNothing())
          .returning('id')
          .executeTakeFirst();

        if (row) {
          inserted += 1;
          this.hasInsertedMessages = true;
          this.pendingPeers.set(peerKey(message.peer), message.peer);
        } else {
          skipped += 1;
        }

        if (message.peer.scene === 'group' && message.reactions && message.reactions.length > 0) {
          for (let position = 0; position < message.reactions.length; position += 1) {
            const reaction = message.reactions[position];
            if (!reaction?.code || reaction.count <= 0) continue;
            // Migration introduced after v0.29.2 (2026-12-31): earlier NTQQ imports swapped protobuf fields 48302
            // (`type`) and 48303 (`count`) in `NtEmojiReaction`, persisting mirrored `(type = count, count = type)`
            // rows with empty `sample_uins`. Remove any matching legacy row on re-import so the corrected row replaces it.
            if (reaction.type !== reaction.count) {
              const removed = await trx
                .deleteFrom('cecilia_message_reactions')
                .where('group_uin', '=', message.peer.uin)
                .where('seq', '=', message.seq)
                .where('code', '=', reaction.code)
                .where('type', '=', reaction.count)
                .where('count', '=', reaction.type)
                .where('sample_uins', '=', '[]')
                .returning('seq')
                .executeTakeFirst();
              if (removed) this.pendingPeers.set(peerKey(message.peer), message.peer);
            }
            const added = await trx
              .insertInto('cecilia_message_reactions')
              .values({
                group_uin: message.peer.uin,
                seq: message.seq,
                code: reaction.code,
                type: reaction.type,
                count: reaction.count,
                is_added: reaction.isAdded ? 1 : 0,
                position,
                sample_uins: '[]',
              })
              .onConflict((oc) => oc.columns(['group_uin', 'seq', 'code', 'type']).doNothing())
              .returning('seq')
              .executeTakeFirst();
            if (added) {
              reactionsInserted += 1;
              this.pendingPeers.set(peerKey(message.peer), message.peer);
            }
          }
        }
      }
    });

    return { inserted, skipped, reactionsInserted };
  }

  /**
   * Completes an import session: creates `cecilia_conversations` rows for newly imported peers (with zero unread),
   * emits cache invalidation events for touched peers, and schedules a non-blocking FTS5 background rebuild.
   */
  async finalize(extraNames?: readonly ImportedConversationMeta[]): Promise<ImportFinalizeResult> {
    if (extraNames) {
      for (const meta of extraNames) {
        const trimmed = meta.name.trim();
        if (trimmed) this.pendingNames.set(peerKey(meta.peer), trimmed);
      }
    }

    const peers = [...this.pendingPeers.values()];
    const names = new Map(this.pendingNames);
    const shouldRebuildSearch = this.hasInsertedMessages;
    this.pendingPeers.clear();
    this.pendingNames.clear();
    this.hasInsertedMessages = false;

    let conversationsCreated = 0;
    const createdConversations = [];

    for (const peer of peers) {
      const existing = await this.db
        .selectFrom('cecilia_conversations')
        .select('scene')
        .where('scene', '=', peer.scene)
        .where('peer_uin', '=', peer.uin)
        .executeTakeFirst();
      if (existing) continue;

      const latestRow = await this.db
        .selectFrom('cecilia_messages')
        .selectAll()
        .where('scene', '=', peer.scene)
        .where('peer_uin', '=', peer.uin)
        .where('seq', 'is not', null)
        .orderBy('seq', 'desc')
        .limit(1)
        .executeTakeFirst();
      if (!latestRow || latestRow.seq === null) continue;

      const latestMessage = toChatMessage(latestRow);
      const name =
        (peer.scene === 'dataline' ? datalineNameOf(peer.uin) : this.contacts.nameOf(peer)) ||
        names.get(peerKey(peer)) ||
        String(peer.uin);
      const preview = previewInfo(latestMessage);
      const seq = latestRow.seq;
      const time = latestRow.time;

      const insertedRow = await this.db
        .insertInto('cecilia_conversations')
        .values({
          scene: peer.scene,
          peer_uin: peer.uin,
          name,
          summary: preview.summary,
          summary_seq: seq,
          summary_sender_uin: preview.senderUin,
          summary_sender_name: preview.senderName,
          summary_sender_has_card: -1,
          time,
          unread: 0,
          pinned: 0,
          muted: 0,
          assistant: 0,
          shielded: 0,
          last_seq: seq,
          last_seq_time: time,
          at_me_seq: 0,
          reply_me_seq: 0,
          at_all_seq: 0,
          first_unread_seq: 0,
          read_seq: seq,
          read_time: time,
          read_dirty: 0,
        })
        .onConflict((oc) => oc.columns(['scene', 'peer_uin']).doNothing())
        .returningAll()
        .executeTakeFirst();

      if (insertedRow) {
        conversationsCreated += 1;
        createdConversations.push(toConversation(insertedRow));
      }
    }

    for (const conversation of createdConversations) {
      this.ctx.emit('store/conversation', conversation);
    }

    if (peers.length > 0) {
      this.store.clearReactionCache(peers);
      this.ctx.emit('store/messages-synced', { peers });
    }

    const ftsScheduled = shouldRebuildSearch ? await this.store.scheduleSearchRebuild() : false;

    return {
      affectedPeers: peers.length,
      conversationsCreated,
      ftsScheduled,
    };
  }
}
