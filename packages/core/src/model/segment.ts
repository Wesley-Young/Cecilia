import {
  type GroupEssenceSegment,
  type GroupMemberIncreaseSegment,
  type GroupMuteSegment,
  type GroupWholeMuteSegment,
  type ImageFormat,
  type ImageSubType,
  imageFormats,
  type MarketFaceSegment,
  type NoticeSegment,
  type NudgeSegment,
  type OutgoingContentSegment,
  type Segment,
  type SegmentType,
  type VideoSegment,
} from '@acidify/cecilia-plugin-sdk/model';

import { lightAppSummary } from './light-app.ts';
import { markdownSummary } from './markdown.ts';
import { type Peer, peerKey } from './peer.ts';

export {
  type GroupEssenceSegment,
  type GroupMemberIncreaseSegment,
  type GroupMuteSegment,
  type GroupWholeMuteSegment,
  type ImageFormat,
  type ImageSubType,
  imageFormats,
  type MarketFaceSegment,
  type NoticeSegment,
  type NudgeSegment,
  type OutgoingContentSegment,
  type Segment,
  type SegmentType,
  type VideoSegment,
};

/** One participant named in a grey-tip notice: clickable when `uin` is present, plain text for '你' / '自己' / unknown. */
export interface NoticePerson {
  /** Non-zero QQ uin when the participant is another user; null for '你' / '自己' / unknown. */
  uin: number | null;
  name: string;
}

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

function noticePerson(
  uin: number,
  storedName: string,
  isSelf: boolean,
  resolveName?: (uin: number) => string | undefined,
): NoticePerson {
  if (isSelf) return { uin: null, name: '你' };
  const validUin = uin > 0 ? uin : null;
  return {
    uin: validUin,
    name: (validUin !== null ? resolveName?.(validUin) : undefined) || storedName || (validUin ? String(validUin) : ''),
  };
}

/** Formats a group mute duration in seconds as a human-readable Chinese string (e.g. `10 分钟`, `1 天 2 小时`). */
export function formatMuteDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  if (total === 0) return '';
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} 天`);
  if (hours > 0) parts.push(`${hours} 小时`);
  if (minutes > 0) parts.push(`${minutes} 分钟`);
  if (secs > 0) parts.push(`${secs} 秒`);
  return parts.join(' ');
}

/** Structured parts of a group member join (direct or invited) grey-tip. */
export type GroupMemberIncreaseParts =
  | { kind: 'invited'; invitor: NoticePerson; member: NoticePerson }
  | { kind: 'joined'; member: NoticePerson };

export function groupMemberIncreaseParts(
  segment: GroupMemberIncreaseSegment,
  resolveName?: (uin: number) => string | undefined,
): GroupMemberIncreaseParts {
  const member = noticePerson(segment.userUin, segment.userName, segment.userSelf, resolveName);
  if (segment.invitorUin !== null && segment.invitorUin > 0 && segment.invitorUin !== segment.userUin) {
    const invitor = noticePerson(segment.invitorUin, segment.invitorName, segment.invitorSelf, resolveName);
    return { kind: 'invited', invitor, member };
  }
  return { kind: 'joined', member };
}

export function formatGroupMemberIncreaseText(
  segment: GroupMemberIncreaseSegment,
  resolveName?: (uin: number) => string | undefined,
): string {
  const parts = groupMemberIncreaseParts(segment, resolveName);
  return parts.kind === 'invited'
    ? `${parts.invitor.name}邀请${parts.member.name}加入了群聊`
    : `${parts.member.name}加入了群聊`;
}

/** Structured parts of an individual group mute or unmute grey-tip. */
export interface GroupMuteParts {
  target: NoticePerson;
  operator: NoticePerson | null;
  /** Formatted duration when muted; empty string when unmuted. */
  durationText: string;
}

export function groupMuteParts(
  segment: GroupMuteSegment,
  resolveName?: (uin: number) => string | undefined,
): GroupMuteParts {
  const target = noticePerson(segment.userUin, segment.userName, segment.userSelf, resolveName);
  const operator =
    segment.operatorSelf || segment.operatorUin > 0
      ? noticePerson(segment.operatorUin, segment.operatorName, segment.operatorSelf, resolveName)
      : null;
  return { target, operator, durationText: formatMuteDuration(segment.duration) };
}

export function formatGroupMuteText(
  segment: GroupMuteSegment,
  resolveName?: (uin: number) => string | undefined,
): string {
  const { target, operator, durationText } = groupMuteParts(segment, resolveName);
  if (durationText) {
    return operator ? `${target.name}被${operator.name}禁言 ${durationText}` : `${target.name}被禁言 ${durationText}`;
  }
  return operator ? `${target.name}被${operator.name}解除禁言` : `${target.name}已解除禁言`;
}

/** Structured parts of a whole-group mute or unmute grey-tip. */
export interface GroupWholeMuteParts {
  operator: NoticePerson | null;
  isMute: boolean;
}

export function groupWholeMuteParts(
  segment: GroupWholeMuteSegment,
  resolveName?: (uin: number) => string | undefined,
): GroupWholeMuteParts {
  const operator =
    segment.operatorSelf || segment.operatorUin > 0
      ? noticePerson(segment.operatorUin, segment.operatorName, segment.operatorSelf, resolveName)
      : null;
  return { operator, isMute: segment.isMute };
}

export function formatGroupWholeMuteText(
  segment: GroupWholeMuteSegment,
  resolveName?: (uin: number) => string | undefined,
): string {
  const { operator, isMute } = groupWholeMuteParts(segment, resolveName);
  if (operator) return `${operator.name}${isMute ? '开启了全员禁言' : '关闭了全员禁言'}`;
  return isMute ? '已开启全员禁言' : '已关闭全员禁言';
}

/** Structured parts of a group essence message change grey-tip. */
export interface GroupEssenceParts {
  operator: NoticePerson | null;
  sender: NoticePerson | null;
  isSet: boolean;
  seq: number;
}

export function groupEssenceParts(
  segment: GroupEssenceSegment,
  resolveName?: (uin: number) => string | undefined,
): GroupEssenceParts {
  const operator =
    segment.operatorSelf || segment.operatorUin > 0
      ? noticePerson(segment.operatorUin, segment.operatorName, segment.operatorSelf, resolveName)
      : null;
  let sender: NoticePerson | null = null;
  if (segment.senderUin !== null && segment.senderUin > 0) {
    if (
      (segment.senderSelf && segment.operatorSelf) ||
      (!segment.operatorSelf && segment.operatorUin > 0 && segment.operatorUin === segment.senderUin)
    ) {
      sender = { uin: null, name: '自己' };
    } else {
      sender = noticePerson(segment.senderUin, segment.senderName, segment.senderSelf, resolveName);
    }
  }
  return { operator, sender, isSet: segment.isSet, seq: segment.seq };
}

export function formatGroupEssenceText(
  segment: GroupEssenceSegment,
  resolveName?: (uin: number) => string | undefined,
): string {
  const { operator, sender, isSet } = groupEssenceParts(segment, resolveName);
  if (operator && sender) {
    return isSet ? `${operator.name}将${sender.name}的消息设为精华` : `${operator.name}将${sender.name}的消息移出精华`;
  }
  if (operator) {
    return isSet ? `${operator.name}将一条消息设为精华` : `${operator.name}移出了一条精华消息`;
  }
  if (sender) {
    return isSet ? `${sender.name}的消息被设为精华` : `${sender.name}的消息被移出精华`;
  }
  return isSet ? '一条消息被设为精华' : '一条消息被移出精华';
}

/** Plain-text form of any grey-tip notice segment. */
export function formatNoticeText(segment: NoticeSegment, resolveName?: (uin: number) => string | undefined): string {
  switch (segment.type) {
    case 'nudge':
      return formatNudgeText(segment, resolveName);
    case 'group-member-increase':
      return formatGroupMemberIncreaseText(segment, resolveName);
    case 'group-mute':
      return formatGroupMuteText(segment, resolveName);
    case 'group-whole-mute':
      return formatGroupWholeMuteText(segment, resolveName);
    case 'group-essence':
      return formatGroupEssenceText(segment, resolveName);
    default:
      return unreachable(segment);
  }
}

/** Live or persisted download state of a file segment. */
export type FileDownloadState =
  | { status: 'downloading'; received: number; total: number }
  | { status: 'downloaded'; path: string; fileName: string };

/** Stable key identifying a downloadable file segment within an account. */
export const fileDownloadKey = (peer: Peer, fileId: string) => `${peerKey(peer)}:${fileId}`;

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

/** Reads pixel dimensions from PNG, GIF, JPEG, WebP, or BMP headers; undefined when unreadable. */
export function sniffImageDimensions(data: Uint8Array): { width: number; height: number } | undefined {
  const format = sniffImageFormat(data);
  if (!format) return undefined;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  switch (format) {
    case 'png': {
      if (data.byteLength < 24) return undefined;
      const width = view.getUint32(16, false);
      const height = view.getUint32(20, false);
      return width > 0 && height > 0 ? { width, height } : undefined;
    }
    case 'gif': {
      if (data.byteLength < 10) return undefined;
      const width = view.getUint16(6, true);
      const height = view.getUint16(8, true);
      return width > 0 && height > 0 ? { width, height } : undefined;
    }
    case 'bmp': {
      if (data.byteLength < 26) return undefined;
      const width = view.getInt32(18, true);
      const height = Math.abs(view.getInt32(22, true));
      return width > 0 && height > 0 ? { width, height } : undefined;
    }
    case 'webp': {
      if (data.byteLength < 30) return undefined;
      const chunk = String.fromCharCode(data[12] ?? 0, data[13] ?? 0, data[14] ?? 0, data[15] ?? 0);
      if (chunk === 'VP8X') {
        const width = 1 + ((data[24] ?? 0) | ((data[25] ?? 0) << 8) | ((data[26] ?? 0) << 16));
        const height = 1 + ((data[27] ?? 0) | ((data[28] ?? 0) << 8) | ((data[29] ?? 0) << 16));
        return width > 0 && height > 0 ? { width, height } : undefined;
      }
      if (chunk === 'VP8 ') {
        const width = view.getUint16(26, true) & 0x3fff;
        const height = view.getUint16(28, true) & 0x3fff;
        return width > 0 && height > 0 ? { width, height } : undefined;
      }
      if (chunk === 'VP8L' && data.byteLength >= 25) {
        const bits = view.getUint32(21, true);
        const width = (bits & 0x3fff) + 1;
        const height = ((bits >> 14) & 0x3fff) + 1;
        return width > 0 && height > 0 ? { width, height } : undefined;
      }
      return undefined;
    }
    case 'jpeg': {
      let offset = 2;
      while (offset + 4 <= data.byteLength) {
        if (data[offset] !== 0xff) break;
        while (offset < data.byteLength && data[offset] === 0xff) offset += 1;
        if (offset >= data.byteLength) break;
        const marker = data[offset] ?? 0;
        offset += 1;
        if (marker === 0xd9 || marker === 0xda) break;
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
        if (offset + 2 > data.byteLength) break;
        const length = view.getUint16(offset, false);
        if (length < 2 || offset + length > data.byteLength) break;
        const isSof =
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf);
        if (isSof && offset + 7 <= data.byteLength) {
          const height = view.getUint16(offset + 3, false);
          const width = view.getUint16(offset + 5, false);
          return width > 0 && height > 0 ? { width, height } : undefined;
        }
        offset += length;
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

/** The largest image that can be sent, in bytes. */
export const maxImageSize = 30 * 1024 * 1024;

/** The largest voice record that can be re-uploaded in a merged forward, in bytes. */
export const maxRecordSize = 10 * 1024 * 1024;

/** The largest video that can be re-uploaded in a merged forward, in bytes. */
export const maxVideoSize = 100 * 1024 * 1024;

/** Maximum number of messages that can be bundled into one merged forward. */
export const maxForwardMessages = 100;

/** Maximum number of target conversations selected in one merged-forward operation. */
export const maxForwardTargets = 9;

/** Maximum nesting depth allowed when re-forwarding nested chat bundles. */
export const maxForwardDepth = 3;

/** Maximum length of a custom summary attached to an outgoing image. */
export const maxImageSummaryLength = 100;

/** Default summary text for an image when no custom override is provided. */
export function defaultImageSummary(subType: ImageSubType = 'normal'): string {
  return subType === 'sticker' ? '[动画表情]' : '[图片]';
}

/** Maximum combined text length allowed in one outgoing message. */
export const maxMessageTextLength = 5000;

const marketFaceEmojiIdPattern = /^[0-9a-f]+$/i;
const marketFaceUrlPattern =
  /^https?:\/\/gxh\.vip\.qq\.com\/club\/item\/parcel\/item\/[0-9a-f]{2}\/([0-9a-f]+)\/(?:raw300\.gif|200x200\.png)(?:[?#].*)?$/i;

/** Whether `value` is a valid even-length hex market face `emojiId`. */
export function isMarketFaceEmojiId(value: string): boolean {
  return value.length >= 2 && value.length <= 128 && value.length % 2 === 0 && marketFaceEmojiIdPattern.test(value);
}

/** Canonical CDN image URL for a market face identified by its hex `emojiId`. */
export function marketFaceUrl(emojiId: string): string {
  return `https://gxh.vip.qq.com/club/item/parcel/item/${emojiId.slice(0, 2)}/${emojiId}/raw300.gif`;
}

/** Static PNG fallback CDN URL for a market face identified by its hex `emojiId`. */
export function marketFaceStaticUrl(emojiId: string): string {
  return `https://gxh.vip.qq.com/club/item/parcel/item/${emojiId.slice(0, 2)}/${emojiId}/200x200.png`;
}

/** Extracts a valid hex `emojiId` from a market face object or its canonical CDN URL (for legacy stored rows). */
export function extractMarketFaceEmojiId(face: { emojiId?: string; url?: string }): string | undefined {
  const direct = face.emojiId?.trim();
  if (direct && isMarketFaceEmojiId(direct)) return direct;
  const matched = face.url ? marketFaceUrlPattern.exec(face.url.trim())?.[1] : undefined;
  return matched && isMarketFaceEmojiId(matched) ? matched : undefined;
}

/** Whether a market-face segment carries the protocol metadata required to send it again. */
export function hasMarketFaceMetadata(
  segment: MarketFaceSegment,
): segment is MarketFaceSegment & { emojiId: string; emojiPackageId: number; key: string } {
  return (
    typeof segment.emojiId === 'string' &&
    isMarketFaceEmojiId(segment.emojiId) &&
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

/**
 * Whether a message's segments can be selected for merged forwarding. File messages and grey-tip notices are excluded;
 * at least one non-reply content segment must be present.
 */
export function isForwardableSegments(segments: readonly Segment[]): boolean {
  if (segments.length === 0) return false;
  let hasContent = false;
  for (const segment of segments) {
    switch (segment.type) {
      case 'reply':
        break;
      case 'file':
      case 'nudge':
      case 'group-member-increase':
      case 'group-mute':
      case 'group-whole-mute':
      case 'group-essence':
        return false;
      case 'text':
        if (segment.text.length > 0) hasContent = true;
        break;
      case 'mention':
      case 'face':
      case 'image':
      case 'record':
      case 'video':
      case 'forward':
      case 'market-face':
      case 'light-app':
      case 'markdown':
      case 'unknown':
        hasContent = true;
        break;
      default:
        return unreachable(segment);
    }
  }
  return hasContent;
}

/**
 * Whether a message's segments can be forwarded as a single standalone message. Replies are stripped and mentions are
 * degraded to plain text; files, markdown, grey-tip notices, legacy market faces without protocol metadata, and
 * unknown segments are excluded.
 */
export function isSingleForwardableSegments(segments: readonly Segment[]): boolean {
  if (segments.length === 0) return false;
  let hasContent = false;
  for (const segment of segments) {
    switch (segment.type) {
      case 'reply':
        break;
      case 'text':
        if (segment.text.trim()) hasContent = true;
        break;
      case 'mention':
      case 'face':
      case 'image':
      case 'record':
      case 'video':
        hasContent = true;
        break;
      case 'forward':
        if (!segment.resId) return false;
        hasContent = true;
        break;
      case 'market-face':
        if (!hasMarketFaceMetadata(segment)) return false;
        hasContent = true;
        break;
      case 'light-app':
        if (!segment.payload.trim().startsWith('{')) return false;
        hasContent = true;
        break;
      case 'file':
      case 'markdown':
      case 'nudge':
      case 'group-member-increase':
      case 'group-mute':
      case 'group-whole-mute':
      case 'group-essence':
      case 'unknown':
        return false;
      default:
        return unreachable(segment);
    }
  }
  return hasContent;
}

/** Self-contained snapshot of a quoted message attached to an outgoing `reply` inside a merged-forward node. */
export interface OutgoingReplyQuote {
  /** Quoted sender's QQ uin when known, or `0`. */
  senderUin?: number;
  /** Quoted sender's display name when known. */
  senderName?: string;
  /** Quoted sender's UID when known. */
  senderUid?: string;
  /** Unix time in seconds. */
  timestamp?: number;
  /** Quoted message body segments. */
  segments?: OutgoingSegment[];
}

/** One message node inside an outgoing merged-forward bundle. */
export interface OutgoingForwardNode {
  /** Sender's QQ uin when known, or `0` for re-forwarded / anonymous nodes. */
  senderUin: number;
  senderName: string;
  /** Unix time in seconds. */
  timestamp: number;
  /** Optional explicit sender UID. */
  senderUid?: string;
  /** Optional server-provided obfuscated avatar URL (passthrough for nested forwarded messages). */
  avatarUrl?: string;
  /** Source group UIN when forwarding from a group chat, helping UID lookup across sessions. */
  sourceGroupUin?: number;
  /** Original message sequence when known, preserving in-bundle reply jumps. */
  sequence?: number;
  segments: OutgoingSegment[];
}

/** An outgoing merged-forward bundle segment. */
export interface OutgoingForwardSegment {
  type: 'forward';
  title: string;
  preview: string[];
  summary: string;
  prompt: string;
  nodes: OutgoingForwardNode[];
}

/** A segment the client can send. */
export type OutgoingSegment =
  | OutgoingContentSegment
  | { type: 'reply'; seq: number; quote?: OutgoingReplyQuote }
  | { type: 'record'; data: Uint8Array; duration: number }
  | {
      type: 'video';
      data: Uint8Array;
      width: number;
      height: number;
      duration: number;
      thumb: Uint8Array;
      thumbFormat: ImageFormat;
    }
  | { type: 'light-app'; payload: string }
  | OutgoingForwardSegment;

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
    case 'group-member-increase':
    case 'group-mute':
    case 'group-whole-mute':
    case 'group-essence':
      return formatNoticeText(segment);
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

/** Highest classic QQ system face ID representable in Dataline's 1-byte (`0x14 <id>`) escape encoding. */
export const maxDatalineFaceId = 255;

/** Whether `faceId` can be encoded into a Dataline text/face message (`0..255`). */
export function isDatalineSupportedFaceId(faceId: number): boolean {
  return Number.isInteger(faceId) && faceId >= 0 && faceId <= maxDatalineFaceId;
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
      case 'record':
        return [{ type: 'record', fileId: '', duration: segment.duration }];
      case 'video':
        return [
          {
            type: 'video',
            fileId: '',
            duration: segment.duration,
            width: segment.width,
            height: segment.height,
          },
        ];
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
      case 'light-app':
        return [{ type: 'light-app', appName: '', payload: segment.payload }];
      case 'forward':
        return [
          {
            type: 'forward',
            resId: '',
            title: segment.title,
            preview: [...segment.preview],
            summary: segment.summary,
          },
        ];
      default:
        return unreachable(segment);
    }
  });
}
