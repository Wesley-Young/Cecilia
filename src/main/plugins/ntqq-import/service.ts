import { peerKey } from '@acidify/cecilia-core/model/peer';
import { type Logger, serviceToken } from '@fraqjs/kernel';

import type { AccountBackend } from '#main/plugins/accounts/service.ts';
import type { MediaCacheService } from '#main/plugins/media/service.ts';
import type { WindowService } from '#main/plugins/window/service.ts';
import { computeNtQqDirName, detectLocalNtqqSource, inspectNtqqSource } from './discovery.ts';
import {
  countNtqqMessages,
  LocalMediaIndex,
  type LocalMediaJob,
  loadIdentityData,
  streamNtqqMessageBatches,
} from './mapper.ts';
import type {
  NtqqDetectResult,
  NtqqImportOptions,
  NtqqImportProgress,
  NtqqImportSummary,
  NtqqSourceInfo,
} from './schema.ts';
import { decryptNtDbToPlaintext, readNtDbExtHeader } from './sqlcipher.ts';

import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export interface NtqqImportPluginOptions {
  mock: boolean;
}

function emptySummary(): NtqqImportSummary {
  return {
    totalRead: 0,
    inserted: 0,
    skipped: 0,
    reactionsInserted: 0,
    conversationsCreated: 0,
    mediaImported: 0,
    mediaSkipped: 0,
    unresolvedSkipped: 0,
  };
}

function idleProgress(): NtqqImportProgress {
  return {
    phase: 'idle',
    current: 0,
    total: 0,
    detail: '',
    summary: emptySummary(),
  };
}

/**
 * Main-process orchestrator for importing historical chat records from local original NTQQ SQLCipher databases into
 * the currently signed-in Cecilia account. Decrypted plaintext databases live strictly inside an OS temp directory
 * created per run and are removed unconditionally in `finally`.
 */
export class NtqqImportService {
  static readonly token = serviceToken<NtqqImportService>('cecilia/NtqqImportService');
  private readonly accounts: AccountBackend;
  private readonly media: MediaCacheService;
  private readonly window: WindowService;
  private readonly logger: Logger;
  private readonly mock: boolean;
  private readonly listeners = new Set<(progress: NtqqImportProgress | null) => void>();
  private state: NtqqImportProgress = idleProgress();
  private running: AbortController | null = null;

  constructor(
    options: NtqqImportPluginOptions,
    accounts: AccountBackend,
    media: MediaCacheService,
    window: WindowService,
    logger: Logger,
  ) {
    this.mock = options.mock;
    this.accounts = accounts;
    this.media = media;
    this.window = window;
    this.logger = logger;
  }

  getProgress(): NtqqImportProgress {
    return { ...this.state, summary: { ...this.state.summary } };
  }

  onProgress(listener: (progress: NtqqImportProgress | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(next: NtqqImportProgress) {
    this.state = next;
    const snapshot = this.getProgress();
    for (const listener of this.listeners) listener(snapshot);
  }

  private async getSignedInAccountContext() {
    if (this.mock) {
      throw new Error('模拟账号不支持导入');
    }
    const activeId = this.accounts.getAccountsState().activeId;
    if (!activeId) {
      throw new Error('请先登录账号');
    }
    const transport = this.accounts.openHistoryImportTransport();
    if (!transport) {
      throw new Error('账号未连接');
    }
    try {
      const account = await transport.getAccountContext();
      return { accountId: activeId, account };
    } finally {
      transport.close();
    }
  }

  /** Auto-detects the local original NTQQ data directory matching the active signed-in Cecilia account. */
  async detect(): Promise<NtqqDetectResult> {
    if (this.mock) {
      return {
        uin: null,
        expectedDirName: null,
        detected: null,
        unavailableReason: '模拟账号不支持导入',
      };
    }
    try {
      const { account } = await this.getSignedInAccountContext();
      const expectedDirName = computeNtQqDirName(account.uid);
      const detected = await detectLocalNtqqSource(account.uin, account.uid);
      return {
        uin: account.uin,
        expectedDirName,
        detected,
      };
    } catch (error) {
      return {
        uin: null,
        expectedDirName: null,
        detected: null,
        unavailableReason: error instanceof Error ? error.message : '请先登录账号',
      };
    }
  }

  /** Opens a native directory picker for the user to manually locate an NTQQ data directory (`nt_qq_*` or `nt_db`). */
  async pickSource(): Promise<{ cancelled: boolean; source?: NtqqSourceInfo | undefined }> {
    const chosen = await this.window.openDirectoryDialog({ title: '选择原版 QQ 数据目录' });
    if (!chosen) return { cancelled: true };
    const source = await this.inspectSource(chosen);
    return { cancelled: false, source };
  }

  /** Validates a user-provided NTQQ directory or `nt_msg.db` path against the signed-in account. */
  async inspectSource(sourcePath: string): Promise<NtqqSourceInfo> {
    let expectedDirName: string | null = null;
    let expectedUin: number | null = null;
    try {
      const { account } = await this.getSignedInAccountContext();
      expectedDirName = computeNtQqDirName(account.uid);
      expectedUin = account.uin;
    } catch {
      // Allow inspecting the path even if context lookup fails; `start` will enforce online state.
    }
    return inspectNtqqSource(sourcePath, expectedDirName, expectedUin);
  }

  /** Starts an asynchronous import run if none is active, streaming progress via `onProgress`. */
  async start(options: NtqqImportOptions): Promise<NtqqImportProgress> {
    if (this.running) {
      throw new Error('正在导入中');
    }
    if (!options.includeFriends && !options.includeGroups && !options.includeDataline) {
      throw new Error('请至少选择一项内容');
    }

    const { accountId, account } = await this.getSignedInAccountContext();
    const expectedDirName = computeNtQqDirName(account.uid);
    const source = await inspectNtqqSource(options.sourcePath, expectedDirName, account.uin);

    const controller = new AbortController();
    this.running = controller;
    const summary = emptySummary();

    this.emit({
      phase: 'requesting-key',
      current: 0,
      total: 0,
      detail: '',
      summary,
    });

    void this.runImport(accountId, account, source, options, summary, controller.signal)
      .catch((error) => {
        if (controller.signal.aborted) {
          this.emit({
            phase: 'cancelled',
            current: this.state.current,
            total: this.state.total,
            detail: '已导入的内容会保留',
            summary,
          });
          return;
        }
        const message = error instanceof Error ? error.message : '导入失败';
        this.logger.warn(`NTQQ history import failed: ${message}`);
        this.emit({
          phase: 'error',
          current: this.state.current,
          total: this.state.total,
          detail: message,
          summary,
          error: message,
        });
      })
      .finally(() => {
        this.running = null;
      });

    return this.getProgress();
  }

  /** Cancels the currently running import task, if any. */
  cancel(): NtqqImportProgress {
    if (this.running) {
      this.running.abort();
    }
    return this.getProgress();
  }

  private async runImport(
    accountId: string,
    account: { uin: number; uid: string; nickname: string },
    source: NtqqSourceInfo,
    options: NtqqImportOptions,
    summary: NtqqImportSummary,
    signal: AbortSignal,
  ): Promise<void> {
    const tempDir = await mkdtemp(join(tmpdir(), 'cecilia-ntqq-import-'));
    const transport = this.accounts.openHistoryImportTransport();
    if (!transport) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      throw new Error('账号未连接');
    }
    try {
      const header = await readNtDbExtHeader(source.msgDbPath);
      if (signal.aborted) throw new Error('导入已取消');

      // Request plaintext SQLCipher key via OidbSvcTrpcTcp.0xcde_2; never log key bytes.
      const keyBytes = await transport.requestDbKey(header.psKey);
      if (keyBytes.byteLength === 0) {
        throw new Error('密钥获取失败，请确认目录属于当前账号');
      }
      if (signal.aborted) throw new Error('导入已取消');

      // Decrypt nt_msg.db and optional companion DBs into tempDir.
      const dbDir = dirname(source.msgDbPath);
      const plainMsgPath = join(tempDir, 'nt_msg.db');
      const plainProfilePath = join(tempDir, 'profile_info.db');
      const plainGroupPath = join(tempDir, 'group_info.db');
      const srcProfilePath = join(dbDir, 'profile_info.db');
      const srcGroupPath = join(dbDir, 'group_info.db');

      this.emit({
        phase: 'decrypting',
        current: 0,
        total: 0,
        detail: '',
        summary,
      });

      await decryptNtDbToPlaintext(source.msgDbPath, plainMsgPath, keyBytes, {
        hmacAlgorithm: header.hmacAlgorithm,
        pageSize: header.pageSize,
        signal,
        onProgress: (current, total) => {
          this.emit({
            phase: 'decrypting',
            current,
            total,
            detail: `${current} / ${total} 页`,
            summary,
          });
        },
      });

      if (existsSync(srcProfilePath)) {
        try {
          const profHeader = await readNtDbExtHeader(srcProfilePath);
          await decryptNtDbToPlaintext(srcProfilePath, plainProfilePath, keyBytes, {
            hmacAlgorithm: profHeader.hmacAlgorithm,
            pageSize: profHeader.pageSize,
            signal,
          });
        } catch {
          // Profile DB is optional; continue if absent or unreadable.
        }
      }

      if (existsSync(srcGroupPath)) {
        try {
          const grpHeader = await readNtDbExtHeader(srcGroupPath);
          await decryptNtDbToPlaintext(srcGroupPath, plainGroupPath, keyBytes, {
            hmacAlgorithm: grpHeader.hmacAlgorithm,
            pageSize: grpHeader.pageSize,
            signal,
          });
        } catch {
          // Group DB is optional; continue if absent or unreadable.
        }
      }

      if (signal.aborted) throw new Error('导入已取消');

      const mapOptions = {
        selfUin: account.uin,
        selfUid: account.uid,
        selfNickname: account.nickname,
        includeFriends: options.includeFriends,
        includeGroups: options.includeGroups,
        includeDataline: options.includeDataline,
        importMedia: options.importMedia,
        batchSize: 500,
        signal,
      };

      const identityData = loadIdentityData(
        {
          msgDbPath: plainMsgPath,
          profileDbPath: existsSync(plainProfilePath) ? plainProfilePath : undefined,
          groupDbPath: existsSync(plainGroupPath) ? plainGroupPath : undefined,
          ntDataDir: options.importMedia && source.hasMediaDir ? join(source.rootDir, 'nt_data') : undefined,
        },
        account.uin,
        account.uid,
        account.nickname,
      );

      const mediaIndex =
        options.importMedia && source.hasMediaDir
          ? await LocalMediaIndex.build(join(source.rootDir, 'nt_data'), signal)
          : null;
      const mediaJobs = new Map<string, LocalMediaJob>();

      const totalRows = countNtqqMessages(plainMsgPath, mapOptions);
      this.emit({
        phase: 'importing-messages',
        current: 0,
        total: totalRows,
        detail: `0 / ${totalRows}`,
        summary,
      });

      // Persist learned UID↔UIN identities in bounded chunks before streaming messages.
      const identityChunkSize = 2000;
      for (let offset = 0; offset < identityData.identities.length; offset += identityChunkSize) {
        if (signal.aborted) break;
        await transport.ingestBatch({
          identities: identityData.identities.slice(offset, offset + identityChunkSize),
          messages: [],
        });
      }

      const touchedPeers = new Set<string>();
      for (const batch of streamNtqqMessageBatches(
        plainMsgPath,
        identityData.lookup,
        mediaIndex,
        mediaJobs,
        mapOptions,
      )) {
        if (signal.aborted) break;
        summary.totalRead += batch.readInBatch;
        summary.unresolvedSkipped += batch.unresolvedInBatch;

        if (batch.messages.length > 0) {
          for (const msg of batch.messages) touchedPeers.add(peerKey(msg.peer));
          const result = await transport.ingestBatch({ messages: batch.messages });
          summary.inserted += result.inserted;
          summary.skipped += result.skipped;
          summary.reactionsInserted += result.reactionsInserted;
        }

        this.emit({
          phase: 'importing-messages',
          current: Math.min(summary.totalRead, totalRows),
          total: totalRows,
          detail: `${Math.min(summary.totalRead, totalRows)} / ${totalRows}`,
          summary,
        });
      }

      const relevantConversations = identityData.conversations
        .filter((meta) => touchedPeers.has(peerKey(meta.peer)))
        .slice(0, 10_000);

      if (signal.aborted) {
        await transport.finalize(relevantConversations).catch(() => undefined);
        throw new Error('导入已取消');
      }

      // Phase 4: Archive offline local media files into profiles/<id>/imported-media/ outside LRU eviction.
      if (options.importMedia && mediaJobs.size > 0) {
        const jobs = [...mediaJobs.values()];
        let processed = 0;
        this.emit({
          phase: 'importing-media',
          current: 0,
          total: jobs.length,
          detail: `0 / ${jobs.length}`,
          summary,
        });

        for (const job of jobs) {
          if (signal.aborted) break;
          try {
            let archived = false;
            if (job.kind === 'image') {
              const bytes = await readFile(job.srcPath);
              archived = await this.media.importImage(accountId, job.fileId, bytes);
            } else if (job.kind === 'voice') {
              const bytes = await readFile(job.srcPath);
              archived = await this.media.importVoice(accountId, job.fileId, bytes);
            } else {
              archived = await this.media.importVideo(accountId, job.fileId, job.srcPath);
            }
            if (archived) {
              summary.mediaImported += 1;
            } else {
              summary.mediaSkipped += 1;
            }
          } catch {
            summary.mediaSkipped += 1;
          }
          processed += 1;
          if (processed % 10 === 0 || processed === jobs.length) {
            this.emit({
              phase: 'importing-media',
              current: processed,
              total: jobs.length,
              detail: `${processed} / ${jobs.length}`,
              summary,
            });
          }
        }
      }

      if (signal.aborted) {
        await transport.finalize(relevantConversations).catch(() => undefined);
        throw new Error('导入已取消');
      }

      // Phase 5: Finalize conversations & trigger deferred FTS5 search index rebuild.
      this.emit({
        phase: 'finalizing',
        current: 0,
        total: 0,
        detail: '',
        summary,
      });

      const finalized = await transport.finalize(relevantConversations);
      summary.conversationsCreated = finalized.conversationsCreated;

      this.emit({
        phase: 'done',
        current: totalRows,
        total: totalRows,
        detail: '',
        summary,
      });
    } finally {
      transport.close();
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  dispose() {
    this.running?.abort();
    for (const listener of this.listeners) listener(null);
    this.listeners.clear();
  }
}
