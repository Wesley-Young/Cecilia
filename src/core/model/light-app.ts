export type LightAppSourceKind = 'link' | 'miniapp' | 'music' | 'feed' | 'user' | 'group';

/**
 * `cover` renders a wide 16:10 preview for high-resolution share images (`miniapp`, `feed`); `compact` places a
 * square thumbnail beside the text for types whose server-side previews are tiny 100-140 px thumbnails.
 */
export type LightAppCardLayout = 'cover' | 'compact';

/** Normalized data for standard LightApp share cards (`tuwen`, `miniapp`, `music`, `feed`, `plaintext`, `contact`). */
export interface LightAppCardData {
  kind: 'card';
  layout: LightAppCardLayout;
  appName: string;
  title: string;
  description?: string;
  image?: string;
  sourceName: string;
  sourceIcon?: string;
  sourceKind: LightAppSourceKind;
  url?: string;
}

export type ParsedLightApp = LightAppCardData;

type JsonRecord = Record<string, unknown>;

const bareHostPattern = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[:/?#].*)?$/i;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(record: JsonRecord, key: string): string | undefined {
  const value = record[key];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseUrl(candidate: string): string | undefined {
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Normalizes a jump URL to `http:` or `https:`. Non-web schemes such as `mqqapi:` are dropped so cards only appear
 * clickable when Electron's external-link handler can open them.
 */
function normalizeJumpUrl(raw: string | undefined, allowBareHost = false): string | undefined {
  if (!raw) return undefined;
  if (raw.startsWith('https://') || raw.startsWith('http://')) return parseUrl(raw);
  if (raw.startsWith('//')) return parseUrl(`https:${raw}`);
  if (allowBareHost && bareHostPattern.test(raw)) return parseUrl(`https://${raw}`);
  return undefined;
}

/**
 * Normalizes a card image URL for Cecilia's CSP (`img-src 'self' data: blob: https:`): `http:` and scheme-less URLs
 * are upgraded to `https:`, and `data:image/` URLs are kept as-is.
 */
function normalizeImageUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  if (raw.startsWith('data:image/')) return raw;
  if (raw.startsWith('https://')) return parseUrl(raw);
  if (raw.startsWith('http://')) return parseUrl(`https://${raw.slice('http://'.length)}`);
  if (raw.startsWith('//')) return parseUrl(`https:${raw}`);
  if (bareHostPattern.test(raw)) return parseUrl(`https://${raw}`);
  return undefined;
}

/** Unwraps Qzone feed redirect URLs whose pathname embeds an encoded target after `detail/`. */
function unwrapNestedUrl(raw: string | undefined): string | undefined {
  const normalized = normalizeJumpUrl(raw);
  if (!normalized) return undefined;
  try {
    const parsed = new URL(normalized);
    const marker = 'detail/';
    const index = parsed.pathname.indexOf(marker);
    if (index === -1) return undefined;
    const decoded = decodeURIComponent(parsed.pathname.slice(index + marker.length));
    return normalizeJumpUrl(decoded);
  } catch {
    return undefined;
  }
}

function parseJsonObject(payload: string): JsonRecord | null {
  try {
    const parsed: unknown = JSON.parse(payload);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseCard(appName: string, meta: JsonRecord): LightAppCardData | null {
  switch (appName) {
    case 'com.tencent.tuwen.lua': {
      const news = meta.news;
      if (!isRecord(news)) return null;
      const title = readString(news, 'title') ?? readString(news, 'desc');
      if (!title) return null;
      const desc = readString(news, 'desc');
      const image = normalizeImageUrl(readString(news, 'preview'));
      const sourceIcon = normalizeImageUrl(readString(news, 'tagIcon'));
      const url = normalizeJumpUrl(readString(news, 'pcJumpUrl')) ?? normalizeJumpUrl(readString(news, 'jumpUrl'));
      return {
        kind: 'card',
        layout: 'compact',
        appName,
        title,
        ...(desc && desc !== title ? { description: desc } : {}),
        ...(image ? { image } : {}),
        sourceName: readString(news, 'tag') ?? '网页分享',
        ...(sourceIcon ? { sourceIcon } : {}),
        sourceKind: 'link',
        ...(url ? { url } : {}),
      };
    }

    case 'com.tencent.miniapp.lua': {
      const miniapp = meta.miniapp;
      if (!isRecord(miniapp)) return null;
      const title = readString(miniapp, 'title');
      if (!title) return null;
      const image = normalizeImageUrl(readString(miniapp, 'preview'));
      const sourceIcon = normalizeImageUrl(readString(miniapp, 'sourcelogo'));
      const url = normalizeJumpUrl(readString(miniapp, 'jumpUrl'));
      return {
        kind: 'card',
        layout: 'cover',
        appName,
        title,
        ...(image ? { image } : {}),
        sourceName: readString(miniapp, 'source') ?? '小程序',
        ...(sourceIcon ? { sourceIcon } : {}),
        sourceKind: 'miniapp',
        ...(url ? { url } : {}),
      };
    }

    case 'com.tencent.miniapp_01': {
      const detail = meta.detail_1;
      if (!isRecord(detail)) return null;
      const source = readString(detail, 'title');
      const title = readString(detail, 'desc') ?? source;
      if (!title) return null;
      const image = normalizeImageUrl(readString(detail, 'preview'));
      const sourceIcon = normalizeImageUrl(readString(detail, 'icon'));
      const url = normalizeJumpUrl(readString(detail, 'qqdocurl')) ?? normalizeJumpUrl(readString(detail, 'url'), true);
      return {
        kind: 'card',
        layout: 'cover',
        appName,
        title,
        ...(image ? { image } : {}),
        sourceName: source ?? '小程序',
        ...(sourceIcon ? { sourceIcon } : {}),
        sourceKind: 'miniapp',
        ...(url ? { url } : {}),
      };
    }

    case 'com.tencent.music.lua': {
      const music = meta.music;
      if (!isRecord(music)) return null;
      const title = readString(music, 'title');
      if (!title) return null;
      const description = readString(music, 'desc');
      const image = normalizeImageUrl(readString(music, 'preview'));
      const sourceIcon = normalizeImageUrl(readString(music, 'tagIcon'));
      const url = normalizeJumpUrl(readString(music, 'jumpUrl'));
      return {
        kind: 'card',
        layout: 'compact',
        appName,
        title,
        ...(description ? { description } : {}),
        ...(image ? { image } : {}),
        sourceName: readString(music, 'tag') ?? '音乐',
        ...(sourceIcon ? { sourceIcon } : {}),
        sourceKind: 'music',
        ...(url ? { url } : {}),
      };
    }

    case 'com.tencent.feed.lua': {
      const feed = meta.feed;
      if (!isRecord(feed)) return null;
      const title = readString(feed, 'title');
      if (!title) return null;
      const description = readString(feed, 'forwardMessage');
      const image = normalizeImageUrl(readString(feed, 'cover'));
      const sourceIcon = normalizeImageUrl(readString(feed, 'tagIcon'));
      const pcJumpUrl = readString(feed, 'pcJumpUrl');
      const url =
        unwrapNestedUrl(pcJumpUrl) ?? normalizeJumpUrl(pcJumpUrl) ?? normalizeJumpUrl(readString(feed, 'jumpUrl'));
      return {
        kind: 'card',
        layout: 'cover',
        appName,
        title,
        ...(description ? { description } : {}),
        ...(image ? { image } : {}),
        sourceName: readString(feed, 'tagName') ?? '动态',
        ...(sourceIcon ? { sourceIcon } : {}),
        sourceKind: 'feed',
        ...(url ? { url } : {}),
      };
    }

    case 'com.tencent.plaintext.lua': {
      const feed = meta.feed;
      if (!isRecord(feed)) return null;
      const title = readString(feed, 'content');
      if (!title) return null;
      const sourceIcon = normalizeImageUrl(readString(feed, 'tagIcon'));
      const url = normalizeJumpUrl(readString(feed, 'jumpUrl'));
      return {
        kind: 'card',
        layout: 'compact',
        appName,
        title,
        sourceName: readString(feed, 'tagName') ?? '动态',
        ...(sourceIcon ? { sourceIcon } : {}),
        sourceKind: 'feed',
        ...(url ? { url } : {}),
      };
    }

    case 'com.tencent.contact.lua': {
      const contact = meta.contact;
      if (!isRecord(contact)) return null;
      const title = readString(contact, 'nickname');
      if (!title) return null;
      const tag = readString(contact, 'tag');
      const isGroup = tag === '群名片';
      const rawContact = readString(contact, 'contact');
      const description = isGroup && rawContact ? `${rawContact}…` : undefined;
      const rawAvatar = readString(contact, 'avatar');
      const image = normalizeImageUrl(isGroup && rawAvatar ? rawAvatar.replace('/100', '/') : rawAvatar);
      const url = normalizeJumpUrl(readString(contact, 'jumpUrl'));
      return {
        kind: 'card',
        layout: 'compact',
        appName,
        title,
        ...(description ? { description } : {}),
        ...(image ? { image } : {}),
        sourceName: tag ?? '名片',
        sourceKind: isGroup ? 'group' : 'user',
        ...(url ? { url } : {}),
      };
    }

    default:
      return null;
  }
}

/** Parses a LightApp JSON payload into a normalized card model, or null when unsupported or malformed. */
export function parseLightApp(appName: string, payload: string): ParsedLightApp | null {
  const root = parseJsonObject(payload);
  if (!root || !isRecord(root.meta)) return null;
  const resolvedApp = readString(root, 'app') ?? appName;
  if (!resolvedApp) return null;
  return parseCard(resolvedApp, root.meta);
}

/** Human-readable one-line summary for a LightApp segment, preferring its protocol `prompt`. */
export function lightAppSummary(appName: string, payload: string): string {
  const root = parseJsonObject(payload);
  const prompt = root ? readString(root, 'prompt') : undefined;
  if (prompt) return prompt;
  const parsed = root && isRecord(root.meta) ? parseCard(readString(root, 'app') ?? appName, root.meta) : null;
  if (parsed) return `[${parsed.sourceName}] ${parsed.title}`;
  return `[${appName || '小程序'}]`;
}
