import type { BeginFileUploadInput } from '@acidify/cecilia-core/chat-store/files';
import type {
  ImportAccountContext,
  ImportBatchInput,
  ImportBatchResult,
  ImportedConversationMeta,
  ImportFinalizeResult,
} from '@acidify/cecilia-core/model/import';
import { type Http2CoreClient, Http2TransportError } from '@acidify/cecilia-rpc/h2-client';
import type { PortClientMessage, PortServerMessage } from '@acidify/cecilia-rpc/port-protocol';
import type { FileUploadFinishEvent } from '@acidify/cecilia-rpc/routes/media';
import { TRPCError } from '@trpc/server';
import type { MessagePortMain } from 'electron';

import type { FileUploadProgressCallback, FileUploadTransport, HistoryImportTransport } from './service.ts';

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
  'INTERNAL_SERVER_ERROR',
  'BAD_GATEWAY',
  'SERVICE_UNAVAILABLE',
]);

function mapTransportCode(code: Http2TransportError['code']): TRPCErrorCode {
  return code === 'INCOMPATIBLE_PROTOCOL' ? 'PRECONDITION_FAILED' : code;
}

function transportErrorShape(error: unknown): { message: string; data: { code: TRPCErrorCode } } {
  if (error instanceof Http2TransportError) {
    return { message: error.message, data: { code: mapTransportCode(error.code) } };
  }
  return { message: '远端连接异常', data: { code: 'SERVICE_UNAVAILABLE' } };
}

function toTrpcError(raw: unknown): TRPCError {
  if (raw instanceof Http2TransportError) {
    return new TRPCError({ code: mapTransportCode(raw.code), message: raw.message });
  }
  if (raw && typeof raw === 'object') {
    const shape = raw as { message?: unknown; data?: { code?: unknown } };
    const code =
      typeof shape.data?.code === 'string' && validErrorCodes.has(shape.data.code as TRPCErrorCode)
        ? (shape.data.code as TRPCErrorCode)
        : 'INTERNAL_SERVER_ERROR';
    const message = typeof shape.message === 'string' && shape.message ? shape.message : '文件上传失败';
    return new TRPCError({ code, message });
  }
  return new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: '文件上传失败' });
}

export interface Http2PortBridgeOptions {
  /** Called when a remote subscription reports a non-resumable gap (`reset`) so the host can refresh the window. */
  onReset?: (() => void) | undefined;
}

/**
 * Bridges a renderer window's `MessagePortMain` onto a shared `Http2CoreClient` so the renderer keeps using its
 * existing `portLink` unchanged in both local fast-path and remote HTTP/2 slow-path modes.
 */
export function bridgePortToHttp2(
  port: MessagePortMain,
  client: Http2CoreClient,
  options?: Http2PortBridgeOptions,
): () => void {
  const subscriptions = new Map<number, () => void>();
  const inflightCalls = new Map<number, AbortController>();
  let closed = false;

  const send = (message: PortServerMessage) => {
    if (closed) return;
    port.postMessage(message);
  };

  const handle = (message: PortClientMessage) => {
    if (closed) return;
    if (message.kind === 'stop') {
      subscriptions.get(message.id)?.();
      subscriptions.delete(message.id);
      inflightCalls.get(message.id)?.abort();
      inflightCalls.delete(message.id);
      return;
    }

    const { id, type, path, input } = message;
    if (path === 'protocol' || path.startsWith('protocol.')) {
      send({
        kind: 'error',
        id,
        error: { message: '该接口仅允许宿主进程调用', data: { code: 'FORBIDDEN' } },
      });
      return;
    }
    if (type === 'subscription') {
      const stop = client.subscribe(path, input, {
        onData: (data) => send({ kind: 'data', id, data }),
        onError: (error) => {
          subscriptions.delete(id);
          send({ kind: 'error', id, error });
        },
        onStopped: () => {
          subscriptions.delete(id);
          send({ kind: 'stopped', id });
        },
        onReset: () => options?.onReset?.(),
      });
      subscriptions.set(id, stop);
      return;
    }

    const abort = new AbortController();
    inflightCalls.set(id, abort);
    void client
      .call(type, path, input, abort.signal)
      .then((response) => {
        if (closed || abort.signal.aborted) return;
        if (response.ok) send({ kind: 'result', id, data: response.data });
        else send({ kind: 'error', id, error: response.error });
      })
      .catch((error: unknown) => {
        if (closed || abort.signal.aborted) return;
        send({ kind: 'error', id, error: transportErrorShape(error) });
      })
      .finally(() => {
        inflightCalls.delete(id);
      });
  };

  const cleanup = () => {
    if (closed) return;
    closed = true;
    for (const stop of subscriptions.values()) stop();
    subscriptions.clear();
    for (const abort of inflightCalls.values()) abort.abort();
    inflightCalls.clear();
  };

  port.on('message', (event) => handle(event.data as PortClientMessage));
  port.on('close', cleanup);
  port.start();

  return () => {
    cleanup();
    port.close();
  };
}

/**
 * Chunked `FileUploadTransport` (slow path) backed by a multiplexed `Http2CoreClient`. Each chunk transfers as raw
 * CBOR bytes on its own HTTP/2 stream with independent flow control, without blocking concurrent RPCs or stream-0 PING.
 */
export class Http2FileUploadTransport implements FileUploadTransport {
  private readonly client: Http2CoreClient;
  private readonly abortController = new AbortController();

  constructor(client: Http2CoreClient) {
    this.client = client;
  }

  begin(input: BeginFileUploadInput): Promise<{ uploadId: string }> {
    return this.mutate<{ uploadId: string }>('media.beginFileUpload', input);
  }

  append(uploadId: string, chunk: Uint8Array): Promise<{ received: number }> {
    return this.mutate<{ received: number }>('media.appendFileChunk', { uploadId, chunk });
  }

  async finish(uploadId: string, onProgress?: FileUploadProgressCallback): Promise<{ fileId: string }> {
    let fileId: string | undefined;
    try {
      await this.client.subscribeOnce(
        'media.finishFileUpload',
        { uploadId },
        (raw) => {
          const event = raw as FileUploadFinishEvent;
          if (event.type === 'progress') onProgress?.(event.uploaded, event.total);
          else if (event.type === 'done') fileId = event.fileId;
        },
        this.abortController.signal,
      );
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      throw toTrpcError(error);
    }
    if (!fileId) {
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: '文件上传失败' });
    }
    return { fileId };
  }

  async abort(uploadId: string): Promise<void> {
    await this.mutate('media.abortFileUpload', { uploadId });
  }

  close() {
    this.abortController.abort();
  }

  private async mutate<T>(path: string, input: unknown): Promise<T> {
    try {
      const response = await this.client.call('mutation', path, input, this.abortController.signal);
      if (response.ok) return response.data as T;
      throw toTrpcError(response.error);
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      throw toTrpcError(error);
    }
  }
}

/**
 * `HistoryImportTransport` backed by a multiplexed `Http2CoreClient` for remote daemon deployments.
 */
export class Http2HistoryImportTransport implements HistoryImportTransport {
  private readonly client: Http2CoreClient;
  private readonly abortController = new AbortController();

  constructor(client: Http2CoreClient) {
    this.client = client;
  }

  getAccountContext(): Promise<ImportAccountContext> {
    return this.mutate<ImportAccountContext>('import.accountContext', undefined);
  }

  requestDbKey(meta: Uint8Array): Promise<Uint8Array> {
    return this.mutate<Uint8Array>('import.requestDbKey', { meta });
  }

  ingestBatch(input: ImportBatchInput): Promise<ImportBatchResult> {
    return this.mutate<ImportBatchResult>('import.ingestBatch', input);
  }

  finalize(conversations?: ImportedConversationMeta[]): Promise<ImportFinalizeResult> {
    return this.mutate<ImportFinalizeResult>('import.finalize', conversations ? { conversations } : undefined);
  }

  close() {
    this.abortController.abort();
  }

  private async mutate<T>(path: string, input: unknown): Promise<T> {
    try {
      const response = await this.client.call('mutation', path, input, this.abortController.signal);
      if (response.ok) return response.data as T;
      throw toTrpcError(response.error);
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      throw toTrpcError(error);
    }
  }
}
