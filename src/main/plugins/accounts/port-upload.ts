import type { BeginFileUploadInput } from '@acidify/cecilia-core/chat-store/files';
import type {
  ImportAccountContext,
  ImportBatchInput,
  ImportBatchResult,
  ImportedConversationMeta,
  ImportFinalizeResult,
} from '@acidify/cecilia-core/model/import';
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

function toTrpcError(raw: unknown, fallbackMessage = '文件上传失败'): TRPCError {
  if (raw && typeof raw === 'object') {
    const shape = raw as { message?: unknown; data?: { code?: unknown } };
    const code =
      typeof shape.data?.code === 'string' && validErrorCodes.has(shape.data.code as TRPCErrorCode)
        ? (shape.data.code as TRPCErrorCode)
        : 'INTERNAL_SERVER_ERROR';
    const message = typeof shape.message === 'string' && shape.message ? shape.message : fallbackMessage;
    return new TRPCError({ code, message });
  }
  return new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: fallbackMessage });
}

/** Runs a single unary mutation over a dedicated `MessagePortMain` and closes the port when settled. */
export function callPortMutation<T>(
  port: MessagePortMain,
  path: string,
  input: unknown,
  options?: { signal?: AbortSignal | undefined; fallbackErrorMessage?: string | undefined },
): Promise<T> {
  const signal = options?.signal;
  const fallback = options?.fallbackErrorMessage ?? '操作失败，请稍后重试';
  if (signal?.aborted) {
    port.close();
    return Promise.reject(new TRPCError({ code: 'CLIENT_CLOSED_REQUEST', message: '请求已取消' }));
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      port.close();
      cb();
    };
    const onAbort = () => {
      finish(() => reject(new TRPCError({ code: 'CLIENT_CLOSED_REQUEST', message: '请求已取消' })));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    port.on('message', (event) => {
      const message = event.data as PortServerMessage;
      if (message.id !== 1) return;
      if (message.kind === 'result') finish(() => resolve(message.data as T));
      else if (message.kind === 'error') finish(() => reject(toTrpcError(message.error, fallback)));
      else finish(() => reject(new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: '账号进程响应异常' })));
    });
    port.on('close', () => {
      finish(() => reject(new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: '账号连接已断开' })));
    });
    port.start();
    port.postMessage({ kind: 'request', id: 1, type: 'mutation', path, input } satisfies PortClientMessage);
  });
}

/**
 * Chunked `FileUploadTransport` backed by a dedicated `MessagePortMain` talking to the local account process's core
 * router. Kept inside the accounts plugin so `UploadService` stays independent of Electron MessagePorts.
 */
export class PortFileUploadTransport implements FileUploadTransport {
  private readonly port: MessagePortMain;
  private nextId = 1;
  private closed = false;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private readonly streams = new Map<
    number,
    { onData: (data: unknown) => void; resolve: () => void; reject: (error: Error) => void }
  >();

  constructor(port: MessagePortMain) {
    this.port = port;
    port.on('message', (event) => {
      const message = event.data as PortServerMessage;
      const stream = this.streams.get(message.id);
      if (stream) {
        if (message.kind === 'data') {
          stream.onData(message.data);
          return;
        }
        this.streams.delete(message.id);
        if (message.kind === 'stopped') stream.resolve();
        else if (message.kind === 'error') stream.reject(toTrpcError(message.error));
        else stream.reject(new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: '账号进程响应异常' }));
        return;
      }
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      if (message.kind === 'result') entry.resolve(message.data);
      else if (message.kind === 'error') entry.reject(toTrpcError(message.error));
      else entry.reject(new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: '账号进程响应异常' }));
    });
    port.on('close', () => {
      this.closed = true;
      const error = new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: '账号连接已断开' });
      for (const entry of this.pending.values()) entry.reject(error);
      this.pending.clear();
      for (const stream of this.streams.values()) stream.reject(error);
      this.streams.clear();
    });
    port.start();
  }

  begin(input: BeginFileUploadInput): Promise<{ uploadId: string }> {
    return this.mutate<{ uploadId: string }>('media.beginFileUpload', input);
  }

  append(uploadId: string, chunk: Uint8Array): Promise<{ received: number }> {
    return this.mutate<{ received: number }>('media.appendFileChunk', { uploadId, chunk });
  }

  async finish(uploadId: string, onProgress?: FileUploadProgressCallback): Promise<{ fileId: string }> {
    let fileId: string | undefined;
    await this.subscribeOnce('media.finishFileUpload', { uploadId }, (raw) => {
      const event = raw as FileUploadFinishEvent;
      if (event.type === 'progress') onProgress?.(event.uploaded, event.total);
      else if (event.type === 'done') fileId = event.fileId;
    });
    if (!fileId) {
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: '文件上传失败' });
    }
    return { fileId };
  }

  async abort(uploadId: string): Promise<void> {
    await this.mutate('media.abortFileUpload', { uploadId });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    const error = new TRPCError({ code: 'CLIENT_CLOSED_REQUEST', message: '上传已取消' });
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
    for (const [id, stream] of this.streams) {
      this.port.postMessage({ kind: 'stop', id } satisfies PortClientMessage);
      stream.reject(error);
    }
    this.streams.clear();
    this.port.close();
  }

  private subscribeOnce(path: string, input: unknown, onData: (data: unknown) => void): Promise<void> {
    if (this.closed) {
      return Promise.reject(new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: '账号连接已断开' }));
    }
    const id = this.nextId++;
    return new Promise<void>((resolve, reject) => {
      this.streams.set(id, { onData, resolve, reject });
      this.port.postMessage({ kind: 'request', id, type: 'subscription', path, input } satisfies PortClientMessage);
    });
  }

  private mutate<T>(path: string, input: unknown): Promise<T> {
    if (this.closed) {
      return Promise.reject(new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: '账号连接已断开' }));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
      });
      this.port.postMessage({ kind: 'request', id, type: 'mutation', path, input } satisfies PortClientMessage);
    });
  }
}

/**
 * Dedicated `HistoryImportTransport` backed by a persistent `MessagePortMain` talking to the local account process's
 * core router, avoiding per-batch port churn during multi-thousand-message imports.
 */
export class PortHistoryImportTransport implements HistoryImportTransport {
  private readonly port: MessagePortMain;
  private nextId = 1;
  private closed = false;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  constructor(port: MessagePortMain) {
    this.port = port;
    port.on('message', (event) => {
      const message = event.data as PortServerMessage;
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      if (message.kind === 'result') entry.resolve(message.data);
      else if (message.kind === 'error') entry.reject(toTrpcError(message.error, '历史记录导入失败'));
      else entry.reject(new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: '账号进程响应异常' }));
    });
    port.on('close', () => {
      this.closed = true;
      const error = new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: '账号连接已断开' });
      for (const entry of this.pending.values()) entry.reject(error);
      this.pending.clear();
    });
    port.start();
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
    if (this.closed) return;
    this.closed = true;
    const error = new TRPCError({ code: 'CLIENT_CLOSED_REQUEST', message: '导入已取消' });
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
    this.port.close();
  }

  private mutate<T>(path: string, input: unknown): Promise<T> {
    if (this.closed) {
      return Promise.reject(new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: '账号连接已断开' }));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
      });
      this.port.postMessage({ kind: 'request', id, type: 'mutation', path, input } satisfies PortClientMessage);
    });
  }
}
