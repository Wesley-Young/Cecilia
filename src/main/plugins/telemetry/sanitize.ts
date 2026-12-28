import type { TelemetryErrorProcess } from './schema.ts';

import { createHash } from 'node:crypto';

const maxMessageLength = 300;
const maxStackLength = 2000;
const maxNameLength = 96;
const maxCodeLength = 64;

/**
 * Scrubs user home directory names, URL credentials/query parameters, bearer tokens, and standalone numeric IDs
 * (such as QQ uin / group uin) from free-form error text before telemetry transmission.
 */
export function sanitizeTelemetryText(input: string, maxLen = maxMessageLength): string {
  let text = input
    // Strip user home folder names on macOS, Linux, and Windows.
    .replace(/\/Users\/[^/\s:'")]+/g, '/Users/<user>')
    .replace(/\/home\/[^/\s:'")]+/g, '/home/<user>')
    .replace(/[A-Za-z]:\\Users\\[^\\\s:'")]+/g, 'C:\\Users\\<user>')
    // Strip profile folders that carry a QQ uin (`profiles/uin-123456`).
    .replace(/uin-[1-9]\d{4,10}/gi, 'uin-<redacted>')
    // Strip URL query strings and credentials.
    .replace(/(https?:\/\/)([^/\s@]+@)?([^\s/?#]+)(\/[^\s?#]*)?(\?[^\s#]*)?/gi, (_m, proto, _auth, host, path) => {
      return `${String(proto)}${String(host)}${path ? String(path) : ''}`;
    })
    // Strip bearer tokens and key=value secrets.
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1<redacted>')
    .replace(/((?:token|secret|password|apikey|api_key|cookie)\s*[:=]\s*)([^\s,;'"&]+)/gi, '$1<redacted>')
    // Mask standalone 5-11 digit numeric IDs while leaving `:line:col` and dotted semver segments untouched.
    .replace(/(?<![\d.:-])\b[1-9]\d{4,10}\b(?![\d.:-])/g, '<id>');

  text = text.trim();
  if (text.length > maxLen) {
    text = `${text.slice(0, maxLen - 1)}…`;
  }
  return text;
}

export function sanitizeTelemetryStack(stack: string | undefined): string | undefined {
  if (!stack) return undefined;
  const lines = stack
    .split(/\r?\n/)
    .slice(0, 18)
    .map((line) => sanitizeTelemetryText(line, 240));
  const joined = lines.join('\n').trim();
  if (!joined) return undefined;
  return joined.length > maxStackLength ? `${joined.slice(0, maxStackLength - 1)}…` : joined;
}

export function sanitizeErrorName(name: string | undefined): string {
  const cleaned = sanitizeTelemetryText(name || 'Error', maxNameLength).replace(/\s+/g, ' ');
  return cleaned || 'Error';
}

export function sanitizeErrorCode(code: string | undefined): string | undefined {
  if (!code) return undefined;
  const cleaned = code
    .trim()
    .replace(/[^a-zA-Z0-9._:-]/g, '')
    .slice(0, maxCodeLength);
  return cleaned || undefined;
}

/** Builds a stable grouping fingerprint from process, error name/code, and normalized top stack frames. */
export function buildErrorFingerprint(
  proc: TelemetryErrorProcess,
  name: string,
  code: string | undefined,
  message: string,
  stack: string | undefined,
): string {
  const frames = (stack ?? '')
    .split(/\r?\n/)
    .filter((line) => /^\s*at\s+/.test(line))
    .slice(0, 3)
    .map((line) => line.replace(/:\d+:\d+\)?$/, '').trim());

  const basis =
    frames.length > 0
      ? [proc, name, code ?? '', ...frames].join('|')
      : [proc, name, code ?? '', message.slice(0, 120)].join('|');

  return createHash('sha256').update(basis, 'utf8').digest('hex').slice(0, 32);
}

/** Maps Cecilia's localized updater error string back to a clean English category for Lawrence aggregation. */
export function classifyUpdaterError(message: string): string {
  if (message.includes('应用程序')) return 'read_only_location';
  if (message.includes('频率受限')) return 'rate_limited';
  if (message.includes('代理')) return 'proxy_error';
  if (message.includes('网络')) return 'network_error';
  if (message.includes('校验')) return 'checksum_error';
  if (message.includes('正在更新')) return 'locked';
  return 'unknown';
}
