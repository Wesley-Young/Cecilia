import { ProfileStore } from '#account/profiles.ts';
import { definePlugin } from '#main/context.ts';
import { NetworkService } from '#main/plugins/network/service.ts';
import { SecretStore } from '#main/plugins/secrets/service.ts';
import { LocalAccountBackend, type LocalAccountOptions } from './local.ts';
import { AccountBackend } from './service.ts';

export const AccountsPlugin = definePlugin({
  name: 'accounts',
  inject: { secrets: SecretStore, network: NetworkService },
  provides: [AccountBackend],
  async apply(ctx, options: LocalAccountOptions) {
    const profiles = await ProfileStore.load(options.profilesDir, options.mock, ctx.logger);
    ctx.provide(AccountBackend, new LocalAccountBackend(options, profiles, ctx.secrets, ctx.network, ctx.logger));
  },
  start(ctx) {
    ctx.resolve(AccountBackend).start();
  },
});
