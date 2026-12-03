import { ChatClient } from '#core/client/service.ts';
import { definePlugin } from '#core/context.ts';
import { FaceService } from './service.ts';

export const FacesPlugin = definePlugin({
  name: 'faces',
  inject: { client: ChatClient },
  provides: [FaceService],
  async apply(ctx, options: { facesDir: string }) {
    const faces = new FaceService(ctx, ctx.client, options.facesDir);
    await faces.loadCachedCatalog();
    ctx.provide(FaceService, faces);
    ctx.on('client/login', async (state) => {
      if (state.kind === 'online') await faces.refreshCatalog();
    });
  },
});
