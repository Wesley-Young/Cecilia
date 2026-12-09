import type { MemberRole } from '#core/model/contact.ts';
import type { Peer } from '#core/model/peer.ts';

export function avatarUrl(peer: Peer, size: 100 | 640 = 100): string {
  return peer.scene === 'group'
    ? `https://p.qlogo.cn/gh/${peer.uin}/${peer.uin}/${size}`
    : `https://q1.qlogo.cn/g?b=qq&nk=${peer.uin}&s=${size}`;
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

const pad = (value: number) => String(value).padStart(2, '0');

/** Short time for the conversation list: the clock today, 昨天, then the date. */
export function listTime(seconds: number): string {
  if (!seconds) return '';
  const date = new Date(seconds * 1000);
  const now = new Date();
  if (sameDay(date, now)) return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return '昨天';
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}/${date.getDate()}`;
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

/** Full time for the separators in a conversation. */
export function messageTime(seconds: number): string {
  const date = new Date(seconds * 1000);
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return sameDay(date, new Date()) ? clock : `${listTime(seconds)} ${clock}`;
}

/** First character for avatar fallbacks. */
export function initial(name: string): string {
  return Array.from(name.trim())[0] ?? '?';
}

/** A calendar date, for things like when a group was created. */
export function fullDate(seconds: number): string {
  const date = new Date(seconds * 1000);
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

/** Human-readable file size in binary units (e.g. `1.4 MB`). */
export function fileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const formatted = value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2);
  return `${formatted.replace(/\.?0+$/, '')} ${units[index]}`;
}

/** Human-readable transfer speed in binary units per second (e.g. `4.2 MB/s`). */
export function transferSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '';
  return `${fileSize(bytesPerSecond)}/s`;
}

/** Compact `M:SS` clock for voice durations and playback positions (e.g. `0:08`, `1:05`). */
export function voiceDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${pad(secs)}`;
}

export const roleLabels = { owner: '群主', admin: '管理员', member: '成员' } satisfies Record<MemberRole, string>;
