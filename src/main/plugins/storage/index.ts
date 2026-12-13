import { definePlugin } from '#main/context.ts';
import { AccountBackend } from '#main/plugins/accounts/service.ts';
import { ExtensionHostService } from '#main/plugins/extensions/service.ts';
import { MediaCacheService } from '#main/plugins/media/service.ts';
import { NotificationService } from '#main/plugins/notifications/service.ts';
import { StorageService, type StorageServiceOptions } from './service.ts';

export const StoragePlugin = definePlugin({
  name: 'storage',
  inject: {
    accounts: AccountBackend,
    media: MediaCacheService,
    extensions: ExtensionHostService,
    notifications: NotificationService,
  },
  provides: [StorageService],
  apply(ctx, options: StorageServiceOptions) {
    ctx.provide(
      StorageService,
      new StorageService(options, ctx.accounts, ctx.media, ctx.extensions, ctx.notifications, ctx.logger),
    );
  },
});
