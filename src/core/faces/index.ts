import { ChatClient } from '#core/client/service.ts';
import { definePlugin } from '#core/context.ts';
import { FaceService } from './service.ts';

export const FacesPlugin = definePlugin({
  name: 'faces',
  inject: { client: ChatClient },
  provides: [FaceService],
  async apply(
    ctx,
    options: {
      facesDir: string;
      customFacesDir: string | null;
      marketFacesDir: string | null;
      profileId: string | null;
    },
  ) {
    const faces = new FaceService(
      ctx,
      ctx.client,
      options.facesDir,
      options.customFacesDir,
      options.marketFacesDir,
      options.profileId,
    );
    await faces.loadCachedCatalog();
    ctx.provide(FaceService, faces);
    ctx.on('client/login', async (state) => {
      if (state.kind === 'online') {
        await Promise.all([faces.refreshCatalog(), faces.refreshCustom(false), faces.refreshMarketPackages(false)]);
      }
    });
  },
});
