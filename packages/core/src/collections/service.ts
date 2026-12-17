import { serviceToken } from '@fraqjs/kernel';

import type { ChatClient } from '#core/client/service.ts';
import { AppError } from '#core/errors.ts';
import {
  buildCollectionRawHtml,
  type CollectionContent,
  type CollectionCreateResult,
  type CollectionCustomGroupList,
  type CollectionDeleteResult,
  type CollectionEditResult,
  type CollectionFileDownloadInfo,
  type CollectionFileInfo,
  type CollectionFullItem,
  type CollectionGroupMappingPage,
  type CollectionItem,
  type CollectionListOptions,
  type CollectionPage,
  type CollectionStatus,
  type CollectionUserInfo,
  type CreateTextCollectionInput,
  isEditableCollection,
  type UpdateTextCollectionInput,
} from '#core/model/collection.ts';

export class CollectionService {
  static readonly token = serviceToken<CollectionService>('cecilia/CollectionService');
  private readonly client: ChatClient;

  constructor(client: ChatClient) {
    this.client = client;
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
    if (!text && !title) throw new AppError('bad_request', '标题和内容不能同时为空');
    return this.client.createTextCollection({
      text,
      title,
      customGroupId: input.customGroupId,
      needShareUrl: input.needShareUrl,
    });
  }

  async updateText(input: UpdateTextCollectionInput): Promise<CollectionEditResult> {
    this.ensureOnline();
    const cid = input.cid.trim();
    if (!cid) throw new AppError('bad_request', '收藏标识无效');
    const text = input.text.trim();
    const title = input.title?.trim() ?? '';
    if (!text && !title) throw new AppError('bad_request', '标题和内容不能同时为空');

    const full = await this.detail(cid);
    if (!full?.item) throw new AppError('not_found', '收藏条目不存在或已被删除');
    const existing = full.item;
    if (!isEditableCollection(existing)) {
      throw new AppError('bad_request', '该类型收藏暂不支持编辑');
    }

    const nowMs = Date.now();
    const brief = text || title;
    const customGroupId = input.customGroupId ?? existing.customGroupId;

    let nextItem: CollectionItem;
    let nextContent: CollectionContent;

    if (existing.type === 'text') {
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
    } else {
      const prevSummary = existing.summary?.richMedia;
      const prevContent = full.content?.richMedia;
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
            picList: prevSummary?.picList ?? [],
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
          sections: [
            {
              items: [
                {
                  type: 1,
                  paragraph: { text: text || title, style: null },
                  anchor: null,
                  picInfo: null,
                },
              ],
            },
          ],
          rawData: buildCollectionRawHtml(text || title),
          bizDataList: prevContent?.bizDataList ?? [],
          picList: prevContent?.picList ?? prevSummary?.picList ?? [],
          fileList: prevContent?.fileList ?? [],
        },
      };
    }

    return this.client.editCollectionItem(nextItem, nextContent);
  }

  async deleteItems(cids: string[]): Promise<CollectionDeleteResult> {
    this.ensureOnline();
    const cleaned = [...new Set(cids.map((cid) => cid.trim()).filter(Boolean))];
    if (cleaned.length === 0) throw new AppError('bad_request', '请选择要删除的收藏');
    return this.client.deleteCollectionItems(cleaned);
  }
}
