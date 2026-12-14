import { abortError, throwIfAborted, type VelopackLogger } from './types.ts';
import { type ZipEntry, ZipReader, ZipWriter } from './zip.ts';

import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createZstdDecompress, constants as zlibConstants } from 'node:zlib';

export interface ApplyDeltaOptions {
  /** Reports patching progress from `0` to `100`. */
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  logger?: VelopackLogger;
}

type EntrySource =
  | { kind: 'raw'; reader: ZipReader; entry: ZipEntry }
  | { kind: 'temp'; path: string; size: number; externalAttributes: number }
  | { kind: 'patched'; base: EntrySource; patchReader: ZipReader; patchEntry: ZipEntry };

function highbit64(value: number): number {
  let count = 0;
  let v = BigInt(Math.max(0, value)) >> 1n;
  while (v > 0n) {
    v >>= 1n;
    count++;
  }
  return count;
}

function createZstdPatchStream(dictionary: Buffer, patchBytes: Buffer, signal?: AbortSignal): AsyncIterable<Buffer> {
  return {
    async *[Symbol.asyncIterator]() {
      throwIfAborted(signal);
      const windowLog = Math.min(31, highbit64(dictionary.byteLength) + 1);
      const decoder = createZstdDecompress({
        dictionary,
        ...(windowLog >= 27 ? { params: { [zlibConstants.ZSTD_d_windowLogMax]: windowLog } } : {}),
      });
      const source = Readable.from([patchBytes]);
      source.on('error', (err) => decoder.destroy(err));
      const onAbort = () => {
        const err = abortError(signal);
        source.destroy(err);
        decoder.destroy(err);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      source.pipe(decoder);
      try {
        for await (const rawChunk of decoder) {
          throwIfAborted(signal);
          yield Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        }
      } finally {
        signal?.removeEventListener('abort', onAbort);
        source.destroy();
        decoder.destroy();
      }
    },
  };
}

async function readSourceBytes(source: EntrySource, signal?: AbortSignal): Promise<Buffer> {
  throwIfAborted(signal);
  if (source.kind === 'raw') {
    return source.reader.readEntryBuffer(source.entry, signal);
  }
  if (source.kind === 'temp') {
    return readFile(source.path, { signal });
  }
  // Multi-delta chained patch: materialize intermediate result in memory only if needed.
  const baseBytes = await readSourceBytes(source.base, signal);
  const patchBytes = await source.patchReader.readEntryBuffer(source.patchEntry, signal);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of createZstdPatchStream(baseBytes, patchBytes, signal)) {
    chunks.push(chunk);
    total += chunk.byteLength;
  }
  return Buffer.concat(chunks, total);
}

function sourceWeight(source: EntrySource): number {
  if (source.kind === 'raw') return Math.max(1024, source.entry.compressedSize);
  if (source.kind === 'temp') return Math.max(1024, source.size);
  // Patched files are weighted higher than raw copies because they decompress + zstd-reconstruct.
  return Math.max(4096, sourceWeight(source.base) * 3);
}

function sourceExternalAttributes(source: EntrySource): number {
  if (source.kind === 'raw') return source.entry.externalAttributes;
  if (source.kind === 'temp') return source.externalAttributes;
  return sourceExternalAttributes(source.base);
}

/**
 * Applies one or more Velopack `-delta.nupkg` packages to a base `-full.nupkg` and writes the reconstructed full
 * `.nupkg` directly to `outputPath`.
 *
 * Unlike Velopack's native `Update patch`, unchanged files are raw-copied (compressed bytes copied verbatim without
 * inflating or re-deflating), and `.zsdiff`-patched files are streamed through Node's built-in zstd decoder directly
 * into the output archive as `STORE` entries with zero full-archive Deflate re-compression.
 */
export async function applyDeltaPackages(
  baseFullPath: string,
  deltaPaths: readonly string[],
  outputPath: string,
  options?: ApplyDeltaOptions,
): Promise<void> {
  const signal = options?.signal;
  const onProgress = options?.onProgress;
  const logger = options?.logger;
  throwIfAborted(signal);

  if (deltaPaths.length === 0) {
    throw new Error('At least one delta package is required');
  }

  const baseReader = await ZipReader.open(baseFullPath);
  const deltaReaders: ZipReader[] = [];
  let tempDir: string | undefined;
  let writer: ZipWriter | undefined;

  const ensureTempDir = async (): Promise<string> => {
    if (!tempDir) {
      tempDir = await mkdtemp(join(tmpdir(), 'velopack-ts-patch-'));
    }
    return tempDir;
  };

  try {
    for (const deltaPath of deltaPaths) {
      throwIfAborted(signal);
      deltaReaders.push(await ZipReader.open(deltaPath));
    }

    const activeFiles = new Map<string, EntrySource>();
    for (const entry of baseReader.entries) {
      if (entry.name.endsWith('/')) continue;
      activeFiles.set(entry.name, { kind: 'raw', reader: baseReader, entry });
    }

    for (let i = 0; i < deltaReaders.length; i++) {
      throwIfAborted(signal);
      const deltaReader = deltaReaders[i];
      if (!deltaReader) continue;
      const visitedPaths = new Set<string>();

      for (const entry of deltaReader.entries) {
        throwIfAborted(signal);
        if (entry.name.endsWith('/')) continue;

        if (entry.name.startsWith('lib/')) {
          if (entry.name.endsWith('.zsdiff') || entry.name.endsWith('.diff') || entry.name.endsWith('.bsdiff')) {
            const dotIndex = entry.name.lastIndexOf('.');
            const targetPath = entry.name.slice(0, dotIndex);
            visitedPaths.add(targetPath);

            if (entry.uncompressedSize === 0) {
              // Zero-length patch marks an unchanged file.
              continue;
            }

            if (!entry.name.endsWith('.zsdiff')) {
              throw new Error(`Unsupported legacy delta patch format: ${entry.name}`);
            }

            const existing = activeFiles.get(targetPath);
            if (!existing) {
              throw new Error(`Base file missing for delta patch: ${targetPath}`);
            }

            // If this file was already patched in an earlier delta of a multi-delta chain, spill the intermediate
            // version to disk so we don't hold multiple generations in memory simultaneously.
            let baseSource = existing;
            if (existing.kind === 'patched') {
              const dir = await ensureTempDir();
              const tempPath = join(dir, `${i}-${randomBytes(8).toString('hex')}.bin`);
              const oldBytes = await readSourceBytes(existing.base, signal);
              const prevPatch = await existing.patchReader.readEntryBuffer(existing.patchEntry, signal);
              await pipeline(
                Readable.from(createZstdPatchStream(oldBytes, prevPatch, signal)),
                createWriteStream(tempPath),
                ...(signal ? [{ signal }] : []),
              );
              const { size } = await stat(tempPath);
              baseSource = {
                kind: 'temp',
                path: tempPath,
                size,
                externalAttributes: sourceExternalAttributes(existing),
              };
            }

            activeFiles.set(targetPath, {
              kind: 'patched',
              base: baseSource,
              patchReader: deltaReader,
              patchEntry: entry,
            });
          } else if (entry.name.endsWith('.shasum')) {
            // Skip shasum sidecar metadata.
          } else {
            // New file added inside lib/.
            activeFiles.set(entry.name, { kind: 'raw', reader: deltaReader, entry });
            visitedPaths.add(entry.name);
          }
        } else {
          // Package metadata outside lib/ (e.g. .nuspec, [Content_Types].xml, _rels/.rels) is always replaced.
          activeFiles.set(entry.name, { kind: 'raw', reader: deltaReader, entry });
          visitedPaths.add(entry.name);
        }
      }

      // Drop files not visited by this delta (removed in the newer release).
      for (const existingPath of [...activeFiles.keys()]) {
        if (!visitedPaths.has(existingPath)) {
          activeFiles.delete(existingPath);
        }
      }
    }

    let totalWeight = 0;
    for (const source of activeFiles.values()) {
      totalWeight += sourceWeight(source);
    }
    let completedWeight = 0;
    let lastPercent = -1;
    const emitProgress = (percent: number) => {
      const clamped = Math.max(0, Math.min(100, Math.round(percent)));
      if (clamped !== lastPercent) {
        lastPercent = clamped;
        onProgress?.(clamped);
      }
    };
    emitProgress(0);

    writer = await ZipWriter.create(outputPath);
    let patchedCount = 0;
    let rawCopiedCount = 0;

    for (const [name, source] of activeFiles) {
      throwIfAborted(signal);
      const weight = sourceWeight(source);

      if (source.kind === 'raw') {
        await writer.copyRawEntry(source.reader, source.entry, name, signal);
        rawCopiedCount++;
      } else if (source.kind === 'temp') {
        const stream = createReadStream(source.path, { highWaterMark: 1024 * 1024 });
        await writer.addStreamStored(
          name,
          stream as AsyncIterable<Buffer>,
          {
            externalAttributes: source.externalAttributes,
          },
          signal,
        );
        patchedCount++;
      } else {
        const oldBytes = await readSourceBytes(source.base, signal);
        const patchBytes = await source.patchReader.readEntryBuffer(source.patchEntry, signal);
        const attrs = sourceExternalAttributes(source.base);
        const expectedBytes = Math.max(1, oldBytes.byteLength);
        await writer.addStreamStored(
          name,
          createZstdPatchStream(oldBytes, patchBytes, signal),
          {
            externalAttributes: attrs,
            onBytes: (written) => {
              const frac = Math.min(1, written / expectedBytes);
              emitProgress(totalWeight > 0 ? ((completedWeight + weight * frac) / totalWeight) * 100 : 100);
            },
          },
          signal,
        );
        patchedCount++;
      }

      completedWeight += weight;
      emitProgress(totalWeight > 0 ? (completedWeight / totalWeight) * 100 : 100);
    }

    await writer.finish();
    writer = undefined;
    emitProgress(100);
    logger?.info?.(
      `Applied ${deltaPaths.length} delta package(s): ${patchedCount} patched, ${rawCopiedCount} raw-copied`,
    );
  } catch (error) {
    if (writer) await writer.close().catch(() => {});
    await rm(outputPath, { force: true }).catch(() => {});
    throw error;
  } finally {
    await baseReader.close().catch(() => {});
    for (const reader of deltaReaders) {
      await reader.close().catch(() => {});
    }
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
