import { AppError } from '@acidify/cecilia-core/errors';
import { extensionIdPattern } from '@acidify/cecilia-core/model/extension';
import { type ImageFormat, maxImageSize, sniffImageFormat } from '@acidify/cecilia-core/model/segment';
import { z } from 'zod';

import type { AccountBackend } from '#main/plugins/accounts/service.ts';
import type { MediaCacheService } from '#main/plugins/media/service.ts';
import { fetchManualRedirect } from '#main/plugins/network/service.ts';
import { parseAvatarPath } from '#main/plugins/protocol/avatars.ts';
import type { CachedCollectionMedia } from '#main/plugins/protocol/collection-media.ts';
import { parseImagePath } from '#main/plugins/protocol/images.ts';
import type { CachedQzoneMedia } from '#main/plugins/protocol/qzone-media.ts';
import {
  appOrigin,
  avatarsPrefix,
  collectionMediaPath,
  imagesPrefix,
  qzoneMediaPath,
} from '#main/plugins/protocol/scheme.ts';
import type { MediaReadOptions, MediaReadResult, ReadableMediaTarget } from './types.ts';

import { readFile, stat } from 'node:fs/promises';
import { isIP } from 'node:net';

const remoteFetchTimeoutMs = 20_000;
const maxRemoteRedirects = 5;
const rkeyParamPattern = /[?&]rkey=[^&#]+/;

const imageMimeTypes: Record<ImageFormat, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
};

const mimeToImageFormat: Record<string, ImageFormat> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/x-ms-bmp': 'bmp',
  'image/tiff': 'tiff',
};

const readableMediaTargetSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('image'),
    fileId: z.string().min(1),
  }),
  z.object({
    type: z.literal('record'),
    fileId: z.string().min(1),
  }),
  z.object({
    type: z.literal('market-face'),
    url: z.string().min(1),
  }),
  z.object({
    type: z.literal('url'),
    url: z.string().min(1),
    summary: z.string().optional(),
  }),
]);

export const extensionMediaRequestSchema = z.object({
  extensionId: z.string().regex(extensionIdPattern, '插件 ID 无效'),
  target: readableMediaTargetSchema,
  maxBytes: z.number().int().positive().max(maxImageSize).optional(),
});

// Compile-time check ensuring the wire schema stays locked to SDK ReadableMediaTarget.
type AssertTargetCompat =
  ReadableMediaTarget extends z.input<typeof readableMediaTargetSchema>
    ? z.output<typeof readableMediaTargetSchema> extends ReadableMediaTarget
      ? true
      : never
    : never;
const _assertTargetCompat: AssertTargetCompat = true;
void _assertTargetCompat;

export interface ProtocolMediaReaders {
  media: MediaCacheService;
  readQzoneMedia?: (url: URL) => Promise<CachedQzoneMedia | null>;
  readCollectionMedia?: (url: URL) => Promise<CachedCollectionMedia | null>;
}

export interface ExtensionMediaReadDeps extends ProtocolMediaReaders {
  accounts: AccountBackend;
}

function resolveByteLimit(requested?: number): number {
  if (requested === undefined) return maxImageSize;
  if (!Number.isFinite(requested) || requested <= 0) {
    throw new AppError('bad_request', 'maxBytes 必须为正整数');
  }
  return Math.min(maxImageSize, Math.floor(requested));
}

function assertWithinLimit(byteLength: number, limit: number) {
  if (byteLength > limit) {
    throw new AppError('bad_request', `媒体体积超过限制（最大 ${Math.round(limit / (1024 * 1024))} MB）`);
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function sniffExtendedImageMime(data: Uint8Array): string | undefined {
  const format = sniffImageFormat(data);
  if (format) return imageMimeTypes[format];
  // ISO-BMFF AVIF / HEIF: bytes 4..7 are "ftyp", followed by major/compatible brand.
  if (data.byteLength >= 12 && data[4] === 0x66 && data[5] === 0x74 && data[6] === 0x79 && data[7] === 0x70) {
    const brand = String.fromCharCode(data[8] ?? 0, data[9] ?? 0, data[10] ?? 0, data[11] ?? 0);
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'hevx' || brand === 'mif1') {
      return 'image/heif';
    }
  }
  return undefined;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a = 0, b = 0] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local / metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918 172.16.0.0/12
  if (a === 192 && b === 168) return true; // RFC 1918 192.168.0.0/16
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const withoutZone = normalized.split('%')[0] ?? normalized;
  if (withoutZone === '::' || withoutZone === '::1') return true;
  const mappedDotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(withoutZone);
  if (mappedDotted?.[1]) return isPrivateIpv4(mappedDotted[1]);
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(withoutZone);
  if (mappedHex?.[1] && mappedHex[2]) {
    const hi = Number.parseInt(mappedHex[1], 16);
    const lo = Number.parseInt(mappedHex[2], 16);
    const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isPrivateIpv4(dotted);
  }
  const firstGroup = withoutZone.split(':')[0] ?? '';
  if (firstGroup) {
    const first = Number.parseInt(firstGroup, 16);
    if (!Number.isNaN(first)) {
      if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
      if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
      if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    }
  }
  return false;
}

function assertSafeRemoteMediaUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError('bad_request', '无效的媒体地址');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new AppError('bad_request', '仅支持读取 HTTP(S) 媒体地址');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new AppError('bad_request', '不允许读取本地或内网媒体地址');
  }
  const ipKind = isIP(host);
  if (ipKind === 4 && isPrivateIpv4(host)) {
    throw new AppError('bad_request', '不允许读取内网地址');
  }
  if (ipKind === 6 && isPrivateIpv6(host)) {
    throw new AppError('bad_request', '不允许读取内网地址');
  }
  return parsed;
}

function decodeDataUrlImage(dataUrl: string, limit: number): MediaReadResult {
  const match = /^data:([^;,]*)(?:;charset=[^;,]*)?;base64,([A-Za-z0-9+/=\s]*)$/i.exec(dataUrl);
  if (!match) throw new AppError('bad_request', '无效的 Data URL 媒体地址');
  const buffer = Buffer.from(match[2] ?? '', 'base64');
  if (buffer.byteLength === 0) throw new AppError('bad_request', '媒体内容为空');
  assertWithinLimit(buffer.byteLength, limit);
  const data = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const headerMime = match[1]?.trim().toLowerCase();
  const sniffed = sniffExtendedImageMime(data);
  const fallbackFormat = headerMime ? mimeToImageFormat[headerMime] : undefined;
  const mimeType = sniffed ?? (fallbackFormat ? imageMimeTypes[fallbackFormat] : undefined);
  if (!mimeType) throw new AppError('bad_request', '不支持的图片格式');
  return { data, mimeType };
}

async function readResponseWithLimit(response: Response, limit: number): Promise<Uint8Array> {
  const headerLength = response.headers.has('content-encoding')
    ? Number.NaN
    : Number(response.headers.get('content-length'));
  if (Number.isFinite(headerLength) && headerLength > limit) {
    await response.body?.cancel().catch(() => undefined);
    assertWithinLimit(headerLength, limit);
  }

  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    assertWithinLimit(buf.byteLength, limit);
    return buf;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        assertWithinLimit(total, limit);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function fetchSafeRemoteImage(rawUrl: string, limit: number, signal?: AbortSignal): Promise<MediaReadResult> {
  let current = assertSafeRemoteMediaUrl(rawUrl);
  const timeout = AbortSignal.timeout(remoteFetchTimeoutMs);
  const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let response: Response | undefined;
  for (let redirects = 0; redirects <= maxRemoteRedirects; redirects += 1) {
    try {
      response = await fetchManualRedirect(current.href, {
        signal: combinedSignal,
      });
    } catch (error) {
      if (isAbortError(error)) throw error;
      throw new AppError('bad_gateway', '媒体下载失败');
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => undefined);
      if (!location) throw new AppError('bad_gateway', '媒体下载失败');
      if (redirects === maxRemoteRedirects) throw new AppError('bad_gateway', '媒体重定向次数过多');
      current = assertSafeRemoteMediaUrl(new URL(location, current).href);
      continue;
    }
    break;
  }

  if (!response?.ok) {
    await response?.body?.cancel().catch(() => undefined);
    throw new AppError('bad_gateway', '媒体下载失败');
  }

  const data = await readResponseWithLimit(response, limit);
  if (data.byteLength === 0) {
    throw new AppError('bad_gateway', '媒体内容为空');
  }
  const mimeType = sniffExtendedImageMime(data);
  if (!mimeType) {
    throw new AppError('bad_request', '目标内容不是受支持的图片媒体');
  }
  return { data, mimeType };
}

function hasRKeyParam(url: string): boolean {
  return /^https?:\/\//.test(url) && rkeyParamPattern.test(url);
}

async function readCachedChatImageFile(path: string, mimeType: string, limit: number): Promise<MediaReadResult> {
  const info = await stat(path);
  assertWithinLimit(info.size, limit);
  const buffer = await readFile(path);
  assertWithinLimit(buffer.byteLength, limit);
  return {
    data: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
    mimeType,
  };
}

async function readChatImageTarget(
  fileId: string,
  limit: number,
  deps: ExtensionMediaReadDeps,
  signal?: AbortSignal,
): Promise<MediaReadResult> {
  const activeId = deps.accounts.getAccountsState().activeId;
  if (activeId) {
    const cached = await deps.media.getCachedImagePath(activeId, fileId);
    if (cached) {
      return await readCachedChatImageFile(cached.path, cached.mimeType, limit);
    }
  }

  const url = await deps.accounts.queryCore<string>('media.imageUrl', { fileId }, signal);
  if (!url) throw new AppError('not_found', '无法解析图片地址');
  if (url.startsWith('data:')) return decodeDataUrlImage(url, limit);

  const tryCacheThenRead = async (imageUrl: string): Promise<MediaReadResult | null> => {
    if (!activeId) return null;
    try {
      await deps.media.cacheImage(activeId, fileId, imageUrl, signal);
      const cached = await deps.media.getCachedImagePath(activeId, fileId);
      if (cached) return await readCachedChatImageFile(cached.path, cached.mimeType, limit);
    } catch (error) {
      if (isAbortError(error)) throw error;
    }
    return null;
  };

  const cachedResult = await tryCacheThenRead(url);
  if (cachedResult) return cachedResult;

  try {
    return await fetchSafeRemoteImage(url, limit, signal);
  } catch (error) {
    if (isAbortError(error)) throw error;
    if (hasRKeyParam(url)) {
      const freshUrl = await deps.accounts.queryCore<string>('media.imageUrl', { fileId, refresh: true }, signal);
      if (freshUrl && freshUrl !== url) {
        if (freshUrl.startsWith('data:')) return decodeDataUrlImage(freshUrl, limit);
        const refreshedCached = await tryCacheThenRead(freshUrl);
        if (refreshedCached) return refreshedCached;
        return await fetchSafeRemoteImage(freshUrl, limit, signal);
      }
    }
    throw error;
  }
}

async function readChatRecordTarget(
  fileId: string,
  limit: number,
  deps: ExtensionMediaReadDeps,
  signal?: AbortSignal,
): Promise<MediaReadResult> {
  const activeId = deps.accounts.getAccountsState().activeId;
  if (!activeId) throw new AppError('precondition_failed', '尚未选择账号');

  const cachedPath = await deps.media.getCachedVoicePath(activeId, fileId);
  if (cachedPath) {
    return await readCachedChatImageFile(cachedPath, 'audio/wav', limit);
  }

  const url = await deps.accounts.queryCore<string>('media.recordUrl', { fileId }, signal);
  if (!url) throw new AppError('not_found', '无法解析语音地址');

  const cacheAndRead = async (recordUrl: string): Promise<MediaReadResult> => {
    await deps.media.cacheVoice(activeId, fileId, recordUrl);
    const nextPath = await deps.media.getCachedVoicePath(activeId, fileId);
    if (!nextPath) throw new AppError('bad_gateway', '语音缓存读取失败');
    return await readCachedChatImageFile(nextPath, 'audio/wav', limit);
  };

  try {
    return await cacheAndRead(url);
  } catch (error) {
    if (isAbortError(error)) throw error;
    if (hasRKeyParam(url)) {
      const freshUrl = await deps.accounts.queryCore<string>('media.recordUrl', { fileId, refresh: true }, signal);
      if (freshUrl && freshUrl !== url) {
        return await cacheAndRead(freshUrl);
      }
    }
    throw error;
  }
}

async function readUrlTarget(
  rawUrl: string,
  limit: number,
  deps: ExtensionMediaReadDeps,
  signal?: AbortSignal,
): Promise<MediaReadResult> {
  if (rawUrl.startsWith('data:')) {
    return decodeDataUrlImage(rawUrl, limit);
  }

  if (rawUrl.startsWith(imagesPrefix)) {
    const parsed = parseImagePath(rawUrl);
    const cached = parsed && (await deps.media.readCachedImage(parsed.profileId, parsed.name));
    if (!cached) throw new AppError('not_found', '图片缓存已不存在');
    assertWithinLimit(cached.data.byteLength, limit);
    return { data: cached.data, mimeType: cached.mimeType };
  }

  if (rawUrl.startsWith(avatarsPrefix)) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl, appOrigin);
    } catch {
      throw new AppError('bad_request', '无效的头像地址');
    }
    const target = parseAvatarPath(parsedUrl.pathname);
    if (!target) throw new AppError('bad_request', '无效的头像地址');
    const avatar = await deps.media.getAvatar(target.peer, target.size);
    if (!avatar) throw new AppError('bad_gateway', '头像读取失败');
    assertWithinLimit(avatar.data.byteLength, limit);
    return { data: new Uint8Array(avatar.data), mimeType: avatar.contentType };
  }

  if (rawUrl.startsWith(`${qzoneMediaPath}?`)) {
    if (!deps.readQzoneMedia) throw new AppError('bad_gateway', '无法读取空间媒体');
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl, appOrigin);
    } catch {
      throw new AppError('bad_request', '无效的空间媒体地址');
    }
    const entry = await deps.readQzoneMedia(parsedUrl);
    if (!entry) throw new AppError('bad_gateway', '空间媒体读取失败');
    assertWithinLimit(entry.data.byteLength, limit);
    return { data: entry.data, mimeType: entry.mimeType };
  }

  if (rawUrl.startsWith(`${collectionMediaPath}?`)) {
    if (!deps.readCollectionMedia) throw new AppError('bad_gateway', '无法读取收藏媒体');
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl, appOrigin);
    } catch {
      throw new AppError('bad_request', '无效的收藏媒体地址');
    }
    const entry = await deps.readCollectionMedia(parsedUrl);
    if (!entry) throw new AppError('bad_gateway', '收藏媒体读取失败');
    assertWithinLimit(entry.data.byteLength, limit);
    return { data: entry.data, mimeType: entry.mimeType };
  }

  if (/^https?:\/\//i.test(rawUrl)) {
    return await fetchSafeRemoteImage(rawUrl, limit, signal);
  }

  throw new AppError('bad_request', '不支持的媒体地址');
}

/** Reads bounded binary media for an authorized extension, preferring local host caches when available. */
export async function readExtensionMediaTarget(
  target: ReadableMediaTarget,
  options: MediaReadOptions | undefined,
  deps: ExtensionMediaReadDeps,
): Promise<MediaReadResult> {
  const limit = resolveByteLimit(options?.maxBytes);
  const signal = options?.signal;
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  switch (target.type) {
    case 'image':
      return await readChatImageTarget(target.fileId, limit, deps, signal);
    case 'record':
      return await readChatRecordTarget(target.fileId, limit, deps, signal);
    case 'market-face':
      return await fetchSafeRemoteImage(target.url, limit, signal);
    case 'url':
      return await readUrlTarget(target.url, limit, deps, signal);
  }
}
