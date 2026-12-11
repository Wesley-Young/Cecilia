import { type Logger, serviceToken } from '@fraqjs/kernel';

import type { NetworkService } from '#main/plugins/network/service.ts';
import type { SecretStore } from '#main/plugins/secrets/service.ts';
import type {
  GitHubCommitPreview,
  GitHubIssuePreview,
  GitHubPreviewData,
  GitHubPreviewResult,
  GitHubProfilePreview,
  GitHubPullPreview,
  GitHubReleasePreview,
  GitHubRepoPreview,
  GitHubStatus,
  GitHubTarget,
} from './schema.ts';

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const apiOrigin = 'https://api.github.com';
const tokenSecretKey = 'github-preview-token';
const maxCacheEntries = 200;
const maxNotFoundEntries = 1_000;
const maxConcurrency = 3;
const requestTimeoutMs = 8_000;
const saveDebounceMs = 1_500;
/** Minimum remaining API quota reserved for explicit GitHub URLs before skipping speculative shorthand probes. */
const speculativeRateLimitReserve = 100;

const ttlDefaultMs = 15 * 60 * 1000;
const ttlImmutableMs = 60 * 60 * 1000;
const ttlNotFoundMs = 10 * 60 * 1000;
const ttlSpeculativeNotFoundMs = 24 * 60 * 60 * 1000;

const validPreviewKinds = new Set(['repo', 'issue', 'pull', 'release', 'commit', 'profile']);

export interface GitHubPreviewOptions {
  cacheFile: string;
  userAgent: string;
}

interface CachedEntry {
  data: GitHubPreviewData;
  etag?: string;
  expiresAt: number;
}

interface NotFoundEntry {
  expiresAt: number;
  speculative?: boolean;
}

interface LoadedCache {
  entries: Map<string, CachedEntry>;
  notFound: Map<string, NotFoundEntry>;
}

interface FetchResult {
  status: 'ok' | 'not-modified' | 'not-found' | 'rate-limited' | 'error';
  body?: unknown;
  etag?: string;
  resetAt?: number;
}

function latestReleaseCacheKey(owner: string, repo: string): string {
  return `release:${owner.toLowerCase()}/${repo.toLowerCase()}:@latest`;
}

function targetCacheKey(target: GitHubTarget): string {
  switch (target.kind) {
    case 'repo':
      return `repo:${target.owner.toLowerCase()}/${target.repo.toLowerCase()}`;
    case 'issue':
      return `issue:${target.owner.toLowerCase()}/${target.repo.toLowerCase()}#${target.number}`;
    case 'pull':
      return `pull:${target.owner.toLowerCase()}/${target.repo.toLowerCase()}#${target.number}`;
    case 'release':
      return target.tag
        ? `release:${target.owner.toLowerCase()}/${target.repo.toLowerCase()}:${target.tag}`
        : latestReleaseCacheKey(target.owner, target.repo);
    case 'commit':
      return `commit:${target.owner.toLowerCase()}/${target.repo.toLowerCase()}@${target.sha.toLowerCase()}`;
    case 'profile':
      return `profile:${target.login.toLowerCase()}`;
  }
}

function reconcileReleaseStatus(data: GitHubReleasePreview, latestTag: string | null): GitHubReleasePreview {
  if (data.status === 'prerelease') return data;
  const status: GitHubReleasePreview['status'] = data.tag && latestTag === data.tag ? 'latest' : 'normal';
  return data.status === status ? data : { ...data, status };
}

function ttlFor(target: GitHubTarget): number {
  return target.kind === 'commit' ? ttlImmutableMs : ttlDefaultMs;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function asUnixSeconds(value: unknown): number {
  if (typeof value !== 'string' || !value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

function safeHttpsUrl(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || !value) return fallback;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:') return parsed.href;
  } catch {
    // Ignore malformed URLs.
  }
  return fallback;
}

function safeAvatarUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:') return null;
    if (
      parsed.hostname === 'avatars.githubusercontent.com' ||
      parsed.hostname.endsWith('.githubusercontent.com') ||
      parsed.hostname === 'github.com'
    ) {
      return parsed.href;
    }
  } catch {
    // Ignore malformed URLs.
  }
  return null;
}

/** Strips common Markdown syntax from release notes into a concise plain-text excerpt. */
function stripMarkdown(raw: string): string {
  if (!raw) return '';
  const cleaned = raw
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*>[ \t]?/gm, '')
    .replace(/^[ \t]*[-*+][ \t]+/gm, '')
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 220 ? `${cleaned.slice(0, 219).trimEnd()}…` : cleaned;
}

function mapRepo(raw: Record<string, unknown>, owner: string, repo: string): GitHubRepoPreview {
  const ownerObj = asRecord(raw.owner);
  const fullOwner = asString(ownerObj?.login) || owner;
  const fullRepo = asString(raw.name) || repo;
  return {
    kind: 'repo',
    owner: fullOwner,
    repo: fullRepo,
    ownerAvatarUrl: safeAvatarUrl(ownerObj?.avatar_url),
    description: asString(raw.description).trim(),
    language: typeof raw.language === 'string' && raw.language.trim() ? raw.language.trim() : null,
    stars: asNumber(raw.stargazers_count),
    forks: asNumber(raw.forks_count),
    archived: raw.archived === true,
    htmlUrl: safeHttpsUrl(raw.html_url, `https://github.com/${fullOwner}/${fullRepo}`),
  };
}

function mapIssue(raw: Record<string, unknown>, owner: string, repo: string, number: number): GitHubIssuePreview {
  const user = asRecord(raw.user);
  const rawState = asString(raw.state);
  const stateReason = asString(raw.state_reason);
  const state: GitHubIssuePreview['state'] =
    rawState === 'open' ? 'open' : stateReason === 'not_planned' ? 'not-planned' : 'completed';
  const labels: string[] = [];
  if (Array.isArray(raw.labels)) {
    for (const item of raw.labels) {
      const name = typeof item === 'string' ? item : asString(asRecord(item)?.name);
      if (name) labels.push(name);
      if (labels.length >= 3) break;
    }
  }
  return {
    kind: 'issue',
    owner,
    repo,
    number: asNumber(raw.number) || number,
    title: asString(raw.title).trim() || `#${number}`,
    state,
    labels,
    author: asString(user?.login) || 'ghost',
    authorAvatarUrl: safeAvatarUrl(user?.avatar_url),
    comments: asNumber(raw.comments),
    createdAt: asUnixSeconds(raw.created_at),
    htmlUrl: safeHttpsUrl(raw.html_url, `https://github.com/${owner}/${repo}/issues/${number}`),
  };
}

function mapPull(raw: Record<string, unknown>, owner: string, repo: string, number: number): GitHubPullPreview {
  const user = asRecord(raw.user);
  const merged = raw.merged === true || typeof raw.merged_at === 'string';
  const draft = raw.draft === true;
  const rawState = asString(raw.state);
  const state: GitHubPullPreview['state'] = merged
    ? 'merged'
    : rawState === 'closed'
      ? 'closed'
      : draft
        ? 'draft'
        : 'open';
  return {
    kind: 'pull',
    owner,
    repo,
    number: asNumber(raw.number) || number,
    title: asString(raw.title).trim() || `#${number}`,
    state,
    additions: asNumber(raw.additions),
    deletions: asNumber(raw.deletions),
    changedFiles: asNumber(raw.changed_files),
    author: asString(user?.login) || 'ghost',
    authorAvatarUrl: safeAvatarUrl(user?.avatar_url),
    comments: asNumber(raw.comments) + asNumber(raw.review_comments),
    createdAt: asUnixSeconds(raw.created_at),
    htmlUrl: safeHttpsUrl(raw.html_url, `https://github.com/${owner}/${repo}/pull/${number}`),
  };
}

function mapRelease(
  raw: Record<string, unknown>,
  owner: string,
  repo: string,
  isLatest: boolean,
): GitHubReleasePreview {
  const author = asRecord(raw.author);
  const tag = asString(raw.tag_name).trim();
  const name = asString(raw.name).trim() || tag;
  const prerelease = raw.prerelease === true;
  const status: GitHubReleasePreview['status'] = prerelease ? 'prerelease' : isLatest ? 'latest' : 'normal';
  return {
    kind: 'release',
    owner,
    repo,
    tag,
    name,
    summary: stripMarkdown(asString(raw.body)),
    status,
    author: asString(author?.login) || owner,
    authorAvatarUrl: safeAvatarUrl(author?.avatar_url),
    publishedAt: asUnixSeconds(raw.published_at) || asUnixSeconds(raw.created_at),
    htmlUrl: safeHttpsUrl(raw.html_url, `https://github.com/${owner}/${repo}/releases`),
  };
}

function mapCommit(
  raw: Record<string, unknown>,
  owner: string,
  repo: string,
  fallbackSha: string,
): GitHubCommitPreview {
  const commit = asRecord(raw.commit);
  const commitAuthor = asRecord(commit?.author);
  const user = asRecord(raw.author);
  const stats = asRecord(raw.stats);
  const sha = asString(raw.sha) || fallbackSha;
  const message = asString(commit?.message);
  const subject = message.split(/\r?\n/, 1)[0]?.trim() || sha.slice(0, 7);
  return {
    kind: 'commit',
    owner,
    repo,
    sha,
    shortSha: sha.slice(0, 7),
    subject,
    author: asString(user?.login) || asString(commitAuthor?.name) || 'unknown',
    authorAvatarUrl: safeAvatarUrl(user?.avatar_url),
    committedAt: asUnixSeconds(commitAuthor?.date),
    additions: asNumber(stats?.additions),
    deletions: asNumber(stats?.deletions),
    htmlUrl: safeHttpsUrl(raw.html_url, `https://github.com/${owner}/${repo}/commit/${sha}`),
  };
}

function mapProfile(raw: Record<string, unknown>, fallbackLogin: string): GitHubProfilePreview {
  const login = asString(raw.login) || fallbackLogin;
  const name = asString(raw.name).trim() || login;
  const accountType = asString(raw.type) === 'Organization' ? 'org' : 'user';
  return {
    kind: 'profile',
    login,
    name,
    accountType,
    avatarUrl: safeAvatarUrl(raw.avatar_url),
    bio: asString(raw.bio).trim(),
    publicRepos: asNumber(raw.public_repos),
    followers: asNumber(raw.followers),
    htmlUrl: safeHttpsUrl(raw.html_url, `https://github.com/${login}`),
  };
}

/**
 * Fetches, normalizes, and caches GitHub metadata for inline chat previews via Cecilia's shared `NetworkService`
 * (honoring the global proxy setting), with ETag revalidation, concurrency limiting, and rate-limit protection.
 */
export class GitHubPreviewService {
  static readonly token = serviceToken<GitHubPreviewService>('cecilia/GitHubPreviewService');
  private readonly secrets: SecretStore;
  private readonly network: NetworkService;
  private readonly cacheFile: string;
  private readonly userAgent: string;
  private readonly logger: Logger;
  private readonly cache = new Map<string, CachedEntry>();
  private readonly notFoundCache = new Map<string, NotFoundEntry>();
  private readonly inflight = new Map<string, Promise<GitHubPreviewResult>>();
  private readonly waitQueue: Array<() => void> = [];
  private readonly abortController = new AbortController();
  private activeRequests = 0;
  private cachedToken: string | undefined;
  private rateLimitedUntil: number | null = null;
  private rateLimitRemaining: number | null = null;
  private rateLimitResetAt: number | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingSave: Promise<void> = Promise.resolve();

  constructor(
    secrets: SecretStore,
    network: NetworkService,
    cacheFile: string,
    userAgent: string,
    initialToken: string | undefined,
    initialCache: LoadedCache,
    logger: Logger,
  ) {
    this.secrets = secrets;
    this.network = network;
    this.cacheFile = cacheFile;
    this.userAgent = userAgent;
    this.cachedToken = initialToken;
    this.logger = logger;
    for (const [key, entry] of initialCache.entries) {
      this.cache.set(key, entry);
    }
    for (const [key, entry] of initialCache.notFound) {
      this.notFoundCache.set(key, entry);
    }
  }

  static async create(
    options: GitHubPreviewOptions,
    secrets: SecretStore,
    network: NetworkService,
    logger: Logger,
  ): Promise<GitHubPreviewService> {
    const [token, initialCache] = await Promise.all([
      secrets.get(tokenSecretKey).catch(() => undefined),
      loadCache(options.cacheFile, logger),
    ]);
    return new GitHubPreviewService(
      secrets,
      network,
      options.cacheFile,
      options.userAgent,
      token,
      initialCache,
      logger,
    );
  }

  getStatus(): GitHubStatus {
    const now = Date.now();
    if (this.rateLimitedUntil !== null && this.rateLimitedUntil <= now) {
      this.rateLimitedUntil = null;
    }
    return {
      hasToken: Boolean(this.cachedToken),
      rateLimitedUntil: this.rateLimitedUntil,
    };
  }

  /** Stores or clears the optional GitHub Personal Access Token (never logged) and resets caches. */
  async setToken(rawToken: string): Promise<GitHubStatus> {
    const trimmed = rawToken.trim();
    if (trimmed) {
      await this.secrets.set(tokenSecretKey, trimmed);
      this.cachedToken = trimmed;
    } else {
      await this.secrets.delete(tokenSecretKey);
      this.cachedToken = undefined;
    }
    this.rateLimitedUntil = null;
    this.rateLimitRemaining = null;
    this.rateLimitResetAt = null;
    this.cache.clear();
    this.notFoundCache.clear();
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
    await rm(this.cacheFile, { force: true }).catch(() => {});
    return this.getStatus();
  }

  preview(target: GitHubTarget): Promise<GitHubPreviewResult> {
    const speculative = target.speculative === true;
    if (speculative && !this.cachedToken) {
      return Promise.resolve({ status: 'skipped' });
    }

    const key = targetCacheKey(target);
    const now = Date.now();

    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > now) {
      // Refresh LRU order.
      this.cache.delete(key);
      this.cache.set(key, cached);
      if (
        target.kind === 'release' &&
        target.tag &&
        cached.data.kind === 'release' &&
        cached.data.status !== 'prerelease'
      ) {
        const latestKey = latestReleaseCacheKey(target.owner, target.repo);
        const latestCached = this.cache.get(latestKey);
        if (latestCached && latestCached.expiresAt > now && latestCached.data.kind === 'release') {
          const data = reconcileReleaseStatus(cached.data, latestCached.data.tag || null);
          if (data !== cached.data) this.putCache(key, { ...cached, data });
          return Promise.resolve({ status: 'ok', data });
        }
        if (this.isNotFoundActive(latestKey, now, speculative)) {
          const data = reconcileReleaseStatus(cached.data, null);
          if (data !== cached.data) this.putCache(key, { ...cached, data });
          return Promise.resolve({ status: 'ok', data });
        }
        const existing = this.inflight.get(key);
        if (existing) return existing;
        const releaseData = cached.data;
        const task = this.reconcileCachedRelease(
          target.owner,
          target.repo,
          key,
          cached,
          releaseData,
          speculative,
        ).finally(() => {
          this.inflight.delete(key);
        });
        this.inflight.set(key, task);
        return task;
      }
      return Promise.resolve({ status: 'ok', data: cached.data });
    }

    // Reuse an already-cached pull request when resolving `owner/repo#number` as an issue (and vice versa),
    // or a fresh `@latest` release entry when resolving its tag directly.
    if (target.kind === 'issue') {
      const pullKey = `pull:${target.owner.toLowerCase()}/${target.repo.toLowerCase()}#${target.number}`;
      const pullCached = this.cache.get(pullKey);
      if (pullCached && pullCached.expiresAt > now) {
        this.cache.delete(pullKey);
        this.cache.set(pullKey, pullCached);
        return Promise.resolve({ status: 'ok', data: pullCached.data });
      }
    } else if (target.kind === 'pull') {
      const issueKey = `issue:${target.owner.toLowerCase()}/${target.repo.toLowerCase()}#${target.number}`;
      const issueCached = this.cache.get(issueKey);
      if (issueCached && issueCached.expiresAt > now && issueCached.data.kind === 'pull') {
        this.cache.delete(issueKey);
        this.cache.set(issueKey, issueCached);
        return Promise.resolve({ status: 'ok', data: issueCached.data });
      }
    } else if (target.kind === 'release' && target.tag) {
      const latestKey = latestReleaseCacheKey(target.owner, target.repo);
      const latestCached = this.cache.get(latestKey);
      if (
        latestCached &&
        latestCached.expiresAt > now &&
        latestCached.data.kind === 'release' &&
        latestCached.data.tag === target.tag
      ) {
        this.cache.delete(latestKey);
        this.cache.set(latestKey, latestCached);
        return Promise.resolve({ status: 'ok', data: latestCached.data });
      }
    }

    if (this.isNotFoundActive(key, now, speculative)) {
      return Promise.resolve({ status: 'not-found' });
    }

    if (this.rateLimitedUntil !== null) {
      if (this.rateLimitedUntil > now) {
        return Promise.resolve(
          speculative ? { status: 'skipped' } : { status: 'rate-limited', resetAt: this.rateLimitedUntil },
        );
      }
      this.rateLimitedUntil = null;
    }

    if (this.rateLimitResetAt !== null && this.rateLimitResetAt <= now) {
      this.rateLimitRemaining = null;
      this.rateLimitResetAt = null;
    }
    if (speculative && this.rateLimitRemaining !== null && this.rateLimitRemaining <= speculativeRateLimitReserve) {
      return Promise.resolve({ status: 'skipped' });
    }

    const existing = this.inflight.get(key);
    if (existing) return existing;

    const task = this.resolveTarget(target, key, cached).finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, task);
    return task;
  }

  private async resolveTarget(
    target: GitHubTarget,
    key: string,
    stale: CachedEntry | undefined,
  ): Promise<GitHubPreviewResult> {
    const speculative = target.speculative === true;
    const etag = stale?.etag;
    const ttl = ttlFor(target);
    const saveOk = (data: GitHubPreviewData, nextEtag?: string): GitHubPreviewResult => {
      this.notFoundCache.delete(key);
      this.putCache(key, { data, ...(nextEtag ? { etag: nextEtag } : {}), expiresAt: Date.now() + ttl });
      return { status: 'ok', data };
    };
    const handleNotModified = (): GitHubPreviewResult | null => {
      if (!stale) return null;
      this.putCache(key, { ...stale, expiresAt: Date.now() + ttl });
      return { status: 'ok', data: stale.data };
    };

    switch (target.kind) {
      case 'repo': {
        const res = await this.fetchApi(
          `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}`,
          etag,
        );
        if (res.status === 'not-modified') return handleNotModified() ?? { status: 'error' };
        if (res.status === 'not-found') return this.markNotFound(key, speculative);
        if (res.status === 'rate-limited')
          return { status: 'rate-limited', resetAt: res.resetAt ?? Date.now() + 60_000 };
        const raw = asRecord(res.body);
        if (res.status !== 'ok' || !raw) return { status: 'error' };
        return saveOk(mapRepo(raw, target.owner, target.repo), res.etag);
      }

      case 'issue': {
        const res = await this.fetchApi(
          `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/issues/${target.number}`,
          etag,
        );
        if (res.status === 'not-modified') return handleNotModified() ?? { status: 'error' };
        if (res.status === 'not-found') return this.markNotFound(key, speculative);
        if (res.status === 'rate-limited')
          return { status: 'rate-limited', resetAt: res.resetAt ?? Date.now() + 60_000 };
        const raw = asRecord(res.body);
        if (res.status !== 'ok' || !raw) return { status: 'error' };
        // GitHub's issues endpoint also returns PRs; resolve full PR stats when an /issues/:n link points to a PR.
        if (raw.pull_request !== undefined) {
          const prRes = await this.fetchApi(
            `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/pulls/${target.number}`,
          );
          const prRaw = asRecord(prRes.body);
          if (prRes.status === 'ok' && prRaw) {
            return saveOk(mapPull(prRaw, target.owner, target.repo, target.number), prRes.etag);
          }
        }
        return saveOk(mapIssue(raw, target.owner, target.repo, target.number), res.etag);
      }

      case 'pull': {
        const res = await this.fetchApi(
          `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/pulls/${target.number}`,
          etag,
        );
        if (res.status === 'not-modified') return handleNotModified() ?? { status: 'error' };
        if (res.status === 'not-found') return this.markNotFound(key, speculative);
        if (res.status === 'rate-limited')
          return { status: 'rate-limited', resetAt: res.resetAt ?? Date.now() + 60_000 };
        const raw = asRecord(res.body);
        if (res.status !== 'ok' || !raw) return { status: 'error' };
        return saveOk(mapPull(raw, target.owner, target.repo, target.number), res.etag);
      }

      case 'release': {
        const endpoint = target.tag
          ? `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/releases/tags/${encodeURIComponent(target.tag)}`
          : `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/releases/latest`;
        const res = await this.fetchApi(endpoint, etag);
        if (res.status === 'not-modified') {
          if (!stale) return { status: 'error' };
          if (target.tag && stale.data.kind === 'release' && stale.data.status !== 'prerelease') {
            const latestTag = await this.resolveLatestTag(target.owner, target.repo, speculative);
            const data = latestTag === undefined ? stale.data : reconcileReleaseStatus(stale.data, latestTag);
            this.putCache(key, { ...stale, data, expiresAt: Date.now() + ttl });
            return { status: 'ok', data };
          }
          return handleNotModified() ?? { status: 'error' };
        }
        if (res.status === 'not-found') return this.markNotFound(key, speculative);
        if (res.status === 'rate-limited')
          return { status: 'rate-limited', resetAt: res.resetAt ?? Date.now() + 60_000 };
        const raw = asRecord(res.body);
        if (res.status !== 'ok' || !raw) return { status: 'error' };
        const tag = asString(raw.tag_name).trim();
        let isLatest = !target.tag;
        if (target.tag && raw.prerelease !== true && tag) {
          const latestTag = await this.resolveLatestTag(target.owner, target.repo, speculative);
          isLatest = latestTag === tag;
        }
        return saveOk(mapRelease(raw, target.owner, target.repo, isLatest), res.etag);
      }

      case 'commit': {
        const res = await this.fetchApi(
          `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/commits/${encodeURIComponent(target.sha)}`,
          etag,
        );
        if (res.status === 'not-modified') return handleNotModified() ?? { status: 'error' };
        if (res.status === 'not-found') return this.markNotFound(key, speculative);
        if (res.status === 'rate-limited')
          return { status: 'rate-limited', resetAt: res.resetAt ?? Date.now() + 60_000 };
        const raw = asRecord(res.body);
        if (res.status !== 'ok' || !raw) return { status: 'error' };
        return saveOk(mapCommit(raw, target.owner, target.repo, target.sha), res.etag);
      }

      case 'profile': {
        const res = await this.fetchApi(`/users/${encodeURIComponent(target.login)}`, etag);
        if (res.status === 'not-modified') return handleNotModified() ?? { status: 'error' };
        if (res.status === 'not-found') return this.markNotFound(key, speculative);
        if (res.status === 'rate-limited')
          return { status: 'rate-limited', resetAt: res.resetAt ?? Date.now() + 60_000 };
        const raw = asRecord(res.body);
        if (res.status !== 'ok' || !raw) return { status: 'error' };
        return saveOk(mapProfile(raw, target.login), res.etag);
      }
    }
  }

  private isNotFoundActive(key: string, now: number, speculative: boolean): boolean {
    const negative = this.notFoundCache.get(key);
    if (negative === undefined) return false;
    if (negative.expiresAt <= now) {
      this.notFoundCache.delete(key);
      return false;
    }
    if (speculative || !negative.speculative) return true;
    // Explicit URLs only honor a speculative 404 for the shorter explicit negative TTL.
    const explicitExpiry = negative.expiresAt - ttlSpeculativeNotFoundMs + ttlNotFoundMs;
    return explicitExpiry > now;
  }

  /**
   * Resolves the repository's latest release tag via the shared `@latest` preview cache. Returns the tag string when
   * known, `null` when the repository has no published non-prerelease release, or `undefined` when unavailable.
   */
  private async resolveLatestTag(
    owner: string,
    repo: string,
    speculative: boolean,
  ): Promise<string | null | undefined> {
    const result = await this.preview({
      kind: 'release',
      owner,
      repo,
      ...(speculative ? { speculative: true } : {}),
    });
    if (result.status === 'ok' && result.data.kind === 'release') {
      return result.data.tag || null;
    }
    if (result.status === 'not-found') {
      return null;
    }
    return undefined;
  }

  private async reconcileCachedRelease(
    owner: string,
    repo: string,
    key: string,
    cached: CachedEntry,
    release: GitHubReleasePreview,
    speculative: boolean,
  ): Promise<GitHubPreviewResult> {
    const latestTag = await this.resolveLatestTag(owner, repo, speculative);
    if (latestTag === undefined) return { status: 'ok', data: release };
    const data = reconcileReleaseStatus(release, latestTag);
    if (data !== release && this.cache.get(key) === cached) {
      this.putCache(key, { ...cached, data });
    }
    return { status: 'ok', data };
  }

  private markNotFound(key: string, speculative: boolean): GitHubPreviewResult {
    const ttl = speculative ? ttlSpeculativeNotFoundMs : ttlNotFoundMs;
    this.notFoundCache.delete(key);
    this.notFoundCache.set(key, {
      expiresAt: Date.now() + ttl,
      ...(speculative ? { speculative: true } : {}),
    });
    while (this.notFoundCache.size > maxNotFoundEntries) {
      const oldest = this.notFoundCache.keys().next().value;
      if (oldest === undefined) break;
      this.notFoundCache.delete(oldest);
    }
    this.scheduleSave();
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
    const now = Date.now();
    const snapshot = [...this.cache.entries()];
    const notFoundSnapshot = [...this.notFoundCache.entries()].filter(([, entry]) => entry.expiresAt > now);
    this.pendingSave = this.pendingSave.then(async () => {
      try {
        await mkdir(dirname(this.cacheFile), { recursive: true });
        await writeFile(
          this.cacheFile,
          `${JSON.stringify({ entries: snapshot, notFound: notFoundSnapshot })}\n`,
          'utf8',
        );
      } catch (error) {
        this.logger.warn('Failed to persist GitHub preview cache', error);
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

  private async fetchApi(path: string, etag?: string): Promise<FetchResult> {
    if (this.abortController.signal.aborted) return { status: 'error' };
    await this.acquireSlot();
    try {
      const now = Date.now();
      if (this.rateLimitedUntil !== null && this.rateLimitedUntil > now) {
        return { status: 'rate-limited', resetAt: this.rateLimitedUntil };
      }

      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': this.userAgent,
      };
      if (this.cachedToken) headers.Authorization = `Bearer ${this.cachedToken}`;
      if (etag) headers['If-None-Match'] = etag;

      const signal = AbortSignal.any([this.abortController.signal, AbortSignal.timeout(requestTimeoutMs)]);
      const response = await this.network.fetch(`${apiOrigin}${path}`, { headers, signal });

      const remaining = response.headers.get('x-ratelimit-remaining');
      const resetHeader = response.headers.get('x-ratelimit-reset');
      const resetAt = resetHeader && /^\d+$/.test(resetHeader) ? Number(resetHeader) * 1000 : Date.now() + 60_000;
      if (remaining && /^\d+$/.test(remaining)) {
        this.rateLimitRemaining = Number(remaining);
        this.rateLimitResetAt = resetAt;
      }

      if (response.status === 304) {
        return { status: 'not-modified' };
      }
      if (response.status === 429 || (response.status === 403 && remaining === '0')) {
        this.rateLimitedUntil = resetAt;
        return { status: 'rate-limited', resetAt };
      }
      if (response.status === 404 || response.status === 401 || response.status === 403 || response.status === 451) {
        return { status: 'not-found' };
      }
      if (!response.ok) {
        return { status: 'error' };
      }
      if (remaining === '0') {
        this.rateLimitedUntil = resetAt;
      }
      const body: unknown = await response.json();
      const nextEtag = response.headers.get('etag') ?? undefined;
      return { status: 'ok', body, ...(nextEtag ? { etag: nextEtag } : {}) };
    } catch {
      return { status: 'error' };
    } finally {
      this.releaseSlot();
    }
  }

  /** Clears cached GitHub link previews from memory and disk without affecting the saved token. */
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

async function loadCache(file: string, logger: Logger): Promise<LoadedCache> {
  const entries = new Map<string, CachedEntry>();
  const notFound = new Map<string, NotFoundEntry>();
  try {
    const text = await readFile(file, 'utf8');
    const parsed = asRecord(JSON.parse(text));
    const rawEntries = parsed?.entries;
    if (Array.isArray(rawEntries)) {
      for (const item of rawEntries) {
        if (!Array.isArray(item) || item.length !== 2) continue;
        const [key, entry] = item;
        const record = asRecord(entry);
        const data = asRecord(record?.data);
        if (
          typeof key !== 'string' ||
          !record ||
          !data ||
          typeof data.kind !== 'string' ||
          !validPreviewKinds.has(data.kind)
        )
          continue;
        if (typeof record.expiresAt !== 'number') continue;
        entries.set(key, {
          data: data as unknown as GitHubPreviewData,
          ...(typeof record.etag === 'string' ? { etag: record.etag } : {}),
          expiresAt: record.expiresAt,
        });
        if (entries.size >= maxCacheEntries) break;
      }
    }
    const rawNotFound = parsed?.notFound;
    if (Array.isArray(rawNotFound)) {
      const now = Date.now();
      for (const item of rawNotFound) {
        if (!Array.isArray(item) || item.length !== 2) continue;
        const [key, entry] = item;
        const record = asRecord(entry);
        if (typeof key !== 'string' || !record || typeof record.expiresAt !== 'number' || record.expiresAt <= now) {
          continue;
        }
        notFound.set(key, {
          expiresAt: record.expiresAt,
          ...(record.speculative === true ? { speculative: true } : {}),
        });
        if (notFound.size >= maxNotFoundEntries) break;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('Failed to load GitHub preview cache; starting empty', error);
    }
  }
  return { entries, notFound };
}
