import { type Logger, serviceToken } from '@fraqjs/kernel';

import { definePlugin } from '#main/context.ts';
import { NetworkService } from '#main/plugins/network/service.ts';
import { SecretStore } from '#main/plugins/secrets/service.ts';
import type {
  GitHubBlobPreview,
  GitHubCommitPreview,
  GitHubIssuePreview,
  GitHubPreviewData,
  GitHubPreviewResult,
  GitHubProfilePreview,
  GitHubPullPreview,
  GitHubReleasePreview,
  GitHubRepoPreview,
  GitHubSnippetLine,
  GitHubStatus,
  GitHubTarget,
} from './schema.ts';

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const apiOrigin = 'https://api.github.com';
const tokenSecretKey = 'github-preview-token';
const maxCacheEntries = 200;
const maxConcurrency = 3;
const requestTimeoutMs = 8_000;
const maxBlobBytes = 512 * 1024;
const maxRangeLines = 8;
const defaultFileLines = 4;
const singleLineContext = 4;
const saveDebounceMs = 1_500;

const ttlDefaultMs = 15 * 60 * 1000;
const ttlImmutableMs = 60 * 60 * 1000;
const ttlNotFoundMs = 10 * 60 * 1000;

const branchPrefixes = new Set([
  'feat',
  'feature',
  'fix',
  'bugfix',
  'chore',
  'refactor',
  'docs',
  'release',
  'hotfix',
  'dependabot',
  'renovate',
]);

interface CachedEntry {
  data: GitHubPreviewData;
  etag?: string;
  expiresAt: number;
}

interface FetchResult {
  status: 'ok' | 'not-modified' | 'not-found' | 'rate-limited' | 'error';
  body?: unknown;
  etag?: string;
  resetAt?: number;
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
      return `release:${target.owner.toLowerCase()}/${target.repo.toLowerCase()}:${target.tag ?? '@latest'}`;
    case 'commit':
      return `commit:${target.owner.toLowerCase()}/${target.repo.toLowerCase()}@${target.sha.toLowerCase()}`;
    case 'blob':
      return `blob:${target.owner.toLowerCase()}/${target.repo.toLowerCase()}:${target.ref}:${target.path}:${target.startLine ?? ''}:${target.endLine ?? ''}`;
    case 'profile':
      return `profile:${target.login.toLowerCase()}`;
  }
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

/** Dedents a slice of source lines so deeply indented snippets stay legible inside a compact card. */
function dedentLines(lines: GitHubSnippetLine[]): GitHubSnippetLine[] {
  const expanded = lines.map((line) => ({
    number: line.number,
    text: line.text.replace(/\t/g, '  '),
  }));
  let minIndent = Number.POSITIVE_INFINITY;
  for (const line of expanded) {
    if (line.text.trim().length === 0) continue;
    const match = /^ */.exec(line.text);
    const indent = match ? match[0].length : 0;
    if (indent < minIndent) minIndent = indent;
  }
  if (!Number.isFinite(minIndent) || minIndent < 2) return expanded;
  return expanded.map((line) => ({
    number: line.number,
    text: line.text.length >= minIndent ? line.text.slice(minIndent) : line.text.trimStart(),
  }));
}

function encodePathSegments(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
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

function mapBlob(
  raw: Record<string, unknown>,
  owner: string,
  repo: string,
  ref: string,
  path: string,
  startLine?: number,
  endLine?: number,
): GitHubBlobPreview | null {
  if (asString(raw.type) !== 'file') return null;
  if (asNumber(raw.size) > maxBlobBytes) return null;
  if (asString(raw.encoding) !== 'base64') return null;
  const encoded = asString(raw.content);
  if (!encoded) return null;
  const buffer = Buffer.from(encoded.replace(/\s+/g, ''), 'base64');
  if (buffer.byteLength > maxBlobBytes) return null;
  // Skip binary files (NUL byte in the first 4 KB).
  const probeLength = Math.min(buffer.byteLength, 4096);
  for (let i = 0; i < probeLength; i++) {
    if (buffer[i] === 0) return null;
  }
  const text = buffer.toString('utf8').replace(/\r\n?/g, '\n');
  const allLines = text.split('\n');
  if (allLines.length > 1 && allLines.at(-1) === '') allLines.pop();
  const totalLines = allLines.length;
  if (totalLines === 0) return null;

  let sliceStart: number;
  let sliceEnd: number;
  let remainingLines = 0;
  let normalizedStart: number | undefined;
  let normalizedEnd: number | undefined;

  if (startLine !== undefined) {
    normalizedStart = Math.min(Math.max(1, startLine), totalLines);
    if (endLine !== undefined && endLine >= normalizedStart) {
      normalizedEnd = Math.min(endLine, totalLines);
      sliceStart = normalizedStart;
      sliceEnd = Math.min(normalizedEnd, sliceStart + maxRangeLines - 1);
      remainingLines = Math.max(0, normalizedEnd - sliceEnd);
    } else {
      sliceStart = normalizedStart;
      sliceEnd = Math.min(totalLines, sliceStart + singleLineContext - 1);
    }
  } else {
    sliceStart = 1;
    sliceEnd = Math.min(totalLines, defaultFileLines);
    remainingLines = Math.max(0, totalLines - sliceEnd);
  }

  const lines: GitHubSnippetLine[] = [];
  for (let lineNumber = sliceStart; lineNumber <= sliceEnd; lineNumber++) {
    lines.push({ number: lineNumber, text: allLines[lineNumber - 1] ?? '' });
  }

  const baseUrl = safeHttpsUrl(raw.html_url, `https://github.com/${owner}/${repo}/blob/${ref}/${path}`);
  const anchor =
    normalizedStart !== undefined
      ? normalizedEnd !== undefined && normalizedEnd !== normalizedStart
        ? `#L${normalizedStart}-L${normalizedEnd}`
        : `#L${normalizedStart}`
      : '';

  return {
    kind: 'blob',
    owner,
    repo,
    ref,
    path,
    ...(normalizedStart !== undefined ? { startLine: normalizedStart } : {}),
    ...(normalizedEnd !== undefined ? { endLine: normalizedEnd } : {}),
    lines: dedentLines(lines),
    totalLines,
    remainingLines,
    htmlUrl: `${baseUrl}${anchor}`,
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
  private readonly notFoundCache = new Map<string, number>();
  private readonly latestTags = new Map<string, string>();
  private readonly inflight = new Map<string, Promise<GitHubPreviewResult>>();
  private readonly waitQueue: Array<() => void> = [];
  private readonly abortController = new AbortController();
  private activeRequests = 0;
  private cachedToken: string | undefined;
  private rateLimitedUntil: number | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingSave: Promise<void> = Promise.resolve();

  constructor(
    secrets: SecretStore,
    network: NetworkService,
    cacheFile: string,
    userAgent: string,
    initialToken: string | undefined,
    initialCache: Map<string, CachedEntry>,
    logger: Logger,
  ) {
    this.secrets = secrets;
    this.network = network;
    this.cacheFile = cacheFile;
    this.userAgent = userAgent;
    this.cachedToken = initialToken;
    this.logger = logger;
    for (const [key, entry] of initialCache) {
      this.cache.set(key, entry);
      if (entry.data.kind === 'release' && entry.data.status === 'latest') {
        this.latestTags.set(`${entry.data.owner.toLowerCase()}/${entry.data.repo.toLowerCase()}`, entry.data.tag);
      }
    }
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
    this.cache.clear();
    this.notFoundCache.clear();
    this.latestTags.clear();
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
    await rm(this.cacheFile, { force: true }).catch(() => {});
    return this.getStatus();
  }

  preview(target: GitHubTarget): Promise<GitHubPreviewResult> {
    const key = targetCacheKey(target);
    const now = Date.now();

    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > now) {
      // Refresh LRU order.
      this.cache.delete(key);
      this.cache.set(key, cached);
      return Promise.resolve({ status: 'ok', data: cached.data });
    }

    const negativeExpiry = this.notFoundCache.get(key);
    if (negativeExpiry !== undefined) {
      if (negativeExpiry > now) return Promise.resolve({ status: 'not-found' });
      this.notFoundCache.delete(key);
    }

    if (this.rateLimitedUntil !== null) {
      if (this.rateLimitedUntil > now) {
        return Promise.resolve({ status: 'rate-limited', resetAt: this.rateLimitedUntil });
      }
      this.rateLimitedUntil = null;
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
    const etag = stale?.etag;
    const ttl = ttlFor(target);
    const saveOk = (data: GitHubPreviewData, nextEtag?: string): GitHubPreviewResult => {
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
        if (res.status === 'not-found') return this.markNotFound(key);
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
        if (res.status === 'not-found') return this.markNotFound(key);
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
        if (res.status === 'not-found') return this.markNotFound(key);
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
        if (res.status === 'not-modified') return handleNotModified() ?? { status: 'error' };
        if (res.status === 'not-found') return this.markNotFound(key);
        if (res.status === 'rate-limited')
          return { status: 'rate-limited', resetAt: res.resetAt ?? Date.now() + 60_000 };
        const raw = asRecord(res.body);
        if (res.status !== 'ok' || !raw) return { status: 'error' };
        const repoSlug = `${target.owner.toLowerCase()}/${target.repo.toLowerCase()}`;
        const tag = asString(raw.tag_name).trim();
        if (!target.tag && tag) this.latestTags.set(repoSlug, tag);
        const isLatest = !target.tag || (Boolean(tag) && this.latestTags.get(repoSlug) === tag);
        return saveOk(mapRelease(raw, target.owner, target.repo, isLatest), res.etag);
      }

      case 'commit': {
        const res = await this.fetchApi(
          `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/commits/${encodeURIComponent(target.sha)}`,
          etag,
        );
        if (res.status === 'not-modified') return handleNotModified() ?? { status: 'error' };
        if (res.status === 'not-found') return this.markNotFound(key);
        if (res.status === 'rate-limited')
          return { status: 'rate-limited', resetAt: res.resetAt ?? Date.now() + 60_000 };
        const raw = asRecord(res.body);
        if (res.status !== 'ok' || !raw) return { status: 'error' };
        return saveOk(mapCommit(raw, target.owner, target.repo, target.sha), res.etag);
      }

      case 'blob': {
        let ref = target.ref;
        let path = target.path;
        let res = await this.fetchApi(
          `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/contents/${encodePathSegments(path)}?ref=${encodeURIComponent(ref)}`,
          etag,
        );
        // Handle common slash-separated branch names like `feat/toolbox` on a single fallback try.
        if (res.status === 'not-found' && branchPrefixes.has(ref.toLowerCase()) && path.includes('/')) {
          const slash = path.indexOf('/');
          ref = `${ref}/${path.slice(0, slash)}`;
          path = path.slice(slash + 1);
          res = await this.fetchApi(
            `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/contents/${encodePathSegments(path)}?ref=${encodeURIComponent(ref)}`,
          );
        }
        if (res.status === 'not-modified') return handleNotModified() ?? { status: 'error' };
        if (res.status === 'not-found') return this.markNotFound(key);
        if (res.status === 'rate-limited')
          return { status: 'rate-limited', resetAt: res.resetAt ?? Date.now() + 60_000 };
        const raw = asRecord(res.body);
        if (res.status !== 'ok' || !raw) return { status: 'error' };
        const mapped = mapBlob(raw, target.owner, target.repo, ref, path, target.startLine, target.endLine);
        if (!mapped) return this.markNotFound(key);
        return saveOk(mapped, res.etag);
      }

      case 'profile': {
        const res = await this.fetchApi(`/users/${encodeURIComponent(target.login)}`, etag);
        if (res.status === 'not-modified') return handleNotModified() ?? { status: 'error' };
        if (res.status === 'not-found') return this.markNotFound(key);
        if (res.status === 'rate-limited')
          return { status: 'rate-limited', resetAt: res.resetAt ?? Date.now() + 60_000 };
        const raw = asRecord(res.body);
        if (res.status !== 'ok' || !raw) return { status: 'error' };
        return saveOk(mapProfile(raw, target.login), res.etag);
      }
    }
  }

  private markNotFound(key: string): GitHubPreviewResult {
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
      const data = asRecord(record?.data);
      if (typeof key !== 'string' || !record || !data || typeof data.kind !== 'string') continue;
      if (typeof record.expiresAt !== 'number') continue;
      result.set(key, {
        data: data as unknown as GitHubPreviewData,
        ...(typeof record.etag === 'string' ? { etag: record.etag } : {}),
        expiresAt: record.expiresAt,
      });
      if (result.size >= maxCacheEntries) break;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('Failed to load GitHub preview cache; starting empty', error);
    }
  }
  return result;
}

export const GitHubPreviewPlugin = definePlugin({
  name: 'github-preview',
  inject: { secrets: SecretStore, network: NetworkService },
  provides: [GitHubPreviewService],
  async apply(ctx, options: { cacheFile: string; userAgent: string }) {
    const [token, initialCache] = await Promise.all([
      ctx.secrets.get(tokenSecretKey).catch(() => undefined),
      loadCache(options.cacheFile, ctx.logger),
    ]);
    ctx.provide(
      GitHubPreviewService,
      new GitHubPreviewService(
        ctx.secrets,
        ctx.network,
        options.cacheFile,
        options.userAgent,
        token,
        initialCache,
        ctx.logger,
      ),
    );
  },
});
