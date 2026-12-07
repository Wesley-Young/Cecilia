import { definePlugin } from '#main/context.ts';
import { NetworkService } from '#main/plugins/network/service.ts';
import { SecretStore } from '#main/plugins/secrets/service.ts';
import { loadRegistry, type ProfileRegistry } from './profiles.ts';
import { AccountHost, type AccountHostOptions } from './service.ts';

export const AccountsPlugin = definePlugin({
  name: 'accounts',
  inject: { secrets: SecretStore, network: NetworkService },
  provides: [AccountHost],
  async apply(ctx, options: AccountHostOptions) {
    const registry: ProfileRegistry = options.mock
      ? { activeId: 'mock', profiles: [] }
      : await loadRegistry(options.profilesDir, ctx.logger);
    ctx.provide(AccountHost, new AccountHost(options, registry, ctx.secrets, ctx.network, ctx.logger));
  },
  start(ctx) {
    ctx.resolve(AccountHost).start();
  },
});
