// Wire protocol for Cecilia Core RPC over multiplexed HTTP/2 streams.
// Unary calls use CBOR request/response bodies; subscriptions use length-prefixed CBOR frames on a long-lived
// HTTP/2 stream so binary payloads (`Uint8Array`) transfer without base64 expansion and every stream gets independent
// HTTP/2 flow control.

import { decodeCbor, encodeCbor } from './cbor.ts';

/**
 * Monotonic protocol version for Cecilia's HTTP/2 Core RPC + Daemon Control Plane.
 * Increment ONLY on breaking changes to RPC procedures, control routes, or wire framing.
 */
export const h2ProtocolVersion = 10;
export const h2ProtocolHeader = 'x-cecilia-protocol';
export const h2AppVersionHeader = 'x-cecilia-version';

export const h2CoreCallPath = '/api/core/call';
export const h2CoreSubscribePath = '/api/core/subscribe';
export const h2CoreHealthPath = '/api/core/health';

export const h2CborContentType = 'application/cbor';
export const h2StreamContentType = 'application/vnd.cecilia.stream+cbor';

/** Maximum payload size accepted in a single unary RPC request/response or stream frame (64 MiB). */
export const maxH2FrameBytes = 64 * 1024 * 1024;

export interface H2HealthResponse {
  ok: true;
  protocolVersion: number;
  appVersion: string;
}

export interface H2IncompatiblePayload {
  error: 'INCOMPATIBLE_PROTOCOL';
  message: string;
  serverProtocol: number;
  clientProtocol: number | null;
  serverVersion: string;
}

export function parseProtocolHeader(raw: string | string[] | undefined): number | null {
  if (typeof raw !== 'string') return null;
  if (!/^\d+$/.test(raw.trim())) return null;
  const parsed = Number(raw.trim());
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function formatProtocolMismatchMessage(
  serverProtocol: number,
  clientProtocol: number | null,
  serverVersion?: string,
): string {
  const versionTag = serverVersion ? `（v${serverVersion}）` : '';
  if (clientProtocol === null) {
    return `客户端未声明协议版本，请更新 Cecilia（服务端协议 v${serverProtocol}）`;
  }
  if (serverProtocol < clientProtocol) {
    return `远端服务版本过旧${versionTag}，请升级服务端`;
  }
  if (serverProtocol > clientProtocol) {
    return `当前客户端版本过旧，请更新 Cecilia${serverVersion ? `（服务端 v${serverVersion}）` : ''}`;
  }
  return '客户端与远端服务协议版本不兼容';
}

export interface H2CallRequest {
  type: 'query' | 'mutation';
  path: string;
  input: unknown;
}

export type H2CallResponse = { ok: true; data: unknown } | { ok: false; error: unknown };

export interface H2ResumeCursor {
  epoch: string;
  lastSeq: number;
}

export interface H2SubscribeRequest {
  path: string;
  input: unknown;
  /** Optional resume cursor for buffered event streams (`updates`). */
  resume?: H2ResumeCursor | undefined;
}

export type H2StreamFrame =
  /** Initial handshake for a resumable stream; confirms either clean start or seamless resume at `seq`. */
  | { kind: 'ready'; epoch: string; seq: number }
  /** Sent instead of `ready` when the client's resume cursor is no longer replayable and caches must resync. */
  | { kind: 'reset'; epoch: string; seq: number }
  /** One yielded item from the subscription (`seq` is present on resumable streams). */
  | { kind: 'data'; seq?: number | undefined; data: unknown }
  /** Periodic lightweight heartbeat keeping idle streams alive through reverse proxies. */
  | { kind: 'ping' }
  /** The subscription completed normally. */
  | { kind: 'stopped' }
  /** The subscription failed with a tRPC error shape. */
  | { kind: 'error'; error: unknown };

/** Wraps a CBOR-encoded frame with a 4-byte big-endian length prefix. */
export function encodeStreamFrame(frame: H2StreamFrame): Uint8Array {
  const payload = encodeCbor(frame);
  if (payload.byteLength > maxH2FrameBytes) {
    throw new RangeError(`Stream frame exceeds limit (${payload.byteLength} bytes)`);
  }
  const framed = new Uint8Array(4 + payload.byteLength);
  new DataView(framed.buffer, framed.byteOffset, 4).setUint32(0, payload.byteLength, false);
  framed.set(payload, 4);
  return framed;
}

/** Incremental decoder for `[uint32be length][CBOR payload]` frames arriving in arbitrary HTTP/2 chunks. */
export class StreamFrameDecoder {
  private readonly maxBytes: number;
  private readonly chunks: Uint8Array[] = [];
  private buffered = 0;

  constructor(maxBytes = maxH2FrameBytes) {
    this.maxBytes = maxBytes;
  }

  push(chunk: Uint8Array): H2StreamFrame[] {
    if (chunk.byteLength > 0) {
      this.chunks.push(chunk);
      this.buffered += chunk.byteLength;
    }
    const frames: H2StreamFrame[] = [];
    while (this.buffered >= 4) {
      const length = this.peekUint32();
      if (length > this.maxBytes) {
        throw new RangeError(`Incoming stream frame exceeds limit (${length} bytes)`);
      }
      if (this.buffered < 4 + length) break;
      const payload = this.consume(4, length);
      frames.push(decodeCbor(payload) as H2StreamFrame);
    }
    return frames;
  }

  get hasPendingBytes(): boolean {
    return this.buffered > 0;
  }

  private peekUint32(): number {
    const header = new Uint8Array(4);
    let copied = 0;
    for (const chunk of this.chunks) {
      const take = Math.min(4 - copied, chunk.byteLength);
      header.set(chunk.subarray(0, take), copied);
      copied += take;
      if (copied === 4) break;
    }
    return new DataView(header.buffer).getUint32(0, false);
  }

  private consume(skip: number, length: number): Uint8Array {
    this.discard(skip);
    const out = new Uint8Array(length);
    let offset = 0;
    while (offset < length) {
      const first = this.chunks[0];
      if (!first) throw new RangeError('Stream frame buffer underflow');
      const remaining = length - offset;
      if (first.byteLength <= remaining) {
        out.set(first, offset);
        offset += first.byteLength;
        this.chunks.shift();
      } else {
        out.set(first.subarray(0, remaining), offset);
        this.chunks[0] = first.subarray(remaining);
        offset += remaining;
      }
    }
    this.buffered -= length;
    return out;
  }

  private discard(count: number) {
    let left = count;
    while (left > 0) {
      const first = this.chunks[0];
      if (!first) throw new RangeError('Stream frame buffer underflow');
      if (first.byteLength <= left) {
        left -= first.byteLength;
        this.chunks.shift();
      } else {
        this.chunks[0] = first.subarray(left);
        left = 0;
      }
    }
    this.buffered -= count;
  }
}
