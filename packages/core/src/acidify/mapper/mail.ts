import type { MailNotification, MailNotifyInfo } from '@acidify/core';

import { type IncomingMail, type MailNotifySnapshot, normalizeMailReadUrl } from '#core/model/mail.ts';

function normalizeMailTime(raw: bigint): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return Math.floor(Date.now() / 1000);
  // Guard against millisecond timestamps; QQ Mail normally emits Unix seconds.
  return value > 1e12 ? Math.floor(value / 1000) : Math.floor(value);
}

/** Converts an `@acidify/core` `MailNotification` into Cecilia's `IncomingMail` domain model. */
export function toIncomingMail(notification: MailNotification, fallbackUin: number): IncomingMail | undefined {
  const mailId = notification.id.trim();
  if (!mailId) return undefined;
  const uin = notification.uin > 0n ? Number(notification.uin) : fallbackUin;
  const sender = notification.senderEmail.trim();
  const name = (notification.senderName || notification.senderInfo).trim();
  const readUrl = normalizeMailReadUrl(notification.readUrl) || normalizeMailReadUrl(notification.readUrlByCode);
  return {
    uin,
    mailId,
    sender,
    name,
    subject: notification.title,
    preview: notification.brief,
    time: normalizeMailTime(notification.senderTime),
    readUrl,
  };
}

/** Converts an `@acidify/core` `MailNotifyInfo` into Cecilia's `MailNotifySnapshot`. */
export function toMailNotifySnapshot(info: MailNotifyInfo, fallbackUin: number): MailNotifySnapshot {
  const newMails: IncomingMail[] = [];
  for (const item of info.newMails) {
    const mapped = toIncomingMail(item, fallbackUin);
    if (mapped) newMails.push(mapped);
  }
  return {
    unreadCount: info.unreadCount,
    newCount: info.newCount,
    newMails,
    nextSyncIntervalSeconds: info.nextSyncIntervalSeconds,
  };
}
