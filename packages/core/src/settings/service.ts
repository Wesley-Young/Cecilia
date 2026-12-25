import { serviceToken } from '@fraqjs/kernel';
import type { KyselyService } from '@fraqjs/plugin-kysely';

import { defaultAppInfo } from '#core/acidify/app-info.ts';
import type { NotificationReadCursor } from '#core/model/notification.ts';
import { type AccountSettings, parseCustomAppInfo } from '#core/model/settings.ts';
import type { SyncCursor } from '#core/model/sync.ts';
// Declares the table on FraqDatabase; without it, programs that reach this file only through types lose it.
import type {} from './schema.ts';

const defaults: AccountSettings = { uin: null, signUrl: '', signToken: '', appInfo: defaultAppInfo };

/**
 * The account settings, one row per field. Read only after plugin-kysely has migrated, that is from `start` on or
 * later; `apply` is too early.
 */
export class SettingsStore {
  static readonly token = serviceToken<SettingsStore>('cecilia/SettingsStore');
  private readonly kysely: KyselyService;
  private readonly initialSettings: AccountSettings | undefined;
  private readonly fallbackUin: number | null;

  constructor(kysely: KyselyService, initialSettings?: AccountSettings, fallbackUin: number | null = null) {
    this.kysely = kysely;
    this.initialSettings = initialSettings;
    this.fallbackUin = fallbackUin;
  }

  /** Writes seed settings once when a freshly added profile database has not been configured yet. */
  async seed() {
    if (!this.initialSettings) return;
    const rows = await this.kysely.db.selectFrom('cecilia_settings').select('key').execute();
    if (rows.length === 0) await this.save(this.initialSettings);
  }

  async load(): Promise<AccountSettings> {
    const rows = await this.kysely.db.selectFrom('cecilia_settings').selectAll().execute();
    const stored: Record<string, unknown> = Object.fromEntries(rows.map((row) => [row.key, JSON.parse(row.value)]));
    // A missing or mistyped value falls back to its default rather than break login.
    const text = (key: 'signUrl' | 'signToken' | 'appInfo') =>
      typeof stored[key] === 'string' ? stored[key] : defaults[key];
    const customAppInfo = parseCustomAppInfo(stored.customAppInfo);
    return {
      uin: typeof stored.uin === 'number' ? stored.uin : (this.fallbackUin ?? defaults.uin),
      signUrl: text('signUrl'),
      signToken: text('signToken'),
      appInfo: text('appInfo'),
      ...(customAppInfo ? { customAppInfo } : {}),
    };
  }

  async save(settings: AccountSettings) {
    await this.kysely.db.transaction().execute(async (trx) => {
      const entries: Array<[string, unknown]> = [
        ['uin', settings.uin],
        ['signUrl', settings.signUrl],
        ['signToken', settings.signToken],
        ['appInfo', settings.appInfo],
      ];
      for (const [key, value] of entries) {
        const serialized = JSON.stringify(value);
        await trx
          .insertInto('cecilia_settings')
          .values({ key, value: serialized })
          .onConflict((conflict) => conflict.column('key').doUpdateSet({ value: serialized }))
          .execute();
      }
      if (settings.customAppInfo) {
        const serialized = JSON.stringify(settings.customAppInfo);
        await trx
          .insertInto('cecilia_settings')
          .values({ key: 'customAppInfo', value: serialized })
          .onConflict((conflict) => conflict.column('key').doUpdateSet({ value: serialized }))
          .execute();
      } else {
        await trx.deleteFrom('cecilia_settings').where('key', '=', 'customAppInfo').execute();
      }
    });
  }

  /** Whether saved credentials should log in automatically on startup; defaults to true until the user logs out. */
  async isAutoLogin(): Promise<boolean> {
    const row = await this.kysely.db
      .selectFrom('cecilia_settings')
      .select('value')
      .where('key', '=', 'autoLogin')
      .executeTakeFirst();
    if (!row) return true;
    try {
      return JSON.parse(row.value) !== false;
    } catch {
      return true;
    }
  }

  async setAutoLogin(enabled: boolean): Promise<void> {
    await this.kysely.db
      .insertInto('cecilia_settings')
      .values({ key: 'autoLogin', value: JSON.stringify(enabled) })
      .onConflict((conflict) => conflict.column('key').doUpdateSet({ value: JSON.stringify(enabled) }))
      .execute();
  }

  async loadSyncCursor(): Promise<SyncCursor | undefined> {
    const row = await this.kysely.db
      .selectFrom('cecilia_settings')
      .select('value')
      .where('key', '=', 'syncCursor')
      .executeTakeFirst();
    if (!row) return undefined;
    try {
      const parsed = JSON.parse(row.value) as Partial<SyncCursor> | null;
      if (!parsed || typeof parsed !== 'object') return undefined;
      return {
        c2cCookie: typeof parsed.c2cCookie === 'string' ? parsed.c2cCookie : null,
        lastC2cCookie: typeof parsed.lastC2cCookie === 'string' ? parsed.lastC2cCookie : null,
        c2cLastMsgTime: typeof parsed.c2cLastMsgTime === 'number' ? parsed.c2cLastMsgTime : 0,
        groupLastMsgTime: typeof parsed.groupLastMsgTime === 'number' ? parsed.groupLastMsgTime : 0,
      };
    } catch {
      return undefined;
    }
  }

  async saveSyncCursor(cursor: SyncCursor): Promise<void> {
    const serialized = JSON.stringify(cursor);
    await this.kysely.db
      .insertInto('cecilia_settings')
      .values({ key: 'syncCursor', value: serialized })
      .onConflict((conflict) => conflict.column('key').doUpdateSet({ value: serialized }))
      .execute();
  }

  async loadNotificationReadCursor(): Promise<NotificationReadCursor> {
    const empty: NotificationReadCursor = { friendSeenTime: null, friendSeenKeys: [], groupSeenSeq: null };
    const row = await this.kysely.db
      .selectFrom('cecilia_settings')
      .select('value')
      .where('key', '=', 'notificationReadCursor')
      .executeTakeFirst();
    if (!row) return empty;
    try {
      const parsed = JSON.parse(row.value) as Partial<NotificationReadCursor> | null;
      if (!parsed || typeof parsed !== 'object') return empty;
      const friendSeenTime =
        typeof parsed.friendSeenTime === 'number' &&
        Number.isFinite(parsed.friendSeenTime) &&
        parsed.friendSeenTime >= 0
          ? parsed.friendSeenTime
          : null;
      const friendSeenKeys = Array.isArray(parsed.friendSeenKeys)
        ? parsed.friendSeenKeys
            .filter((item): item is string => typeof item === 'string' && item.length > 0)
            .slice(0, 100)
        : [];
      const groupSeenSeq =
        typeof parsed.groupSeenSeq === 'string' && /^\d+$/.test(parsed.groupSeenSeq) ? parsed.groupSeenSeq : null;
      return { friendSeenTime, friendSeenKeys, groupSeenSeq };
    } catch {
      return empty;
    }
  }

  async saveNotificationReadCursor(cursor: NotificationReadCursor): Promise<void> {
    const serialized = JSON.stringify(cursor);
    await this.kysely.db
      .insertInto('cecilia_settings')
      .values({ key: 'notificationReadCursor', value: serialized })
      .onConflict((conflict) => conflict.column('key').doUpdateSet({ value: serialized }))
      .execute();
  }
}
