import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

const safeProfile = /^(mock|uin-[1-9]\d{4,10})$/;
const safeFile = /^[0-9a-f]{64}\.wav$/;
const notFound = () => new Response('Not Found', { status: 404 });

/**
 * Serves locally decoded WAV voice files from `profilesDir/<profileId>/voice-cache/` under
 * `/voice/<profileId>/<sha256>.wav`, supporting single byte `Range` requests so `<audio>` elements can seek
 * reliably without buffering Blob URLs in the renderer.
 */
export function createVoiceHandler(profilesDir: string, prefix: string) {
  const root = resolve(profilesDir);

  return async (request: Request, url: URL): Promise<Response> => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    const rest = url.pathname.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash <= 0 || rest.indexOf('/', slash + 1) !== -1) return notFound();
    const profileId = rest.slice(0, slash);
    const fileName = rest.slice(slash + 1);
    if (!safeProfile.test(profileId) || !safeFile.test(fileName)) return notFound();

    const target = resolve(root, profileId, 'voice-cache', fileName);
    const fallbackTarget = resolve(root, profileId, 'imported-media', 'voice', fileName);
    if (!target.startsWith(root + sep) || !fallbackTarget.startsWith(root + sep)) return notFound();

    let body: Buffer;
    try {
      body = await readFile(target);
    } catch {
      try {
        body = await readFile(fallbackTarget);
      } catch {
        return notFound();
      }
    }

    const total = body.byteLength;
    const rangeHeader = request.headers.get('range');
    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (!match || (!match[1] && !match[2])) {
        return new Response(null, {
          status: 416,
          headers: { 'content-range': `bytes */${total}` },
        });
      }
      let start: number;
      let end: number;
      if (match[1] === '') {
        const suffix = Number(match[2]);
        if (!Number.isFinite(suffix) || suffix <= 0) {
          return new Response(null, { status: 416, headers: { 'content-range': `bytes */${total}` } });
        }
        start = Math.max(0, total - suffix);
        end = total - 1;
      } else {
        start = Number(match[1]);
        end = match[2] === '' ? total - 1 : Math.min(total - 1, Number(match[2]));
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
        return new Response(null, {
          status: 416,
          headers: { 'content-range': `bytes */${total}` },
        });
      }
      const slice = body.subarray(start, end + 1);
      const headers = new Headers({
        'content-type': 'audio/wav',
        'accept-ranges': 'bytes',
        'content-range': `bytes ${start}-${end}/${total}`,
        'content-length': String(slice.byteLength),
        'cache-control': 'public, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
      });
      return new Response(request.method === 'HEAD' ? null : new Uint8Array(slice), { status: 206, headers });
    }

    const headers = new Headers({
      'content-type': 'audio/wav',
      'accept-ranges': 'bytes',
      'content-length': String(total),
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    });
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(body), { headers });
  };
}
