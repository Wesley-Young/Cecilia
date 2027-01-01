import { AppError, type AppErrorKind } from '@acidify/cecilia-core/errors';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { protocol } from 'electron';

import { definePlugin } from '#main/context.ts';
import { AccountBackend } from '#main/plugins/accounts/service.ts';
import { AppearanceService } from '#main/plugins/appearance/service.ts';
import { CustomCssService } from '#main/plugins/custom-css/service.ts';
import { DownloadService } from '#main/plugins/downloads/service.ts';
import { extensionMediaRequestSchema } from '#main/plugins/extensions/media.ts';
import { ExtensionHostService } from '#main/plugins/extensions/service.ts';
import { MediaCacheService } from '#main/plugins/media/service.ts';
import { NoticesService } from '#main/plugins/notices/service.ts';
import { NtqqImportService } from '#main/plugins/ntqq-import/service.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { GlobalShortcutService } from '#main/plugins/shortcuts/service.ts';
import { StorageService } from '#main/plugins/storage/service.ts';
import { TelemetryService } from '#main/plugins/telemetry/service.ts';
import { UpdaterService } from '#main/plugins/updater/service.ts';
import { UploadService } from '#main/plugins/uploads/service.ts';
import { WindowService } from '#main/plugins/window/service.ts';
import { createShellRouter } from '#main/shell-rpc.ts';
import { createAssetHandler } from './assets.ts';
import { createAvatarHandler } from './avatars.ts';
import { createCollectionMediaHandler } from './collection-media.ts';
import { createCustomFaceHandler } from './custom-faces.ts';
import { handleExtensionClipboardImage, handleExtensionSaveImage } from './ext-image.ts';
import { createExtensionHandler } from './extensions.ts';
import { createFaceHandler } from './faces.ts';
import { createImageHandler } from './images.ts';
import { createQzoneMediaHandler } from './qzone-media.ts';
import {
  appearancePath,
  appHost,
  appScheme,
  avatarsPrefix,
  collectionMediaPath,
  customFacesPrefix,
  extensionClipboardImagePath,
  extensionMediaPath,
  extensionSaveImagePath,
  extensionsPrefix,
  facesPrefix,
  imagesPrefix,
  qzoneMediaPath,
  rpcEndpoint,
  stagedPrefix,
  videoPrefix,
  videoStreamPrefix,
  voicePrefix,
} from './scheme.ts';
import { AppProtocol, type ProtocolOptions } from './service.ts';
import { createStagedHandler } from './staged.ts';
import { createVideoHandler, createVideoStreamHandler } from './video.ts';
import { createVoiceHandler } from './voice.ts';

/**
 * tRPC `httpLink` sends a POST with `Content-Type: application/json` and an empty body when
 * a mutation's input is `undefined`, whereas `fetchRequestHandler` calls `req.json()` directly
 * and throws `SyntaxError: Unexpected end of JSON input`. Treat an empty JSON POST body as
 * `undefined` so `resolveResponse` sees no input instead of a malformed payload.
 */
function withEmptyJsonBodySupport(request: Request) {
  if (request.method === 'GET' || request.method === 'HEAD') return request;
  const contentType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') return request;
  return new Proxy(request, {
    get(target, prop) {
      if (prop === 'json') {
        return async () => {
          const text = await target.text();
          return text.length === 0 ? undefined : (JSON.parse(text) as unknown);
        };
      }
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

export const ProtocolPlugin = definePlugin({
  name: 'protocol',
  inject: {
    window: WindowService,
    prefs: ShellPrefsStore,
    extensions: ExtensionHostService,
    updater: UpdaterService,
    telemetry: TelemetryService,
    notices: NoticesService,
    accounts: AccountBackend,
    customCss: CustomCssService,
    media: MediaCacheService,
    downloads: DownloadService,
    uploads: UploadService,
    appearance: AppearanceService,
    storage: StorageService,
    shortcuts: GlobalShortcutService,
    ntqqImport: NtqqImportService,
  },
  provides: [AppProtocol],
  apply(ctx, options: ProtocolOptions) {
    const qzoneMedia = createQzoneMediaHandler(ctx.logger);
    const collectionMedia = createCollectionMediaHandler(ctx.logger);
    ctx.extensions.attachProtocolMediaReaders({
      media: ctx.media,
      readQzoneMedia: qzoneMedia.read,
      readCollectionMedia: collectionMedia.read,
    });
    const router = createShellRouter(
      options.info,
      ctx.window,
      ctx.prefs,
      ctx.extensions,
      ctx.updater,
      ctx.telemetry,
      ctx.notices,
      ctx.accounts,
      ctx.customCss,
      ctx.media,
      ctx.downloads,
      ctx.uploads,
      ctx.appearance,
      ctx.storage,
      ctx.shortcuts,
      ctx.ntqqImport,
      qzoneMedia.read,
      collectionMedia.read,
    );
    const serveFace = createFaceHandler(options.facesDir, facesPrefix);
    const serveAvatar = createAvatarHandler((peer, size, ifNoneMatch) =>
      ctx.media.resolveAvatar(peer, size, ifNoneMatch),
    );
    const serveCustomFace = createCustomFaceHandler(options.profilesDir, customFacesPrefix);
    const serveImage = createImageHandler((profileId, name) => ctx.media.readCachedImage(profileId, name));
    const serveVoice = createVoiceHandler(options.profilesDir, voicePrefix);
    const serveVideo = createVideoHandler(options.profilesDir, videoPrefix);
    const serveVideoStream = createVideoStreamHandler(
      (token) => ctx.media.getVideoStreamHandle(token),
      videoStreamPrefix,
    );
    const serveStaged = createStagedHandler((token) => ctx.media.takeStagedImage(token), stagedPrefix);
    const serveExtension = createExtensionHandler((id) => ctx.extensions.getExternalDir(id), extensionsPrefix);
    const serveAsset = createAssetHandler(options);
    protocol.handle(appScheme, async (request) => {
      const url = new URL(request.url);
      if (url.host !== appHost) return new Response('Not Found', { status: 404 });
      if (url.pathname === rpcEndpoint || url.pathname.startsWith(`${rpcEndpoint}/`)) {
        return fetchRequestHandler({
          endpoint: rpcEndpoint,
          req: withEmptyJsonBodySupport(request),
          router,
          onError: ({ error, path }) => {
            if (error.code === 'INTERNAL_SERVER_ERROR') ctx.logger.error(`RPC ${path ?? '<unknown>'} failed`, error);
          },
        });
      }
      if (url.pathname === extensionMediaPath) {
        if (request.method !== 'POST') {
          return new Response(JSON.stringify({ message: '不支持的请求方式' }), {
            status: 405,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          });
        }
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return new Response(JSON.stringify({ message: '请求体格式无效' }), {
            status: 400,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          });
        }
        const parsed = extensionMediaRequestSchema.safeParse(body);
        if (!parsed.success) {
          return new Response(JSON.stringify({ message: parsed.error.issues[0]?.message ?? '参数无效' }), {
            status: 400,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          });
        }
        try {
          const result = await ctx.extensions.readExtensionMedia(parsed.data.extensionId, parsed.data.target, {
            ...(parsed.data.maxBytes !== undefined ? { maxBytes: parsed.data.maxBytes } : {}),
            signal: request.signal,
          });
          const responseBytes = new Uint8Array(result.data.byteLength);
          responseBytes.set(result.data);
          return new Response(responseBytes, {
            headers: {
              'content-type': result.mimeType,
              'cache-control': 'no-store',
              'x-content-type-options': 'nosniff',
              ...(result.fileName ? { 'x-cecilia-media-filename': encodeURIComponent(result.fileName) } : {}),
            },
          });
        } catch (error) {
          if (error instanceof Error && error.name === 'AbortError') {
            return new Response(null, { status: 499 });
          }
          const statusByKind: Record<AppErrorKind, number> = {
            bad_request: 400,
            forbidden: 403,
            precondition_failed: 403,
            not_found: 404,
            conflict: 409,
            too_many_requests: 429,
            bad_gateway: 502,
          };
          const status = error instanceof AppError ? statusByKind[error.kind] : 500;
          const message = error instanceof AppError ? error.message : '读取媒体失败';
          if (!(error instanceof AppError)) {
            ctx.logger.error(`Extension media read failed for ${parsed.data.extensionId}`, error);
          }
          return new Response(JSON.stringify({ message }), {
            status,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          });
        }
      }
      if (url.pathname === extensionClipboardImagePath) {
        return handleExtensionClipboardImage(request, ctx.media, ctx.logger);
      }
      if (url.pathname === extensionSaveImagePath) {
        return handleExtensionSaveImage(request, ctx.window, ctx.logger);
      }
      if (url.pathname === appearancePath) {
        return new Response(ctx.appearance.css(), {
          headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
      if (url.pathname.startsWith(facesPrefix)) return serveFace(request, url);
      if (url.pathname.startsWith(avatarsPrefix)) return serveAvatar(request, url);
      if (url.pathname.startsWith(customFacesPrefix)) return serveCustomFace(request, url);
      if (url.pathname.startsWith(imagesPrefix)) return serveImage(request, url);
      if (url.pathname.startsWith(voicePrefix)) return serveVoice(request, url);
      if (url.pathname.startsWith(videoPrefix)) return serveVideo(request, url);
      if (url.pathname.startsWith(videoStreamPrefix)) return serveVideoStream(request, url);
      if (url.pathname.startsWith(stagedPrefix)) return serveStaged(request, url);
      if (url.pathname === qzoneMediaPath) return qzoneMedia.handle(request, url);
      if (url.pathname === collectionMediaPath) return collectionMedia.handle(request, url);
      if (url.pathname.startsWith(extensionsPrefix)) return serveExtension(request, url);
      return serveAsset(request, url);
    });
    ctx.provide(AppProtocol, new AppProtocol());
  },
});
