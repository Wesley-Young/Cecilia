import { definePlugin } from '#main/context.ts';
import { DownloadService, type DownloadServiceOptions } from './service.ts';

export const DownloadsPlugin = definePlugin({
  name: 'downloads',
  provides: [DownloadService],
  apply(ctx, options: DownloadServiceOptions) {
    ctx.provide(DownloadService, new DownloadService(options, ctx.logger));
  },
});
