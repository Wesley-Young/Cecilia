import type { Logger } from '@fraqjs/kernel';
import { type ProxyConfig, type Session, session } from 'electron';

import { normalizeUpdateProxyUrl, type UpdateProxyMode } from '#main/plugins/prefs/service.ts';

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';

export interface BridgeProxyOptions {
  mode: UpdateProxyMode;
  url: string;
}

export interface BridgeEndpoint {
  baseUrl: string;
  token: string;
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

const metadataTimeoutMs = 20_000;
const feedFilePattern = /^releases\.[A-Za-z0-9._-]+\.json$/;
const updaterPartition = 'cecilia-updater';

function parseGitHubRepo(repoUrl: string): { owner: string; repo: string } {
  const parsed = new URL(repoUrl);
  const segments = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/');
  const owner = segments[0];
  const repo = segments[1]?.replace(/\.git$/, '');
  if (!owner || !repo) throw new Error(`Invalid GitHub repository URL: ${repoUrl}`);
  return { owner, repo };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseReleases(raw: unknown): GitHubReleaseRecord[] {
  if (!Array.isArray(raw)) return [];
  const releases: GitHubReleaseRecord[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (!record) continue;
    const assets: GitHubReleaseAsset[] = [];
    if (Array.isArray(record.assets)) {
      for (const rawAsset of record.assets) {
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
      draft: record.draft === true,
      prerelease: record.prerelease === true,
      assets,
    });
  }
  return releases;
}

function proxyConfigFor(options: BridgeProxyOptions): ProxyConfig {
  if (options.mode === 'direct') return { mode: 'direct' };
  if (options.mode === 'custom') {
    const normalized = normalizeUpdateProxyUrl(options.url);
    if (normalized) return { mode: 'fixed_servers', proxyRules: normalized };
  }
  return { mode: 'system' };
}

/**
 * Localhost HTTP bridge that translates Velopack `HttpSource` requests into GitHub Releases fetches through a
 * dedicated Electron `Session`, giving Velopack full OS proxy, PAC, HTTP, and SOCKS5 support without touching
 * `session.defaultSession` or `process.env`.
 */
export class GitHubUpdateBridge {
  private readonly owner: string;
  private readonly repo: string;
  private readonly userAgent: string;
  private readonly logger: Logger;
  private readonly token = randomBytes(32).toString('hex');
  private readonly tokenBytes = Buffer.from(`Bearer ${this.token}`, 'utf8');
  private readonly assetUrls = new Map<string, string>();
  private readonly abortController = new AbortController();
  private netSession: Session | undefined;
  private server: Server | undefined;
  private baseUrl: string | undefined;
  private startPromise: Promise<BridgeEndpoint> | undefined;
  private proxyChain: Promise<void> = Promise.resolve();
  private proxyOptions: BridgeProxyOptions;
  private allowPrerelease: boolean;
  private lastError: string | null = null;
  private disposed = false;

  constructor(
    repoUrl: string,
    userAgent: string,
    initialPrerelease: boolean,
    initialProxy: BridgeProxyOptions,
    logger: Logger,
  ) {
    const { owner, repo } = parseGitHubRepo(repoUrl);
    this.owner = owner;
    this.repo = repo;
    this.userAgent = userAgent;
    this.allowPrerelease = initialPrerelease;
    this.proxyOptions = { ...initialProxy };
    this.logger = logger;
  }

  /** Ensures the loopback server is listening and any pending proxy configuration has been applied. */
  async ensureReady(): Promise<BridgeEndpoint> {
    if (this.disposed) throw new Error('Update bridge has been disposed');
    if (!this.startPromise) {
      this.startPromise = this.startInternal();
    }
    const endpoint = await this.startPromise;
    await this.proxyChain;
    return endpoint;
  }

  setAllowPrerelease(allow: boolean) {
    this.allowPrerelease = allow;
  }

  /** Updates the isolated Electron session's proxy rules and drops stale connections. */
  setProxy(next: BridgeProxyOptions) {
    if (next.mode === this.proxyOptions.mode && next.url === this.proxyOptions.url) return;
    this.proxyOptions = { ...next };
    if (!this.netSession || this.disposed) return;
    const targetSession = this.netSession;
    const config = proxyConfigFor(next);
    this.proxyChain = this.proxyChain
      .then(async () => {
        if (this.disposed) return;
        await targetSession.setProxy(config);
        await targetSession.closeAllConnections();
      })
      .catch((error: unknown) => {
        this.logger.warn('Failed to apply update proxy configuration', error);
      });
  }

  clearLastError() {
    this.lastError = null;
  }

  consumeLastError(): string | null {
    const error = this.lastError;
    this.lastError = null;
    return error;
  }

  private async startInternal(): Promise<BridgeEndpoint> {
    const netSession = session.fromPartition(updaterPartition);
    this.netSession = netSession;
    await netSession.setProxy(proxyConfigFor(this.proxyOptions));

    const server = createServer((req, res) => {
      void this.handleRequest(req, res).catch((error: unknown) => {
        this.logger.warn('Unhandled error in update bridge', error);
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        }
        if (!res.writableEnded) res.end('Internal update bridge error');
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });

    const address = server.address() as AddressInfo | null;
    if (!address) {
      server.close();
      throw new Error('Failed to bind local update bridge');
    }

    this.server = server;
    this.baseUrl = `http://127.0.0.1:${address.port}`;
    return { baseUrl: this.baseUrl, token: this.token };
  }

  private isAuthorized(req: IncomingMessage): boolean {
    const header = req.headers.authorization;
    if (typeof header !== 'string') return false;
    const actual = Buffer.from(header, 'utf8');
    return actual.length === this.tokenBytes.length && timingSafeEqual(actual, this.tokenBytes);
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.isAuthorized(req)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    let fileName: string;
    try {
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      fileName = decodeURIComponent(parsed.pathname.slice(1));
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    if (!fileName || fileName.includes('/') || fileName.includes('\\') || fileName === '.' || fileName === '..') {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Invalid asset path');
      return;
    }

    if (feedFilePattern.test(fileName)) {
      await this.serveFeed(fileName, req, res);
      return;
    }
    await this.serveAsset(fileName, req, res);
  }

  private requestSignal(req: IncomingMessage, timeoutMs?: number): AbortSignal {
    const controller = new AbortController();
    const onClose = () => controller.abort();
    req.once('close', onClose);
    const signals = [this.abortController.signal, controller.signal];
    if (timeoutMs !== undefined) signals.push(AbortSignal.timeout(timeoutMs));
    return AbortSignal.any(signals);
  }

  private recordError(detail: string, error?: unknown) {
    this.lastError = detail;
    if (error !== undefined) this.logger.warn(`Update bridge error: ${detail}`, error);
    else this.logger.warn(`Update bridge error: ${detail}`);
  }

  private async serveFeed(feedFileName: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const netSession = this.netSession;
    if (!netSession) {
      res.writeHead(503);
      res.end();
      return;
    }

    const signal = this.requestSignal(req, metadataTimeoutMs);
    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/releases?per_page=20`;

    let apiRes: Response;
    try {
      apiRes = await netSession.fetch(apiUrl, {
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': this.userAgent,
        },
        signal,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.recordError(detail, error);
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(detail);
      return;
    }

    if (!apiRes.ok) {
      const remaining = apiRes.headers.get('x-ratelimit-remaining');
      const isRateLimited = apiRes.status === 429 || (apiRes.status === 403 && remaining === '0');
      const detail = isRateLimited
        ? `GitHub API rate limit exceeded (${apiRes.status})`
        : `GitHub API HTTP ${apiRes.status}`;
      this.recordError(detail);
      res.writeHead(isRateLimited ? 429 : 502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(detail);
      return;
    }

    let releases: GitHubReleaseRecord[];
    try {
      releases = parseReleases(await apiRes.json());
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.recordError(`Invalid GitHub releases payload: ${detail}`, error);
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(detail);
      return;
    }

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

    if (!feedAssetUrl) {
      const empty = JSON.stringify({ Assets: [] });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(empty),
      });
      res.end(req.method === 'HEAD' ? undefined : empty);
      return;
    }

    let feedRes: Response;
    try {
      feedRes = await netSession.fetch(feedAssetUrl, {
        headers: { 'User-Agent': this.userAgent },
        signal,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.recordError(detail, error);
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(detail);
      return;
    }

    if (!feedRes.ok) {
      const detail = `Failed to download ${feedFileName}: HTTP ${feedRes.status}`;
      this.recordError(detail);
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(detail);
      return;
    }

    const body = Buffer.from(await feedRes.arrayBuffer());
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.byteLength });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  private async serveAsset(fileName: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const netSession = this.netSession;
    if (!netSession) {
      res.writeHead(503);
      res.end();
      return;
    }

    const downloadUrl = this.assetUrls.get(fileName);
    if (!downloadUrl) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Asset not found');
      return;
    }

    const signal = this.requestSignal(req);
    let upstream: Response;
    try {
      upstream = await netSession.fetch(downloadUrl, {
        headers: { 'User-Agent': this.userAgent },
        signal,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.recordError(detail, error);
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(detail);
      return;
    }

    if (!upstream.ok || !upstream.body) {
      const detail = `Failed to download ${fileName}: HTTP ${upstream.status}`;
      this.recordError(detail);
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(detail);
      return;
    }

    const headers: Record<string, string> = {
      'Content-Type': upstream.headers.get('content-type') ?? 'application/octet-stream',
    };
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) headers['Content-Length'] = contentLength;
    res.writeHead(200, headers);

    if (req.method === 'HEAD') {
      await upstream.body.cancel().catch(() => {});
      res.end();
      return;
    }

    try {
      await pipeline(Readable.fromWeb(upstream.body as unknown as WebReadableStream<Uint8Array>), res);
    } catch (error) {
      if (!signal.aborted && !this.disposed) {
        const detail = error instanceof Error ? error.message : String(error);
        this.recordError(detail, error);
      }
      if (!res.writableEnded) res.destroy();
    }
  }

  dispose() {
    this.disposed = true;
    this.abortController.abort();
    this.assetUrls.clear();
    if (this.server) {
      this.server.closeAllConnections();
      this.server.close();
      this.server = undefined;
    }
    this.netSession = undefined;
  }
}
