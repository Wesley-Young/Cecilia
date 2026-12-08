import type { StagedImage } from '#main/plugins/media/images.ts';

const safeToken = /^[0-9a-f]{32}$/;
const notFound = () => new Response('Not Found', { status: 404 });

/** Serves one-time staged binary images under `/staged/<token>` for the composer without base64 JSON encoding. */
export function createStagedHandler(takeStaged: (token: string) => StagedImage | undefined, prefix: string) {
  return (request: Request, url: URL): Response => {
    if (request.method !== 'GET') return new Response(null, { status: 405 });
    const token = url.pathname.slice(prefix.length);
    if (!safeToken.test(token)) return notFound();
    const staged = takeStaged(token);
    if (!staged) return notFound();
    const headers = new Headers({
      'content-type': staged.mimeType,
      'content-length': String(staged.data.byteLength),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    return new Response(new Uint8Array(staged.data), { headers });
  };
}
