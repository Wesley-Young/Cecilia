import type { Logger } from '@fraqjs/kernel';
import type { KyselyService } from '@fraqjs/plugin-kysely';

import type {} from './schema.ts';

/** Coalesce burst recordings (e.g. friend/member list fetches) into a single SQLite transaction. */
const flushDelayMs = 150;

/**
 * Bidirectional `uin <-> uid` cache kept in memory and persisted to `cecilia_identities` so protocol lookups and
 * pure event decoding stay warm across restarts.
 */
export class IdentityCache {
  private readonly kysely: KyselyService;
  private readonly logger: Logger;
  private readonly uinToUid = new Map<number, string>();
  private readonly uidToUin = new Map<string, number>();
  private readonly dirty = new Map<number, string>();
  private flushTimer: NodeJS.Timeout | undefined;
  private writeChain: Promise<void> = Promise.resolve();
  private loaded = false;
  private disposed = false;

  constructor(kysely: KyselyService, logger: Logger) {
    this.kysely = kysely;
    this.logger = logger;
  }

  /** Preloads all persisted `(uin, uid)` pairs into memory once migrations have completed. */
  async load(): Promise<void> {
    if (this.loaded || this.disposed) return;
    try {
      const rows = await this.kysely.db.selectFrom('cecilia_identities').select(['uin', 'uid']).execute();
      for (const row of rows) {
        if (row.uin > 0 && row.uid) {
          this.setInMemory(row.uin, row.uid);
        }
      }
      this.loaded = true;
    } catch (error) {
      this.logger.warn('Cannot load persisted identity cache', error);
    }
  }

  getUid(uin: number): string | undefined {
    return this.uinToUid.get(uin);
  }

  getUin(uid: string): number | undefined {
    return this.uidToUin.get(uid);
  }

  record(uin: number, uid: string): void {
    const trimmed = uid.trim();
    if (!Number.isSafeInteger(uin) || uin <= 0 || !trimmed) return;
    if (this.uinToUid.get(uin) === trimmed && this.uidToUin.get(trimmed) === uin) return;

    this.setInMemory(uin, trimmed);
    if (this.disposed) return;
    this.dirty.set(uin, trimmed);
    this.scheduleFlush();
  }

  private setInMemory(uin: number, uid: string): void {
    const prevUid = this.uinToUid.get(uin);
    if (prevUid && prevUid !== uid) {
      this.uidToUin.delete(prevUid);
    }
    const prevUin = this.uidToUin.get(uid);
    if (prevUin !== undefined && prevUin !== uin) {
      this.uinToUid.delete(prevUin);
    }
    this.uinToUid.set(uin, uid);
    this.uidToUin.set(uid, uin);
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== undefined || this.disposed) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      void this.flush();
    }, flushDelayMs);
  }

  flush(): Promise<void> {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    if (this.dirty.size === 0) return this.writeChain;

    const batch = [...this.dirty.entries()];
    this.dirty.clear();
    const now = Math.floor(Date.now() / 1000);

    const task = this.writeChain
      .then(async () => {
        await this.kysely.db.transaction().execute(async (trx) => {
          for (const [uin, uid] of batch) {
            await trx.deleteFrom('cecilia_identities').where('uid', '=', uid).where('uin', '!=', uin).execute();
            await trx
              .insertInto('cecilia_identities')
              .values({ uin, uid, updated_at: now })
              .onConflict((oc) => oc.column('uin').doUpdateSet({ uid, updated_at: now }))
              .execute();
          }
        });
      })
      .catch((error: unknown) => {
        this.logger.warn(`Cannot persist ${batch.length} identity mapping(s)`, error);
      });
    this.writeChain = task;
    return task;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.flush();
  }
}
