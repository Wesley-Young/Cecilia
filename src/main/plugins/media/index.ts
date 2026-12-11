import { definePlugin } from '#main/context.ts';
import { WindowService } from '#main/plugins/window/service.ts';
import { type MediaCacheOptions, MediaCacheService } from './service.ts';

export const MediaCachePlugin = definePlugin({
  name: 'media-cache',
  inject: { window: WindowService },
  provides: [MediaCacheService],
  apply(ctx, options: MediaCacheOptions) {
    ctx.provide(MediaCacheService, new MediaCacheService(options, ctx.window, ctx.logger));
  },
});
