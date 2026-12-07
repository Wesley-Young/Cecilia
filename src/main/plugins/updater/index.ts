import { definePlugin } from '#main/context.ts';
import { NetworkService } from '#main/plugins/network/service.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { type UpdaterOptions, UpdaterService } from './service.ts';

export const UpdaterPlugin = definePlugin({
  name: 'updater',
  inject: { prefs: ShellPrefsStore, network: NetworkService },
  provides: [UpdaterService],
  apply(ctx, options: UpdaterOptions) {
    ctx.provide(UpdaterService, new UpdaterService(options, ctx.prefs, ctx.network, ctx.logger));
  },
  start(ctx) {
    ctx.resolve(UpdaterService).start();
  },
});
