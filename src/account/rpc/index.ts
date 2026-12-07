import { AccountService } from '#core/account/service.ts';
import { ChatStore } from '#core/chat-store/service.ts';
import { ChatClient } from '#core/client/service.ts';
import { ContactService } from '#core/contacts/service.ts';
import { definePlugin } from '#core/context.ts';
import { ConversationService } from '#core/conversations/service.ts';
import { FaceService } from '#core/faces/service.ts';
import { VoiceService } from '#core/voice/service.ts';
import { createCoreRouter } from './router.ts';
import { RpcServer } from './service.ts';

export const RpcPlugin = definePlugin({
  name: 'rpc',
  inject: {
    client: ChatClient,
    store: ChatStore,
    contacts: ContactService,
    conversations: ConversationService,
    faces: FaceService,
    voice: VoiceService,
    account: AccountService,
  },
  provides: [RpcServer],
  apply(ctx) {
    const router = createCoreRouter({
      ctx,
      client: ctx.client,
      store: ctx.store,
      contacts: ctx.contacts,
      conversations: ctx.conversations,
      faces: ctx.faces,
      voice: ctx.voice,
      account: ctx.account,
    });
    ctx.provide(RpcServer, new RpcServer(router, ctx.logger));
  },
});
