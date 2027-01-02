import { AccountService } from '@acidify/cecilia-core/account/service';
import { ChatStore } from '@acidify/cecilia-core/chat-store/service';
import { ChatClient } from '@acidify/cecilia-core/client';
import { CollectionService } from '@acidify/cecilia-core/collections/service';
import { ContactService } from '@acidify/cecilia-core/contacts/service';
import { definePlugin } from '@acidify/cecilia-core/context';
import { ConversationService } from '@acidify/cecilia-core/conversations/service';
import { FaceService } from '@acidify/cecilia-core/faces/service';
import { ImportService } from '@acidify/cecilia-core/import/service';
import { MailService } from '@acidify/cecilia-core/mail/service';
import { ProtocolService } from '@acidify/cecilia-core/protocol/service';
import { QzoneService } from '@acidify/cecilia-core/qzone/service';
import { SyncService } from '@acidify/cecilia-core/sync/service';

import { createCoreRouter } from './router.ts';
import { CoreRpc } from './service.ts';

export const RpcPlugin = definePlugin({
  name: 'rpc',
  inject: {
    client: ChatClient,
    store: ChatStore,
    contacts: ContactService,
    conversations: ConversationService,
    faces: FaceService,
    sync: SyncService,
    qzone: QzoneService,
    collections: CollectionService,
    imports: ImportService,
    mail: MailService,
    protocol: ProtocolService,
    account: AccountService,
  },
  provides: [CoreRpc],
  apply(ctx) {
    const router = createCoreRouter({
      ctx,
      client: ctx.client,
      store: ctx.store,
      contacts: ctx.contacts,
      conversations: ctx.conversations,
      faces: ctx.faces,
      sync: ctx.sync,
      qzone: ctx.qzone,
      collections: ctx.collections,
      imports: ctx.imports,
      mail: ctx.mail,
      protocol: ctx.protocol,
      account: ctx.account,
    });
    ctx.provide(CoreRpc, new CoreRpc(router, ctx.logger));
  },
});
