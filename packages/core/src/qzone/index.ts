import { ChatClient } from '#core/client/service.ts';
import { definePlugin } from '#core/context.ts';
import { QzoneService } from './service.ts';

export const QzonePlugin = definePlugin({
  name: 'qzone',
  inject: {
    client: ChatClient,
  },
  provides: [QzoneService],
  apply(ctx) {
    const qzone = new QzoneService(ctx, ctx.client);
    ctx.provide(QzoneService, qzone);
    ctx.on('client/login', (state) => {
      if (state.kind !== 'online') qzone.clearCache();
    });
  },
});
