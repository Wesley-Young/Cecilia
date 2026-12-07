import type { KyselyService } from '@fraqjs/plugin-kysely';

import type { ChatClient, FileDownloadTarget } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import type { Peer } from '#core/model/peer.ts';
import { type FileDownloadState, fileDownloadKey } from '#core/model/segment.ts';
import type {} from './schema.ts';

import { access, type FileHandle, mkdir, open, rm } from 'node:fs/promises';
import { extname, join } from 'node:path';

/** Minimum interval between progress events for a single download, in ms. */
const progressIntervalMs = 80;

const reservedDeviceName = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/** Strips directory separators and unsafe characters so a remote file name stays a single file in Downloads. */
function sanitizeFileName(raw: string): string {
  const cleaned = raw
    .replace(/[/\\]+/g, ' ')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strip ASCII control characters from remote file names
    .replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  if (!cleaned) return 'file';
  const safe = reservedDeviceName.test(cleaned) ? `_${cleaned}` : cleaned;
  if (safe.length <= 200) return safe;
  const ext = extname(safe);
  if (ext && ext.length < 24) return `${safe.slice(0, 200 - ext.length)}${ext}`;
  return safe.slice(0, 200);
}

/** Atomically creates a new file in `dir`, appending ` (1)`, ` (2)`, ... when the name is already taken. */
async function reserveFile(dir: string, fileName: string) {
  await mkdir(dir, { recursive: true });
  const ext = extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  for (let index = 0; index < 1000; index++) {
    const candidateName = index === 0 ? fileName : `${stem} (${index})${ext}`;
    const candidatePath = join(dir, candidateName);
    try {
      const handle = await open(candidatePath, 'wx');
      return { handle, path: candidatePath, fileName: candidateName };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new AppError('conflict', '下载目录中存在过多同名文件');
}

async function writeAll(handle: FileHandle, chunk: Uint8Array) {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset);
    if (bytesWritten <= 0) throw new Error('Short write');
    offset += bytesWritten;
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

interface ActiveDownload {
  promise: Promise<{ path: string; fileName: string }>;
  state: Extract<FileDownloadState, { status: 'downloading' }>;
  controller: AbortController;
}

export interface FileDownloadRequest extends FileDownloadTarget {
  name: string;
  size: number;
}

/**
 * Streams chat file segments into the user's Downloads directory, emits progress updates, and persists completed
 * paths in `cecilia_downloaded_files`.
 */
export class FileDownloadManager {
  private readonly ctx: ChatContext;
  private readonly kysely: KyselyService;
  private readonly client: ChatClient;
  /** Default destination for downloaded chat files. */
  private readonly downloadsDir: string;
  private readonly activeDownloads = new Map<string, ActiveDownload>();

  constructor(ctx: ChatContext, kysely: KyselyService, client: ChatClient, downloadsDir: string) {
    this.ctx = ctx;
    this.kysely = kysely;
    this.client = client;
    this.downloadsDir = downloadsDir;
  }

  private get db() {
    return this.kysely.db;
  }

  /**
   * All known downloaded files plus any in-flight downloads. Persisted records whose files are no longer on disk are
   * rolled back from the database right away.
   */
  async list(): Promise<Record<string, FileDownloadState>> {
    const rows = await this.db.selectFrom('cecilia_downloaded_files').selectAll().execute();
    const checks = await Promise.all(rows.map(async (row) => ({ row, exists: await fileExists(row.path) })));
    const result: Record<string, FileDownloadState> = {};
    const missing: typeof rows = [];
    for (const { row, exists } of checks) {
      if (!exists) {
        missing.push(row);
        continue;
      }
      const key = fileDownloadKey({ scene: row.scene, uin: row.peer_uin }, row.file_id);
      result[key] = { status: 'downloaded', path: row.path, fileName: row.file_name };
    }
    if (missing.length > 0) {
      await Promise.all(
        missing.map((row) =>
          this.db
            .deleteFrom('cecilia_downloaded_files')
            .where('scene', '=', row.scene)
            .where('peer_uin', '=', row.peer_uin)
            .where('file_id', '=', row.file_id)
            .execute(),
        ),
      );
    }
    for (const [key, active] of this.activeDownloads) result[key] = active.state;
    return result;
  }

  /** Drops a persisted download record when the file is missing on disk, reverting the UI to undownloaded. */
  async forget(peer: Peer, fileId: string) {
    await this.db
      .deleteFrom('cecilia_downloaded_files')
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('file_id', '=', fileId)
      .execute();
    const key = fileDownloadKey(peer, fileId);
    if (!this.activeDownloads.has(key)) this.ctx.emit('store/download', { key, state: null });
  }

  /** Downloads a file segment into `downloadsDir`, emitting progress updates and persisting the completed path. */
  download(request: FileDownloadRequest): Promise<{ path: string; fileName: string }> {
    const key = fileDownloadKey(request.peer, request.fileId);
    const existing = this.activeDownloads.get(key);
    if (existing) return existing.promise;

    const controller = new AbortController();
    const initial: Extract<FileDownloadState, { status: 'downloading' }> = {
      status: 'downloading',
      received: 0,
      total: Math.max(0, request.size),
    };
    const active: ActiveDownload = {
      promise: Promise.resolve({ path: '', fileName: '' }),
      state: initial,
      controller,
    };
    this.activeDownloads.set(key, active);
    this.ctx.emit('store/download', { key, state: initial });

    const promise = this.runDownload(key, request, active);
    active.promise = promise;
    return promise;
  }

  dispose() {
    for (const active of this.activeDownloads.values()) active.controller.abort();
    this.activeDownloads.clear();
  }

  private async runDownload(
    key: string,
    request: FileDownloadRequest,
    active: ActiveDownload,
  ): Promise<{ path: string; fileName: string }> {
    let lastEmitted = Date.now();
    const report = (received: number, total: number, force = false) => {
      const now = Date.now();
      if (!force && now - lastEmitted < progressIntervalMs) return;
      lastEmitted = now;
      const next: Extract<FileDownloadState, { status: 'downloading' }> = { status: 'downloading', received, total };
      active.state = next;
      this.ctx.emit('store/download', { key, state: next });
    };

    let handle: FileHandle | undefined;
    let savedPath: string | undefined;
    try {
      const url = await this.client.getFileUrl(request);
      if (active.controller.signal.aborted) throw new AppError('bad_gateway', '下载已取消');

      const safeName = sanitizeFileName(request.name);
      let fileName: string;
      let received = 0;

      if (url.startsWith('data:')) {
        const match = /^data:[^;,]*;base64,([A-Za-z0-9+/=]*)$/.exec(url);
        if (!match) throw new AppError('bad_request', '无效的下载地址');
        const bytes = Buffer.from(match[1] ?? '', 'base64');
        const reserved = await reserveFile(this.downloadsDir, safeName);
        handle = reserved.handle;
        savedPath = reserved.path;
        fileName = reserved.fileName;
        // Simulate progressive transfer for mock files so the progress UI can be exercised.
        const total = Math.max(bytes.byteLength, request.size);
        const steps = 12;
        for (let step = 1; step <= steps; step++) {
          await sleep(110, active.controller.signal);
          report(Math.round((total * step) / steps), total, true);
        }
        await writeAll(handle, bytes);
        received = total;
      } else {
        let parsed: URL;
        try {
          parsed = new URL(url);
        } catch {
          throw new AppError('bad_request', '无效的下载地址');
        }
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          throw new AppError('bad_request', '无效的下载地址');
        }

        let response: Response;
        try {
          response = await fetch(parsed.href, { signal: active.controller.signal });
        } catch {
          throw new AppError('bad_gateway', '文件下载失败，请检查网络连接');
        }
        if (!response.ok || !response.body) {
          throw new AppError('bad_gateway', '文件下载失败，文件可能已过期');
        }

        const headerLength = Number(response.headers.get('content-length'));
        const contentLength = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : undefined;
        const total = contentLength ?? Math.max(0, request.size);
        if (total !== active.state.total) report(0, total, true);

        const reserved = await reserveFile(this.downloadsDir, safeName);
        handle = reserved.handle;
        savedPath = reserved.path;
        fileName = reserved.fileName;

        const reader = response.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value.byteLength === 0) continue;
            await writeAll(handle, value);
            received += value.byteLength;
            report(received, total);
          }
        } finally {
          reader.releaseLock();
        }

        if (contentLength !== undefined && received !== contentLength) {
          throw new AppError('bad_gateway', '文件下载不完整，请重试');
        }
      }

      await handle.close();
      handle = undefined;

      const downloadedAt = Math.floor(Date.now() / 1000);
      await this.db
        .insertInto('cecilia_downloaded_files')
        .values({
          scene: request.peer.scene,
          peer_uin: request.peer.uin,
          file_id: request.fileId,
          path: savedPath,
          file_name: fileName,
          size: received || request.size,
          downloaded_at: downloadedAt,
        })
        .onConflict((conflict) =>
          conflict.columns(['scene', 'peer_uin', 'file_id']).doUpdateSet({
            path: savedPath,
            file_name: fileName,
            size: received || request.size,
            downloaded_at: downloadedAt,
          }),
        )
        .execute();

      this.activeDownloads.delete(key);
      this.ctx.emit('store/download', { key, state: { status: 'downloaded', path: savedPath, fileName } });
      return { path: savedPath, fileName };
    } catch (error) {
      if (handle) await handle.close().catch(() => undefined);
      if (savedPath) await rm(savedPath, { force: true }).catch(() => undefined);
      this.activeDownloads.delete(key);
      if (!active.controller.signal.aborted) {
        await this.restoreState(key, request.peer, request.fileId).catch(() => undefined);
      }
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot download file ${request.fileId}`, error);
      throw new AppError('bad_gateway', '文件下载失败，请稍后重试');
    }
  }

  /** Restores any still-valid persisted record after a failed re-download, or rolls back to null. */
  private async restoreState(key: string, peer: Peer, fileId: string) {
    const row = await this.db
      .selectFrom('cecilia_downloaded_files')
      .selectAll()
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('file_id', '=', fileId)
      .executeTakeFirst();
    if (row && (await fileExists(row.path))) {
      this.ctx.emit('store/download', {
        key,
        state: { status: 'downloaded', path: row.path, fileName: row.file_name },
      });
      return;
    }
    if (row) {
      await this.db
        .deleteFrom('cecilia_downloaded_files')
        .where('scene', '=', peer.scene)
        .where('peer_uin', '=', peer.uin)
        .where('file_id', '=', fileId)
        .execute();
    }
    this.ctx.emit('store/download', { key, state: null });
  }
}
