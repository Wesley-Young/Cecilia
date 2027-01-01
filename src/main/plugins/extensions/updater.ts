import { AppError } from '@acidify/cecilia-core/errors';
import {
  type ExtensionManifest,
  type ExternalPluginUpdateConfig,
  type GitHubPluginPreview,
  type GitHubPluginReleaseAsset,
  maxPluginZipFileBytes,
  type PluginUpdateItemState,
  type PluginUpdatesState,
  parseGitHubPluginInput,
  pluginApiVersion,
  sameExternalUpdateConfig,
} from '@acidify/cecilia-core/model/extension';
import { compareSemVer, parseSemVer, parseVersionTag, satisfiesMinVersion } from '@acidify/cecilia-core/model/semver';
import type { Logger } from '@fraqjs/kernel';
import { z } from 'zod';

import type { NetworkService } from '#main/plugins/network/service.ts';
import type { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { normalizeSafeUpdateUrl } from './external.ts';

import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

const initialAutoCheckDelayMs = 35_000;
const periodicCheckIntervalMs = 60 * 60 * 1000;
const checkCooldownMs = 60 * 60 * 1000;
const defaultRateLimitCooldownMs = 15 * 60 * 1000;
const maxCheckConcurrency = 4;
const maxRedirects = 5;
const metadataRequestTimeoutMs = 15_000;
const downloadRequestTimeoutMs = 120_000;
const maxMetadataBytes = 512 * 1024;
const maxSha256FileBytes = 4 * 1024;
const maxChangelogChars = 16_000;
const progressEmitIntervalMs = 100;

const sha256HexPattern = /^[0-9a-f]{64}$/i;
const githubDigestPattern = /^sha256:([0-9a-f]{64})$/i;
const sha256SumLinePattern = /^([0-9a-f]{64})(?:\s|$)/i;

export interface UpdatablePluginTarget {
  id: string;
  version: string;
  update: ExternalPluginUpdateConfig;
}

export interface ResolvedReleaseMetadata {
  version: string;
  downloadUrl: string;
  sha256?: string;
  sha256Url?: string;
  changelog?: string;
  releaseUrl?: string;
  assetSize?: number;
  apiVersion?: number;
  minCeciliaVersion?: string;
}

interface PersistedPluginUpdateCacheEntry {
  sourceKey: string;
  etag?: string;
  lastTag?: string;
  lastCheckedAt: number;
  cooldownUntil?: number;
  release?: ResolvedReleaseMetadata;
}

interface PersistedUpdateCache {
  lastCheckedAt: number | null;
  plugins: Record<string, PersistedPluginUpdateCacheEntry>;
}

export interface DownloadedPluginUpdate {
  bytes: Uint8Array;
  release: ResolvedReleaseMetadata;
}

export interface PluginUpdaterOptions {
  cacheFile: string;
  appVersion: string;
  userAgent: string;
  mock: boolean;
  getTargets: () => readonly UpdatablePluginTarget[];
}

const jsonFeedSchema = z.object({
  version: z.string().trim().min(1, '更新描述缺少 version').max(32, 'version 过长'),
  downloadUrl: z.string().trim().min(1, '更新描述缺少 downloadUrl').max(2048),
  sha256: z.string().trim().regex(sha256HexPattern, 'sha256 格式无效').optional(),
  changelog: z.string().max(maxChangelogChars).optional(),
  releaseUrl: z.string().trim().max(2048).optional(),
  apiVersion: z.number().int().positive().optional(),
  minCeciliaVersion: z.string().trim().max(32).optional(),
});

const githubAssetSchema = z.object({
  name: z.string(),
  browser_download_url: z.string(),
  size: z.number().nonnegative().optional(),
  digest: z.string().nullable().optional(),
});

const githubReleaseSchema = z.object({
  tag_name: z.string(),
  name: z.string().nullable().optional(),
  draft: z.boolean().optional(),
  prerelease: z.boolean().optional(),
  published_at: z.string().nullable().optional(),
  body: z.string().nullable().optional(),
  html_url: z.string().optional(),
  assets: z.array(githubAssetSchema).default([]),
});

const githubRepoSchema = z.object({
  full_name: z.string().optional(),
  description: z.string().nullable().optional(),
  stargazers_count: z.number().nonnegative().optional(),
  html_url: z.string().optional(),
});

type GitHubReleasePayload = z.output<typeof githubReleaseSchema>;
type GitHubAssetPayload = z.output<typeof githubAssetSchema>;

class UpdateCheckError extends Error {
  readonly cooldownUntil?: number;

  constructor(message: string, cooldownUntil?: number) {
    super(message);
    this.name = 'UpdateCheckError';
    if (cooldownUntil !== undefined) this.cooldownUntil = cooldownUntil;
  }
}

function sourceKeyOf(update: ExternalPluginUpdateConfig): string {
  if (update.provider === 'github-release') {
    return `github:${update.repo}|${update.assetPattern ?? ''}|${Boolean(update.includePrerelease)}`;
  }
  return `json:${update.url}`;
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (error instanceof DOMException && error.name === 'AbortError') return true;
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) return true;
  return false;
}

function formatNetworkError(error: unknown, stage: 'check' | 'download'): string {
  if (error instanceof UpdateCheckError || error instanceof AppError) return error.message;
  const raw = error instanceof Error ? error.message : String(error);
  const lower = raw.toLowerCase();
  if (lower.includes('rate limit') || lower.includes('429')) {
    return '请求频率受限，请稍后再试';
  }
  if (
    lower.includes('err_proxy') ||
    lower.includes('err_tunnel') ||
    lower.includes('err_socks') ||
    lower.includes('proxy')
  ) {
    return '无法连接代理服务器';
  }
  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('err_timed_out') ||
    lower.includes('dns') ||
    lower.includes('enotfound') ||
    lower.includes('econnrefused') ||
    lower.includes('err_name_not_resolved') ||
    lower.includes('err_connection') ||
    lower.includes('err_internet_disconnected') ||
    lower.includes('network') ||
    lower.includes('tls') ||
    lower.includes('ssl') ||
    lower.includes('certificate')
  ) {
    return '网络连接失败，请检查网络或代理';
  }
  return stage === 'check' ? '检查更新失败，请稍后重试' : '下载更新包失败，请稍后重试';
}

function matchFilenameGlob(filename: string, pattern: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`).test(filename);
}

function selectGitHubReleaseAsset(
  pluginId: string,
  assets: readonly GitHubAssetPayload[],
  assetPattern?: string,
): { asset: GitHubAssetPayload; sha256?: string; sha256Url?: string } {
  let matched: GitHubAssetPayload[];
  if (assetPattern) {
    matched = assets.filter((asset) => matchFilenameGlob(asset.name, assetPattern));
    if (matched.length === 0) {
      throw new UpdateCheckError(`最新发布中未找到匹配「${assetPattern}」的附件`);
    }
    if (matched.length > 1) {
      throw new UpdateCheckError(`最新发布中有多个附件匹配「${assetPattern}」`);
    }
  } else {
    const idMatches = assets.filter(
      (asset) => asset.name === `${pluginId}.zip` || matchFilenameGlob(asset.name, `${pluginId}-*.zip`),
    );
    if (idMatches.length === 1) {
      matched = idMatches;
    } else if (idMatches.length > 1) {
      throw new UpdateCheckError('最新发布包含多个同名 ZIP 附件，请在 manifest.json 中指定 assetPattern');
    } else {
      const zips = assets.filter((asset) => asset.name.toLowerCase().endsWith('.zip'));
      if (zips.length === 0) {
        throw new UpdateCheckError('最新发布中未包含 .zip 插件压缩包');
      }
      if (zips.length > 1) {
        throw new UpdateCheckError('最新发布包含多个 .zip 附件，请在 manifest.json 中指定 assetPattern');
      }
      matched = zips;
    }
  }

  const chosen = matched[0];
  if (!chosen) {
    throw new UpdateCheckError('未找到可下载的插件压缩包');
  }
  const digestMatch = chosen.digest ? githubDigestPattern.exec(chosen.digest.trim()) : null;
  const sha256 = digestMatch?.[1]?.toLowerCase();
  const shaSidecar = !sha256 ? assets.find((item) => item.name === `${chosen.name}.sha256`) : undefined;
  const sha256Url = shaSidecar ? (normalizeSafeUpdateUrl(shaSidecar.browser_download_url) ?? undefined) : undefined;
  return {
    asset: chosen,
    ...(sha256 ? { sha256 } : {}),
    ...(sha256Url ? { sha256Url } : {}),
  };
}

function parseRateLimitCooldown(headers: Headers): number {
  const retryAfter = headers.get('retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Date.now() + Math.min(seconds * 1000, 60 * 60 * 1000);
    }
  }
  const reset = headers.get('x-ratelimit-reset');
  if (reset) {
    const epochSec = Number(reset);
    if (Number.isFinite(epochSec) && epochSec * 1000 > Date.now()) {
      return Math.min(epochSec * 1000 + 5_000, Date.now() + 60 * 60 * 1000);
    }
  }
  return Date.now() + defaultRateLimitCooldownMs;
}

function normalizeChangelog(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxChangelogChars ? `${trimmed.slice(0, maxChangelogChars)}…` : trimmed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Coordinates declarative update checks (GitHub Releases & static JSON feeds), ETag/cooldown caching,
 * secure HTTPS-only downloads with SHA-256 verification, and background scheduling for external plugins.
 */
export class PluginUpdater {
  private readonly options: PluginUpdaterOptions;
  private readonly network: NetworkService;
  private readonly prefs: ShellPrefsStore;
  private readonly logger: Logger;
  private readonly abortController = new AbortController();
  private readonly listeners = new Set<(state: PluginUpdatesState | null) => void>();
  private readonly activeDownloads = new Map<string, AbortController>();
  private readonly itemStates = new Map<string, PluginUpdateItemState>();
  private cache: PersistedUpdateCache;
  private checkingAll = false;
  private lastAutoCheck: boolean;
  private initialTimer: ReturnType<typeof setTimeout> | undefined;
  private periodicTimer: ReturnType<typeof setInterval> | undefined;
  private offPrefs: (() => void) | undefined;
  private writeQueue: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(
    options: PluginUpdaterOptions,
    network: NetworkService,
    prefs: ShellPrefsStore,
    logger: Logger,
    initialCache: PersistedUpdateCache,
  ) {
    this.options = options;
    this.network = network;
    this.prefs = prefs;
    this.logger = logger;
    this.cache = initialCache;
    this.lastAutoCheck = prefs.get().autoCheckUpdates;
    this.reconcileTargets(false);
  }

  static async create(
    options: PluginUpdaterOptions,
    network: NetworkService,
    prefs: ShellPrefsStore,
    logger: Logger,
  ): Promise<PluginUpdater> {
    const cache = await PluginUpdater.loadCache(options.cacheFile, logger);
    return new PluginUpdater(options, network, prefs, logger, cache);
  }

  private static async loadCache(file: string, logger: Logger): Promise<PersistedUpdateCache> {
    try {
      const raw = await readFile(file, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) return { lastCheckedAt: null, plugins: {} };
      const lastCheckedAt =
        typeof parsed.lastCheckedAt === 'number' && Number.isFinite(parsed.lastCheckedAt) ? parsed.lastCheckedAt : null;
      const plugins: Record<string, PersistedPluginUpdateCacheEntry> = {};
      if (isRecord(parsed.plugins)) {
        for (const [id, entry] of Object.entries(parsed.plugins)) {
          if (!isRecord(entry) || typeof entry.sourceKey !== 'string' || typeof entry.lastCheckedAt !== 'number') {
            continue;
          }
          const normalizedRelease = isRecord(entry.release)
            ? PluginUpdater.parseCachedRelease(entry.release)
            : undefined;
          plugins[id] = {
            sourceKey: entry.sourceKey,
            lastCheckedAt: entry.lastCheckedAt,
            ...(typeof entry.etag === 'string' && entry.etag ? { etag: entry.etag } : {}),
            ...(typeof entry.lastTag === 'string' && entry.lastTag ? { lastTag: entry.lastTag } : {}),
            ...(typeof entry.cooldownUntil === 'number' && Number.isFinite(entry.cooldownUntil)
              ? { cooldownUntil: entry.cooldownUntil }
              : {}),
            ...(normalizedRelease ? { release: normalizedRelease } : {}),
          };
        }
      }
      return { lastCheckedAt, plugins };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        logger.warn(`Failed to read plugin update cache ${file}`, error);
      }
      return { lastCheckedAt: null, plugins: {} };
    }
  }

  private static parseCachedRelease(raw: Record<string, unknown>): ResolvedReleaseMetadata | undefined {
    if (typeof raw.version !== 'string' || typeof raw.downloadUrl !== 'string') return undefined;
    const downloadUrl = normalizeSafeUpdateUrl(raw.downloadUrl);
    if (!downloadUrl) return undefined;
    const releaseUrl =
      typeof raw.releaseUrl === 'string' ? (normalizeSafeUpdateUrl(raw.releaseUrl) ?? undefined) : undefined;
    const sha256Url =
      typeof raw.sha256Url === 'string' ? (normalizeSafeUpdateUrl(raw.sha256Url) ?? undefined) : undefined;
    return {
      version: raw.version,
      downloadUrl,
      ...(typeof raw.sha256 === 'string' && sha256HexPattern.test(raw.sha256)
        ? { sha256: raw.sha256.toLowerCase() }
        : {}),
      ...(sha256Url ? { sha256Url } : {}),
      ...(typeof raw.changelog === 'string' ? { changelog: raw.changelog } : {}),
      ...(releaseUrl ? { releaseUrl } : {}),
      ...(typeof raw.assetSize === 'number' && Number.isFinite(raw.assetSize) ? { assetSize: raw.assetSize } : {}),
      ...(typeof raw.apiVersion === 'number' && Number.isInteger(raw.apiVersion) ? { apiVersion: raw.apiVersion } : {}),
      ...(typeof raw.minCeciliaVersion === 'string' ? { minCeciliaVersion: raw.minCeciliaVersion } : {}),
    };
  }

  start() {
    if (this.disposed) return;
    this.offPrefs = this.prefs.onChange((next) => {
      if (next.autoCheckUpdates === this.lastAutoCheck) return;
      this.lastAutoCheck = next.autoCheckUpdates;
      if (!this.options.mock) {
        if (next.autoCheckUpdates) this.scheduleAutoChecks();
        else this.clearTimers();
      }
    });
    if (!this.options.mock && this.lastAutoCheck) {
      this.scheduleAutoChecks();
    }
  }

  getState(): PluginUpdatesState {
    const items: Record<string, PluginUpdateItemState> = {};
    for (const [id, state] of this.itemStates) {
      items[id] = { ...state };
    }
    return {
      checking: this.checkingAll,
      lastCheckedAt: this.cache.lastCheckedAt,
      items,
    };
  }

  onStateChange(listener: (state: PluginUpdatesState | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Reconciles cached and live update entries whenever installed external plugins change. */
  reconcileTargets(emit = true) {
    const targets = this.options.getTargets();
    const targetMap = new Map(targets.map((target) => [target.id, target]));
    let cacheDirty = false;
    let stateChanged = false;

    for (const id of [...this.itemStates.keys()]) {
      if (!targetMap.has(id)) {
        this.activeDownloads.get(id)?.abort();
        this.activeDownloads.delete(id);
        this.itemStates.delete(id);
        stateChanged = true;
      }
    }
    for (const id of Object.keys(this.cache.plugins)) {
      if (!targetMap.has(id)) {
        delete this.cache.plugins[id];
        cacheDirty = true;
      }
    }

    for (const target of targets) {
      const key = sourceKeyOf(target.update);
      const cached = this.cache.plugins[target.id];
      if (cached && cached.sourceKey !== key) {
        delete this.cache.plugins[target.id];
        cacheDirty = true;
      }
      const activeCached = this.cache.plugins[target.id];
      const existing = this.itemStates.get(target.id);
      if (existing?.kind === 'checking' || existing?.kind === 'downloading') continue;

      const derived = this.deriveStateFromCache(target, activeCached);
      if (!existing || !this.sameItemState(existing, derived)) {
        this.itemStates.set(target.id, derived);
        stateChanged = true;
      }
    }

    if (cacheDirty) void this.persistCache();
    if (emit && stateChanged) this.emitState();
  }

  /** Marks a plugin as freshly updated after a successful install/confirm transition. */
  markUpdated(id: string) {
    const now = Date.now();
    const target = this.options.getTargets().find((item) => item.id === id);
    if (!target) {
      this.reconcileTargets(true);
      return;
    }
    const existingCache = this.cache.plugins[id];
    const key = sourceKeyOf(target.update);
    this.cache.plugins[id] = {
      sourceKey: key,
      lastCheckedAt: now,
      ...(existingCache?.sourceKey === key && existingCache.etag ? { etag: existingCache.etag } : {}),
      ...(existingCache?.sourceKey === key && existingCache.lastTag ? { lastTag: existingCache.lastTag } : {}),
    };
    this.itemStates.set(id, { kind: 'up-to-date', lastCheckedAt: now });
    void this.persistCache();
    this.emitState();
  }

  /** Restores an item's state back to `available` (for example after cancelling or opening a confirmation preview). */
  restoreAvailableState(id: string) {
    const target = this.options.getTargets().find((item) => item.id === id);
    if (!target) {
      this.reconcileTargets(true);
      return;
    }
    const derived = this.deriveStateFromCache(target, this.cache.plugins[id]);
    this.itemStates.set(id, derived);
    this.emitState();
  }

  /** Returns the cached resolved release for a plugin if currently newer than the installed version. */
  getAvailableRelease(id: string): ResolvedReleaseMetadata | undefined {
    const target = this.options.getTargets().find((item) => item.id === id);
    if (!target) return undefined;
    const cached = this.cache.plugins[id];
    if (!cached?.release || cached.sourceKey !== sourceKeyOf(target.update)) return undefined;
    const state = this.evaluateRelease(target, cached.release, cached.lastCheckedAt);
    return state.kind === 'available' ? cached.release : undefined;
  }

  async checkUpdates(options?: { id?: string; silent?: boolean }): Promise<PluginUpdatesState> {
    if (this.disposed) return this.getState();
    this.reconcileTargets(false);

    const silent = options?.silent ?? false;
    const allTargets = this.options.getTargets();
    const targets = options?.id ? allTargets.filter((item) => item.id === options.id) : [...allTargets];
    if (targets.length === 0) {
      if (!silent) this.emitState();
      return this.getState();
    }

    const isFullCheck = !options?.id;
    if (isFullCheck) {
      if (this.checkingAll) return this.getState();
      this.checkingAll = true;
      if (!silent) this.emitState();
    }

    try {
      const queue = [...targets];
      const workerCount = Math.min(maxCheckConcurrency, queue.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (queue.length > 0 && !this.disposed) {
            const target = queue.shift();
            if (!target) break;
            await this.checkSingleTarget(target, silent);
          }
        }),
      );
      if (!this.disposed && isFullCheck) {
        this.cache.lastCheckedAt = Date.now();
        await this.persistCache();
      }
    } finally {
      if (isFullCheck) this.checkingAll = false;
      if (!this.disposed) this.emitState();
    }
    return this.getState();
  }

  /** Downloads and integrity-verifies the pending release archive for one plugin. */
  async downloadRelease(id: string): Promise<DownloadedPluginUpdate> {
    if (this.disposed) throw new AppError('precondition_failed', '插件更新服务已停止');
    if (this.activeDownloads.has(id)) {
      throw new AppError('conflict', '该插件正在下载更新');
    }

    let release = this.getAvailableRelease(id);
    if (!release) {
      await this.checkUpdates({ id, silent: false });
      release = this.getAvailableRelease(id);
    }
    if (!release) {
      const itemState = this.itemStates.get(id);
      if (itemState?.kind === 'incompatible') {
        throw new AppError('precondition_failed', itemState.reason);
      }
      if (itemState?.kind === 'error') {
        throw new AppError('bad_gateway', itemState.message);
      }
      throw new AppError('not_found', '当前插件已是最新版本');
    }

    const controller = new AbortController();
    this.activeDownloads.set(id, controller);
    const signal = AbortSignal.any([
      this.abortController.signal,
      controller.signal,
      AbortSignal.timeout(downloadRequestTimeoutMs),
    ]);

    this.itemStates.set(id, {
      kind: 'downloading',
      latestVersion: release.version,
      progress: 0,
      stage: 'downloading',
    });
    this.emitState();

    try {
      let lastPercent = 0;
      let lastEmitAt = Date.now();

      const { response } = await this.fetchWithSafeRedirects(
        release.downloadUrl,
        {
          method: 'GET',
          headers: { 'User-Agent': this.options.userAgent },
          signal,
        },
        signal,
      );
      if (!response.ok) {
        throw new AppError('bad_gateway', `下载更新包失败（HTTP ${response.status}）`);
      }

      const { bytes, sha256: actualSha256 } = await this.readBytesWithLimit(response, maxPluginZipFileBytes, {
        hashSha256: true,
        expectedSize: release.assetSize,
        onProgress: (percent) => {
          if (this.disposed || controller.signal.aborted) return;
          const now = Date.now();
          if (percent === lastPercent) return;
          if (percent !== 100 && percent - lastPercent < 2 && now - lastEmitAt < progressEmitIntervalMs) return;
          lastPercent = percent;
          lastEmitAt = now;
          this.itemStates.set(id, {
            kind: 'downloading',
            latestVersion: release.version,
            progress: percent,
            stage: 'downloading',
          });
          this.emitState();
        },
      });

      this.itemStates.set(id, {
        kind: 'downloading',
        latestVersion: release.version,
        progress: 100,
        stage: 'verifying',
      });
      this.emitState();

      let expectedSha256 = release.sha256;
      if (!expectedSha256 && release.sha256Url) {
        expectedSha256 = await this.fetchSha256Sidecar(release.sha256Url, signal);
      }
      if (expectedSha256 && actualSha256 !== expectedSha256.toLowerCase()) {
        throw new AppError('bad_request', '更新包完整性校验（SHA-256）失败，已中止安装');
      }

      return { bytes, release };
    } catch (error) {
      if (this.disposed) throw error;
      if (controller.signal.aborted) {
        this.restoreAvailableState(id);
        throw new AppError('bad_request', '已取消更新下载');
      }
      const message = formatNetworkError(error, 'download');
      this.logger.warn(`Failed to download update for plugin "${id}"`, error);
      this.itemStates.set(id, {
        kind: 'error',
        stage: 'download',
        message,
        latestVersion: release.version,
        checkedAt: Date.now(),
      });
      this.emitState();
      throw error instanceof AppError ? error : new AppError('bad_gateway', message);
    } finally {
      if (this.activeDownloads.get(id) === controller) {
        this.activeDownloads.delete(id);
      }
    }
  }

  /** Records an apply/verification failure against the plugin's update state so the row displays it inline. */
  recordApplyError(id: string, message: string, latestVersion?: string) {
    if (this.disposed) return;
    this.itemStates.set(id, {
      kind: 'error',
      stage: 'apply',
      message,
      ...(latestVersion ? { latestVersion } : {}),
      checkedAt: Date.now(),
    });
    this.emitState();
  }

  /** Aborts an in-progress update download for one plugin. */
  cancelDownload(id: string): PluginUpdatesState {
    const controller = this.activeDownloads.get(id);
    if (controller) {
      controller.abort();
      this.activeDownloads.delete(id);
      this.restoreAvailableState(id);
    }
    return this.getState();
  }

  /**
   * Inspects a public GitHub repository's release metadata and `.zip` assets so the user can review before downloading.
   */
  async inspectGitHubRepo(
    input: { repo: string; tag?: string; includePrerelease?: boolean },
    externalSignal?: AbortSignal,
  ): Promise<Omit<GitHubPluginPreview, 'installedPlugin'>> {
    const parsedInput = parseGitHubPluginInput(input.repo);
    if (!parsedInput) {
      throw new AppError('bad_request', '请输入有效的 GitHub 仓库（例如 owner/repo 或仓库链接）');
    }
    const requestedRepo = parsedInput.repo;
    const requestedTag = input.tag?.trim() || parsedInput.tag;
    const includePrerelease = input.includePrerelease === true;

    const signal = AbortSignal.any([
      this.abortController.signal,
      AbortSignal.timeout(metadataRequestTimeoutMs),
      ...(externalSignal ? [externalSignal] : []),
    ]);

    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': this.options.userAgent,
      'X-GitHub-Api-Version': '2022-11-28',
    };

    const releaseEndpoint = requestedTag
      ? `https://api.github.com/repos/${requestedRepo}/releases/tags/${encodeURIComponent(requestedTag)}`
      : includePrerelease
        ? `https://api.github.com/repos/${requestedRepo}/releases?per_page=10`
        : `https://api.github.com/repos/${requestedRepo}/releases/latest`;
    const repoEndpoint = `https://api.github.com/repos/${requestedRepo}`;

    try {
      const [releaseOutcome, repoOutcome] = await Promise.all([
        this.fetchWithSafeRedirects(releaseEndpoint, { method: 'GET', headers, signal }, signal),
        this.fetchWithSafeRedirects(repoEndpoint, { method: 'GET', headers, signal }, signal).catch(() => null),
      ]);

      let repoMeta: z.output<typeof githubRepoSchema> | undefined;
      if (repoOutcome?.response.ok) {
        try {
          const { bytes } = await this.readBytesWithLimit(repoOutcome.response, maxMetadataBytes);
          const parsedRepo = githubRepoSchema.safeParse(JSON.parse(Buffer.from(bytes).toString('utf8')));
          if (parsedRepo.success) repoMeta = parsedRepo.data;
        } catch {
          // Best-effort metadata; ignore parse errors.
        }
      } else {
        await repoOutcome?.response.body?.cancel().catch(() => undefined);
      }

      const releaseRes = releaseOutcome.response;
      if (
        releaseRes.status === 429 ||
        (releaseRes.status === 403 && releaseRes.headers.get('x-ratelimit-remaining') === '0')
      ) {
        throw new AppError('bad_gateway', 'GitHub API 请求频率受限，请稍后重试或在浏览器打开仓库下载 ZIP');
      }
      if (releaseRes.status === 404) {
        if (repoOutcome?.response.status === 404) {
          throw new AppError('not_found', `未找到公开仓库「${requestedRepo}」，请检查名称或确认仓库已公开`);
        }
        if (requestedTag) {
          throw new AppError('not_found', `未找到标签「${requestedTag}」对应的 Release`);
        }
        throw new AppError(
          'not_found',
          includePrerelease ? '该仓库尚未发布任何 Release' : '该仓库尚未发布正式 Release（可勾选包含预发布重试）',
        );
      }
      if (!releaseRes.ok) {
        throw new AppError('bad_gateway', `获取 GitHub Release 失败（HTTP ${releaseRes.status}）`);
      }

      const { bytes } = await this.readBytesWithLimit(releaseRes, maxMetadataBytes);
      let rawJson: unknown;
      try {
        rawJson = JSON.parse(Buffer.from(bytes).toString('utf8'));
      } catch {
        throw new AppError('bad_gateway', 'GitHub 返回的数据格式无效');
      }

      let selected: GitHubReleasePayload | undefined;
      if (!requestedTag && includePrerelease) {
        const list = z.array(githubReleaseSchema).safeParse(rawJson);
        if (!list.success) throw new AppError('bad_gateway', 'GitHub Release 列表格式无效');
        const candidates = list.data.filter((item) => !item.draft);
        let bestVer: ReturnType<typeof parseVersionTag> = null;
        for (const candidate of candidates) {
          const ver = parseVersionTag(candidate.tag_name);
          if (!ver) continue;
          if (!bestVer || compareSemVer(ver, bestVer) > 0) {
            bestVer = ver;
            selected = candidate;
          }
        }
        selected ??= candidates[0];
        if (!selected) {
          throw new AppError('not_found', '该仓库尚未发布任何可用 Release');
        }
      } else {
        const single = githubReleaseSchema.safeParse(rawJson);
        if (!single.success) throw new AppError('bad_gateway', 'GitHub Release 数据格式无效');
        if (single.data.draft) {
          throw new AppError('not_found', '该 Release 为草稿状态，无法安装');
        }
        selected = single.data;
      }

      const canonicalRepo =
        repoMeta?.full_name && parseGitHubPluginInput(repoMeta.full_name)?.repo
          ? repoMeta.full_name.trim()
          : requestedRepo;
      const repoUrl =
        (repoMeta?.html_url ? normalizeSafeUpdateUrl(repoMeta.html_url) : null) ??
        `https://github.com/${canonicalRepo}`;
      const releaseUrl =
        (selected.html_url ? normalizeSafeUpdateUrl(selected.html_url) : null) ??
        `https://github.com/${canonicalRepo}/releases/tag/${encodeURIComponent(selected.tag_name)}`;

      const rawAssets = selected.assets;
      const zipAssets: GitHubPluginReleaseAsset[] = [];
      for (const asset of rawAssets) {
        if (!asset.name.toLowerCase().endsWith('.zip')) continue;
        const downloadUrl = normalizeSafeUpdateUrl(asset.browser_download_url);
        if (!downloadUrl) continue;
        const digestMatch = asset.digest ? githubDigestPattern.exec(asset.digest.trim()) : null;
        const sha256 = digestMatch?.[1]?.toLowerCase();
        const shaSidecar = !sha256 ? rawAssets.find((item) => item.name === `${asset.name}.sha256`) : undefined;
        const sha256Url = shaSidecar
          ? (normalizeSafeUpdateUrl(shaSidecar.browser_download_url) ?? undefined)
          : undefined;
        zipAssets.push({
          name: asset.name,
          size: asset.size ?? 0,
          downloadUrl,
          ...(sha256 ? { sha256 } : {}),
          ...(sha256Url ? { sha256Url } : {}),
        });
      }

      if (zipAssets.length === 0) {
        throw new AppError('bad_request', `Release「${selected.tag_name}」中未包含 .zip 插件压缩包`);
      }

      // Rank the most likely plugin ZIP first when a release contains multiple `.zip` assets.
      const repoName = (canonicalRepo.split('/')[1] ?? '').toLowerCase();
      const strippedRepoName = repoName.replace(/^cecilia-(?:plugin-)?/, '');
      const assetScore = (name: string): number => {
        const lower = name.toLowerCase();
        if (strippedRepoName && (lower === `${strippedRepoName}.zip` || lower.startsWith(`${strippedRepoName}-`))) {
          return 0;
        }
        if (repoName && (lower === `${repoName}.zip` || lower.startsWith(`${repoName}-`))) {
          return 1;
        }
        return 2;
      };
      zipAssets.sort((a, b) => assetScore(a.name) - assetScore(b.name) || a.name.localeCompare(b.name));

      const parsedVer = parseVersionTag(selected.tag_name);
      const description = repoMeta?.description?.trim() || undefined;
      const releaseName = selected.name?.trim() || undefined;
      const publishedAt = selected.published_at?.trim() || undefined;

      return {
        repo: canonicalRepo,
        repoUrl,
        ...(description ? { description } : {}),
        ...(repoMeta?.stargazers_count !== undefined ? { stars: repoMeta.stargazers_count } : {}),
        tag: selected.tag_name,
        version: parsedVer?.raw ?? selected.tag_name,
        ...(releaseName && releaseName !== selected.tag_name ? { releaseName } : {}),
        releaseUrl,
        prerelease: selected.prerelease === true,
        ...(publishedAt ? { publishedAt } : {}),
        assets: zipAssets,
      };
    } catch (error) {
      if (isAbortError(error, externalSignal)) {
        throw new AppError('bad_request', '已取消获取');
      }
      if (error instanceof AppError) throw error;
      this.logger.warn(`Failed to inspect GitHub plugin "${requestedRepo}"`, error);
      throw new AppError('bad_gateway', formatNetworkError(error, 'check'));
    }
  }

  /** Downloads and SHA-256-verifies a `.zip` asset previously resolved from a GitHub Release. */
  async downloadGitHubAsset(asset: GitHubPluginReleaseAsset, externalSignal?: AbortSignal): Promise<Uint8Array> {
    if (asset.size > maxPluginZipFileBytes) {
      throw new AppError('bad_request', '插件压缩包体积超出上限（32 MB）');
    }
    const signal = AbortSignal.any([
      this.abortController.signal,
      AbortSignal.timeout(downloadRequestTimeoutMs),
      ...(externalSignal ? [externalSignal] : []),
    ]);

    try {
      const { response } = await this.fetchWithSafeRedirects(
        asset.downloadUrl,
        {
          method: 'GET',
          headers: { 'User-Agent': this.options.userAgent },
          signal,
        },
        signal,
      );
      if (!response.ok) {
        throw new AppError('bad_gateway', `下载插件包失败（HTTP ${response.status}）`);
      }

      const { bytes, sha256: actualSha256 } = await this.readBytesWithLimit(response, maxPluginZipFileBytes, {
        hashSha256: true,
        expectedSize: asset.size > 0 ? asset.size : undefined,
      });

      let expectedSha256 = asset.sha256;
      if (!expectedSha256 && asset.sha256Url) {
        expectedSha256 = await this.fetchSha256Sidecar(asset.sha256Url, signal);
      }
      if (expectedSha256 && actualSha256 !== expectedSha256.toLowerCase()) {
        throw new AppError('bad_request', '插件压缩包完整性校验（SHA-256）失败，已中止安装');
      }

      return bytes;
    } catch (error) {
      if (isAbortError(error, externalSignal)) {
        throw new AppError('bad_request', '已取消下载');
      }
      if (error instanceof AppError) throw error;
      this.logger.warn(`Failed to download GitHub plugin asset "${asset.name}"`, error);
      throw new AppError('bad_gateway', formatNetworkError(error, 'download'));
    }
  }

  /** Computes the security-sensitive diff between an installed manifest and a downloaded update manifest. */
  static computeUpdateDiff(current: ExtensionManifest, next: ExtensionManifest, nextHasMain: boolean) {
    const currentPerms = new Set(current.permissions);
    const addedPermissions = next.permissions.filter((perm) => !currentPerms.has(perm));
    const addedMainEntry = current.hasMainEntry !== true && nextHasMain;
    const currentCmds = new Set(current.protocolCommands ?? []);
    const addedProtocolCommands = (next.protocolCommands ?? []).filter((cmd) => !currentCmds.has(cmd));
    const currentPushCmds = new Set(current.protocolPushCommands ?? []);
    const addedProtocolPushCommands = (next.protocolPushCommands ?? []).filter((cmd) => !currentPushCmds.has(cmd));
    const updateSourceChanged = !sameExternalUpdateConfig(current.update, next.update);
    const requiresConfirmation =
      addedPermissions.length > 0 ||
      addedMainEntry ||
      addedProtocolCommands.length > 0 ||
      addedProtocolPushCommands.length > 0 ||
      updateSourceChanged;
    return {
      requiresConfirmation,
      diff: {
        addedPermissions,
        addedMainEntry,
        addedProtocolCommands,
        addedProtocolPushCommands,
        updateSourceChanged,
        ...(updateSourceChanged && current.update ? { previousUpdate: current.update } : {}),
      },
    };
  }

  private async checkSingleTarget(target: UpdatablePluginTarget, silent: boolean) {
    const currentItem = this.itemStates.get(target.id);
    if (currentItem?.kind === 'downloading' || currentItem?.kind === 'checking') return;

    const now = Date.now();
    const key = sourceKeyOf(target.update);
    const cached = this.cache.plugins[target.id]?.sourceKey === key ? this.cache.plugins[target.id] : undefined;

    if (silent && cached) {
      if (cached.cooldownUntil && now < cached.cooldownUntil) return;
      if (now - cached.lastCheckedAt < checkCooldownMs) return;
    }

    if (!silent) {
      this.itemStates.set(target.id, { kind: 'checking' });
      this.emitState();
    }

    const signal = AbortSignal.any([this.abortController.signal, AbortSignal.timeout(metadataRequestTimeoutMs)]);

    try {
      const currentVer = parseVersionTag(target.version);
      if (!currentVer) {
        throw new UpdateCheckError(`当前插件版本号「${target.version}」不符合 SemVer 规范，无法比对更新`);
      }

      const checked: { release?: ResolvedReleaseMetadata; etag?: string; lastTag?: string } =
        target.update.provider === 'github-release'
          ? await this.checkGitHubRelease(target, target.update, currentVer, cached, silent, signal)
          : await this.checkJsonFeed(target.update, cached, signal);

      if (this.disposed) return;

      const checkedAt = Date.now();
      this.cache.plugins[target.id] = {
        sourceKey: key,
        lastCheckedAt: checkedAt,
        ...(checked.etag ? { etag: checked.etag } : {}),
        ...(checked.lastTag ? { lastTag: checked.lastTag } : {}),
        ...(checked.release ? { release: checked.release } : {}),
      };

      const nextState = checked.release
        ? this.evaluateRelease(target, checked.release, checkedAt)
        : ({ kind: 'up-to-date', lastCheckedAt: checkedAt } as const);
      this.itemStates.set(target.id, nextState);
      void this.persistCache();
      this.emitState();
    } catch (error) {
      if (this.disposed || isAbortError(error, this.abortController.signal)) return;
      const message = formatNetworkError(error, 'check');
      this.logger.warn(`Plugin update check failed for "${target.id}"`, error);
      if (error instanceof UpdateCheckError && error.cooldownUntil) {
        this.cache.plugins[target.id] = {
          sourceKey: key,
          lastCheckedAt: cached?.lastCheckedAt ?? Date.now(),
          cooldownUntil: error.cooldownUntil,
          ...(cached?.etag ? { etag: cached.etag } : {}),
          ...(cached?.lastTag ? { lastTag: cached.lastTag } : {}),
          ...(cached?.release ? { release: cached.release } : {}),
        };
        void this.persistCache();
      }
      if (!silent) {
        this.itemStates.set(target.id, {
          kind: 'error',
          stage: 'check',
          message,
          checkedAt: Date.now(),
        });
        this.emitState();
      }
    }
  }

  private async checkGitHubRelease(
    target: UpdatablePluginTarget,
    config: Extract<ExternalPluginUpdateConfig, { provider: 'github-release' }>,
    currentVer: ReturnType<typeof parseVersionTag>,
    cached: PersistedPluginUpdateCacheEntry | undefined,
    silent: boolean,
    signal: AbortSignal,
  ): Promise<{ release?: ResolvedReleaseMetadata; etag?: string; lastTag?: string }> {
    const includePrerelease = config.includePrerelease === true;
    const apiHeaders: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': this.options.userAgent,
      'X-GitHub-Api-Version': '2022-11-28',
    };

    if (!includePrerelease) {
      // Probe the HTML redirect first: zero GitHub REST API quota consumed when already up-to-date.
      const latestPageUrl = `https://github.com/${config.repo}/releases/latest`;
      try {
        const probeRes = await this.network.fetch(latestPageUrl, {
          method: 'HEAD',
          headers: { 'User-Agent': this.options.userAgent },
          redirect: 'manual',
          signal,
        });
        if (probeRes.status === 404) {
          return {};
        }
        if (probeRes.status >= 300 && probeRes.status < 400) {
          const location = probeRes.headers.get('location') ?? '';
          const tagMatch = /\/releases\/tag\/([^/?#]+)/.exec(location);
          if (tagMatch?.[1]) {
            const tag = decodeURIComponent(tagMatch[1]);
            const tagVer = parseVersionTag(tag);
            if (tagVer && currentVer && compareSemVer(tagVer, currentVer) <= 0) {
              return { lastTag: tag, ...(cached?.etag ? { etag: cached.etag } : {}) };
            }
            if (silent && cached?.lastTag === tag && cached.release) {
              return { release: cached.release, lastTag: tag, ...(cached.etag ? { etag: cached.etag } : {}) };
            }
          } else if (location.endsWith('/releases')) {
            return {};
          }
        }
      } catch (error) {
        if (isAbortError(error, this.abortController.signal)) throw error;
        // Fall through to the GitHub API endpoint if HEAD probing failed.
      }
    }

    const endpoint = includePrerelease
      ? `https://api.github.com/repos/${config.repo}/releases?per_page=10`
      : `https://api.github.com/repos/${config.repo}/releases/latest`;
    if (cached?.etag) {
      apiHeaders['If-None-Match'] = cached.etag;
    }

    const { response } = await this.fetchWithSafeRedirects(
      endpoint,
      { method: 'GET', headers: apiHeaders, signal },
      signal,
    );

    if (response.status === 304) {
      return {
        ...(cached?.release ? { release: cached.release } : {}),
        ...(cached?.etag ? { etag: cached.etag } : {}),
        ...(cached?.lastTag ? { lastTag: cached.lastTag } : {}),
      };
    }
    if (response.status === 404) {
      return {};
    }
    if (response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) {
      throw new UpdateCheckError('GitHub 请求频率受限，请稍后再试', parseRateLimitCooldown(response.headers));
    }
    if (!response.ok) {
      throw new UpdateCheckError(`GitHub 检查更新失败（HTTP ${response.status}）`);
    }

    const etag = response.headers.get('etag') ?? undefined;
    const { bytes } = await this.readBytesWithLimit(response, maxMetadataBytes);
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(Buffer.from(bytes).toString('utf8'));
    } catch {
      throw new UpdateCheckError('GitHub 返回的数据格式无效');
    }

    let selected: GitHubReleasePayload | undefined;
    if (includePrerelease) {
      const list = z.array(githubReleaseSchema).safeParse(rawJson);
      if (!list.success) throw new UpdateCheckError('GitHub Release 列表格式无效');
      const candidates = list.data.filter((item) => !item.draft);
      let bestVer: ReturnType<typeof parseVersionTag> = null;
      for (const candidate of candidates) {
        const ver = parseVersionTag(candidate.tag_name);
        if (!ver) continue;
        if (!bestVer || compareSemVer(ver, bestVer) > 0) {
          bestVer = ver;
          selected = candidate;
        }
      }
      if (!selected) return { ...(etag ? { etag } : {}) };
    } else {
      const single = githubReleaseSchema.safeParse(rawJson);
      if (!single.success) throw new UpdateCheckError('GitHub Release 数据格式无效');
      if (single.data.draft || single.data.prerelease) return { ...(etag ? { etag } : {}) };
      selected = single.data;
    }

    const parsedTag = parseVersionTag(selected.tag_name);
    if (!parsedTag) {
      throw new UpdateCheckError(`GitHub Release 标签「${selected.tag_name}」不符合 SemVer 规范`);
    }

    // If not newer than current, we don't even need to fail on missing/ambiguous assets.
    if (currentVer && compareSemVer(parsedTag, currentVer) <= 0) {
      return { ...(etag ? { etag } : {}), lastTag: selected.tag_name };
    }

    const { asset, sha256, sha256Url } = selectGitHubReleaseAsset(target.id, selected.assets, config.assetPattern);
    const downloadUrl = normalizeSafeUpdateUrl(asset.browser_download_url);
    if (!downloadUrl) {
      throw new UpdateCheckError('Release 附件下载地址不安全或不是 HTTPS');
    }
    const releaseUrl = selected.html_url ? (normalizeSafeUpdateUrl(selected.html_url) ?? undefined) : undefined;
    const changelog = normalizeChangelog(selected.body);

    return {
      ...(etag ? { etag } : {}),
      lastTag: selected.tag_name,
      release: {
        version: parsedTag.raw,
        downloadUrl,
        ...(sha256 ? { sha256 } : {}),
        ...(sha256Url ? { sha256Url } : {}),
        ...(changelog ? { changelog } : {}),
        ...(releaseUrl ? { releaseUrl } : {}),
        ...(asset.size !== undefined ? { assetSize: asset.size } : {}),
      },
    };
  }

  private async checkJsonFeed(
    config: Extract<ExternalPluginUpdateConfig, { provider: 'json' }>,
    cached: PersistedPluginUpdateCacheEntry | undefined,
    signal: AbortSignal,
  ): Promise<{ release?: ResolvedReleaseMetadata; etag?: string }> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': this.options.userAgent,
    };
    if (cached?.etag) {
      headers['If-None-Match'] = cached.etag;
    }

    const { response } = await this.fetchWithSafeRedirects(config.url, { method: 'GET', headers, signal }, signal);

    if (response.status === 304) {
      return {
        ...(cached?.release ? { release: cached.release } : {}),
        ...(cached?.etag ? { etag: cached.etag } : {}),
      };
    }
    if (response.status === 429) {
      throw new UpdateCheckError('更新源请求频率受限，请稍后再试', parseRateLimitCooldown(response.headers));
    }
    if (!response.ok) {
      throw new UpdateCheckError(`获取更新描述失败（HTTP ${response.status}）`);
    }

    const etag = response.headers.get('etag') ?? undefined;
    const { bytes } = await this.readBytesWithLimit(response, maxMetadataBytes);
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(Buffer.from(bytes).toString('utf8'));
    } catch {
      throw new UpdateCheckError('更新源返回的 JSON 无效');
    }

    const parsed = jsonFeedSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new UpdateCheckError(parsed.error.issues[0]?.message ?? '更新源 JSON 字段校验失败');
    }
    const data = parsed.data;
    const parsedVersion = parseSemVer(data.version);
    if (!parsedVersion) {
      throw new UpdateCheckError(`更新源版本「${data.version}」不符合 SemVer 规范`);
    }
    const downloadUrl = normalizeSafeUpdateUrl(data.downloadUrl);
    if (!downloadUrl) {
      throw new UpdateCheckError('更新包的 downloadUrl 必须为合法的 https:// 公网地址');
    }
    if (data.minCeciliaVersion && !parseSemVer(data.minCeciliaVersion)) {
      throw new UpdateCheckError('更新源中的 minCeciliaVersion 不是有效的 SemVer 版本号');
    }
    const releaseUrl = data.releaseUrl ? (normalizeSafeUpdateUrl(data.releaseUrl) ?? undefined) : undefined;
    const changelog = normalizeChangelog(data.changelog);

    return {
      ...(etag ? { etag } : {}),
      release: {
        version: parsedVersion.raw,
        downloadUrl,
        ...(data.sha256 ? { sha256: data.sha256.toLowerCase() } : {}),
        ...(changelog ? { changelog } : {}),
        ...(releaseUrl ? { releaseUrl } : {}),
        ...(data.apiVersion !== undefined ? { apiVersion: data.apiVersion } : {}),
        ...(data.minCeciliaVersion ? { minCeciliaVersion: data.minCeciliaVersion } : {}),
      },
    };
  }

  private async fetchSha256Sidecar(url: string, signal: AbortSignal): Promise<string | undefined> {
    try {
      const { response } = await this.fetchWithSafeRedirects(
        url,
        { method: 'GET', headers: { 'User-Agent': this.options.userAgent }, signal },
        signal,
      );
      if (!response.ok) return undefined;
      const { bytes } = await this.readBytesWithLimit(response, maxSha256FileBytes);
      const text = Buffer.from(bytes).toString('utf8').trim();
      const match = sha256SumLinePattern.exec(text);
      return match?.[1]?.toLowerCase();
    } catch (error) {
      if (isAbortError(error, signal)) throw error;
      this.logger.warn(`Failed to fetch optional .sha256 sidecar from ${url}`, error);
      return undefined;
    }
  }

  private async fetchWithSafeRedirects(
    initialUrl: string,
    init: RequestInit,
    signal: AbortSignal,
  ): Promise<{ response: Response; finalUrl: string }> {
    let currentUrl = normalizeSafeUpdateUrl(initialUrl);
    if (!currentUrl) {
      throw new UpdateCheckError('更新地址必须为合法的 https:// 公网地址');
    }

    let method = init.method ?? 'GET';
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const response = await this.network.fetch(currentUrl, {
        ...init,
        method,
        redirect: 'manual',
        signal,
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) return { response, finalUrl: currentUrl };
        if (hop === maxRedirects) {
          throw new UpdateCheckError('更新请求重定向次数过多');
        }
        let nextHref: string;
        try {
          nextHref = new URL(location, currentUrl).href;
        } catch {
          throw new UpdateCheckError('更新请求重定向目标无效');
        }
        const safeNext = normalizeSafeUpdateUrl(nextHref);
        if (!safeNext) {
          throw new UpdateCheckError('已拦截不安全的更新重定向目标（仅允许 https:// 公网地址）');
        }
        // Drain body if any before following redirect.
        await response.body?.cancel().catch(() => undefined);
        currentUrl = safeNext;
        if (response.status === 303 && method !== 'HEAD') method = 'GET';
        continue;
      }

      return { response, finalUrl: currentUrl };
    }

    throw new UpdateCheckError('更新请求重定向次数过多');
  }

  private async readBytesWithLimit(
    response: Response,
    maxBytes: number,
    options?: {
      hashSha256?: boolean;
      expectedSize?: number;
      onProgress?: (percent: number) => void;
    },
  ): Promise<{ bytes: Uint8Array; sha256?: string }> {
    const contentLengthHeader = response.headers.get('content-length');
    const declaredLength = contentLengthHeader ? Number(contentLengthHeader) : Number.NaN;
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new AppError('bad_request', '响应内容体积超出上限');
    }
    const totalExpected =
      Number.isFinite(declaredLength) && declaredLength > 0
        ? declaredLength
        : options?.expectedSize && options.expectedSize > 0
          ? options.expectedSize
          : 0;

    const hash = options?.hashSha256 ? createHash('sha256') : undefined;
    if (!response.body) {
      const buf = new Uint8Array(await response.arrayBuffer());
      if (buf.byteLength > maxBytes) {
        throw new AppError('bad_request', '响应内容体积超出上限');
      }
      if (hash) hash.update(buf);
      options?.onProgress?.(100);
      return { bytes: buf, ...(hash ? { sha256: hash.digest('hex') } : {}) };
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        received += value.byteLength;
        if (received > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new AppError('bad_request', '响应内容体积超出上限');
        }
        chunks.push(value);
        if (hash) hash.update(value);
        if (options?.onProgress && totalExpected > 0) {
          const percent = Math.max(0, Math.min(100, Math.round((received / totalExpected) * 100)));
          options.onProgress(percent);
        }
      }
    } finally {
      reader.releaseLock();
    }

    const combined = Buffer.concat(chunks, received);
    options?.onProgress?.(100);
    return { bytes: combined, ...(hash ? { sha256: hash.digest('hex') } : {}) };
  }

  private evaluateRelease(
    target: UpdatablePluginTarget,
    release: ResolvedReleaseMetadata,
    checkedAt: number,
  ): PluginUpdateItemState {
    const currentVer = parseVersionTag(target.version);
    const nextVer = parseVersionTag(release.version);
    if (!currentVer || !nextVer || compareSemVer(nextVer, currentVer) <= 0) {
      return { kind: 'up-to-date', lastCheckedAt: checkedAt };
    }
    if (release.apiVersion !== undefined && release.apiVersion !== pluginApiVersion) {
      return {
        kind: 'incompatible',
        latestVersion: nextVer.raw,
        reason: `新版本需要插件 API v${release.apiVersion}，当前 Cecilia 仅支持 v${pluginApiVersion}`,
        ...(release.releaseUrl ? { releaseUrl: release.releaseUrl } : {}),
        checkedAt,
      };
    }
    if (release.minCeciliaVersion && !satisfiesMinVersion(this.options.appVersion, release.minCeciliaVersion)) {
      return {
        kind: 'incompatible',
        latestVersion: nextVer.raw,
        reason: `新版本需要 Cecilia v${release.minCeciliaVersion} 或更高版本（当前 v${this.options.appVersion}）`,
        ...(release.releaseUrl ? { releaseUrl: release.releaseUrl } : {}),
        checkedAt,
      };
    }
    return {
      kind: 'available',
      latestVersion: nextVer.raw,
      ...(release.changelog ? { changelog: release.changelog } : {}),
      ...(release.releaseUrl ? { releaseUrl: release.releaseUrl } : {}),
      ...(release.assetSize !== undefined ? { assetSize: release.assetSize } : {}),
      checkedAt,
    };
  }

  private deriveStateFromCache(
    target: UpdatablePluginTarget,
    cached: PersistedPluginUpdateCacheEntry | undefined,
  ): PluginUpdateItemState {
    if (!cached) return { kind: 'idle', lastCheckedAt: null };
    if (cached.release) return this.evaluateRelease(target, cached.release, cached.lastCheckedAt);
    return { kind: 'up-to-date', lastCheckedAt: cached.lastCheckedAt };
  }

  private sameItemState(a: PluginUpdateItemState, b: PluginUpdateItemState): boolean {
    if (a.kind !== b.kind) return false;
    switch (a.kind) {
      case 'idle':
        return b.kind === 'idle' && a.lastCheckedAt === b.lastCheckedAt;
      case 'checking':
        return true;
      case 'up-to-date':
        return b.kind === 'up-to-date' && a.lastCheckedAt === b.lastCheckedAt;
      case 'available':
        return (
          b.kind === 'available' &&
          a.latestVersion === b.latestVersion &&
          a.checkedAt === b.checkedAt &&
          a.releaseUrl === b.releaseUrl &&
          a.changelog === b.changelog &&
          a.assetSize === b.assetSize
        );
      case 'incompatible':
        return (
          b.kind === 'incompatible' &&
          a.latestVersion === b.latestVersion &&
          a.reason === b.reason &&
          a.checkedAt === b.checkedAt
        );
      case 'downloading':
        return (
          b.kind === 'downloading' &&
          a.latestVersion === b.latestVersion &&
          a.progress === b.progress &&
          a.stage === b.stage
        );
      case 'error':
        return b.kind === 'error' && a.stage === b.stage && a.message === b.message && a.checkedAt === b.checkedAt;
    }
  }

  private scheduleAutoChecks() {
    this.clearTimers();
    this.initialTimer = setTimeout(() => {
      this.initialTimer = undefined;
      void this.checkUpdates({ silent: true });
    }, initialAutoCheckDelayMs);
    this.periodicTimer = setInterval(() => {
      void this.checkUpdates({ silent: true });
    }, periodicCheckIntervalMs);
  }

  private clearTimers() {
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = undefined;
    }
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = undefined;
    }
  }

  private emitState() {
    const snapshot = this.getState();
    for (const listener of this.listeners) listener(snapshot);
  }

  private persistCache(): Promise<void> {
    const payload = `${JSON.stringify(this.cache, null, 2)}\n`;
    this.writeQueue = this.writeQueue.then(async () => {
      const dir = dirname(this.options.cacheFile);
      const tmpPath = join(dir, `.${basename(this.options.cacheFile)}.${randomBytes(6).toString('hex')}.tmp`);
      try {
        await mkdir(dir, { recursive: true });
        await writeFile(tmpPath, payload, 'utf8');
        await rename(tmpPath, this.options.cacheFile);
      } catch (error) {
        await rm(tmpPath, { force: true }).catch(() => undefined);
        this.logger.warn('Failed to persist plugin update cache', error);
      }
    });
    return this.writeQueue;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.clearTimers();
    this.offPrefs?.();
    this.offPrefs = undefined;
    this.abortController.abort();
    for (const controller of this.activeDownloads.values()) {
      controller.abort();
    }
    this.activeDownloads.clear();
    for (const listener of this.listeners) listener(null);
    this.listeners.clear();
    await this.writeQueue;
  }
}
