import { lightAppSummary } from './light-app.ts';
import { markdownSummary } from './markdown.ts';
import { type Peer, peerKey } from './peer.ts';

/** A received message segment. Plain data only, so it survives structured clone and JSON. */
export type Segment =
  | { type: 'text'; text: string }
  /** `uin` is null for @all. `name` already starts with '@'. */
  | { type: 'mention'; uin: number | null; name: string }
  | { type: 'face'; faceId: number; summary: string; isLarge: boolean }
  | {
      type: 'reply';
      seq: number;
      senderUin: number;
      senderName: string | null;
      time: number;
      segments: Segment[];
    }
  | { type: 'image'; fileId: string; width: number; height: number; summary: string; subType?: ImageSubType }
  | { type: 'record'; fileId: string; duration: number }
  | { type: 'video'; fileId: string; duration: number; width: number; height: number }
  | { type: 'file'; fileId: string; name: string; size: number; hash: string | null }
  | { type: 'forward'; resId: string; title: string; preview: string[]; summary: string }
  | {
      type: 'market-face';
      url: string;
      summary: string;
      /** Protocol metadata needed to resend (`+1`) a market face; absent on rows stored before it was recorded. */
      emojiId?: string;
      emojiPackageId?: number;
      key?: string;
    }
  | { type: 'light-app'; appName: string; payload: string }
  | { type: 'markdown'; content: string }
  | {
      type: 'nudge';
      senderUin: number;
      senderName: string;
      receiverUin: number;
      receiverName: string;
      senderSelf: boolean;
      receiverSelf: boolean;
      action: string;
      suffix: string;
      actionImgUrl: string;
    }
  /** A segment this version does not understand yet; `summary` is what to show. */
  | { type: 'unknown'; summary: string };

export type SegmentType = Segment['type'];
export type MarketFaceSegment = Extract<Segment, { type: 'market-face' }>;
export type NudgeSegment = Extract<Segment, { type: 'nudge' }>;

/** Resolves the subject, action text/image, object, and suffix of a nudge segment. */
export function nudgeParts(segment: NudgeSegment, resolveName?: (uin: number) => string | undefined) {
  const subject = segment.senderSelf
    ? '你'
    : resolveName?.(segment.senderUin) || segment.senderName || String(segment.senderUin);
  const object =
    segment.senderSelf && segment.receiverSelf
      ? '自己'
      : segment.receiverSelf
        ? '你'
        : segment.senderUin === segment.receiverUin
          ? '自己'
          : resolveName?.(segment.receiverUin) || segment.receiverName || String(segment.receiverUin);
  return {
    subject,
    action: segment.action,
    actionImgUrl: segment.actionImgUrl,
    object,
    suffix: segment.suffix,
  };
}

/** Plain-text form of a nudge notice: subject + action + object + suffix. */
export function formatNudgeText(segment: NudgeSegment, resolveName?: (uin: number) => string | undefined): string {
  const { subject, action, object, suffix } = nudgeParts(segment, resolveName);
  return `${subject}${action || '拍了拍'}${object}${suffix}`;
}

/** Live or persisted download state of a file segment. */
export type FileDownloadState =
  | { status: 'downloading'; received: number; total: number }
  | { status: 'downloaded'; path: string; fileName: string };

/** Stable key identifying a downloadable file segment within an account. */
export const fileDownloadKey = (peer: Peer, fileId: string) => `${peerKey(peer)}:${fileId}`;

/** Whether an image is a normal picture or an animated sticker (`subType = 1` in the protocol). */
export type ImageSubType = 'normal' | 'sticker';

/** The image formats the server takes. */
export const imageFormats = ['png', 'jpeg', 'gif', 'webp', 'bmp', 'tiff'] as const;
export type ImageFormat = (typeof imageFormats)[number];

/** An image's format from its first bytes, which servers do not always label right; undefined for others. */
export function sniffImageFormat(data: Uint8Array): ImageFormat | undefined {
  const starts = (...bytes: number[]) => bytes.every((byte, index) => data[index] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'png';
  if (starts(0xff, 0xd8, 0xff)) return 'jpeg';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'gif';
  // RIFF....WEBP
  if (
    starts(0x52, 0x49, 0x46, 0x46) &&
    data[8] === 0x57 &&
    data[9] === 0x45 &&
    data[10] === 0x42 &&
    data[11] === 0x50
  ) {
    return 'webp';
  }
  if (starts(0x42, 0x4d)) return 'bmp';
  if (starts(0x49, 0x49, 0x2a, 0x00) || starts(0x4d, 0x4d, 0x00, 0x2a)) return 'tiff';
  return undefined;
}

/** The largest image that can be sent, in bytes. */
export const maxImageSize = 30 * 1024 * 1024;

/** Maximum length of a custom summary attached to an outgoing image. */
export const maxImageSummaryLength = 100;

/** Default summary text for an image when no custom override is provided. */
export function defaultImageSummary(subType: ImageSubType = 'normal'): string {
  return subType === 'sticker' ? '[动画表情]' : '[图片]';
}

/** Maximum combined text length allowed in one outgoing message. */
export const maxMessageTextLength = 5000;

/** Canonical CDN image URL for a market face identified by its hex `emojiId`. */
export function marketFaceUrl(emojiId: string): string {
  return `https://gxh.vip.qq.com/club/item/parcel/item/${emojiId.slice(0, 2)}/${emojiId}/raw300.gif`;
}

/** Whether a market-face segment carries the protocol metadata required to send it again. */
export function hasMarketFaceMetadata(
  segment: MarketFaceSegment,
): segment is MarketFaceSegment & { emojiId: string; emojiPackageId: number; key: string } {
  return (
    typeof segment.emojiId === 'string' &&
    segment.emojiId.length > 0 &&
    segment.emojiId.length % 2 === 0 &&
    /^[0-9a-f]+$/i.test(segment.emojiId) &&
    typeof segment.emojiPackageId === 'number' &&
    Number.isInteger(segment.emojiPackageId) &&
    segment.emojiPackageId > 0 &&
    typeof segment.key === 'string' &&
    segment.key.length > 0
  );
}

/**
 * Whether every segment in a message can be repeated via `+1` (an optional reply quote plus text, mentions, normal and
 * super faces, images, and market faces with protocol metadata — excluding media/card segments) and carries non-empty
 * sendable content.
 */
export function isRepeatableSegments(segments: readonly Segment[]): boolean {
  if (segments.length === 0) return false;
  let textLength = 0;
  let hasContent = false;
  let hasReply = false;
  for (const segment of segments) {
    switch (segment.type) {
      case 'reply':
        if (hasReply || !Number.isInteger(segment.seq) || segment.seq <= 0) return false;
        hasReply = true;
        break;
      case 'text':
        textLength += segment.text.length;
        if (segment.text.trim()) hasContent = true;
        break;
      case 'mention':
      case 'face':
      case 'image':
        hasContent = true;
        break;
      case 'market-face':
        if (!hasMarketFaceMetadata(segment)) return false;
        hasContent = true;
        break;
      default:
        return false;
    }
  }
  return hasContent && textLength <= maxMessageTextLength;
}

/** A segment the client can send. */
export type OutgoingSegment =
  | { type: 'text'; text: string }
  /** `uin` is null for @all. `name` is without the '@', which the server adds. */
  | { type: 'mention'; uin: number | null; name: string }
  | { type: 'face'; faceId: number; isLarge?: boolean }
  | { type: 'reply'; seq: number }
  | {
      type: 'image';
      data: Uint8Array;
      format: ImageFormat;
      width: number;
      height: number;
      subType?: ImageSubType;
      summary?: string;
    }
  | {
      type: 'market-face';
      emojiId: string;
      emojiPackageId: number;
      key: string;
      summary?: string;
    };

const unreachable = (value: never): never => {
  throw new Error(`Unhandled segment ${JSON.stringify(value)}`);
};

function segmentText(segment: Segment): string {
  switch (segment.type) {
    case 'text':
      return segment.text;
    case 'mention':
      return segment.name;
    case 'face':
    case 'image':
    case 'market-face':
    case 'unknown':
      return segment.summary;
    case 'forward':
      return segment.summary || '[聊天记录]';
    case 'reply':
      return '';
    case 'record':
      return '[语音]';
    case 'video':
      return '[视频]';
    case 'file':
      return `[文件] ${segment.name}`;
    case 'light-app':
      return lightAppSummary(segment.appName, segment.payload);
    case 'markdown':
      return segment.content;
    case 'nudge':
      return formatNudgeText(segment);
    default:
      return unreachable(segment);
  }
}

/**
 * Merges consecutive `text` segments into one, including inside nested `reply` segments. QQ splits long text across
 * multiple `Text` elements; keeping them separate breaks URL detection and pangu spacing across chunk boundaries.
 */
export function mergeAdjacentTextSegments(segments: readonly Segment[]): Segment[] {
  const merged: Segment[] = [];
  for (const segment of segments) {
    if (segment.type === 'text') {
      const previous = merged.at(-1);
      if (previous?.type === 'text') {
        previous.text += segment.text;
      } else {
        merged.push({ type: 'text', text: segment.text });
      }
      continue;
    }
    if (segment.type === 'reply') {
      merged.push({ ...segment, segments: mergeAdjacentTextSegments(segment.segments) });
      continue;
    }
    merged.push(segment);
  }
  return merged;
}

/**
 * Whether a segment is a legacy-client fallback or `@` push carrier attached alongside a QQ Markdown element.
 * `@acidify/core` only strips a single `Text` element immediately before `CommonElem(45, 1)`, so earlier `Text`
 * elements and `Mention` elements leak through and duplicate the Markdown body.
 */
export const isMarkdownFallbackSegment = (segment: Segment, hasMarkdown: boolean): boolean =>
  hasMarkdown && (segment.type === 'text' || segment.type === 'mention');

/** Drops legacy fallback `text` / `mention` segments when the message carries a `markdown` segment. */
export function visibleSegments(segments: readonly Segment[]): readonly Segment[] {
  const hasMarkdown = segments.some((segment) => segment.type === 'markdown');
  if (!hasMarkdown) return segments;
  return segments.filter((segment) => !isMarkdownFallbackSegment(segment, true));
}

/** One-line text for conversation previews and notifications. */
export function summarize(segments: readonly Segment[]): string {
  return visibleSegments(segments)
    .map((segment) => (segment.type === 'markdown' ? markdownSummary(segment.content) : segmentText(segment)))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Full text of a message for copying, keeping its line breaks and mention spacing. */
export function copyableText(segments: readonly Segment[]): string {
  const shown = visibleSegments(segments);
  return shown
    .map((segment, index) => {
      if (segment.type === 'text' && shown[index - 1]?.type === 'mention' && !/^\s/.test(segment.text)) {
        return ` ${segment.text}`;
      }
      return segmentText(segment);
    })
    .join('');
}

/** What an outgoing message looks like locally before the server echoes it back. */
export function toLocalSegments(segments: readonly OutgoingSegment[]): Segment[] {
  return segments.flatMap((segment): Segment[] => {
    switch (segment.type) {
      case 'text':
        return [segment];
      case 'mention':
        return [{ ...segment, name: `@${segment.name}` }];
      case 'face':
        return [{ type: 'face', faceId: segment.faceId, summary: '[表情]', isLarge: segment.isLarge ?? false }];
      case 'reply':
        // Showing it needs the quoted message, which the store fills in.
        return [];
      case 'image':
        // Showing it needs a file the store saves first.
        return [];
      case 'market-face':
        return [
          {
            type: 'market-face',
            url: marketFaceUrl(segment.emojiId),
            summary: segment.summary?.trim() || '[商城表情]',
            emojiId: segment.emojiId,
            emojiPackageId: segment.emojiPackageId,
            key: segment.key,
          },
        ];
      default:
        return unreachable(segment);
    }
  });
}
