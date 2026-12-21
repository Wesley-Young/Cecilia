import type { MemberRole } from '@acidify/cecilia-core/model/contact';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { formatMuteDuration } from '@acidify/cecilia-core/model/segment';

export function avatarUrl(peer: Peer, size: 100 | 640 = 100, version = 0): string {
  const base = `/avatars/${peer.scene}/${peer.uin}/${size}`;
  return version > 0 ? `${base}?v=${version}` : base;
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

const pad = (value: number) => String(value).padStart(2, '0');

/** Short time for the conversation list: the clock today, 昨天, then the date. */
export function listTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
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
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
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
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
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

/** Compact clock for video durations (`M:SS` under an hour, `H:MM:SS` at or above an hour). */
export function videoDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return hours > 0 ? `${hours}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

/** Target unmute timestamp in seconds, relative to today/tomorrow when close. */
export function muteUntilTime(seconds: number, nowMs = Date.now()): string {
  const date = new Date(seconds * 1000);
  const now = new Date(nowMs);
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (sameDay(date, now)) return `今天 ${clock}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (sameDay(date, tomorrow)) return `明天 ${clock}`;
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${clock}`;
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日 ${clock}`;
}

/** Remaining mute time in seconds, rounded up to whole minutes so displays do not flicker every second. */
export function muteRemaining(remainingSeconds: number): string {
  if (!Number.isFinite(remainingSeconds) || remainingSeconds <= 0) return '';
  if (remainingSeconds < 60) return '不足 1 分钟';
  return formatMuteDuration(Math.ceil(remainingSeconds / 60) * 60);
}

/** Composer status copy for a muted self member (e.g. `禁言中，约 10 分钟后解禁`). */
export function muteComposerNotice(remainingSeconds: number): string {
  if (!Number.isFinite(remainingSeconds) || remainingSeconds <= 0) return '';
  const roundedMinutes = Math.max(1, Math.ceil(remainingSeconds / 60));
  return `禁言中，约 ${formatMuteDuration(roundedMinutes * 60)}后解禁`;
}

export const roleLabels = { owner: '群主', admin: '管理员', member: '成员' } satisfies Record<MemberRole, string>;
