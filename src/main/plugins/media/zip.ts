import { promisify } from 'node:util';
import { inflateRaw } from 'node:zlib';

const inflateRawAsync = promisify(inflateRaw);

const eocdSignature = 0x06054b50;
const centralDirSignature = 0x02014b50;
const localHeaderSignature = 0x04034b50;

const methodStored = 0;
const methodDeflate = 8;

const defaultMaxEntries = 128;
const defaultMaxEntryBytes = 16 * 1024 * 1024;
const defaultMaxTotalBytes = 32 * 1024 * 1024;

export interface ExtractZipOptions {
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

export interface ZipEntry {
  /** Normalized POSIX-style relative path inside the archive. */
  path: string;
  data: Uint8Array;
}

/** Normalizes and validates an archive path; returns undefined for directories, metadata junk, or unsafe paths. */
function normalizeEntryPath(raw: string): string | undefined {
  if (!raw || raw.endsWith('/')) return undefined;
  const normalized = raw.replace(/\\/g, '/');
  if (normalized.startsWith('/')) return undefined;
  const segments = normalized.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.startsWith('.'))) {
    return undefined;
  }
  if (segments[0] === '__MACOSX') return undefined;
  return segments.join('/');
}

function findEocd(buffer: Buffer): number {
  const minOffset = Math.max(0, buffer.byteLength - 65_557);
  for (let offset = buffer.byteLength - 22; offset >= minOffset; offset--) {
    if (buffer.readUInt32LE(offset) === eocdSignature) {
      const commentLen = buffer.readUInt16LE(offset + 20);
      if (offset + 22 + commentLen === buffer.byteLength) return offset;
    }
  }
  return -1;
}

/**
 * Extracts regular files from a ZIP buffer using Node's built-in zlib. Supports stored and deflate entries and
 * skips directories, hidden files, and unsafe paths.
 */
export async function extractZip(bytes: Uint8Array, options?: ExtractZipOptions): Promise<ZipEntry[]> {
  const maxEntries = options?.maxEntries ?? defaultMaxEntries;
  const maxEntryBytes = options?.maxEntryBytes ?? defaultMaxEntryBytes;
  const maxTotalBytes = options?.maxTotalBytes ?? defaultMaxTotalBytes;
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buffer.byteLength < 22) throw new Error('Invalid ZIP archive: too short');

  const eocd = findEocd(buffer);
  if (eocd === -1) throw new Error('Invalid ZIP archive: missing end of central directory');

  const entryCount = buffer.readUInt16LE(eocd + 10);
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (entryCount > maxEntries) throw new Error(`ZIP archive has too many entries (${entryCount})`);
  if (cdOffset + cdSize > eocd) throw new Error('Invalid ZIP archive: central directory out of bounds');

  const entries: ZipEntry[] = [];
  let totalUncompressed = 0;
  let cursor = cdOffset;

  for (let index = 0; index < entryCount; index++) {
    if (cursor + 46 > cdOffset + cdSize) throw new Error('Invalid ZIP archive: truncated central directory');
    if (buffer.readUInt32LE(cursor) !== centralDirSignature) {
      throw new Error('Invalid ZIP archive: bad central directory signature');
    }

    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    cursor = nameEnd + extraLen + commentLen;
    if (cursor > cdOffset + cdSize) throw new Error('Invalid ZIP archive: entry header out of bounds');

    const rawName = buffer.toString('utf8', nameStart, nameEnd);
    const safePath = normalizeEntryPath(rawName);
    if (!safePath) continue;

    if (uncompressedSize > maxEntryBytes) throw new Error(`ZIP entry too large: ${safePath}`);

    if (localHeaderOffset + 30 > cdOffset) throw new Error('Invalid ZIP archive: local header out of bounds');
    if (buffer.readUInt32LE(localHeaderOffset) !== localHeaderSignature) {
      throw new Error('Invalid ZIP archive: bad local header signature');
    }

    const lhNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > cdOffset) throw new Error('Invalid ZIP archive: entry data out of bounds');

    const compressed = buffer.subarray(dataStart, dataEnd);
    let data: Uint8Array;
    if (method === methodStored) {
      data = new Uint8Array(compressed);
    } else if (method === methodDeflate) {
      const inflated = await inflateRawAsync(compressed, { maxOutputLength: maxEntryBytes });
      data = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${safePath}`);
    }

    totalUncompressed += data.byteLength;
    if (totalUncompressed > maxTotalBytes) throw new Error('ZIP archive exceeds maximum uncompressed size');

    entries.push({ path: safePath, data });
  }

  return entries;
}
