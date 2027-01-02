import type { ChatClient } from '#core/client/service.ts';
import type { ContactService } from '#core/contacts/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import { lightAppSummary } from '#core/model/light-app.ts';
import { markdownSummary } from '#core/model/markdown.ts';
import type { ChatMessage } from '#core/model/message.ts';
import { datalineNameOf, type Peer } from '#core/model/peer.ts';
import {
  defaultImageSummary,
  hasMarketFaceMetadata,
  maxForwardDepth,
  maxImageSize,
  maxRecordSize,
  maxVideoSize,
  mergeAdjacentTextSegments,
  type OutgoingForwardNode,
  type OutgoingForwardSegment,
  type OutgoingReplyQuote,
  type OutgoingSegment,
  type Segment,
  sniffImageFormat,
  summarize,
  visibleSegments,
} from '#core/model/segment.ts';
import type { ImageTransfer } from './images.ts';

/** Maximum preview lines carried on a merged-forward card, matching `ForwardCard`. */
const maxPreviewLines = 4;
/** Maximum length of one preview summary line before truncation. */
const maxPreviewLineLength = 80;
/** Maximum concurrent source media downloads while building a merged-forward bundle. */
const downloadConcurrency = 4;
/** Idle timeout for voice and thumbnail downloads, in ms. */
const shortMediaTimeoutMs = 30_000;
/** Idle timeout for video downloads, in ms. */
const videoDownloadTimeoutMs = 60_000;

export interface ForwardCardMetadata {
  title: string;
  preview: string[];
  summary: string;
  prompt: string;
}

export interface PreparedForwardSource {
  sourcePeer: Peer;
  messages: readonly ChatMessage[];
  senderNames: readonly string[];
  meta: ForwardCardMetadata;
  /** Signed-in user's uin and public nickname for sanitizing quoted sender names in friend chats. */
  selfUin: number;
  selfNickname: string;
  /** Friend's public nickname (never the local remark) when `sourcePeer.scene === 'friend'`. */
  friendPublicName: string;
}

/** Simple FIFO concurrency limiter that never holds permits across recursive nested forward resolution. */
function createLimiter(limit: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  return async <T>(task: () => Promise<T>) => {
    if (active >= limit) {
      await new Promise<void>((resolve) => queue.push(resolve));
    }
    active += 1;
    try {
      return await task();
    } finally {
      active -= 1;
      const next = queue.shift();
      if (next) next();
    }
  };
}

function truncateLine(text: string, maxLength: number) {
  const chars = Array.from(text);
  if (chars.length <= maxLength) return text;
  return `${chars.slice(0, maxLength - 1).join('')}…`;
}

function mergeOutgoingText(segments: readonly OutgoingSegment[]) {
  const merged: OutgoingSegment[] = [];
  for (const segment of segments) {
    if (segment.type === 'text') {
      if (!segment.text) continue;
      const previous = merged.at(-1);
      if (previous?.type === 'text') previous.text += segment.text;
      else merged.push({ type: 'text', text: segment.text });
      continue;
    }
    merged.push(segment);
  }
  return merged;
}

function buildPreviewLines(entries: readonly { senderName: string; segments: readonly Segment[] }[]) {
  return entries.slice(0, maxPreviewLines).map(({ senderName, segments }) => {
    const body = summarize(segments) || '[消息]';
    return truncateLine(`${senderName}: ${body}`, maxPreviewLineLength);
  });
}

/**
 * Resolves display names and card metadata for a batch of source messages. In friend chats, prefers the friend's
 * public nickname over the local remark so private remarks are not leaked to third-party recipients.
 */
export function prepareForwardSource(
  sourcePeer: Peer,
  messages: readonly ChatMessage[],
  contacts: ContactService,
  selfUin: number,
  selfNickname: string,
): PreparedForwardSource {
  const friendPublicName =
    sourcePeer.scene === 'friend' ? contacts.friend(sourcePeer.uin)?.nickname || contacts.nameOf(sourcePeer) || '' : '';
  const senderNames = messages.map((message) => {
    if (sourcePeer.scene === 'dataline') {
      if (message.outgoing) return selfNickname || message.sender.name || '我';
      return datalineNameOf(sourcePeer.uin);
    }
    if (sourcePeer.scene === 'friend') {
      if (message.outgoing) return selfNickname || message.sender.name || String(message.sender.uin);
      return friendPublicName || message.sender.name || String(sourcePeer.uin);
    }
    return message.sender.name || (message.sender.uin > 0 ? String(message.sender.uin) : '群成员');
  });
  const title =
    sourcePeer.scene === 'group'
      ? '群聊的聊天记录'
      : sourcePeer.scene === 'dataline'
        ? `${datalineNameOf(sourcePeer.uin)}的聊天记录`
        : friendPublicName && selfNickname
          ? `${friendPublicName}和${selfNickname}的聊天记录`
          : '聊天记录';
  const preview = buildPreviewLines(
    messages.map((message, index) => ({
      senderName: senderNames[index] ?? '用户',
      segments: message.segments,
    })),
  );
  const meta: ForwardCardMetadata = {
    title,
    preview,
    summary: `查看${messages.length}条转发消息`,
    prompt: '[聊天记录]',
  };
  return { sourcePeer, messages, senderNames, meta, selfUin, selfNickname, friendPublicName };
}

/** Downloads remote media bytes (voice, video, video cover) for cross-session re-upload with timeout and size caps. */
async function fetchMediaBytes(
  ctx: ChatContext,
  url: string,
  options: { maxBytes: number; timeoutMs: number; label: string },
): Promise<Uint8Array> {
  const { maxBytes, timeoutMs, label } = options;
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const armTimeout = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  };

  try {
    let response: Response;
    armTimeout();
    try {
      response = await fetch(url, { signal: controller.signal });
    } catch (error) {
      if (timedOut) {
        ctx.logger.warn(`${label} download timed out while waiting for headers`);
        throw new AppError('bad_gateway', `${label}下载超时，请重试`);
      }
      ctx.logger.warn(`Cannot download ${label}`, error);
      throw new AppError('bad_gateway', `${label}下载失败`);
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new AppError('bad_gateway', `${label}下载失败`);
    }

    const compressed = response.headers.has('content-encoding');
    const headerLength = compressed ? Number.NaN : Number(response.headers.get('content-length'));
    if (Number.isFinite(headerLength) && headerLength > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new AppError('bad_request', `${label}过大，无法转发`);
    }

    let buffer: ArrayBuffer;
    armTimeout();
    try {
      buffer = await response.arrayBuffer();
    } catch (error) {
      if (timedOut) {
        ctx.logger.warn(`${label} download timed out while reading body`);
        throw new AppError('bad_gateway', `${label}下载超时，请重试`);
      }
      ctx.logger.warn(`Cannot read downloaded ${label}`, error);
      throw new AppError('bad_gateway', `${label}下载失败`);
    } finally {
      clearTimeout(timer);
    }
    if (buffer.byteLength === 0) throw new AppError('bad_gateway', `${label}下载失败`);
    if (buffer.byteLength > maxBytes) throw new AppError('bad_request', `${label}过大，无法转发`);
    return new Uint8Array(buffer);
  } finally {
    clearTimeout(timer);
  }
}

export interface ForwardResolveDeps {
  ctx: ChatContext;
  client: ChatClient;
  images: ImageTransfer;
  resolveMentionName?: (uin: number) => Promise<string | undefined>;
}

interface QuoteContext {
  sourcePeer?: Peer;
  selfUin?: number;
  selfNickname?: string;
  friendPublicName?: string;
}

async function degradeMentionText(
  segment: Extract<Segment, { type: 'mention' }>,
  nextSegment: Segment | undefined,
  resolveMentionName?: (uin: number) => Promise<string | undefined>,
): Promise<string> {
  let label = segment.name;
  if (segment.uin === null || segment.uin === 0) {
    label = label ? (label.startsWith('@') ? label : `@${label}`) : '@全体成员';
  } else {
    const stripped = label.replace(/^@/, '');
    if (resolveMentionName && (!stripped || stripped === String(segment.uin))) {
      const live = await resolveMentionName(segment.uin);
      if (live) label = `@${live}`;
    }
    label = label ? (label.startsWith('@') ? label : `@${label}`) : `@${segment.uin}`;
  }
  const needsSpace = nextSegment?.type === 'text' && nextSegment.text.length > 0 && !/^\s/.test(nextSegment.text);
  return needsSpace ? `${label} ` : label;
}

/**
 * Builds the optimistic local segment snapshot for a single forwarded message: drops `reply`, degrades `mention` to
 * plain text, and clears `resId` on any `forward` card until the target session assigns its own `resId`.
 */
export async function buildSingleForwardLocalSegments(
  rawSegments: readonly Segment[],
  resolveMentionName?: (uin: number) => Promise<string | undefined>,
): Promise<Segment[]> {
  const local: Segment[] = [];
  for (let index = 0; index < rawSegments.length; index += 1) {
    const segment = rawSegments[index];
    if (!segment || segment.type === 'reply') continue;
    if (segment.type === 'mention') {
      const text = await degradeMentionText(segment, rawSegments[index + 1], resolveMentionName);
      local.push({ type: 'text', text });
      continue;
    }
    if (segment.type === 'forward') {
      local.push({ ...segment, resId: '' });
      continue;
    }
    local.push(segment);
  }
  return mergeAdjacentTextSegments(local);
}

function createForwardSegmentResolver(deps: ForwardResolveDeps, quoteContext?: QuoteContext) {
  const { ctx, client, images, resolveMentionName } = deps;
  const limit = createLimiter(downloadConcurrency);
  const fallbackNow = Math.floor(Date.now() / 1000);

  const resolveQuoteSenderName = async (segment: Extract<Segment, { type: 'reply' }>, allowSourceLookup: boolean) => {
    const senderUin = Math.max(0, Math.trunc(segment.senderUin));
    if (allowSourceLookup && quoteContext?.sourcePeer?.scene === 'friend') {
      if (senderUin > 0 && senderUin === quoteContext.selfUin) {
        return quoteContext.selfNickname || segment.senderName || String(senderUin);
      }
      if (senderUin > 0 && senderUin === quoteContext.sourcePeer.uin) {
        return quoteContext.friendPublicName || segment.senderName || String(senderUin);
      }
    }
    if (allowSourceLookup && resolveMentionName && senderUin > 0) {
      const stored = segment.senderName?.trim() ?? '';
      if (!stored || stored === String(senderUin)) {
        const live = await resolveMentionName(senderUin);
        if (live) return live;
      }
    }
    const stored = segment.senderName?.trim();
    if (stored) return stored;
    return senderUin > 0 ? String(senderUin) : undefined;
  };

  const resolveQuoteSegments = async (
    rawSegments: readonly Segment[],
    allowMentionLookup: boolean,
  ): Promise<OutgoingSegment[]> => {
    const shown = visibleSegments(rawSegments);
    if (shown.length === 0) return [];
    const resolved = await Promise.all(
      shown.map(async (segment, index): Promise<OutgoingSegment | undefined> => {
        switch (segment.type) {
          case 'reply':
            return undefined;
          case 'text':
            return segment.text ? { type: 'text', text: segment.text } : undefined;
          case 'mention': {
            const text = await degradeMentionText(
              segment,
              shown[index + 1],
              allowMentionLookup ? resolveMentionName : undefined,
            );
            return { type: 'text', text };
          }
          case 'face':
            return { type: 'face', faceId: segment.faceId, isLarge: segment.isLarge };
          case 'image':
            try {
              return await limit(() => images.readForOutgoing(segment));
            } catch (error) {
              ctx.logger.warn('Cannot download quoted image for merged forward; degrading to summary text', error);
              return { type: 'text', text: segment.summary || defaultImageSummary(segment.subType) };
            }
          case 'market-face':
            if (hasMarketFaceMetadata(segment)) {
              return {
                type: 'market-face',
                emojiId: segment.emojiId,
                emojiPackageId: segment.emojiPackageId,
                key: segment.key,
                summary: segment.summary,
              };
            }
            return { type: 'text', text: segment.summary || '[商城表情]' };
          case 'record':
            return { type: 'text', text: '[语音]' };
          case 'video':
            return { type: 'text', text: '[视频]' };
          case 'forward':
            return { type: 'text', text: segment.summary || '[聊天记录]' };
          case 'light-app':
            return { type: 'text', text: lightAppSummary(segment.appName, segment.payload) };
          case 'markdown':
            return { type: 'text', text: markdownSummary(segment.content) || segment.content };
          case 'file':
            return { type: 'text', text: `[文件] ${segment.name}` };
          default: {
            const summary = summarize([segment]);
            return summary ? { type: 'text', text: summary } : undefined;
          }
        }
      }),
    );
    const compacted = mergeOutgoingText(resolved.filter((item): item is OutgoingSegment => item !== undefined));
    if (compacted.length > 0) return compacted;
    const fallback = summarize(rawSegments);
    return fallback ? [{ type: 'text', text: fallback }] : [];
  };

  const resolveSegments = async (
    rawSegments: readonly Segment[],
    depth: number,
    seenResIds: ReadonlySet<string>,
    allowMentionLookup: boolean,
    strictTopLevel: boolean,
    allowReplyQuote: boolean,
  ): Promise<OutgoingSegment[]> => {
    const shown = strictTopLevel ? rawSegments : visibleSegments(rawSegments);
    let replySeen = false;
    const resolved = await Promise.all(
      shown.map(async (segment, index): Promise<OutgoingSegment | undefined> => {
        switch (segment.type) {
          case 'reply': {
            if (!allowReplyQuote || replySeen) return undefined;
            replySeen = true;
            const [senderName, quoteSegments] = await Promise.all([
              resolveQuoteSenderName(segment, allowMentionLookup || depth === 0),
              resolveQuoteSegments(segment.segments, allowMentionLookup),
            ]);
            const senderUin = Math.max(0, Math.trunc(segment.senderUin));
            const timestamp = Math.max(0, Math.trunc(segment.time));
            const quote: OutgoingReplyQuote = {
              senderUin,
              ...(senderName ? { senderName } : {}),
              timestamp,
              segments: quoteSegments,
            };
            return {
              type: 'reply',
              seq: Math.max(0, Math.trunc(segment.seq)),
              quote,
            };
          }
          case 'text':
            return segment.text ? { type: 'text', text: segment.text } : undefined;
          case 'mention': {
            const text = await degradeMentionText(
              segment,
              shown[index + 1],
              allowMentionLookup ? resolveMentionName : undefined,
            );
            return { type: 'text', text };
          }
          case 'face':
            return { type: 'face', faceId: segment.faceId, isLarge: segment.isLarge };
          case 'image':
            return limit(() => images.readForOutgoing(segment));
          case 'market-face':
            if (hasMarketFaceMetadata(segment)) {
              return {
                type: 'market-face',
                emojiId: segment.emojiId,
                emojiPackageId: segment.emojiPackageId,
                key: segment.key,
                summary: segment.summary,
              };
            }
            if (strictTopLevel) throw new AppError('bad_request', '该消息不支持转发');
            return { type: 'text', text: segment.summary || '[商城表情]' };
          case 'record': {
            const data = await limit(async () => {
              const url = await client.getRecordUrl(segment.fileId);
              return fetchMediaBytes(ctx, url, {
                maxBytes: maxRecordSize,
                timeoutMs: shortMediaTimeoutMs,
                label: '语音',
              });
            });
            return {
              type: 'record',
              data,
              duration: Math.max(1, Math.round(segment.duration || 1)),
              ...(segment.waveform && segment.waveform.length > 0 ? { waveform: [...segment.waveform] } : {}),
            };
          }
          case 'video': {
            const [data, thumb] = await Promise.all([
              limit(async () => {
                const url = await client.getVideoUrl(segment.fileId);
                return fetchMediaBytes(ctx, url, {
                  maxBytes: maxVideoSize,
                  timeoutMs: videoDownloadTimeoutMs,
                  label: '视频',
                });
              }),
              limit(async () => {
                const thumbUrl = await client.getUploadableVideoThumbnailUrl(segment.fileId, segment.thumbFileId);
                return fetchMediaBytes(ctx, thumbUrl, {
                  maxBytes: maxImageSize,
                  timeoutMs: shortMediaTimeoutMs,
                  label: '视频封面',
                });
              }),
            ]);
            const thumbFormat = sniffImageFormat(thumb);
            if (!thumbFormat) throw new AppError('bad_request', '不支持的视频封面格式');
            return {
              type: 'video',
              data,
              width: Math.max(1, Math.round(segment.width || 640)),
              height: Math.max(1, Math.round(segment.height || 360)),
              duration: Math.max(1, Math.round(segment.duration || 1)),
              thumb,
              thumbFormat,
            };
          }
          case 'forward': {
            if (!segment.resId) {
              if (strictTopLevel) throw new AppError('bad_request', '该消息不支持转发');
              return { type: 'text', text: segment.summary || '[聊天记录]' };
            }
            if (depth >= maxForwardDepth || seenResIds.has(segment.resId)) {
              return { type: 'text', text: segment.summary || '[聊天记录]' };
            }
            const nested = await limit(() => client.getForwardedMessages(segment.resId));
            if (nested.length === 0) {
              if (strictTopLevel) throw new AppError('bad_gateway', '无法获取原聊天记录，可能已过期');
              return { type: 'text', text: segment.summary || '[聊天记录]' };
            }
            const nextSeen = new Set(seenResIds);
            nextSeen.add(segment.resId);
            const nestedNodes = await Promise.all(
              nested.map(
                async (item): Promise<OutgoingForwardNode> => ({
                  senderUin: 0,
                  senderName: item.senderName || '用户',
                  timestamp: item.time > 0 ? item.time : fallbackNow,
                  ...(item.avatarUrl ? { avatarUrl: item.avatarUrl } : {}),
                  ...(item.seq > 0 ? { sequence: Math.trunc(item.seq) } : {}),
                  segments: await resolveSegments(item.segments, depth + 1, nextSeen, false, false, true),
                }),
              ),
            );
            const nestedPreview =
              segment.preview.length > 0
                ? [...segment.preview.slice(0, maxPreviewLines)]
                : buildPreviewLines(
                    nested.map((item) => ({
                      senderName: item.senderName || '用户',
                      segments: item.segments,
                    })),
                  );
            return {
              type: 'forward',
              title: segment.title || '聊天记录',
              preview: nestedPreview,
              summary: segment.summary || `查看${nestedNodes.length}条转发消息`,
              prompt: '[聊天记录]',
              nodes: nestedNodes,
            };
          }
          case 'light-app':
            if (segment.payload.trim().startsWith('{')) {
              return { type: 'light-app', payload: segment.payload };
            }
            if (strictTopLevel) throw new AppError('bad_request', '该消息不支持转发');
            return { type: 'text', text: lightAppSummary(segment.appName, segment.payload) };
          case 'markdown':
            if (strictTopLevel) throw new AppError('bad_request', '暂不支持转发 Markdown 消息');
            return { type: 'text', text: segment.content };
          case 'file':
            if (strictTopLevel) throw new AppError('bad_request', '暂不支持转发文件消息');
            return { type: 'text', text: `[文件] ${segment.name}` };
          default:
            if (strictTopLevel) throw new AppError('bad_request', '该消息不支持转发');
            return { type: 'text', text: summarize([segment]) || '[不支持的消息]' };
        }
      }),
    );

    const compacted = mergeOutgoingText(resolved.filter((item): item is OutgoingSegment => item !== undefined));
    const hasBody = compacted.some((item) => item.type !== 'reply');
    if (hasBody) return compacted;
    if (strictTopLevel) throw new AppError('bad_request', '该消息不支持转发');
    return [...compacted, { type: 'text', text: summarize(rawSegments) || '[消息]' }];
  };

  return { resolveSegments, fallbackNow };
}

/**
 * Resolves a single chat message into `OutgoingSegment[]` ready for cross-session re-upload: drops top-level `reply`,
 * degrades `mention` to plain text, downloads fresh media payloads (images, voices, videos), and expands forwarded
 * bundles (preserving replies inside nested forward nodes).
 */
export async function buildSingleForwardSegments(
  sourcePeer: Peer,
  message: ChatMessage,
  deps: ForwardResolveDeps,
): Promise<OutgoingSegment[]> {
  const { resolveSegments } = createForwardSegmentResolver(deps);
  return resolveSegments(message.segments, 0, new Set(), sourcePeer.scene === 'group', true, false);
}

/**
 * Resolves a prepared batch of chat messages into an `OutgoingForwardSegment` ready for cross-session re-upload.
 * All rich media (images, voices, videos) are downloaded into fresh payloads so the target session re-uploads them;
 * mentions are degraded to plain text, replies are preserved as self-contained quotes with node sequences, and nested
 * forwards are expanded up to `maxForwardDepth`.
 */
export async function buildOutgoingForwardSegment(
  prepared: PreparedForwardSource,
  deps: ForwardResolveDeps,
): Promise<OutgoingForwardSegment> {
  const { sourcePeer, messages, senderNames, meta, selfUin, selfNickname, friendPublicName } = prepared;
  const { resolveSegments, fallbackNow } = createForwardSegmentResolver(deps, {
    sourcePeer,
    selfUin,
    selfNickname,
    friendPublicName,
  });
  const sourceGroupUin = sourcePeer.scene === 'group' ? sourcePeer.uin : undefined;

  const seenRoot = new Set<string>();
  const nodes = await Promise.all(
    messages.map(async (message, index): Promise<OutgoingForwardNode> => {
      const segments = await resolveSegments(message.segments, 0, seenRoot, sourcePeer.scene === 'group', false, true);
      return {
        senderUin: Math.max(message.sender.uin, 0),
        senderName: senderNames[index] ?? '用户',
        timestamp: message.time > 0 ? message.time : fallbackNow,
        ...(sourceGroupUin !== undefined ? { sourceGroupUin } : {}),
        ...(message.seq !== null && message.seq > 0 ? { sequence: Math.trunc(message.seq) } : {}),
        segments,
      };
    }),
  );

  return {
    type: 'forward',
    title: meta.title,
    preview: [...meta.preview],
    summary: meta.summary,
    prompt: meta.prompt,
    nodes,
  };
}
