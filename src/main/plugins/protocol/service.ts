import { serviceToken } from '@fraqjs/kernel';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { protocol } from 'electron';

import { definePlugin } from '#main/context.ts';
import { AccountHost } from '#main/plugins/accounts/service.ts';
import { CustomCssService } from '#main/plugins/custom-css/service.ts';
import { GitHubPreviewService } from '#main/plugins/github/service.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { UpdaterService } from '#main/plugins/updater/service.ts';
import { WindowService } from '#main/plugins/window/service.ts';
import { createShellRouter, type ShellInfo } from '#main/shell-rpc.ts';
import { type AssetOptions, createAssetHandler } from './assets.ts';
import { createCustomFaceHandler } from './custom-faces.ts';
import { createFaceHandler } from './faces.ts';
import { appHost, appOrigin, appScheme, customFacesPrefix, facesPrefix, rpcEndpoint } from './scheme.ts';

export interface ProtocolOptions extends AssetOptions {
  info: ShellInfo;
  /** Shared cache directory for downloaded system face packages. */
  facesDir: string;
  /** Root directory containing per-account profile folders (`<profileId>/custom-faces/`). */
  profilesDir: string;
}

/** Serves app://cecilia: `/api/trpc` goes to the shell router, everything else is the renderer. */
export class AppProtocol {
  static readonly token = serviceToken<AppProtocol>('cecilia/AppProtocol');
  /** The origin pages are loaded from. */
  readonly origin = appOrigin;

  dispose() {
    protocol.unhandle(appScheme);
  }
}

export const ProtocolPlugin = definePlugin({
  name: 'protocol',
  inject: {
    window: WindowService,
    prefs: ShellPrefsStore,
    github: GitHubPreviewService,
    updater: UpdaterService,
    accounts: AccountHost,
    customCss: CustomCssService,
  },
  provides: [AppProtocol],
  apply(ctx, options: ProtocolOptions) {
    const router = createShellRouter(
      options.info,
      ctx.window,
      ctx.prefs,
      ctx.github,
      ctx.updater,
      ctx.accounts,
      ctx.customCss,
    );
    const serveFace = createFaceHandler(options.facesDir, facesPrefix);
    const serveCustomFace = createCustomFaceHandler(options.profilesDir, customFacesPrefix);
    const serveAsset = createAssetHandler(options);
    protocol.handle(appScheme, async (request) => {
      const url = new URL(request.url);
      if (url.host !== appHost) return new Response('Not Found', { status: 404 });
      if (url.pathname === rpcEndpoint || url.pathname.startsWith(`${rpcEndpoint}/`)) {
        return fetchRequestHandler({
          endpoint: rpcEndpoint,
          req: request,
          router,
          onError: ({ error, path }) => {
            if (error.code === 'INTERNAL_SERVER_ERROR') ctx.logger.error(`RPC ${path ?? '<unknown>'} failed`, error);
          },
        });
      }
      if (url.pathname.startsWith(facesPrefix)) return serveFace(request, url);
      if (url.pathname.startsWith(customFacesPrefix)) return serveCustomFace(request, url);
      return serveAsset(request, url);
    });
    ctx.provide(AppProtocol, new AppProtocol());
  },
});
