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
    ctx.provide(QzoneService, new QzoneService(ctx.client));
  },
});
