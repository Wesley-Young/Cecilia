import { ChatStore } from '#core/chat-store/service.ts';
import { ChatClient } from '#core/client/service.ts';
import { definePlugin } from '#core/context.ts';
import { CollectionService } from './service.ts';

export const CollectionsPlugin = definePlugin({
  name: 'collections',
  inject: {
    client: ChatClient,
    store: ChatStore,
  },
  provides: [CollectionService],
  apply(ctx) {
    ctx.provide(CollectionService, new CollectionService(ctx, ctx.client, ctx.store));
  },
});
