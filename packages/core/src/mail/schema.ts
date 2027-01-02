import type { SchemaDefinition } from '@fraqjs/plugin-kysely';
import type { Generated, Selectable } from 'kysely';

import type { MailItem } from '#core/model/mail.ts';

export interface MailTable {
  id: Generated<number>;
  mail_id: string;
  sender: string;
  name: string;
  subject: string;
  preview: string;
  time: number;
  read_url: string;
  unread: number;
}

declare module '@fraqjs/plugin-kysely' {
  interface FraqDatabase {
    cecilia_mail: MailTable;
  }
}

export type MailRow = Selectable<MailTable>;

export function toMailItem(row: MailRow): MailItem {
  return {
    id: row.id,
    mailId: row.mail_id,
    sender: row.sender,
    name: row.name,
    subject: row.subject,
    preview: row.preview,
    time: row.time,
    readUrl: row.read_url,
    unread: row.unread === 1,
  };
}

export const mailSchema: SchemaDefinition = {
  name: 'cecilia/mail',
  migrations: {
    '001_create': {
      async up(db) {
        await db.schema
          .createTable('cecilia_mail')
          .addColumn('id', 'integer', (column) => column.primaryKey().autoIncrement())
          .addColumn('mail_id', 'text', (column) => column.notNull().unique())
          .addColumn('sender', 'text', (column) => column.notNull())
          .addColumn('name', 'text', (column) => column.notNull())
          .addColumn('subject', 'text', (column) => column.notNull())
          .addColumn('preview', 'text', (column) => column.notNull())
          .addColumn('time', 'integer', (column) => column.notNull())
          .addColumn('read_url', 'text', (column) => column.notNull())
          .addColumn('unread', 'integer', (column) => column.notNull())
          .execute();
        await db.schema
          .createIndex('cecilia_mail_order')
          .on('cecilia_mail')
          .columns(['time desc', 'id desc'])
          .execute();
      },
    },
  },
};
