import { ChatClient } from '#core/client/service.ts';
import { definePlugin } from '#core/context.ts';
import { FaceService } from './service.ts';

import { join } from 'node:path';

export const FacesPlugin = definePlugin({
  name: 'faces',
  inject: { client: ChatClient },
  provides: [FaceService],
  async apply(ctx, options: { cacheDir: string | null }) {
    const faces = new FaceService(
      ctx,
      ctx.client,
      options.cacheDir ? join(options.cacheDir, 'faces') : null,
      options.cacheDir ? join(options.cacheDir, 'custom-faces') : null,
      options.cacheDir ? join(options.cacheDir, 'market-faces') : null,
    );
    await faces.loadCachedCatalog();
    ctx.client.setFaceDetailLookup((faceId) => faces.cachedDetail(faceId));
    ctx.provide(FaceService, faces);
    ctx.on('client/login', async (state) => {
      if (state.kind === 'online') {
        await Promise.all([faces.refreshCatalog(), faces.refreshCustom(false), faces.refreshMarketPackages(false)]);
      }
    });
  },
});
