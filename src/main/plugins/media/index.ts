import { definePlugin } from '#main/context.ts';
import { AccountBackend } from '#main/plugins/accounts/service.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { WindowService } from '#main/plugins/window/service.ts';
import { type MediaCacheOptions, MediaCacheService } from './service.ts';

export const MediaCachePlugin = definePlugin({
  name: 'media-cache',
  inject: { window: WindowService, prefs: ShellPrefsStore, accounts: AccountBackend },
  provides: [MediaCacheService],
  apply(ctx, options: MediaCacheOptions) {
    ctx.provide(MediaCacheService, new MediaCacheService(options, ctx.window, ctx.prefs, ctx.accounts, ctx.logger));
  },
  start(ctx) {
    ctx.resolve(MediaCacheService).start();
  },
});
