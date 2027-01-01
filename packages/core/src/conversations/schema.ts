import type { SchemaDefinition } from '@fraqjs/plugin-kysely';
import type { Selectable } from 'kysely';

import type { Conversation } from '#core/model/contact.ts';
import type { Scene } from '#core/model/peer.ts';

export interface ConversationTable {
  scene: Scene;
  peer_uin: number;
  name: string;
  summary: string;
  time: number;
  unread: number;
  pinned: number;
  muted: number;
  assistant: number;
  shielded: number;
  /** Seq of the newest message reflected in `summary`; 0 when empty or unknown. */
  summary_seq: number;
  /** Sender UIN embedded at the start of an incoming group `summary`; 0 when none or not applicable. */
  summary_sender_uin: number;
  /** Sender name embedded at the start of an incoming group `summary` (followed by `": "`); empty when not applicable. */
  summary_sender_name: string;
  /** Whether the summary sender had an explicit group card: 1 = yes, 0 = no, -1 = unknown. */
  summary_sender_has_card: number;
  /** The newest seq seen; unread counts only messages past it, so a message is never counted twice. */
  last_seq: number;
  /** Time of the message at `last_seq`, needed to mark friend messages as read. */
  last_seq_time: number;
  /** Seq of the latest unread message mentioning the signed-in user; 0 when none. */
  at_me_seq: number;
  /** Seq of the latest unread message replying to the signed-in user; 0 when none. */
  reply_me_seq: number;
  /** Seq of the latest unread message mentioning everyone (@all); 0 when none. */
  at_all_seq: number;
  /** Seq of the oldest unread message; 0 when none or unknown. */
  first_unread_seq: number;
  /** Highest message seq known to be read locally or on another device; 0 when unknown. */
  read_seq: number;
  /** Highest read message time in Unix seconds (used for friend reads when `read_seq` is 0); 0 when unknown. */
  read_time: number;
  /** 1 when a local read has not yet been acknowledged by the server (`markRead` failed or ran offline). */
  read_dirty: number;
}

declare module '@fraqjs/plugin-kysely' {
  interface FraqDatabase {
    cecilia_conversations: ConversationTable;
  }
}

export type ConversationRow = Selectable<ConversationTable>;

export function toConversation(row: ConversationRow, summarySender?: Conversation['summarySender']): Conversation {
  return {
    peer: { scene: row.scene, uin: row.peer_uin },
    name: row.name,
    summary: row.summary,
    ...(summarySender ? { summarySender } : {}),
    time: row.time,
    unread: row.unread,
    pinned: row.pinned === 1,
    muted: row.muted === 1,
    assistant: row.assistant === 1,
    shielded: row.shielded === 1,
    atMeSeq: row.at_me_seq,
    replyMeSeq: row.reply_me_seq,
    atAllSeq: row.at_all_seq,
    firstUnreadSeq: row.first_unread_seq,
  };
}

export const conversationSchema: SchemaDefinition = {
  name: 'cecilia/conversations',
  migrations: {
    '001_create': {
      async up(db) {
        await db.schema
          .createTable('cecilia_conversations')
          .addColumn('scene', 'text', (column) => column.notNull())
          .addColumn('peer_uin', 'integer', (column) => column.notNull())
          .addColumn('name', 'text', (column) => column.notNull())
          .addColumn('summary', 'text', (column) => column.notNull())
          .addColumn('time', 'integer', (column) => column.notNull())
          .addColumn('unread', 'integer', (column) => column.notNull())
          .addColumn('pinned', 'integer', (column) => column.notNull())
          .addColumn('last_seq', 'integer', (column) => column.notNull())
          .addColumn('last_seq_time', 'integer', (column) => column.notNull())
          .addPrimaryKeyConstraint('cecilia_conversations_pk', ['scene', 'peer_uin'])
          .execute();
      },
    },
    '002_muted': {
      async up(db) {
        await db.schema
          .alterTable('cecilia_conversations')
          .addColumn('muted', 'integer', (column) => column.notNull().defaultTo(0))
          .execute();
      },
    },
    '003_assistant': {
      async up(db) {
        await db.schema
          .alterTable('cecilia_conversations')
          .addColumn('assistant', 'integer', (column) => column.notNull().defaultTo(0))
          .execute();
      },
    },
    '004_mention': {
      async up(db) {
        await db.schema
          .alterTable('cecilia_conversations')
          .addColumn('at_me_seq', 'integer', (column) => column.notNull().defaultTo(0))
          .execute();
        await db.schema
          .alterTable('cecilia_conversations')
          .addColumn('reply_me_seq', 'integer', (column) => column.notNull().defaultTo(0))
          .execute();
        await db.schema
          .alterTable('cecilia_conversations')
          .addColumn('at_all_seq', 'integer', (column) => column.notNull().defaultTo(0))
          .execute();
      },
    },
    '005_summary_seq': {
      async up(db) {
        await db.schema
          .alterTable('cecilia_conversations')
          .addColumn('summary_seq', 'integer', (column) => column.notNull().defaultTo(0))
          .execute();
      },
    },
    '006_shielded': {
      async up(db) {
        await db.schema
          .alterTable('cecilia_conversations')
          .addColumn('shielded', 'integer', (column) => column.notNull().defaultTo(0))
          .execute();
      },
    },
    '007_read_sync': {
      async up(db) {
        await db.schema
          .alterTable('cecilia_conversations')
          .addColumn('read_seq', 'integer', (column) => column.notNull().defaultTo(0))
          .execute();
        await db.schema
          .alterTable('cecilia_conversations')
          .addColumn('read_time', 'integer', (column) => column.notNull().defaultTo(0))
          .execute();
        await db.schema
          .alterTable('cecilia_conversations')
          .addColumn('read_dirty', 'integer', (column) => column.notNull().defaultTo(0))
          .execute();
        await db
          .updateTable('cecilia_conversations')
          .set((eb) => ({
            read_seq: eb.ref('last_seq'),
            read_time: eb.ref('last_seq_time'),
          }))
          .where('unread', '=', 0)
          .where('last_seq', '>', 0)
          .execute();
      },
    },
    '008_first_unread': {
      async up(db) {
        await db.schema
          .alterTable('cecilia_conversations')
          .addColumn('first_unread_seq', 'integer', (column) => column.notNull().defaultTo(0))
          .execute();
        await db
          .updateTable('cecilia_conversations')
          .set((eb) => ({ first_unread_seq: eb('read_seq', '+', 1) }))
          .where('unread', '>', 0)
          .where('read_seq', '>', 0)
          .whereRef('last_seq', '>', 'read_seq')
          .execute();
        const messagesTable = await db
          .selectFrom('sqlite_master')
          .select('name')
          .where('type', '=', 'table')
          .where('name', '=', 'cecilia_messages')
          .executeTakeFirst();
        if (!messagesTable) return;
        const rows = await db
          .selectFrom('cecilia_conversations')
          .select(['scene', 'peer_uin', 'unread', 'read_seq'])
          .where('unread', '>', 0)
          .execute();
        for (const row of rows) {
          if (row.read_seq > 0) {
            const firstAfterRead = await db
              .selectFrom('cecilia_messages')
              .select((eb) => eb.fn.min('seq').as('seq'))
              .where('scene', '=', row.scene)
              .where('peer_uin', '=', row.peer_uin)
              .where('seq', 'is not', null)
              .where('seq', '>', row.read_seq)
              .executeTakeFirst();
            if (firstAfterRead?.seq === row.read_seq + 1) {
              const firstIncoming = await db
                .selectFrom('cecilia_messages')
                .select((eb) => eb.fn.min('seq').as('seq'))
                .where('scene', '=', row.scene)
                .where('peer_uin', '=', row.peer_uin)
                .where('seq', 'is not', null)
                .where('seq', '>', row.read_seq)
                .where('outgoing', '=', 0)
                .where('status', '=', 'sent')
                .executeTakeFirst();
              const seq = firstIncoming?.seq;
              if (seq != null && seq > 0) {
                await db
                  .updateTable('cecilia_conversations')
                  .set({ first_unread_seq: seq })
                  .where('scene', '=', row.scene)
                  .where('peer_uin', '=', row.peer_uin)
                  .execute();
              }
            }
          } else {
            const offset = Math.max(0, row.unread - 1);
            const nth = await db
              .selectFrom('cecilia_messages')
              .select('seq')
              .where('scene', '=', row.scene)
              .where('peer_uin', '=', row.peer_uin)
              .where('seq', 'is not', null)
              .where('outgoing', '=', 0)
              .where('status', '=', 'sent')
              .orderBy('seq', 'desc')
              .limit(1)
              .offset(offset)
              .executeTakeFirst();
            const seq = nth?.seq;
            if (seq != null && seq > 0) {
              await db
                .updateTable('cecilia_conversations')
                .set({ first_unread_seq: seq })
                .where('scene', '=', row.scene)
                .where('peer_uin', '=', row.peer_uin)
                .execute();
            }
          }
        }
      },
    },
    '009_summary_sender': {
      async up(db) {
        await db.schema
          .alterTable('cecilia_conversations')
          .addColumn('summary_sender_uin', 'integer', (column) => column.notNull().defaultTo(0))
          .execute();
        await db.schema
          .alterTable('cecilia_conversations')
          .addColumn('summary_sender_name', 'text', (column) => column.notNull().defaultTo(''))
          .execute();
        await db.schema
          .alterTable('cecilia_conversations')
          .addColumn('summary_sender_has_card', 'integer', (column) => column.notNull().defaultTo(-1))
          .execute();
        const messagesTable = await db
          .selectFrom('sqlite_master')
          .select('name')
          .where('type', '=', 'table')
          .where('name', '=', 'cecilia_messages')
          .executeTakeFirst();
        if (!messagesTable) return;
        const rows = await db
          .selectFrom('cecilia_conversations')
          .select(['peer_uin', 'summary', 'summary_seq'])
          .where('scene', '=', 'group')
          .where('summary_seq', '>', 0)
          .execute();
        for (const row of rows) {
          const message = await db
            .selectFrom('cecilia_messages')
            .select(['sender_uin', 'sender_name'])
            .where('scene', '=', 'group')
            .where('peer_uin', '=', row.peer_uin)
            .where('seq', '=', row.summary_seq)
            .where('outgoing', '=', 0)
            .where('status', '=', 'sent')
            .executeTakeFirst();
          if (!message || message.sender_uin <= 0 || !message.sender_name) continue;
          if (!row.summary.startsWith(`${message.sender_name}: `)) continue;
          await db
            .updateTable('cecilia_conversations')
            .set({
              summary_sender_uin: message.sender_uin,
              summary_sender_name: message.sender_name,
              summary_sender_has_card: -1,
            })
            .where('scene', '=', 'group')
            .where('peer_uin', '=', row.peer_uin)
            .execute();
        }
      },
    },
  },
};
