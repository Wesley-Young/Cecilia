import { type Http2CoreClient, Http2TransportError } from '@acidify/cecilia-rpc/h2-client';
import type { PortClientMessage, PortProcedureType, PortServerMessage } from '@acidify/cecilia-rpc/port-protocol';
import { TRPCError } from '@trpc/server';
import type { MessagePortMain } from 'electron';

export interface CoreRpcSubscribeHandlers<TData = unknown> {
  onData: (data: TData) => void;
  onError?: ((error: TRPCError) => void) | undefined;
  /** Called after an underlying reconnect, account switch, or backend swap when live state should resync. */
  onReset?: (() => void) | undefined;
}

/** Transport-agnostic core-router RPC facade shared across local MessagePort and remote HTTP/2 backends. */
export interface CoreRpcClient {
  query<TOutput = unknown>(path: string, input?: unknown, signal?: AbortSignal): Promise<TOutput>;
  mutate<TOutput = unknown>(path: string, input?: unknown, signal?: AbortSignal): Promise<TOutput>;
  subscribe<TData = unknown>(path: string, input: unknown, handlers: CoreRpcSubscribeHandlers<TData>): () => void;
}

type TRPCErrorCode = TRPCError['code'];

const validErrorCodes = new Set<TRPCErrorCode>([
  'BAD_REQUEST',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'TIMEOUT',
  'CONFLICT',
  'PRECONDITION_FAILED',
  'PAYLOAD_TOO_LARGE',
  'TOO_MANY_REQUESTS',
  'CLIENT_CLOSED_REQUEST',
  'INTERNAL_SERVER_ERROR',
  'BAD_GATEWAY',
  'SERVICE_UNAVAILABLE',
]);

export function mapCoreRpcError(raw: unknown, fallbackMessage = '操作失败，请稍后重试'): TRPCError {
  if (raw instanceof TRPCError) return raw;
  if (raw instanceof Http2TransportError) {
    const code = raw.code === 'INCOMPATIBLE_PROTOCOL' ? 'PRECONDITION_FAILED' : raw.code;
    return new TRPCError({ code, message: raw.message });
  }
  if (raw && typeof raw === 'object') {
    const shape = raw as { message?: unknown; data?: { code?: unknown } };
    const code =
      typeof shape.data?.code === 'string' && validErrorCodes.has(shape.data.code as TRPCErrorCode)
        ? (shape.data.code as TRPCErrorCode)
        : 'INTERNAL_SERVER_ERROR';
    const message = typeof shape.message === 'string' && shape.message ? shape.message : fallbackMessage;
    return new TRPCError({ code, message });
  }
  if (raw instanceof Error && raw.message) {
    return new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: raw.message });
  }
  return new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: fallbackMessage });
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: TRPCError) => void;
  cleanupAbort: () => void;
}

interface ActivePortSubscription {
  handlers: CoreRpcSubscribeHandlers<unknown>;
}

/**
 * Persistent multiplexed core-router client over a single `MessagePortMain` to the colocated account process.
 * Supports concurrent queries, mutations (with `AbortSignal`), and long-lived subscriptions.
 */
export class PortCoreRpcSession implements CoreRpcClient {
  private readonly port: MessagePortMain;
  private readonly onCloseCallback: (() => void) | undefined;
  private readonly pending = new Map<number, PendingCall>();
  private readonly subscriptions = new Map<number, ActivePortSubscription>();
  private nextId = 1;
  private closed = false;

  constructor(port: MessagePortMain, onClose?: () => void) {
    this.port = port;
    this.onCloseCallback = onClose;

    port.on('message', (event) => {
      const message = event.data as PortServerMessage;
      const sub = this.subscriptions.get(message.id);
      if (sub) {
        if (message.kind === 'data') {
          sub.handlers.onData(message.data);
          return;
        }
        this.subscriptions.delete(message.id);
        if (message.kind === 'error') {
          sub.handlers.onError?.(mapCoreRpcError(message.error));
        }
        return;
      }

      const call = this.pending.get(message.id);
      if (!call) return;
      this.pending.delete(message.id);
      call.cleanupAbort();
      if (message.kind === 'result') {
        call.resolve(message.data);
      } else if (message.kind === 'error') {
        call.reject(mapCoreRpcError(message.error));
      } else {
        call.reject(new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: '账号进程响应异常' }));
      }
    });

    port.on('close', () => {
      this.handleClosed();
    });

    port.start();
  }

  get isClosed(): boolean {
    return this.closed;
  }

  query<TOutput = unknown>(path: string, input?: unknown, signal?: AbortSignal): Promise<TOutput> {
    return this.call<TOutput>('query', path, input, signal);
  }

  mutate<TOutput = unknown>(path: string, input?: unknown, signal?: AbortSignal): Promise<TOutput> {
    return this.call<TOutput>('mutation', path, input, signal);
  }

  subscribe<TData = unknown>(path: string, input: unknown, handlers: CoreRpcSubscribeHandlers<TData>): () => void {
    if (this.closed) {
      return () => {};
    }
    const id = this.nextId++;
    this.subscriptions.set(id, { handlers: handlers as CoreRpcSubscribeHandlers<unknown> });
    this.port.postMessage({ kind: 'request', id, type: 'subscription', path, input } satisfies PortClientMessage);
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      if (!this.subscriptions.delete(id)) return;
      if (!this.closed) {
        this.port.postMessage({ kind: 'stop', id } satisfies PortClientMessage);
      }
    };
  }

  close() {
    if (this.closed) return;
    this.handleClosed();
    this.port.close();
  }

  private call<TOutput>(
    type: Exclude<PortProcedureType, 'subscription'>,
    path: string,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<TOutput> {
    if (this.closed) {
      return Promise.reject(new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: '账号连接已断开' }));
    }
    if (signal?.aborted) {
      return Promise.reject(new TRPCError({ code: 'CLIENT_CLOSED_REQUEST', message: '请求已取消' }));
    }
    const id = this.nextId++;
    return new Promise<TOutput>((resolve, reject) => {
      const onAbort = () => {
        if (!this.pending.delete(id)) return;
        if (!this.closed) {
          this.port.postMessage({ kind: 'stop', id } satisfies PortClientMessage);
        }
        reject(new TRPCError({ code: 'CLIENT_CLOSED_REQUEST', message: '请求已取消' }));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const cleanupAbort = () => {
        signal?.removeEventListener('abort', onAbort);
      };
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        cleanupAbort,
      });
      this.port.postMessage({ kind: 'request', id, type, path, input } satisfies PortClientMessage);
    });
  }

  private handleClosed() {
    if (this.closed) return;
    this.closed = true;
    const error = new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: '账号连接已断开' });
    for (const call of this.pending.values()) {
      call.cleanupAbort();
      call.reject(error);
    }
    this.pending.clear();
    this.subscriptions.clear();
    this.onCloseCallback?.();
  }
}

/** Calls a unary core procedure over an `Http2CoreClient`, normalizing router and transport errors into `TRPCError`. */
export async function callHttp2Core<TOutput>(
  client: Http2CoreClient,
  type: 'query' | 'mutation',
  path: string,
  input?: unknown,
  signal?: AbortSignal,
): Promise<TOutput> {
  try {
    const response = await client.call(type, path, input, signal);
    if (response.ok) return response.data as TOutput;
    throw mapCoreRpcError(response.error);
  } catch (error) {
    if (signal?.aborted) {
      throw new TRPCError({ code: 'CLIENT_CLOSED_REQUEST', message: '请求已取消' });
    }
    throw mapCoreRpcError(error, '无法连接到远端服务');
  }
}
