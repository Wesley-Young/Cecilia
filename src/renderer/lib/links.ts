/** A piece of plain text or a detected http(s) link inside a message segment. */
export type TextPart = { type: 'text'; text: string } | { type: 'link'; text: string; href: string };

/**
 * Matches `http://` or `https://` followed by RFC 3986 legal URI characters (unreserved, reserved, and `%`) until the
 * first illegal character (whitespace, control chars, quotes, brackets like `<>`/`{}`, or non-ASCII such as CJK text).
 */
const urlPattern = /(?<![A-Za-z])https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi;

const trailingPunctuation = /[.,;:!?]$/;
const validHostname = /^(?:\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)$/i;

function countChar(text: string, target: string): number {
  let count = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === target) count++;
  }
  return count;
}

/** Trims trailing sentence punctuation and unmatched closing delimiters that surround a link in prose. */
function trimTrailingDelimiters(raw: string): string {
  let value = raw;
  while (value.length > 0) {
    if (trailingPunctuation.test(value)) {
      value = value.slice(0, -1);
      continue;
    }
    if (value.endsWith(')') && countChar(value, ')') > countChar(value, '(')) {
      value = value.slice(0, -1);
      continue;
    }
    if (value.endsWith(']') && countChar(value, ']') > countChar(value, '[')) {
      value = value.slice(0, -1);
      continue;
    }
    if (value.endsWith("'") && countChar(value, "'") % 2 === 1) {
      value = value.slice(0, -1);
      continue;
    }
    break;
  }
  return value;
}

function parseHttpUrl(candidate: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
  if (!validHostname.test(parsed.hostname)) return undefined;
  return parsed.href;
}

/** Splits message text into plain-text runs and valid http(s) links, preserving the original string losslessly. */
export function splitTextLinks(text: string): TextPart[] {
  if (!text) return [];
  const parts: TextPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(urlPattern)) {
    const start = match.index;
    const candidate = trimTrailingDelimiters(match[0]);
    const href = parseHttpUrl(candidate);
    if (!href) continue;
    if (start > cursor) parts.push({ type: 'text', text: text.slice(cursor, start) });
    parts.push({ type: 'link', text: candidate, href });
    cursor = start + candidate.length;
  }
  if (cursor === 0) return [{ type: 'text', text }];
  if (cursor < text.length) parts.push({ type: 'text', text: text.slice(cursor) });
  return parts;
}
