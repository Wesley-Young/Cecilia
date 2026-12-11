import { AccountService } from '#core/account/service.ts';
import { ChatStore } from '#core/chat-store/service.ts';
import { ChatClient } from '#core/client/service.ts';
import { ContactService } from '#core/contacts/service.ts';
import { definePlugin } from '#core/context.ts';
import { ConversationService } from '#core/conversations/service.ts';
import { FaceService } from '#core/faces/service.ts';
import { SyncService } from '#core/sync/service.ts';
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
      account: ctx.account,
    });
    ctx.provide(CoreRpc, new CoreRpc(router, ctx.logger));
  },
});
