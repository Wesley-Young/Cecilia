import { type Logger, serviceToken } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';

import type { AccountBackend } from '#main/plugins/accounts/service.ts';
import type { WindowService } from '#main/plugins/window/service.ts';
import type { PickedFile, PickFilesOptions, StartUploadRequest, UploadEvent, UploadPhase } from '#main/shell-rpc.ts';

import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';

/** Size of each chunk streamed from the desktop host to the account backend. */
const streamChunkSize = 512 * 1024;
/** Minimum interval between staging progress updates emitted to the renderer, in ms. */
const progressIntervalMs = 80;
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

/**
 * Owns host filesystem access for outgoing files: opens native pickers via `WindowService`, registers selected paths
 * behind opaque tokens (so the sandboxed renderer never sees host paths), and hands off uploads to `AccountBackend`
 * using either the colocated direct-path fast path or the transport-agnostic chunked slow path.
 */
export class UploadService {
  static readonly token = serviceToken<UploadService>('cecilia/UploadService');
  private readonly window: WindowService;
  private readonly accounts: AccountBackend;
  private readonly logger: Logger;
  private readonly picked = new Map<string, PickedEntry>();

  constructor(window: WindowService, accounts: AccountBackend, logger: Logger) {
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

  async *start(request: StartUploadRequest, signal?: AbortSignal): AsyncGenerator<UploadEvent> {
    if (signal?.aborted) return;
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
    const queue: UploadEvent[] = [];
    let wake: (() => void) | undefined;
    let done = false;

    const notify = () => {
      wake?.();
      wake = undefined;
    };

    const pushProgress = (phase: UploadPhase, uploaded: number, total: number) => {
      const safeTotal = total > 0 ? total : size;
      const safeUploaded = Math.min(safeTotal, Math.max(0, uploaded));
      const tail = queue.at(-1);
      if (tail?.type === 'progress' && tail.phase === phase) {
        tail.uploaded = safeUploaded;
        tail.total = safeTotal;
      } else {
        queue.push({ type: 'progress', phase, uploaded: safeUploaded, total: safeTotal });
      }
      notify();
    };

    // Local all-in-one fast path: when `account` runs colocated on the same machine, hand the dialog-authorized host
    // path over the trusted control channel so large files stream straight from disk without IPC copying or a
    // duplicate `.tmp` file. Remote deployments return `false` here and fall back to the chunked transport below.
    const useLocalFastPath = this.accounts.supportsLocalFileUpload();
    pushProgress(useLocalFastPath ? 'uploading' : 'staging', 0, size);

    const run = useLocalFastPath
      ? this.accounts.uploadLocalFile(
          {
            peer: request.peer,
            filePath: entry.path,
            fileName,
            ...(request.folderId ? { folderId: request.folderId } : {}),
          },
          (uploaded, total) => pushProgress('uploading', uploaded, total),
        )
      : this.uploadViaChunks(
          request.peer,
          entry.path,
          fileName,
          size,
          request.folderId,
          (phase, uploaded, total) => pushProgress(phase, uploaded, total),
          signal,
        );

    const task = run
      .then(({ fileId }) => {
        queue.push({ type: 'done', fileId });
        done = true;
        notify();
      })
      .catch((error: unknown) => {
        // Yield errors as terminal stream events rather than throwing over SSE so `httpSubscriptionLink` never
        // auto-retries a consumed one-shot upload token on retryable RPC codes like `BAD_GATEWAY`.
        const message = error instanceof TRPCError ? error.message : '文件上传失败';
        queue.push({ type: 'error', message });
        done = true;
        notify();
      });

    const aborted = new Promise<void>((resolve) => {
      if (signal?.aborted) resolve();
      else signal?.addEventListener('abort', () => resolve(), { once: true });
    });

    try {
      while (!signal?.aborted) {
        if (queue.length > 0) {
          const next = queue.shift();
          if (next) yield next;
          continue;
        }
        if (done) break;
        await Promise.race([new Promise<void>((resolve) => (wake = resolve)), aborted]);
        wake = undefined;
      }
    } finally {
      void task;
    }
  }

  /** Transport-agnostic single-pass chunked upload to the active account backend (slow path). */
  private async uploadViaChunks(
    peer: StartUploadRequest['peer'],
    filePath: string,
    fileName: string,
    size: number,
    folderId: string | undefined,
    onProgress: (phase: UploadPhase, uploaded: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<{ fileId: string }> {
    const transport = this.accounts.openFileUploadTransport();
    if (!transport) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: '尚未登录' });
    }
    const onAbort = () => transport.close();
    signal?.addEventListener('abort', onAbort, { once: true });
    let uploadId: string | undefined;
    try {
      const started = await transport.begin({
        peer,
        fileName,
        size,
        ...(folderId ? { folderId } : {}),
      });
      uploadId = started.uploadId;

      const stream = createReadStream(filePath, { highWaterMark: streamChunkSize });
      let sent = 0;
      let lastStagingEmit = 0;
      for await (const raw of stream) {
        if (signal?.aborted) throw new TRPCError({ code: 'CLIENT_CLOSED_REQUEST', message: '上传已取消' });
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        if (buf.byteLength === 0) continue;
        const chunk = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        await transport.append(uploadId, chunk);
        sent += buf.byteLength;
        const now = Date.now();
        if (sent >= size || lastStagingEmit === 0 || now - lastStagingEmit >= progressIntervalMs) {
          lastStagingEmit = now;
          onProgress('staging', sent, size);
        }
      }
      if (sent !== size) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: '文件在上传过程中发生变化，请重试' });
      }
      onProgress('uploading', 0, size);
      const finished = await transport.finish(uploadId, (uploaded, total) => onProgress('uploading', uploaded, total));
      uploadId = undefined;
      return finished;
    } catch (error) {
      if (uploadId) {
        await transport.abort(uploadId).catch(() => undefined);
      }
      if (error instanceof TRPCError) throw error;
      this.logger.warn(`Failed to upload local file "${fileName}"`, error);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '文件上传失败' });
    } finally {
      signal?.removeEventListener('abort', onAbort);
      transport.close();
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
