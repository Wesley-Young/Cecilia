import type { AnyRouter } from '@trpc/server';
import {
  callProcedure,
  getErrorShape,
  getTRPCErrorFromUnknown,
  isAsyncIterable,
} from '@trpc/server/unstable-core-do-not-import';

import type { PortClientMessage, PortServerMessage } from './port-protocol.ts';

/** Structural subset of Electron's `MessagePortMain` required to serve tRPC over a port without importing Electron. */
export interface MessagePortServerLike {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  start(): void;
  close(): void;
}

export interface PortServerOptions<TContext> {
  router: AnyRouter;
  createContext: () => TContext;
  onError?: (error: unknown, path: string) => void;
}

/**
 * Serves tRPC over one MessagePort. Values pass by structured clone, so bigint, Uint8Array and Date arrive as they
 * are, without a transformer. Returns a function that closes the port and ends its subscriptions.
 */
export function servePort<TContext>(port: MessagePortServerLike, options: PortServerOptions<TContext>): () => void {
  const { router } = options;
  const subscriptions = new Map<number, AbortController>();
  const send = (message: PortServerMessage) => port.postMessage(message);

  const handle = async (message: PortClientMessage) => {
    if (message.kind === 'stop') {
      subscriptions.get(message.id)?.abort();
      subscriptions.delete(message.id);
      return;
    }
    const { id, type, path, input } = message;
    const abort = new AbortController();
    if (type === 'subscription') subscriptions.set(id, abort);
    const ctx = options.createContext();
    try {
      const result = await callProcedure({
        router,
        path,
        type,
        ctx,
        getRawInput: async () => input,
        signal: abort.signal,
        batchIndex: 0,
      });
      if (type !== 'subscription') {
        send({ kind: 'result', id, data: result });
        return;
      }
      if (!isAsyncIterable(result)) throw new Error(`Subscription ${path} did not return an async iterable`);
      for await (const item of result) {
        if (abort.signal.aborted) break;
        send({ kind: 'data', id, data: item });
      }
      if (!abort.signal.aborted) send({ kind: 'stopped', id });
    } catch (cause) {
      if (abort.signal.aborted) return;
      const error = getTRPCErrorFromUnknown(cause);
      options.onError?.(error, path);
      send({
        kind: 'error',
        id,
        error: getErrorShape({ config: router._def._config, error, type, path, input, ctx }),
      });
    } finally {
      if (type === 'subscription') subscriptions.delete(id);
    }
  };

  const close = () => {
    for (const abort of subscriptions.values()) abort.abort();
    subscriptions.clear();
  };

  port.on('message', (event) => void handle(event.data as PortClientMessage));
  port.on('close', close);
  port.start();
  return () => {
    close();
    port.close();
  };
}

/** Tracks active `MessagePortServerLike` connections serving one `CoreRouter` inside an account process. */
export class PortRpcServer<TContext> {
  private readonly connections = new Set<() => void>();
  private readonly options: PortServerOptions<TContext>;

  constructor(options: PortServerOptions<TContext>) {
    this.options = options;
  }

  connect(port: MessagePortServerLike, createContext?: () => TContext) {
    const options = createContext ? { ...this.options, createContext } : this.options;
    const close = servePort(port, options);
    this.connections.add(close);
    port.on('close', () => this.connections.delete(close));
  }

  dispose() {
    for (const close of this.connections) close();
    this.connections.clear();
  }
}
