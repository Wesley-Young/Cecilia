import { throwIfAborted } from './types.ts';

import { type FileHandle, open } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { crc32, createInflateRaw, deflateRaw, inflateRaw } from 'node:zlib';

const SIG_LFH = 0x04034b50;
const SIG_CDH = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;

const FLAG_UTF8 = 0x0800;
const FLAG_DATA_DESCRIPTOR = 0x0008;

export const METHOD_STORE = 0;
export const METHOD_DEFLATE = 8;

const MAX_UINT32 = 0xffffffff;
const MAX_UINT16 = 0xffff;
const COPY_CHUNK_BYTES = 1024 * 1024;

export interface ZipEntry {
  /** Normalized POSIX-style entry path (`/` separators). */
  readonly name: string;
  readonly rawName: string;
  readonly flags: number;
  readonly compressionMethod: number;
  readonly dosTime: number;
  readonly dosDate: number;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly externalAttributes: number;
  readonly localHeaderOffset: number;
}

function normalizeZipPath(name: string): string {
  return name.replace(/\\/g, '/');
}

async function readExact(handle: FileHandle, buffer: Buffer, length: number, position: number): Promise<void> {
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await handle.read(buffer, offset, length - offset, position + offset);
    if (bytesRead === 0) throw new Error(`Unexpected EOF while reading ZIP at offset ${position + offset}`);
    offset += bytesRead;
  }
}

async function writeAll(handle: FileHandle, buffer: Buffer, length: number, position: number): Promise<void> {
  let offset = 0;
  while (offset < length) {
    const { bytesWritten } = await handle.write(buffer, offset, length - offset, position + offset);
    if (bytesWritten === 0) throw new Error('Short write while writing ZIP');
    offset += bytesWritten;
  }
}

function inflateRawAsync(data: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    inflateRaw(data, (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
  });
}

function deflateRawAsync(data: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    deflateRaw(data, { level: 6 }, (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
  });
}

function parseZip64Extra(
  extra: Buffer,
  uncompressedSize: number,
  compressedSize: number,
  localHeaderOffset: number,
): { uncompressedSize: number; compressedSize: number; localHeaderOffset: number } {
  let pos = 0;
  while (pos + 4 <= extra.byteLength) {
    const headerId = extra.readUInt16LE(pos);
    const dataSize = extra.readUInt16LE(pos + 2);
    pos += 4;
    if (pos + dataSize > extra.byteLength) break;
    if (headerId === 0x0001) {
      let cursor = pos;
      let uSize = uncompressedSize;
      let cSize = compressedSize;
      let lOffset = localHeaderOffset;
      if (uSize === MAX_UINT32 && cursor + 8 <= pos + dataSize) {
        uSize = Number(extra.readBigUInt64LE(cursor));
        cursor += 8;
      }
      if (cSize === MAX_UINT32 && cursor + 8 <= pos + dataSize) {
        cSize = Number(extra.readBigUInt64LE(cursor));
        cursor += 8;
      }
      if (lOffset === MAX_UINT32 && cursor + 8 <= pos + dataSize) {
        lOffset = Number(extra.readBigUInt64LE(cursor));
      }
      return { uncompressedSize: uSize, compressedSize: cSize, localHeaderOffset: lOffset };
    }
    pos += dataSize;
  }
  return { uncompressedSize, compressedSize, localHeaderOffset };
}

/**
 * Random-access ZIP reader supporting standard ZIP and ZIP64 archives.
 * Exposes both decompressed reading and raw compressed payload ranges for zero-recompression copying.
 */
export class ZipReader {
  private readonly handle: FileHandle;
  readonly entries: readonly ZipEntry[];
  private readonly byName = new Map<string, ZipEntry>();
  private closed = false;

  private constructor(handle: FileHandle, entries: ZipEntry[]) {
    this.handle = handle;
    this.entries = entries;
    for (const entry of entries) {
      this.byName.set(entry.name, entry);
    }
  }

  static async open(filePath: string): Promise<ZipReader> {
    const handle = await open(filePath, 'r');
    try {
      const { size } = await handle.stat();
      if (size < 22) throw new Error(`File is too small to be a valid ZIP archive: ${filePath}`);

      const searchWindow = Math.min(size, 22 + 0xffff);
      const tail = Buffer.allocUnsafe(searchWindow);
      const tailOffset = size - searchWindow;
      await readExact(handle, tail, searchWindow, tailOffset);

      let eocdPosInTail = -1;
      for (let i = searchWindow - 22; i >= 0; i--) {
        if (tail.readUInt32LE(i) === SIG_EOCD) {
          const commentLen = tail.readUInt16LE(i + 20);
          if (i + 22 + commentLen === searchWindow) {
            eocdPosInTail = i;
            break;
          }
        }
      }
      if (eocdPosInTail === -1) {
        throw new Error(`End of central directory record not found in ${filePath}`);
      }

      const eocdOffset = tailOffset + eocdPosInTail;
      let totalEntries = tail.readUInt16LE(eocdPosInTail + 10);
      let cdSize = tail.readUInt32LE(eocdPosInTail + 12);
      let cdOffset = tail.readUInt32LE(eocdPosInTail + 16);

      if (totalEntries === MAX_UINT16 || cdSize === MAX_UINT32 || cdOffset === MAX_UINT32) {
        if (eocdOffset < 20) throw new Error(`Missing ZIP64 EOCD locator in ${filePath}`);
        const locator = Buffer.allocUnsafe(20);
        await readExact(handle, locator, 20, eocdOffset - 20);
        if (locator.readUInt32LE(0) !== SIG_ZIP64_LOCATOR) {
          throw new Error(`Invalid ZIP64 EOCD locator in ${filePath}`);
        }
        const zip64EocdOffset = Number(locator.readBigUInt64LE(8));
        const zip64Eocd = Buffer.allocUnsafe(56);
        await readExact(handle, zip64Eocd, 56, zip64EocdOffset);
        if (zip64Eocd.readUInt32LE(0) !== SIG_ZIP64_EOCD) {
          throw new Error(`Invalid ZIP64 EOCD record in ${filePath}`);
        }
        totalEntries = Number(zip64Eocd.readBigUInt64LE(32));
        cdSize = Number(zip64Eocd.readBigUInt64LE(40));
        cdOffset = Number(zip64Eocd.readBigUInt64LE(48));
      }

      const cdBuf = Buffer.allocUnsafe(cdSize);
      await readExact(handle, cdBuf, cdSize, cdOffset);

      const entries: ZipEntry[] = [];
      let pos = 0;
      for (let i = 0; i < totalEntries; i++) {
        if (pos + 46 > cdBuf.byteLength) {
          throw new Error(`Truncated central directory header in ${filePath}`);
        }
        if (cdBuf.readUInt32LE(pos) !== SIG_CDH) {
          throw new Error(`Invalid central directory header signature in ${filePath}`);
        }
        const flags = cdBuf.readUInt16LE(pos + 8);
        const compressionMethod = cdBuf.readUInt16LE(pos + 10);
        const dosTime = cdBuf.readUInt16LE(pos + 12);
        const dosDate = cdBuf.readUInt16LE(pos + 14);
        const entryCrc = cdBuf.readUInt32LE(pos + 16);
        let compressedSize = cdBuf.readUInt32LE(pos + 20);
        let uncompressedSize = cdBuf.readUInt32LE(pos + 24);
        const nameLen = cdBuf.readUInt16LE(pos + 28);
        const extraLen = cdBuf.readUInt16LE(pos + 30);
        const commentLen = cdBuf.readUInt16LE(pos + 32);
        const externalAttributes = cdBuf.readUInt32LE(pos + 38);
        let localHeaderOffset = cdBuf.readUInt32LE(pos + 42);

        const nameStart = pos + 46;
        const extraStart = nameStart + nameLen;
        const nextPos = extraStart + extraLen + commentLen;
        if (nextPos > cdBuf.byteLength) {
          throw new Error(`Truncated central directory entry in ${filePath}`);
        }

        const rawName = cdBuf.toString('utf8', nameStart, extraStart);
        if (
          extraLen > 0 &&
          (uncompressedSize === MAX_UINT32 || compressedSize === MAX_UINT32 || localHeaderOffset === MAX_UINT32)
        ) {
          const z64 = parseZip64Extra(
            cdBuf.subarray(extraStart, extraStart + extraLen),
            uncompressedSize,
            compressedSize,
            localHeaderOffset,
          );
          uncompressedSize = z64.uncompressedSize;
          compressedSize = z64.compressedSize;
          localHeaderOffset = z64.localHeaderOffset;
        }

        entries.push({
          name: normalizeZipPath(rawName),
          rawName,
          flags,
          compressionMethod,
          dosTime,
          dosDate,
          crc32: entryCrc,
          compressedSize,
          uncompressedSize,
          externalAttributes,
          localHeaderOffset,
        });
        pos = nextPos;
      }

      return new ZipReader(handle, entries);
    } catch (error) {
      await handle.close().catch(() => {});
      throw error;
    }
  }

  getEntry(name: string): ZipEntry | undefined {
    return this.byName.get(normalizeZipPath(name));
  }

  findEntry(predicate: (entry: ZipEntry) => boolean): ZipEntry | undefined {
    return this.entries.find(predicate);
  }

  /** Resolves the exact byte offset and compressed length of an entry's raw payload inside the archive file. */
  async getRawDataLocation(entry: ZipEntry): Promise<{ offset: number; length: number }> {
    const lfh = Buffer.allocUnsafe(30);
    await readExact(this.handle, lfh, 30, entry.localHeaderOffset);
    if (lfh.readUInt32LE(0) !== SIG_LFH) {
      throw new Error(`Invalid local file header signature for "${entry.name}"`);
    }
    const nameLen = lfh.readUInt16LE(26);
    const extraLen = lfh.readUInt16LE(28);
    return {
      offset: entry.localHeaderOffset + 30 + nameLen + extraLen,
      length: entry.compressedSize,
    };
  }

  /** Reads a slice of the underlying archive file directly (used by `ZipWriter.copyRawEntry`). */
  async readRawSlice(buffer: Buffer, length: number, position: number): Promise<void> {
    await readExact(this.handle, buffer, length, position);
  }

  /** Reads and decompresses an entry completely into memory, verifying its CRC32. */
  async readEntryBuffer(entry: ZipEntry, signal?: AbortSignal): Promise<Buffer> {
    throwIfAborted(signal);
    const { offset, length } = await this.getRawDataLocation(entry);

    let result: Buffer;
    if (entry.compressionMethod === METHOD_STORE) {
      result = Buffer.allocUnsafe(length);
      if (length > 0) await readExact(this.handle, result, length, offset);
      throwIfAborted(signal);
    } else if (entry.compressionMethod === METHOD_DEFLATE) {
      if (entry.uncompressedSize <= 4 * 1024 * 1024) {
        const raw = Buffer.allocUnsafe(length);
        if (length > 0) await readExact(this.handle, raw, length, offset);
        throwIfAborted(signal);
        result = await inflateRawAsync(raw);
        throwIfAborted(signal);
      } else {
        // Stream-inflate large entries directly into one exact-sized buffer to avoid keeping both compressed and
        // intermediate decompressed chunks alive in memory simultaneously.
        result = Buffer.allocUnsafe(entry.uncompressedSize);
        let written = 0;
        const handle = this.handle;
        let remaining = length;
        let readPos = offset;
        const source = new Readable({
          async read() {
            try {
              if (signal?.aborted) {
                this.destroy(new Error('Aborted'));
                return;
              }
              if (remaining <= 0) {
                this.push(null);
                return;
              }
              const toRead = Math.min(COPY_CHUNK_BYTES, remaining);
              const chunk = Buffer.allocUnsafe(toRead);
              await readExact(handle, chunk, toRead, readPos);
              readPos += toRead;
              remaining -= toRead;
              this.push(chunk);
            } catch (err) {
              this.destroy(err instanceof Error ? err : new Error(String(err)));
            }
          },
        });
        const inflate = createInflateRaw();
        source.on('error', (err) => inflate.destroy(err));
        source.pipe(inflate);
        try {
          for await (const rawChunk of inflate) {
            throwIfAborted(signal);
            const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
            if (written + chunk.byteLength > result.byteLength) {
              throw new Error(
                `ZIP entry "${entry.name}" exceeded declared uncompressed size ${entry.uncompressedSize}`,
              );
            }
            chunk.copy(result, written);
            written += chunk.byteLength;
          }
        } finally {
          source.destroy();
          inflate.destroy();
        }
        if (written !== entry.uncompressedSize) {
          throw new Error(
            `Size mismatch for ZIP entry "${entry.name}": expected ${entry.uncompressedSize}, got ${written}`,
          );
        }
      }
    } else {
      throw new Error(`Unsupported ZIP compression method ${entry.compressionMethod} for "${entry.name}"`);
    }

    if (result.byteLength !== entry.uncompressedSize) {
      throw new Error(
        `Size mismatch for ZIP entry "${entry.name}": expected ${entry.uncompressedSize}, got ${result.byteLength}`,
      );
    }
    const actualCrc = crc32(result);
    if (actualCrc !== entry.crc32) {
      throw new Error(
        `CRC32 mismatch for ZIP entry "${entry.name}": expected ${entry.crc32.toString(16)}, got ${actualCrc.toString(16)}`,
      );
    }
    return result;
  }

  /** Extracts an entry directly to `destPath` using bounded streaming memory and verifies CRC32. */
  async extractEntryToFile(entry: ZipEntry, destPath: string, signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    const { offset, length } = await this.getRawDataLocation(entry);
    const out = await open(destPath, 'w');
    let outPos = 0;
    let runningCrc = 0;
    try {
      if (entry.compressionMethod === METHOD_STORE) {
        const buf = Buffer.allocUnsafe(Math.min(COPY_CHUNK_BYTES, Math.max(1, length)));
        let remaining = length;
        let readPos = offset;
        while (remaining > 0) {
          throwIfAborted(signal);
          const toRead = Math.min(buf.byteLength, remaining);
          await readExact(this.handle, buf, toRead, readPos);
          const slice = buf.subarray(0, toRead);
          runningCrc = crc32(slice, runningCrc);
          await writeAll(out, buf, toRead, outPos);
          readPos += toRead;
          outPos += toRead;
          remaining -= toRead;
        }
      } else if (entry.compressionMethod === METHOD_DEFLATE) {
        const handle = this.handle;
        let remaining = length;
        let readPos = offset;
        const source = new Readable({
          async read() {
            try {
              if (signal?.aborted) {
                this.destroy(new Error('Aborted'));
                return;
              }
              if (remaining <= 0) {
                this.push(null);
                return;
              }
              const toRead = Math.min(COPY_CHUNK_BYTES, remaining);
              const chunk = Buffer.allocUnsafe(toRead);
              await readExact(handle, chunk, toRead, readPos);
              readPos += toRead;
              remaining -= toRead;
              this.push(chunk);
            } catch (err) {
              this.destroy(err instanceof Error ? err : new Error(String(err)));
            }
          },
        });
        const inflate = createInflateRaw();
        source.on('error', (err) => inflate.destroy(err));
        source.pipe(inflate);
        try {
          for await (const rawChunk of inflate) {
            throwIfAborted(signal);
            const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
            runningCrc = crc32(chunk, runningCrc);
            await writeAll(out, chunk, chunk.byteLength, outPos);
            outPos += chunk.byteLength;
          }
        } finally {
          source.destroy();
          inflate.destroy();
        }
      } else {
        throw new Error(`Unsupported ZIP compression method ${entry.compressionMethod} for "${entry.name}"`);
      }

      if (outPos !== entry.uncompressedSize) {
        throw new Error(
          `Size mismatch for ZIP entry "${entry.name}": expected ${entry.uncompressedSize}, got ${outPos}`,
        );
      }
      if (runningCrc !== entry.crc32) {
        throw new Error(`CRC32 mismatch for ZIP entry "${entry.name}"`);
      }
    } finally {
      await out.close().catch(() => {});
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.handle.close();
  }
}

interface WrittenEntry {
  nameBytes: Buffer;
  flags: number;
  compressionMethod: number;
  dosTime: number;
  dosDate: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  externalAttributes: number;
  localHeaderOffset: number;
}

/**
 * Streaming ZIP writer supporting raw-copying already-compressed entries from another `ZipReader`
 * as well as writing uncompressed `STORE` streams with zero temporary files via local-header seek-back.
 */
export class ZipWriter {
  private readonly handle: FileHandle;
  private readonly entries: WrittenEntry[] = [];
  private readonly copyBuffer = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
  private offset = 0;
  private finished = false;
  private closed = false;

  private constructor(handle: FileHandle) {
    this.handle = handle;
  }

  static async create(filePath: string): Promise<ZipWriter> {
    const handle = await open(filePath, 'w');
    return new ZipWriter(handle);
  }

  private async writeLocalHeader(
    nameBytes: Buffer,
    flags: number,
    compressionMethod: number,
    dosTime: number,
    dosDate: number,
    entryCrc: number,
    compressedSize: number,
    uncompressedSize: number,
  ): Promise<number> {
    const headerOffset = this.offset;
    const needsZip64 = compressedSize >= MAX_UINT32 || uncompressedSize >= MAX_UINT32;
    const extraLen = needsZip64 ? 20 : 0;
    const header = Buffer.allocUnsafe(30 + nameBytes.byteLength + extraLen);

    header.writeUInt32LE(SIG_LFH, 0);
    header.writeUInt16LE(needsZip64 ? 45 : 20, 4);
    header.writeUInt16LE(flags, 6);
    header.writeUInt16LE(compressionMethod, 8);
    header.writeUInt16LE(dosTime, 10);
    header.writeUInt16LE(dosDate, 12);
    header.writeUInt32LE(entryCrc >>> 0, 14);
    header.writeUInt32LE(needsZip64 ? MAX_UINT32 : compressedSize, 18);
    header.writeUInt32LE(needsZip64 ? MAX_UINT32 : uncompressedSize, 22);
    header.writeUInt16LE(nameBytes.byteLength, 26);
    header.writeUInt16LE(extraLen, 28);
    nameBytes.copy(header, 30);

    if (needsZip64) {
      const extraPos = 30 + nameBytes.byteLength;
      header.writeUInt16LE(0x0001, extraPos);
      header.writeUInt16LE(16, extraPos + 2);
      header.writeBigUInt64LE(BigInt(uncompressedSize), extraPos + 4);
      header.writeBigUInt64LE(BigInt(compressedSize), extraPos + 12);
    }

    await writeAll(this.handle, header, header.byteLength, this.offset);
    this.offset += header.byteLength;
    return headerOffset;
  }

  /** Copies an entry's compressed bytes verbatim from `source` with zero decompression or re-compression. */
  async copyRawEntry(source: ZipReader, entry: ZipEntry, name = entry.name, signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    const { offset: srcOffset, length } = await source.getRawDataLocation(entry);
    const nameBytes = Buffer.from(normalizeZipPath(name), 'utf8');
    // Clear data-descriptor flag because we write exact CRC/sizes directly into the local file header.
    const flags = (entry.flags & ~FLAG_DATA_DESCRIPTOR) | FLAG_UTF8;
    const localHeaderOffset = await this.writeLocalHeader(
      nameBytes,
      flags,
      entry.compressionMethod,
      entry.dosTime,
      entry.dosDate,
      entry.crc32,
      entry.compressedSize,
      entry.uncompressedSize,
    );

    let remaining = length;
    let readPos = srcOffset;
    while (remaining > 0) {
      throwIfAborted(signal);
      const toCopy = Math.min(this.copyBuffer.byteLength, remaining);
      await source.readRawSlice(this.copyBuffer, toCopy, readPos);
      await writeAll(this.handle, this.copyBuffer, toCopy, this.offset);
      readPos += toCopy;
      this.offset += toCopy;
      remaining -= toCopy;
    }

    this.entries.push({
      nameBytes,
      flags,
      compressionMethod: entry.compressionMethod,
      dosTime: entry.dosTime,
      dosDate: entry.dosDate,
      crc32: entry.crc32,
      compressedSize: entry.compressedSize,
      uncompressedSize: entry.uncompressedSize,
      externalAttributes: entry.externalAttributes,
      localHeaderOffset,
    });
  }

  /** Adds a buffer entry, optionally DEFLATE-compressed (useful for small metadata files). */
  async addBuffer(
    name: string,
    data: Buffer,
    options?: { compress?: boolean; externalAttributes?: number },
    signal?: AbortSignal,
  ): Promise<void> {
    throwIfAborted(signal);
    const nameBytes = Buffer.from(normalizeZipPath(name), 'utf8');
    const entryCrc = crc32(data);
    let payload = data;
    let method = METHOD_STORE;
    if (options?.compress && data.byteLength > 0) {
      const deflated = await deflateRawAsync(data);
      if (deflated.byteLength < data.byteLength) {
        payload = deflated;
        method = METHOD_DEFLATE;
      }
    }
    const localHeaderOffset = await this.writeLocalHeader(
      nameBytes,
      FLAG_UTF8,
      method,
      0,
      0x0021, // 1980-01-01
      entryCrc,
      payload.byteLength,
      data.byteLength,
    );
    if (payload.byteLength > 0) {
      await writeAll(this.handle, payload, payload.byteLength, this.offset);
      this.offset += payload.byteLength;
    }
    this.entries.push({
      nameBytes,
      flags: FLAG_UTF8,
      compressionMethod: method,
      dosTime: 0,
      dosDate: 0x0021,
      crc32: entryCrc,
      compressedSize: payload.byteLength,
      uncompressedSize: data.byteLength,
      externalAttributes: options?.externalAttributes ?? 0,
      localHeaderOffset,
    });
  }

  /**
   * Streams chunks directly into the archive as a `STORE` (uncompressed) entry, computing CRC32 on the fly and
   * patching the local file header once the stream finishes. Avoids temporary files and full-file output buffers.
   */
  async addStreamStored(
    name: string,
    chunks: AsyncIterable<Buffer>,
    options?: { externalAttributes?: number; onBytes?: (written: number) => void },
    signal?: AbortSignal,
  ): Promise<{ size: number; crc32: number }> {
    throwIfAborted(signal);
    const nameBytes = Buffer.from(normalizeZipPath(name), 'utf8');
    const lfhOffset = this.offset;
    const header = Buffer.allocUnsafe(30 + nameBytes.byteLength);
    header.writeUInt32LE(SIG_LFH, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(FLAG_UTF8, 6);
    header.writeUInt16LE(METHOD_STORE, 8);
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(0x0021, 12);
    header.writeUInt32LE(0, 14); // crc32 placeholder
    header.writeUInt32LE(0, 18); // compressedSize placeholder
    header.writeUInt32LE(0, 22); // uncompressedSize placeholder
    header.writeUInt16LE(nameBytes.byteLength, 26);
    header.writeUInt16LE(0, 28);
    nameBytes.copy(header, 30);

    await writeAll(this.handle, header, header.byteLength, this.offset);
    this.offset += header.byteLength;

    let size = 0;
    let runningCrc = 0;
    for await (const chunk of chunks) {
      throwIfAborted(signal);
      if (chunk.byteLength === 0) continue;
      runningCrc = crc32(chunk, runningCrc);
      await writeAll(this.handle, chunk, chunk.byteLength, this.offset);
      this.offset += chunk.byteLength;
      size += chunk.byteLength;
      options?.onBytes?.(size);
      if (size >= MAX_UINT32) {
        throw new Error(`Streamed ZIP entry "${name}" exceeds 4 GiB limit`);
      }
    }

    // Patch CRC32, compressedSize, and uncompressedSize into the local file header at offset +14.
    const patch = Buffer.allocUnsafe(12);
    patch.writeUInt32LE(runningCrc >>> 0, 0);
    patch.writeUInt32LE(size, 4);
    patch.writeUInt32LE(size, 8);
    await writeAll(this.handle, patch, 12, lfhOffset + 14);

    this.entries.push({
      nameBytes,
      flags: FLAG_UTF8,
      compressionMethod: METHOD_STORE,
      dosTime: 0,
      dosDate: 0x0021,
      crc32: runningCrc >>> 0,
      compressedSize: size,
      uncompressedSize: size,
      externalAttributes: options?.externalAttributes ?? 0,
      localHeaderOffset: lfhOffset,
    });

    return { size, crc32: runningCrc >>> 0 };
  }

  /** Finalizes the Central Directory and EOCD records and closes the output file. */
  async finish(): Promise<void> {
    if (this.finished) return;
    this.finished = true;

    const cdStartOffset = this.offset;
    const chunks: Buffer[] = [];
    let cdSize = 0;

    for (const entry of this.entries) {
      const needUncomp64 = entry.uncompressedSize >= MAX_UINT32;
      const needComp64 = entry.compressedSize >= MAX_UINT32;
      const needOffset64 = entry.localHeaderOffset >= MAX_UINT32;
      const extraDataLen = (needUncomp64 ? 8 : 0) + (needComp64 ? 8 : 0) + (needOffset64 ? 8 : 0);
      const extraLen = extraDataLen > 0 ? 4 + extraDataLen : 0;

      const cdh = Buffer.allocUnsafe(46 + entry.nameBytes.byteLength + extraLen);
      cdh.writeUInt32LE(SIG_CDH, 0);
      cdh.writeUInt16LE(45, 4); // version made by
      cdh.writeUInt16LE(extraLen > 0 ? 45 : 20, 6);
      cdh.writeUInt16LE(entry.flags, 8);
      cdh.writeUInt16LE(entry.compressionMethod, 10);
      cdh.writeUInt16LE(entry.dosTime, 12);
      cdh.writeUInt16LE(entry.dosDate, 14);
      cdh.writeUInt32LE(entry.crc32 >>> 0, 16);
      cdh.writeUInt32LE(needComp64 ? MAX_UINT32 : entry.compressedSize, 20);
      cdh.writeUInt32LE(needUncomp64 ? MAX_UINT32 : entry.uncompressedSize, 24);
      cdh.writeUInt16LE(entry.nameBytes.byteLength, 28);
      cdh.writeUInt16LE(extraLen, 30);
      cdh.writeUInt16LE(0, 32); // comment len
      cdh.writeUInt16LE(0, 34); // disk start
      cdh.writeUInt16LE(0, 36); // internal attrs
      cdh.writeUInt32LE(entry.externalAttributes >>> 0, 38);
      cdh.writeUInt32LE(needOffset64 ? MAX_UINT32 : entry.localHeaderOffset, 42);
      entry.nameBytes.copy(cdh, 46);

      if (extraLen > 0) {
        let p = 46 + entry.nameBytes.byteLength;
        cdh.writeUInt16LE(0x0001, p);
        cdh.writeUInt16LE(extraDataLen, p + 2);
        p += 4;
        if (needUncomp64) {
          cdh.writeBigUInt64LE(BigInt(entry.uncompressedSize), p);
          p += 8;
        }
        if (needComp64) {
          cdh.writeBigUInt64LE(BigInt(entry.compressedSize), p);
          p += 8;
        }
        if (needOffset64) {
          cdh.writeBigUInt64LE(BigInt(entry.localHeaderOffset), p);
        }
      }

      chunks.push(cdh);
      cdSize += cdh.byteLength;
    }

    const cdBuffer = Buffer.concat(chunks, cdSize);
    if (cdBuffer.byteLength > 0) {
      await writeAll(this.handle, cdBuffer, cdBuffer.byteLength, this.offset);
      this.offset += cdBuffer.byteLength;
    }

    const totalEntries = this.entries.length;
    const needZip64Eocd = totalEntries >= MAX_UINT16 || cdSize >= MAX_UINT32 || cdStartOffset >= MAX_UINT32;

    if (needZip64Eocd) {
      const zip64EocdOffset = this.offset;
      const z64 = Buffer.allocUnsafe(56);
      z64.writeUInt32LE(SIG_ZIP64_EOCD, 0);
      z64.writeBigUInt64LE(44n, 4);
      z64.writeUInt16LE(45, 12);
      z64.writeUInt16LE(45, 14);
      z64.writeUInt32LE(0, 16);
      z64.writeUInt32LE(0, 20);
      z64.writeBigUInt64LE(BigInt(totalEntries), 24);
      z64.writeBigUInt64LE(BigInt(totalEntries), 32);
      z64.writeBigUInt64LE(BigInt(cdSize), 40);
      z64.writeBigUInt64LE(BigInt(cdStartOffset), 48);
      await writeAll(this.handle, z64, z64.byteLength, this.offset);
      this.offset += z64.byteLength;

      const loc = Buffer.allocUnsafe(20);
      loc.writeUInt32LE(SIG_ZIP64_LOCATOR, 0);
      loc.writeUInt32LE(0, 4);
      loc.writeBigUInt64LE(BigInt(zip64EocdOffset), 8);
      loc.writeUInt32LE(1, 16);
      await writeAll(this.handle, loc, loc.byteLength, this.offset);
      this.offset += loc.byteLength;
    }

    const eocd = Buffer.allocUnsafe(22);
    eocd.writeUInt32LE(SIG_EOCD, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(Math.min(totalEntries, MAX_UINT16), 8);
    eocd.writeUInt16LE(Math.min(totalEntries, MAX_UINT16), 10);
    eocd.writeUInt32LE(Math.min(cdSize, MAX_UINT32), 12);
    eocd.writeUInt32LE(Math.min(cdStartOffset, MAX_UINT32), 16);
    eocd.writeUInt16LE(0, 20);
    await writeAll(this.handle, eocd, eocd.byteLength, this.offset);
    this.offset += eocd.byteLength;

    await this.close();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.handle.close();
  }
}
