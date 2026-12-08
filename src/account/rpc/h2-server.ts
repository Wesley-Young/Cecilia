import type { AnyRouter } from '@trpc/server';
import {
  callProcedure,
  getErrorShape,
  getTRPCErrorFromUnknown,
  isAsyncIterable,
} from '@trpc/server/unstable-core-do-not-import';

import { decodeCbor, encodeCbor } from './cbor.ts';
import {
  encodeStreamFrame,
  formatProtocolMismatchMessage,
  type H2CallRequest,
  type H2CallResponse,
  type H2HealthResponse,
  type H2IncompatiblePayload,
  type H2StreamFrame,
  type H2SubscribeRequest,
  h2AppVersionHeader,
  h2CborContentType,
  h2CoreCallPath,
  h2CoreHealthPath,
  h2CoreSubscribePath,
  h2ProtocolHeader,
  h2ProtocolVersion,
  h2StreamContentType,
  maxH2FrameBytes,
  parseProtocolHeader,
} from './h2-protocol.ts';
import type { UpdatesBuffer } from './updates-buffer.ts';

import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders, ServerHttp2Stream } from 'node:http2';

/** Keeps idle subscription streams alive through reverse proxies with short per-stream read timeouts. */
const streamKeepaliveMs = 25_000;

export interface H2CoreServerOptions<TContext> {
  /** Resolves the currently active CoreRouter (may change across account switches, or be null when unconfigured). */
  getTarget: () => { router: AnyRouter; updates?: UpdatesBuffer | undefined } | null;
  createContext: () => TContext;
  /** Optional bearer token required on every request (`Authorization: Bearer <token>`). */
  authToken?: string | undefined;
  /** Server application version advertised in health and response headers for diagnostics. */
  appVersion?: string | undefined;
  onError?: (error: unknown, path: string) => void;
}

export interface H2CoreHandler {
  /**
   * Handles one HTTP/2 stream if its `:path` matches a Cecilia Core RPC route. Returns `true` when handled and
   * `false` so a host server can fall through to other routes (e.g. daemon control plane).
   */
  handleStream(stream: ServerHttp2Stream, headers: IncomingHttpHeaders): boolean;
  /** Aborts every active subscription stream (e.g. during shutdown or account switch). */
  closeSubscriptions(): void;
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function isAuthorized(headers: IncomingHttpHeaders, expectedDigest: Buffer | undefined): boolean {
  if (!expectedDigest) return true;
  const raw = headers.authorization;
  if (typeof raw !== 'string' || !raw.startsWith('Bearer ')) return false;
  const token = raw.slice('Bearer '.length);
  if (!token) return false;
  return timingSafeEqual(sha256(token), expectedDigest);
}

function versionHeaders(appVersion: string): Record<string, string> {
  return {
    [h2ProtocolHeader]: String(h2ProtocolVersion),
    [h2AppVersionHeader]: appVersion,
  };
}

function sendJson(
  stream: ServerHttp2Stream,
  status: number,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
) {
  if (stream.closed || stream.destroyed) return;
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  stream.respond({
    ':status': status,
    'content-type': 'application/json; charset=utf-8',
    'content-length': payload.byteLength,
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  stream.end(payload);
}

function sendCbor(stream: ServerHttp2Stream, status: number, value: unknown, extraHeaders?: Record<string, string>) {
  if (stream.closed || stream.destroyed) return;
  const payload = encodeCbor(value);
  stream.respond({
    ':status': status,
    'content-type': h2CborContentType,
    'content-length': payload.byteLength,
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  stream.end(payload);
}

class BodyTooLargeError extends Error {}

function readStreamBody(stream: ServerHttp2Stream, maxBytes: number): Promise<Uint8Array> {
  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    stream.on('data', (chunk: Buffer | Uint8Array) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > maxBytes) {
        fail(new BodyTooLargeError('Request body too large'));
        return;
      }
      chunks.push(buf);
    });
    stream.on('end', () => {
      if (settled) return;
      settled = true;
      const combined = Buffer.concat(chunks, total);
      resolve(new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength));
    });
    stream.on('error', (error) => fail(error));
    stream.on('close', () => {
      if (!settled) fail(new Error('Stream closed before body completed'));
    });
  });
}

async function writeFrame(stream: ServerHttp2Stream, frame: H2StreamFrame, signal: AbortSignal): Promise<boolean> {
  if (stream.closed || stream.destroyed || signal.aborted) return false;
  const encoded = encodeStreamFrame(frame);
  if (stream.write(encoded)) return true;
  return new Promise<boolean>((resolve) => {
    const finish = (ok: boolean) => {
      stream.off('drain', onDrain);
      stream.off('close', onClose);
      stream.off('error', onClose);
      signal.removeEventListener('abort', onClose);
      resolve(ok);
    };
    const onDrain = () => finish(true);
    const onClose = () => finish(false);
    stream.once('drain', onDrain);
    stream.once('close', onClose);
    stream.once('error', onClose);
    signal.addEventListener('abort', onClose, { once: true });
  });
}

/**
 * Creates a pure-Node HTTP/2 stream handler serving Cecilia's `CoreRouter` over multiplexed HTTP/2 streams with CBOR
 * framing, constant-time bearer auth, and resumable `updates` subscriptions.
 */
export function createH2CoreHandler<TContext>(options: H2CoreServerOptions<TContext>): H2CoreHandler {
  const expectedTokenDigest = options.authToken ? sha256(options.authToken) : undefined;
  const appVersion = options.appVersion ?? '0.0.0';
  const metaHeaders = versionHeaders(appVersion);
  const activeSubscriptions = new Set<AbortController>();

  const handleCall = async (stream: ServerHttp2Stream) => {
    const target = options.getTarget();
    if (!target) {
      sendJson(stream, 503, { error: 'Account backend is not ready' });
      return;
    }

    let request: H2CallRequest;
    try {
      const body = await readStreamBody(stream, maxH2FrameBytes);
      const decoded = decodeCbor(body) as Partial<H2CallRequest> | null;
      if (
        !decoded ||
        typeof decoded !== 'object' ||
        (decoded.type !== 'query' && decoded.type !== 'mutation') ||
        typeof decoded.path !== 'string' ||
        !decoded.path
      ) {
        sendJson(stream, 400, { error: 'Invalid RPC call payload' });
        return;
      }
      request = { type: decoded.type, path: decoded.path, input: decoded.input };
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        sendJson(stream, 413, { error: 'Payload too large' });
      } else {
        sendJson(stream, 400, { error: 'Malformed CBOR request' });
      }
      return;
    }

    const abort = new AbortController();
    const onClose = () => abort.abort();
    stream.once('close', onClose);

    const ctx = options.createContext();
    try {
      const data = await callProcedure({
        router: target.router,
        path: request.path,
        type: request.type,
        ctx,
        getRawInput: async () => request.input,
        signal: abort.signal,
        batchIndex: 0,
      });
      if (abort.signal.aborted) return;
      sendCbor(stream, 200, { ok: true, data } satisfies H2CallResponse, metaHeaders);
    } catch (cause) {
      if (abort.signal.aborted) return;
      const error = getTRPCErrorFromUnknown(cause);
      options.onError?.(error, request.path);
      const shape = getErrorShape({
        config: target.router._def._config,
        error,
        type: request.type,
        path: request.path,
        input: request.input,
        ctx,
      });
      sendCbor(stream, 200, { ok: false, error: shape } satisfies H2CallResponse, metaHeaders);
    } finally {
      stream.off('close', onClose);
    }
  };

  const handleSubscribe = async (stream: ServerHttp2Stream) => {
    const target = options.getTarget();
    if (!target) {
      sendJson(stream, 503, { error: 'Account backend is not ready' });
      return;
    }

    let request: H2SubscribeRequest;
    try {
      const body = await readStreamBody(stream, maxH2FrameBytes);
      const decoded = decodeCbor(body) as Partial<H2SubscribeRequest> | null;
      if (!decoded || typeof decoded !== 'object' || typeof decoded.path !== 'string' || !decoded.path) {
        sendJson(stream, 400, { error: 'Invalid subscription payload' });
        return;
      }
      request = { path: decoded.path, input: decoded.input, resume: decoded.resume };
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        sendJson(stream, 413, { error: 'Payload too large' });
      } else {
        sendJson(stream, 400, { error: 'Malformed CBOR request' });
      }
      return;
    }

    if (stream.closed || stream.destroyed) return;
    stream.respond({
      ':status': 200,
      'content-type': h2StreamContentType,
      'cache-control': 'no-store',
      ...metaHeaders,
    });

    const abort = new AbortController();
    activeSubscriptions.add(abort);
    const onClose = () => abort.abort();
    stream.once('close', onClose);

    let lastActivity = Date.now();
    const send = async (frame: H2StreamFrame): Promise<boolean> => {
      lastActivity = Date.now();
      return writeFrame(stream, frame, abort.signal);
    };

    const keepalive = setInterval(
      () => {
        if (abort.signal.aborted || stream.closed || stream.destroyed) return;
        if (Date.now() - lastActivity < streamKeepaliveMs) return;
        void send({ kind: 'ping' });
      },
      Math.floor(streamKeepaliveMs / 2),
    );

    const ctx = options.createContext();
    try {
      if (request.path === 'updates' && target.updates) {
        for await (const frame of target.updates.subscribe(request.resume, abort.signal)) {
          if (!(await send(frame))) return;
        }
      } else {
        const result = await callProcedure({
          router: target.router,
          path: request.path,
          type: 'subscription',
          ctx,
          getRawInput: async () => request.input,
          signal: abort.signal,
          batchIndex: 0,
        });
        if (!isAsyncIterable(result)) {
          throw new Error(`Subscription ${request.path} did not return an async iterable`);
        }
        for await (const item of result) {
          if (abort.signal.aborted) break;
          if (!(await send({ kind: 'data', data: item }))) return;
        }
      }
      if (!abort.signal.aborted) {
        await send({ kind: 'stopped' });
      }
    } catch (cause) {
      if (!abort.signal.aborted) {
        const error = getTRPCErrorFromUnknown(cause);
        options.onError?.(error, request.path);
        const shape = getErrorShape({
          config: target.router._def._config,
          error,
          type: 'subscription',
          path: request.path,
          input: request.input,
          ctx,
        });
        await send({ kind: 'error', error: shape });
      }
    } finally {
      clearInterval(keepalive);
      activeSubscriptions.delete(abort);
      stream.off('close', onClose);
      if (!stream.closed && !stream.destroyed) stream.end();
    }
  };

  return {
    handleStream(stream: ServerHttp2Stream, headers: IncomingHttpHeaders): boolean {
      const rawPath = typeof headers[':path'] === 'string' ? headers[':path'] : '';
      const path = rawPath.split('?')[0] ?? '';
      if (path !== h2CoreCallPath && path !== h2CoreSubscribePath && path !== h2CoreHealthPath) {
        return false;
      }

      // Guard against unhandled stream errors when a remote peer resets a stream mid-flight.
      stream.on('error', () => undefined);

      if (!isAuthorized(headers, expectedTokenDigest)) {
        sendJson(stream, 401, { error: 'Unauthorized' });
        return true;
      }

      const method = typeof headers[':method'] === 'string' ? headers[':method'].toUpperCase() : '';
      if (path === h2CoreHealthPath) {
        if (method !== 'GET') {
          sendJson(stream, 405, { error: 'Method Not Allowed' }, metaHeaders);
        } else {
          const payload: H2HealthResponse = {
            ok: true,
            protocolVersion: h2ProtocolVersion,
            appVersion,
          };
          sendJson(stream, 200, payload as unknown as Record<string, unknown>, metaHeaders);
        }
        return true;
      }

      const clientProtocol = parseProtocolHeader(headers[h2ProtocolHeader]);
      if (clientProtocol !== h2ProtocolVersion) {
        const incompatible: H2IncompatiblePayload = {
          error: 'INCOMPATIBLE_PROTOCOL',
          message: formatProtocolMismatchMessage(h2ProtocolVersion, clientProtocol, appVersion),
          serverProtocol: h2ProtocolVersion,
          clientProtocol,
          serverVersion: appVersion,
        };
        sendJson(stream, 426, incompatible as unknown as Record<string, unknown>, metaHeaders);
        return true;
      }

      if (method !== 'POST') {
        sendJson(stream, 405, { error: 'Method Not Allowed' }, metaHeaders);
        return true;
      }

      if (path === h2CoreCallPath) {
        void handleCall(stream);
      } else {
        void handleSubscribe(stream);
      }
      return true;
    },

    closeSubscriptions() {
      for (const abort of activeSubscriptions) abort.abort();
      activeSubscriptions.clear();
    },
  };
}
