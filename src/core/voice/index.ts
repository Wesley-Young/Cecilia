import { ChatClient } from '#core/client/service.ts';
import { definePlugin } from '#core/context.ts';
import { VoiceService } from './service.ts';

export const VoicePlugin = definePlugin({
  name: 'voice',
  inject: { client: ChatClient },
  provides: [VoiceService],
  apply(ctx, options: { cacheDir: string }) {
    ctx.provide(VoiceService, new VoiceService(ctx, ctx.client, options.cacheDir));
  },
});
