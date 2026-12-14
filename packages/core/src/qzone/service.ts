import { serviceToken } from '@fraqjs/kernel';

import type { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import type { QzoneFeedPage, QzoneStatus } from '#core/model/qzone.ts';
import { QzoneApiError, QzoneHttpClient, qzoneCookieDomain } from './http.ts';
import { getMockQzonePage } from './mock.ts';
import {
  decodeCursor,
  parseEmotionMsgListResponse,
  parseHomeModuleResponse,
  parseHtmlFeedsResponse,
} from './parser.ts';

const defaultFeedCount = 15;
const maxFeedCount = 30;
/** Bounded exponential backoff schedule (ms) for transient Qzone `invalid right` responses. */
const invalidRightBackoffMs = [350, 900, 1800] as const;

export interface QzoneFeedQueryInput {
  cursor?: string | undefined;
  count?: number | undefined;
}

export interface QzoneUserFeedQueryInput extends QzoneFeedQueryInput {
  uin: number;
}

function clampCount(count?: number): number {
  if (!count || !Number.isFinite(count)) return defaultFeedCount;
  return Math.max(1, Math.min(maxFeedCount, Math.floor(count)));
}

function isTransientInvalidRight(error: unknown): boolean {
  return error instanceof QzoneApiError && error.kind === 'upstream' && /\binvalid right\b/i.test(error.message);
}

function jitteredDelay(baseMs: number): number {
  return Math.round(baseMs * (0.85 + Math.random() * 0.3));
}

/**
 * Protocol-side Qzone browsing service living inside the account context.
 * Uses `ChatClient.getWebAuth('qzone.qq.com')` so credentials never leave the account process and HTTP traffic
 * originates from the same IP as the active QQ session (including in remote daemon deployments).
 */
export class QzoneService {
  static readonly token = serviceToken<QzoneService>('cecilia/QzoneService');
  private readonly ctx: ChatContext;
  private readonly client: ChatClient;
  private readonly http: QzoneHttpClient;
  private disposed = false;

  constructor(ctx: ChatContext, client: ChatClient) {
    this.ctx = ctx;
    this.client = client;
    this.http = new QzoneHttpClient(ctx.logger);
  }

  clearCache() {
    this.http.clearTokenCache();
  }

  status(): QzoneStatus {
    const self = this.client.self;
    return {
      available: self !== undefined,
      selfUin: self?.uin ?? null,
      mode: this.client.isMock ? 'mock' : 'live',
    };
  }

  async getFriendFeeds(input: QzoneFeedQueryInput = {}): Promise<QzoneFeedPage> {
    if (!this.client.self) throw new AppError('precondition_failed', '账号尚未登录');
    if (this.client.isMock) {
      return getMockQzonePage({ cursor: input.cursor });
    }
    const count = clampCount(input.count);
    const decoded = decodeCursor(input.cursor);
    const begintime = decoded?.k === 'feeds3' && decoded.b ? decoded.b : undefined;
    const externparam = decoded?.k === 'feeds3' && decoded.e ? decoded.e : undefined;
    const pagenum = decoded?.k === 'feeds3' && decoded.p ? decoded.p : 1;
    const dayspac = decoded?.k === 'feeds3' && decoded.d ? decoded.d : undefined;

    return this.runWithRetry(
      async () => {
        const auth = await this.client.getWebAuth(qzoneCookieDomain);
        const raw = await this.http.fetchFriendFeedsRaw(auth, {
          ...(begintime ? { begintime } : {}),
          ...(externparam ? { externparam } : {}),
          pagenum,
          ...(dayspac ? { dayspac } : {}),
          count,
        });
        return parseHtmlFeedsResponse(raw, 'feeds3', { pagenum, count });
      },
      { retryInvalidRight: true },
    );
  }

  async getUserFeeds(input: QzoneUserFeedQueryInput): Promise<QzoneFeedPage> {
    if (!this.client.self) throw new AppError('precondition_failed', '账号尚未登录');
    if (this.client.isMock) {
      return getMockQzonePage({ targetUin: input.uin, cursor: input.cursor });
    }
    const count = clampCount(input.count);
    const decoded = decodeCursor(input.cursor);

    if (decoded?.k === 'v6') {
      return this.runWithRetry(async () => {
        const auth = await this.client.getWebAuth(qzoneCookieDomain);
        const raw = await this.http.fetchUserShuoshuoRaw(auth, input.uin, { pos: decoded.p, num: count });
        return parseEmotionMsgListResponse(raw, input.uin, { pos: decoded.p, num: count });
      });
    }

    const start = decoded?.k === 'act' ? decoded.s : 0;
    let actPage: QzoneFeedPage | undefined;
    let actError: unknown;
    try {
      actPage = await this.runWithRetry(
        async () => {
          const auth = await this.client.getWebAuth(qzoneCookieDomain);
          const raw = await this.http.fetchUserFeedsHtmlRaw(auth, input.uin, { start, count });
          return parseHtmlFeedsResponse(raw, 'feeds_act', { start, count, targetUin: input.uin });
        },
        { retryInvalidRight: true },
      );
      if (actPage.items.length > 0 || start > 0) return actPage;
      this.ctx.logger.warn(`Qzone feeds_html_act_all returned 0 items for ${input.uin}; trying feeds_html_module`);
    } catch (error) {
      if (error instanceof AppError && error.kind === 'precondition_failed') throw error;
      if (start > 0) throw error;
      actError = error;
      this.ctx.logger.warn(`Qzone feeds_html_act_all failed for ${input.uin}; trying feeds_html_module`, error);
    }

    // For page 1 (`start === 0`), try the official homepage first-screen endpoint (`feeds_html_module`) before degrading.
    let homePage: QzoneFeedPage | undefined;
    try {
      homePage = await this.runWithRetry(
        async () => {
          const auth = await this.client.getWebAuth(qzoneCookieDomain);
          const html = await this.http.fetchUserHomeModuleRaw(auth, input.uin, { count });
          return parseHomeModuleResponse(html, { start: 0, count, targetUin: input.uin });
        },
        { retryInvalidRight: true },
      );
      if (homePage.items.length > 0) return homePage;
      this.ctx.logger.warn(
        `Qzone feeds_html_module returned 0 items for ${input.uin}; falling back to emotion_cgi_msglist_v6`,
      );
    } catch (error) {
      if (error instanceof AppError && error.kind === 'precondition_failed') throw error;
      this.ctx.logger.warn(
        `Qzone feeds_html_module failed for ${input.uin}; falling back to emotion_cgi_msglist_v6`,
        error,
      );
    }

    const fallback = await this.tryEmotionFallback(input.uin, count);
    if (fallback) return fallback;
    if (homePage) return homePage;
    if (actPage) return actPage;
    throw actError ?? new AppError('bad_gateway', '加载 QQ 空间动态失败');
  }

  private async tryEmotionFallback(targetUin: number, count: number): Promise<QzoneFeedPage | undefined> {
    try {
      const page = await this.runWithRetry(async () => {
        const auth = await this.client.getWebAuth(qzoneCookieDomain);
        const raw = await this.http.fetchUserShuoshuoRaw(auth, targetUin, { pos: 0, num: count });
        return parseEmotionMsgListResponse(raw, targetUin, { pos: 0, num: count });
      });
      return { ...page, degraded: true };
    } catch (error) {
      if (error instanceof AppError && error.kind === 'precondition_failed') throw error;
      this.ctx.logger.warn(`Qzone emotion_cgi_msglist_v6 fallback failed for ${targetUin}`, error);
      return undefined;
    }
  }

  private async runWithRetry<T>(task: () => Promise<T>, options?: { retryInvalidRight?: boolean }): Promise<T> {
    let authRetried = false;
    let invalidRightAttempts = 0;

    while (true) {
      try {
        return await task();
      } catch (error) {
        if (error instanceof QzoneApiError && error.kind === 'auth_expired' && !authRetried) {
          authRetried = true;
          this.http.clearTokenCache();
          continue;
        }
        const backoffBase = options?.retryInvalidRight ? invalidRightBackoffMs[invalidRightAttempts] : undefined;
        if (backoffBase !== undefined && isTransientInvalidRight(error) && !this.disposed) {
          invalidRightAttempts += 1;
          const delayMs = jitteredDelay(backoffBase);
          this.ctx.logger.warn(
            `Qzone transient "invalid right" (retry ${invalidRightAttempts}/${invalidRightBackoffMs.length} in ${delayMs}ms)`,
          );
          await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
          if (!this.disposed) continue;
        }
        throw this.toAppError(error);
      }
    }
  }

  private toAppError(error: unknown): AppError {
    if (error instanceof AppError) return error;
    if (error instanceof QzoneApiError) return error.toAppError();
    this.ctx.logger.warn('Unexpected Qzone error', error);
    return new AppError('bad_gateway', '加载 QQ 空间动态失败');
  }

  dispose() {
    this.disposed = true;
    this.http.clearTokenCache();
  }
}
