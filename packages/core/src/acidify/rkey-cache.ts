/**
 * Caches NTv2 media `rkey` URL templates keyed by `(mediaKind, appId, storeId)` (which uniquely identifies the chat
 * scene, media type, and storage bucket) so subsequent downloads in the same bucket synthesize CDN URLs directly
 * without issuing an OIDB `RichMediaDownload` round-trip for every file.
 */

export type RKeyMediaKind = 'image' | 'video-thumb' | 'video' | 'record';

/** Conservative TTL under the server's typical 30–60 minute `rkey` lifetime; expired keys also refresh on CDN error. */
const defaultRKeyTtlMs = 25 * 60 * 1000;

const base64UrlPattern = /^[\w-]+$/;
const fileIdParamPattern = /([?&]fileid=)([^&#]*)/g;
const rkeyParamPattern = /[?&]rkey=[^&#]+/;

interface DecodedNtFileId {
  appId: number;
  storeId: number;
}

interface CachedTemplate {
  prefix: string;
  suffix: string;
  rkey: string;
  expiresAt: number;
}

/** Whether a remote URL carries a non-empty `rkey` query parameter (and can therefore fail due to an expired key). */
export function hasRKeyParam(url: string): boolean {
  return /^https?:\/\//.test(url) && rkeyParamPattern.test(url);
}

/**
 * Reads a protobuf varint starting at `offset` (up to 10 bytes per the protobuf wire spec).
 * `value` is `null` when the varint exceeds 53 bits, while `next` still advances past the field for skipping.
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

/**
 * Decodes `storeId` (field 3) and `appId` (field 4) from an NTv2 base64url protobuf `FileId`.
 * Returns `null` for legacy URLs, local IDs, or unrecognized payloads.
 */
export function parseNtFileId(fileId: string): DecodedNtFileId | null {
  if (!fileId || !base64UrlPattern.test(fileId)) return null;
  const bytes = Buffer.from(fileId, 'base64url');
  if (bytes.length === 0) return null;

  let offset = 0;
  let storeId = 0;
  let appId = 0;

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
        if (fieldNumber === 3) {
          if (val.value === null) return null;
          storeId = val.value;
        } else if (fieldNumber === 4) {
          if (val.value === null) return null;
          appId = val.value;
        }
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

  return appId > 0 ? { appId, storeId } : null;
}

/**
 * Splits a server-issued download URL around its exact `fileid=<value>` parameter so another `fileId` in the same
 * `(kind, appId, storeId)` bucket can be substituted verbatim without altering `rkey` percent-encoding or param order.
 */
function extractTemplate(url: string, fileId: string, appId: number, expiresAt: number): CachedTemplate | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;

  const rkey = parsed.searchParams.get('rkey');
  if (!rkey) return null;

  const urlAppId = parsed.searchParams.get('appid');
  if (urlAppId !== null && urlAppId !== String(appId)) return null;

  const hashIndex = url.indexOf('#');
  const head = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
  fileIdParamPattern.lastIndex = 0;

  let valueStart = -1;
  let valueEnd = -1;
  let matches = 0;
  for (const match of head.matchAll(fileIdParamPattern)) {
    matches += 1;
    if (matches > 1) return null;
    const rawValue = match[2] ?? '';
    let decodedValue = rawValue;
    if (rawValue !== fileId) {
      try {
        decodedValue = decodeURIComponent(rawValue);
      } catch {
        return null;
      }
    }
    if (decodedValue !== fileId) return null;
    valueStart = (match.index ?? 0) + (match[1]?.length ?? 0);
    valueEnd = valueStart + rawValue.length;
  }

  if (matches !== 1 || valueStart < 0) return null;
  return {
    prefix: url.slice(0, valueStart),
    suffix: url.slice(valueEnd),
    rkey,
    expiresAt,
  };
}

export class MediaRKeyCache {
  private readonly ttlMs: number;
  private readonly entries = new Map<string, CachedTemplate>();
  /** Coalesces concurrent cold-start OIDB fetches in the same `(kind, appId, storeId)` bucket. */
  private readonly inFlight = new Map<string, Promise<CachedTemplate | null>>();
  /** Coalesces concurrent `refresh: true` fetches triggered when an `rkey` expires mid-scroll. */
  private readonly refreshing = new Map<string, Promise<CachedTemplate | null>>();
  /** Monotonic generation incremented on `clear()` so pre-disconnect responses never repopulate the cache. */
  private generation = 0;

  constructor(ttlMs = defaultRKeyTtlMs) {
    this.ttlMs = ttlMs;
  }

  /** Resolves a download URL, reusing a cached `rkey` template for `(kind, appId, storeId)` when valid. */
  async resolve(
    kind: RKeyMediaKind,
    fileId: string,
    fetchUrl: () => Promise<string>,
    options?: { refresh?: boolean },
  ): Promise<string> {
    const meta = parseNtFileId(fileId);
    if (!meta) return fetchUrl();

    const bucket = `${kind}:${meta.appId}:${meta.storeId}`;
    const refresh = options?.refresh ?? false;

    if (!refresh) {
      const cached = this.entries.get(bucket);
      if (cached) {
        if (cached.expiresAt > Date.now()) return `${cached.prefix}${fileId}${cached.suffix}`;
        this.entries.delete(bucket);
      }

      const pending = this.inFlight.get(bucket) ?? this.refreshing.get(bucket);
      if (pending) {
        const learned = await pending;
        if (learned && learned.expiresAt > Date.now()) {
          return `${learned.prefix}${fileId}${learned.suffix}`;
        }
        return fetchUrl();
      }
    } else {
      const previousRKey = this.entries.get(bucket)?.rkey;
      const pendingRefresh = this.refreshing.get(bucket);
      if (pendingRefresh) {
        const learned = await pendingRefresh;
        if (learned && learned.expiresAt > Date.now() && (!previousRKey || learned.rkey !== previousRKey)) {
          return `${learned.prefix}${fileId}${learned.suffix}`;
        }
        return fetchUrl();
      }
      this.entries.delete(bucket);
    }

    const gen = this.generation;
    const { promise: waiter, resolve: resolveWaiter } = Promise.withResolvers<CachedTemplate | null>();
    const map = refresh ? this.refreshing : this.inFlight;
    map.set(bucket, waiter);

    try {
      const url = await fetchUrl();
      const template = extractTemplate(url, fileId, meta.appId, Date.now() + this.ttlMs);
      if (template && this.generation === gen) {
        this.entries.set(bucket, template);
        resolveWaiter(template);
      } else {
        resolveWaiter(null);
      }
      return url;
    } catch (error) {
      resolveWaiter(null);
      throw error;
    } finally {
      if (map.get(bucket) === waiter) map.delete(bucket);
    }
  }

  /** Drops all cached templates and invalidates in-flight learns (e.g. on disconnect, logout, or account switch). */
  clear() {
    this.generation += 1;
    this.entries.clear();
    this.inFlight.clear();
    this.refreshing.clear();
  }
}
