import { definePlugin } from '#main/context.ts';
import { AccountHost } from '#main/plugins/accounts/service.ts';
import { WindowService } from '#main/plugins/window/service.ts';
import { UploadService } from './service.ts';

export const UploadsPlugin = definePlugin({
  name: 'uploads',
  inject: { window: WindowService, accounts: AccountHost },
  provides: [UploadService],
  apply(ctx) {
    ctx.provide(UploadService, new UploadService(ctx.window, ctx.accounts, ctx.logger));
  },
});
