import type { SchemaDefinition } from '@fraqjs/plugin-kysely';
import { type Selectable, sql } from 'kysely';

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

export function toConversation(row: ConversationRow): Conversation {
  return {
    peer: { scene: row.scene, uin: row.peer_uin },
    name: row.name,
    summary: row.summary,
    time: row.time,
    unread: row.unread,
    pinned: row.pinned === 1,
    muted: row.muted === 1,
    assistant: row.assistant === 1,
    shielded: row.shielded === 1,
    atMeSeq: row.at_me_seq,
    replyMeSeq: row.reply_me_seq,
    atAllSeq: row.at_all_seq,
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
        await sql`
          update cecilia_conversations
          set read_seq = last_seq, read_time = last_seq_time
          where unread = 0 and last_seq > 0
        `.execute(db);
      },
    },
  },
};
