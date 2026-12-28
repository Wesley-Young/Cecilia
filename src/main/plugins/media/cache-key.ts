import { createHash } from 'node:crypto';

const base64UrlPattern = /^[\w-]+$/;

/**
 * Reads a protobuf varint starting at `offset` (up to 10 bytes per the protobuf wire spec).
 * Returns `null` on truncation or malformed input; `value` is `null` if it exceeds 53 bits.
 */
function readVarint(bytes: Uint8Array, offset: number): { value: number | null; next: number } | null {
  let value = 0;
  let multiplier = 1;
  let overflow = false;
  let pos = offset;
  while (pos < bytes.length && pos - offset < 10) {
    const byte = bytes[pos];
    if (byte === undefined) return null;
    pos += 1;
    if (!overflow) {
      const nextValue = value + (byte & 0x7f) * multiplier;
      if (Number.isSafeInteger(nextValue)) {
        value = nextValue;
        multiplier *= 128;
      } else {
        overflow = true;
      }
    }
    if ((byte & 0x80) === 0) return { value: overflow ? null : value, next: pos };
  }
  return null;
}

/** Per-`fileId` SHA-256 fallback key (64 hex chars), isolated from 40-hex content SHA-1 keys. */
export function fileIdFallbackKey(fileId: string): string {
  return createHash('sha256').update(fileId).digest('hex');
}

/**
 * Extracts the 20-byte content SHA-1 (field 2, wire type 2) from an NTv2 base64url protobuf `fileId`.
 * Returns `null` for non-NTv2 IDs (e.g. mock IDs, legacy URLs, synthetic import IDs) or malformed payloads.
 */
export function extractNtFileSha1(fileId: string): string | null {
  if (!fileId || !base64UrlPattern.test(fileId)) return null;
  const bytes = Buffer.from(fileId, 'base64url');
  if (bytes.length < 22) return null;

  // Fast path: field 2 (tag 0x12) with 20-byte length prefix at offset 0.
  if (bytes[0] === 0x12 && bytes[1] === 20 && bytes.length >= 22) {
    return bytes.toString('hex', 2, 22);
  }

  let offset = 0;
  while (offset < bytes.length) {
    const tag = readVarint(bytes, offset);
    if (!tag || tag.value === null) return null;
    offset = tag.next;
    const fieldNumber = Math.floor(tag.value / 8);
    const wireType = tag.value & 7;
    if (fieldNumber <= 0) return null;

    switch (wireType) {
      case 0: {
        const val = readVarint(bytes, offset);
        if (!val) return null;
        offset = val.next;
        break;
      }
      case 1: {
        if (offset + 8 > bytes.length) return null;
        offset += 8;
        break;
      }
      case 2: {
        const len = readVarint(bytes, offset);
        if (!len || len.value === null || len.next + len.value > bytes.length) return null;
        if (fieldNumber === 2 && len.value === 20) {
          return bytes.toString('hex', len.next, len.next + 20);
        }
        offset = len.next + len.value;
        break;
      }
      case 5: {
        if (offset + 4 > bytes.length) return null;
        offset += 4;
        break;
      }
      default:
        return null;
    }
  }

  return null;
}

/**
 * Resolves the preferred disk cache key for an NTv2 media `fileId`:
 * - 40-hex content SHA-1 when `fileId` carries a 20-byte field-2 SHA-1 (shared across duplicate sends/forwards)
 * - 64-hex `SHA-256(fileId)` otherwise
 */
export function ntFileCacheKey(fileId: string): string {
  return extractNtFileSha1(fileId) ?? fileIdFallbackKey(fileId);
}
