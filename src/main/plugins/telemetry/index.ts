import { definePlugin } from '#main/context.ts';
import { AccountBackend } from '#main/plugins/accounts/service.ts';
import { ExtensionHostService } from '#main/plugins/extensions/service.ts';
import { NetworkService } from '#main/plugins/network/service.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { UpdaterService } from '#main/plugins/updater/service.ts';
import type { TelemetryOptions } from './schema.ts';
import { TelemetryService } from './service.ts';

export const TelemetryPlugin = definePlugin({
  name: 'telemetry',
  inject: {
    prefs: ShellPrefsStore,
    network: NetworkService,
    extensions: ExtensionHostService,
    accounts: AccountBackend,
    updater: UpdaterService,
  },
  provides: [TelemetryService],
  async apply(ctx, options: TelemetryOptions) {
    const service = await TelemetryService.create(
      options,
      ctx.prefs,
      ctx.network,
      ctx.extensions,
      ctx.accounts,
      ctx.updater,
      ctx.logger,
    );
    ctx.provide(TelemetryService, service);
  },
  start(ctx) {
    ctx.resolve(TelemetryService).start();
  },
});
