import type { Peer } from '@acidify/cecilia-core/model/peer';

import type { AvatarResponse, AvatarSize } from '#main/plugins/media/avatars.ts';
import { avatarsPrefix } from './scheme.ts';

const notFound = () => new Response('Not Found', { status: 404, headers: { 'cache-control': 'no-store' } });
const avatarPathPattern = /^\/avatars\/(friend|group)\/([1-9]\d*)\/(100|640)$/;

/** Parses `/avatars/<scene>/<uin>/<size>` into a validated peer and avatar size. */
export function parseAvatarPath(pathname: string): { peer: Peer; size: AvatarSize } | undefined {
  const match = avatarPathPattern.exec(pathname);
  if (!match) return undefined;
  const scene = match[1] as Peer['scene'];
  const uin = Number(match[2]);
  if (!Number.isSafeInteger(uin) || uin <= 0) return undefined;
  const size = match[3] === '640' ? 640 : 100;
  return { peer: { scene, uin }, size };
}

function cacheControl(maxAgeSeconds: number) {
  return maxAgeSeconds > 0 ? `private, max-age=${maxAgeSeconds}` : 'no-cache';
}

/**
 * Serves locally cached peer avatars under `/avatars/<scene>/<uin>/<100|640>` with remaining-TTL `Cache-Control` for
 * fresh entries and `no-cache` for stale entries so Chromium revalidates once the 1-hour TTL expires while the main
 * process serves stale bytes immediately and refreshes from CDN in the background.
 */
export function createAvatarHandler(
  resolveAvatar: (peer: Peer, size: AvatarSize, ifNoneMatch?: string) => Promise<AvatarResponse | undefined>,
) {
  return async (request: Request, url: URL): Promise<Response> => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    if (!url.pathname.startsWith(avatarsPrefix)) return notFound();
    const target = parseAvatarPath(url.pathname);
    if (!target) return notFound();

    const result = await resolveAvatar(target.peer, target.size, request.headers.get('if-none-match') ?? undefined);
    if (!result) return notFound();
    const control = cacheControl(result.maxAgeSeconds);
    if (result.status === 'not-modified') {
      return new Response(null, {
        status: 304,
        headers: {
          etag: result.etag,
          'cache-control': control,
        },
      });
    }

    return new Response(request.method === 'HEAD' ? null : new Uint8Array(result.data), {
      headers: {
        'content-type': result.contentType,
        etag: result.etag,
        'cache-control': control,
        'x-content-type-options': 'nosniff',
      },
    });
  };
}
