import { type FileHandle, open } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const safeProfile = /^(mock|uin-[1-9]\d{4,10})$/;
const safeFile = /^([0-9a-f]{40}|[0-9a-f]{64})-[1-9]\d*\.(mp4|webm|mov|mkv)$/;
const streamChunkBytes = 256 * 1024;
const notFound = () => new Response('Not Found', { status: 404 });

const videoMimeTypes: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
};

/**
 * Streams a closed byte range `[start, end]` from an already-open `FileHandle`, closing the handle as soon as the
 * range finishes or Chromium cancels the request (e.g. on seek).
 */
function streamFileRange(handle: FileHandle, start: number, end: number): ReadableStream<Uint8Array> {
  let active: FileHandle | undefined = handle;
  let position = start;
  const close = () => {
    const current = active;
    active = undefined;
    if (current) void current.close().catch(() => undefined);
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!active) {
        controller.close();
        return;
      }
      const remaining = end - position + 1;
      if (remaining <= 0) {
        close();
        controller.close();
        return;
      }
      const toRead = Math.min(streamChunkBytes, remaining);
      const buffer = Buffer.allocUnsafe(toRead);
      try {
        const { bytesRead } = await active.read(buffer, 0, toRead, position);
        if (bytesRead <= 0) {
          close();
          controller.close();
          return;
        }
        position += bytesRead;
        controller.enqueue(new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead));
        if (position > end) {
          close();
          controller.close();
        }
      } catch (error) {
        close();
        controller.error(error);
      }
    },
    cancel() {
      close();
    },
  });
}

/**
 * Serves locally cached video files from `profilesDir/<profileId>/video-cache/` under
 * `/video/<profileId>/<key>-<bytes>.<ext>` using demand-driven streaming reads and RFC 7233 single-range `206`
 * responses so `<video>` elements can play and seek large files without loading them into memory.
 */
export function createVideoHandler(profilesDir: string, prefix: string) {
  const root = resolve(profilesDir);

  return async (request: Request, url: URL): Promise<Response> => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    const rest = url.pathname.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash <= 0 || rest.indexOf('/', slash + 1) !== -1) return notFound();
    const profileId = rest.slice(0, slash);
    const fileName = rest.slice(slash + 1);
    if (!safeProfile.test(profileId) || !safeFile.test(fileName)) return notFound();

    const target = resolve(root, profileId, 'video-cache', fileName);
    const fallbackTarget = resolve(root, profileId, 'imported-media', 'video', fileName);
    if (!target.startsWith(root + sep) || !fallbackTarget.startsWith(root + sep)) return notFound();
    const contentType = videoMimeTypes[extname(fileName)] ?? 'video/mp4';

    let handle: FileHandle;
    try {
      handle = await open(target, 'r');
    } catch {
      try {
        handle = await open(fallbackTarget, 'r');
      } catch {
        return notFound();
      }
    }

    let total: number;
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size <= 0) {
        await handle.close().catch(() => undefined);
        return notFound();
      }
      total = info.size;
    } catch {
      await handle.close().catch(() => undefined);
      return notFound();
    }

    const rangeHeader = request.headers.get('range');
    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (!match || (!match[1] && !match[2])) {
        await handle.close().catch(() => undefined);
        return new Response(null, { status: 416, headers: { 'content-range': `bytes */${total}` } });
      }
      let start: number;
      let end: number;
      if (match[1] === '') {
        const suffix = Number(match[2]);
        if (!Number.isFinite(suffix) || suffix <= 0) {
          await handle.close().catch(() => undefined);
          return new Response(null, { status: 416, headers: { 'content-range': `bytes */${total}` } });
        }
        start = Math.max(0, total - suffix);
        end = total - 1;
      } else {
        start = Number(match[1]);
        end = match[2] === '' ? total - 1 : Math.min(total - 1, Number(match[2]));
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
        await handle.close().catch(() => undefined);
        return new Response(null, { status: 416, headers: { 'content-range': `bytes */${total}` } });
      }
      const headers = new Headers({
        'content-type': contentType,
        'accept-ranges': 'bytes',
        'content-range': `bytes ${start}-${end}/${total}`,
        'content-length': String(end - start + 1),
        'cache-control': 'public, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
      });
      if (request.method === 'HEAD') {
        await handle.close().catch(() => undefined);
        return new Response(null, { status: 206, headers });
      }
      return new Response(streamFileRange(handle, start, end), { status: 206, headers });
    }

    const headers = new Headers({
      'content-type': contentType,
      'accept-ranges': 'bytes',
      'content-length': String(total),
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    });
    if (request.method === 'HEAD') {
      await handle.close().catch(() => undefined);
      return new Response(null, { headers });
    }
    return new Response(streamFileRange(handle, 0, total - 1), { headers });
  };
}
