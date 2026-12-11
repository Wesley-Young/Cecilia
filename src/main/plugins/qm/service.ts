import { type Logger, serviceToken } from '@fraqjs/kernel';

import type { NetworkService } from '#main/plugins/network/service.ts';
import type { QmGroupPreview, QmPreviewData, QmPreviewResult, QmTarget, QmUserPreview } from './schema.ts';

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const qmOrigin = 'https://qm.qq.com';
const maxHtmlBytes = 512 * 1024;
const maxCacheEntries = 200;
const maxConcurrency = 3;
const requestTimeoutMs = 8_000;
const saveDebounceMs = 1_500;
const ttlOkMs = 30 * 60 * 1000;
const ttlNotFoundMs = 10 * 60 * 1000;

export interface QmPreviewOptions {
  cacheFile: string;
  userAgent: string;
}

interface CachedEntry {
  data: QmPreviewData;
  expiresAt: number;
}

interface UrlHints {
  tempId?: string;
  groupCode?: number;
  uin?: number;
}

function targetCacheKey(target: QmTarget): string {
  return target.kind === 'short' ? `short:${target.code}` : `qr:${target.query}`;
}

function targetInitialUrl(target: QmTarget): string {
  return target.kind === 'short'
    ? `${qmOrigin}/q/${encodeURIComponent(target.code)}`
    : `${qmOrigin}/cgi-bin/qm/qr?${target.query}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function parsePositiveInt(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  }
  if (typeof value === 'string' && /^\d{4,15}$/.test(value.trim())) {
    const num = Number(value.trim());
    return Number.isSafeInteger(num) && num > 0 ? num : undefined;
  }
  return undefined;
}

function parseNonNegativeInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const num = Number(value.trim());
    return Number.isSafeInteger(num) && num >= 0 ? num : null;
  }
  return null;
}

function defaultGroupAvatar(groupCode: number): string {
  return `https://p.qlogo.cn/gh/${groupCode}/${groupCode}/100`;
}

function defaultUserAvatar(uin: number): string {
  return `https://q1.qlogo.cn/g?b=qq&nk=${uin}&s=100`;
}

function safeQqAvatarUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      !(
        host === 'qlogo.cn' ||
        host.endsWith('.qlogo.cn') ||
        host === 'gtimg.cn' ||
        host.endsWith('.gtimg.cn') ||
        host === 'qq.com' ||
        host.endsWith('.qq.com')
      )
    ) {
      return null;
    }
    parsed.protocol = 'https:';
    // QQ group share pages emit `https://p.qlogo.cn/gh/<id>/<id>/` (640px ~130 KB); `/100` is a crisp ~4 KB thumbnail.
    if (host === 'p.qlogo.cn' && /^\/gh\/\d+\/\d+\/$/.test(parsed.pathname)) {
      parsed.pathname = `${parsed.pathname}100`;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function decodeBase64Json(raw: string): Record<string, unknown> | null {
  try {
    const normalized = raw.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = Buffer.from(normalized, 'base64').toString('utf8');
    return asRecord(JSON.parse(decoded));
  } catch {
    return null;
  }
}

function isAllowedQqHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'qq.com' || host.endsWith('.qq.com');
}

function collectUrlHints(url: URL, hints: UrlHints) {
  const tempId = url.searchParams.get('tempid') ?? url.searchParams.get('tempId');
  if (tempId) hints.tempId = tempId;

  const directGroup =
    parsePositiveInt(url.searchParams.get('group_code')) ?? parsePositiveInt(url.searchParams.get('groupCode'));
  if (directGroup !== undefined) hints.groupCode = directGroup;

  const directUin = parsePositiveInt(url.searchParams.get('uin'));
  if (directUin !== undefined) hints.uin = directUin;

  const busiRaw = url.searchParams.get('busi_data');
  if (busiRaw) {
    const busi = decodeBase64Json(busiRaw);
    if (busi) {
      const busiGroup = parsePositiveInt(busi.groupCode ?? busi.group_code ?? busi.groupcode);
      if (busiGroup !== undefined) hints.groupCode = busiGroup;
      const busiUin = parsePositiveInt(busi.uin);
      if (busiUin !== undefined) hints.uin = busiUin;
    }
  }
}

function truncateText(text: string, maxLength: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`;
}

function extractGroupNameFromSubtitle(cardInfo: Record<string, unknown> | null): string {
  const subtitle = cardInfo?.subtitle;
  if (!Array.isArray(subtitle)) return '';
  for (const entry of subtitle) {
    const item = asString(asRecord(entry)?.item).trim();
    const match = item.match(/加入(?:QQ)?群聊(.+?)(?:[，,]点击|$)/);
    if (match?.[1]) return match[1].trim();
  }
  return '';
}

/** Parses the Nuxt 3 SSR payload (`__NUXT_DATA__`) embedded in `qun.qq.com/universal-share/share`. */
function parseNuxtPayload(html: string, hints: UrlHints): QmPreviewData | null {
  const match = html.match(/<script[^>]*id=["']__NUXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match?.[1]) return null;

  let items: unknown;
  try {
    items = JSON.parse(match[1]);
  } catch {
    return null;
  }
  if (!Array.isArray(items)) return null;

  let templateData: Record<string, unknown> | null = null;
  for (const item of items) {
    if (typeof item !== 'string' || !item.startsWith('{') || !item.endsWith('}')) continue;
    if (!item.includes('"base_info"') && !item.includes('"card_info"') && !item.includes('"groupinfo"')) continue;
    try {
      const parsed = asRecord(JSON.parse(item));
      if (parsed) {
        templateData = parsed;
        break;
      }
    } catch {
      // Continue scanning other string entries.
    }
  }
  if (!templateData) return null;

  const baseInfo = asRecord(templateData.base_info);
  const cardInfo = asRecord(templateData.card_info);
  const groupInfo = asRecord(baseInfo?.groupinfo) ?? asRecord(templateData.groupinfo);
  const userInfo = asRecord(baseInfo?.userinfo) ?? asRecord(templateData.userinfo);

  const groupCode =
    parsePositiveInt(groupInfo?.groupcode ?? groupInfo?.groupCode ?? groupInfo?.group_code) ?? hints.groupCode;

  const isGroupTemplate = groupInfo !== null || Boolean(hints.tempId?.toLowerCase().includes('group'));

  if (isGroupTemplate && groupCode !== undefined) {
    const name = asString(groupInfo?.name).trim() || extractGroupNameFromSubtitle(cardInfo);
    const memberCount = parseNonNegativeInt(groupInfo?.memberCnt ?? groupInfo?.member_cnt ?? groupInfo?.memberCount);
    const intro = truncateText(
      asString(groupInfo?.intro || groupInfo?.finger_memo || groupInfo?.memo || groupInfo?.summary),
      180,
    );
    const avatarUrl =
      safeQqAvatarUrl(groupInfo?.avatar) ?? safeQqAvatarUrl(cardInfo?.icon) ?? defaultGroupAvatar(groupCode);
    const preview: QmGroupPreview = {
      kind: 'group',
      groupCode,
      name,
      memberCount,
      intro,
      avatarUrl,
    };
    return preview;
  }

  const uin = parsePositiveInt(userInfo?.uin) ?? hints.uin ?? null;
  const nickname =
    asString(userInfo?.nick || userInfo?.nickname || userInfo?.name).trim() || asString(cardInfo?.title).trim();
  const avatarUrl =
    safeQqAvatarUrl(userInfo?.avatar) ??
    safeQqAvatarUrl(cardInfo?.icon) ??
    (uin !== null ? defaultUserAvatar(uin) : null);

  if (uin !== null || nickname) {
    const preview: QmUserPreview = {
      kind: 'user',
      uin,
      nickname,
      avatarUrl,
    };
    return preview;
  }

  return null;
}

async function readTextLimited(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    return text.length > limit ? text.slice(0, limit) : text;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < limit) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = limit - total;
      chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value);
      total += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const merged = new Uint8Array(Math.min(total, limit));
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

function isValidPreviewData(raw: unknown): raw is QmPreviewData {
  const record = asRecord(raw);
  if (!record) return false;
  if (record.kind === 'group') {
    return (
      typeof record.groupCode === 'number' &&
      Number.isSafeInteger(record.groupCode) &&
      record.groupCode > 0 &&
      typeof record.name === 'string' &&
      (record.memberCount === null || typeof record.memberCount === 'number') &&
      typeof record.intro === 'string' &&
      (record.avatarUrl === null || typeof record.avatarUrl === 'string')
    );
  }
  if (record.kind === 'user') {
    return (
      (record.uin === null || (typeof record.uin === 'number' && Number.isSafeInteger(record.uin))) &&
      typeof record.nickname === 'string' &&
      (record.avatarUrl === null || typeof record.avatarUrl === 'string')
    );
  }
  return false;
}

/**
 * Resolves `qm.qq.com` share links in the main process into structured group/user metadata, keeping an on-disk cache
 * and enforcing strict redirect-host allowlisting to prevent SSRF.
 */
export class QmPreviewService {
  static readonly token = serviceToken<QmPreviewService>('cecilia:qm-preview');

  private readonly cacheFile: string;
  private readonly userAgent: string;
  private readonly network: NetworkService;
  private readonly logger: Logger;
  private readonly cache: Map<string, CachedEntry>;
  private readonly notFoundCache = new Map<string, number>();
  private readonly inflight = new Map<string, Promise<QmPreviewResult>>();
  private readonly abortController = new AbortController();
  private activeRequests = 0;
  private readonly waitQueue: (() => void)[] = [];
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingSave: Promise<void> = Promise.resolve();

  constructor(options: QmPreviewOptions, network: NetworkService, logger: Logger, cache: Map<string, CachedEntry>) {
    this.cacheFile = options.cacheFile;
    this.userAgent = options.userAgent;
    this.network = network;
    this.logger = logger;
    this.cache = cache;
  }

  static async create(options: QmPreviewOptions, network: NetworkService, logger: Logger): Promise<QmPreviewService> {
    const cache = await loadCache(options.cacheFile, logger);
    return new QmPreviewService(options, network, logger, cache);
  }

  preview(target: QmTarget): Promise<QmPreviewResult> {
    const key = targetCacheKey(target);
    const now = Date.now();

    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > now) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return Promise.resolve({ status: 'ok', data: cached.data });
    }

    const notFoundUntil = this.notFoundCache.get(key);
    if (notFoundUntil !== undefined && notFoundUntil > now) {
      return Promise.resolve({ status: 'not-found' });
    }

    const existing = this.inflight.get(key);
    if (existing) return existing;

    const task = this.resolveTarget(target, key).finally(() => {
      if (this.inflight.get(key) === task) this.inflight.delete(key);
    });
    this.inflight.set(key, task);
    return task;
  }

  private async resolveTarget(target: QmTarget, key: string): Promise<QmPreviewResult> {
    if (this.abortController.signal.aborted) return { status: 'error' };
    await this.acquireSlot();
    try {
      const hints: UrlHints = {};
      const initialUrl = new URL(targetInitialUrl(target));
      collectUrlHints(initialUrl, hints);

      const signal = AbortSignal.any([this.abortController.signal, AbortSignal.timeout(requestTimeoutMs)]);
      const headers = {
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'User-Agent': this.userAgent,
      };

      // Electron's `session.fetch` follows browser Fetch semantics where `redirect: 'manual'` yields an opaque
      // redirect (`status: 0`, empty headers), so follow redirects and validate the landed `response.url` instead.
      const response = await this.network.fetch(initialUrl.href, {
        headers,
        redirect: 'follow',
        signal,
      });

      if (response.url) {
        let finalUrl: URL;
        try {
          finalUrl = new URL(response.url);
        } catch {
          await response.body?.cancel().catch(() => undefined);
          return { status: 'error' };
        }
        if (finalUrl.protocol !== 'https:' || !isAllowedQqHost(finalUrl.hostname)) {
          await response.body?.cancel().catch(() => undefined);
          return { status: 'error' };
        }
        collectUrlHints(finalUrl, hints);
      }

      if (response.status === 404 || response.status === 410) {
        await response.body?.cancel().catch(() => undefined);
        return this.markNotFound(key);
      }

      let parsed: QmPreviewData | null = null;
      if (response.ok) {
        const html = await readTextLimited(response, maxHtmlBytes);
        parsed = parseNuxtPayload(html, hints);
      } else {
        await response.body?.cancel().catch(() => undefined);
      }

      // Fall back to the group code extracted from redirect query parameters if SSR parsing fails.
      if (!parsed && hints.groupCode !== undefined) {
        parsed = {
          kind: 'group',
          groupCode: hints.groupCode,
          name: '',
          memberCount: null,
          intro: '',
          avatarUrl: defaultGroupAvatar(hints.groupCode),
        };
      }

      if (!parsed) {
        this.logger.warn(`QQ share preview failed to parse (${key}, status=${response.status})`);
        return { status: 'error' };
      }

      this.putCache(key, { data: parsed, expiresAt: Date.now() + ttlOkMs });
      return { status: 'ok', data: parsed };
    } catch (error) {
      this.logger.warn(`QQ share preview request failed (${key})`, error);
      return { status: 'error' };
    } finally {
      this.releaseSlot();
    }
  }

  private markNotFound(key: string): QmPreviewResult {
    this.notFoundCache.set(key, Date.now() + ttlNotFoundMs);
    if (this.notFoundCache.size > maxCacheEntries) {
      const oldest = this.notFoundCache.keys().next().value;
      if (oldest !== undefined) this.notFoundCache.delete(oldest);
    }
    return { status: 'not-found' };
  }

  private putCache(key: string, entry: CachedEntry) {
    this.cache.delete(key);
    this.cache.set(key, entry);
    while (this.cache.size > maxCacheEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    this.scheduleSave();
  }

  private scheduleSave() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.flushCache();
    }, saveDebounceMs);
  }

  private flushCache() {
    const snapshot = [...this.cache.entries()];
    this.pendingSave = this.pendingSave.then(async () => {
      try {
        await mkdir(dirname(this.cacheFile), { recursive: true });
        await writeFile(this.cacheFile, `${JSON.stringify({ entries: snapshot })}\n`, 'utf8');
      } catch (error) {
        this.logger.warn('Failed to persist QQ share preview cache', error);
      }
    });
  }

  private async acquireSlot(): Promise<void> {
    if (this.activeRequests < maxConcurrency) {
      this.activeRequests += 1;
      return;
    }
    await new Promise<void>((resolve) => this.waitQueue.push(resolve));
    this.activeRequests += 1;
  }

  private releaseSlot() {
    this.activeRequests -= 1;
    const next = this.waitQueue.shift();
    if (next) next();
  }

  /** Clears cached QQ share link previews from memory and disk. */
  async clearCache(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
    this.cache.clear();
    this.notFoundCache.clear();
    this.pendingSave = this.pendingSave.then(async () => {
      await rm(this.cacheFile, { force: true }).catch(() => undefined);
    });
    await this.pendingSave;
  }

  dispose() {
    this.abortController.abort();
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
    for (const wake of this.waitQueue.splice(0)) wake();
    this.inflight.clear();
  }
}

async function loadCache(file: string, logger: Logger): Promise<Map<string, CachedEntry>> {
  const result = new Map<string, CachedEntry>();
  try {
    const text = await readFile(file, 'utf8');
    const parsed = asRecord(JSON.parse(text));
    const entries = parsed?.entries;
    if (!Array.isArray(entries)) return result;
    for (const item of entries) {
      if (!Array.isArray(item) || item.length !== 2) continue;
      const [key, entry] = item;
      const record = asRecord(entry);
      if (typeof key !== 'string' || !record || typeof record.expiresAt !== 'number') continue;
      if (!isValidPreviewData(record.data)) continue;
      result.set(key, { data: record.data, expiresAt: record.expiresAt });
      if (result.size >= maxCacheEntries) break;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('Failed to load QQ share preview cache; starting empty', error);
    }
  }
  return result;
}
