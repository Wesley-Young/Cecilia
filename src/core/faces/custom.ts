import type { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const indexFile = 'index.json';

function isSupportedUrl(raw: string): boolean {
  if (raw.startsWith('data:image/')) return true;
  try {
    const parsed = new URL(raw);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Per-account catalog of favorited custom face (sticker) URLs: persists the remote URL list in `index.json`
 * so the picker can display stickers before login finishes. Downloading and caching sticker image files is
 * handled locally by the client shell.
 */
export class CustomFaceIndex {
  private readonly ctx: ChatContext;
  private readonly client: ChatClient;
  private readonly cacheDir: string | null;

  private urls: string[] = [];
  private refreshing: Promise<string[]> | undefined;
  private syncedThisSession = false;

  constructor(ctx: ChatContext, client: ChatClient, cacheDir: string | null) {
    this.ctx = ctx;
    this.client = client;
    this.cacheDir = cacheDir;
  }

  /** Loads the last persisted custom face URL list from disk so cached stickers resolve before login finishes. */
  async loadCached() {
    if (!this.cacheDir) return;
    let raw: string;
    try {
      raw = await readFile(join(this.cacheDir, indexFile), 'utf8');
    } catch {
      return;
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return;
      this.setUrls(parsed.filter((item): item is string => typeof item === 'string' && isSupportedUrl(item)));
    } catch (error) {
      this.ctx.logger.warn('Cannot read cached custom face index', error);
    }
  }

  /** Returns known custom face URLs, syncing from the server once if the local index is empty while online. */
  async list(): Promise<string[]> {
    if (this.urls.length === 0 && !this.syncedThisSession && this.client.loginState.kind === 'online') {
      await this.refresh(false);
    }
    return [...this.urls];
  }

  /** Fetches the latest favorited custom face URLs from the server and persists the updated index. */
  refresh(throwOnError = true): Promise<string[]> {
    this.refreshing ??= this.doRefresh(throwOnError).finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private setUrls(raw: readonly string[]) {
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const url of raw) {
      if (!isSupportedUrl(url) || seen.has(url)) continue;
      seen.add(url);
      unique.push(url);
    }
    this.urls = unique;
  }

  private async doRefresh(throwOnError: boolean): Promise<string[]> {
    if (this.client.loginState.kind !== 'online') {
      if (throwOnError) throw new AppError('precondition_failed', '尚未登录');
      return [...this.urls];
    }
    let remote: string[];
    try {
      remote = await this.client.getCustomFaceUrls();
    } catch (error) {
      this.ctx.logger.warn('Cannot fetch custom face URLs from server', error);
      if (throwOnError) {
        if (error instanceof AppError) throw error;
        throw new AppError('bad_gateway', '获取收藏表情失败');
      }
      return [...this.urls];
    }

    this.setUrls(remote);
    this.syncedThisSession = true;

    if (this.cacheDir) {
      try {
        await mkdir(this.cacheDir, { recursive: true });
        const tmp = join(this.cacheDir, `.${indexFile}.${randomBytes(6).toString('hex')}.tmp`);
        await writeFile(tmp, JSON.stringify(this.urls));
        await rename(tmp, join(this.cacheDir, indexFile));
      } catch (error) {
        this.ctx.logger.warn('Cannot persist custom face index to disk', error);
      }
    }
    this.ctx.emit('faces/custom-updated', undefined);
    return [...this.urls];
  }
}
