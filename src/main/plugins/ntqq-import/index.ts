import { definePlugin } from '#main/context.ts';
import { AccountBackend } from '#main/plugins/accounts/service.ts';
import { MediaCacheService } from '#main/plugins/media/service.ts';
import { WindowService } from '#main/plugins/window/service.ts';
import { type NtqqImportPluginOptions, NtqqImportService } from './service.ts';

export const NtqqImportPlugin = definePlugin({
  name: 'ntqq-import',
  inject: {
    accounts: AccountBackend,
    media: MediaCacheService,
    window: WindowService,
  },
  provides: [NtqqImportService],
  apply(ctx, options: NtqqImportPluginOptions) {
    ctx.provide(NtqqImportService, new NtqqImportService(options, ctx.accounts, ctx.media, ctx.window, ctx.logger));
  },
});
