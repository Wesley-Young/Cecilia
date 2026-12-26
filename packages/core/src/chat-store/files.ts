import type { ChatClient, FileUploadResult, FileUploadTarget } from '#core/client/service.ts';
import type { ContactService } from '#core/contacts/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import { isSendableDatalinePeer, type Peer } from '#core/model/peer.ts';

import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { type FileHandle, mkdir, open, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** Maximum bytes accepted in one `append` RPC chunk. */
export const maxUploadChunkSize = 2 * 1024 * 1024;
/** Abandon an unfinished staged upload if no chunk arrives for this long. */
const sessionIdleTimeoutMs = 5 * 60 * 1000;
/** Cap concurrent staged uploads to bound temporary disk usage inside the account profile. */
const maxConcurrentSessions = 16;

export interface BeginFileUploadInput {
  peer: Peer;
  fileName: string;
  size: number;
  folderId?: string;
}

interface UploadSession {
  id: string;
  peer: Peer;
  fileName: string;
  size: number;
  folderId: string | undefined;
  tempPath: string;
  handle: FileHandle | undefined;
  received: number;
  finishing: boolean;
  idleTimer: ReturnType<typeof setTimeout>;
}

/**
 * Receives chunked outgoing files into the account's own temporary `outgoing-files/` directory so desktop clients
 * (including future remote deployments) only stream the file once, while the protocol client can still perform its
 * multi-pass hash + Highway upload locally via `StreamMediaSource`.
 */
export class FileUploadTransfer {
  private readonly ctx: ChatContext;
  private readonly client: ChatClient;
  private readonly contacts: ContactService;
  private readonly uploadsDir: string;
  private readonly onUploaded: (peer: Peer, result: FileUploadResult) => Promise<void> | void;
  private readonly sessions = new Map<string, UploadSession>();

  constructor(
    ctx: ChatContext,
    client: ChatClient,
    contacts: ContactService,
    uploadsDir: string,
    onUploaded: (peer: Peer, result: FileUploadResult) => Promise<void> | void,
  ) {
    this.ctx = ctx;
    this.client = client;
    this.contacts = contacts;
    this.uploadsDir = uploadsDir;
    this.onUploaded = onUploaded;
  }

  async begin(input: BeginFileUploadInput): Promise<{ uploadId: string }> {
    if (!this.client.self) throw new AppError('precondition_failed', '尚未登录');
    if (input.peer.scene === 'dataline' && !isSendableDatalinePeer(input.peer)) {
      throw new AppError('bad_request', '暂不支持向此设备发送文件');
    }
    if (this.contacts.isDeletedFriend(input.peer)) {
      throw new AppError('precondition_failed', '已不是好友，无法发送文件');
    }
    if (!this.uploadsDir) throw new AppError('precondition_failed', '尚未初始化账号目录');
    const fileName = input.fileName.trim();
    if (!fileName) throw new AppError('bad_request', '文件名不能为空');
    if (!Number.isSafeInteger(input.size) || input.size <= 0) {
      throw new AppError('bad_request', '不能发送空文件');
    }
    if (this.sessions.size >= maxConcurrentSessions) {
      throw new AppError('precondition_failed', '同时上传的文件过多，请稍后重试');
    }

    const id = randomBytes(16).toString('hex');
    const tempPath = join(this.uploadsDir, `${id}.tmp`);
    await mkdir(this.uploadsDir, { recursive: true });
    const handle = await open(tempPath, 'wx');
    const session: UploadSession = {
      id,
      peer: { scene: input.peer.scene, uin: input.peer.uin },
      fileName,
      size: input.size,
      folderId: input.peer.scene === 'group' ? (input.folderId ?? '/') : undefined,
      tempPath,
      handle,
      received: 0,
      finishing: false,
      idleTimer: this.armIdleTimer(id),
    };
    this.sessions.set(id, session);
    return { uploadId: id };
  }

  async append(uploadId: string, chunk: Uint8Array): Promise<{ received: number }> {
    const session = this.sessions.get(uploadId);
    if (!session || session.finishing || !session.handle) {
      throw new AppError('not_found', '上传任务不存在或已结束');
    }
    if (chunk.byteLength === 0) return { received: session.received };
    if (chunk.byteLength > maxUploadChunkSize) {
      throw new AppError('bad_request', '单个文件分片过大');
    }
    if (session.received + chunk.byteLength > session.size) {
      await this.abort(uploadId);
      throw new AppError('bad_request', '上传数据超出声明的文件大小');
    }
    clearTimeout(session.idleTimer);
    session.idleTimer = this.armIdleTimer(uploadId);
    try {
      let offset = 0;
      while (offset < chunk.byteLength) {
        const { bytesWritten } = await session.handle.write(chunk, offset, chunk.byteLength - offset);
        if (bytesWritten <= 0) throw new Error('Short write while staging upload chunk');
        offset += bytesWritten;
      }
      session.received += chunk.byteLength;
    } catch (error) {
      await this.abort(uploadId);
      throw error;
    }
    return { received: session.received };
  }

  /**
   * Runs a direct stream-backed upload without staging chunks into `outgoing-files/`, emitting the same
   * group-files invalidation and message-sync hooks as the chunked `begin`/`append`/`finish` path.
   */
  async uploadStream(target: FileUploadTarget): Promise<{ fileId: string }> {
    if (!this.client.self) throw new AppError('precondition_failed', '尚未登录');
    if (target.peer.scene === 'dataline' && !isSendableDatalinePeer(target.peer)) {
      throw new AppError('bad_request', '暂不支持向此设备发送文件');
    }
    const result = await this.client.uploadFile(target);
    if (target.peer.scene === 'group') {
      this.ctx.emit('store/group-files', { group: target.peer.uin });
    }
    await this.onUploaded(target.peer, result);
    return { fileId: result.fileId };
  }

  async finish(uploadId: string, onProgress?: (uploaded: number, total: number) => void): Promise<{ fileId: string }> {
    const session = this.sessions.get(uploadId);
    if (!session || session.finishing) {
      throw new AppError('not_found', '上传任务不存在或已结束');
    }
    session.finishing = true;
    clearTimeout(session.idleTimer);
    try {
      if (session.handle) {
        const handle = session.handle;
        session.handle = undefined;
        await handle.close();
      }
      if (session.received !== session.size) {
        throw new AppError('bad_request', '文件数据不完整');
      }
      return await this.uploadStream({
        peer: session.peer,
        fileName: session.fileName,
        size: session.size,
        openStream: () => createReadStream(session.tempPath),
        ...(session.folderId !== undefined ? { folderId: session.folderId } : {}),
        ...(onProgress ? { onProgress } : {}),
      });
    } finally {
      this.sessions.delete(uploadId);
      if (session.handle) {
        const handle = session.handle;
        session.handle = undefined;
        await handle.close().catch(() => undefined);
      }
      await rm(session.tempPath, { force: true }).catch(() => undefined);
    }
  }

  async abort(uploadId: string): Promise<void> {
    const session = this.sessions.get(uploadId);
    if (!session) return;
    this.sessions.delete(uploadId);
    clearTimeout(session.idleTimer);
    if (session.handle) {
      const handle = session.handle;
      session.handle = undefined;
      await handle.close().catch(() => undefined);
    }
    await rm(session.tempPath, { force: true }).catch(() => undefined);
  }

  /** Removes leftover staged upload files left behind by a previous interrupted run. */
  async prune(): Promise<void> {
    if (!this.uploadsDir) return;
    let names: string[];
    try {
      names = await readdir(this.uploadsDir);
    } catch {
      return;
    }
    const active = new Set([...this.sessions.keys()].map((id) => `${id}.tmp`));
    await Promise.all(
      names
        .filter((name) => name.endsWith('.tmp') && !active.has(name))
        .map((name) => rm(join(this.uploadsDir, name), { force: true })),
    );
  }

  async dispose(): Promise<void> {
    const ids = [...this.sessions.keys()];
    await Promise.all(ids.map((id) => this.abort(id)));
  }

  private armIdleTimer(uploadId: string): ReturnType<typeof setTimeout> {
    return setTimeout(() => {
      this.ctx.logger.warn(`Aborting idle staged file upload ${uploadId}`);
      void this.abort(uploadId);
    }, sessionIdleTimeoutMs);
  }
}
