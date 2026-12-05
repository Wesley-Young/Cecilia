import { type Logger, serviceToken } from '@fraqjs/kernel';
import { type ProxyConfig, type Session, session } from 'electron';

import { definePlugin } from '#main/context.ts';
import { normalizeProxyUrl, type ProxyMode, ShellPrefsStore } from '#main/plugins/prefs/service.ts';

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

const networkPartition = 'cecilia-network';
const signRequestTimeoutMs = 20_000;
const maxSignBodyBytes = 2 * 1024 * 1024;

function proxyConfigFor(mode: ProxyMode, url: string): ProxyConfig {
  if (mode === 'direct') return { mode: 'direct' };
  if (mode === 'custom') {
    const normalized = normalizeProxyUrl(url);
    // Keep localhost / loopback (e.g. a locally hosted Sign server) direct even when a custom proxy is active.
    if (normalized) return { mode: 'fixed_servers', proxyRules: normalized, proxyBypassRules: '<local>' };
  }
  return { mode: 'system' };
}

function buildSignTargetUrl(encodedBaseUrl: string): string | null {
  let raw: string;
  try {
    raw = Buffer.from(encodedBaseUrl, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const trimmedPath = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = `${trimmedPath}/api/sign/sec-sign`;
  return parsed.href;
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) throw new Error('Request body exceeds limit');
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

/**
 * Shared proxy-aware HTTP service backed by an isolated in-memory Electron `Session`. Used directly by main-process
 * plugins (GitHub link previews, Velopack update bridge) and exposed to the account process over a localhost-only
 * authenticated Sign API bridge.
 */
export class NetworkService {
  static readonly token = serviceToken<NetworkService>('cecilia/NetworkService');
  readonly signBridgeUrl: string;
  private readonly prefs: ShellPrefsStore;
  private readonly logger: Logger;
  private readonly netSession: Session;
  private readonly server: Server;
  private readonly signTokenBytes: Buffer;
  private readonly abortController = new AbortController();
  private proxyChain: Promise<void> = Promise.resolve();
  private lastMode: ProxyMode;
  private lastUrl: string;
  private offPrefs: (() => void) | undefined;
  private disposed = false;

  constructor(
    prefs: ShellPrefsStore,
    netSession: Session,
    server: Server,
    signBridgeUrl: string,
    signToken: string,
    logger: Logger,
  ) {
    this.prefs = prefs;
    this.netSession = netSession;
    this.server = server;
    this.signBridgeUrl = signBridgeUrl;
    this.signTokenBytes = Buffer.from(signToken, 'utf8');
    this.logger = logger;
    const current = prefs.get();
    this.lastMode = current.proxyMode;
    this.lastUrl = current.proxyUrl;
  }

  start() {
    this.offPrefs = this.prefs.onChange((next) => this.syncProxy(next.proxyMode, next.proxyUrl));
  }

  /** Performs an HTTP fetch through Cecilia's configured proxy session. */
  async fetch(input: string, init?: RequestInit): Promise<Response> {
    await this.proxyChain;
    return this.netSession.fetch(input, init);
  }

  private syncProxy(mode: ProxyMode, url: string) {
    if (mode === this.lastMode && url === this.lastUrl) return;
    this.lastMode = mode;
    this.lastUrl = url;
    const config = proxyConfigFor(mode, url);
    this.proxyChain = this.proxyChain
      .then(async () => {
        if (this.disposed) return;
        await this.netSession.setProxy(config);
        await this.netSession.closeAllConnections();
      })
      .catch((error: unknown) => {
        this.logger.warn('Failed to apply network proxy configuration', error);
      });
  }

  private isSignTokenValid(candidate: string): boolean {
    const actual = Buffer.from(candidate, 'utf8');
    return actual.length === this.signTokenBytes.length && timingSafeEqual(actual, this.signTokenBytes);
  }

  /** Handles authenticated `POST /sign/<token>/<base64url(signUrl)>/api/sign/sec-sign` from the account process. */
  async handleSignRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    // Exact expected segments: /sign/<token>/<encodedBaseUrl>/api/sign/sec-sign
    const parts = pathname.split('/').filter(Boolean);
    if (
      parts.length !== 6 ||
      parts[0] !== 'sign' ||
      parts[3] !== 'api' ||
      parts[4] !== 'sign' ||
      parts[5] !== 'sec-sign'
    ) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const token = parts[1] ?? '';
    if (!this.isSignTokenValid(token)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    const targetUrl = buildSignTargetUrl(parts[2] ?? '');
    if (!targetUrl) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Invalid sign service URL');
      return;
    }

    let body: Buffer;
    try {
      body = await readBody(req, maxSignBodyBytes);
    } catch {
      res.writeHead(413, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Payload Too Large');
      return;
    }

    const headers: Record<string, string> = {};
    if (typeof req.headers['content-type'] === 'string') headers['Content-Type'] = req.headers['content-type'];
    if (typeof req.headers.accept === 'string') headers.Accept = req.headers.accept;
    // Never log Authorization: carries the user's Sign API token.
    if (typeof req.headers.authorization === 'string') headers.Authorization = req.headers.authorization;

    const clientAbort = new AbortController();
    req.once('close', () => clientAbort.abort());
    const signal = AbortSignal.any([
      this.abortController.signal,
      clientAbort.signal,
      AbortSignal.timeout(signRequestTimeoutMs),
    ]);

    let upstream: Response;
    try {
      upstream = await this.fetch(targetUrl, {
        method: 'POST',
        headers,
        body: new Uint8Array(body),
        signal,
      });
    } catch (error) {
      if (!clientAbort.signal.aborted && !this.disposed) {
        this.logger.warn('Sign API request failed via network proxy', error);
      }
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(error instanceof Error ? error.message : 'Bad Gateway');
      }
      return;
    }

    const responseBody = Buffer.from(await upstream.arrayBuffer());
    const outHeaders: Record<string, string> = {
      'Content-Length': String(responseBody.byteLength),
    };
    const contentType = upstream.headers.get('content-type');
    if (contentType) outHeaders['Content-Type'] = contentType;
    const wwwAuth = upstream.headers.get('www-authenticate');
    if (wwwAuth) outHeaders['WWW-Authenticate'] = wwwAuth;

    res.writeHead(upstream.status, outHeaders);
    res.end(responseBody);
  }

  dispose() {
    this.disposed = true;
    this.offPrefs?.();
    this.offPrefs = undefined;
    this.abortController.abort();
    this.server.closeAllConnections();
    this.server.close();
  }
}

export const NetworkPlugin = definePlugin({
  name: 'network',
  inject: { prefs: ShellPrefsStore },
  provides: [NetworkService],
  async apply(ctx) {
    const netSession = session.fromPartition(networkPartition);
    const initial = ctx.prefs.get();
    await netSession.setProxy(proxyConfigFor(initial.proxyMode, initial.proxyUrl));

    const signToken = randomBytes(32).toString('hex');
    let service: NetworkService | undefined;

    const server = createServer((req, res) => {
      if (!service) {
        res.writeHead(503);
        res.end();
        return;
      }
      void service.handleSignRequest(req, res).catch((error: unknown) => {
        ctx.logger.warn('Unhandled error in Sign API bridge', error);
        if (!res.headersSent) res.writeHead(500);
        if (!res.writableEnded) res.end();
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
      throw new Error('Failed to bind local Sign API bridge');
    }

    const signBridgeUrl = `http://127.0.0.1:${address.port}/sign/${signToken}`;
    service = new NetworkService(ctx.prefs, netSession, server, signBridgeUrl, signToken, ctx.logger);
    ctx.provide(NetworkService, service);
  },
  start(ctx) {
    ctx.resolve(NetworkService).start();
  },
});
