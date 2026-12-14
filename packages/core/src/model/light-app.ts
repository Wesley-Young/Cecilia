export type LightAppSourceKind = 'link' | 'miniapp' | 'music' | 'feed' | 'user' | 'group';

/**
 * `cover` renders a wide 16:10 preview for high-resolution share images (`miniapp`, `feed`); `compact` places a
 * square thumbnail beside the text for types whose server-side previews are tiny 100-140 px thumbnails.
 */
export type LightAppCardLayout = 'cover' | 'compact';

/** Structured QQ group share metadata parsed from a `com.tencent.contact.lua` group card (`tag: '群名片'`). */
export interface LightAppGroupCard {
  /** Target QQ group code (UIN). */
  groupCode: number;
  /** Target URL encoded into the scannable QR code (`legacyUrl` HTTP share link or `mqqapi://card/show_pslcard?...`). */
  qrUrl: string;
  /** Optional web share URL (e.g. `qm.qq.com`) carried by `legacyUrl` or `pcJumpUrl`. */
  shareUrl?: string;
  /** Meaningful group intro when the payload provides one other than QQ's generic placeholder. */
  intro?: string;
}

/** Structured QQ group invitation metadata parsed from `mqqapi://group/invite_join` LightApp cards. */
export interface LightAppGroupInvite {
  /** Target QQ group code (UIN). */
  groupCode: number;
  /** Group name carried by the invitation (`groupname` query param or extracted from `desc`). */
  groupName: string;
  /** 64-bit invitation sequence (`msgseq`), stored as a decimal string because it can exceed 2^53. */
  invitationSeq: string;
  /** UIN of the user who sent the invitation (`senderuin`). */
  invitorUin?: number;
  /** UIN of the invited recipient (`receiveruin`). */
  receiverUin?: number;
}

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
  groupCard?: LightAppGroupCard;
  groupInvite?: LightAppGroupInvite;
}

/** Attachment image embedded in a `com.tencent.mannounce` group announcement LightApp payload. */
export interface LightAppAnnouncementImage {
  url: string;
  width?: number;
  height?: number;
}

/** Normalized data for a `com.tencent.mannounce` group announcement LightApp card. */
export interface LightAppGroupAnnouncementData {
  kind: 'group-announcement';
  appName: string;
  title: string;
  content: string;
  groupCode?: number;
  senderUin?: number;
  announcementId?: string;
  time?: number;
  confirmRequired: boolean;
  showTipWindow: boolean;
  image?: LightAppAnnouncementImage;
}

export type ParsedLightApp = LightAppCardData | LightAppGroupAnnouncementData;

type JsonRecord = Record<string, unknown>;

const bareHostPattern = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[:/?#].*)?$/i;
const positiveIntPattern = /^\d{4,15}$/;
const positiveNumberPattern = /^\d+$/;
const positiveDecimalSeqPattern = /^\d+$/;
const hexStringPattern = /^[0-9a-f]+$/i;
const announcementImageKeyPattern = /^[a-z0-9_-]+$/i;
const defaultGroupCardContact = '在这里，发现更多~';
const quotedGroupNamePattern = /“([^”]+)”/;
const announcementPromptPrefixPattern = /^\[群公告\]\s*/;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(record: JsonRecord, key: string): string | undefined {
  const value = record[key];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parsePositiveInt(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!positiveIntPattern.test(trimmed)) return undefined;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) && num > 0 ? num : undefined;
  }
  return undefined;
}

function parsePositiveNumber(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!positiveNumberPattern.test(trimmed)) return undefined;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) && num > 0 ? num : undefined;
  }
  return undefined;
}

function parseFlag(value: unknown): boolean {
  return value === 1 || value === '1' || value === true;
}

function decodeBase64Utf8(raw: string): string | null {
  const normalized = raw.replace(/\s+/g, '');
  if (normalized.length === 0) return '';
  try {
    const binary = atob(normalized);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function normalizeAnnouncementImageUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const direct = normalizeImageUrl(raw);
  if (direct) return direct;
  if (announcementImageKeyPattern.test(raw)) {
    return `https://gdynamic.qpic.cn/gdynamic/${raw}/0`;
  }
  return undefined;
}

function parseAnnouncementImage(rawPic: unknown): LightAppAnnouncementImage | undefined {
  if (!Array.isArray(rawPic)) return undefined;
  for (const item of rawPic) {
    if (!isRecord(item)) continue;
    const url = normalizeAnnouncementImageUrl(readString(item, 'url'));
    if (!url) continue;
    const width = parsePositiveNumber(item.width);
    const height = parsePositiveNumber(item.height);
    return {
      url,
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    };
  }
  return undefined;
}

function parseGroupAnnouncement(
  appName: string,
  root: JsonRecord,
  meta: JsonRecord,
): LightAppGroupAnnouncementData | null {
  const mannounce = meta.mannounce;
  if (!isRecord(mannounce)) return null;

  const encoded = parseFlag(mannounce.encode);
  const decodeField = (raw: string | undefined): string | undefined => {
    if (raw === undefined) return undefined;
    const decoded = encoded ? (decodeBase64Utf8(raw) ?? raw) : raw;
    const trimmed = decoded.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  };

  const title = decodeField(readString(mannounce, 'title')) ?? '群公告';
  const rawText = typeof mannounce.text === 'string' ? mannounce.text : undefined;
  const decodedText = rawText !== undefined ? (encoded ? (decodeBase64Utf8(rawText) ?? rawText) : rawText) : undefined;
  const image = parseAnnouncementImage(mannounce.pic);

  let content = decodedText?.replace(/\r\n?/g, '\n').trim() ?? '';
  if (!content) {
    const prompt = readString(root, 'prompt');
    if (prompt) content = prompt.replace(announcementPromptPrefixPattern, '').trim();
  }
  if (image && content === '[图片]') {
    content = '';
  }
  if (!content && !image) return null;

  const groupCode = parsePositiveInt(mannounce.gc);
  const extra = isRecord(root.extra) ? root.extra : undefined;
  const senderUin = parsePositiveInt(mannounce.uin) ?? (extra ? parsePositiveInt(extra.uin) : undefined);
  const announcementId = readString(mannounce, 'fid');
  const config = isRecord(root.config) ? root.config : undefined;
  const time = config ? parsePositiveNumber(config.ctime) : undefined;

  return {
    kind: 'group-announcement',
    appName,
    title,
    content,
    ...(groupCode !== undefined ? { groupCode } : {}),
    ...(senderUin !== undefined ? { senderUin } : {}),
    ...(announcementId ? { announcementId } : {}),
    ...(time !== undefined ? { time } : {}),
    confirmRequired: parseFlag(mannounce.cr),
    showTipWindow: parseFlag(mannounce.tw),
    ...(image ? { image } : {}),
  };
}

function decodeHexJson(hex: string): JsonRecord | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !hexStringPattern.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  try {
    return parseJsonObject(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
}

function parsePositiveSeq(value: string | null): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!positiveDecimalSeqPattern.test(trimmed)) return undefined;
  return BigInt(trimmed) > 0n ? trimmed : undefined;
}

function parseGroupInvite(news: JsonRecord, desc: string | undefined): LightAppGroupInvite | undefined {
  const rawJumpUrl = readString(news, 'jumpUrl');
  if (!rawJumpUrl) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(rawJumpUrl);
  } catch {
    return undefined;
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.replace(/\/+$/, '').toLowerCase();
  if (parsed.protocol !== 'mqqapi:' || host !== 'group' || path !== '/invite_join') return undefined;

  const groupCode = parsePositiveInt(parsed.searchParams.get('groupcode') ?? parsed.searchParams.get('groupCode'));
  const invitationSeq = parsePositiveSeq(parsed.searchParams.get('msgseq'));
  if (groupCode === undefined || !invitationSeq) return undefined;

  const rawGroupName = parsed.searchParams.get('groupname')?.trim();
  const fallbackGroupName = desc?.match(quotedGroupNamePattern)?.[1]?.trim();
  const groupName = rawGroupName || fallbackGroupName || '';
  const invitorUin = parsePositiveInt(parsed.searchParams.get('senderuin'));
  const receiverUin = parsePositiveInt(parsed.searchParams.get('receiveruin'));

  return {
    groupCode,
    groupName,
    invitationSeq,
    ...(invitorUin !== undefined ? { invitorUin } : {}),
    ...(receiverUin !== undefined ? { receiverUin } : {}),
  };
}

function parseGroupCard(contact: JsonRecord, rawContact: string | undefined): LightAppGroupCard | undefined {
  let groupCode: number | undefined;
  let mqqapiUrl: string | undefined;
  let shareUrl = normalizeJumpUrl(readString(contact, 'legacyUrl'));
  let authKey: string | undefined;

  const rawJumpUrl = readString(contact, 'jumpUrl');
  if (rawJumpUrl) {
    try {
      const parsed = new URL(rawJumpUrl);
      const host = parsed.hostname.toLowerCase();
      const path = parsed.pathname.replace(/\/+$/, '').toLowerCase();
      if (parsed.protocol === 'mqqapi:' && host === 'card' && path === '/show_pslcard') {
        const cardType = parsed.searchParams.get('card_type')?.toLowerCase();
        if (!cardType || cardType === 'group') {
          const uin = parsePositiveInt(parsed.searchParams.get('uin'));
          if (uin !== undefined) {
            groupCode = uin;
            // Preserve the raw jumpUrl string so unencoded `+` characters inside `authSig` are never mangled.
            mqqapiUrl = rawJumpUrl;
          }
        }
      }
    } catch {
      // Ignore malformed jumpUrl.
    }
  }

  const rawPcJumpUrl = readString(contact, 'pcJumpUrl');
  if (rawPcJumpUrl) {
    try {
      const parsed = new URL(rawPcJumpUrl);
      const host = parsed.hostname.toLowerCase();
      if (parsed.protocol === 'ntqq:' && host === 'arkjump' && !shareUrl) {
        shareUrl = normalizeJumpUrl(parsed.searchParams.get('url') ?? undefined);
      } else if (parsed.protocol === 'tencent:' && host === 'groupwpa') {
        const param = parsed.searchParams.get('param');
        const decoded = param ? decodeHexJson(param) : null;
        if (decoded) {
          groupCode ??= parsePositiveInt(decoded.groupUin ?? decoded.groupCode ?? decoded.group_code);
          authKey ??= readString(decoded, 'authKey');
        }
      }
    } catch {
      // Ignore malformed pcJumpUrl.
    }
  }

  if (groupCode === undefined && shareUrl) {
    try {
      const parsed = new URL(shareUrl);
      groupCode = parsePositiveInt(parsed.searchParams.get('group_code') ?? parsed.searchParams.get('groupCode'));
    } catch {
      // Ignore malformed shareUrl.
    }
  }

  if (groupCode === undefined) return undefined;

  const qrUrl =
    shareUrl ??
    mqqapiUrl ??
    `mqqapi://card/show_pslcard?src_type=internal&version=1&card_type=group&uin=${groupCode}${
      authKey ? `&authSig=${encodeURIComponent(authKey)}` : ''
    }`;
  const intro = rawContact && rawContact !== defaultGroupCardContact ? rawContact : undefined;

  return {
    groupCode,
    qrUrl,
    ...(shareUrl ? { shareUrl } : {}),
    ...(intro ? { intro } : {}),
  };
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
    case 'com.tencent.tuwen.lua':
    case 'com.tencent.qun.invite': {
      const news = meta.news;
      if (!isRecord(news)) return null;
      const title = readString(news, 'title') ?? readString(news, 'desc');
      if (!title) return null;
      const desc = readString(news, 'desc');
      const image = normalizeImageUrl(readString(news, 'preview'));
      const sourceIcon = normalizeImageUrl(readString(news, 'tagIcon'));
      const url = normalizeJumpUrl(readString(news, 'pcJumpUrl')) ?? normalizeJumpUrl(readString(news, 'jumpUrl'));
      const groupInvite = !url ? parseGroupInvite(news, desc) : undefined;
      return {
        kind: 'card',
        layout: 'compact',
        appName,
        title,
        ...(desc && desc !== title ? { description: desc } : {}),
        ...(image ? { image } : {}),
        sourceName: readString(news, 'tag') ?? (groupInvite ? '邀请加群' : '网页分享'),
        ...(sourceIcon ? { sourceIcon } : {}),
        sourceKind: groupInvite ? 'group' : 'link',
        ...(url ? { url } : {}),
        ...(groupInvite ? { groupInvite } : {}),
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
      const groupCard = isGroup && !url ? parseGroupCard(contact, rawContact) : undefined;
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
        ...(groupCard ? { groupCard } : {}),
      };
    }

    default:
      return null;
  }
}

function parseRoot(root: JsonRecord, appName: string): ParsedLightApp | null {
  if (!isRecord(root.meta)) return null;
  const resolvedApp = readString(root, 'app') ?? appName;
  if (!resolvedApp) return null;
  if (resolvedApp === 'com.tencent.mannounce') {
    return parseGroupAnnouncement(resolvedApp, root, root.meta);
  }
  return parseCard(resolvedApp, root.meta);
}

/** Parses a LightApp JSON payload into a normalized card model, or null when unsupported or malformed. */
export function parseLightApp(appName: string, payload: string): ParsedLightApp | null {
  const root = parseJsonObject(payload);
  return root ? parseRoot(root, appName) : null;
}

/** Human-readable one-line summary for a LightApp segment, preferring its protocol `prompt`. */
export function lightAppSummary(appName: string, payload: string): string {
  const root = parseJsonObject(payload);
  const prompt = root ? readString(root, 'prompt') : undefined;
  if (prompt) return prompt;
  const parsed = root ? parseRoot(root, appName) : null;
  if (parsed?.kind === 'group-announcement') {
    const body = parsed.content.replace(/\s+/g, ' ').trim();
    return body ? `[${parsed.title}] ${body}` : `[${parsed.title}]${parsed.image ? ' [图片]' : ''}`;
  }
  if (parsed) return `[${parsed.sourceName}] ${parsed.title}`;
  return `[${appName || '小程序'}]`;
}
