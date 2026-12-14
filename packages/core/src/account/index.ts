import { ChatClient } from '#core/client/service.ts';
import { definePlugin } from '#core/context.ts';
import { SettingsStore } from '#core/settings/service.ts';
import { AccountService } from './service.ts';

export const AccountPlugin = definePlugin({
  name: 'account',
  inject: {
    settings: SettingsStore,
    client: ChatClient,
  },
  provides: [AccountService],
  apply(ctx) {
    ctx.provide(AccountService, new AccountService(ctx.settings, ctx.client));
  },
});
