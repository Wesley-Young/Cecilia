import { definePlugin } from '#main/context.ts';
import { NetworkService } from '#main/plugins/network/service.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { SecretStore } from '#main/plugins/secrets/service.ts';
import { AccountManager, type AccountManagerOptions } from './manager.ts';
import { AccountBackend } from './service.ts';

export const AccountsPlugin = definePlugin({
  name: 'accounts',
  inject: { prefs: ShellPrefsStore, secrets: SecretStore, network: NetworkService },
  provides: [AccountBackend],
  async apply(ctx, options: AccountManagerOptions) {
    const manager = new AccountManager(options, ctx.prefs, ctx.secrets, ctx.network, ctx.logger);
    await manager.prepare();
    ctx.provide(AccountBackend, manager);
  },
  start(ctx) {
    ctx.resolve(AccountBackend).start();
  },
});
