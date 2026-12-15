import { serviceToken } from '@fraqjs/kernel';

import type { ChatClient } from '#core/client/service.ts';
import { AppError } from '#core/errors.ts';
import type { QzoneFeedCursor, QzoneFeedPage, QzoneFeedTarget, QzoneStatus } from '#core/model/qzone.ts';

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
}
