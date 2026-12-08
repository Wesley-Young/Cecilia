import type { KyselyService } from '@fraqjs/plugin-kysely';

import type { ChatClient } from '#core/client/service.ts';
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

/** Live byte progress and final bytes of an image streamed for the composer. */
export type ImageDownloadEvent =
  | { type: 'progress'; received: number; total: number }
  | { type: 'done'; data: Uint8Array; mimeType: string };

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

/** Minimum interval between progress events for a single download, in ms. */
const progressIntervalMs = 80;

/** Maximum idle time waiting for response headers or incoming bytes during an image download, in ms. */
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
 * streams remote images for the composer, and prunes unreferenced local image files.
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
  async imageUrl(fileId: string): Promise<string> {
    if (!fileId.startsWith(localImage)) return this.client.getImageUrl(fileId);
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

  /** Resolves a stored image segment (local or remote) back into raw bytes for `+1` repeat or failed-message retry. */
  async readForOutgoing(
    segment: Extract<Segment, { type: 'image' }>,
  ): Promise<Extract<OutgoingSegment, { type: 'image' }>> {
    let data: Uint8Array | undefined;
    let fallbackFormat: ImageFormat | undefined;
    if (segment.fileId.startsWith(localImage)) {
      const name = segment.fileId.slice(localImage.length);
      const ext = extname(name).slice(1);
      if (basename(name) !== name || !(ext in mimeTypes)) throw new AppError('bad_request', '无效的图片');
      let buffer: Buffer;
      try {
        buffer = await readFile(join(this.mediaDir, name));
      } catch {
        throw new AppError('not_found', '图片已不存在');
      }
      if (buffer.byteLength > maxImageSize) throw new AppError('bad_request', '图片不能超过 30 MB');
      data = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      fallbackFormat = ext as ImageFormat;
    } else {
      const src = await this.client.getImageUrl(segment.fileId);
      for await (const event of this.download(src)) {
        if (event.type === 'done') data = event.data;
      }
      if (!data) throw new AppError('bad_gateway', '图片下载失败');
    }
    const format = sniffImageFormat(data) ?? fallbackFormat;
    if (!format) throw new AppError('bad_request', '不支持这种图片格式');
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

  /**
   * Streams the bytes of an image the window shows, by the address it shows it from (from `imageUrl`, or a market
   * face's), so it can be sent again. Yields throttled byte progress before the final payload; the type is read from
   * the bytes, as the server's label is not always right.
   */
  async *download(src: string, signal?: AbortSignal): AsyncGenerator<ImageDownloadEvent> {
    if (signal?.aborted) return;
    const timeoutController = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armTimeout = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        timeoutController.abort();
      }, imageDownloadTimeoutMs);
    };
    const fetchSignal = signal ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal;

    try {
      let response: Response;
      armTimeout();
      try {
        response = await fetch(src, { signal: fetchSignal });
      } catch (error) {
        if (signal?.aborted) return;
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
      const total = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : 0;
      if (total > maxImageSize) {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError('bad_request', '图片不能超过 30 MB');
      }

      let data: Uint8Array;
      if (!response.body || src.startsWith('data:')) {
        let buffer: ArrayBuffer;
        armTimeout();
        try {
          buffer = await response.arrayBuffer();
        } catch (error) {
          if (signal?.aborted) return;
          if (timedOut) {
            this.ctx.logger.warn('Image download timed out while reading body');
            throw new AppError('bad_gateway', '图片下载超时，请重试');
          }
          this.ctx.logger.warn('Cannot read downloaded image', error);
          throw new AppError('bad_gateway', '图片下载失败');
        } finally {
          clearTimeout(timer);
        }
        if (signal?.aborted) return;
        if (buffer.byteLength > maxImageSize) throw new AppError('bad_request', '图片不能超过 30 MB');
        data = new Uint8Array(buffer);
      } else {
        let lastEmitted = Date.now();
        let received = 0;
        const chunks: Uint8Array[] = [];
        if (total > 0) yield { type: 'progress', received: 0, total };

        const reader = response.body.getReader();
        try {
          while (true) {
            let read: ReadableStreamReadResult<Uint8Array>;
            armTimeout();
            try {
              read = await reader.read();
            } catch (error) {
              if (signal?.aborted) return;
              if (timedOut) {
                this.ctx.logger.warn(`Image download timed out after ${received} bytes`);
                throw new AppError('bad_gateway', '图片下载超时，请重试');
              }
              this.ctx.logger.warn('Cannot read downloaded image stream', error);
              throw new AppError('bad_gateway', '图片下载失败');
            } finally {
              clearTimeout(timer);
            }
            if (read.done) break;
            const chunk = read.value;
            if (chunk.byteLength === 0) continue;
            received += chunk.byteLength;
            if (received > maxImageSize) {
              await reader.cancel().catch(() => undefined);
              throw new AppError('bad_request', '图片不能超过 30 MB');
            }
            chunks.push(chunk);
            const now = Date.now();
            if (now - lastEmitted >= progressIntervalMs) {
              lastEmitted = now;
              yield { type: 'progress', received, total };
            }
          }
        } finally {
          reader.releaseLock();
        }
        if (signal?.aborted) return;

        if (chunks.length === 1 && chunks[0]) {
          data = chunks[0];
        } else {
          data = new Uint8Array(received);
          let offset = 0;
          for (const chunk of chunks) {
            data.set(chunk, offset);
            offset += chunk.byteLength;
          }
        }
      }

      const format = sniffImageFormat(data);
      const mimeType = format ? mimeTypes[format] : (response.headers.get('content-type') ?? '');
      yield { type: 'done', data, mimeType };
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
    const kept = new Set<string>(this.pendingLocalImages.keys());
    // Include sent rows too: `deliver()` can fill `seq` before the server echo replaces `local:` fileIds.
    const rows = await this.db
      .selectFrom('cecilia_messages')
      .select('segments')
      .where('segments', 'like', `%"${localImage}%`)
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
