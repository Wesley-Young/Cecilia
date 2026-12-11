import { definePlugin } from '#main/context.ts';
import { AccountBackend } from '#main/plugins/accounts/service.ts';
import { GitHubPreviewService } from '#main/plugins/github/service.ts';
import { MediaCacheService } from '#main/plugins/media/service.ts';
import { NotificationService } from '#main/plugins/notifications/service.ts';
import { QmPreviewService } from '#main/plugins/qm/service.ts';
import { StorageService, type StorageServiceOptions } from './service.ts';

export const StoragePlugin = definePlugin({
  name: 'storage',
  inject: {
    accounts: AccountBackend,
    media: MediaCacheService,
    github: GitHubPreviewService,
    qm: QmPreviewService,
    notifications: NotificationService,
  },
  provides: [StorageService],
  apply(ctx, options: StorageServiceOptions) {
    ctx.provide(
      StorageService,
      new StorageService(options, ctx.accounts, ctx.media, ctx.github, ctx.qm, ctx.notifications, ctx.logger),
    );
  },
});
