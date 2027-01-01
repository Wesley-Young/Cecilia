import { AppError, type AppErrorKind } from '@acidify/cecilia-core/errors';
import {
  type ImageFormat,
  type ImageSubType,
  maxImageSize,
  maxImageSummaryLength,
  sniffImageFormat,
} from '@acidify/cecilia-core/model/segment';
import type { Logger } from '@fraqjs/kernel';
import { app, ClipboardItem, clipboard, nativeImage } from 'electron';

import type { MediaCacheService } from '#main/plugins/media/service.ts';
import type { WindowService } from '#main/plugins/window/service.ts';

import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const statusByKind: Record<AppErrorKind, number> = {
  bad_request: 400,
  forbidden: 403,
  precondition_failed: 403,
  not_found: 404,
  conflict: 409,
  too_many_requests: 429,
  bad_gateway: 502,
};

const imageFormatExtensions: Record<ImageFormat, readonly string[]> = {
  png: ['png'],
  jpeg: ['jpg', 'jpeg'],
  gif: ['gif'],
  webp: ['webp'],
  bmp: ['bmp'],
  tiff: ['tiff', 'tif'],
};

const unsafeFileNameChars = /[<>:"/\\|?*]+/g;

function stripControlChars(input: string) {
  let out = '';
  for (let index = 0; index < input.length; index += 1) {
    if (input.charCodeAt(index) >= 0x20) out += input[index];
  }
  return out;
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function errorResponse(error: unknown, fallbackMessage: string, logger: Logger, contextLabel: string) {
  if (error instanceof Error && error.name === 'AbortError') {
    return new Response(null, { status: 499 });
  }
  const status = error instanceof AppError ? statusByKind[error.kind] : 500;
  const message = error instanceof AppError ? error.message : fallbackMessage;
  if (!(error instanceof AppError)) {
    logger.error(`${contextLabel} failed`, error);
  }
  return jsonResponse({ message }, status);
}

async function readBoundedImageBytes(request: Request): Promise<Uint8Array> {
  const rawLength = request.headers.get('content-length');
  if (rawLength !== null) {
    const parsedLength = Number(rawLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxImageSize) {
      throw new AppError('bad_request', '图片不能超过 30 MB');
    }
  }

  if (!request.body) {
    const buffer = new Uint8Array(await request.arrayBuffer());
    if (buffer.byteLength === 0) throw new AppError('bad_request', '图片内容为空');
    if (buffer.byteLength > maxImageSize) throw new AppError('bad_request', '图片不能超过 30 MB');
    return buffer;
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxImageSize) {
        await reader.cancel().catch(() => undefined);
        throw new AppError('bad_request', '图片不能超过 30 MB');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (total === 0) throw new AppError('bad_request', '图片内容为空');
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function decodeHeaderValue(raw: string | null) {
  if (!raw) return undefined;
  try {
    return decodeURIComponent(raw).trim() || undefined;
  } catch {
    return raw.trim() || undefined;
  }
}

function sanitizeImageFileName(suggestedName: string | undefined, format: ImageFormat) {
  const extensions = imageFormatExtensions[format];
  const primaryExt = extensions[0] ?? 'png';
  const base = suggestedName
    ? stripControlChars(basename(suggestedName.replaceAll('\\', '/')))
        .replace(unsafeFileNameChars, '-')
        .replace(/^\.+/, '')
        .trim()
    : '';
  const stem = base
    .replace(/\.[^.]+$/, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  const existingExt = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1).toLowerCase() : '';
  const finalExt = extensions.includes(existingExt) ? existingExt : primaryExt;
  return `${stem || 'image'}.${finalExt}`;
}

/** Stages an extension-supplied image buffer in Cecilia's clipboard cache and writes it to the OS clipboard. */
export async function handleExtensionClipboardImage(
  request: Request,
  media: MediaCacheService,
  logger: Logger,
): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonResponse({ message: '不支持的请求方式' }, 405);
  }
  try {
    const bytes = await readBoundedImageBytes(request);
    const format = sniffImageFormat(bytes);
    if (!format) {
      throw new AppError('bad_request', '不支持的图片格式');
    }

    const rawSummary = decodeHeaderValue(request.headers.get('x-cecilia-image-summary'));
    const summary = rawSummary ? rawSummary.slice(0, maxImageSummaryLength) : '[图片]';
    const rawSubType = request.headers.get('x-cecilia-image-subtype')?.trim();
    let subType: ImageSubType | undefined;
    if (rawSubType === 'normal' || rawSubType === 'sticker') {
      subType = rawSubType;
    } else if (rawSubType) {
      throw new AppError('bad_request', '无效的图片子类型');
    }

    const stagedPath = await media.stageClipboardImageFromBuffer(bytes, format);
    let pngImage: Electron.NativeImage | undefined;
    if (format === 'png' || format === 'jpeg') {
      const decoded = nativeImage.createFromBuffer(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      if (!decoded.isEmpty()) pngImage = decoded;
    }

    media.rememberCopiedImage(stagedPath, {
      summary,
      ...(subType ? { subType } : {}),
    });

    const item: Record<string, string | Blob> = {
      'text/uri-list': pathToFileURL(stagedPath).href,
    };
    if (pngImage && !pngImage.isEmpty()) {
      item['image/png'] = new Blob([new Uint8Array(pngImage.toPNG())], { type: 'image/png' });
    }
    await clipboard.write([new ClipboardItem(item)]);
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return errorResponse(error, '写入剪贴板图片失败', logger, 'Extension clipboard image write');
  }
}

/** Prompts the user with a native save dialog and writes an extension-supplied image buffer to disk. */
export async function handleExtensionSaveImage(
  request: Request,
  window: WindowService,
  logger: Logger,
): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonResponse({ message: '不支持的请求方式' }, 405);
  }
  try {
    const bytes = await readBoundedImageBytes(request);
    const format = sniffImageFormat(bytes);
    if (!format) {
      throw new AppError('bad_request', '不支持的图片格式');
    }

    const suggestedName = decodeHeaderValue(request.headers.get('x-cecilia-suggested-name'));
    const defaultName = sanitizeImageFileName(suggestedName, format);
    const extensions = [...imageFormatExtensions[format]];
    const destination = await window.saveFileDialog({
      title: '保存图片',
      defaultPath: join(app.getPath('downloads'), defaultName),
      filters: [{ name: '图片文件', extensions }],
    });
    if (!destination) {
      return jsonResponse({ saved: false });
    }
    await writeFile(destination, bytes);
    return jsonResponse({ saved: true, fileName: basename(destination) });
  } catch (error) {
    return errorResponse(error, '保存图片失败', logger, 'Extension save image');
  }
}
