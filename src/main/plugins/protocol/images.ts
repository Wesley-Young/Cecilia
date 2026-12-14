import type { CachedImageFile } from '#main/plugins/media/image-cache.ts';
import { imagesPrefix } from './scheme.ts';

const notFound = () => new Response('Not Found', { status: 404 });

/** Splits `/images/<profileId>/<file>` into its two names; which of them exist is for the cache to say. */
export function parseImagePath(pathname: string): { profileId: string; name: string } | undefined {
  if (!pathname.startsWith(imagesPrefix)) return undefined;
  const [profileId, name, ...deeper] = pathname.slice(imagesPrefix.length).split('/');
  return profileId && name && deeper.length === 0 ? { profileId, name } : undefined;
}

/** Serves the cached images of chat messages under `/images/<profileId>/<key>-<bytes>.<format>`. */
export function createImageHandler(
  readImage: (profileId: string, name: string) => Promise<CachedImageFile | undefined>,
) {
  return async (request: Request, url: URL): Promise<Response> => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    const target = parseImagePath(url.pathname);
    const image = target && (await readImage(target.profileId, target.name));
    if (!image) return notFound();
    return new Response(request.method === 'HEAD' ? null : image.data, {
      headers: {
        'content-type': image.mimeType,
        // A file is named after the picture it holds and its size, so what a name serves never changes.
        'cache-control': 'public, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
      },
    });
  };
}
