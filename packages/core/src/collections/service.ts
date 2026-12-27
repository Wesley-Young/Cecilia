import { serviceToken } from '@fraqjs/kernel';

import type { ChatStore } from '#core/chat-store/service.ts';
import type { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import {
  buildCollectionRichMediaHtml,
  type CollectImageInput,
  type CollectionContent,
  type CollectionCreateResult,
  type CollectionCustomGroupList,
  type CollectionDeleteResult,
  type CollectionEditResult,
  type CollectionEmbeddedMediaUpload,
  type CollectionFileDownloadInfo,
  type CollectionFileInfo,
  type CollectionFullItem,
  type CollectionGroupMappingPage,
  type CollectionItem,
  type CollectionListOptions,
  type CollectionMediaUpload,
  type CollectionPage,
  type CollectionPicInfo,
  type CollectionRichMediaItem,
  type CollectionStatus,
  type CollectionUserInfo,
  type CollectMessagesInput,
  type CreateMediaCollectionInput,
  type CreateTextCollectionInput,
  isEditableCollection,
  maxCollectionEmbeddedUploads,
  maxCollectionFileBytes,
  maxCollectMessages,
  type UpdateTextCollectionInput,
} from '#core/model/collection.ts';
import { lightAppSummary } from '#core/model/light-app.ts';
import type { ChatMessage } from '#core/model/message.ts';
import type { Peer } from '#core/model/peer.ts';
import {
  extractMarketFaceEmojiId,
  formatNoticeText,
  type ImageFormat,
  maxImageSize,
  maxRecordSize,
  maxVideoSize,
  type Segment,
  sniffImageDimensions,
  sniffImageFormat,
  summarize,
  visibleSegments,
} from '#core/model/segment.ts';

import { createHash } from 'node:crypto';

/** Maximum concurrent media downloads while collecting chat messages. */
const downloadConcurrency = 4;
/** Idle timeout for image, voice, and thumbnail downloads, in ms. */
const shortMediaTimeoutMs = 30_000;
/** Idle timeout for video and file downloads, in ms. */
const largeMediaTimeoutMs = 60_000;

function createLimiter(limit: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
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

function formatMessageStamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const date = new Date(seconds * 1000);
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const sameDay =
    date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  if (sameDay) return clock;
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}/${date.getDate()} ${clock}`;
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${clock}`;
}

function defaultImageFileName(data: Uint8Array, format: ImageFormat): string {
  const hash = createHash('sha256').update(data).digest('hex').slice(0, 16);
  return `${hash}.${format}`;
}

function normalizeImageUpload(
  upload: Extract<CollectionMediaUpload, { type: 'image' }>,
): Extract<CollectionMediaUpload, { type: 'image' }> {
  if (upload.data.byteLength === 0) throw new AppError('bad_request', '图片数据不能为空');
  if (upload.data.byteLength > maxImageSize) throw new AppError('bad_request', '图片不能超过 30 MB');
  const format = sniffImageFormat(upload.data);
  if (!format) throw new AppError('bad_request', '不支持这种图片格式');
  const sniffed = sniffImageDimensions(upload.data);
  const width = upload.width > 0 ? Math.trunc(upload.width) : (sniffed?.width ?? 1);
  const height = upload.height > 0 ? Math.trunc(upload.height) : (sniffed?.height ?? 1);
  return {
    type: 'image',
    data: upload.data,
    width: Math.max(1, width),
    height: Math.max(1, height),
    fileName: upload.fileName?.trim() || defaultImageFileName(upload.data, format),
    note: upload.note?.trim() ?? '',
  };
}

function normalizeFileUpload(
  upload: Extract<CollectionMediaUpload, { type: 'file' }>,
): Extract<CollectionMediaUpload, { type: 'file' }> {
  const fileName = upload.fileName.trim();
  if (!fileName) throw new AppError('bad_request', '文件名不能为空');
  if (upload.data.byteLength === 0) throw new AppError('bad_request', '文件内容不能为空');
  if (upload.data.byteLength > maxCollectionFileBytes) throw new AppError('bad_request', '文件过大，无法上传到收藏');
  return {
    type: 'file',
    data: upload.data,
    fileName,
  };
}

function normalizeEmbeddedUploads(
  uploads: readonly CollectionEmbeddedMediaUpload[] | undefined,
): CollectionEmbeddedMediaUpload[] {
  if (!uploads || uploads.length === 0) return [];
  if (uploads.length > maxCollectionEmbeddedUploads) {
    throw new AppError('bad_request', `单条收藏最多附带 ${maxCollectionEmbeddedUploads} 个媒体文件`);
  }
  return uploads.map((upload) =>
    upload.type === 'image' ? normalizeImageUpload(upload) : normalizeFileUpload(upload),
  );
}

function normalizeStandaloneMedia(media: CollectionMediaUpload): CollectionMediaUpload {
  switch (media.type) {
    case 'image':
      return normalizeImageUpload(media);
    case 'file':
      return normalizeFileUpload(media);
    case 'video': {
      const fileName = media.fileName.trim();
      if (!fileName) throw new AppError('bad_request', '视频文件名不能为空');
      if (media.data.byteLength === 0) throw new AppError('bad_request', '视频内容不能为空');
      if (media.data.byteLength > maxVideoSize) throw new AppError('bad_request', '视频不能超过 100 MB');
      let cover: Uint8Array | undefined;
      let coverWidth = media.coverWidth ?? 0;
      let coverHeight = media.coverHeight ?? 0;
      if (media.cover && media.cover.byteLength > 0) {
        if (media.cover.byteLength > maxImageSize) throw new AppError('bad_request', '视频封面不能超过 30 MB');
        if (sniffImageFormat(media.cover)) {
          cover = media.cover;
          const sniffed = sniffImageDimensions(media.cover);
          if (coverWidth <= 0) coverWidth = sniffed?.width ?? 0;
          if (coverHeight <= 0) coverHeight = sniffed?.height ?? 0;
        }
      }
      return {
        type: 'video',
        data: media.data,
        fileName,
        duration: Math.max(0, Math.round(media.duration)),
        ...(cover
          ? {
              cover,
              coverWidth: Math.max(0, Math.trunc(coverWidth)),
              coverHeight: Math.max(0, Math.trunc(coverHeight)),
            }
          : {}),
        format: media.format ?? 0,
        title: media.title?.trim() ?? '',
      };
    }
    case 'audio': {
      if (media.data.byteLength === 0) throw new AppError('bad_request', '语音内容不能为空');
      if (media.data.byteLength > maxRecordSize) throw new AppError('bad_request', '语音不能超过 10 MB');
      return {
        type: 'audio',
        data: media.data,
        duration: Math.max(0, Math.round(media.duration)),
        fileName: media.fileName?.trim() || 'voice.silk',
        note: media.note?.trim() ?? '',
        stt: media.stt?.trim() ?? '',
      };
    }
  }
}

function picIdentity(pic: CollectionPicInfo): string {
  return pic.picId || pic.uri;
}

function textFromNonMediaSegment(segment: Segment): string {
  switch (segment.type) {
    case 'text':
      return segment.text;
    case 'markdown':
      return segment.content;
    case 'mention':
      return segment.name ? (segment.name.startsWith('@') ? segment.name : `@${segment.name}`) : `@${segment.uin}`;
    case 'face':
      return segment.summary || '[表情]';
    case 'light-app':
      return lightAppSummary(segment.appName, segment.payload);
    case 'forward':
      return segment.title || segment.summary || '[聊天记录]';
    case 'record':
      return '[语音]';
    case 'video':
      return '[视频]';
    case 'file':
      return `[文件] ${segment.name}`;
    case 'image':
      return segment.summary || '[图片]';
    case 'market-face':
      return segment.summary || '[表情]';
    case 'reply':
      return '';
    case 'nudge':
    case 'group-member-increase':
    case 'group-mute':
    case 'group-whole-mute':
    case 'group-essence':
      return formatNoticeText(segment);
    case 'unknown':
      return segment.summary || '';
  }
}

export class CollectionService {
  static readonly token = serviceToken<CollectionService>('cecilia/CollectionService');
  private readonly ctx: ChatContext;
  private readonly client: ChatClient;
  private readonly store: ChatStore;

  constructor(ctx: ChatContext, client: ChatClient, store: ChatStore) {
    this.ctx = ctx;
    this.client = client;
    this.store = store;
  }

  private ensureOnline() {
    if (!this.client.self) throw new AppError('precondition_failed', '账号尚未登录');
  }

  status(): CollectionStatus {
    const self = this.client.self;
    return {
      available: self !== undefined,
      selfUin: self?.uin ?? null,
      mode: this.client.isMock ? 'mock' : 'live',
    };
  }

  async userInfo(): Promise<CollectionUserInfo> {
    this.ensureOnline();
    return this.client.getCollectionUserInfo();
  }

  async customGroups(modifyGroupIdTime?: number, modifyGroupTime?: number): Promise<CollectionCustomGroupList> {
    this.ensureOnline();
    return this.client.getCollectionCustomGroups(modifyGroupIdTime, modifyGroupTime);
  }

  async groupMappings(startTime?: number, count?: number): Promise<CollectionGroupMappingPage> {
    this.ensureOnline();
    return this.client.getCollectionGroupMappings(startTime, count);
  }

  async list(options?: CollectionListOptions): Promise<CollectionPage> {
    this.ensureOnline();
    return this.client.getCollectionItems(options);
  }

  async detail(cid: string): Promise<CollectionFullItem | null> {
    this.ensureOnline();
    const trimmed = cid.trim();
    if (!trimmed) throw new AppError('bad_request', '收藏标识无效');
    const items = await this.client.getCollectionFullItems([trimmed]);
    return items[0] ?? null;
  }

  async applyFileDownload(
    cid: string,
    fileInfo: CollectionFileInfo,
    options?: { needThumb?: boolean; thumbSize?: number },
  ): Promise<CollectionFileDownloadInfo> {
    this.ensureOnline();
    const trimmed = cid.trim();
    if (!trimmed) throw new AppError('bad_request', '收藏标识无效');
    if (!fileInfo.fid.trim()) throw new AppError('bad_request', '文件标识无效');
    return this.client.applyCollectionFileDownload(trimmed, fileInfo, options);
  }

  async createText(input: CreateTextCollectionInput): Promise<CollectionCreateResult> {
    this.ensureOnline();
    const text = input.text.trim();
    const title = input.title?.trim() ?? '';
    const mediaUploads = normalizeEmbeddedUploads(input.mediaUploads);
    if (!text && !title && mediaUploads.length === 0) {
      throw new AppError('bad_request', '标题、内容和附件不能同时为空');
    }
    return this.client.createTextCollection({
      text,
      title,
      customGroupId: input.customGroupId,
      needShareUrl: input.needShareUrl,
      ...(mediaUploads.length > 0 ? { mediaUploads } : {}),
    });
  }

  async createMedia(input: CreateMediaCollectionInput): Promise<CollectionCreateResult> {
    this.ensureOnline();
    const media = normalizeStandaloneMedia(input.media);
    return this.client.createMediaCollection({
      media,
      customGroupId: input.customGroupId,
    });
  }

  async updateText(input: UpdateTextCollectionInput): Promise<CollectionEditResult> {
    this.ensureOnline();
    const cid = input.cid.trim();
    if (!cid) throw new AppError('bad_request', '收藏标识无效');
    const text = input.text.trim();
    const title = input.title?.trim() ?? '';
    const mediaUploads = normalizeEmbeddedUploads(input.mediaUploads);

    const full = await this.detail(cid);
    if (!full?.item) throw new AppError('not_found', '收藏条目不存在或已被删除');
    const existing = full.item;
    if (!isEditableCollection(existing)) {
      throw new AppError('bad_request', '该类型收藏暂不支持编辑');
    }

    const nowMs = Date.now();
    const customGroupId = input.customGroupId ?? existing.customGroupId;

    let nextItem: CollectionItem;
    let nextContent: CollectionContent;

    if (existing.type === 'text') {
      if (mediaUploads.length > 0) {
        throw new AppError('bad_request', '纯文本收藏不支持添加媒体附件');
      }
      if (!text && !title) throw new AppError('bad_request', '标题和内容不能同时为空');
      const brief = text || title;
      nextItem = {
        ...existing,
        modifyTime: nowMs,
        customGroupId,
        summary: {
          text: {
            brief,
            hasEmoji: existing.summary?.text?.hasEmoji ?? false,
          },
          link: null,
          gallery: null,
          audio: null,
          video: null,
          file: null,
          location: null,
          richMedia: null,
        },
      };
      nextContent = {
        text: {
          data: text || title,
          hasEmoji: full.content?.text?.hasEmoji ?? existing.summary?.text?.hasEmoji ?? false,
        },
        audio: null,
        richMedia: null,
      };
      return this.client.editCollectionItem(nextItem, nextContent);
    }

    const prevSummary = existing.summary?.richMedia;
    const prevContent = full.content?.richMedia;
    const existingPics = prevContent?.picList.length ? prevContent.picList : (prevSummary?.picList ?? []);
    const existingFiles = prevContent?.fileList ?? [];

    const keepPicSet = input.keepPicIds ? new Set(input.keepPicIds) : null;
    const keepFileSet = input.keepFileIds ? new Set(input.keepFileIds) : null;
    const keptPics = keepPicSet ? existingPics.filter((pic) => keepPicSet.has(picIdentity(pic))) : existingPics;
    const keptFiles = keepFileSet ? existingFiles.filter((file) => keepFileSet.has(file.fid)) : existingFiles;

    if (!text && !title && keptPics.length === 0 && keptFiles.length === 0 && mediaUploads.length === 0) {
      throw new AppError('bad_request', '标题、内容和附件不能同时为空');
    }

    const firstNewFile = mediaUploads.find((entry) => entry.type === 'file');
    const brief = text || title || keptFiles[0]?.name || firstNewFile?.fileName || '';
    const sectionItems: CollectionRichMediaItem[] = [];
    if (text) {
      sectionItems.push({
        type: 1,
        paragraph: { text, style: null },
        anchor: null,
        picInfo: null,
      });
    }
    for (const pic of keptPics) {
      sectionItems.push({
        type: 2,
        paragraph: null,
        anchor: null,
        picInfo: pic,
      });
    }

    nextItem = {
      ...existing,
      modifyTime: nowMs,
      customGroupId,
      summary: {
        text: null,
        link: null,
        gallery: null,
        audio: null,
        video: null,
        file: null,
        location: null,
        richMedia: {
          title,
          subTitle: prevSummary?.subTitle ?? '',
          brief,
          picList: keptPics,
          contentType: prevSummary?.contentType ?? 1,
          originalUri: prevSummary?.originalUri ?? '',
          publisher: prevSummary?.publisher ?? '',
          richMediaVersion: prevSummary?.richMediaVersion ?? 1,
        },
      },
    };
    nextContent = {
      text: null,
      audio: null,
      richMedia: {
        sections: sectionItems.length > 0 ? [{ items: sectionItems }] : [],
        rawData: buildCollectionRichMediaHtml(text, keptPics, keptFiles),
        bizDataList: prevContent?.bizDataList ?? [],
        picList: keptPics,
        fileList: keptFiles,
      },
    };

    return this.client.editCollectionItem(nextItem, nextContent, mediaUploads);
  }

  async deleteItems(cids: string[]): Promise<CollectionDeleteResult> {
    this.ensureOnline();
    const cleaned = [...new Set(cids.map((cid) => cid.trim()).filter(Boolean))];
    if (cleaned.length === 0) throw new AppError('bad_request', '请选择要删除的收藏');
    return this.client.deleteCollectionItems(cleaned);
  }

  /** Collects a single chat image or market-face directly into QQ Collections without round-tripping bytes via the UI. */
  async collectImage(input: CollectImageInput): Promise<CollectionCreateResult> {
    this.ensureOnline();
    if (input.type === 'image') {
      const { data, format } = await this.store.images.readBytes(input.fileId);
      const sniffed = sniffImageDimensions(data);
      const width = input.width && input.width > 0 ? Math.trunc(input.width) : (sniffed?.width ?? 1);
      const height = input.height && input.height > 0 ? Math.trunc(input.height) : (sniffed?.height ?? 1);
      return this.createMedia({
        media: {
          type: 'image',
          data,
          width,
          height,
          fileName: input.fileName?.trim() || defaultImageFileName(data, format),
          note: input.note?.trim() ?? '',
        },
        customGroupId: input.customGroupId,
      });
    }
    const { data, format, width, height } = await this.downloadMarketFaceImage(input.emojiId);
    return this.createMedia({
      media: {
        type: 'image',
        data,
        width,
        height,
        fileName: `${input.emojiId}.${format}`,
        note: input.note?.trim() ?? '',
      },
      customGroupId: input.customGroupId,
    });
  }

  /**
   * Collects one or more chat messages into QQ Collections, uploading images, files, videos, and voice recordings
   * directly to Weiyun instead of degrading media segments into placeholder text.
   */
  async collectMessages(input: CollectMessagesInput): Promise<CollectionCreateResult> {
    this.ensureOnline();
    const uniqueIds = [...new Set(input.messageIds.filter((id) => Number.isInteger(id) && id > 0))];
    if (uniqueIds.length === 0) throw new AppError('bad_request', '请选择要收藏的消息');
    if (uniqueIds.length > maxCollectMessages) {
      throw new AppError('bad_request', `一次最多收藏 ${maxCollectMessages} 条消息`);
    }

    const messages = (await this.store.getMessagesByIds(input.peer, uniqueIds)).filter(
      (message) => message.status !== 'recalled',
    );
    if (messages.length === 0) throw new AppError('not_found', '未找到可收藏的消息');

    const selectedText = input.selectedText?.trim();
    if (selectedText) {
      const senderName = messages[0]?.sender.name?.trim();
      return this.createText({
        title: senderName ? `来自 ${senderName}` : undefined,
        text: selectedText,
        customGroupId: input.customGroupId,
      });
    }

    if (messages.length === 1) {
      const single = messages[0];
      if (!single) throw new AppError('not_found', '未找到可收藏的消息');
      return this.collectSingleMessage(input.peer, single, input.customGroupId);
    }

    return this.collectMultipleMessages(input.peer, messages, input.conversationName, input.customGroupId);
  }

  private async collectSingleMessage(
    peer: Peer,
    message: ChatMessage,
    customGroupId?: number,
  ): Promise<CollectionCreateResult> {
    const shown = visibleSegments(message.segments).filter((segment) => segment.type !== 'reply');
    const meaningful = shown.filter((segment) => !(segment.type === 'text' && !segment.text.trim()));
    const senderName = message.sender.name?.trim() || '';

    if (meaningful.length === 1) {
      const sole = meaningful[0];
      if (sole?.type === 'image') {
        const upload = await this.resolveChatImageUpload(sole);
        return this.createMedia({ media: upload, customGroupId });
      }
      if (sole?.type === 'market-face') {
        const upload = await this.resolveMarketFaceUpload(sole);
        return this.createMedia({ media: upload, customGroupId });
      }
      if (sole?.type === 'file') {
        const data = await this.downloadChatFile(peer, sole, message.outgoing);
        return this.createMedia({
          media: { type: 'file', data, fileName: sole.name.trim() || 'file' },
          customGroupId,
        });
      }
      if (sole?.type === 'video') {
        const videoMedia = await this.resolveChatVideoMedia(sole, message, senderName);
        return this.createMedia({ media: videoMedia, customGroupId });
      }
      if (sole?.type === 'record') {
        const audioMedia = await this.resolveChatAudioMedia(sole, senderName);
        return this.createMedia({ media: audioMedia, customGroupId });
      }
    }

    const limit = createLimiter(downloadConcurrency);
    const textParts: string[] = [];
    const mediaUploads: CollectionEmbeddedMediaUpload[] = [];

    const resolved = await Promise.all(
      shown.map(async (segment): Promise<{ text?: string; media?: CollectionEmbeddedMediaUpload }> => {
        if (segment.type === 'image') {
          const upload = await limit(() => this.resolveChatImageUpload(segment));
          return { media: upload };
        }
        if (segment.type === 'market-face') {
          try {
            const upload = await limit(() => this.resolveMarketFaceUpload(segment));
            return { media: upload };
          } catch (error) {
            this.ctx.logger.warn('Cannot download market face for collection; falling back to summary', error);
            return { text: segment.summary || '[表情]' };
          }
        }
        if (segment.type === 'file') {
          const data = await limit(() => this.downloadChatFile(peer, segment, message.outgoing));
          return { media: { type: 'file', data, fileName: segment.name.trim() || 'file' } };
        }
        if (segment.type === 'video') {
          try {
            const data = await limit(() => this.downloadChatVideoBytes(segment));
            const fileName = `video-${message.seq ?? message.id}.mp4`;
            return { media: { type: 'file', data, fileName } };
          } catch (error) {
            this.ctx.logger.warn(
              'Cannot download video in mixed message for collection; falling back to placeholder',
              error,
            );
            return { text: '[视频]' };
          }
        }
        const text = textFromNonMediaSegment(segment);
        return text ? { text } : {};
      }),
    );

    for (const entry of resolved) {
      if (entry.text) textParts.push(entry.text);
      if (entry.media && mediaUploads.length < maxCollectionEmbeddedUploads) {
        mediaUploads.push(entry.media);
      }
    }

    const text = textParts.join('').trim();
    if (!text && mediaUploads.length === 0) {
      const fallback = summarize(shown).trim();
      if (!fallback) throw new AppError('bad_request', '当前消息没有可收藏的内容');
      return this.createText({
        title: senderName ? `来自 ${senderName}` : undefined,
        text: fallback,
        customGroupId,
      });
    }

    const title = text && senderName ? `来自 ${senderName}` : undefined;
    return this.createText({
      title,
      text,
      customGroupId,
      mediaUploads,
    });
  }

  private async collectMultipleMessages(
    peer: Peer,
    messages: readonly ChatMessage[],
    conversationName: string | undefined,
    customGroupId?: number,
  ): Promise<CollectionCreateResult> {
    const limit = createLimiter(downloadConcurrency);

    const onlyPictures = messages.every((message) => {
      const meaningful = visibleSegments(message.segments).filter(
        (segment) => segment.type !== 'reply' && !(segment.type === 'text' && !segment.text.trim()),
      );
      return (
        meaningful.length > 0 &&
        meaningful.every((segment) => segment.type === 'image' || segment.type === 'market-face')
      );
    });

    if (onlyPictures) {
      const pictureSegments = messages.flatMap((message) =>
        visibleSegments(message.segments).filter(
          (segment): segment is Extract<Segment, { type: 'image' | 'market-face' }> =>
            segment.type === 'image' || segment.type === 'market-face',
        ),
      );
      if (pictureSegments.length > 0 && pictureSegments.length <= maxCollectionEmbeddedUploads) {
        const uploads = await Promise.all(
          pictureSegments.map((segment) =>
            limit(() =>
              segment.type === 'image' ? this.resolveChatImageUpload(segment) : this.resolveMarketFaceUpload(segment),
            ),
          ),
        );
        return this.createText({
          title: '',
          text: '',
          customGroupId,
          mediaUploads: uploads,
        });
      }
    }

    const mediaUploads: CollectionEmbeddedMediaUpload[] = [];
    const lines: string[] = [];

    // Pre-collect embedded media candidates across the batch, preserving message order up to the embedded upload cap.
    const mediaTasks: Array<Promise<CollectionEmbeddedMediaUpload | null>> = [];
    for (const message of messages) {
      const shown = visibleSegments(message.segments).filter((segment) => segment.type !== 'reply');
      const parts: string[] = [];
      for (const segment of shown) {
        if (segment.type === 'image' && mediaTasks.length < maxCollectionEmbeddedUploads) {
          mediaTasks.push(
            limit(async () => {
              try {
                return await this.resolveChatImageUpload(segment);
              } catch (error) {
                this.ctx.logger.warn('Skipping image in batch collection after download failure', error);
                return null;
              }
            }),
          );
          parts.push(segment.summary || '[图片]');
          continue;
        }
        if (segment.type === 'market-face' && mediaTasks.length < maxCollectionEmbeddedUploads) {
          mediaTasks.push(
            limit(async () => {
              try {
                return await this.resolveMarketFaceUpload(segment);
              } catch (error) {
                this.ctx.logger.warn('Skipping market face in batch collection after download failure', error);
                return null;
              }
            }),
          );
          parts.push(segment.summary || '[表情]');
          continue;
        }
        if (segment.type === 'file' && mediaTasks.length < maxCollectionEmbeddedUploads) {
          mediaTasks.push(
            limit(async () => {
              try {
                const data = await this.downloadChatFile(peer, segment, message.outgoing);
                return { type: 'file' as const, data, fileName: segment.name.trim() || 'file' };
              } catch (error) {
                this.ctx.logger.warn('Skipping file in batch collection after download failure', error);
                return null;
              }
            }),
          );
          parts.push(`[文件] ${segment.name}`);
          continue;
        }
        const piece = textFromNonMediaSegment(segment);
        if (piece) parts.push(piece);
      }

      const body = parts.join('').trim() || summarize(shown).trim();
      if (!body) continue;
      const sender = message.sender.name || String(message.sender.uin);
      const time = formatMessageStamp(message.time);
      lines.push(time ? `${sender} (${time})\n${body}` : `${sender}\n${body}`);
    }

    const resolvedMedia = await Promise.all(mediaTasks);
    for (const item of resolvedMedia) {
      if (item) mediaUploads.push(item);
    }

    const text = lines.join('\n\n').trim();
    const title = conversationName?.trim() ? `来自「${conversationName.trim()}」的聊天记录` : '聊天记录收藏';
    if (!text && mediaUploads.length === 0) {
      throw new AppError('bad_request', '所选消息没有可收藏的内容');
    }

    return this.createText({
      title,
      text,
      customGroupId,
      mediaUploads,
    });
  }

  private async resolveChatImageUpload(
    segment: Extract<Segment, { type: 'image' }>,
  ): Promise<Extract<CollectionMediaUpload, { type: 'image' }>> {
    const { data, format } = await this.store.images.readBytes(segment.fileId);
    const sniffed = sniffImageDimensions(data);
    const width = segment.width > 0 ? Math.trunc(segment.width) : (sniffed?.width ?? 1);
    const height = segment.height > 0 ? Math.trunc(segment.height) : (sniffed?.height ?? 1);
    return {
      type: 'image',
      data,
      width,
      height,
      fileName: defaultImageFileName(data, format),
      note: '',
    };
  }

  private async resolveMarketFaceUpload(
    segment: Extract<Segment, { type: 'market-face' }>,
  ): Promise<Extract<CollectionMediaUpload, { type: 'image' }>> {
    const emojiId = extractMarketFaceEmojiId(segment);
    if (emojiId) {
      const { data, format, width, height } = await this.downloadMarketFaceImage(emojiId);
      return {
        type: 'image',
        data,
        width,
        height,
        fileName: `${emojiId}.${format}`,
        note: '',
      };
    }
    if (segment.url) {
      const data = await this.fetchMediaBytes(segment.url, {
        maxBytes: maxImageSize,
        timeoutMs: shortMediaTimeoutMs,
        label: '表情图片',
      });
      const format = sniffImageFormat(data);
      if (!format) throw new AppError('bad_request', '不支持这种表情图片格式');
      const sniffed = sniffImageDimensions(data);
      return {
        type: 'image',
        data,
        width: sniffed?.width ?? 1,
        height: sniffed?.height ?? 1,
        fileName: defaultImageFileName(data, format),
        note: '',
      };
    }
    throw new AppError('bad_request', '无法获取该商城表情图片');
  }

  private async downloadMarketFaceImage(
    emojiId: string,
  ): Promise<{ data: Uint8Array; format: ImageFormat; width: number; height: number }> {
    const urls = this.client.getUploadableMarketFaceUrls(emojiId);
    let lastError: unknown;
    for (const url of urls) {
      try {
        const data = await this.fetchMediaBytes(url, {
          maxBytes: maxImageSize,
          timeoutMs: shortMediaTimeoutMs,
          label: '表情图片',
        });
        const format = sniffImageFormat(data);
        if (!format) continue;
        const sniffed = sniffImageDimensions(data);
        return {
          data,
          format,
          width: sniffed?.width ?? 1,
          height: sniffed?.height ?? 1,
        };
      } catch (error) {
        lastError = error;
      }
    }
    if (lastError instanceof AppError) throw lastError;
    throw new AppError('bad_gateway', '表情图片下载失败');
  }

  private async downloadChatFile(
    peer: Peer,
    segment: Extract<Segment, { type: 'file' }>,
    outgoing: boolean,
  ): Promise<Uint8Array> {
    if (segment.size > maxCollectionFileBytes) {
      throw new AppError('bad_request', '文件过大，无法收藏');
    }
    const link = await this.client.getFileDownload({
      peer,
      fileId: segment.fileId,
      hash: segment.hash,
      outgoing,
    });
    return this.fetchMediaBytes(link.url, {
      maxBytes: maxCollectionFileBytes,
      timeoutMs: largeMediaTimeoutMs,
      label: '文件',
      cookie: link.cookie,
    });
  }

  private async downloadChatVideoBytes(segment: Extract<Segment, { type: 'video' }>): Promise<Uint8Array> {
    const url = await this.client.getVideoUrl(segment.fileId);
    return this.fetchMediaBytes(url, {
      maxBytes: maxVideoSize,
      timeoutMs: largeMediaTimeoutMs,
      label: '视频',
    });
  }

  private async resolveChatVideoMedia(
    segment: Extract<Segment, { type: 'video' }>,
    message: ChatMessage,
    senderName: string,
  ): Promise<Extract<CollectionMediaUpload, { type: 'video' }>> {
    const [data, cover] = await Promise.all([
      this.downloadChatVideoBytes(segment),
      this.client
        .getUploadableVideoThumbnailUrl(segment.fileId, segment.thumbFileId)
        .then((thumbUrl) =>
          this.fetchMediaBytes(thumbUrl, {
            maxBytes: maxImageSize,
            timeoutMs: shortMediaTimeoutMs,
            label: '视频封面',
          }),
        )
        .catch((error: unknown) => {
          this.ctx.logger.warn('Cannot download video cover for collection; uploading without cover', error);
          return undefined;
        }),
    ]);

    const validCover = cover && sniffImageFormat(cover) ? cover : undefined;
    const coverDims = validCover ? sniffImageDimensions(validCover) : undefined;
    const fileName = `video-${message.seq ?? message.id}.mp4`;
    return {
      type: 'video',
      data,
      fileName,
      duration: Math.max(1, Math.round(segment.duration || 1)),
      ...(validCover
        ? {
            cover: validCover,
            coverWidth: coverDims?.width ?? Math.max(0, Math.round(segment.width || 0)),
            coverHeight: coverDims?.height ?? Math.max(0, Math.round(segment.height || 0)),
          }
        : {}),
      format: 1,
      title: senderName ? `来自 ${senderName} 的视频` : fileName,
    };
  }

  private async resolveChatAudioMedia(
    segment: Extract<Segment, { type: 'record' }>,
    senderName: string,
  ): Promise<Extract<CollectionMediaUpload, { type: 'audio' }>> {
    const url = await this.client.getRecordUrl(segment.fileId);
    const data = await this.fetchMediaBytes(url, {
      maxBytes: maxRecordSize,
      timeoutMs: shortMediaTimeoutMs,
      label: '语音',
    });
    return {
      type: 'audio',
      data,
      duration: Math.max(1, Math.round(segment.duration || 1)) * 1000,
      fileName: 'voice.silk',
      note: senderName ? `来自 ${senderName}` : '',
      stt: '',
    };
  }

  private async fetchMediaBytes(
    url: string,
    options: { maxBytes: number; timeoutMs: number; label: string; cookie?: string | undefined },
  ): Promise<Uint8Array> {
    const { maxBytes, timeoutMs, label, cookie } = options;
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
        response = await fetch(url, {
          ...(cookie ? { headers: { cookie } } : {}),
          signal: controller.signal,
        });
      } catch (error) {
        if (timedOut) {
          this.ctx.logger.warn(`${label} download timed out while waiting for headers`);
          throw new AppError('bad_gateway', `${label}下载超时，请重试`);
        }
        this.ctx.logger.warn(`Cannot download ${label} for collection`, error);
        throw new AppError('bad_gateway', `${label}下载失败`);
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError('bad_gateway', `${label}下载失败，可能已过期`);
      }

      const compressed = response.headers.has('content-encoding');
      const headerLength = compressed ? Number.NaN : Number(response.headers.get('content-length'));
      if (Number.isFinite(headerLength) && headerLength > maxBytes) {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError('bad_request', `${label}过大，无法收藏`);
      }

      let buffer: ArrayBuffer;
      armTimeout();
      try {
        buffer = await response.arrayBuffer();
      } catch (error) {
        if (timedOut) {
          this.ctx.logger.warn(`${label} download timed out while reading body`);
          throw new AppError('bad_gateway', `${label}下载超时，请重试`);
        }
        this.ctx.logger.warn(`Cannot read downloaded ${label} for collection`, error);
        throw new AppError('bad_gateway', `${label}下载失败`);
      } finally {
        clearTimeout(timer);
      }

      if (buffer.byteLength === 0) throw new AppError('bad_gateway', `${label}下载失败`);
      if (buffer.byteLength > maxBytes) throw new AppError('bad_request', `${label}过大，无法收藏`);
      return new Uint8Array(buffer);
    } finally {
      clearTimeout(timer);
    }
  }
}
