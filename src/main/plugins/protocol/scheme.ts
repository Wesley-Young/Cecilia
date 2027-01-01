import { protocol } from 'electron';

/** The renderer and the RPC endpoint are both served from this privileged origin. */
export const appScheme = 'app';
export const appHost = 'cecilia';
export const appOrigin = `${appScheme}://${appHost}`;
export const rpcEndpoint = '/api/trpc';
export const extensionMediaPath = '/api/ext-media';
export const extensionClipboardImagePath = '/api/ext-clipboard-image';
export const extensionSaveImagePath = '/api/ext-save-image';
export const facesPrefix = '/faces/';
export const avatarsPrefix = '/avatars/';
export const customFacesPrefix = '/custom-faces/';
export const imagesPrefix = '/images/';
export const voicePrefix = '/voice/';
export const videoPrefix = '/video/';
export const videoStreamPrefix = '/video-stream/';
export const stagedPrefix = '/staged/';
export const qzoneMediaPath = '/qzone-media';
export const collectionMediaPath = '/collection-media';
/** External plugin assets/modules; kept distinct from `/extensions/` so Vite dev paths (`src/renderer/extensions/*`) never collide. */
export const extensionsPrefix = '/ext-plugins/';
/** Generated from the appearance preferences; linked from `index.html` so it blocks the first paint. */
export const appearancePath = '/appearance.css';

/** Must run before the app is ready. */
export function registerAppScheme() {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: appScheme,
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
    },
  ]);
}
