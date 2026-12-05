import { KyselyService } from '@fraqjs/plugin-kysely';

import { ChatClient } from '#core/client/service.ts';
import { ContactService } from '#core/contacts/service.ts';
import { definePlugin } from '#core/context.ts';
import { conversationSchema } from './schema.ts';
import { ConversationService } from './service.ts';

export const ConversationsPlugin = definePlugin({
  name: 'conversations',
  inject: { kysely: KyselyService, client: ChatClient, contacts: ContactService },
  provides: [ConversationService],
  apply(ctx) {
    ctx.kysely.schemas.register(conversationSchema);
    const conversations = new ConversationService(ctx, ctx.kysely, ctx.client, ctx.contacts);
    ctx.provide(ConversationService, conversations);
    ctx.on('store/message', (message) => conversations.update(message));
    ctx.on('store/message-deleted', ({ peer, latest }) => conversations.onMessageDeleted(peer, latest));
    ctx.on('store/history-latest', (message) => conversations.syncHistory(message));
    ctx.on('contacts/updated', () => conversations.syncContacts());
    ctx.on('contacts/friend', (friend) => conversations.syncContact({ scene: 'friend', uin: friend.uin }));
    ctx.on('contacts/group', (group) => conversations.syncContact({ scene: 'group', uin: group.uin }));
    ctx.on('client/pin', ({ peer, pinned }) => conversations.setPinned(peer, pinned));
    ctx.on('client/login', async (state) => {
      if (state.kind === 'online') await conversations.syncPinned();
    });
  },
});
