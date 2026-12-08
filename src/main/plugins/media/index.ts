import { definePlugin } from '#main/context.ts';
import { type MediaCacheOptions, MediaCacheService } from './service.ts';

export const MediaCachePlugin = definePlugin({
  name: 'media-cache',
  provides: [MediaCacheService],
  apply(ctx, options: MediaCacheOptions) {
    ctx.provide(MediaCacheService, new MediaCacheService(options, ctx.logger));
  },
});
