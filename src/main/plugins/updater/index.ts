import { definePlugin } from '#main/context.ts';
import { NetworkService } from '#main/plugins/network/service.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { type UpdaterOptions, UpdaterService } from './service.ts';

export const UpdaterPlugin = definePlugin({
  name: 'updater',
  inject: { prefs: ShellPrefsStore, network: NetworkService },
  provides: [UpdaterService],
  async apply(ctx, options: UpdaterOptions) {
    const service = new UpdaterService(options, ctx.prefs, ctx.network, ctx.logger);
    await service.init();
    ctx.provide(UpdaterService, service);
  },
  start(ctx) {
    ctx.resolve(UpdaterService).start();
  },
});
