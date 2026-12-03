import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const faceContentTypes: Record<string, string> = {
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

const notFound = () => new Response('Not Found', { status: 404 });

/**
 * Serves extracted face assets from `facesDir` under `/faces/*`. Only `.png` and `.json` files inside extracted
 * version directories (`<id>/<tier>-<hash>/<subdir>/<file>`) are readable; catalog and manifest files are hidden.
 */
export function createFaceHandler(facesDir: string, prefix: string) {
  const root = resolve(facesDir);

  return async (request: Request, url: URL): Promise<Response> => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    const rawRel = url.pathname.slice(prefix.length);
    if (!rawRel) return notFound();

    const segments: string[] = [];
    for (const part of rawRel.split('/')) {
      let decoded: string;
      try {
        decoded = decodeURIComponent(part);
      } catch {
        return notFound();
      }
      if (
        !decoded ||
        decoded === '.' ||
        decoded === '..' ||
        decoded.startsWith('.') ||
        decoded.includes('/') ||
        decoded.includes('\\') ||
        decoded.includes('\0')
      ) {
        return notFound();
      }
      segments.push(decoded);
    }

    // Must point to an asset file inside `<id>/<tier>-<hash>/...`, never catalog.json or manifest.json.
    if (segments.length < 3) return notFound();
    const fileName = segments.at(-1) ?? '';
    if (fileName.toLowerCase() === 'manifest.json') return notFound();
    const type = faceContentTypes[extname(fileName).toLowerCase()];
    if (!type) return notFound();

    const target = resolve(root, ...segments);
    if (!target.startsWith(root + sep)) return notFound();

    let body: Buffer;
    try {
      body = await readFile(target);
    } catch {
      return notFound();
    }

    const headers = new Headers({
      'content-type': type,
      // Version directories are keyed by URL hash, so cached asset files are immutable.
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    });
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(body), { headers });
  };
}
