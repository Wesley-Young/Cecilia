import {
  abortError,
  type FetchLike,
  type PackageManifest,
  throwIfAborted,
  type UpdateSource,
  type VelopackAsset,
  type VelopackAssetFeed,
} from './types.ts';

import { copyFile, open, rm } from 'node:fs/promises';
import { join } from 'node:path';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function ciGet(record: Record<string, unknown>, key: string): unknown {
  if (key in record) return record[key];
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(record)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** Parses a `releases.<channel>.json` payload case-insensitively, matching Velopack's `VelopackAssetFeed`. */
export function parseAssetFeed(raw: unknown): VelopackAssetFeed {
  const root = asRecord(raw);
  if (!root) return { Assets: [] };
  const rawAssets = ciGet(root, 'Assets');
  if (!Array.isArray(rawAssets)) return { Assets: [] };
  const assets: VelopackAsset[] = [];
  for (const item of rawAssets) {
    const rec = asRecord(item);
    if (!rec) continue;
    assets.push({
      PackageId: asString(ciGet(rec, 'PackageId')),
      Version: asString(ciGet(rec, 'Version')),
      Type: asString(ciGet(rec, 'Type')),
      FileName: asString(ciGet(rec, 'FileName')),
      SHA1: asString(ciGet(rec, 'SHA1')),
      SHA256: asString(ciGet(rec, 'SHA256')),
      Size: asNumber(ciGet(rec, 'Size')),
      NotesMarkdown: asString(ciGet(rec, 'NotesMarkdown')),
      NotesHtml: asString(ciGet(rec, 'NotesHtml')),
    });
  }
  return { Assets: assets };
}

function combineSignalWithTimeout(
  signal: AbortSignal | undefined,
  timeoutMs: number | undefined,
): AbortSignal | undefined {
  const signals: AbortSignal[] = [];
  if (signal) signals.push(signal);
  if (timeoutMs !== undefined && timeoutMs > 0) signals.push(AbortSignal.timeout(timeoutMs));
  if (signals.length === 0) return undefined;
  if (signals.length === 1) return signals[0];
  return AbortSignal.any(signals);
}

/** Streams a `fetch` response body to `localFile` with cancellation and progress reporting. */
async function streamUrlToFile(
  fetchImpl: FetchLike,
  url: string,
  headers: Record<string, string>,
  localFile: string,
  expectedSize: number,
  onProgress: ((percent: number) => void) | undefined,
  signal: AbortSignal | undefined,
): Promise<void> {
  throwIfAborted(signal);
  const response = await fetchImpl(url, { headers, signal });
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download ${url}: HTTP ${response.status}`);
  }

  const headerLen = Number(response.headers.get('content-length'));
  const total = Number.isFinite(headerLen) && headerLen > 0 ? headerLen : Math.max(expectedSize, 0);

  const handle = await open(localFile, 'w');
  const reader = response.body.getReader();
  let downloaded = 0;
  let lastPercent = 0;
  let lastEmitAt = 0;
  const onAbort = () => {
    void reader.cancel(abortError(signal)).catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    while (true) {
      throwIfAborted(signal);
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      let written = 0;
      while (written < value.byteLength) {
        const { bytesWritten } = await handle.write(value, written, value.byteLength - written);
        if (bytesWritten <= 0) throw new Error(`Short write while downloading to ${localFile}`);
        written += bytesWritten;
      }

      downloaded += value.byteLength;
      if (total > 0 && onProgress) {
        const percent = Math.min(100, Math.floor((downloaded / total) * 100));
        const now = Date.now();
        if (percent > lastPercent && (percent === 100 || now - lastEmitAt >= 50)) {
          lastPercent = percent;
          lastEmitAt = now;
          onProgress(percent);
        }
      }
    }
    if (onProgress && lastPercent < 100) onProgress(100);
  } catch (error) {
    await reader.cancel().catch(() => {});
    await handle.close().catch(() => {});
    await rm(localFile, { force: true }).catch(() => {});
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader.releaseLock();
    await handle.close().catch(() => {});
  }
}

export interface HttpSourceOptions {
  headers?: Record<string, string>;
  fetch?: FetchLike;
  /** Optional timeout in milliseconds for metadata (`releases.*.json`) requests (default `20_000`). */
  metadataTimeoutMs?: number;
}

/** Retrieves Velopack feeds and assets from a static HTTP(S) host. */
export class HttpSource implements UpdateSource {
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;
  private readonly fetchImpl: FetchLike;
  private readonly metadataTimeoutMs: number;

  constructor(url: string, options?: HttpSourceOptions) {
    this.baseUrl = url.endsWith('/') ? url : `${url}/`;
    this.headers = { ...options?.headers };
    this.fetchImpl = options?.fetch ?? globalThis.fetch;
    this.metadataTimeoutMs = options?.metadataTimeoutMs ?? 20_000;
  }

  async getReleaseFeed(
    channel: string,
    manifest: PackageManifest,
    stagedUserId: string,
    signal?: AbortSignal,
  ): Promise<VelopackAssetFeed> {
    const feedUrl = new URL(`releases.${channel}.json`, this.baseUrl);
    feedUrl.searchParams.set('localVersion', manifest.version);
    feedUrl.searchParams.set('id', manifest.id);
    feedUrl.searchParams.set('stagingId', stagedUserId);

    const effectiveSignal = combineSignalWithTimeout(signal, this.metadataTimeoutMs);
    const res = await this.fetchImpl(feedUrl.href, { headers: this.headers, signal: effectiveSignal });
    if (!res.ok) {
      throw new Error(`Failed to fetch release feed (${feedUrl.href}): HTTP ${res.status}`);
    }
    return parseAssetFeed(await res.json());
  }

  async downloadReleaseEntry(
    asset: VelopackAsset,
    localFile: string,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const assetUrl = new URL(asset.FileName, this.baseUrl).href;
    await streamUrlToFile(this.fetchImpl, assetUrl, this.headers, localFile, asset.Size, onProgress, signal);
  }
}

interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
}

interface GitHubReleaseRecord {
  draft: boolean;
  prerelease: boolean;
  assets: GitHubReleaseAsset[];
}

function parseGitHubRepo(repoUrl: string): { owner: string; repo: string } {
  const parsed = new URL(repoUrl);
  const segments = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/');
  const owner = segments[0];
  const repo = segments[1]?.replace(/\.git$/, '');
  if (!owner || !repo) throw new Error(`Invalid GitHub repository URL: ${repoUrl}`);
  return { owner, repo };
}

function parseGitHubReleases(raw: unknown): GitHubReleaseRecord[] {
  if (!Array.isArray(raw)) return [];
  const releases: GitHubReleaseRecord[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const assets: GitHubReleaseAsset[] = [];
    if (Array.isArray(rec.assets)) {
      for (const rawAsset of rec.assets) {
        const asset = asRecord(rawAsset);
        if (!asset) continue;
        const name = typeof asset.name === 'string' ? asset.name : '';
        const url = typeof asset.browser_download_url === 'string' ? asset.browser_download_url : '';
        if (name && url.startsWith('https://')) {
          assets.push({ name, browser_download_url: url });
        }
      }
    }
    releases.push({
      draft: rec.draft === true,
      prerelease: rec.prerelease === true,
      assets,
    });
  }
  return releases;
}

export interface GitHubReleasesSourceOptions {
  /** Whether prerelease GitHub Releases are eligible (default `false`). */
  prerelease?: boolean;
  /** Optional GitHub personal access token for higher API rate limits. */
  accessToken?: string;
  /** Custom User-Agent header sent to GitHub API and asset downloads. */
  userAgent?: string;
  /** Custom `fetch` implementation (e.g. Electron `Session.fetch` for OS/custom proxy support). */
  fetch?: FetchLike;
  /** Timeout in milliseconds for GitHub API & feed JSON requests (default `20_000`). */
  metadataTimeoutMs?: number;
}

/**
 * Retrieves Velopack feeds and assets directly from GitHub Releases using the caller's `fetch` implementation
 * (no localhost loopback bridge required).
 */
export class GitHubReleasesSource implements UpdateSource {
  private readonly owner: string;
  private readonly repo: string;
  private readonly accessToken: string | undefined;
  private readonly userAgent: string;
  private readonly fetchImpl: FetchLike;
  private readonly metadataTimeoutMs: number;
  private readonly assetUrls = new Map<string, string>();
  private allowPrerelease: boolean;

  constructor(repoUrl: string, options?: GitHubReleasesSourceOptions) {
    const { owner, repo } = parseGitHubRepo(repoUrl);
    this.owner = owner;
    this.repo = repo;
    this.allowPrerelease = options?.prerelease ?? false;
    this.accessToken = options?.accessToken;
    this.userAgent = options?.userAgent ?? 'velopack-ts';
    this.fetchImpl = options?.fetch ?? globalThis.fetch;
    this.metadataTimeoutMs = options?.metadataTimeoutMs ?? 20_000;
  }

  setAllowPrerelease(allow: boolean): void {
    this.allowPrerelease = allow;
  }

  private apiHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': this.userAgent,
    };
    if (this.accessToken) headers.Authorization = `Bearer ${this.accessToken}`;
    return headers;
  }

  private assetHeaders(): Record<string, string> {
    const headers: Record<string, string> = { 'User-Agent': this.userAgent };
    if (this.accessToken) headers.Authorization = `Bearer ${this.accessToken}`;
    return headers;
  }

  async getReleaseFeed(
    channel: string,
    _manifest: PackageManifest,
    _stagedUserId: string,
    signal?: AbortSignal,
  ): Promise<VelopackAssetFeed> {
    const effectiveSignal = combineSignalWithTimeout(signal, this.metadataTimeoutMs);
    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/releases?per_page=20`;
    const apiRes = await this.fetchImpl(apiUrl, { headers: this.apiHeaders(), signal: effectiveSignal });

    if (!apiRes.ok) {
      const remaining = apiRes.headers.get('x-ratelimit-remaining');
      const rateLimited = apiRes.status === 429 || (apiRes.status === 403 && remaining === '0');
      throw new Error(
        rateLimited ? `GitHub API rate limit exceeded (${apiRes.status})` : `GitHub API HTTP ${apiRes.status}`,
      );
    }

    const releases = parseGitHubReleases(await apiRes.json());
    const feedFileName = `releases.${channel}.json`;
    this.assetUrls.clear();
    let feedAssetUrl: string | undefined;

    for (const release of releases) {
      if (release.draft) continue;
      if (!this.allowPrerelease && release.prerelease) continue;
      for (const asset of release.assets) {
        if (!this.assetUrls.has(asset.name)) {
          this.assetUrls.set(asset.name, asset.browser_download_url);
        }
        if (!feedAssetUrl && asset.name === feedFileName) {
          feedAssetUrl = asset.browser_download_url;
        }
      }
    }

    if (!feedAssetUrl) return { Assets: [] };

    const feedRes = await this.fetchImpl(feedAssetUrl, { headers: this.assetHeaders(), signal: effectiveSignal });
    if (!feedRes.ok) {
      throw new Error(`Failed to download ${feedFileName}: HTTP ${feedRes.status}`);
    }
    return parseAssetFeed(await feedRes.json());
  }

  async downloadReleaseEntry(
    asset: VelopackAsset,
    localFile: string,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const downloadUrl = this.assetUrls.get(asset.FileName);
    if (!downloadUrl) {
      throw new Error(`GitHub release asset not found: ${asset.FileName}`);
    }
    await streamUrlToFile(this.fetchImpl, downloadUrl, this.assetHeaders(), localFile, asset.Size, onProgress, signal);
  }
}

/** Retrieves Velopack feeds and packages from a local directory (useful for testing and offline updates). */
export class FileSource implements UpdateSource {
  private readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  async getReleaseFeed(
    channel: string,
    _manifest: PackageManifest,
    _stagedUserId: string,
    signal?: AbortSignal,
  ): Promise<VelopackAssetFeed> {
    throwIfAborted(signal);
    const { readFile } = await import('node:fs/promises');
    const feedPath = join(this.directory, `releases.${channel}.json`);
    const raw = await readFile(feedPath, { encoding: 'utf8', signal });
    return parseAssetFeed(JSON.parse(raw));
  }

  async downloadReleaseEntry(
    asset: VelopackAsset,
    localFile: string,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    throwIfAborted(signal);
    await copyFile(join(this.directory, asset.FileName), localFile);
    onProgress?.(100);
  }
}
