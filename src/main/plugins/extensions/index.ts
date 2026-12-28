import { definePlugin } from '#main/context.ts';
import { AccountBackend } from '#main/plugins/accounts/service.ts';
import { NetworkService } from '#main/plugins/network/service.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { SecretStore } from '#main/plugins/secrets/service.ts';
import { type ExtensionHostOptions, ExtensionHostService } from './service.ts';

export const ExtensionHostPlugin = definePlugin({
  name: 'extensions',
  inject: {
    network: NetworkService,
    secrets: SecretStore,
    accounts: AccountBackend,
    prefs: ShellPrefsStore,
  },
  provides: [ExtensionHostService],
  async apply(ctx, options: ExtensionHostOptions) {
    ctx.provide(
      ExtensionHostService,
      await ExtensionHostService.create(options, ctx.network, ctx.secrets, ctx.accounts, ctx.prefs, ctx.logger),
    );
  },
  async start(ctx) {
    await ctx.resolve(ExtensionHostService).start();
  },
});
