import { ChatClient } from '#core/client/service.ts';
import { definePlugin } from '#core/context.ts';
import { type ProtocolPluginOptions, ProtocolService } from './service.ts';

export type { ProtocolPluginOptions };

export const ProtocolPlugin = definePlugin({
  name: 'protocol',
  inject: { client: ChatClient },
  provides: [ProtocolService],
  apply(ctx, options?: ProtocolPluginOptions) {
    ctx.provide(ProtocolService, new ProtocolService(ctx.client, ctx.logger, options));
  },
});
