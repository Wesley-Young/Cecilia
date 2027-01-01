import type { SchemaDefinition } from '@fraqjs/plugin-kysely';
import { type Generated, type Selectable, sql } from 'kysely';

import type { ChatMessage, InlineKeyboard, MessageStatus } from '#core/model/message.ts';
import type { Scene } from '#core/model/peer.ts';
import type { SearchMessageType } from '#core/model/search.ts';
import { mergeAdjacentTextSegments, type Segment } from '#core/model/segment.ts';

export interface MessageTable {
  id: Generated<number>;
  scene: Scene;
  peer_uin: number;
  /** Null until the server assigns one. */
  seq: number | null;
  /** Server seq an unsent message is anchored after (0 before any sent message); null once `seq` is assigned. */
  anchor_seq: number | null;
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
  /** JSON of `InlineKeyboard`, or null when the message carries none. */
  inline_keyboard: string | null;
}

export interface MessageReactionTable {
  group_uin: number;
  seq: number;
  code: string;
  type: number;
  count: number;
  is_added: number;
  position: number;
  /** JSON array of up to 3 known reactor UINs (newest first). */
  sample_uins: string;
}

export interface MessageSearchStateTable {
  id: number;
  index_version: number;
  cursor_id: number | null;
  completed: number;
}

export interface MessageTypeTable {
  scene: Scene;
  peer_uin: number;
  type: Exclude<SearchMessageType, 'all'>;
  time: number;
  message_id: number;
}

export interface DatalineDedupTable {
  peer_uin: number;
  dedup_key: string;
  seq: number;
}

declare module '@fraqjs/plugin-kysely' {
  interface FraqDatabase {
    cecilia_messages: MessageTable;
    cecilia_message_reactions: MessageReactionTable;
    cecilia_message_search_state: MessageSearchStateTable;
    cecilia_message_types: MessageTypeTable;
    cecilia_dataline_dedup: DatalineDedupTable;
  }
}

export type MessageRow = Selectable<MessageTable>;
export type MessageReactionRow = Selectable<MessageReactionTable>;

function parseInlineKeyboard(raw: string | null): InlineKeyboard | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as InlineKeyboard | null;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.rows) || parsed.rows.length === 0) {
      return undefined;
    }
    return parsed;
  } catch {
    return undefined;
  }
}

export function toChatMessage(row: MessageRow): ChatMessage {
  const inlineKeyboard = parseInlineKeyboard(row.inline_keyboard);
  return {
    id: row.id,
    peer: { scene: row.scene, uin: row.peer_uin },
    seq: row.seq,
    anchorSeq: row.anchor_seq,
    time: row.time,
    sender: { uin: row.sender_uin, name: row.sender_name },
    segments: mergeAdjacentTextSegments(JSON.parse(row.segments) as Segment[]),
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
    ...(inlineKeyboard ? { inlineKeyboard } : {}),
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
    '005_anchor_seq': {
      async up(db) {
        await db.schema.alterTable('cecilia_messages').addColumn('anchor_seq', 'integer').execute();
        await db
          .updateTable('cecilia_messages')
          .set((eb) => ({
            anchor_seq: eb.fn.coalesce(
              eb
                .selectFrom('cecilia_messages as sent')
                .select((seb) => seb.fn.max('sent.seq').as('seq'))
                .whereRef('sent.scene', '=', 'cecilia_messages.scene')
                .whereRef('sent.peer_uin', '=', 'cecilia_messages.peer_uin')
                .where('sent.seq', 'is not', null)
                .where((web) =>
                  web.or([
                    web('sent.time', '<', web.ref('cecilia_messages.time')),
                    web.and([
                      web('sent.time', '=', web.ref('cecilia_messages.time')),
                      web('sent.id', '<', web.ref('cecilia_messages.id')),
                    ]),
                  ]),
                ),
              eb.val(0),
            ),
          }))
          .where('seq', 'is', null)
          .execute();
        await db.schema
          .createIndex('cecilia_messages_anchor')
          .on('cecilia_messages')
          .columns(['scene', 'peer_uin', 'anchor_seq', 'id'])
          .execute();
      },
    },
    '006_reaction_sample_uins': {
      async up(db) {
        await db.schema
          .alterTable('cecilia_message_reactions')
          .addColumn('sample_uins', 'text', (column) => column.notNull().defaultTo('[]'))
          .execute();
      },
    },
    '007_drop_downloaded_files': {
      async up(db) {
        await db.schema.dropTable('cecilia_downloaded_files').ifExists().execute();
      },
    },
    '008_message_search_fts': {
      async up(db) {
        await sql`
          create virtual table cecilia_messages_fts using fts5(
            content,
            peer_key,
            content='',
            contentless_delete=1,
            tokenize='unicode61 remove_diacritics 2',
            prefix='1'
          )
        `.execute(db);
        await sql`
          create trigger cecilia_messages_fts_delete
          after delete on cecilia_messages
          begin
            delete from cecilia_messages_fts where rowid = old.id;
          end
        `.execute(db);
        await db.schema
          .createTable('cecilia_message_search_state')
          .addColumn('id', 'integer', (column) => column.primaryKey())
          .addColumn('index_version', 'integer', (column) => column.notNull())
          .addColumn('cursor_id', 'integer')
          .addColumn('completed', 'integer', (column) => column.notNull().defaultTo(0))
          .execute();
      },
    },
    '009_dataline_dedup': {
      async up(db) {
        await db.schema
          .createTable('cecilia_dataline_dedup')
          .addColumn('peer_uin', 'integer', (column) => column.notNull())
          .addColumn('dedup_key', 'text', (column) => column.notNull())
          .addColumn('seq', 'integer', (column) => column.notNull())
          .addPrimaryKeyConstraint('cecilia_dataline_dedup_pk', ['peer_uin', 'dedup_key'])
          .execute();
      },
    },
    '010_message_search_filters': {
      async up(db) {
        await db.schema
          .createIndex('cecilia_messages_peer_time')
          .on('cecilia_messages')
          .columns(['scene', 'peer_uin', 'time', 'id'])
          .execute();
        await db.schema
          .createTable('cecilia_message_types')
          .addColumn('scene', 'text', (column) => column.notNull())
          .addColumn('peer_uin', 'integer', (column) => column.notNull())
          .addColumn('type', 'text', (column) => column.notNull())
          .addColumn('time', 'integer', (column) => column.notNull())
          .addColumn('message_id', 'integer', (column) => column.notNull())
          .addPrimaryKeyConstraint('cecilia_message_types_pk', ['message_id', 'type'])
          .execute();
        await db.schema
          .createIndex('cecilia_message_types_lookup')
          .on('cecilia_message_types')
          .columns(['scene', 'peer_uin', 'type', 'time desc', 'message_id desc'])
          .execute();
        await sql`
          create trigger cecilia_message_types_delete
          after delete on cecilia_messages
          begin
            delete from cecilia_message_types where message_id = old.id;
          end
        `.execute(db);
      },
    },
    '011_message_search_senders': {
      async up(db) {
        await db.schema
          .createIndex('cecilia_messages_peer_sender_time')
          .on('cecilia_messages')
          .columns(['scene', 'peer_uin', 'sender_uin', 'time desc', 'id desc'])
          .execute();
      },
    },
    '012_message_search_global_indexes': {
      async up(db) {
        await db.schema
          .createIndex('cecilia_messages_sender_time')
          .on('cecilia_messages')
          .columns(['sender_uin', 'time desc', 'id desc'])
          .execute();
        await db.schema
          .createIndex('cecilia_message_types_global_lookup')
          .on('cecilia_message_types')
          .columns(['type', 'time desc', 'message_id desc'])
          .execute();
        await db.schema
          .createIndex('cecilia_messages_time')
          .on('cecilia_messages')
          .columns(['time desc', 'id desc'])
          .execute();
      },
    },
    '013_message_startup_indexes': {
      async up(db) {
        await sql`
          create index cecilia_messages_sending
          on cecilia_messages (id)
          where status = 'sending' and seq is null
        `.execute(db);
        await sql`
          create index cecilia_messages_local_media
          on cecilia_messages (id)
          where instr(segments, '"local:') > 0 or instr(segments, '"local-record:') > 0
        `.execute(db);
      },
    },
    '014_message_inline_keyboard': {
      async up(db) {
        await db.schema.alterTable('cecilia_messages').addColumn('inline_keyboard', 'text').execute();
      },
    },
  },
};
