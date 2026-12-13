import { definePlugin } from '#main/context.ts';
import { AccountBackend } from '#main/plugins/accounts/service.ts';
import { ExtensionHostService } from '#main/plugins/extensions/service.ts';
import { MediaCacheService } from '#main/plugins/media/service.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { WindowService } from '#main/plugins/window/service.ts';
import { NotificationService, type NotificationServiceOptions } from './service.ts';

export const NotificationsPlugin = definePlugin({
  name: 'notifications',
  inject: {
    accounts: AccountBackend,
    window: WindowService,
    prefs: ShellPrefsStore,
    media: MediaCacheService,
    extensions: ExtensionHostService,
  },
  provides: [NotificationService],
  apply(ctx, options: NotificationServiceOptions) {
    ctx.provide(
      NotificationService,
      new NotificationService(options, ctx.accounts, ctx.window, ctx.prefs, ctx.media, ctx.extensions, ctx.logger),
    );
  },
  start(ctx) {
    ctx.resolve(NotificationService).start();
  },
});
