import type { KyselyService } from '@fraqjs/plugin-kysely';
import { sql } from 'kysely';

import { hasRKeyParam } from '#core/acidify/rkey-cache.ts';
import type { ChatClient, MediaUrlOptions } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import { maxRecordSize, type OutgoingSegment, type Segment } from '#core/model/segment.ts';
import type {} from './schema.ts';

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

/** Starts the file id of a voice record sent from here, stored until the server echoes back its real id. */
const localRecord = 'local-record:';

const safeLocalRecordName = /^[0-9a-f]{64}\.silk$/;

/** Maximum idle time waiting for response headers or incoming bytes during a remote record read, in ms. */
const recordDownloadTimeoutMs = 20_000;

/** Whether a serialized `Segment[]` JSON column still references any locally stored outgoing voice record. */
export function hasLocalRecord(segmentsJson: string): boolean {
  return segmentsJson.includes(`"${localRecord}`);
}

function collectLocalRecords(segments: readonly Segment[], kept: Set<string>) {
  for (const segment of segments) {
    if (segment.type === 'record' && segment.fileId.startsWith(localRecord)) {
      kept.add(segment.fileId.slice(localRecord.length));
    } else if (segment.type === 'reply') {
      collectLocalRecords(segment.segments, kept);
    }
  }
}

/**
 * Manages locally stored outgoing voice records (`local-record:` fileIds), resolves playable URLs while sending or
 * failed, reads raw SILK bytes back for retry, and prunes unreferenced local files.
 */
export class RecordTransfer {
  private readonly ctx: ChatContext;
  private readonly kysely: KyselyService;
  private readonly client: ChatClient;
  /** Holds outgoing SILK files on disk until the server echoes them back; empty for in-memory profiles. */
  private readonly recordsDir: string;
  /** In-memory fallback used only when `recordsDir` is empty (`:memory:` profiles). */
  private readonly memoryRecords = new Map<string, Uint8Array>();
  /** Local record filenames currently pinned by in-flight `send()` calls before their DB row is inserted. */
  private readonly pendingLocalRecords = new Map<string, number>();

  constructor(ctx: ChatContext, kysely: KyselyService, client: ChatClient, recordsDir: string) {
    this.ctx = ctx;
    this.kysely = kysely;
    this.client = client;
    this.recordsDir = recordsDir;
  }

  private get db() {
    return this.kysely.db;
  }

  /** Persists a voice record being sent so it can be played immediately and retried if delivery fails. */
  async save(segment: Extract<OutgoingSegment, { type: 'record' }>, pinned: string[]): Promise<Segment> {
    const name = `${createHash('sha256').update(segment.data).digest('hex')}.silk`;
    this.pendingLocalRecords.set(name, (this.pendingLocalRecords.get(name) ?? 0) + 1);
    pinned.push(name);
    if (this.recordsDir) {
      await mkdir(this.recordsDir, { recursive: true });
      await writeFile(join(this.recordsDir, name), segment.data);
    } else {
      const copy = new Uint8Array(segment.data.byteLength);
      copy.set(segment.data);
      this.memoryRecords.set(name, copy);
    }
    return {
      type: 'record',
      fileId: `${localRecord}${name}`,
      duration: Math.max(1, Math.round(segment.duration)),
      ...(segment.waveform && segment.waveform.length > 0 ? { waveform: [...segment.waveform] } : {}),
    };
  }

  /** Releases an in-flight pin acquired by `save()` once the message row is persisted or sending aborts. */
  release(name: string) {
    const remaining = (this.pendingLocalRecords.get(name) ?? 1) - 1;
    if (remaining <= 0) this.pendingLocalRecords.delete(name);
    else this.pendingLocalRecords.set(name, remaining);
  }

  /** Resolves a voice record URL: local data URL when still pending/failed locally, server URL otherwise. */
  async recordUrl(fileId: string, options?: MediaUrlOptions): Promise<string> {
    if (!fileId.startsWith(localRecord)) return this.client.getRecordUrl(fileId, options);
    const data = await this.readLocalBytes(fileId);
    return `data:audio/silk;base64,${Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64')}`;
  }

  /** Resolves a stored record segment back into raw SILK bytes for failed-message retry. */
  async readForOutgoing(
    segment: Extract<Segment, { type: 'record' }>,
  ): Promise<Extract<OutgoingSegment, { type: 'record' }>> {
    const data = await this.readBytes(segment.fileId);
    return {
      type: 'record',
      data,
      duration: Math.max(1, Math.round(segment.duration)),
      ...(segment.waveform && segment.waveform.length > 0 ? { waveform: [...segment.waveform] } : {}),
    };
  }

  /** Deletes saved outgoing voice records that no stored message or in-flight send references any more. */
  async prune() {
    let names: string[] | undefined;
    if (!this.recordsDir) {
      if (this.memoryRecords.size === 0) return;
    } else {
      try {
        names = await readdir(this.recordsDir);
      } catch {
        return;
      }
      if (names.length === 0) return;
    }

    const kept = new Set(this.pendingLocalRecords.keys());
    // Literal predicate matches the `cecilia_messages_local_media` partial index.
    const rows = await this.db
      .selectFrom('cecilia_messages')
      .select('segments')
      .where(sql<boolean>`instr(segments, '"local-record:') > 0`)
      .execute();
    for (const row of rows) {
      collectLocalRecords(JSON.parse(row.segments) as Segment[], kept);
    }
    for (const name of this.pendingLocalRecords.keys()) kept.add(name);

    if (!names) {
      for (const name of this.memoryRecords.keys()) {
        if (!kept.has(name)) this.memoryRecords.delete(name);
      }
      return;
    }

    await Promise.all(
      names.filter((name) => !kept.has(name)).map((name) => rm(join(this.recordsDir, name), { force: true })),
    );
  }

  private async readLocalBytes(fileId: string) {
    const name = fileId.slice(localRecord.length);
    if (basename(name) !== name || !safeLocalRecordName.test(name)) {
      throw new AppError('bad_request', '无效的语音');
    }
    if (!this.recordsDir) {
      const stored = this.memoryRecords.get(name);
      if (!stored || stored.byteLength === 0) throw new AppError('not_found', '语音已不存在');
      return stored;
    }
    let buffer: Buffer;
    try {
      buffer = await readFile(join(this.recordsDir, name));
    } catch {
      throw new AppError('not_found', '语音已不存在');
    }
    if (buffer.byteLength === 0) throw new AppError('bad_request', '无效的语音');
    if (buffer.byteLength > maxRecordSize) throw new AppError('bad_request', '语音不能超过 10 MB');
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }

  private async readBytes(fileId: string) {
    if (fileId.startsWith(localRecord)) return this.readLocalBytes(fileId);
    const src = await this.client.getRecordUrl(fileId);
    if (src.startsWith('data:')) {
      const match = /^data:[^;,]*;base64,([A-Za-z0-9+/=]*)$/.exec(src);
      if (!match) throw new AppError('bad_request', '无效的语音');
      const buffer = Buffer.from(match[1] ?? '', 'base64');
      if (buffer.byteLength === 0 || buffer.byteLength > maxRecordSize) {
        throw new AppError('bad_request', '语音文件大小异常');
      }
      return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    }
    try {
      return await this.fetchBytes(src);
    } catch (error) {
      if (!hasRKeyParam(src)) throw error;
      const freshSrc = await this.client.getRecordUrl(fileId, { refresh: true });
      if (freshSrc === src) throw error;
      return this.fetchBytes(freshSrc);
    }
  }

  private async fetchBytes(src: string) {
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armTimeout = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, recordDownloadTimeoutMs);
    };

    try {
      let response: Response;
      armTimeout();
      try {
        response = await fetch(src, { signal: controller.signal });
      } catch (error) {
        if (timedOut) {
          this.ctx.logger.warn('Record download timed out while waiting for headers');
          throw new AppError('bad_gateway', '语音下载超时，请重试');
        }
        this.ctx.logger.warn('Cannot download record', error);
        throw new AppError('bad_gateway', '语音下载失败');
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError('bad_gateway', '语音下载失败');
      }

      const compressed = response.headers.has('content-encoding');
      const headerLength = compressed ? Number.NaN : Number(response.headers.get('content-length'));
      if (Number.isFinite(headerLength) && headerLength > maxRecordSize) {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError('bad_request', '语音不能超过 10 MB');
      }

      let buffer: ArrayBuffer;
      armTimeout();
      try {
        buffer = await response.arrayBuffer();
      } catch (error) {
        if (timedOut) {
          this.ctx.logger.warn('Record download timed out while reading body');
          throw new AppError('bad_gateway', '语音下载超时，请重试');
        }
        this.ctx.logger.warn('Cannot read downloaded record', error);
        throw new AppError('bad_gateway', '语音下载失败');
      } finally {
        clearTimeout(timer);
      }
      if (buffer.byteLength === 0) throw new AppError('bad_gateway', '语音下载失败');
      if (buffer.byteLength > maxRecordSize) throw new AppError('bad_request', '语音不能超过 10 MB');
      return new Uint8Array(buffer);
    } finally {
      clearTimeout(timer);
    }
  }
}
