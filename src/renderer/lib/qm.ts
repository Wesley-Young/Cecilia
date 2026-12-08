import type { ShellInputs, ShellOutputs } from '@/lib/rpc';

export type QmTarget = ShellInputs['qm']['preview'];
export type QmPreviewResult = ShellOutputs['qm']['preview'];
export type QmPreviewData = Extract<QmPreviewResult, { status: 'ok' }>['data'];

export interface ParsedQmLink {
  /** Stable deduplication key for this QQ share link. */
  key: string;
  /** Original link href encoded into the QR code. */
  url: string;
  /** Short readable identifier shown while loading. */
  label: string;
  target: QmTarget;
}

const shortCodePattern = /^[A-Za-z0-9_-]{4,64}$/;
const safeQueryPattern = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/;

/** Parses a `qm.qq.com` share URL into a structured preview target, or returns null if unsupported. */
export function parseQmUrl(rawUrl: string): ParsedQmLink | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.hostname.toLowerCase() !== 'qm.qq.com') return null;

  const segments = parsed.pathname.split('/').filter(Boolean);

  // Short share link: /q/:code
  if (segments.length === 2 && segments[0] === 'q' && segments[1] && shortCodePattern.test(segments[1])) {
    const code = segments[1];
    return {
      key: `short:${code}`,
      url: parsed.href,
      label: `qm.qq.com/q/${code}`,
      target: { kind: 'short', code },
    };
  }

  // Legacy QR share link: /cgi-bin/qm/qr?...
  if (segments.length === 3 && segments[0] === 'cgi-bin' && segments[1] === 'qm' && segments[2] === 'qr') {
    const query = parsed.search.slice(1);
    if (query.length > 0 && query.length <= 1024 && safeQueryPattern.test(query)) {
      return {
        key: `qr:${query}`,
        url: parsed.href,
        label: 'qm.qq.com',
        target: { kind: 'qr', query },
      };
    }
  }

  return null;
}

/** Whether a URL is a QQ group/profile share link that should never open in an external browser. */
export function isQmShareUrl(rawUrl: string): boolean {
  if (parseQmUrl(rawUrl) !== null) return true;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  if (host === 'qm.qq.com') return true;
  if (host === 'qun.qq.com' && parsed.pathname.startsWith('/universal-share/share')) return true;
  return false;
}
