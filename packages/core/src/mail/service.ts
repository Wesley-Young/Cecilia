import { serviceToken } from '@fraqjs/kernel';
import type { KyselyService } from '@fraqjs/plugin-kysely';

import type { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import type {
  IncomingMail,
  MailHistoryCursor,
  MailHistoryPage,
  MailSummary,
  MailSyncResult,
} from '#core/model/mail.ts';
// Declares cecilia_mail on FraqDatabase; without it, programs reaching this service only through types lose it.
import { type MailRow, toMailItem } from './schema.ts';

const mailPageSize = 30;
const minSyncIntervalSeconds = 600;

/**
 * Persists QQ Mail notifications per account, coordinates background `fetchNotifyInfo` syncs, and exposes paginated
 * mail history, read-state tracking, and deletion.
 */
export class MailService {
  static readonly token = serviceToken<MailService>('cecilia/MailService');
  private readonly ctx: ChatContext;
  private readonly kysely: KyselyService;
  private readonly client: ChatClient;
  private generation = 0;
  private syncTimer: ReturnType<typeof setTimeout> | undefined;
  private mailboxUnread: number | null = null;
  private disposed = false;

  constructor(ctx: ChatContext, kysely: KyselyService, client: ChatClient) {
    this.ctx = ctx;
    this.kysely = kysely;
    this.client = client;
  }

  private get db() {
    return this.kysely.db;
  }

  onLoginStateChanged(online: boolean): void {
    this.generation += 1;
    this.clearSyncTimer();
    if (!online) return;
    const generation = this.generation;
    void this.syncInBackground(generation, false);
  }

  private clearSyncTimer() {
    if (!this.syncTimer) return;
    clearTimeout(this.syncTimer);
    this.syncTimer = undefined;
  }

  private scheduleNextSync(generation: number, intervalSeconds: number) {
    this.clearSyncTimer();
    if (this.disposed || this.generation !== generation || this.client.loginState.kind !== 'online') return;
    const delayMs = Math.max(minSyncIntervalSeconds, intervalSeconds) * 1000;
    this.syncTimer = setTimeout(() => {
      this.syncTimer = undefined;
      void this.syncInBackground(generation, true);
    }, delayMs);
    this.syncTimer.unref?.();
  }

  private isStale(generation: number) {
    return this.disposed || this.generation !== generation || this.client.loginState.kind !== 'online';
  }

  private async syncInBackground(generation: number, notify: boolean) {
    let nextInterval = minSyncIntervalSeconds;
    try {
      const snapshot = await this.client.fetchMailNotifyInfo();
      if (this.isStale(generation)) return;
      nextInterval = snapshot.nextSyncIntervalSeconds;
      await this.applyNotifySnapshot(snapshot.unreadCount, snapshot.newMails, notify);
    } catch (error) {
      this.ctx.logger.debug(
        `Background QQ Mail sync failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      if (!this.isStale(generation)) {
        this.scheduleNextSync(generation, nextInterval);
      }
    }
  }

  private async applyNotifySnapshot(unreadCount: number, newMails: readonly IncomingMail[], notify: boolean) {
    const prevMailboxUnread = this.mailboxUnread;
    this.mailboxUnread = unreadCount;
    let changed = false;
    // Process oldest-first so auto-increment IDs reflect arrival order when timestamps match.
    const ordered = [...newMails].sort((a, b) => a.time - b.time);
    for (const mail of ordered) {
      if (await this.storeIncoming(mail, notify)) changed = true;
    }
    if (!changed && prevMailboxUnread !== this.mailboxUnread) {
      this.ctx.emit('store/mail-changed', undefined);
    }
  }

  private async storeIncoming(mail: IncomingMail, notify: boolean): Promise<boolean> {
    const mailId = mail.mailId.trim();
    if (!mailId) return false;
    const time = mail.time > 0 ? Math.floor(mail.time) : Math.floor(Date.now() / 1000);
    const result = await this.db
      .insertInto('cecilia_mail')
      .values({
        mail_id: mailId,
        sender: mail.sender,
        name: mail.name,
        subject: mail.subject,
        preview: mail.preview,
        time,
        read_url: mail.readUrl,
        unread: 1,
      })
      .onConflict((oc) => oc.column('mail_id').doNothing())
      .executeTakeFirst();

    if (result.numInsertedOrUpdatedRows) {
      this.ctx.emit('store/mail-changed', undefined);
      if (notify) {
        this.ctx.emit('store/mail-alert', {
          uin: mail.uin,
          mailId,
          sender: mail.sender,
          name: mail.name,
          subject: mail.subject,
          preview: mail.preview,
        });
      }
      return true;
    }

    const existing = await this.db
      .selectFrom('cecilia_mail')
      .selectAll()
      .where('mail_id', '=', mailId)
      .executeTakeFirst();
    if (!existing) return false;
    const patch: Partial<Omit<MailRow, 'id' | 'mail_id' | 'unread'>> = {};
    if (!existing.sender && mail.sender) patch.sender = mail.sender;
    if (!existing.name && mail.name) patch.name = mail.name;
    if (!existing.subject && mail.subject) patch.subject = mail.subject;
    if (!existing.preview && mail.preview) patch.preview = mail.preview;
    if (!existing.read_url && mail.readUrl) patch.read_url = mail.readUrl;
    if (existing.time <= 0 && time > 0) patch.time = time;
    if (Object.keys(patch).length === 0) return false;

    const updated = await this.db
      .updateTable('cecilia_mail')
      .set(patch)
      .where('id', '=', existing.id)
      .executeTakeFirst();
    if (updated.numUpdatedRows) {
      this.ctx.emit('store/mail-changed', undefined);
      return true;
    }
    return false;
  }

  async receive(mail: IncomingMail): Promise<void> {
    await this.storeIncoming(mail, true);
  }

  async sync(): Promise<MailSyncResult> {
    if (this.client.loginState.kind !== 'online') {
      throw new AppError('precondition_failed', '账号尚未登录');
    }
    const generation = this.generation;
    const snapshot = await this.client.fetchMailNotifyInfo();
    if (!this.isStale(generation)) {
      await this.applyNotifySnapshot(snapshot.unreadCount, snapshot.newMails, false);
      this.scheduleNextSync(generation, snapshot.nextSyncIntervalSeconds);
    }
    return { unreadCount: snapshot.unreadCount, newCount: snapshot.newCount };
  }

  async summary(): Promise<MailSummary> {
    const [latest, unreadRow] = await Promise.all([
      this.db
        .selectFrom('cecilia_mail')
        .select(['subject', 'time'])
        .orderBy('time', 'desc')
        .orderBy('id', 'desc')
        .limit(1)
        .executeTakeFirst(),
      this.db
        .selectFrom('cecilia_mail')
        .select((eb) => eb.fn.countAll<number>().as('count'))
        .where('unread', '=', 1)
        .executeTakeFirst(),
    ]);
    return {
      subject: latest?.subject ?? '',
      time: latest?.time ?? 0,
      unread: Number(unreadRow?.count ?? 0),
      mailboxUnread: this.mailboxUnread,
    };
  }

  async history(cursor?: MailHistoryCursor): Promise<MailHistoryPage> {
    let query = this.db.selectFrom('cecilia_mail').selectAll();
    if (cursor !== undefined) {
      query = query.where((eb) =>
        eb.or([eb('time', '<', cursor.time), eb.and([eb('time', '=', cursor.time), eb('id', '<', cursor.id)])]),
      );
    }
    const rows = await query
      .orderBy('time', 'desc')
      .orderBy('id', 'desc')
      .limit(mailPageSize + 1)
      .execute();
    const pageRows = rows.slice(0, mailPageSize);
    const tail = rows.length > mailPageSize ? pageRows.at(-1) : undefined;
    return {
      items: pageRows.map(toMailItem),
      nextCursor: tail ? { time: tail.time, id: tail.id } : null,
    };
  }

  async markRead(through?: MailHistoryCursor): Promise<void> {
    let selectQuery = this.db.selectFrom('cecilia_mail').select(['id', 'mail_id']).where('unread', '=', 1);
    if (through !== undefined) {
      selectQuery = selectQuery.where((eb) =>
        eb.or([eb('time', '<', through.time), eb.and([eb('time', '=', through.time), eb('id', '<=', through.id)])]),
      );
    }
    const unreadRows = await selectQuery.execute();
    if (unreadRows.length === 0) return;

    const ids = unreadRows.map((row) => row.id);
    const mailIds = unreadRows.map((row) => row.mail_id);
    const result = await this.db
      .updateTable('cecilia_mail')
      .set({ unread: 0 })
      .where('id', 'in', ids)
      .executeTakeFirst();
    if (result.numUpdatedRows) {
      this.ctx.emit('store/mail-changed', undefined);
      this.ctx.emit('store/mail-alert-dismiss', undefined);
    }
    if (this.client.loginState.kind === 'online') {
      void this.client.markMailsNotified(mailIds).catch((error: unknown) => {
        this.ctx.logger.debug(
          `Cannot mark QQ Mail items notified: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }
  }

  async deleteMail(mailId: string): Promise<void> {
    const trimmed = mailId.trim();
    if (!trimmed) throw new AppError('bad_request', '邮件标识无效');
    if (this.client.loginState.kind !== 'online') {
      throw new AppError('precondition_failed', '账号尚未登录');
    }
    await this.client.deleteMails([trimmed]);
    const deleted = await this.db.deleteFrom('cecilia_mail').where('mail_id', '=', trimmed).executeTakeFirst();
    if (deleted.numDeletedRows) {
      this.ctx.emit('store/mail-changed', undefined);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.generation += 1;
    this.clearSyncTimer();
  }
}
