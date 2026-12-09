import { ChatStore } from '#core/chat-store/service.ts';
import { ChatClient } from '#core/client/service.ts';
import { ContactService } from '#core/contacts/service.ts';
import { definePlugin } from '#core/context.ts';
import { ConversationService } from '#core/conversations/service.ts';
import { SettingsStore } from '#core/settings/service.ts';
import { SyncService } from './service.ts';

export const SyncPlugin = definePlugin({
  name: 'sync',
  inject: {
    client: ChatClient,
    settings: SettingsStore,
    contacts: ContactService,
    store: ChatStore,
    conversations: ConversationService,
  },
  provides: [SyncService],
  apply(ctx) {
    const sync = new SyncService(ctx, ctx.client, ctx.settings, ctx.contacts, ctx.store, ctx.conversations);
    ctx.provide(SyncService, sync);
    ctx.on('client/login', (state) => {
      sync.onLoginStateChanged(state.kind === 'online');
    });
  },
});
