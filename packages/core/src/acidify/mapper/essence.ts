import {
  type EssenceSegment as AcidifyEssenceSegment,
  type EssenceMessage,
  type EssenceMessageResult,
  EssenceSegmentFace,
  EssenceSegmentImage,
  EssenceSegmentText,
  EssenceSegmentVideo,
} from '@acidify/core';

import type { EssenceSegment, GroupEssenceMessage, GroupEssencePage } from '#core/model/essence.ts';
import { normalizeRemoteImageUrl } from './common.ts';

function toEssenceSegment(segment: AcidifyEssenceSegment): EssenceSegment | undefined {
  if (segment instanceof EssenceSegmentText) return { type: 'text', text: segment.text };
  if (segment instanceof EssenceSegmentFace) return { type: 'face', faceId: segment.faceId, summary: '[表情]' };
  if (segment instanceof EssenceSegmentImage) {
    return { type: 'image', url: normalizeRemoteImageUrl(segment.imageUrl) };
  }
  if (segment instanceof EssenceSegmentVideo) {
    return { type: 'video', thumbnailUrl: normalizeRemoteImageUrl(segment.thumbnailUrl) };
  }
  return undefined;
}

function toEssenceSegments(segments: readonly AcidifyEssenceSegment[]): EssenceSegment[] {
  const result: EssenceSegment[] = [];
  for (const segment of segments) {
    const mapped = toEssenceSegment(segment);
    if (!mapped) continue;
    const previous = result.at(-1);
    if (mapped.type === 'text' && previous?.type === 'text') {
      previous.text += mapped.text;
    } else {
      result.push(mapped);
    }
  }
  return result;
}

function toGroupEssenceMessage(message: EssenceMessage): GroupEssenceMessage {
  return {
    groupUin: Number(message.groupUin),
    seq: Number(message.messageSeq),
    messageTime: Number(message.messageTime),
    senderUin: Number(message.senderUin),
    senderName: message.senderName,
    operatorUin: Number(message.operatorUin),
    operatorName: message.operatorName,
    operationTime: Number(message.operationTime),
    segments: toEssenceSegments(message.segments),
  };
}

export function toGroupEssencePage(result: EssenceMessageResult): GroupEssencePage {
  const messages = result.messages.map(toGroupEssenceMessage);
  return {
    messages,
    isEnd: result.isEnd || messages.length === 0,
  };
}
