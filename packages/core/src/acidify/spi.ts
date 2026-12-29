import { type AsyncMediaReader, type FaceDetailProvider, IdentityResolver, type MediaSource } from '@acidify/core';
import type { Logger } from '@fraqjs/kernel';

import type { FaceDetailLookup } from '#core/client/service.ts';
import type { IdentityCache } from './identities.ts';
import { fromFaceDetail } from './mapper/face.ts';
import { remapAcidifyStack } from './sourcemap.ts';

export const toInt8Array = (data: Uint8Array): Int8Array =>
  new Int8Array(data.buffer, data.byteOffset, data.byteLength);

/** Wraps an in-memory byte buffer as an acidify `MediaSource` without copying the underlying bytes. */
export function fromBytesMediaSource(data: Uint8Array): MediaSource {
  return {
    size: BigInt(data.byteLength),
    openReader(): AsyncMediaReader {
      let offset = 0;
      let closed = false;
      return {
        async read(maxBytes: number): Promise<Int8Array | null> {
          if (closed) throw new Error('AsyncMediaReader is already closed');
          if (maxBytes < 0) throw new RangeError(`maxBytes must be non-negative: ${maxBytes}`);
          if (offset >= data.byteLength) return null;
          if (maxBytes === 0) return new Int8Array(0);
          const count = Math.min(maxBytes, data.byteLength - offset);
          const slice = data.subarray(offset, offset + count);
          offset += count;
          return toInt8Array(slice);
        },
        async close(): Promise<void> {
          closed = true;
        },
      };
    },
  };
}

export interface DisposableMediaSource {
  source: MediaSource;
  dispose: () => Promise<void>;
}

/**
 * Adapts a Node async-iterable byte stream factory into an acidify `MediaSource`.
 * Each `openReader()` starts a fresh stream so acidify can perform a hashing pass before uploading.
 */
export function createStreamMediaSource(
  size: number,
  openStream: () => AsyncIterable<Uint8Array>,
): DisposableMediaSource {
  const activeReaders = new Set<() => Promise<void>>();

  const source: MediaSource = {
    size: BigInt(size),
    openReader(): AsyncMediaReader {
      const iterator = openStream()[Symbol.asyncIterator]();
      let leftover: Uint8Array | null = null;
      let leftoverOffset = 0;
      let closed = false;

      const closeReader = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        leftover = null;
        leftoverOffset = 0;
        activeReaders.delete(closeReader);
        await iterator.return?.();
      };
      activeReaders.add(closeReader);

      return {
        async read(maxBytes: number): Promise<Int8Array | null> {
          if (closed) throw new Error('AsyncMediaReader is already closed');
          if (maxBytes < 0) throw new RangeError(`maxBytes must be non-negative: ${maxBytes}`);
          if (maxBytes === 0) return new Int8Array(0);

          if (leftover !== null) {
            const available = leftover.byteLength - leftoverOffset;
            const count = Math.min(maxBytes, available);
            const slice = leftover.subarray(leftoverOffset, leftoverOffset + count);
            leftoverOffset += count;
            if (leftoverOffset >= leftover.byteLength) {
              leftover = null;
              leftoverOffset = 0;
            }
            return toInt8Array(slice);
          }

          while (true) {
            const next = await iterator.next();
            if (next.done) return null;
            const chunk = next.value;
            if (!chunk || chunk.byteLength === 0) continue;
            if (chunk.byteLength <= maxBytes) {
              return toInt8Array(chunk);
            }
            leftover = chunk;
            leftoverOffset = maxBytes;
            return toInt8Array(chunk.subarray(0, maxBytes));
          }
        },
        close: closeReader,
      };
    },
  };

  return {
    source,
    async dispose() {
      const readers = [...activeReaders];
      activeReaders.clear();
      await Promise.allSettled(readers.map((close) => close()));
    },
  };
}

/** Pure cache-backed `IdentityResolver` SPI for `@acidify/core`. Network fallbacks remain in acidify's APIs. */
export function createIdentityResolver(cache: IdentityCache): IdentityResolver {
  return {
    async resolveUid(uin: bigint): Promise<string | null> {
      return cache.getUid(Number(uin)) ?? null;
    },
    async resolveUin(uid: string): Promise<bigint | null> {
      const uin = cache.getUin(uid);
      return uin === undefined ? null : BigInt(uin);
    },
    async record(uin: bigint, uid: string): Promise<void> {
      cache.record(Number(uin), uid);
    },
    [IdentityResolver.Symbol]: true,
  };
}

/** Exposes Cecilia's locally cached system face metadata to `@acidify/core` without duplicating face caches. */
export function createFaceDetailProvider(getLookup: () => FaceDetailLookup | undefined): FaceDetailProvider {
  return {
    async getFaceDetail(faceId: string) {
      const detail = getLookup()?.(faceId);
      return detail ? fromFaceDetail(detail) : null;
    },
  };
}

/** Routes `@acidify/core` log records into Cecilia's kernel logger. */
export function createLogCallback(
  logger: Logger,
): (level: string, tag: string, message: string, throwable: string | null | undefined) => void {
  return (level, tag, message, throwable) => {
    const line = `[${tag}] ${message}`;
    const detail = throwable ? remapAcidifyStack(throwable.trimEnd()) : undefined;
    switch (level.toUpperCase()) {
      case 'VERBOSE':
      case 'DEBUG':
        logger.debug(line);
        break;
      case 'INFO':
        logger.info(line);
        break;
      case 'WARN':
        logger.warn(line, detail);
        break;
      case 'ERROR':
        logger.error(line, detail);
        break;
      default:
        logger.info(line);
        break;
    }
  };
}
