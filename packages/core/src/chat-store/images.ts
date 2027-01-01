import type { KyselyService } from '@fraqjs/plugin-kysely';
import { sql } from 'kysely';

import { hasRKeyParam } from '#core/acidify/rkey-cache.ts';
import type { ChatClient, MediaUrlOptions } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import {
  defaultImageSummary,
  type ImageFormat,
  maxImageSize,
  type OutgoingSegment,
  type Segment,
  sniffImageFormat,
} from '#core/model/segment.ts';
import type {} from './schema.ts';

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

/** Starts the file id of an image sent from here, which is a file in the store's media directory. */
const localImage = 'local:';

const mimeTypes = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
} satisfies Record<ImageFormat, string>;

/** Maximum idle time waiting for response headers or incoming bytes during a remote image read, in ms. */
const imageDownloadTimeoutMs = 20_000;

/** Whether a serialized `Segment[]` JSON column still references any locally stored outgoing image. */
export function hasLocalImage(segmentsJson: string): boolean {
  return segmentsJson.includes(`"${localImage}`);
}

function collectLocalImages(segments: readonly Segment[], kept: Set<string>) {
  for (const segment of segments) {
    if (segment.type === 'image' && segment.fileId.startsWith(localImage)) {
      kept.add(segment.fileId.slice(localImage.length));
    } else if (segment.type === 'reply') {
      collectLocalImages(segment.segments, kept);
    }
  }
}

/**
 * Manages locally stored outgoing images (`local:` fileIds), resolves image URLs, reads images for resend/+1,
 * and prunes unreferenced local image files.
 */
export class ImageTransfer {
  private readonly ctx: ChatContext;
  private readonly kysely: KyselyService;
  private readonly client: ChatClient;
  /** Holds the images of messages sent from here until the server has them. */
  private readonly mediaDir: string;
  /** Local image filenames currently being saved by in-flight `send()` calls before their DB row is inserted. */
  private readonly pendingLocalImages = new Map<string, number>();

  constructor(ctx: ChatContext, kysely: KyselyService, client: ChatClient, mediaDir: string) {
    this.ctx = ctx;
    this.kysely = kysely;
    this.client = client;
    this.mediaDir = mediaDir;
  }

  private get db() {
    return this.kysely.db;
  }

  /** Keeps an image being sent, so the message can show it before the server has it. */
  async save(segment: Extract<OutgoingSegment, { type: 'image' }>, pinned: string[]): Promise<Segment> {
    // Named by content: the same picture sent twice is one file.
    const name = `${createHash('sha256').update(segment.data).digest('hex')}.${segment.format}`;
    this.pendingLocalImages.set(name, (this.pendingLocalImages.get(name) ?? 0) + 1);
    pinned.push(name);
    await mkdir(this.mediaDir, { recursive: true });
    await writeFile(join(this.mediaDir, name), segment.data);
    const { width, height } = segment;
    const subType = segment.subType ?? 'normal';
    const summary = segment.summary?.trim() || defaultImageSummary(subType);
    return {
      type: 'image',
      fileId: `${localImage}${name}`,
      width,
      height,
      summary,
      subType,
    };
  }

  /** Releases an in-flight pin acquired by `save()` once the message row is persisted or sending aborts. */
  release(name: string) {
    const remaining = (this.pendingLocalImages.get(name) ?? 1) - 1;
    if (remaining <= 0) this.pendingLocalImages.delete(name);
    else this.pendingLocalImages.set(name, remaining);
  }

  /** Where to load an image from: its saved file when it was sent from here, the server otherwise. */
  async imageUrl(fileId: string, options?: MediaUrlOptions): Promise<string> {
    if (!fileId.startsWith(localImage)) return this.client.getImageUrl(fileId, options);
    const name = fileId.slice(localImage.length);
    const format = extname(name).slice(1);
    if (basename(name) !== name || !(format in mimeTypes)) throw new AppError('bad_request', '无效的图片');
    let data: Buffer;
    try {
      data = await readFile(join(this.mediaDir, name));
    } catch {
      throw new AppError('not_found', '图片已不存在');
    }
    return `data:${mimeTypes[format as ImageFormat]};base64,${data.toString('base64')}`;
  }

  /** Resolves a stored image `fileId` (local or remote) into raw raster image bytes and its sniffed format. */
  async readBytes(fileId: string): Promise<{ data: Uint8Array; format: ImageFormat }> {
    let data: Uint8Array;
    let fallbackFormat: ImageFormat | undefined;
    if (fileId.startsWith(localImage)) {
      const name = fileId.slice(localImage.length);
      const ext = extname(name).slice(1);
      if (basename(name) !== name || !(ext in mimeTypes)) throw new AppError('bad_request', '无效的图片');
      let buffer: Buffer;
      try {
        buffer = await readFile(join(this.mediaDir, name));
      } catch {
        throw new AppError('not_found', '图片已不存在');
      }
      if (buffer.byteLength === 0) throw new AppError('bad_request', '无效的图片');
      if (buffer.byteLength > maxImageSize) throw new AppError('bad_request', '图片不能超过 30 MB');
      data = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      fallbackFormat = ext as ImageFormat;
    } else {
      const src = await this.client.getUploadableImageUrl(fileId);
      try {
        data = await this.fetchBytes(src);
      } catch (error) {
        if (!hasRKeyParam(src)) throw error;
        const freshSrc = await this.client.getUploadableImageUrl(fileId, { refresh: true });
        if (freshSrc === src) throw error;
        data = await this.fetchBytes(freshSrc);
      }
    }
    if (data.byteLength === 0) throw new AppError('bad_request', '无效的图片');
    const format = sniffImageFormat(data) ?? fallbackFormat;
    if (!format) throw new AppError('bad_request', '不支持这种图片格式');
    return { data, format };
  }

  /** Resolves a stored image segment (local or remote) back into raw bytes for `+1` repeat or failed-message retry. */
  async readForOutgoing(
    segment: Extract<Segment, { type: 'image' }>,
  ): Promise<Extract<OutgoingSegment, { type: 'image' }>> {
    const { data, format } = await this.readBytes(segment.fileId);
    return {
      type: 'image',
      data,
      format,
      width: Math.max(1, Math.round(segment.width)),
      height: Math.max(1, Math.round(segment.height)),
      ...(segment.subType ? { subType: segment.subType } : {}),
      ...(segment.summary ? { summary: segment.summary } : {}),
    };
  }

  /** Downloads remote image bytes for server-side `+1` repeat without routing through the client. */
  private async fetchBytes(src: string): Promise<Uint8Array> {
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armTimeout = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, imageDownloadTimeoutMs);
    };

    try {
      let response: Response;
      armTimeout();
      try {
        response = await fetch(src, { signal: controller.signal });
      } catch (error) {
        if (timedOut) {
          this.ctx.logger.warn('Image download timed out while waiting for headers');
          throw new AppError('bad_gateway', '图片下载超时，请重试');
        }
        this.ctx.logger.warn('Cannot download image', error);
        throw new AppError('bad_gateway', '图片下载失败');
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError('bad_gateway', '图片下载失败');
      }

      const compressed = response.headers.has('content-encoding');
      const headerLength = compressed ? Number.NaN : Number(response.headers.get('content-length'));
      if (Number.isFinite(headerLength) && headerLength > maxImageSize) {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError('bad_request', '图片不能超过 30 MB');
      }

      let buffer: ArrayBuffer;
      armTimeout();
      try {
        buffer = await response.arrayBuffer();
      } catch (error) {
        if (timedOut) {
          this.ctx.logger.warn('Image download timed out while reading body');
          throw new AppError('bad_gateway', '图片下载超时，请重试');
        }
        this.ctx.logger.warn('Cannot read downloaded image', error);
        throw new AppError('bad_gateway', '图片下载失败');
      } finally {
        clearTimeout(timer);
      }
      if (buffer.byteLength > maxImageSize) throw new AppError('bad_request', '图片不能超过 30 MB');
      return new Uint8Array(buffer);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Deletes saved images that no stored message or in-flight send references any more; the server has the rest. */
  async prune() {
    if (!this.mediaDir) return;
    let names: string[];
    try {
      names = await readdir(this.mediaDir);
    } catch {
      return;
    }
    if (names.length === 0) return;
    const kept = new Set<string>(this.pendingLocalImages.keys());
    // Include sent rows too: `deliver()` can fill `seq` before the server echo replaces `local:` fileIds.
    // Literal predicate matches the `cecilia_messages_local_media` partial index.
    const rows = await this.db
      .selectFrom('cecilia_messages')
      .select('segments')
      .where(sql<boolean>`instr(segments, '"local:') > 0`)
      .execute();
    for (const row of rows) {
      collectLocalImages(JSON.parse(row.segments) as Segment[], kept);
    }
    for (const name of this.pendingLocalImages.keys()) kept.add(name);
    await Promise.all(
      names.filter((name) => !kept.has(name)).map((name) => rm(join(this.mediaDir, name), { force: true })),
    );
  }
}
