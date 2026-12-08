import { type Logger, serviceToken } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';
import type { MessagePortMain } from 'electron';

import type { PortClientMessage, PortServerMessage } from '#account/rpc/port-protocol.ts';
import type { AccountHost } from '#main/plugins/accounts/service.ts';
import type { WindowService } from '#main/plugins/window/service.ts';
import type { PickedFile, PickFilesOptions, StartUploadRequest } from '#main/shell-rpc.ts';

import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';

/** Size of each chunk streamed from the desktop host to the account process. */
const streamChunkSize = 512 * 1024;
/** Picked-file authorization tokens expire automatically if never uploaded. */
const pickedTokenTtlMs = 30 * 60 * 1000;
/** Upper bound on unreleased picked-file tokens kept in memory. */
const maxPickedEntries = 200;

interface PickedEntry {
  path: string;
  name: string;
  size: number;
  timer: ReturnType<typeof setTimeout>;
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

/** Minimal one-shot RPC client over a main-process `MessagePortMain` talking to the account process's core router. */
class AccountPortClient {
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

  mutate<T>(path: string, input: unknown): Promise<T> {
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

  close() {
    if (this.closed) return;
    this.closed = true;
    const error = new TRPCError({ code: 'CLIENT_CLOSED_REQUEST', message: '上传已取消' });
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
    this.port.close();
  }
}

/**
 * Owns host filesystem access for outgoing files: opens native pickers via `WindowService`, registers selected paths
 * behind opaque tokens (so the sandboxed renderer never sees host paths), and streams picked files in one pass to the
 * account process's chunked upload RPC (ready for remote account deployment).
 */
export class UploadService {
  static readonly token = serviceToken<UploadService>('cecilia/UploadService');
  private readonly window: WindowService;
  private readonly accounts: AccountHost;
  private readonly logger: Logger;
  private readonly picked = new Map<string, PickedEntry>();

  constructor(window: WindowService, accounts: AccountHost, logger: Logger) {
    this.window = window;
    this.accounts = accounts;
    this.logger = logger;
  }

  async pickFiles(options?: PickFilesOptions): Promise<PickedFile[]> {
    const paths = await this.window.openFileDialog(options);
    if (paths.length === 0) return [];
    const result: PickedFile[] = [];
    for (const filePath of paths) {
      try {
        const stats = await stat(filePath);
        if (!stats.isFile()) continue;
        const name = basename(filePath);
        const token = this.register(filePath, name, stats.size);
        result.push({ token, name, size: stats.size });
      } catch {
        // Ignore unreadable entries.
      }
    }
    return result;
  }

  release(tokens: readonly string[]) {
    for (const token of tokens) {
      const entry = this.picked.get(token);
      if (!entry) continue;
      clearTimeout(entry.timer);
      this.picked.delete(token);
    }
  }

  async start(request: StartUploadRequest): Promise<{ fileId: string }> {
    const entry = this.take(request.token);
    if (!entry) {
      throw new TRPCError({ code: 'NOT_FOUND', message: '所选文件已失效，请重新选择' });
    }
    let size: number;
    try {
      const stats = await stat(entry.path);
      if (!stats.isFile()) throw new Error('Not a regular file');
      size = stats.size;
    } catch {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '无法读取所选文件' });
    }
    if (size <= 0) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '不能发送空文件' });
    }

    const fileName = request.fileName?.trim() || entry.name;

    // Local all-in-one fast-path: when `account` runs as a colocated utilityProcess on the same machine, hand the
    // dialog-authorized local path over the trusted `parentPort` control channel (`control.ts`, inaccessible to the
    // sandboxed renderer) so large files stream straight from disk without IPC copying or a duplicate `.tmp` file in
    // `outgoing-files/`. Future remote account deployments skip this branch and use the chunked RPC path below.
    if (this.accounts.supportsLocalFileUpload()) {
      return this.accounts.uploadLocalFile({
        peer: request.peer,
        filePath: entry.path,
        fileName,
        ...(request.folderId ? { folderId: request.folderId } : {}),
      });
    }

    return this.uploadViaChunks(request.peer, entry.path, fileName, size, request.folderId);
  }

  /** Transport-agnostic single-pass chunked upload to the account's core router (for remote account deployments). */
  private async uploadViaChunks(
    peer: StartUploadRequest['peer'],
    filePath: string,
    fileName: string,
    size: number,
    folderId?: string,
  ): Promise<{ fileId: string }> {
    const port = this.accounts.openPort();
    if (!port) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: '尚未登录' });
    }
    const rpc = new AccountPortClient(port);
    let uploadId: string | undefined;
    try {
      const started = await rpc.mutate<{ uploadId: string }>('media.beginFileUpload', {
        peer,
        fileName,
        size,
        ...(folderId ? { folderId } : {}),
      });
      uploadId = started.uploadId;

      const stream = createReadStream(filePath, { highWaterMark: streamChunkSize });
      let sent = 0;
      for await (const raw of stream) {
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        if (buf.byteLength === 0) continue;
        const chunk = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        await rpc.mutate<{ received: number }>('media.appendFileChunk', { uploadId, chunk });
        sent += buf.byteLength;
      }
      if (sent !== size) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: '文件在上传过程中发生变化，请重试' });
      }
      const finished = await rpc.mutate<{ fileId: string }>('media.finishFileUpload', { uploadId });
      uploadId = undefined;
      return finished;
    } catch (error) {
      if (uploadId) {
        await rpc.mutate('media.abortFileUpload', { uploadId }).catch(() => undefined);
      }
      if (error instanceof TRPCError) throw error;
      this.logger.warn(`Failed to upload local file "${fileName}"`, error);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '文件上传失败' });
    } finally {
      rpc.close();
    }
  }

  dispose() {
    for (const entry of this.picked.values()) clearTimeout(entry.timer);
    this.picked.clear();
  }

  private register(path: string, name: string, size: number): string {
    while (this.picked.size >= maxPickedEntries) {
      const oldest = this.picked.keys().next().value;
      if (!oldest) break;
      this.release([oldest]);
    }
    const token = randomBytes(16).toString('hex');
    const timer = setTimeout(() => {
      this.picked.delete(token);
    }, pickedTokenTtlMs);
    this.picked.set(token, { path, name, size, timer });
    return token;
  }

  private take(token: string): PickedEntry | undefined {
    const entry = this.picked.get(token);
    if (!entry) return undefined;
    clearTimeout(entry.timer);
    this.picked.delete(token);
    return entry;
  }
}
