import { type ImageFormat, maxImageSize, sniffImageFormat } from '@acidify/cecilia-core/model/segment';
import type { Logger } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';

import { randomBytes } from 'node:crypto';

const stagedUrlPrefix = '/staged';
const progressIntervalMs = 80;
const imageDownloadTimeoutMs = 20_000;
const stagedTtlMs = 60_000;
const maxStagedEntries = 32;

export const mimeTypes = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
} satisfies Record<ImageFormat, string>;

export interface StagedImage {
  data: Uint8Array;
  mimeType: string;
}

interface StagedRecord extends StagedImage {
  timer: NodeJS.Timeout;
}

/** Live byte progress and staged `app://` path of a remote image downloaded for the composer. */
export type ImageDownloadEvent =
  | { type: 'progress'; received: number; total: number }
  | { type: 'done'; src: string; mimeType: string };

/**
 * Streams remote HTTPS images directly (without going through the proxy session) for pasting/forwarding into the
 * composer, and stages the resulting bytes in memory briefly so the renderer can fetch raw binary over `app://`
 * without base64-encoding over JSON/SSE.
 */
export class ImageDownloader {
  private readonly logger: Logger;
  private readonly staged = new Map<string, StagedRecord>();

  constructor(logger: Logger) {
    this.logger = logger;
  }

  /** Consumes a one-time staged image by token, returning undefined if expired or unknown. */
  takeStaged(token: string): StagedImage | undefined {
    const entry = this.staged.get(token);
    if (!entry) return undefined;
    clearTimeout(entry.timer);
    this.staged.delete(token);
    return { data: entry.data, mimeType: entry.mimeType };
  }

  /** Streams `src` directly with throttled progress events and stages the finished bytes under `/staged/<token>`. */
  async *download(src: string, signal?: AbortSignal): AsyncGenerator<ImageDownloadEvent> {
    if (signal?.aborted) return;
    let parsed: URL;
    try {
      parsed = new URL(src);
    } catch {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的图片地址' });
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的图片地址' });
    }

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
        response = await fetch(parsed.href, { signal: fetchSignal });
      } catch (error) {
        if (signal?.aborted) return;
        if (timedOut) {
          this.logger.warn('Image download timed out while waiting for headers');
          throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片下载超时，请重试' });
        }
        this.logger.warn('Cannot download image', error);
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片下载失败' });
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片下载失败' });
      }

      const compressed = response.headers.has('content-encoding');
      const headerLength = compressed ? Number.NaN : Number(response.headers.get('content-length'));
      const total = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : 0;
      if (total > maxImageSize) {
        await response.body?.cancel().catch(() => undefined);
        throw new TRPCError({ code: 'BAD_REQUEST', message: '图片不能超过 30 MB' });
      }

      let data: Uint8Array;
      if (!response.body) {
        let buffer: ArrayBuffer;
        armTimeout();
        try {
          buffer = await response.arrayBuffer();
        } catch (error) {
          if (signal?.aborted) return;
          if (timedOut) {
            this.logger.warn('Image download timed out while reading body');
            throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片下载超时，请重试' });
          }
          this.logger.warn('Cannot read downloaded image', error);
          throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片下载失败' });
        } finally {
          clearTimeout(timer);
        }
        if (signal?.aborted) return;
        if (buffer.byteLength > maxImageSize) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: '图片不能超过 30 MB' });
        }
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
                this.logger.warn(`Image download timed out after ${received} bytes`);
                throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片下载超时，请重试' });
              }
              this.logger.warn('Cannot read downloaded image stream', error);
              throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片下载失败' });
            } finally {
              clearTimeout(timer);
            }
            if (read.done) break;
            const chunk = read.value;
            if (chunk.byteLength === 0) continue;
            received += chunk.byteLength;
            if (received > maxImageSize) {
              await reader.cancel().catch(() => undefined);
              throw new TRPCError({ code: 'BAD_REQUEST', message: '图片不能超过 30 MB' });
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
      const mimeType = format
        ? mimeTypes[format]
        : (response.headers.get('content-type') ?? 'application/octet-stream');
      const token = this.stage(data, mimeType);
      yield { type: 'done', src: `${stagedUrlPrefix}/${token}`, mimeType };
    } finally {
      clearTimeout(timer);
    }
  }

  dispose() {
    for (const entry of this.staged.values()) clearTimeout(entry.timer);
    this.staged.clear();
  }

  private stage(data: Uint8Array, mimeType: string): string {
    while (this.staged.size >= maxStagedEntries) {
      const oldestKey = this.staged.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.staged.get(oldestKey);
      if (oldest) clearTimeout(oldest.timer);
      this.staged.delete(oldestKey);
    }
    const token = randomBytes(16).toString('hex');
    const timer = setTimeout(() => {
      this.staged.delete(token);
    }, stagedTtlMs);
    this.staged.set(token, { data, mimeType, timer });
    return token;
  }
}
