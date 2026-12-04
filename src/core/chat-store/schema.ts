import type { SchemaDefinition } from '@fraqjs/plugin-kysely';
import type { Generated, Selectable } from 'kysely';

import type { ChatMessage, MessageStatus } from '#core/model/message.ts';
import type { Scene } from '#core/model/peer.ts';

export interface MessageTable {
  id: Generated<number>;
  scene: Scene;
  peer_uin: number;
  /** Null until the server assigns one. */
  seq: number | null;
  time: number;
  sender_uin: number;
  sender_name: string;
  /** JSON of `Segment[]`. */
  segments: string;
  status: MessageStatus;
  outgoing: number;
  /** Set on messages sent from this device, to match the server's echo. */
  client_seq: number | null;
  random: number | null;
  /** Who recalled the message; null when not recalled or unknown. */
  recall_operator_uin: number | null;
  recall_operator_name: string | null;
  recall_by_self: number | null;
}

export interface DownloadedFileTable {
  scene: Scene;
  peer_uin: number;
  file_id: string;
  path: string;
  file_name: string;
  size: number;
  downloaded_at: number;
}

export interface MessageReactionTable {
  group_uin: number;
  seq: number;
  code: string;
  type: number;
  count: number;
  is_added: number;
  position: number;
}

declare module '@fraqjs/plugin-kysely' {
  interface FraqDatabase {
    cecilia_messages: MessageTable;
    cecilia_downloaded_files: DownloadedFileTable;
    cecilia_message_reactions: MessageReactionTable;
  }
}

export type MessageRow = Selectable<MessageTable>;
export type MessageReactionRow = Selectable<MessageReactionTable>;

export function toChatMessage(row: MessageRow): ChatMessage {
  return {
    id: row.id,
    peer: { scene: row.scene, uin: row.peer_uin },
    seq: row.seq,
    time: row.time,
    sender: { uin: row.sender_uin, name: row.sender_name },
    segments: JSON.parse(row.segments),
    status: row.status,
    outgoing: row.outgoing === 1,
    recalledBy:
      row.recall_operator_uin === null
        ? null
        : {
            uin: row.recall_operator_uin,
            name: row.recall_operator_name || String(row.recall_operator_uin),
            self: row.recall_by_self === 1,
          },
    reactions: [],
  };
}

export const messageSchema: SchemaDefinition = {
  name: 'cecilia/messages',
  migrations: {
    '001_create': {
      async up(db) {
        await db.schema
          .createTable('cecilia_messages')
          .addColumn('id', 'integer', (column) => column.primaryKey().autoIncrement())
          .addColumn('scene', 'text', (column) => column.notNull())
          .addColumn('peer_uin', 'integer', (column) => column.notNull())
          .addColumn('seq', 'integer')
          .addColumn('time', 'integer', (column) => column.notNull())
          .addColumn('sender_uin', 'integer', (column) => column.notNull())
          .addColumn('sender_name', 'text', (column) => column.notNull())
          .addColumn('segments', 'text', (column) => column.notNull())
          .addColumn('status', 'text', (column) => column.notNull())
          .addColumn('outgoing', 'integer', (column) => column.notNull())
          .addColumn('client_seq', 'integer')
          .addColumn('random', 'integer')
          .execute();
        // SQLite treats NULLs as distinct, so any number of unsent messages fit under the unique index.
        await db.schema
          .createIndex('cecilia_messages_seq')
          .on('cecilia_messages')
          .columns(['scene', 'peer_uin', 'seq'])
          .unique()
          .execute();
        await db.schema
          .createIndex('cecilia_messages_pending')
          .on('cecilia_messages')
          .columns(['scene', 'peer_uin', 'client_seq', 'random'])
          .execute();
      },
    },
    '002_recall_operator': {
      async up(db) {
        await db.schema.alterTable('cecilia_messages').addColumn('recall_operator_uin', 'integer').execute();
        await db.schema.alterTable('cecilia_messages').addColumn('recall_operator_name', 'text').execute();
        await db.schema.alterTable('cecilia_messages').addColumn('recall_by_self', 'integer').execute();
      },
    },
    '003_downloaded_files': {
      async up(db) {
        await db.schema
          .createTable('cecilia_downloaded_files')
          .addColumn('scene', 'text', (column) => column.notNull())
          .addColumn('peer_uin', 'integer', (column) => column.notNull())
          .addColumn('file_id', 'text', (column) => column.notNull())
          .addColumn('path', 'text', (column) => column.notNull())
          .addColumn('file_name', 'text', (column) => column.notNull())
          .addColumn('size', 'integer', (column) => column.notNull())
          .addColumn('downloaded_at', 'integer', (column) => column.notNull())
          .addPrimaryKeyConstraint('cecilia_downloaded_files_pk', ['scene', 'peer_uin', 'file_id'])
          .execute();
      },
    },
    '004_message_reactions': {
      async up(db) {
        await db.schema
          .createTable('cecilia_message_reactions')
          .addColumn('group_uin', 'integer', (column) => column.notNull())
          .addColumn('seq', 'integer', (column) => column.notNull())
          .addColumn('code', 'text', (column) => column.notNull())
          .addColumn('type', 'integer', (column) => column.notNull())
          .addColumn('count', 'integer', (column) => column.notNull())
          .addColumn('is_added', 'integer', (column) => column.notNull())
          .addColumn('position', 'integer', (column) => column.notNull())
          .addPrimaryKeyConstraint('cecilia_message_reactions_pk', ['group_uin', 'seq', 'code', 'type'])
          .execute();
        await db.schema
          .createIndex('cecilia_message_reactions_msg')
          .on('cecilia_message_reactions')
          .columns(['group_uin', 'seq', 'position'])
          .execute();
      },
    },
  },
};
