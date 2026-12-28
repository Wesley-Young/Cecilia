import { definePlugin } from '#main/context.ts';
import { AccountBackend } from '#main/plugins/accounts/service.ts';
import { NetworkService } from '#main/plugins/network/service.ts';
import type { NoticesOptions } from './schema.ts';
import { NoticesService } from './service.ts';

export const NoticesPlugin = definePlugin({
  name: 'notices',
  inject: {
    network: NetworkService,
    accounts: AccountBackend,
  },
  provides: [NoticesService],
  async apply(ctx, options: NoticesOptions) {
    const service = await NoticesService.create(options, ctx.network, ctx.accounts, ctx.logger);
    ctx.provide(NoticesService, service);
  },
  start(ctx) {
    ctx.resolve(NoticesService).start();
  },
});
