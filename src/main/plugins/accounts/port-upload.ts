import { TRPCError } from '@trpc/server';
import type { MessagePortMain } from 'electron';

import type { PortClientMessage, PortServerMessage } from '#account/rpc/port-protocol.ts';
import type { BeginFileUploadInput } from '#core/chat-store/files.ts';
import type { FileUploadTransport } from './service.ts';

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

function toTrpcError(raw: unknown): TRPCError {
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

/**
 * Chunked `FileUploadTransport` backed by a dedicated `MessagePortMain` talking to the local account process's core
 * router. Kept inside the accounts plugin so `UploadService` stays independent of Electron MessagePorts.
 */
export class PortFileUploadTransport implements FileUploadTransport {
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
      else if (message.kind === 'error') entry.reject(toTrpcError(message.error));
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

  begin(input: BeginFileUploadInput): Promise<{ uploadId: string }> {
    return this.mutate<{ uploadId: string }>('media.beginFileUpload', input);
  }

  append(uploadId: string, chunk: Uint8Array): Promise<{ received: number }> {
    return this.mutate<{ received: number }>('media.appendFileChunk', { uploadId, chunk });
  }

  finish(uploadId: string): Promise<{ fileId: string }> {
    return this.mutate<{ fileId: string }>('media.finishFileUpload', { uploadId });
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
