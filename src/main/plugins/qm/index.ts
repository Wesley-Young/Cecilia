import { definePlugin } from '#main/context.ts';
import { NetworkService } from '#main/plugins/network/service.ts';
import { type QmPreviewOptions, QmPreviewService } from './service.ts';

export const QmPreviewPlugin = definePlugin({
  name: 'qm-preview',
  inject: { network: NetworkService },
  provides: [QmPreviewService],
  async apply(ctx, options: QmPreviewOptions) {
    ctx.provide(QmPreviewService, await QmPreviewService.create(options, ctx.network, ctx.logger));
  },
});
