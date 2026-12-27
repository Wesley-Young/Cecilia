import { KyselyService } from '@fraqjs/plugin-kysely';

import { ChatStore } from '#core/chat-store/service.ts';
import { ChatClient } from '#core/client/service.ts';
import { ContactService } from '#core/contacts/service.ts';
import { definePlugin } from '#core/context.ts';
import { ImportService } from './service.ts';

export const ImportPlugin = definePlugin({
  name: 'import',
  inject: {
    kysely: KyselyService,
    client: ChatClient,
    store: ChatStore,
    contacts: ContactService,
  },
  provides: [ImportService],
  apply(ctx) {
    ctx.provide(ImportService, new ImportService(ctx, ctx.kysely, ctx.client, ctx.store, ctx.contacts));
  },
});
