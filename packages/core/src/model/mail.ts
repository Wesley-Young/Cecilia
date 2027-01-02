/** Normalized email notification item persisted locally per account. */
export interface MailItem {
  id: number;
  mailId: string;
  sender: string;
  name: string;
  subject: string;
  preview: string;
  /** Unix timestamp in seconds. */
  time: number;
  /** Authoritative QQ Mail reading URL from the server, or empty when omitted. */
  readUrl: string;
  unread: boolean;
}

/** Incoming mail payload emitted by `ChatClient` before persistence. */
export interface IncomingMail {
  uin: number;
  mailId: string;
  sender: string;
  name: string;
  subject: string;
  preview: string;
  /** Unix timestamp in seconds. */
  time: number;
  readUrl: string;
}

/** Sidebar summary for the standalone QQ Mail conversation entry. */
export interface MailSummary {
  subject: string;
  /** Unix timestamp in seconds (0 when no mail has been saved yet). */
  time: number;
  /** Number of locally unread mails saved in Cecilia. */
  unread: number;
  /** Server-reported unread count from the latest `fetchNotifyInfo`, or null before syncing. */
  mailboxUnread: number | null;
}

/** Snapshot returned by `ChatClient.fetchMailNotifyInfo`. */
export interface MailNotifySnapshot {
  unreadCount: number;
  newCount: number;
  newMails: IncomingMail[];
  nextSyncIntervalSeconds: number;
}

/** Keyset cursor for paginating saved mail history (`time desc, id desc`). */
export interface MailHistoryCursor {
  time: number;
  id: number;
}

/** One page of saved mail history ordered newest-first. */
export interface MailHistoryPage {
  items: MailItem[];
  nextCursor: MailHistoryCursor | null;
}

/** Result returned after syncing mail notifications from the server. */
export interface MailSyncResult {
  unreadCount: number;
  newCount: number;
}

/** Builds the fallback QQ Mail web reading URL for a given `mailId`. */
export function fallbackMailReadUrl(mailId: string): string {
  return `https://wx.mail.qq.com/login/login?auth_type=3&qq_target=clientreadmail&return_target=9&mailid=${encodeURIComponent(mailId)}&_wv=7`;
}

/** Validates an external mail reading URL, accepting only http(s) links. */
export function normalizeMailReadUrl(raw: string | null | undefined): string {
  const trimmed = raw?.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}
