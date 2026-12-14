import {
  type QzoneComment,
  type QzoneFeed,
  type QzoneFeedPage,
  type QzoneInlineNode,
  type QzoneMediaItem,
  type QzoneQuotedFeed,
  qzoneAppLabel,
  qzoneSpaceUrl,
} from '#core/model/qzone.ts';
import { parseQzonePayload, QzoneApiError } from './http.ts';

const namedEntities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

function asNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

/** Decodes common HTML entities and numeric character references. */
export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : full;
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : full;
    }
    return namedEntities[body.toLowerCase()] ?? full;
  });
}

function normalizeUrl(raw: string): string {
  const trimmed = decodeHtmlEntities(raw).trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (trimmed.startsWith('http://')) return `https://${trimmed.slice('http://'.length)}`;
  if (trimmed.startsWith('https://')) return trimmed;
  return '';
}

function isDecorativeAsset(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    lower.includes('qlogo.cn') ||
    lower.includes('/qzone/em/') ||
    lower.includes('qzonestyle.gtimg.cn/') ||
    lower.includes('imgcache.qq.com/ac/') ||
    lower.includes('/ac/b.gif') ||
    lower.endsWith('/b.gif') ||
    lower.endsWith('/loading.gif')
  );
}

/** Picks the first usable non-decorative media URL from a list of candidate attribute values. */
function pickMediaUrl(...candidates: string[]): string {
  for (const raw of candidates) {
    const normalized = normalizeUrl(raw);
    if (normalized && !isDecorativeAsset(normalized)) return normalized;
  }
  return '';
}

/** Upgrades a Qzone `psc?` thumbnail URL (`/c`, `/m`, `/s`, `/r`, `/a` + `&sce=60-x-x`) to its `/b` full-size variant. */
function upgradeQzonePhotoUrl(raw: string): string {
  const normalized = normalizeUrl(raw);
  if (!normalized || !/\/psc\?\//i.test(normalized)) return normalized;
  return normalized
    .replace(/&sce=60-[23]-[23](?=&|$)/gi, '')
    .replace(/!\/[acmsr](?=&|$)/i, '!/b')
    .replace(/\/[acmsr](?=&(?:ek|bo)=)/i, '/b');
}

function photoUrlQualityScore(url: string): number {
  let score = 0;
  if (/\/o(?=&(?:ek|bo)=)|!\/o(?=&|$)/i.test(url)) score += 10;
  else if (/\/b(?=&(?:ek|bo)=)|!\/b(?=&|$)/i.test(url)) score += 8;
  else if (/\/m(?=&(?:ek|bo)=)|!\/m(?=&|$)/i.test(url)) score -= 2;
  else if (/\/[acsr](?=&(?:ek|bo)=)|!\/[acsr](?=&|$)/i.test(url)) score -= 8;
  if (/(?:raw|origin|original|large|big)/i.test(url)) score += 4;
  if (/&sce=60-[23]-[23](?=&|$)/i.test(url)) score -= 6;
  if (/(?:small|thumb|\/100(?:[/?#]|$)|\/200(?:[/?#]|$))/i.test(url)) score -= 5;
  return score;
}

function mediaDedupKey(url: string): string {
  return upgradeQzonePhotoUrl(url).replace(/&rf=[^&]+/gi, '');
}

function extractHrefPreUrl(anchorOpenTag: string): string {
  const href = readAttr(anchorOpenTag, 'href').trim();
  if (!href || href.startsWith('javascript:')) return '';
  try {
    const parsed = new URL(href, 'https://user.qzone.qq.com');
    const pre = parsed.searchParams.get('pre')?.trim() ?? '';
    return pre && pre !== '||' ? pre : '';
  } catch {
    return '';
  }
}

function pickBestFullPhotoUrl(candidates: readonly string[]): string {
  const expanded = new Set<string>();
  for (const raw of candidates) {
    const normalized = normalizeUrl(raw);
    if (!normalized || isDecorativeAsset(normalized)) continue;
    const upgraded = upgradeQzonePhotoUrl(normalized);
    if (upgraded && !isDecorativeAsset(upgraded)) expanded.add(upgraded);
    expanded.add(normalized);
  }
  let best = '';
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const url of expanded) {
    const score = photoUrlQualityScore(url);
    if (score > bestScore) {
      bestScore = score;
      best = url;
    }
  }
  return best;
}

/**
 * Splits normalized Qzone text containing `[em]eXXXX[/em]`, `@{uin:...,nick:...}`, `#topic#`, and URLs into structured
 * inline nodes.
 */
export function parseInlineNodes(raw: string): QzoneInlineNode[] {
  const text = raw.replace(/\r\n?/g, '\n');
  if (!text) return [];
  const tokenPattern =
    /\[em\]([eE]\d+)\[\/em\]|@\{uin:(\d+),nick:([^,}]+)(?:,[^}]*)?\}|(https?:\/\/[^\s<>"'`\u3000]+)|#([^#\n]{1,40})#/g;
  const nodes: QzoneInlineNode[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(tokenPattern)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      nodes.push({ type: 'text', text: text.slice(lastIndex, start) });
    }
    if (match[1]) {
      const code = match[1].toLowerCase();
      nodes.push({
        type: 'face',
        code,
        url: `https://qzonestyle.gtimg.cn/qzone/em/${code}.gif`,
      });
    } else if (match[2] && match[3]) {
      nodes.push({
        type: 'mention',
        uin: Number(match[2]),
        name: decodeHtmlEntities(match[3]).trim(),
      });
    } else if (match[4]) {
      const url = match[4].replace(/[),.;!?，。！？；：]+$/, '');
      const trailing = match[4].slice(url.length);
      nodes.push({ type: 'link', url, label: url });
      if (trailing) nodes.push({ type: 'text', text: trailing });
    } else if (match[5]) {
      nodes.push({ type: 'topic', label: match[5].trim() });
    }
    lastIndex = start + match[0].length;
  }

  if (lastIndex < text.length) {
    nodes.push({ type: 'text', text: text.slice(lastIndex) });
  }
  return nodes;
}

/** Converts a Qzone HTML fragment into plain text with `[em]eXXXX[/em]` markers preserved for `parseInlineNodes`. */
function htmlFragmentToText(fragment: string): string {
  let text = fragment;
  // Convert Qzone inline emoticon `<img>` tags back to `[em]eXXXX[/em]` tokens before stripping tags.
  text = text.replace(
    /<img\b[^>]*\b(?:src|orgsrc|data-src)=["'][^"']*\/em\/(e\d+)(?:@\dx)?\.(?:gif|png|webp)[^"']*["'][^>]*>/gi,
    (_full, code: string) => `[em]${code.toLowerCase()}[/em]`,
  );
  // Convert `<a ... link="nameCard_12345">@Nick</a>` into `@{uin:12345,nick:Nick}` tokens.
  text = text.replace(
    /<a\b[^>]*\blink=["']nameCard_(\d+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_full, uin: string, inner: string) => {
      const nick = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ''))
        .replace(/^@/, '')
        .trim();
      return nick ? `@{uin:${uin},nick:${nick}}` : '';
    },
  );
  // Preserve line breaks.
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/(p|div|li)>/gi, '\n');
  // Strip remaining HTML tags.
  text = text.replace(/<[^>]+>/g, '');
  text = decodeHtmlEntities(text);
  // Collapse HTML indentation (tabs / long horizontal space runs) while preserving intentional line breaks.
  text = text.replace(/[ \t\f\v]+/g, ' ').replace(/ *\n */g, '\n');
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

interface ElementRange {
  inner: string;
  start: number;
  end: number;
}

/** Extracts the inner HTML and outer byte range of the first element whose `class` contains `className`. */
function extractFirstElementRangeByClass(html: string, className: string): ElementRange | undefined {
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const openRegex = new RegExp(`<([a-z][a-z0-9]*)\\b[^>]*\\bclass=["'][^"']*\\b${escaped}\\b[^"']*["'][^>]*>`, 'i');
  const openMatch = openRegex.exec(html);
  if (!openMatch) return undefined;
  const tagName = (openMatch[1] ?? 'div').toLowerCase();
  const contentStart = openMatch.index + openMatch[0].length;
  const tagPattern = new RegExp(`<(\\/?)${tagName}\\b[^>]*>`, 'gi');
  tagPattern.lastIndex = contentStart;
  let depth = 1;
  while (true) {
    const next = tagPattern.exec(html);
    if (!next) return { inner: html.slice(contentStart), start: openMatch.index, end: html.length };
    const isClosing = next[1] === '/';
    const isSelfClosing = next[0].endsWith('/>');
    if (isClosing) {
      depth -= 1;
      if (depth === 0) {
        return {
          inner: html.slice(contentStart, next.index),
          start: openMatch.index,
          end: next.index + next[0].length,
        };
      }
    } else if (!isSelfClosing) {
      depth += 1;
    }
  }
}

/** Extracts the inner HTML of the first element whose `class` attribute contains `className`. */
function extractFirstElementByClass(html: string, className: string): string | undefined {
  return extractFirstElementRangeByClass(html, className)?.inner;
}

/** Extracts all outer blocks matching a tag + class name (used for comments). */
function extractAllElementsByClass(
  html: string,
  tagName: string,
  className: string,
): { openTag: string; inner: string }[] {
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const openRegex = new RegExp(`<${tagName}\\b[^>]*\\bclass=["'][^"']*\\b${escaped}\\b[^"']*["'][^>]*>`, 'gi');
  const tagPattern = new RegExp(`<(\\/?)${tagName}\\b[^>]*>`, 'gi');
  const results: { openTag: string; inner: string }[] = [];
  let cursor = 0;

  while (cursor < html.length) {
    openRegex.lastIndex = cursor;
    const openMatch = openRegex.exec(html);
    if (!openMatch) break;
    const contentStart = openMatch.index + openMatch[0].length;
    tagPattern.lastIndex = contentStart;
    let depth = 1;
    let endIndex = html.length;
    let nextCursor = html.length;
    while (true) {
      const next = tagPattern.exec(html);
      if (!next) break;
      const isClosing = next[1] === '/';
      const isSelfClosing = next[0].endsWith('/>');
      if (isClosing) {
        depth -= 1;
        if (depth === 0) {
          endIndex = next.index;
          nextCursor = next.index + next[0].length;
          break;
        }
      } else if (!isSelfClosing) {
        depth += 1;
      }
    }
    results.push({ openTag: openMatch[0], inner: html.slice(contentStart, endIndex) });
    cursor = nextCursor;
  }
  return results;
}

function readAttr(tag: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`\\b${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return decodeHtmlEntities(match?.[1] ?? match?.[2] ?? '');
}

function extractMediaFromHtml(html: string): QzoneMediaItem[] {
  const media: QzoneMediaItem[] = [];
  const seen = new Set<string>();

  // Strip feed header / author avatar area before scanning media so avatars and badges never leak into media grids.
  let scanHtml = html;
  for (const headerClass of ['f-single-head', 'f-user-info', 'f-user-pto']) {
    const range = extractFirstElementRangeByClass(scanHtml, headerClass);
    if (range) scanHtml = scanHtml.slice(0, range.start) + scanHtml.slice(range.end);
  }

  // Video blocks first (balanced tags) so cover images are attached to videos instead of duplicated as plain photos.
  for (const videoClass of ['img-box-video', 'f-video-wrap', 'video-wrap']) {
    for (const entry of extractAllElementsByClass(scanHtml, 'div', videoClass)) {
      const coverMatch = /<img\b[^>]*>/i.exec(entry.inner);
      const rawCoverUrl = coverMatch
        ? pickMediaUrl(
            readAttr(coverMatch[0], 'data-src'),
            readAttr(coverMatch[0], 'orgsrc'),
            readAttr(coverMatch[0], 'data-original'),
            readAttr(coverMatch[0], 'src'),
          )
        : '';
      const coverUrl = upgradeQzonePhotoUrl(rawCoverUrl) || rawCoverUrl;
      const videoUrl = normalizeUrl(
        readAttr(entry.openTag, 'data-videourl') ||
          readAttr(entry.openTag, 'data-playurl') ||
          readAttr(entry.openTag, 'url') ||
          readAttr(entry.inner, 'data-videourl') ||
          readAttr(entry.inner, 'data-playurl'),
      );
      const coverKey = coverUrl ? mediaDedupKey(coverUrl) : '';
      if (coverUrl && coverKey && !seen.has(coverKey)) {
        seen.add(coverKey);
        media.push({
          type: 'video',
          coverUrl,
          ...(videoUrl ? { url: videoUrl } : {}),
        });
      }
    }
  }

  // Collect all `.img-box` / `.f-ct-img` containers rather than only the first one (multi-block & repost layouts may
  // have multiple containers or an earlier empty wrapper).
  const mediaContainers = [
    ...extractAllElementsByClass(scanHtml, 'div', 'img-box').map((entry) => entry.inner),
    ...extractAllElementsByClass(scanHtml, 'div', 'f-ct-img').map((entry) => entry.inner),
  ];
  const imgArea = mediaContainers.length > 0 ? mediaContainers.join('\n') : scanHtml;

  // Prefer `<a ... class="...img-item...">` because anchor attributes carry higher-resolution photo URLs.
  const anchorPattern = /<a\b[^>]*\bclass=["'][^"']*img-item[^"']*["'][^>]*>[\s\S]*?<\/a>/gi;
  for (const match of imgArea.matchAll(anchorPattern)) {
    const block = match[0];
    const openAnchor = /^<a\b[^>]*>/i.exec(block)?.[0] ?? '';
    // Skip trailing "+N / 查看更多" placeholder anchors that carry no real photo `<img>` or point to non-photo tiles.
    if (/\b(?:img-item-more|img-more|f-more)\b/i.test(openAnchor)) continue;
    const imgTag = /<img\b[^>]*>/i.exec(block)?.[0] ?? '';
    const thumb = pickMediaUrl(
      readAttr(imgTag, 'data-src'),
      readAttr(imgTag, 'orgsrc'),
      readAttr(imgTag, 'data-original'),
      readAttr(imgTag, 'src'),
    );
    const full = pickBestFullPhotoUrl([
      ...readAttr(openAnchor, 'data-originurl').split('|'),
      ...readAttr(openAnchor, 'data-pickey').split(','),
      readAttr(openAnchor, 'data-origin'),
      readAttr(openAnchor, 'data-orig'),
      readAttr(openAnchor, 'data-bigurl'),
      readAttr(openAnchor, 'data-fullsrc'),
      readAttr(openAnchor, 'data-raw'),
      readAttr(openAnchor, 'data-original'),
      readAttr(openAnchor, 'data-picurl'),
      readAttr(openAnchor, 'data-url'),
      readAttr(openAnchor, 'data-src'),
      readAttr(openAnchor, 'orgsrc'),
      extractHrefPreUrl(openAnchor),
      ...readAttr(imgTag, 'data-originurl').split('|'),
      readAttr(imgTag, 'data-origin'),
      readAttr(imgTag, 'data-orig'),
      readAttr(imgTag, 'data-bigurl'),
      readAttr(imgTag, 'data-fullsrc'),
      readAttr(imgTag, 'data-raw'),
      readAttr(imgTag, 'data-original'),
      readAttr(imgTag, 'orgsrc'),
      readAttr(imgTag, 'data-src'),
      readAttr(imgTag, 'src'),
      thumb,
    ]);
    const url = full || thumb;
    const key = url ? mediaDedupKey(url) : '';
    if (!url || !key || seen.has(key)) continue;
    seen.add(key);
    const width = asNumber(readAttr(imgTag, 'data-width') || readAttr(imgTag, 'width'));
    const height = asNumber(readAttr(imgTag, 'data-height') || readAttr(imgTag, 'height'));
    media.push({
      type: 'image',
      url,
      thumbUrl: thumb || url,
      ...(width > 0 ? { width } : {}),
      ...(height > 0 ? { height } : {}),
    });
  }

  // Fallback for `<img>` tags not wrapped in `.img-item`.
  if (media.length === 0) {
    const imgPattern = /<img\b[^>]*>/gi;
    for (const match of imgArea.matchAll(imgPattern)) {
      const tag = match[0];
      const thumb = pickMediaUrl(
        readAttr(tag, 'data-src'),
        readAttr(tag, 'orgsrc'),
        readAttr(tag, 'data-original'),
        readAttr(tag, 'src'),
      );
      const full = pickBestFullPhotoUrl([
        ...readAttr(tag, 'data-originurl').split('|'),
        readAttr(tag, 'data-origin'),
        readAttr(tag, 'data-orig'),
        readAttr(tag, 'data-bigurl'),
        readAttr(tag, 'data-fullsrc'),
        readAttr(tag, 'data-raw'),
        readAttr(tag, 'data-original'),
        readAttr(tag, 'orgsrc'),
        readAttr(tag, 'data-src'),
        readAttr(tag, 'src'),
        thumb,
      ]);
      const url = full || thumb;
      const key = url ? mediaDedupKey(url) : '';
      if (!url || !key || seen.has(key)) continue;
      seen.add(key);
      media.push({ type: 'image', url, thumbUrl: thumb || url });
    }
  }

  return media;
}

function extractLikesFromHtml(html: string): {
  likeCount: number;
  liked: boolean;
  likePreview: { uin: number; name: string }[];
} {
  const liked = /\bitem-on\b[^>]*data-clicklog=["']like["']|data-clicklog=["']like["'][^>]*\bitem-on\b/i.test(html);
  const likeListHtml = extractFirstElementByClass(html, 'f-like-list');
  if (!likeListHtml) {
    const countMatch = /data-likecnt=["'](\d+)["']/i.exec(html);
    return { likeCount: asNumber(countMatch?.[1]), liked, likePreview: [] };
  }
  const likePreview: { uin: number; name: string }[] = [];
  const seen = new Set<number>();
  const userRegex = /<a\b[^>]*\blink=["']nameCard_(\d+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of likeListHtml.matchAll(userRegex)) {
    const uin = Number(match[1]);
    const name = decodeHtmlEntities((match[2] ?? '').replace(/<[^>]+>/g, '')).trim();
    if (uin > 0 && name && !seen.has(uin)) {
      seen.add(uin);
      likePreview.push({ uin, name });
    }
  }
  const countMatch = /data-likecnt=["'](\d+)["']/i.exec(html) ?? /共\s*(\d+)\s*人觉得很赞/.exec(likeListHtml);
  const likeCount = Math.max(asNumber(countMatch?.[1]), likePreview.length);
  return { likeCount, liked, likePreview };
}

function extractCommentsFromHtml(html: string): QzoneComment[] {
  const commentsContainer = extractFirstElementByClass(html, 'mod-comments');
  if (!commentsContainer) return [];
  const items = extractAllElementsByClass(commentsContainer, 'li', 'comments-item');
  const comments: QzoneComment[] = [];

  for (const [index, entry] of items.entries()) {
    const authorUin = asNumber(readAttr(entry.openTag, 'data-uin'));
    const authorName = readAttr(entry.openTag, 'data-nick') || (authorUin > 0 ? String(authorUin) : '未知用户');
    const id = readAttr(entry.openTag, 'data-tid') || `c-${index}`;
    const contentHtml = extractFirstElementByClass(entry.inner, 'comments-content') ?? '';
    if (!contentHtml) continue;

    // Strip the nested `.comments-op` timestamp/action bar and sub-comments list from the comment body.
    let bodyHtml = contentHtml
      .replace(/<div\b[^>]*\bclass=["'][^"']*comments-op[^"']*["'][^>]*>[\s\S]*$/i, '')
      .replace(/<div\b[^>]*\bclass=["'][^"']*mod-comments-sub[^"']*["'][^>]*>[\s\S]*$/i, '');

    // Remove the leading author link (`<a>Author</a> : `) and detect optional `回复 <a>Target</a> :`.
    let replyToUin: number | undefined;
    let replyToName: string | undefined;
    const replyMatch = /回复\s*<a\b[^>]*\blink=["']nameCard_(\d+)["'][^>]*>([\s\S]*?)<\/a>\s*[:：]?/i.exec(bodyHtml);
    if (replyMatch) {
      replyToUin = Number(replyMatch[1]);
      replyToName = decodeHtmlEntities((replyMatch[2] ?? '').replace(/<[^>]+>/g, '')).trim();
      bodyHtml = bodyHtml.slice(replyMatch.index + replyMatch[0].length);
    } else {
      bodyHtml = bodyHtml.replace(
        /^\s*<a\b[^>]*\blink=["']nameCard_\d+["'][^>]*>[\s\S]*?<\/a>\s*(?:&nbsp;|\s)*[:：]\s*/i,
        '',
      );
    }

    const bodyText = htmlFragmentToText(bodyHtml);
    if (!bodyText) continue;
    comments.push({
      id,
      authorUin,
      authorName,
      ...(replyToUin ? { replyToUin, replyToName } : {}),
      time: 0,
      content: parseInlineNodes(bodyText),
    });
  }
  return comments;
}

function extractQuoteFromHtml(html: string): { quote: QzoneQuotedFeed; start: number; end: number } | undefined {
  const range =
    extractFirstElementRangeByClass(html, 'f-reprint') ??
    extractFirstElementRangeByClass(html, 'txt-box-reprint') ??
    extractFirstElementRangeByClass(html, 'f-ct-txtimg');
  if (!range) return undefined;
  const quoteBlock = range.inner;

  // Qzone reuses `.f-reprint` / `.txt-box-reprint` / `.f-ct-txtimg` wrappers in some original post templates (wrapping
  // only `.img-box` and `来自 <a class="phone-style">...</a>`). A genuine repost always identifies the original author
  // via a `nameCard_<uin>` link with a valid QQ number and non-empty display name.
  const titleHtml = extractFirstElementByClass(quoteBlock, 'txt-box-title');
  const authorSource = titleHtml ?? extractFirstElementByClass(quoteBlock, 'txt-box') ?? quoteBlock;
  const authorMatch = /<a\b[^>]*\blink=["']nameCard_(\d+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(authorSource);
  if (!authorMatch) return undefined;

  const authorUin = Number(authorMatch[1]);
  const authorName = decodeHtmlEntities((authorMatch[2] ?? '').replace(/<[^>]+>/g, '')).trim();
  if (!Number.isFinite(authorUin) || authorUin < 10_000 || !authorName) return undefined;

  let bodyHtml = titleHtml ?? quoteBlock;
  // Remove device-tail containers (`来自 <a class="phone-style">iPad</a>` etc.) so they never leak into quote text.
  bodyHtml = bodyHtml.replace(
    /<(?:span|div|p)\b[^>]*>(?:(?!<\/(?:span|div|p)>).)*?\b(?:phone-style|custom-tail)\b[\s\S]*?<\/(?:span|div|p)>/gi,
    '',
  );
  bodyHtml = bodyHtml.replace(
    /<(?:span|div|a)\b[^>]*\bclass=["'][^"']*(?:phone-style|custom-tail|f-info-ext)[^"']*["'][^>]*>[\s\S]*?<\/(?:span|div|a)>/gi,
    '',
  );
  // Strip the leading quoted author link (`<a link="nameCard_...">Author</a><span>：</span>`) before converting to text
  // so neither a duplicate `@Author` nor a stray leading `： ` remains inside the quote body.
  bodyHtml = bodyHtml.replace(
    /^\s*(?:<[^>]+>\s*)*<a\b[^>]*\blink=["']nameCard_\d+["'][^>]*>[\s\S]*?<\/a>(?:<[^>]+>|\s|&nbsp;)*[:：]?(?:<\/[^>]+>|\s|&nbsp;)*/i,
    '',
  );
  let bodyText = htmlFragmentToText(bodyHtml);
  bodyText = bodyText.replace(new RegExp(`^@\\{uin:${authorUin},nick:[^}]+\\}\\s*[:：]?\\s*`), '');
  if (bodyText.startsWith(authorName)) {
    bodyText = bodyText.slice(authorName.length).replace(/^\s*[:：]\s*/, '');
  }
  bodyText = bodyText.replace(/^\s*[:：]\s*/, '');
  const media = extractMediaFromHtml(quoteBlock);
  if (!bodyText && media.length === 0) return undefined;
  return {
    quote: {
      authorUin,
      authorName,
      content: parseInlineNodes(bodyText),
      media,
    },
    start: range.start,
    end: range.end,
  };
}

function assertOkCode(root: Record<string, unknown>) {
  const code = asNumber(root.code);
  const subcode = asNumber(root.subcode);
  const message = asString(root.message);
  if (code === 0) return;
  if (code === -3000 || code === 1002 || subcode === -4001) {
    throw new QzoneApiError('auth_expired', message || '登录态已失效', code);
  }
  if (code === -10000 || code === -10001) {
    throw new QzoneApiError('rate_limited', message || '请求频率受限', code);
  }
  if (code === -4009 || code === -4006 || message.includes('权限') || message.includes('主人设置')) {
    throw new QzoneApiError('permission_denied', message || '对方空间设置了访问权限', code);
  }
  throw new QzoneApiError('upstream', message || `QQ 空间返回错误（${code}）`, code);
}

const adClassPattern = /\bclass=["'][^"']*\b(?:f-single-biz|f-single-gdt|qz-ad|gdt-ad|f-ad|f-gdt|qz_gdt|feed-ad)\b/i;
const adAttrPattern = /\b(?:data-gdt|data-ad(?:id|type|flag)?|ad_flag|gdt_ping|gdt_click|gdt_trace)\s*=/i;
const adClicklogPattern = /\bdata-clicklog=["'](?:gdt|ad)[_-]?/i;
const adDomainPattern = /(?:https?:)?\/\/(?:[a-z0-9-]+\.)?(?:gdt\.qq\.com|ugdtimg\.com|e\.qq\.com|pgdt\.gtimg\.cn)\b/i;
const adBadgePattern =
  /<(?:span|a|i|em)\b[^>]*\bclass=["'][^"']*(?:ad|biz|gdt|sponsor)[^"']*["'][^>]*>\s*广告\s*<\/(?:span|a|i|em)>/i;

function isTruthyFlag(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    return trimmed === '1' || trimmed === 'true';
  }
  return false;
}

/** Detects Tencent GDT (广点通) and promoted/sponsored feed cards injected into `feeds3_html_more`. */
function isAdFeed(record: Record<string, unknown>, html: string): boolean {
  if (
    isTruthyFlag(record.is_ad) ||
    isTruthyFlag(record.is_gdt) ||
    isTruthyFlag(record.ad_flag) ||
    isTruthyFlag(record.is_adv) ||
    isTruthyFlag(record.isAd) ||
    isTruthyFlag(record.isGdt)
  ) {
    return true;
  }
  if (record.gdt_data || record.ad_info || record.adv_info || record.gdt) {
    return true;
  }
  const key = asString(record.key).toLowerCase();
  if (key.includes('gdt') || key.startsWith('ad_')) return true;
  if (!html) return false;
  return (
    adClassPattern.test(html) ||
    adAttrPattern.test(html) ||
    adClicklogPattern.test(html) ||
    adDomainPattern.test(html) ||
    adBadgePattern.test(html)
  );
}

function extractAuthorFromHtml(html: string): { uin: number; name: string } {
  const head =
    extractFirstElementByClass(html, 'f-single-head') ??
    extractFirstElementByClass(html, 'f-user-info') ??
    extractFirstElementByClass(html, 'f-nick') ??
    '';
  if (!head) return { uin: 0, name: '' };
  const match = /<a\b[^>]*\blink=["']nameCard_(\d+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(head);
  if (!match) return { uin: 0, name: '' };
  const uin = Number(match[1]);
  const name = decodeHtmlEntities((match[2] ?? '').replace(/<[^>]+>/g, '')).trim();
  return { uin: Number.isFinite(uin) ? uin : 0, name };
}

function parseBooleanFlag(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === '1' || lower === 'true' || lower === 'yes') return true;
    if (lower === '0' || lower === 'false' || lower === 'no') return false;
  }
  return undefined;
}

/** Extracts a balanced `{ ... }` object literal starting at `openBraceIndex`, respecting JS string literals. */
function extractBalancedObjectLiteral(source: string, openBraceIndex: number): string | null {
  if (source[openBraceIndex] !== '{') return null;
  let depth = 0;
  let quote: string | null = null;
  for (let i = openBraceIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(openBraceIndex, i + 1);
    }
  }
  return null;
}

function extractHomeFeedBlocks(html: string): string[] {
  const blocks: string[] = [];
  const startPattern = /<li\b[^>]*class=(["'])[^"']*\bf-single\b[^"']*\1[^>]*>/gi;
  const starts: number[] = [];
  let match = startPattern.exec(html);
  while (match !== null) {
    starts.push(match.index);
    match = startPattern.exec(html);
  }
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i] ?? 0;
    const nextStart = starts[i + 1];
    const end = nextStart !== undefined ? nextStart : html.indexOf('</ul>', start);
    if (end > start) blocks.push(html.slice(start, end));
  }
  return blocks;
}

/** Parses the official Qzone homepage first-screen HTML (`feeds_html_module`). */
export function parseHomeModuleResponse(
  html: string,
  options: { start?: number; count: number; targetUin: number },
): QzoneFeedPage {
  const varMatch = /var\s+_feedsdata\s*=\s*\{/.exec(html);
  const literal = varMatch ? extractBalancedObjectLiteral(html, varMatch.index + varMatch[0].length - 1) : null;
  if (!literal) {
    const plainText = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    if (/主人设置了保密|没有权限|无权|访问受限|仅主人|权限/.test(plainText)) {
      throw new QzoneApiError('permission_denied', '对方空间设置了访问权限，无法查看');
    }
    if (/请先登录|未登录|登录态/.test(plainText)) {
      throw new QzoneApiError('auth_expired', 'QQ 空间登录态已失效');
    }
    throw new QzoneApiError('upstream', '无法解析 QQ 空间主页数据');
  }

  let payload: unknown;
  try {
    payload = parseQzonePayload(literal);
  } catch {
    throw new QzoneApiError('upstream', '无法解析 QQ 空间主页数据');
  }

  const root = asRecord(payload);
  const data = asRecord(root?.data);
  if (data) {
    const blocks = extractHomeFeedBlocks(html);
    if (blocks.length > 0) {
      const used = new Set<number>();
      let globalIndex = 0;
      for (const bucketKey of ['host_data', 'firstpage_data', 'friend_data', 'about_data', 'data'] as const) {
        const bucket = data[bucketKey];
        if (!Array.isArray(bucket)) continue;
        for (const entry of bucket) {
          const record = asRecord(entry);
          const idx = globalIndex;
          globalIndex += 1;
          if (!record || asString(record.html)) continue;
          const key = asString(record.key);
          const idPart = `${asString(record.uin)}_${asString(record.appid)}_${asString(record.typeid)}_${asString(record.abstime)}`;
          let blockIndex = blocks.findIndex((block, blockIdx) => {
            if (used.has(blockIdx)) return false;
            return (
              (key.length > 0 && block.includes(`data-key="${key}"`)) || (idPart.length > 3 && block.includes(idPart))
            );
          });
          if (blockIndex < 0 && idx < blocks.length && !used.has(idx)) {
            blockIndex = idx;
          }
          if (blockIndex >= 0 && blocks[blockIndex]) {
            used.add(blockIndex);
            record.html = blocks[blockIndex];
          }
        }
      }
    }
  }

  return parseHtmlFeedsResponse(payload, 'feeds_act', options);
}

/** Parses responses from `feeds3_html_more` (friend timeline) and `feeds_html_act_all` (single user timeline). */
export function parseHtmlFeedsResponse(
  payload: unknown,
  source: 'feeds3' | 'feeds_act',
  options: { start?: number; pagenum?: number; count: number; targetUin?: number },
): QzoneFeedPage {
  const root = asRecord(payload);
  if (!root) throw new QzoneApiError('upstream', 'QQ 空间返回格式异常');
  assertOkCode(root);

  const data = asRecord(root.data);
  const main = asRecord(data?.main);
  const rawList: unknown[] = [];
  for (const bucketKey of ['host_data', 'firstpage_data', 'friend_data', 'about_data', 'data'] as const) {
    const bucket = data?.[bucketKey];
    if (Array.isArray(bucket)) rawList.push(...bucket);
  }
  const items: QzoneFeed[] = [];
  const seenIds = new Set<string>();
  let lastRawAbstime = 0;

  for (const [index, entry] of rawList.entries()) {
    const record = asRecord(entry);
    if (!record) continue;
    const abstime = asNumber(record.abstime);
    if (abstime > 0) lastRawAbstime = abstime;

    const html = asString(record.html);
    if (isAdFeed(record, html)) continue;

    const htmlAuthor = extractAuthorFromHtml(html);
    const authorUin = asNumber(record.uin) || asNumber(record.opuin) || htmlAuthor.uin || options.targetUin || 0;
    // Friend timeline entries without a valid QQ number (< 10000) are promoted/system cards rather than real friends.
    if (source === 'feeds3' && authorUin < 10_000) continue;

    const authorName =
      decodeHtmlEntities(asString(record.nickname)).trim() ||
      htmlAuthor.name ||
      (authorUin > 0 ? String(authorUin) : '未知好友');
    const appid = asNumber(record.appid) || 311;
    const tid = asString(record.key) || asString(record.feedstime) || `${abstime || index}`;
    const id = `${authorUin}_${tid}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    // Strip only the likes/comments footer containers (using balanced tags) so repost/media containers are never cut.
    let bodySection = html;
    for (const footerClass of ['f-single-foot', 'f-op-detail', 'f-like-list', 'f-like', 'mod-comments']) {
      while (true) {
        const range = extractFirstElementRangeByClass(bodySection, footerClass);
        if (!range) break;
        bodySection = bodySection.slice(0, range.start) + bodySection.slice(range.end);
      }
    }

    const infoHtml = extractFirstElementByClass(bodySection, 'f-info') ?? '';
    const textContent = htmlFragmentToText(infoHtml);
    const extractedQuote = extractQuoteFromHtml(bodySection);
    let quote = extractedQuote?.quote;
    let media: QzoneMediaItem[];
    if (extractedQuote && quote) {
      // Repost feeds carry commentary only; any media in the HTML belongs to the quoted original post rather than the
      // outer repost wrapper. Move sibling media (if any) into `quote.media` without duplicates.
      const remainingHtml = bodySection.slice(0, extractedQuote.start) + bodySection.slice(extractedQuote.end);
      const siblingMedia = extractMediaFromHtml(remainingHtml);
      if (siblingMedia.length > 0) {
        const existingKeys = new Set(
          quote.media.map((item) => (item.type === 'image' ? item.url : item.url || item.coverUrl)),
        );
        const mergedMedia = [...quote.media];
        for (const item of siblingMedia) {
          const key = item.type === 'image' ? item.url : item.url || item.coverUrl;
          if (!existingKeys.has(key)) {
            existingKeys.add(key);
            mergedMedia.push(item);
          }
        }
        quote = { ...quote, media: mergedMedia };
      }
      media = [];
    } else {
      media = extractMediaFromHtml(bodySection);
    }
    const deviceHtml =
      extractFirstElementByClass(html, 'custom-tail') ?? extractFirstElementByClass(html, 'phone-style') ?? '';
    const device = htmlFragmentToText(deviceHtml).replace(/^来自\s*/, '') || undefined;
    const { likeCount, liked, likePreview } = extractLikesFromHtml(html);
    const comments = extractCommentsFromHtml(html);

    const curkey = asString(record.curlikekey) || readAttr(html, 'data-curkey');
    const unikey = asString(record.orglikekey) || readAttr(html, 'data-unikey') || curkey;
    const topicId = authorUin > 0 && tid ? `${authorUin}_${tid}__1` : '';
    const content = parseInlineNodes(textContent);

    let unsupportedSummary: string | undefined;
    if (content.length === 0 && media.length === 0 && !quote) {
      const appLabel = qzoneAppLabel(appid);
      const fallbackText = htmlFragmentToText(extractFirstElementByClass(bodySection, 'f-ct') ?? bodySection).slice(
        0,
        140,
      );
      unsupportedSummary =
        fallbackText || (appLabel ? `暂不支持完整展示此${appLabel}动态` : '暂不支持完整展示此类型动态');
    }

    items.push({
      id,
      tid,
      appid,
      author: { uin: authorUin, name: authorName },
      time: abstime,
      ...(device ? { device } : {}),
      content,
      media,
      ...(quote ? { quote } : {}),
      likeCount,
      liked,
      likePreview,
      commentCount: comments.length,
      comments,
      ...(unikey || topicId
        ? {
            interaction: {
              unikey,
              curkey: curkey || unikey,
              topicId,
              appid,
              abstime,
            },
          }
        : {}),
      webUrl: qzoneSpaceUrl(authorUin, appid === 311 ? tid : undefined),
      ...(unsupportedSummary ? { unsupportedSummary } : {}),
    });
  }

  let nextCursor: string | null = null;
  let hasMore = false;

  if (source === 'feeds3') {
    const externparam = asString(main?.externparam) || asString(data?.externparam);
    const epParams = externparam ? new URLSearchParams(externparam) : undefined;
    const epBasetime = epParams?.get('basetime') ?? '';
    const epPagenum = asNumber(epParams?.get('pagenum'));
    const lastAbstime = items.at(-1)?.time || lastRawAbstime;
    const nextBegin =
      asString(main?.begintime) ||
      asString(data?.begintime) ||
      epBasetime ||
      (lastAbstime > 0 ? String(lastAbstime) : '');
    const currentPage = options.pagenum && options.pagenum > 0 ? options.pagenum : 1;
    const mainPage = asNumber(main?.pagenum) || epPagenum;
    const nextPagenum = mainPage > currentPage ? mainPage : currentPage + 1;
    const nextDayspac = asString(main?.dayspac) || asString(data?.dayspac);
    const explicitHasMore = parseBooleanFlag(main?.hasMoreFeeds) ?? parseBooleanFlag(data?.has_more);
    hasMore = explicitHasMore !== undefined ? explicitHasMore : rawList.length > 0 && Boolean(nextBegin || externparam);
    if (hasMore && (nextBegin || externparam)) {
      nextCursor = encodeCursor({
        k: 'feeds3',
        b: nextBegin,
        e: externparam,
        p: nextPagenum,
        ...(nextDayspac ? { d: nextDayspac } : {}),
      });
    }
  } else {
    const start = options.start ?? 0;
    const explicitHasMore =
      parseBooleanFlag(main?.hasMoreFeeds) ??
      parseBooleanFlag(main?.hasMoreFeeds_0) ??
      parseBooleanFlag(data?.has_more);
    hasMore =
      rawList.length > 0 &&
      (explicitHasMore !== undefined ? explicitHasMore : rawList.length >= Math.min(options.count, 10));
    const mainOffset = asNumber(main?.offset);
    const nextStart = mainOffset > start ? mainOffset : start + rawList.length;
    if (hasMore && nextStart > start) {
      nextCursor = encodeCursor({ k: 'act', s: nextStart });
    }
  }

  return {
    items,
    nextCursor,
    hasMore,
    source,
  };
}

function extractEmotionText(record: Record<string, unknown>): string {
  const direct = decodeHtmlEntities(asString(record.content)).trim();
  if (direct) return direct;
  if (!Array.isArray(record.conlist)) return '';
  return record.conlist
    .map((part) => {
      const item = asRecord(part);
      if (!item) return '';
      if (asNumber(item.type) === 1) {
        const uin = asNumber(item.uin);
        const nick = decodeHtmlEntities(asString(item.nick)).trim();
        if (uin >= 10_000) return `@{uin:${uin},nick:${nick || String(uin)},who:1}`;
      }
      return decodeHtmlEntities(asString(item.con));
    })
    .join('')
    .trim();
}

function extractEmotionMedia(record: Record<string, unknown>): QzoneMediaItem[] {
  const media: QzoneMediaItem[] = [];
  const seen = new Set<string>();
  const pushUnique = (item: QzoneMediaItem) => {
    const key = item.type === 'image' ? item.url || item.thumbUrl : item.url || item.coverUrl;
    if (!key || seen.has(key)) return;
    seen.add(key);
    media.push(item);
  };

  if (Array.isArray(record.pic)) {
    for (const picEntry of record.pic) {
      const pic = asRecord(picEntry);
      if (!pic) continue;
      const rawUrl = normalizeUrl(asString(pic.url3) || asString(pic.url2) || asString(pic.url1) || asString(pic.url));
      const url = upgradeQzonePhotoUrl(rawUrl) || rawUrl;
      const thumbUrl = normalizeUrl(asString(pic.smallurl) || asString(pic.url2) || rawUrl);
      if (!url) continue;
      const width = asNumber(pic.width);
      const height = asNumber(pic.height);
      pushUnique({
        type: 'image',
        url,
        thumbUrl: thumbUrl || url,
        ...(width > 0 ? { width } : {}),
        ...(height > 0 ? { height } : {}),
      });
    }
  }
  if (Array.isArray(record.video)) {
    for (const videoEntry of record.video) {
      const video = asRecord(videoEntry);
      if (!video) continue;
      const coverUrl = normalizeUrl(asString(video.url1) || asString(video.pic_url));
      const videoUrl = normalizeUrl(asString(video.url3) || asString(video.video_url));
      if (!coverUrl) continue;
      pushUnique({
        type: 'video',
        coverUrl,
        ...(videoUrl ? { url: videoUrl } : {}),
      });
    }
  }
  return media;
}

/** Parses responses from `emotion_cgi_msglist_v6` (structured JSON shuoshuo list for a single user). */
export function parseEmotionMsgListResponse(
  payload: unknown,
  targetUin: number,
  options: { pos: number; num: number },
): QzoneFeedPage {
  const root = asRecord(payload);
  if (!root) throw new QzoneApiError('upstream', 'QQ 空间返回格式异常');
  assertOkCode(root);

  const usrinfo = asRecord(root.usrinfo);
  const fallbackName = decodeHtmlEntities(asString(usrinfo?.name)).trim() || String(targetUin);
  const total = asNumber(root.total);
  const msglist = Array.isArray(root.msglist) ? root.msglist : [];
  const items: QzoneFeed[] = [];

  for (const entry of msglist) {
    const msg = asRecord(entry);
    if (!msg) continue;
    const tid = asString(msg.tid);
    if (!tid) continue;
    const authorUin = asNumber(msg.uin) || targetUin;
    const authorName = decodeHtmlEntities(asString(msg.name)).trim() || fallbackName;
    const time = asNumber(msg.created_time);
    const device =
      decodeHtmlEntities(asString(msg.source_name))
        .trim()
        .replace(/^来自\s*/, '') || undefined;

    const rawText = extractEmotionText(msg);
    const extractedMedia = extractEmotionMedia(msg);

    let media = extractedMedia;
    let quote: QzoneQuotedFeed | undefined;
    const rtCon = asRecord(msg.rt_con);
    const rtTid = asString(msg.rt_tid).trim();
    const rtUin = asNumber(msg.rt_uin);
    const rtRawName = decodeHtmlEntities(asString(msg.rt_uinname)).trim();
    const rtText = rtCon ? extractEmotionText(rtCon) : '';
    const rtOwnMedia = rtCon ? extractEmotionMedia(rtCon) : [];
    const isRepost = Boolean(rtTid || rtUin >= 10_000 || rtRawName || rtText || rtOwnMedia.length > 0);
    if (isRepost) {
      // `emotion_cgi_msglist_v6` attaches the original post's `pic` / `video` on the top-level
      // repost object; move them into the quote block so the reposter only shows commentary.
      const quoteMedia: QzoneMediaItem[] = [];
      const seen = new Set<string>();
      for (const item of [...rtOwnMedia, ...extractedMedia]) {
        const key = item.type === 'image' ? item.url || item.thumbUrl : item.url || item.coverUrl;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        quoteMedia.push(item);
      }
      media = [];
      if (rtText || quoteMedia.length > 0 || rtUin >= 10_000 || rtRawName) {
        const validRtUin = rtUin >= 10_000 ? rtUin : 0;
        quote = {
          authorUin: validRtUin,
          authorName: rtRawName || (validRtUin > 0 ? String(validRtUin) : '原动态'),
          content: parseInlineNodes(rtText),
          media: quoteMedia,
        };
      }
    }

    const comments: QzoneComment[] = [];
    if (Array.isArray(msg.commentlist)) {
      for (const [index, commentEntry] of msg.commentlist.entries()) {
        const comment = asRecord(commentEntry);
        if (!comment) continue;
        const commentText = decodeHtmlEntities(asString(comment.content)).trim();
        if (!commentText) continue;
        const cAuthorUin = asNumber(comment.uin);
        const cAuthorName = decodeHtmlEntities(asString(comment.name)).trim() || String(cAuthorUin);
        comments.push({
          id: asString(comment.tid) || `c-${index}`,
          authorUin: cAuthorUin,
          authorName: cAuthorName,
          time: asNumber(comment.create_time),
          content: parseInlineNodes(commentText),
        });
        if (Array.isArray(comment.list_comment)) {
          for (const [subIndex, subEntry] of comment.list_comment.entries()) {
            const sub = asRecord(subEntry);
            if (!sub) continue;
            const subText = decodeHtmlEntities(asString(sub.content)).trim();
            if (!subText) continue;
            comments.push({
              id: asString(sub.tid) || `c-${index}-${subIndex}`,
              authorUin: asNumber(sub.uin),
              authorName: decodeHtmlEntities(asString(sub.name)).trim() || String(asNumber(sub.uin)),
              replyToUin: cAuthorUin,
              replyToName: cAuthorName,
              time: asNumber(sub.create_time),
              content: parseInlineNodes(subText),
            });
          }
        }
      }
    }

    const commentCount = Math.max(asNumber(msg.cmtnum), comments.length);
    const unikey = qzoneSpaceUrl(authorUin, tid);

    items.push({
      id: `${authorUin}_${tid}`,
      tid,
      appid: 311,
      author: { uin: authorUin, name: authorName },
      time,
      ...(device ? { device } : {}),
      content: parseInlineNodes(rawText),
      media,
      ...(quote ? { quote } : {}),
      likeCount: 0,
      liked: false,
      likePreview: [],
      commentCount,
      comments,
      interaction: {
        unikey,
        curkey: unikey,
        topicId: `${authorUin}_${tid}__1`,
        appid: 311,
        abstime: time,
      },
      webUrl: unikey,
    });
  }

  const nextPos = options.pos + msglist.length;
  const hasMore = msglist.length > 0 && (total > 0 ? nextPos < total : msglist.length >= options.num);
  return {
    items,
    nextCursor: hasMore ? encodeCursor({ k: 'v6', p: nextPos }) : null,
    hasMore,
    source: 'emotion_v6',
  };
}

export type QzoneCursor =
  | { k: 'feeds3'; b: string; e: string; p?: number; d?: string }
  | { k: 'act'; s: number }
  | { k: 'v6'; p: number }
  | { k: 'mock'; p: number };

export function encodeCursor(cursor: QzoneCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeCursor(raw?: string): QzoneCursor | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    const record = asRecord(parsed);
    if (!record) return undefined;
    if (record.k === 'feeds3') {
      const p = Math.floor(asNumber(record.p));
      const d = asString(record.d);
      return {
        k: 'feeds3',
        b: asString(record.b),
        e: asString(record.e),
        ...(p > 0 ? { p } : {}),
        ...(d ? { d } : {}),
      };
    }
    if (record.k === 'act') {
      return { k: 'act', s: Math.max(0, Math.floor(asNumber(record.s))) };
    }
    if (record.k === 'v6') {
      return { k: 'v6', p: Math.max(0, Math.floor(asNumber(record.p))) };
    }
    if (record.k === 'mock') {
      return { k: 'mock', p: Math.max(0, Math.floor(asNumber(record.p))) };
    }
  } catch {
    return undefined;
  }
  return undefined;
}
