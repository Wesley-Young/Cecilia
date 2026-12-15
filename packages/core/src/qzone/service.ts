import { serviceToken } from '@fraqjs/kernel';

import type { ChatClient } from '#core/client/service.ts';
import { AppError } from '#core/errors.ts';
import {
  hasQzoneFeedRef,
  type QzoneCommentPage,
  type QzoneCommentRef,
  type QzoneFeedCursor,
  type QzoneFeedDetail,
  type QzoneFeedPage,
  type QzoneFeedRef,
  type QzoneFeedTarget,
  type QzoneReplyPage,
  type QzoneStatus,
} from '#core/model/qzone.ts';

export class QzoneService {
  static readonly token = serviceToken<QzoneService>('cecilia/QzoneService');
  private readonly client: ChatClient;

  constructor(client: ChatClient) {
    this.client = client;
  }

  status(): QzoneStatus {
    const self = this.client.self;
    return {
      available: self !== undefined,
      selfUin: self?.uin ?? null,
      mode: this.client.isMock ? 'mock' : 'live',
    };
  }

  async getFeeds(target: QzoneFeedTarget, cursor?: QzoneFeedCursor): Promise<QzoneFeedPage> {
    if (!this.client.self) throw new AppError('precondition_failed', '账号尚未登录');
    return this.client.getQzoneFeeds(target, cursor);
  }

  async getFeedDetail(feed: QzoneFeedRef, attachInfo?: string): Promise<QzoneFeedDetail> {
    if (!this.client.self) throw new AppError('precondition_failed', '账号尚未登录');
    if (!hasQzoneFeedRef(feed)) throw new AppError('bad_request', '动态标识无效');
    return this.client.getQzoneFeedDetail(feed, attachInfo);
  }

  async getComments(feed: QzoneFeedRef, attachInfo?: string): Promise<QzoneCommentPage> {
    if (!this.client.self) throw new AppError('precondition_failed', '账号尚未登录');
    if (!hasQzoneFeedRef(feed)) throw new AppError('bad_request', '动态标识无效');
    return this.client.getQzoneComments(feed, attachInfo);
  }

  async getReplies(
    feed: QzoneFeedRef,
    comment: QzoneCommentRef,
    attachInfo?: string,
    commentAttachInfo?: string,
  ): Promise<QzoneReplyPage> {
    if (!this.client.self) throw new AppError('precondition_failed', '账号尚未登录');
    if (!hasQzoneFeedRef(feed)) throw new AppError('bad_request', '动态标识无效');
    if (!comment.id.trim()) throw new AppError('bad_request', '评论标识无效');
    return this.client.getQzoneReplies(feed, comment, attachInfo, commentAttachInfo);
  }
}
