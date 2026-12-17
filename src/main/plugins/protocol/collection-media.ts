import { type ImageFormat, sniffImageFormat } from '@acidify/cecilia-core/model/segment';
import type { Logger } from '@fraqjs/kernel';

const fetchTimeoutMs = 20_000;
const maxMediaBytes = 25 * 1024 * 1024;
const maxCacheEntries = 120;
const maxCacheBytes = 48 * 1024 * 1024;
const userAgent =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const allowedHostSuffixes = [
  'qpic.cn',
  'photo.store.qq.com',
  'gtimg.cn',
  'imgcache.qq.com',
  'qlogo.cn',
  'qzone.qq.com',
  'myqcloud.com',
  'weiyun.com',
  'ftn.qq.com',
  'qq.com',
];

const imageMimeTypes: Record<ImageFormat, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
};

export interface CachedCollectionMedia {
  data: Uint8Array<ArrayBuffer>;
  mimeType: string;
}

function isAllowedCollectionMediaHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return allowedHostSuffixes.some((suffix) => lower === suffix || lower.endsWith(`.${suffix}`));
}

function parseTargetUrl(raw: string | null): URL | null {
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) return null;
  if (!isAllowedCollectionMediaHost(parsed.hostname)) return null;
  return parsed;
}

export interface CollectionMediaHandler {
  /** Handles `app://cecilia/collection-media?url=...` protocol requests. */
  handle: (request: Request, url: URL) => Promise<Response>;
  /** Reads a validated `/collection-media?url=...` image from the shared LRU cache or fetches it from QQ/Weiyun CDN. */
  read: (url: URL) => Promise<CachedCollectionMedia | null>;
}

/**
 * Direct-to-CDN image proxy for QQ Collection media (`app://cecilia/collection-media?url=...`).
 * Validates target hosts against QQ/Weiyun CDNs, passes an optional download cookie when present, sniffs image bytes,
 * and keeps a small in-memory LRU cache for smooth scrolling, lightbox viewing, and clipboard copy.
 */
export function createCollectionMediaHandler(logger: Logger): CollectionMediaHandler {
  const cache = new Map<string, CachedCollectionMedia>();
  const inFlight = new Map<string, Promise<CachedCollectionMedia | null>>();
  let totalBytes = 0;

  const remember = (key: string, entry: CachedCollectionMedia) => {
    if (entry.data.byteLength > maxCacheBytes / 4) return;
    const existing = cache.get(key);
    if (existing) {
      totalBytes -= existing.data.byteLength;
      cache.delete(key);
    }
    cache.set(key, entry);
    totalBytes += entry.data.byteLength;
    while (cache.size > maxCacheEntries || totalBytes > maxCacheBytes) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = cache.get(oldestKey);
      if (oldest) totalBytes -= oldest.data.byteLength;
      cache.delete(oldestKey);
    }
  };

  const fetchMedia = async (target: URL, cookie: string): Promise<CachedCollectionMedia | null> => {
    let response: Response;
    const headers: Record<string, string> = {
      referer: 'https://www.weiyun.com/',
      'user-agent': userAgent,
      accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    };
    if (cookie) headers.cookie = cookie;
    try {
      response = await fetch(target.href, {
        headers,
        signal: AbortSignal.timeout(fetchTimeoutMs),
      });
    } catch (error) {
      logger.warn(`Cannot fetch collection media from ${target.hostname}`, error);
      return null;
    }
    if (!response.ok) {
      logger.warn(
        `Collection media fetch failed (${response.status}) from ${target.hostname}${target.pathname.slice(0, 64)}`,
      );
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > maxMediaBytes) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }

    const buffer = await response.arrayBuffer().catch(() => undefined);
    if (!buffer || buffer.byteLength === 0 || buffer.byteLength > maxMediaBytes) return null;
    const data = new Uint8Array(buffer);
    const format = sniffImageFormat(data);
    const headerType = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    const mimeType = format ? imageMimeTypes[format] : headerType.startsWith('image/') ? headerType : '';
    if (!mimeType) {
      logger.warn(`Collection media rejected non-image (${headerType || 'unknown'}) from ${target.hostname}`);
      return null;
    }

    const entry: CachedCollectionMedia = { data, mimeType };
    remember(target.href, entry);
    return entry;
  };

  const loadTarget = async (target: URL, cookie: string): Promise<CachedCollectionMedia | null> => {
    const cacheKey = target.href;
    const cached = cache.get(cacheKey);
    if (cached) {
      cache.delete(cacheKey);
      cache.set(cacheKey, cached);
      return cached;
    }

    let pending = inFlight.get(cacheKey);
    if (!pending) {
      pending = fetchMedia(target, cookie).finally(() => {
        inFlight.delete(cacheKey);
      });
      inFlight.set(cacheKey, pending);
    }
    return pending;
  };

  const read = async (url: URL): Promise<CachedCollectionMedia | null> => {
    const rawTarget = url.searchParams.get('url');
    const target = parseTargetUrl(rawTarget);
    if (!target) {
      logger.warn(`Collection media blocked disallowed or invalid URL: ${rawTarget?.slice(0, 120) ?? '<empty>'}`);
      return null;
    }
    const cookie = url.searchParams.get('cookie')?.trim() ?? '';
    return loadTarget(target, cookie);
  };

  const handle = async (request: Request, url: URL): Promise<Response> => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    const rawTarget = url.searchParams.get('url');
    const target = parseTargetUrl(rawTarget);
    if (!target) {
      logger.warn(`Collection media blocked disallowed or invalid URL: ${rawTarget?.slice(0, 120) ?? '<empty>'}`);
      return new Response('Bad Request', { status: 400 });
    }
    const cookie = url.searchParams.get('cookie')?.trim() ?? '';
    const entry = await loadTarget(target, cookie);
    if (!entry) return new Response('Bad Gateway', { status: 502 });
    return new Response(request.method === 'HEAD' ? null : entry.data, {
      headers: {
        'content-type': entry.mimeType,
        'cache-control': 'private, max-age=3600',
        'x-content-type-options': 'nosniff',
      },
    });
  };

  return { handle, read };
}
