import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

const contentTypes: Record<string, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
};

const safeFile = /^[0-9a-f]{24}\.(png|jpeg|gif|webp|bmp|tiff)$/;
const notFound = () => new Response('Not Found', { status: 404 });

/**
 * Serves locally cached custom face images from `customFacesDir` under `/custom-faces/<hash>.<ext>`.
 * Only flat hashed image files are readable; `index.json` and temporary files are hidden.
 */
export function createCustomFaceHandler(customFacesDir: string, prefix: string) {
  const root = resolve(customFacesDir);

  return async (request: Request, url: URL): Promise<Response> => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    const fileName = url.pathname.slice(prefix.length);
    const match = safeFile.exec(fileName);
    if (!match) return notFound();
    const type = contentTypes[match[1] ?? ''];
    if (!type) return notFound();

    const target = resolve(root, fileName);
    if (!target.startsWith(root + sep)) return notFound();

    let body: Buffer;
    try {
      body = await readFile(target);
    } catch {
      return notFound();
    }

    const headers = new Headers({
      'content-type': type,
      // Filenames are keyed by URL hash, so cached sticker images are immutable.
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    });
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(body), { headers });
  };
}
