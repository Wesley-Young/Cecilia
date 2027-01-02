import {
  ImageFormat,
  ImageSubType,
  type IncomingSegment,
  IncomingSegmentFace,
  IncomingSegmentFile,
  IncomingSegmentForward,
  IncomingSegmentImage,
  IncomingSegmentLightApp,
  IncomingSegmentMarkdown,
  IncomingSegmentMarketFace,
  IncomingSegmentMention,
  IncomingSegmentRecord,
  IncomingSegmentReply,
  IncomingSegmentText,
  IncomingSegmentVideo,
  type MediaSource,
  type OutgoingSegmentForwardNodeInput,
  type OutgoingSegmentInput,
  type OutgoingSegmentReplyQuoteInput,
} from '@acidify/core';

import { createStreamMediaSource, fromBytesMediaSource } from '#core/acidify/spi.ts';
import { AppError } from '#core/errors.ts';
import {
  defaultImageSummary,
  type ImageFormat as Format,
  isDatalineSupportedFaceId,
  mergeAdjacentTextSegments,
  type OutgoingSegment,
  type Segment,
  type ImageSubType as SubType,
} from '#core/model/segment.ts';
import { normalizeRemoteImageUrl } from './common.ts';

export function fromImageFormat(format: Format): ImageFormat {
  const formats = {
    png: ImageFormat.PNG,
    jpeg: ImageFormat.JPEG,
    gif: ImageFormat.GIF,
    webp: ImageFormat.WEBP,
    bmp: ImageFormat.BMP,
    tiff: ImageFormat.TIFF,
  } satisfies Record<Format, ImageFormat>;
  return formats[format];
}

const imageSubTypes = { NORMAL: 'normal', STICKER: 'sticker' } satisfies Record<ImageSubType['name'], SubType>;

function fromImageSubType(subType: SubType): ImageSubType {
  const subTypes = {
    normal: ImageSubType.NORMAL,
    sticker: ImageSubType.STICKER,
  } satisfies Record<SubType, ImageSubType>;
  return subTypes[subType];
}

/** Validates and converts outgoing segments for QQ Dataline (`0x211_0x7`), which only supports text and classic faces (`0..255`). */
export function toDatalineOutgoingSegments(segments: readonly OutgoingSegment[]): OutgoingSegmentInput[] {
  return segments.map((segment): OutgoingSegmentInput => {
    if (segment.type === 'text') return { type: 'text', text: segment.text };
    if (segment.type === 'face') {
      if (segment.isLarge || !isDatalineSupportedFaceId(segment.faceId)) {
        throw new AppError('bad_request', '此设备会话暂不支持该表情');
      }
      return { type: 'face', faceId: segment.faceId, isLarge: false };
    }
    if (segment.type === 'reply') {
      throw new AppError('bad_request', '此设备会话暂不支持引用回复');
    }
    if (segment.type === 'image') {
      throw new AppError('bad_request', '此设备会话请以文件方式发送图片');
    }
    if (segment.type === 'video') {
      throw new AppError('bad_request', '此设备会话请以文件方式发送视频');
    }
    throw new AppError('bad_request', '此设备会话仅支持发送文字、经典表情和文件');
  });
}

export function toOutgoingSegments(
  segments: readonly OutgoingSegment[],
  disposers?: Array<() => Promise<void>>,
): OutgoingSegmentInput[] {
  return segments.map((segment): OutgoingSegmentInput => {
    switch (segment.type) {
      case 'text':
        return { type: 'text', text: segment.text };
      case 'mention':
        return {
          type: 'mention',
          uin: segment.uin == null ? null : BigInt(segment.uin),
          name: segment.name,
        };
      case 'face':
        return {
          type: 'face',
          faceId: segment.faceId,
          isLarge: segment.isLarge ?? false,
        };
      case 'reply':
        return {
          type: 'reply',
          sequence: BigInt(segment.seq),
          ...(segment.quote
            ? {
                quote: {
                  ...(segment.quote.senderUin != null ? { senderUin: BigInt(segment.quote.senderUin) } : {}),
                  senderName: segment.quote.senderName ?? null,
                  senderUid: segment.quote.senderUid ?? null,
                  ...(segment.quote.timestamp != null ? { timestamp: BigInt(segment.quote.timestamp) } : {}),
                  ...(segment.quote.segments ? { segments: toOutgoingSegments(segment.quote.segments) } : {}),
                } satisfies OutgoingSegmentReplyQuoteInput,
              }
            : {}),
        };
      case 'image': {
        const subType = segment.subType ?? 'normal';
        const summary = segment.summary?.trim() || defaultImageSummary(subType);
        return {
          type: 'image',
          raw: fromBytesMediaSource(segment.data),
          format: fromImageFormat(segment.format),
          width: segment.width,
          height: segment.height,
          subType: fromImageSubType(subType),
          summary,
        };
      }
      case 'record':
        return {
          type: 'record',
          rawSilk: fromBytesMediaSource(segment.data),
          duration: BigInt(Math.max(1, Math.round(segment.duration))),
          ...(segment.waveform && segment.waveform.length > 0 ? { waveform: [...segment.waveform] } : {}),
        };
      case 'video': {
        let raw: MediaSource;
        if (segment.stream) {
          const disposable = createStreamMediaSource(segment.stream.size, segment.stream.openStream);
          disposers?.push(disposable.dispose);
          raw = disposable.source;
        } else {
          raw = fromBytesMediaSource(segment.data);
        }
        return {
          type: 'video',
          raw,
          width: Math.max(1, Math.round(segment.width)),
          height: Math.max(1, Math.round(segment.height)),
          duration: BigInt(Math.max(1, Math.round(segment.duration))),
          thumb: fromBytesMediaSource(segment.thumb),
          thumbFormat: fromImageFormat(segment.thumbFormat),
          ...(segment.onProgress
            ? {
                onProgress: (uploaded: bigint, total: bigint) => {
                  segment.onProgress?.(Number(uploaded), Number(total));
                },
              }
            : {}),
        };
      }
      case 'market-face':
        return {
          type: 'marketFace',
          emojiId: segment.emojiId,
          emojiPackageId: segment.emojiPackageId,
          key: segment.key,
          ...(segment.summary?.trim() ? { summary: segment.summary.trim() } : {}),
        };
      case 'light-app':
        return { type: 'lightApp', jsonPayload: segment.payload };
      case 'forward':
        return {
          type: 'forward',
          title: segment.title,
          preview: [...segment.preview],
          summary: segment.summary,
          prompt: segment.prompt,
          nodes: segment.nodes.map(
            (node): OutgoingSegmentForwardNodeInput => ({
              senderUin: BigInt(node.senderUin),
              senderName: node.senderName,
              segments: toOutgoingSegments(node.segments),
              timestamp: BigInt(node.timestamp),
              senderUid: node.senderUid ?? null,
              avatarUrl: node.avatarUrl ?? null,
              sourceGroupUin: node.sourceGroupUin != null ? BigInt(node.sourceGroupUin) : null,
              sequence: node.sequence != null ? BigInt(node.sequence) : null,
            }),
          ),
        };
      default: {
        const exhaustive: never = segment;
        throw new Error(`Unsupported outgoing segment: ${JSON.stringify(exhaustive)}`);
      }
    }
  });
}

function toSegment(segment: IncomingSegment): Segment {
  if (segment instanceof IncomingSegmentText) return { type: 'text', text: segment.text };
  if (segment instanceof IncomingSegmentMention) {
    return { type: 'mention', uin: segment.uin == null ? null : Number(segment.uin), name: segment.name };
  }
  if (segment instanceof IncomingSegmentFace) {
    return { type: 'face', faceId: segment.faceId, summary: segment.summary, isLarge: segment.isLarge };
  }
  if (segment instanceof IncomingSegmentReply) {
    return {
      type: 'reply',
      seq: Number(segment.sequence),
      senderUin: Number(segment.senderUin),
      senderName: segment.senderName ?? null,
      time: Number(segment.timestamp),
      segments: toSegments(segment.segments),
    };
  }
  if (segment instanceof IncomingSegmentImage) {
    return {
      type: 'image',
      fileId: segment.fileId,
      width: segment.width,
      height: segment.height,
      summary: segment.summary,
      subType: imageSubTypes[segment.subType.name],
    };
  }
  if (segment instanceof IncomingSegmentRecord) {
    const waveform = segment.waveform.length > 0 ? [...segment.waveform] : undefined;
    return {
      type: 'record',
      fileId: segment.fileId,
      duration: segment.duration,
      ...(waveform ? { waveform } : {}),
    };
  }
  if (segment instanceof IncomingSegmentVideo) {
    return {
      type: 'video',
      fileId: segment.fileId,
      ...(segment.thumbFileId ? { thumbFileId: segment.thumbFileId } : {}),
      duration: segment.duration,
      width: segment.width,
      height: segment.height,
    };
  }
  if (segment instanceof IncomingSegmentFile) {
    return {
      type: 'file',
      fileId: segment.fileId,
      name: segment.fileName,
      size: Number(segment.fileSize),
      hash: segment.fileHash ?? null,
    };
  }
  if (segment instanceof IncomingSegmentForward) {
    return {
      type: 'forward',
      resId: segment.resId,
      title: segment.title,
      preview: [...segment.preview],
      summary: segment.summary,
    };
  }
  if (segment instanceof IncomingSegmentMarketFace) {
    return {
      type: 'market-face',
      url: normalizeRemoteImageUrl(segment.url),
      summary: segment.summary,
      emojiId: segment.emojiId,
      emojiPackageId: segment.emojiPackageId,
      key: segment.key,
    };
  }
  if (segment instanceof IncomingSegmentLightApp) {
    return { type: 'light-app', appName: segment.appName, payload: segment.jsonPayload };
  }
  if (segment instanceof IncomingSegmentMarkdown) return { type: 'markdown', content: segment.content };
  return { type: 'unknown', summary: '[不支持的消息]' };
}

export function toSegments(segments: readonly IncomingSegment[]): Segment[] {
  return mergeAdjacentTextSegments(segments.map(toSegment));
}
