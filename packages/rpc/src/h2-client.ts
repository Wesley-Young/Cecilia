import type { Logger } from '@fraqjs/kernel';

import { decodeCbor, encodeCbor } from './cbor.ts';
import {
  formatProtocolMismatchMessage,
  type H2CallRequest,
  type H2CallResponse,
  type H2HealthResponse,
  type H2ResumeCursor,
  type H2StreamFrame,
  type H2SubscribeRequest,
  h2AppVersionHeader,
  h2CborContentType,
  h2CoreCallPath,
  h2CoreHealthPath,
  h2CoreSubscribePath,
  h2ProtocolHeader,
  h2ProtocolVersion,
  maxH2FrameBytes,
  parseProtocolHeader,
  StreamFrameDecoder,
} from './h2-protocol.ts';

import * as http2 from 'node:http2';

export type Http2ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

export interface Http2CoreClientOptions {
  /** Remote Cecilia daemon URL (`https://...` for TLS H2 or `http://...` for cleartext h2c). */
  url: string;
  /** Optional bearer token sent as `Authorization: Bearer <token>`. */
  token?: string | undefined;
  /** Optional client application version sent in `x-cecilia-version` for server diagnostics. */
  appVersion?: string | undefined;
  /** Optional custom CA certificate for self-signed TLS endpoints. */
  ca?: string | Buffer | undefined;
  /** Whether to verify the remote TLS certificate (defaults to true). */
  rejectUnauthorized?: boolean | undefined;
  /** Interval between HTTP/2 stream-0 PING keepalive frames (default 15s). */
  pingIntervalMs?: number | undefined;
  /** Maximum wait for a PING ACK before declaring the session dead (default 5s). */
  pingTimeoutMs?: number | undefined;
  /** Maximum wait for TCP/TLS HTTP/2 handshake before tearing down and retrying (default 10s). */
  connectTimeoutMs?: number | undefined;
  /** Maximum time an incoming unary call waits for a connecting session before failing (default 5s). */
  connectWaitMs?: number | undefined;
  logger?: Logger | undefined;
}

export interface Http2SubscribeHandlers {
  onData: (data: unknown) => void;
  onError: (error: unknown) => void;
  onStopped?: (() => void) | undefined;
  /** Invoked when a reconnected subscription could not be seamlessly resumed and caches must resync. */
  onReset?: (() => void) | undefined;
}

export type Http2TransportErrorCode =
  | 'UNAUTHORIZED'
  | 'INCOMPATIBLE_PROTOCOL'
  | 'BAD_REQUEST'
  | 'PAYLOAD_TOO_LARGE'
  | 'SERVICE_UNAVAILABLE';

export class Http2TransportError extends Error {
  readonly code: Http2TransportErrorCode;

  constructor(code: Http2TransportErrorCode, message: string) {
    super(message);
    this.name = 'Http2TransportError';
    this.code = code;
  }
}

const reconnectDelaysMs = [500, 1_000, 2_000, 5_000, 10_000, 30_000];
const defaultPingIntervalMs = 15_000;
const defaultPingTimeoutMs = 5_000;
const defaultConnectTimeoutMs = 10_000;
const defaultConnectWaitMs = 5_000;

interface ActiveRawStream {
  subPath: string;
  handlers: Http2RawStreamHandlers;
  stream: http2.ClientHttp2Stream | undefined;
  stopped: boolean;
}

export interface Http2RawStreamHandlers {
  onStart?: (() => void) | undefined;
  onChunk: (chunk: Uint8Array) => void;
  onError?: ((error: Http2TransportError) => void) | undefined;
}

interface ActiveSubscription {
  path: string;
  input: unknown;
  handlers: Http2SubscribeHandlers;
  resume: H2ResumeCursor | undefined;
  stream: http2.ClientHttp2Stream | undefined;
  stopped: boolean;
}

function jitteredDelay(baseMs: number): number {
  const factor = 0.8 + Math.random() * 0.4;
  return Math.round(baseMs * factor);
}

function describeSessionError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  switch (code) {
    case 'ECONNREFUSED':
      return '无法连接到远端服务';
    case 'ENOTFOUND':
      return '无法解析远端服务域名';
    case 'ETIMEDOUT':
      return '连接远端服务超时';
    case 'ECONNRESET':
    case 'EPIPE':
      return '远端连接意外断开';
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'ERR_TLS_CERT_ALTNAME_INVALID':
    case 'CERT_HAS_EXPIRED':
      return 'TLS 证书校验失败，若为自签证书可开启忽略证书校验';
    default:
      return '无法连接到远端服务';
  }
}

function statusToTransportError(
  status: number,
  responseHeaders?: http2.IncomingHttpHeaders,
  bodyMessage?: string,
): Http2TransportError {
  if (status === 401 || status === 403) {
    return new Http2TransportError('UNAUTHORIZED', '远端服务认证失败，请检查访问令牌');
  }
  if (status === 426) {
    if (bodyMessage) return new Http2TransportError('INCOMPATIBLE_PROTOCOL', bodyMessage);
    const serverProtocol = parseProtocolHeader(responseHeaders?.[h2ProtocolHeader]) ?? 0;
    const rawVersion = responseHeaders?.[h2AppVersionHeader];
    const serverVersion = typeof rawVersion === 'string' ? rawVersion : undefined;
    return new Http2TransportError(
      'INCOMPATIBLE_PROTOCOL',
      formatProtocolMismatchMessage(serverProtocol, h2ProtocolVersion, serverVersion),
    );
  }
  if (status === 413) {
    return new Http2TransportError('PAYLOAD_TOO_LARGE', '请求数据过大');
  }
  if (status >= 400 && status < 500) {
    return new Http2TransportError('BAD_REQUEST', `远端服务拒绝了请求（HTTP ${status}）`);
  }
  return new Http2TransportError('SERVICE_UNAVAILABLE', `远端服务暂不可用（HTTP ${status}）`);
}

function tryExtractJsonMessage(chunks: readonly Buffer[], total: number): string | undefined {
  if (total === 0 || total > 64 * 1024) return undefined;
  try {
    const parsed = JSON.parse(Buffer.concat(chunks, total).toString('utf8')) as { message?: unknown };
    return typeof parsed.message === 'string' && parsed.message ? parsed.message : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resilient single-session `node:http2` client for Cecilia's remote Core RPC. Multiplexes unary calls, resumable
 * subscriptions, and chunked uploads over one HTTP/2 connection with stream-0 PING dead-link detection and
 * exponential-backoff reconnect.
 */
export class Http2CoreClient {
  private readonly origin: string;
  private readonly basePath: string;
  private readonly authHeader: string | undefined;
  private readonly appVersion: string | undefined;
  private readonly connectOptions: http2.SecureClientSessionOptions;
  private readonly pingIntervalMs: number;
  private readonly pingTimeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly connectWaitMs: number;
  private readonly logger: Logger | undefined;

  private session: http2.ClientHttp2Session | undefined;
  private sessionReady = false;
  private connectionState: Http2ConnectionState = 'disconnected';
  private lastErrorMessage: string | undefined;
  private readonly stateListeners = new Set<(state: Http2ConnectionState, error?: string) => void>();
  private readonly readyWaiters = new Set<{
    resolve: (session: http2.ClientHttp2Session) => void;
    reject: (error: Error) => void;
  }>();
  private readonly subscriptions = new Set<ActiveSubscription>();
  private readonly rawStreams = new Set<ActiveRawStream>();

  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private connectTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private pingWatchdog: ReturnType<typeof setTimeout> | undefined;
  private halted = false;
  private disposed = false;

  constructor(options: Http2CoreClientOptions) {
    const parsed = new URL(options.url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error(`Unsupported HTTP/2 endpoint protocol: ${parsed.protocol}`);
    }
    this.origin = parsed.origin;
    this.basePath = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
    this.authHeader = options.token ? `Bearer ${options.token}` : undefined;
    this.appVersion = options.appVersion;
    this.connectOptions = {
      ...(options.ca !== undefined ? { ca: options.ca } : {}),
      ...(options.rejectUnauthorized !== undefined ? { rejectUnauthorized: options.rejectUnauthorized } : {}),
    };
    this.pingIntervalMs = options.pingIntervalMs ?? defaultPingIntervalMs;
    this.pingTimeoutMs = options.pingTimeoutMs ?? defaultPingTimeoutMs;
    this.connectTimeoutMs = options.connectTimeoutMs ?? defaultConnectTimeoutMs;
    this.connectWaitMs = options.connectWaitMs ?? defaultConnectWaitMs;
    this.logger = options.logger;
  }

  get state(): Http2ConnectionState {
    return this.connectionState;
  }

  get lastError(): string | undefined {
    return this.lastErrorMessage;
  }

  onStateChange(listener: (state: Http2ConnectionState, error?: string) => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  start() {
    if (this.disposed || this.session) return;
    this.openSession(false);
  }

  /** Cancels any backoff timer and immediately initiates a fresh HTTP/2 connection attempt. */
  reconnectNow() {
    if (this.disposed) return;
    this.halted = false;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.reconnectAttempt = 0;
    const current = this.session;
    if (current) {
      this.teardownSession(current, false);
    }
    this.openSession(true);
  }

  /** Rebuilds the HTTP/2 session after system resume unless auto-reconnect was halted by a fatal protocol mismatch. */
  reconnectOnResume() {
    if (this.disposed || this.halted) return;
    this.reconnectNow();
  }

  /** Performs a lightweight health, auth, and protocol compatibility probe over the active HTTP/2 session. */
  async health(signal?: AbortSignal): Promise<H2HealthResponse> {
    const session = await this.acquireSession(signal);
    return new Promise<H2HealthResponse>((resolve, reject) => {
      const headers: http2.OutgoingHttpHeaders = this.buildHeaders('GET', h2CoreHealthPath);
      const req = session.request(headers);
      const chunks: Buffer[] = [];
      let total = 0;
      let status = 0;
      let responseHeaders: http2.IncomingHttpHeaders | undefined;
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        fn();
      };
      const onAbort = () => {
        req.close(http2.constants.NGHTTP2_CANCEL);
        done(() => reject(new Http2TransportError('SERVICE_UNAVAILABLE', '请求已取消')));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      req.on('response', (headersIn) => {
        status = Number(headersIn[':status'] ?? 0);
        responseHeaders = headersIn;
      });
      req.on('data', (chunk: Buffer | Uint8Array) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.byteLength;
        if (total <= 64 * 1024) chunks.push(buf);
      });
      req.on('end', () => {
        done(() => {
          if (status !== 200) {
            reject(statusToTransportError(status, responseHeaders, tryExtractJsonMessage(chunks, total)));
            return;
          }
          try {
            const parsed = JSON.parse(Buffer.concat(chunks, total).toString('utf8')) as Partial<H2HealthResponse>;
            const serverProtocol = typeof parsed.protocolVersion === 'number' ? parsed.protocolVersion : 0;
            const serverVersion = typeof parsed.appVersion === 'string' ? parsed.appVersion : '';
            if (serverProtocol !== h2ProtocolVersion) {
              reject(
                new Http2TransportError(
                  'INCOMPATIBLE_PROTOCOL',
                  formatProtocolMismatchMessage(serverProtocol, h2ProtocolVersion, serverVersion || undefined),
                ),
              );
              return;
            }
            resolve({ ok: true, protocolVersion: serverProtocol, appVersion: serverVersion });
          } catch {
            reject(new Http2TransportError('SERVICE_UNAVAILABLE', '远端响应格式异常'));
          }
        });
      });
      req.on('error', () => {
        done(() => reject(new Http2TransportError('SERVICE_UNAVAILABLE', '远端连接已断开')));
      });
      req.end();
    });
  }

  /** Executes a unary query or mutation on a dedicated multiplexed HTTP/2 stream using CBOR framing. */
  async call(type: 'query' | 'mutation', path: string, input: unknown, signal?: AbortSignal): Promise<H2CallResponse> {
    const session = await this.acquireSession(signal);
    const body = encodeCbor({ type, path, input } satisfies H2CallRequest);

    return new Promise<H2CallResponse>((resolve, reject) => {
      const headers: http2.OutgoingHttpHeaders = this.buildHeaders('POST', h2CoreCallPath, {
        'content-type': h2CborContentType,
        'content-length': body.byteLength,
      });
      const req = session.request(headers);
      const chunks: Buffer[] = [];
      let total = 0;
      let status = 0;
      let responseHeaders: http2.IncomingHttpHeaders | undefined;
      let settled = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        fn();
      };

      const onAbort = () => {
        req.close(http2.constants.NGHTTP2_CANCEL);
        finish(() => reject(new Http2TransportError('SERVICE_UNAVAILABLE', '请求已取消')));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      req.on('response', (headersIn) => {
        status = Number(headersIn[':status'] ?? 0);
        responseHeaders = headersIn;
      });
      req.on('data', (chunk: Buffer | Uint8Array) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.byteLength;
        if (total > maxH2FrameBytes) {
          req.close(http2.constants.NGHTTP2_CANCEL);
          finish(() => reject(new Http2TransportError('PAYLOAD_TOO_LARGE', '远端响应过大')));
          return;
        }
        chunks.push(buf);
      });
      req.on('end', () => {
        finish(() => {
          if (status !== 200) {
            const err = statusToTransportError(status, responseHeaders, tryExtractJsonMessage(chunks, total));
            if (err.code === 'INCOMPATIBLE_PROTOCOL') this.haltOnFatalError(err.message);
            reject(err);
            return;
          }
          try {
            const combined = Buffer.concat(chunks, total);
            const decoded = decodeCbor(
              new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength),
            ) as H2CallResponse;
            if (!decoded || typeof decoded !== 'object' || typeof decoded.ok !== 'boolean') {
              reject(new Http2TransportError('SERVICE_UNAVAILABLE', '远端响应格式异常'));
              return;
            }
            resolve(decoded);
          } catch {
            reject(new Http2TransportError('SERVICE_UNAVAILABLE', '远端响应解码失败'));
          }
        });
      });
      req.on('error', () => {
        finish(() => reject(new Http2TransportError('SERVICE_UNAVAILABLE', '远端连接已断开')));
      });
      req.on('close', () => {
        if (!settled) {
          finish(() => reject(new Http2TransportError('SERVICE_UNAVAILABLE', '远端连接已断开')));
        }
      });

      req.end(body);
    });
  }

  /**
   * Runs a one-shot subscription RPC on a dedicated HTTP/2 stream without automatic reconnect re-attachment.
   * Rejects with the raw tRPC error shape if the server emits an `error` frame, or `Http2TransportError` on transport failure.
   */
  async subscribeOnce(
    path: string,
    input: unknown,
    onData: (data: unknown) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const session = await this.acquireSession(signal);
    const body = encodeCbor({ path, input } satisfies H2SubscribeRequest);

    return new Promise<void>((resolve, reject) => {
      const headers: http2.OutgoingHttpHeaders = this.buildHeaders('POST', h2CoreSubscribePath, {
        'content-type': h2CborContentType,
        'content-length': body.byteLength,
      });
      const req = session.request(headers);
      const decoder = new StreamFrameDecoder();
      const errorChunks: Buffer[] = [];
      let errorTotal = 0;
      let status = 0;
      let responseHeaders: http2.IncomingHttpHeaders | undefined;
      let settled = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        fn();
      };

      const onAbort = () => {
        req.close(http2.constants.NGHTTP2_CANCEL);
        finish(() => reject(new Http2TransportError('SERVICE_UNAVAILABLE', '请求已取消')));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      req.on('response', (headersIn) => {
        status = Number(headersIn[':status'] ?? 0);
        responseHeaders = headersIn;
      });
      req.on('data', (chunk: Buffer | Uint8Array) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (status !== 200) {
          if (errorTotal < maxH2FrameBytes) {
            errorChunks.push(buf);
            errorTotal += buf.byteLength;
          }
          return;
        }
        try {
          const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
          for (const frame of decoder.push(bytes)) {
            if (settled) break;
            if (frame.kind === 'data') {
              onData(frame.data);
            } else if (frame.kind === 'stopped') {
              finish(() => resolve());
              break;
            } else if (frame.kind === 'error') {
              finish(() => reject(frame.error));
              break;
            }
          }
        } catch {
          req.close(http2.constants.NGHTTP2_CANCEL);
          finish(() => reject(new Http2TransportError('SERVICE_UNAVAILABLE', '远端响应解码失败')));
        }
      });
      req.on('end', () => {
        if (settled) return;
        if (status !== 200) {
          const err = statusToTransportError(status, responseHeaders, tryExtractJsonMessage(errorChunks, errorTotal));
          if (err.code === 'INCOMPATIBLE_PROTOCOL') this.haltOnFatalError(err.message);
          finish(() => reject(err));
          return;
        }
        finish(() => reject(new Http2TransportError('SERVICE_UNAVAILABLE', '远端连接已断开')));
      });
      req.on('error', () => {
        finish(() => reject(new Http2TransportError('SERVICE_UNAVAILABLE', '远端连接已断开')));
      });
      req.on('close', () => {
        if (!settled) {
          finish(() => reject(new Http2TransportError('SERVICE_UNAVAILABLE', '远端连接已断开')));
        }
      });

      req.end(body);
    });
  }

  /** Performs a generic CBOR request on a multiplexed HTTP/2 stream (used by the daemon control plane). */
  async requestCbor<T>(method: 'GET' | 'POST', subPath: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const session = await this.acquireSession(signal);
    const encoded = method === 'POST' ? encodeCbor(body) : undefined;

    return new Promise<T>((resolve, reject) => {
      const headers: http2.OutgoingHttpHeaders = this.buildHeaders(
        method,
        subPath,
        encoded ? { 'content-type': h2CborContentType, 'content-length': encoded.byteLength } : undefined,
      );
      const req = session.request(headers);
      const chunks: Buffer[] = [];
      let total = 0;
      let status = 0;
      let responseHeaders: http2.IncomingHttpHeaders | undefined;
      let settled = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        fn();
      };

      const onAbort = () => {
        req.close(http2.constants.NGHTTP2_CANCEL);
        finish(() => reject(new Http2TransportError('SERVICE_UNAVAILABLE', '请求已取消')));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      req.on('response', (headersIn) => {
        status = Number(headersIn[':status'] ?? 0);
        responseHeaders = headersIn;
      });
      req.on('data', (chunk: Buffer | Uint8Array) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.byteLength;
        if (total > maxH2FrameBytes) {
          req.close(http2.constants.NGHTTP2_CANCEL);
          finish(() => reject(new Http2TransportError('PAYLOAD_TOO_LARGE', '远端响应过大')));
          return;
        }
        chunks.push(buf);
      });
      req.on('end', () => {
        finish(() => {
          if (status !== 200) {
            const err = statusToTransportError(status, responseHeaders, tryExtractJsonMessage(chunks, total));
            if (err.code === 'INCOMPATIBLE_PROTOCOL') this.haltOnFatalError(err.message);
            reject(err);
            return;
          }
          try {
            const combined = Buffer.concat(chunks, total);
            resolve(decodeCbor(new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength)) as T);
          } catch {
            reject(new Http2TransportError('SERVICE_UNAVAILABLE', '远端响应解码失败'));
          }
        });
      });
      req.on('error', () => {
        finish(() => reject(new Http2TransportError('SERVICE_UNAVAILABLE', '远端连接已断开')));
      });
      req.on('close', () => {
        if (!settled) {
          finish(() => reject(new Http2TransportError('SERVICE_UNAVAILABLE', '远端连接已断开')));
        }
      });

      if (encoded) req.end(encoded);
      else req.end();
    });
  }

  /**
   * Opens a persistent POST stream on the shared HTTP/2 session (used for control-plane events) that automatically
   * re-attaches across transient reconnects. Returns an unsubscribe function.
   */
  openRawStream(subPath: string, handlers: Http2RawStreamHandlers): () => void {
    const entry: ActiveRawStream = { subPath, handlers, stream: undefined, stopped: false };
    this.rawStreams.add(entry);
    if (this.session && this.sessionReady) {
      this.attachRawStream(this.session, entry);
    } else if (!this.disposed && !this.session) {
      this.start();
    }
    return () => {
      if (entry.stopped) return;
      entry.stopped = true;
      this.rawStreams.delete(entry);
      if (entry.stream && !entry.stream.closed && !entry.stream.destroyed) {
        entry.stream.close(http2.constants.NGHTTP2_CANCEL);
      }
      entry.stream = undefined;
    };
  }

  /**
   * Opens a persistent subscription that automatically re-attaches across transient HTTP/2 reconnects and resumes
   * buffered streams (`updates`) from the last received sequence number. Returns an unsubscribe function.
   */
  subscribe(path: string, input: unknown, handlers: Http2SubscribeHandlers): () => void {
    const sub: ActiveSubscription = {
      path,
      input,
      handlers,
      resume: undefined,
      stream: undefined,
      stopped: false,
    };
    this.subscriptions.add(sub);
    if (this.session && this.sessionReady) {
      this.attachSubscription(this.session, sub);
    } else if (!this.disposed && !this.session) {
      this.start();
    }

    return () => {
      if (sub.stopped) return;
      sub.stopped = true;
      this.subscriptions.delete(sub);
      if (sub.stream && !sub.stream.closed && !sub.stream.destroyed) {
        sub.stream.close(http2.constants.NGHTTP2_CANCEL);
      }
      sub.stream = undefined;
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    clearTimeout(this.connectTimer);
    this.connectTimer = undefined;
    this.stopPing();

    for (const sub of this.subscriptions) {
      sub.stopped = true;
      if (sub.stream && !sub.stream.closed && !sub.stream.destroyed) {
        sub.stream.close(http2.constants.NGHTTP2_CANCEL);
      }
      sub.stream = undefined;
    }
    this.subscriptions.clear();

    for (const raw of this.rawStreams) {
      raw.stopped = true;
      if (raw.stream && !raw.stream.closed && !raw.stream.destroyed) {
        raw.stream.close(http2.constants.NGHTTP2_CANCEL);
      }
      raw.stream = undefined;
    }
    this.rawStreams.clear();

    const closedError = new Http2TransportError('SERVICE_UNAVAILABLE', '远端连接已关闭');
    for (const waiter of this.readyWaiters) waiter.reject(closedError);
    this.readyWaiters.clear();

    const current = this.session;
    this.session = undefined;
    this.sessionReady = false;
    if (current && !current.destroyed) current.destroy();
    this.setState('disconnected');
    this.stateListeners.clear();
  }

  private buildHeaders(
    method: 'GET' | 'POST',
    subPath: string,
    extra?: http2.OutgoingHttpHeaders,
  ): http2.OutgoingHttpHeaders {
    return {
      ':method': method,
      ':path': this.resolvePath(subPath),
      [h2ProtocolHeader]: String(h2ProtocolVersion),
      ...(this.appVersion ? { [h2AppVersionHeader]: this.appVersion } : {}),
      ...(this.authHeader ? { authorization: this.authHeader } : {}),
      ...extra,
    };
  }

  /** Stops automatic reconnect loops after a non-recoverable protocol mismatch until the user retries or reconfigures. */
  private haltOnFatalError(message: string) {
    this.halted = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    const current = this.session;
    if (current) {
      this.teardownSession(current, false, message);
    } else {
      this.setState('disconnected', message);
    }
  }

  private resolvePath(subPath: string): string {
    return `${this.basePath}${subPath}`;
  }

  private setState(next: Http2ConnectionState, error?: string) {
    const nextError = next === 'connected' ? undefined : (error ?? this.lastErrorMessage);
    if (this.connectionState === next && this.lastErrorMessage === nextError) return;
    this.connectionState = next;
    this.lastErrorMessage = nextError;
    for (const listener of this.stateListeners) listener(next, nextError);
  }

  private openSession(reconnecting: boolean) {
    if (this.disposed) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    clearTimeout(this.connectTimer);
    this.connectTimer = undefined;
    this.setState(reconnecting ? 'reconnecting' : 'connecting');

    const session = http2.connect(this.origin, this.connectOptions);
    this.session = session;
    this.sessionReady = false;
    this.connectTimer = setTimeout(() => {
      this.connectTimer = undefined;
      if (this.session !== session || this.sessionReady || this.disposed) return;
      this.logger?.warn(`Remote HTTP/2 connect timed out after ${this.connectTimeoutMs}ms; resetting session`);
      this.teardownSession(session, true, '连接远端服务超时');
    }, this.connectTimeoutMs);

    session.once('connect', () => {
      if (this.session !== session || this.disposed) {
        if (!session.destroyed) session.destroy();
        return;
      }
      clearTimeout(this.connectTimer);
      this.connectTimer = undefined;
      this.sessionReady = true;
      this.reconnectAttempt = 0;
      this.setState('connected');
      this.startPing(session);

      for (const waiter of this.readyWaiters) waiter.resolve(session);
      this.readyWaiters.clear();

      for (const sub of this.subscriptions) {
        if (!sub.stopped && !sub.stream) this.attachSubscription(session, sub);
      }
      for (const raw of this.rawStreams) {
        if (!raw.stopped && !raw.stream) this.attachRawStream(session, raw);
      }
    });

    session.on('goaway', () => {
      if (this.session !== session || this.disposed) return;
      this.logger?.info('Remote HTTP/2 server sent GOAWAY; reconnecting');
      this.teardownSession(session, true);
    });

    session.on('error', (error) => {
      if (this.session !== session) return;
      const reason = describeSessionError(error);
      this.logger?.warn('Remote HTTP/2 session error', error);
      this.teardownSession(session, true, reason);
    });

    session.once('close', () => {
      if (this.session !== session) return;
      this.teardownSession(session, true);
    });
  }

  private teardownSession(session: http2.ClientHttp2Session, scheduleReconnect: boolean, errorMessage?: string) {
    if (this.session !== session) return;
    this.session = undefined;
    this.sessionReady = false;
    clearTimeout(this.connectTimer);
    this.connectTimer = undefined;
    this.stopPing();

    for (const sub of this.subscriptions) {
      sub.stream = undefined;
    }
    for (const raw of this.rawStreams) {
      raw.stream = undefined;
    }

    if (!session.destroyed) session.destroy();

    if (this.disposed || !scheduleReconnect) {
      this.setState('disconnected', errorMessage);
      return;
    }

    this.setState('reconnecting', errorMessage);
    const baseDelay = reconnectDelaysMs[Math.min(this.reconnectAttempt, reconnectDelaysMs.length - 1)] ?? 30_000;
    this.reconnectAttempt += 1;
    const delay = jitteredDelay(baseDelay);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.openSession(true);
    }, delay);
  }

  private startPing(session: http2.ClientHttp2Session) {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (this.session !== session || !this.sessionReady || session.closed || session.destroyed) return;
      if (this.pingWatchdog) return;
      this.pingWatchdog = setTimeout(() => {
        this.pingWatchdog = undefined;
        if (this.session !== session) return;
        this.logger?.warn(`Remote HTTP/2 PING timed out after ${this.pingTimeoutMs}ms; resetting session`);
        this.teardownSession(session, true);
      }, this.pingTimeoutMs);

      const sent = session.ping((error) => {
        clearTimeout(this.pingWatchdog);
        this.pingWatchdog = undefined;
        if (error && this.session === session) {
          this.logger?.warn('Remote HTTP/2 PING failed; resetting session', error);
          this.teardownSession(session, true);
        }
      });
      if (!sent) {
        clearTimeout(this.pingWatchdog);
        this.pingWatchdog = undefined;
      }
    }, this.pingIntervalMs);
  }

  private stopPing() {
    clearInterval(this.pingTimer);
    this.pingTimer = undefined;
    clearTimeout(this.pingWatchdog);
    this.pingWatchdog = undefined;
  }

  private acquireSession(signal?: AbortSignal): Promise<http2.ClientHttp2Session> {
    if (this.disposed) {
      return Promise.reject(new Http2TransportError('SERVICE_UNAVAILABLE', '远端连接已关闭'));
    }
    if (this.halted) {
      return Promise.reject(
        new Http2TransportError('INCOMPATIBLE_PROTOCOL', this.lastErrorMessage ?? '客户端与远端服务版本不兼容'),
      );
    }
    if (signal?.aborted) {
      return Promise.reject(new Http2TransportError('SERVICE_UNAVAILABLE', '请求已取消'));
    }
    if (this.session && this.sessionReady && !this.session.closed && !this.session.destroyed) {
      return Promise.resolve(this.session);
    }
    if (!this.session && !this.reconnectTimer) {
      this.openSession(false);
    }

    return new Promise<http2.ClientHttp2Session>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Http2TransportError('SERVICE_UNAVAILABLE', '正在连接远端服务，请稍后重试'));
      }, this.connectWaitMs);

      const onAbort = () => {
        cleanup();
        reject(new Http2TransportError('SERVICE_UNAVAILABLE', '请求已取消'));
      };

      const waiter = {
        resolve: (session: http2.ClientHttp2Session) => {
          cleanup();
          resolve(session);
        },
        reject: (error: Error) => {
          cleanup();
          reject(error);
        },
      };

      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.readyWaiters.delete(waiter);
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      this.readyWaiters.add(waiter);
    });
  }

  private attachSubscription(session: http2.ClientHttp2Session, sub: ActiveSubscription) {
    if (sub.stopped || this.session !== session || session.closed || session.destroyed) return;
    const body = encodeCbor({
      path: sub.path,
      input: sub.input,
      ...(sub.resume ? { resume: sub.resume } : {}),
    } satisfies H2SubscribeRequest);

    const headers: http2.OutgoingHttpHeaders = this.buildHeaders('POST', h2CoreSubscribePath, {
      'content-type': h2CborContentType,
      'content-length': body.byteLength,
    });
    const req = session.request(headers);
    sub.stream = req;

    const decoder = new StreamFrameDecoder();
    let status = 0;
    let terminal = false;

    const handleFrame = (frame: H2StreamFrame) => {
      if (sub.stopped || terminal) return;
      switch (frame.kind) {
        case 'ready':
          sub.resume = { epoch: frame.epoch, lastSeq: frame.seq };
          break;
        case 'reset':
          sub.resume = { epoch: frame.epoch, lastSeq: frame.seq };
          sub.handlers.onReset?.();
          break;
        case 'data':
          if (frame.seq !== undefined && sub.resume) {
            sub.resume = { epoch: sub.resume.epoch, lastSeq: frame.seq };
          }
          sub.handlers.onData(frame.data);
          break;
        case 'ping':
          break;
        case 'stopped':
          terminal = true;
          sub.stopped = true;
          this.subscriptions.delete(sub);
          sub.handlers.onStopped?.();
          break;
        case 'error':
          terminal = true;
          sub.stopped = true;
          this.subscriptions.delete(sub);
          sub.handlers.onError(frame.error);
          break;
      }
    };

    req.on('response', (responseHeaders) => {
      status = Number(responseHeaders[':status'] ?? 0);
      if (status !== 200 && !sub.stopped && !terminal) {
        const error = statusToTransportError(status, responseHeaders);
        if (error.code === 'INCOMPATIBLE_PROTOCOL') {
          terminal = true;
          sub.stopped = true;
          this.subscriptions.delete(sub);
          this.haltOnFatalError(error.message);
          sub.handlers.onError({ message: error.message, data: { code: 'PRECONDITION_FAILED' } });
        } else if (error.code === 'UNAUTHORIZED' || error.code === 'BAD_REQUEST') {
          terminal = true;
          sub.stopped = true;
          this.subscriptions.delete(sub);
          sub.handlers.onError({ message: error.message, data: { code: error.code } });
        }
        req.close(http2.constants.NGHTTP2_CANCEL);
      }
    });

    req.on('data', (chunk: Buffer | Uint8Array) => {
      if (sub.stopped || terminal || status !== 200) return;
      const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      try {
        for (const frame of decoder.push(bytes)) {
          handleFrame(frame);
        }
      } catch (error) {
        this.logger?.warn(`Malformed HTTP/2 subscription frame on ${sub.path}`, error);
        req.close(http2.constants.NGHTTP2_CANCEL);
      }
    });

    req.on('error', () => undefined);

    req.once('close', () => {
      if (sub.stream === req) sub.stream = undefined;
      // If the stream closed unexpectedly while the session is still healthy (e.g. a reverse proxy timed out an idle
      // stream), re-attach after a short delay using the saved resume cursor.
      if (!sub.stopped && !terminal && !this.disposed && this.session === session && this.sessionReady) {
        setTimeout(() => {
          if (!sub.stopped && !sub.stream && this.session && this.sessionReady) {
            this.attachSubscription(this.session, sub);
          }
        }, 500);
      }
    });

    req.end(body);
  }

  private attachRawStream(session: http2.ClientHttp2Session, entry: ActiveRawStream) {
    if (entry.stopped || this.session !== session || session.closed || session.destroyed) return;
    const headers: http2.OutgoingHttpHeaders = this.buildHeaders('POST', entry.subPath);
    const req = session.request(headers);
    entry.stream = req;
    let status = 0;

    req.on('response', (responseHeaders) => {
      status = Number(responseHeaders[':status'] ?? 0);
      if (status === 200) {
        entry.handlers.onStart?.();
        return;
      }
      const error = statusToTransportError(status, responseHeaders);
      if (error.code === 'INCOMPATIBLE_PROTOCOL') {
        this.haltOnFatalError(error.message);
      }
      entry.handlers.onError?.(error);
      req.close(http2.constants.NGHTTP2_CANCEL);
    });

    req.on('data', (chunk: Buffer | Uint8Array) => {
      if (entry.stopped || status !== 200) return;
      entry.handlers.onChunk(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    });

    req.on('error', () => undefined);

    req.once('close', () => {
      if (entry.stream === req) entry.stream = undefined;
      if (!entry.stopped && !this.disposed && this.session === session && this.sessionReady) {
        setTimeout(() => {
          if (!entry.stopped && !entry.stream && this.session && this.sessionReady) {
            this.attachRawStream(this.session, entry);
          }
        }, 500);
      }
    });

    req.end();
  }
}
