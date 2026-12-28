import type { Peer } from '@acidify/cecilia-core/model/peer';
import { type FileDownloadState, fileDownloadKey } from '@acidify/cecilia-core/model/segment';
import { type Logger, serviceToken } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';
import { shell } from 'electron';

import { randomBytes } from 'node:crypto';
import { access, type FileHandle, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join, relative, resolve, sep } from 'node:path';

/** Minimum interval between progress events for a single download, in ms. */
const progressIntervalMs = 80;
const storeFileName = 'downloads.json';
const safeProfile = /^(mock|uin-[1-9]\d{4,10})$/;
const reservedDeviceName = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

function assertProfileId(accountId: string): string {
  if (!safeProfile.test(accountId)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的账号标识' });
  }
  return accountId;
}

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
  throw new TRPCError({ code: 'CONFLICT', message: '下载目录中存在过多同名文件' });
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

interface PersistedDownload {
  path: string;
  fileName: string;
  size: number;
  downloadedAt: number;
}

type ProfileDownloads = Record<string, PersistedDownload>;

class DownloadCancelledError extends Error {
  constructor() {
    super('Download cancelled');
  }
}

export type DownloadResult = { status: 'downloaded'; path: string; fileName: string } | { status: 'cancelled' };

interface ActiveDownload {
  promise: Promise<DownloadResult>;
  state: Extract<FileDownloadState, { status: 'downloading' }>;
  controller: AbortController;
  cancelReason?: 'user' | 'dispose';
}

export interface DownloadServiceOptions {
  downloadsDir: string;
  profilesDir: string;
}

export interface LocalDownloadRequest {
  accountId: string;
  peer: Peer;
  fileId: string;
  name: string;
  size: number;
  url: string;
  cookie?: string | undefined;
}

export interface CollectionDownloadRequest {
  accountId: string;
  cid: string;
  fileId: string;
  name: string;
  size: number;
  url: string;
  cookie?: string | undefined;
}

export function collectionDownloadKey(cid: string, fileId: string): string {
  return `collection:${cid}:${fileId}`;
}

export interface DownloadUpdate {
  accountId: string;
  key: string;
  state: FileDownloadState | null;
}

export interface DownloadedFileEntry {
  key: string;
  fileName: string;
  path: string;
  /** Actual file size on disk in bytes. */
  size: number;
  /** Unix timestamp in seconds when the download completed. */
  downloadedAt: number;
}

function parseProfileDownloads(raw: unknown): ProfileDownloads {
  if (!raw || typeof raw !== 'object') return {};
  const result: ProfileDownloads = {};
  for (const [key, item] of Object.entries(raw as Record<string, unknown>)) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Partial<PersistedDownload>;
    if (
      typeof candidate.path === 'string' &&
      candidate.path &&
      typeof candidate.fileName === 'string' &&
      candidate.fileName &&
      typeof candidate.size === 'number' &&
      Number.isFinite(candidate.size) &&
      typeof candidate.downloadedAt === 'number' &&
      Number.isFinite(candidate.downloadedAt)
    ) {
      result[key] = {
        path: candidate.path,
        fileName: candidate.fileName,
        size: candidate.size,
        downloadedAt: candidate.downloadedAt,
      };
    }
  }
  return result;
}

/**
 * Local client-side file download manager owned by the main process. Streams files directly into the OS Downloads
 * directory without routing through the proxy session, stores per-profile records under
 * `profilesDir/<accountId>/downloads.json`, emits progress updates, and reveals saved files in the file manager.
 */
export class DownloadService {
  static readonly token = serviceToken<DownloadService>('cecilia/DownloadService');
  private readonly downloadsDir: string;
  private readonly profilesDir: string;
  private readonly logger: Logger;
  private readonly recordsByProfile = new Map<string, ProfileDownloads>();
  private readonly writeChains = new Map<string, Promise<void>>();
  private readonly activeDownloads = new Map<string, ActiveDownload>();
  private readonly listeners = new Set<(update: DownloadUpdate | null) => void>();

  constructor(options: DownloadServiceOptions, logger: Logger) {
    this.downloadsDir = resolve(options.downloadsDir);
    this.profilesDir = resolve(options.profilesDir);
    this.logger = logger;
  }

  onUpdate(listener: (update: DownloadUpdate | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(update: DownloadUpdate) {
    for (const listener of this.listeners) listener(update);
  }

  private activeKey(profileId: string, key: string): string {
    return `${profileId}\0${key}`;
  }

  private profileDirOf(profileId: string): string {
    return join(this.profilesDir, profileId);
  }

  private storeFileOf(profileId: string): string {
    return join(this.profileDirOf(profileId), storeFileName);
  }

  private async readProfileFromDisk(profileId: string): Promise<ProfileDownloads> {
    await (this.writeChains.get(profileId) ?? Promise.resolve()).catch(() => undefined);
    try {
      const raw = await readFile(this.storeFileOf(profileId), 'utf8');
      const parsed = parseProfileDownloads(JSON.parse(raw));
      this.recordsByProfile.set(profileId, parsed);
      return parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.logger.warn(`Failed to read downloads index for ${profileId}; starting fresh`, error);
      }
      const empty: ProfileDownloads = {};
      this.recordsByProfile.set(profileId, empty);
      return empty;
    }
  }

  private async ensureProfileLoaded(profileId: string): Promise<ProfileDownloads> {
    const cached = this.recordsByProfile.get(profileId);
    if (cached) return cached;
    return this.readProfileFromDisk(profileId);
  }

  private persistProfile(profileId: string, records: ProfileDownloads): Promise<void> {
    const snapshot = JSON.stringify(records, null, 2);
    const previous = this.writeChains.get(profileId) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const dir = this.profileDirOf(profileId);
        await mkdir(dir, { recursive: true });
        const tmp = join(dir, `.${storeFileName}.${randomBytes(6).toString('hex')}.tmp`);
        await writeFile(tmp, `${snapshot}\n`, 'utf8');
        await rename(tmp, this.storeFileOf(profileId));
      })
      .catch((error: unknown) => {
        this.logger.warn(`Failed to persist downloads index for ${profileId}`, error);
      });
    this.writeChains.set(profileId, next);
    return next;
  }

  /**
   * All known downloaded files for `accountId` plus any in-flight downloads. Persisted records whose files are no
   * longer on disk are pruned right away.
   */
  async list(accountId: string): Promise<Record<string, FileDownloadState>> {
    const profileId = assertProfileId(accountId);
    const saved = await this.readProfileFromDisk(profileId);
    const result: Record<string, FileDownloadState> = {};
    const entries = Object.entries(saved);
    if (entries.length > 0) {
      const checks = await Promise.all(
        entries.map(async ([key, record]) => ({ key, record, exists: await fileExists(record.path) })),
      );
      let pruned = false;
      for (const { key, record, exists } of checks) {
        if (!exists) {
          delete saved[key];
          pruned = true;
          continue;
        }
        result[key] = { status: 'downloaded', path: record.path, fileName: record.fileName };
      }
      if (pruned) void this.persistProfile(profileId, saved);
    }
    const prefix = `${profileId}\0`;
    for (const [compoundKey, active] of this.activeDownloads) {
      if (compoundKey.startsWith(prefix)) {
        result[compoundKey.slice(prefix.length)] = active.state;
      }
    }
    return result;
  }

  /**
   * Returns all existing downloaded files recorded for `accountId`, newest first, pruning any records whose files
   * have been deleted or moved outside Downloads.
   */
  async listEntries(accountId: string): Promise<DownloadedFileEntry[]> {
    const profileId = assertProfileId(accountId);
    const saved = await this.readProfileFromDisk(profileId);
    const entries = Object.entries(saved);
    if (entries.length === 0) return [];

    const checks = await Promise.all(
      entries.map(async ([key, record]) => {
        try {
          const info = await stat(record.path);
          if (!info.isFile()) return { key, record, size: null };
          return { key, record, size: info.size };
        } catch {
          return { key, record, size: null };
        }
      }),
    );

    const result: DownloadedFileEntry[] = [];
    let pruned = false;
    for (const { key, record, size } of checks) {
      if (size === null) {
        delete saved[key];
        pruned = true;
        continue;
      }
      result.push({
        key,
        fileName: record.fileName,
        path: record.path,
        size,
        downloadedAt: record.downloadedAt,
      });
    }
    if (pruned) void this.persistProfile(profileId, saved);
    result.sort((a, b) => b.downloadedAt - a.downloadedAt || a.fileName.localeCompare(b.fileName));
    return result;
  }

  /** Moves a recorded downloaded file in Downloads to the OS Trash and removes its tracking record. */
  async trash(accountId: string, key: string): Promise<void> {
    const profileId = assertProfileId(accountId);
    const saved = await this.ensureProfileLoaded(profileId);
    const record = saved[key];
    if (!record) return;

    const resolved = resolve(record.path);
    const rel = relative(this.downloadsDir, resolved);
    if (!rel || rel.startsWith('..') || rel.includes(sep) || resolved === this.downloadsDir) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的文件路径' });
    }

    if (await fileExists(resolved)) {
      try {
        await shell.trashItem(resolved);
      } catch (error) {
        this.logger.warn(`Cannot move downloaded file to trash (${resolved})`, error);
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '无法移到废纸篓，文件可能正被占用' });
      }
    }

    delete saved[key];
    await this.persistProfile(profileId, saved);
    if (!this.activeDownloads.has(this.activeKey(profileId, key))) {
      this.emit({ accountId: profileId, key, state: null });
    }
  }

  /** Drops a persisted download record when the file is missing on disk, reverting the UI to undownloaded. */
  async forget(accountId: string, peer: Peer, fileId: string): Promise<void> {
    const profileId = assertProfileId(accountId);
    const key = fileDownloadKey(peer, fileId);
    const saved = await this.ensureProfileLoaded(profileId);
    if (key in saved) {
      delete saved[key];
      await this.persistProfile(profileId, saved);
    }
    if (!this.activeDownloads.has(this.activeKey(profileId, key))) {
      this.emit({ accountId: profileId, key, state: null });
    }
  }

  /** Reveals a downloaded file in the system file manager; only direct children of Downloads are accepted. */
  async reveal(targetPath: string): Promise<void> {
    const resolved = resolve(targetPath);
    const rel = relative(this.downloadsDir, resolved);
    if (!rel || rel.startsWith('..') || rel.includes(sep) || resolved === this.downloadsDir) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的文件路径' });
    }
    try {
      await access(resolved);
    } catch {
      throw new TRPCError({ code: 'NOT_FOUND', message: '文件已不存在，请重新下载' });
    }
    shell.showItemInFolder(resolved);
  }

  /** Downloads a file from `request.url` directly into `downloadsDir`, emitting progress and persisting its path. */
  start(request: LocalDownloadRequest): Promise<DownloadResult> {
    return this.startByKey(
      request.accountId,
      fileDownloadKey(request.peer, request.fileId),
      request.fileId,
      request.name,
      request.size,
      request.url,
      request.cookie,
    );
  }

  /** Downloads a QQ Collection attachment into `downloadsDir`, forwarding its download cookie when present. */
  startCollection(request: CollectionDownloadRequest): Promise<DownloadResult> {
    return this.startByKey(
      request.accountId,
      collectionDownloadKey(request.cid, request.fileId),
      request.fileId,
      request.name,
      request.size,
      request.url,
      request.cookie,
    );
  }

  /** Cancels an in-flight download, removes any partial file, and restores the prior download state. */
  async cancel(accountId: string, key: string): Promise<void> {
    const profileId = assertProfileId(accountId);
    const compoundKey = this.activeKey(profileId, key);
    const active = this.activeDownloads.get(compoundKey);
    if (!active) return;
    active.cancelReason = 'user';
    this.activeDownloads.delete(compoundKey);
    active.controller.abort();
    await this.restoreState(profileId, key);
  }

  private startByKey(
    accountId: string,
    key: string,
    fileId: string,
    name: string,
    size: number,
    url: string,
    cookie?: string,
  ): Promise<DownloadResult> {
    const profileId = assertProfileId(accountId);
    const compoundKey = this.activeKey(profileId, key);
    const existing = this.activeDownloads.get(compoundKey);
    if (existing) return existing.promise;

    const controller = new AbortController();
    const initial: Extract<FileDownloadState, { status: 'downloading' }> = {
      status: 'downloading',
      received: 0,
      total: Math.max(0, size),
    };
    const active: ActiveDownload = {
      promise: Promise.resolve({ status: 'cancelled' }),
      state: initial,
      controller,
    };
    this.activeDownloads.set(compoundKey, active);
    this.emit({ accountId: profileId, key, state: initial });

    const promise = this.runDownload(
      { accountId: profileId, fileId, name, size, url, cookie },
      key,
      compoundKey,
      active,
    );
    active.promise = promise;
    return promise;
  }

  async dispose() {
    for (const active of this.activeDownloads.values()) {
      active.cancelReason = 'dispose';
      active.controller.abort();
    }
    this.activeDownloads.clear();
    for (const listener of this.listeners) listener(null);
    this.listeners.clear();
    await Promise.all([...this.writeChains.values()].map((chain) => chain.catch(() => undefined)));
  }

  private async runDownload(
    request: {
      accountId: string;
      fileId: string;
      name: string;
      size: number;
      url: string;
      cookie?: string | undefined;
    },
    key: string,
    compoundKey: string,
    active: ActiveDownload,
  ): Promise<DownloadResult> {
    const profileId = request.accountId;
    let lastEmitted = Date.now();
    const report = (received: number, total: number, force = false) => {
      if (active.controller.signal.aborted || this.activeDownloads.get(compoundKey) !== active) return;
      const now = Date.now();
      if (!force && now - lastEmitted < progressIntervalMs) return;
      lastEmitted = now;
      const next: Extract<FileDownloadState, { status: 'downloading' }> = { status: 'downloading', received, total };
      active.state = next;
      this.emit({ accountId: profileId, key, state: next });
    };

    let handle: FileHandle | undefined;
    let savedPath: string | undefined;
    try {
      const safeName = sanitizeFileName(request.name);
      let fileName: string;
      let received = 0;

      if (request.url.startsWith('data:')) {
        const match = /^data:[^;,]*;base64,([A-Za-z0-9+/=]*)$/.exec(request.url);
        if (!match) throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的下载地址' });
        const bytes = Buffer.from(match[1] ?? '', 'base64');
        if (active.controller.signal.aborted) throw new DownloadCancelledError();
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
        if (active.controller.signal.aborted) throw new DownloadCancelledError();
        await writeAll(handle, bytes);
        received = total;
      } else {
        let parsed: URL;
        try {
          parsed = new URL(request.url);
        } catch {
          throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的下载地址' });
        }
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的下载地址' });
        }

        let response: Response;
        const headers: Record<string, string> = {};
        if (request.cookie) headers.cookie = request.cookie;
        try {
          response = await fetch(parsed.href, {
            signal: active.controller.signal,
            ...(request.cookie ? { headers } : {}),
          });
        } catch {
          if (active.controller.signal.aborted) throw new DownloadCancelledError();
          throw new TRPCError({ code: 'BAD_GATEWAY', message: '文件下载失败，请检查网络连接' });
        }
        if (active.controller.signal.aborted) throw new DownloadCancelledError();
        if (!response.ok || !response.body) {
          throw new TRPCError({ code: 'BAD_GATEWAY', message: '文件下载失败，文件可能已过期' });
        }

        const headerLength = Number(response.headers.get('content-length'));
        const contentLength = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : undefined;
        const total = contentLength ?? Math.max(0, request.size);
        if (total !== active.state.total) report(0, total, true);

        if (active.controller.signal.aborted) throw new DownloadCancelledError();
        const reserved = await reserveFile(this.downloadsDir, safeName);
        handle = reserved.handle;
        savedPath = reserved.path;
        fileName = reserved.fileName;

        const reader = response.body.getReader();
        try {
          while (true) {
            if (active.controller.signal.aborted) throw new DownloadCancelledError();
            const { done, value } = await reader.read();
            if (active.controller.signal.aborted) throw new DownloadCancelledError();
            if (done) break;
            if (value.byteLength === 0) continue;
            await writeAll(handle, value);
            received += value.byteLength;
            report(received, total);
          }
        } finally {
          if (active.controller.signal.aborted) await reader.cancel().catch(() => undefined);
          reader.releaseLock();
        }

        if (contentLength !== undefined && received !== contentLength) {
          throw new TRPCError({ code: 'BAD_GATEWAY', message: '文件下载不完整，请重试' });
        }
      }

      if (active.controller.signal.aborted) throw new DownloadCancelledError();
      await handle.close();
      handle = undefined;
      if (active.controller.signal.aborted) throw new DownloadCancelledError();

      const downloadedAt = Math.floor(Date.now() / 1000);
      const saved = await this.ensureProfileLoaded(profileId);
      if (active.controller.signal.aborted) throw new DownloadCancelledError();
      saved[key] = {
        path: savedPath,
        fileName,
        size: received || request.size,
        downloadedAt,
      };
      await this.persistProfile(profileId, saved);

      if (this.activeDownloads.get(compoundKey) === active) {
        this.activeDownloads.delete(compoundKey);
      }
      this.emit({ accountId: profileId, key, state: { status: 'downloaded', path: savedPath, fileName } });
      return { status: 'downloaded', path: savedPath, fileName };
    } catch (error) {
      if (handle) await handle.close().catch(() => undefined);
      if (savedPath) await rm(savedPath, { force: true }).catch(() => undefined);
      const stillActive = this.activeDownloads.get(compoundKey) === active;
      if (stillActive) this.activeDownloads.delete(compoundKey);
      const cancelled =
        active.cancelReason !== undefined ||
        error instanceof DownloadCancelledError ||
        active.controller.signal.aborted;
      if (cancelled) {
        if (active.cancelReason !== 'dispose' && stillActive) {
          await this.restoreState(profileId, key).catch(() => undefined);
        }
        return { status: 'cancelled' };
      }
      if (stillActive) {
        await this.restoreState(profileId, key).catch(() => undefined);
      }
      if (error instanceof TRPCError) throw error;
      this.logger.warn(`Cannot download file ${request.fileId}`, error);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '文件下载失败，请稍后重试' });
    }
  }

  /** Restores any still-valid persisted record after a failed or cancelled download, or rolls back to null. */
  private async restoreState(profileId: string, key: string) {
    const compoundKey = this.activeKey(profileId, key);
    const saved = await this.ensureProfileLoaded(profileId);
    if (this.activeDownloads.has(compoundKey)) return;
    const record = saved[key];
    if (record && (await fileExists(record.path))) {
      if (this.activeDownloads.has(compoundKey)) return;
      this.emit({
        accountId: profileId,
        key,
        state: { status: 'downloaded', path: record.path, fileName: record.fileName },
      });
      return;
    }
    if (record) {
      delete saved[key];
      await this.persistProfile(profileId, saved);
    }
    if (this.activeDownloads.has(compoundKey)) return;
    this.emit({ accountId: profileId, key, state: null });
  }
}
