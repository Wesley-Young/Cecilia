import { extensionIdPattern } from '@acidify/cecilia-core/model/extension';

import { readFile, realpath } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const extensionContentTypes: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const notFound = () => new Response('Not Found', { status: 404 });

/**
 * Serves static renderer modules and assets for registered external plugins under `/ext-plugins/<id>/*`.
 * Enforces strict path-segment validation, realpath containment, and an extension allowlist.
 */
export function createExtensionHandler(resolveDir: (id: string) => string | undefined, prefix: string) {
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

    if (segments.length < 2) return notFound();
    const [id, ...relParts] = segments;
    if (!id || !extensionIdPattern.test(id)) return notFound();

    const rootDir = resolveDir(id);
    if (!rootDir) return notFound();

    const fileName = relParts.at(-1) ?? '';
    const fileExt = extname(fileName).toLowerCase();
    const contentType = extensionContentTypes[fileExt];
    if (!contentType) return notFound();

    let realRoot: string;
    let realTarget: string;
    try {
      realRoot = await realpath(rootDir);
      const candidate = resolve(realRoot, ...relParts);
      if (!candidate.startsWith(realRoot + sep)) return notFound();
      realTarget = await realpath(candidate);
      if (!realTarget.startsWith(realRoot + sep)) return notFound();
    } catch {
      return notFound();
    }

    let body: Buffer;
    try {
      body = await readFile(realTarget);
    } catch {
      return notFound();
    }

    const headers = new Headers({
      'content-type': contentType,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    if (fileExt === '.svg') {
      headers.set('content-security-policy', "default-src 'none'; sandbox");
    }
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(body), { headers });
  };
}
