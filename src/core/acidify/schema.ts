import type { SchemaDefinition } from '@fraqjs/plugin-kysely';

export interface IdentityTable {
  uin: number;
  uid: string;
  updated_at: number;
}

declare module '@fraqjs/plugin-kysely' {
  interface FraqDatabase {
    cecilia_identities: IdentityTable;
  }
}

export const identitySchema: SchemaDefinition = {
  name: 'cecilia/identities',
  migrations: {
    '001_create': {
      async up(db) {
        await db.schema
          .createTable('cecilia_identities')
          .addColumn('uin', 'integer', (column) => column.primaryKey())
          .addColumn('uid', 'text', (column) => column.notNull())
          .addColumn('updated_at', 'integer', (column) => column.notNull())
          .execute();
        await db.schema.createIndex('cecilia_identities_uid').on('cecilia_identities').column('uid').unique().execute();
      },
    },
  },
};
