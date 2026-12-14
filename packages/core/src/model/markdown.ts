/** Classified destination of a Markdown link or image `scheme="..."` attribute. */
export type MarkdownLinkTarget =
  | { kind: 'http'; url: string }
  | { kind: 'inlinecmd'; command: string; reply: boolean; enter: boolean }
  | { kind: 'profile'; uin: number }
  | { kind: 'unsupported'; raw: string };

const positiveIntegerPattern = /^\d+$/;
const leadingLinkEmojiPattern = /^🔗\s*/u;

function parseHttpUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
      return parsed.href;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function parseBoolParam(raw: string | null): boolean {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}

/**
 * Classifies a Markdown `href` or image `scheme="..."` into a safe Cecilia action:
 * - `http:` / `https:` (and `mqqapi://jumpx` carrying an HTTP(S) `pc_url` / `default_url`) → external link dialog;
 * - `mqqapi://aio/inlinecmd` → QQ bot inline command (fill composer or send immediately);
 * - `mqqapi://card/show_pslcard` (non-group) → native user profile card;
 * - anything else (other `mqqapi://`, `tencent://`, `javascript:`, etc.) → unsupported (never sent to `openExternal`).
 */
export function parseMarkdownLinkTarget(raw: string): MarkdownLinkTarget {
  const trimmed = raw.replaceAll('&amp;', '&').trim();
  if (!trimmed) return { kind: 'unsupported', raw };

  const httpUrl = parseHttpUrl(trimmed);
  if (httpUrl) return { kind: 'http', url: httpUrl };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { kind: 'unsupported', raw: trimmed };
  }

  if (parsed.protocol !== 'mqqapi:') {
    return { kind: 'unsupported', raw: trimmed };
  }

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.replace(/\/+$/, '').toLowerCase();

  // `mqqapi://aio/inlinecmd?command=...&reply=false&enter=true`
  if (host === 'aio' && path === '/inlinecmd') {
    const command = parsed.searchParams.get('command')?.trim();
    if (!command) return { kind: 'unsupported', raw: trimmed };
    return {
      kind: 'inlinecmd',
      command,
      reply: parseBoolParam(parsed.searchParams.get('reply')),
      enter: parseBoolParam(parsed.searchParams.get('enter')),
    };
  }

  // `mqqapi://card/show_pslcard?src_type=internal&version=1&uin=12345`
  if (host === 'card' && path === '/show_pslcard') {
    const cardType = parsed.searchParams.get('card_type')?.toLowerCase();
    const rawUin = parsed.searchParams.get('uin')?.trim() ?? '';
    if (cardType !== 'group' && positiveIntegerPattern.test(rawUin)) {
      const uin = Number(rawUin);
      if (Number.isSafeInteger(uin) && uin > 0) {
        return { kind: 'profile', uin };
      }
    }
    return { kind: 'unsupported', raw: trimmed };
  }

  // `mqqapi://jumpx?pc_url=...&default_url=...`
  if (host === 'jumpx' && path === '') {
    const candidate = parsed.searchParams.get('pc_url') ?? parsed.searchParams.get('default_url');
    const unwrapped = candidate ? parseHttpUrl(candidate) : undefined;
    if (unwrapped) return { kind: 'http', url: unwrapped };
    return { kind: 'unsupported', raw: trimmed };
  }

  return { kind: 'unsupported', raw: trimmed };
}

/** Strips the decorative `🔗` prefix QQ bots often prepend inside Markdown link labels (`[🔗下一页](...)`). */
export function stripLeadingLinkEmoji(text: string): string {
  return text.replace(leadingLinkEmojiPattern, '');
}

/** Parsed metadata carried in a QQ Markdown image's alt text (e.g. `![img #800px #600px cornerRadius=8](url)`). */
export interface MarkdownImageMeta {
  /** Cleaned human-readable description after stripping QQ layout attributes, defaulting to `[图片]`. */
  alt: string;
  width?: number;
  height?: number;
  cornerRadius?: number;
  topSpace?: number;
  bottomSpace?: number;
  scheme?: string;
}

const imageSizePattern = /#(\d+)\s*px[^#]*?#(\d+)\s*px/i;
const imageSchemePattern = /\bscheme="([^"]*)"/i;
const cornerRadiusPattern = /\bcornerRadius=(\d+(?:\.\d+)?)(?:px)?\b/i;
const topSpacePattern = /\btopSpace=(\d+(?:\.\d+)?)(?:px)?\b/i;
const bottomSpacePattern = /\bbottomSpace=(\d+(?:\.\d+)?)(?:px)?\b/i;
const spacedLinkPattern = /(!?\[[^\]\r\n]+\])[^\S\r\n]+\(([a-z][a-z0-9+.-]*:\/\/[^\r\n)]*)\)/gi;
const fenceLinePattern = /^[ \t]{0,3}(`{3,}|~{3,})/;
/** Matches a line that renders no visible content (whitespace, zero-width chars, `&nbsp;`, or empty-label links). */
const invisibleLinePattern = /^(?:[\s\u200b-\u200f\u2060\ufeff]|&nbsp;|&#160;|\[\s*\]\([^)\n]*\))*$/i;

function clampPx(raw: string | undefined, max: number): number | undefined {
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return Math.min(Math.round(parsed), max);
}

/**
 * Extracts QQ's extended image attributes (`#Wpx #Hpx`, `cornerRadius`, `topSpace`, `bottomSpace`, `scheme`) from a
 * Markdown image's alt text and returns the cleaned fallback description.
 */
export function parseMarkdownImageAlt(rawAlt: string): MarkdownImageMeta {
  const sizeMatch = rawAlt.match(imageSizePattern);
  const width = sizeMatch ? Number(sizeMatch[1]) : undefined;
  const height = sizeMatch ? Number(sizeMatch[2]) : undefined;
  const hasSize = width !== undefined && height !== undefined && width > 0 && height > 0;

  const schemeMatch = rawAlt.match(imageSchemePattern);
  const scheme = schemeMatch?.[1]?.replaceAll('&amp;', '&').trim() || undefined;
  const cornerRadius = clampPx(rawAlt.match(cornerRadiusPattern)?.[1], 24);
  const topSpace = clampPx(rawAlt.match(topSpacePattern)?.[1], 32);
  const bottomSpace = clampPx(rawAlt.match(bottomSpacePattern)?.[1], 32);

  const cleaned = rawAlt
    .replace(imageSchemePattern, '')
    .replace(imageSizePattern, '')
    .replace(cornerRadiusPattern, '')
    .replace(topSpacePattern, '')
    .replace(bottomSpacePattern, '')
    .replace(/^\s*img\b/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    alt: cleaned || '[图片]',
    ...(hasSize ? { width, height } : {}),
    ...(cornerRadius !== undefined ? { cornerRadius } : {}),
    ...(topSpace !== undefined ? { topSpace } : {}),
    ...(bottomSpace !== undefined ? { bottomSpace } : {}),
    ...(scheme ? { scheme } : {}),
  };
}

/**
 * Normalizes a Markdown image URL for Cecilia's production CSP (`img-src 'self' data: blob: https:`): upgrades
 * scheme-less and `http:` URLs to `https:` and drops invalid or non-HTTP(S) URLs.
 */
export function normalizeMarkdownImageUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const candidate = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'http:') parsed.protocol = 'https:';
    if (parsed.protocol === 'https:' && parsed.hostname) return parsed.href;
  } catch {
    return undefined;
  }
  return undefined;
}

/** Fixes accidental whitespace in `[text] (scheme://...)` while leaving inline code spans untouched. */
function fixSpacedLinksOutsideInlineCode(line: string): string {
  const parts = line.split(/(`+[^`]*`+)/g);
  return parts.map((part, index) => (index % 2 === 1 ? part : part.replace(spacedLinkPattern, '$1($2)'))).join('');
}

/**
 * Cleans QQ bot Markdown quirks before parsing: strips stray `\x14` face control bytes and tightens `[text] (url)`
 * gaps produced by some bot templates outside code blocks.
 */
export function preprocessMarkdown(raw: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strip stray QQ sysface control byte (\x14)
  const cleaned = raw.replace(/\r\n?/g, '\n').replace(/\x14/g, '');
  let openFenceChar = '';
  let openFenceLen = 0;

  const lines = cleaned.split('\n').map((line) => {
    const fence = line.match(fenceLinePattern);
    if (fence?.[1]) {
      const marker = fence[1];
      const char = marker[0] ?? '';
      if (!openFenceChar) {
        openFenceChar = char;
        openFenceLen = marker.length;
        return line;
      }
      if (char === openFenceChar && marker.length >= openFenceLen && line.trim() === marker) {
        openFenceChar = '';
        openFenceLen = 0;
        return line;
      }
    }
    if (openFenceChar) return line;
    return fixSpacedLinksOutsideInlineCode(line);
  });

  // Drop leading and trailing invisible lines (e.g. empty template slots, `&nbsp;`, zero-width spaces, `[](...)`).
  let start = 0;
  while (start < lines.length && invisibleLinePattern.test(lines[start] ?? '')) start++;
  let end = lines.length;
  while (end > start && invisibleLinePattern.test(lines[end - 1] ?? '')) end--;
  return lines.slice(start, end).join('\n');
}

/** One-line plain-text summary of a Markdown message for conversation previews and reply quotes. */
export function markdownSummary(content: string): string {
  const text = preprocessMarkdown(content)
    // Remove fenced code delimiters while keeping their inner text.
    .replace(/^[ \t]{0,3}(?:`{3,}|~{3,})[^\n]*$/gm, '')
    // Replace Markdown images with a compact label.
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '[图片]')
    // Unwrap links to their visible label; empty-label protocol links disappear.
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    // Strip leading heading, blockquote, and list markers.
    .replace(/^[ \t]{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, '')
    // Strip horizontal rules and table separator rows.
    .replace(/^[ \t]{0,3}(?:[-*_][ \t]*){3,}$/gm, '')
    .replace(/^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*:?-{3,}:?[ \t]*\|?[ \t]*$/gm, '')
    // Strip inline code, math delimiters, and emphasis markers.
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\$\$([\s\S]*?)\$\$/g, '$1')
    .replace(/\\\[([\s\S]*?)\\\]/g, '$1')
    .replace(/\\\(([\s\S]*?)\\\)/g, '$1')
    .replace(/(?<!\\|\$)\$(?!\s)([^$\n]+?)(?<!\s|\\)\$(?!\$)/g, '$1')
    .replace(/(\*\*|__|~~)(.*?)\1/g, '$2')
    .replace(/(\*|_)(?!\s)(.*?)(?<!\s)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim();
  return text || '[Markdown]';
}
