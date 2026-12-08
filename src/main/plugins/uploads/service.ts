import { type Logger, serviceToken } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';

import type { AccountBackend } from '#main/plugins/accounts/service.ts';
import type { WindowService } from '#main/plugins/window/service.ts';
import type { PickedFile, PickFilesOptions, StartUploadRequest } from '#main/shell-rpc.ts';

import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';

/** Size of each chunk streamed from the desktop host to the account backend. */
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

    // Local all-in-one fast path: when `account` runs colocated on the same machine, hand the dialog-authorized host
    // path over the trusted control channel so large files stream straight from disk without IPC copying or a
    // duplicate `.tmp` file. Remote deployments return `false` here and fall back to the chunked transport below.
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

  /** Transport-agnostic single-pass chunked upload to the active account backend (slow path). */
  private async uploadViaChunks(
    peer: StartUploadRequest['peer'],
    filePath: string,
    fileName: string,
    size: number,
    folderId?: string,
  ): Promise<{ fileId: string }> {
    const transport = this.accounts.openFileUploadTransport();
    if (!transport) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: '尚未登录' });
    }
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
      for await (const raw of stream) {
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        if (buf.byteLength === 0) continue;
        const chunk = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        await transport.append(uploadId, chunk);
        sent += buf.byteLength;
      }
      if (sent !== size) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: '文件在上传过程中发生变化，请重试' });
      }
      const finished = await transport.finish(uploadId);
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
