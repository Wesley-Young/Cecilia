import { bundledAppInfoOptions } from '@acidify/cecilia-core/acidify/app-info';
import { formatAccountError } from '@acidify/cecilia-core/acidify/sourcemap';
import { createAccount } from '@acidify/cecilia-core/app';
import type { ChatContext } from '@acidify/cecilia-core/context';
import {
  type AccountConfig,
  type AccountSettings,
  customAppInfoId,
  parseCustomAppInfo,
  validateSignUrl,
} from '@acidify/cecilia-core/model/settings';
import { type AccountsState, type AddAccountInput, ProfileStore, profileIdOf } from '@acidify/cecilia-core/profiles';
import { trackAccountAlerts, trackAccountStatus } from '@acidify/cecilia-core/status';
import type { AccountStatus } from '@acidify/cecilia-model';
import { RpcPlugin } from '@acidify/cecilia-rpc';
import { decodeCbor, encodeCbor } from '@acidify/cecilia-rpc/cbor';
import {
  type ControlAccountIdPayload,
  type ControlAddAccountPayload,
  type ControlErrorCode,
  type ControlResponse,
  type ControlStateSnapshot,
  type ControlStreamFrame,
  encodeControlFrame,
  h2ControlAddAccountPath,
  h2ControlEventsPath,
  h2ControlRemoveAccountPath,
  h2ControlStatePath,
  h2ControlSwitchAccountPath,
} from '@acidify/cecilia-rpc/control-protocol';
import {
  formatProtocolMismatchMessage,
  type H2IncompatiblePayload,
  h2AppVersionHeader,
  h2CborContentType,
  h2ProtocolHeader,
  h2ProtocolVersion,
  h2StreamContentType,
  maxH2FrameBytes,
  parseProtocolHeader,
} from '@acidify/cecilia-rpc/h2-protocol';
import { createH2CoreHandler, type H2CoreHandler } from '@acidify/cecilia-rpc/h2-server';
import { CoreRpc } from '@acidify/cecilia-rpc/service';
import { UpdatesBuffer } from '@acidify/cecilia-rpc/updates-buffer';
import { Logger, type LogMessage } from '@fraqjs/kernel';

import { FileSecrets, loadOrCreateMasterKey } from './secrets.ts';

import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { appendFile, mkdir } from 'node:fs/promises';
import * as http2 from 'node:http2';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

const controlKeepaliveMs = 25_000;

export interface CeciliaDaemonOptions {
  host: string;
  port: number;
  dataDir: string;
  /** Optional directory for server log output (`server.log`); defaults to `<dataDir>/logs`. */
  logsDir?: string | undefined;
  /** Optional bearer token required on every control and Core RPC request. */
  authToken?: string | undefined;
  /** Optional master secret used to derive the AES-256-GCM key for `FileSecrets`. */
  masterKey?: string | undefined;
  /** Optional TLS PEM cert + key; when omitted, listens using cleartext HTTP/2 (`h2c`). */
  tls?: { cert: Buffer | string; key: Buffer | string } | undefined;
  /** Server application version advertised to clients during handshake. */
  appVersion?: string | undefined;
  /** Run in mock mode instead of real QQ accounts (requires `loadMockClient` in dev builds). */
  mock: boolean;
  /** Whether to allow desktop plugins to send/receive raw QQ protocol packets through this daemon (default `false`). */
  allowPluginProtocolPackets?: boolean | undefined;
  /** Optional lazy loader for `MockPlugin` so standalone production bundles never import `mock` or `silk-wasm`. */
  loadMockClient?: (() => Promise<(ctx: ChatContext) => void>) | undefined;
}

class ControlError extends Error {
  readonly code: ControlErrorCode;

  constructor(code: ControlErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

function sha256(value: string) {
  return createHash('sha256').update(value, 'utf8').digest();
}

function isAuthorized(headers: http2.IncomingHttpHeaders, expectedDigest: Buffer | undefined) {
  if (!expectedDigest) return true;
  const raw = headers.authorization;
  if (typeof raw !== 'string' || !raw.startsWith('Bearer ')) return false;
  const token = raw.slice('Bearer '.length);
  if (!token) return false;
  return timingSafeEqual(sha256(token), expectedDigest);
}

const formatError = formatAccountError;

function createServerLogger(logsDir: string): { logger: Logger; writeKernelLog: (msg: LogMessage) => void } {
  const logFile = join(logsDir, 'server.log');
  let queue = Promise.resolve();
  let dirReady = false;

  const append = (level: string, moduleName: string, message: string, error?: unknown) => {
    const timestamp = new Date().toISOString();
    const suffix = error !== undefined ? ` ${formatError(error)}` : '';
    const line = `${timestamp} [${level.toUpperCase()}] [${moduleName}] ${message}${suffix}\n`;
    if (level === 'error' || level === 'warn') process.stderr.write(line);
    else process.stdout.write(line);
    queue = queue
      .catch(() => undefined)
      .then(async () => {
        if (!dirReady) {
          await mkdir(logsDir, { recursive: true });
          dirReady = true;
        }
        await appendFile(logFile, line, 'utf8');
      });
  };

  const logger = new Logger((msg) => append(msg.level, msg.module, msg.message, msg.error), 'daemon');
  return {
    logger,
    writeKernelLog(msg) {
      append(msg.level, `account/${msg.module}`, msg.message, msg.error);
    },
  };
}

function sendCbor(
  stream: http2.ServerHttp2Stream,
  status: number,
  value: unknown,
  extraHeaders?: Record<string, string>,
) {
  if (stream.closed || stream.destroyed) return;
  const payload = encodeCbor(value);
  stream.respond({
    ':status': status,
    'content-type': h2CborContentType,
    'content-length': payload.byteLength,
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  stream.end(payload);
}

function sendJson(
  stream: http2.ServerHttp2Stream,
  status: number,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
) {
  if (stream.closed || stream.destroyed) return;
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  stream.respond({
    ':status': status,
    'content-type': 'application/json; charset=utf-8',
    'content-length': payload.byteLength,
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  stream.end(payload);
}

function readStreamBody(stream: http2.ServerHttp2Stream, maxBytes: number) {
  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    stream.on('data', (chunk: Buffer | Uint8Array) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > maxBytes) {
        fail(new ControlError('BAD_REQUEST', '请求数据过大'));
        return;
      }
      chunks.push(buf);
    });
    stream.on('end', () => {
      if (settled) return;
      settled = true;
      const combined = Buffer.concat(chunks, total);
      resolve(new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength));
    });
    stream.on('error', (error) => fail(error));
    stream.on('close', () => {
      if (!settled) fail(new Error('Stream closed before body completed'));
    });
  });
}

/**
 * Pure-Node standalone Cecilia account daemon: hosts multi-account profiles (`ProfileStore`), runs the active
 * `ChatContext` in-process with `FileSecrets`, and serves both Core RPC and control-plane endpoints over a single
 * multiplexed HTTP/2 server.
 */
export class CeciliaDaemon {
  private readonly options: CeciliaDaemonOptions;
  private readonly appVersion: string;
  private readonly metaHeaders: Record<string, string>;
  private readonly logger: Logger;
  private readonly writeKernelLog: (msg: LogMessage) => void;
  private readonly expectedTokenDigest: Buffer | undefined;
  private readonly validAppInfos = new Set(bundledAppInfoOptions().map((option) => option.id));

  private masterKey: Buffer | undefined;
  private profiles: ProfileStore | undefined;
  private server: http2.Http2Server | http2.Http2SecureServer | undefined;
  private coreHandler: H2CoreHandler | undefined;
  private activeContext: ChatContext | undefined;
  private activeUpdates: UpdatesBuffer | undefined;
  private stopStatusTracker: (() => void) | undefined;
  private stopAlertTracker: (() => void) | undefined;

  private status: AccountStatus = { login: 'logged-out', unread: 0 };
  private readonly controlStreams = new Set<{
    stream: http2.ServerHttp2Stream;
    abort: AbortController;
    write: (frame: ControlStreamFrame) => void;
  }>();
  private readonly sessions = new Set<http2.ServerHttp2Session>();
  private transitioning = false;
  private stopping = false;

  constructor(options: CeciliaDaemonOptions) {
    this.options = options;
    this.appVersion = options.appVersion ?? '0.0.0';
    this.metaHeaders = {
      [h2ProtocolHeader]: String(h2ProtocolVersion),
      [h2AppVersionHeader]: this.appVersion,
    };
    const sink = createServerLogger(options.logsDir ?? join(options.dataDir, 'logs'));
    this.logger = sink.logger;
    this.writeKernelLog = sink.writeKernelLog;
    this.expectedTokenDigest = options.authToken ? sha256(options.authToken) : undefined;
  }

  async start(): Promise<{ url: string; host: string; port: number }> {
    const profilesDir = join(this.options.dataDir, 'profiles');
    this.masterKey = await loadOrCreateMasterKey(this.options.dataDir, this.options.masterKey);
    this.profiles = await ProfileStore.load(profilesDir, this.options.mock, this.logger);

    this.coreHandler = createH2CoreHandler({
      getTarget: () => {
        if (!this.activeContext) return null;
        return {
          router: this.activeContext.resolve(CoreRpc).router,
          updates: this.activeUpdates,
        };
      },
      createContext: () => ({ logger: this.logger, caller: 'host' as const }),
      authToken: this.options.authToken,
      appVersion: this.appVersion,
      onError: (error, path) => this.logger.error(`RPC ${path} failed`, error),
    });

    await this.startActiveAccount();

    const server = this.options.tls
      ? http2.createSecureServer({ cert: this.options.tls.cert, key: this.options.tls.key })
      : http2.createServer();
    this.server = server;

    server.on('session', (session) => {
      this.sessions.add(session);
      session.once('close', () => this.sessions.delete(session));
    });

    server.on('stream', (stream, headers) => {
      if (this.coreHandler?.handleStream(stream, headers)) return;
      this.handleControlStream(stream, headers);
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.options.port, this.options.host, () => {
        server.off('error', reject);
        resolve();
      });
    });

    const address = server.address() as AddressInfo;
    const scheme = this.options.tls ? 'https' : 'http';
    const hostForUrl = address.address.includes(':') ? `[${address.address}]` : address.address;
    const url = `${scheme}://${hostForUrl}:${address.port}`;
    this.logger.info(`Cecilia HTTP/2 daemon listening on ${url} (mock=${this.options.mock})`);
    if (this.options.allowPluginProtocolPackets) {
      this.logger.warn(
        'Plugin raw protocol packet send/receive is ENABLED on this daemon (--allow-plugin-protocol-packets)',
      );
    }
    return { url, host: address.address, port: address.port };
  }

  async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    this.logger.info('Stopping Cecilia HTTP/2 daemon');

    this.coreHandler?.closeSubscriptions();
    for (const entry of this.controlStreams) {
      entry.abort.abort();
      if (!entry.stream.closed && !entry.stream.destroyed) entry.stream.end();
    }
    this.controlStreams.clear();

    for (const session of this.sessions) {
      if (!session.destroyed) {
        session.goaway(http2.constants.NGHTTP2_NO_ERROR);
        session.close();
      }
    }
    this.sessions.clear();

    if (this.server) {
      const server = this.server;
      this.server = undefined;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    await this.stopActiveAccount();
    await this.profiles?.flush();
  }

  private getAccountsState(): AccountsState {
    return this.profiles ? this.profiles.getState() : { activeId: null, profiles: [] };
  }

  private setStatus(status: AccountStatus) {
    this.status = status;
    this.broadcastControl({ kind: 'status', status });
  }

  private emitAccounts() {
    this.broadcastControl({ kind: 'accounts', state: this.getAccountsState() });
  }

  private broadcastControl(frame: ControlStreamFrame) {
    for (const entry of this.controlStreams) entry.write(frame);
  }

  private async runTransition<T>(task: () => Promise<T>) {
    if (this.stopping) throw new ControlError('PRECONDITION_FAILED', '服务正在关闭');
    if (this.transitioning) throw new ControlError('CONFLICT', '正在切换账号，请稍候');
    this.transitioning = true;
    try {
      return await task();
    } finally {
      this.transitioning = false;
    }
  }

  private async startActiveAccount(initialSettings?: AccountSettings) {
    if (!this.profiles || !this.masterKey) return;
    const { profileId, profileDir } = this.profiles.resolveActiveTarget();
    if (profileDir) mkdirSync(profileDir, { recursive: true });

    const secrets = new FileSecrets(profileDir ? join(profileDir, 'secrets') : null, this.masterKey);
    const config: AccountConfig = {
      profileId,
      profileDir,
      mock: this.options.mock,
      allowPluginProtocolPackets: this.options.allowPluginProtocolPackets === true,
      ...(initialSettings ? { initialSettings } : {}),
    };

    let installClient: ((ctx: ChatContext) => void) | undefined;
    if (this.options.mock) {
      if (!this.options.loadMockClient) {
        throw new Error('Mock mode is not bundled in standalone server builds');
      }
      installClient = await this.options.loadMockClient();
    }

    const ctx = createAccount(config, secrets, installClient);
    ctx.install(RpcPlugin);
    ctx.logBus.on('log', (msg) => this.writeKernelLog(msg));
    await ctx.start();
    if (this.stopping) {
      await ctx.stop();
      return;
    }

    this.activeContext = ctx;
    this.activeUpdates = new UpdatesBuffer(ctx);
    this.stopStatusTracker = await trackAccountStatus(ctx, (status) => {
      if (this.activeContext !== ctx) return;
      this.setStatus(status);
      if (
        profileId &&
        status.login === 'online' &&
        status.nickname &&
        status.uin !== undefined &&
        this.profiles?.updateNickname(profileId, status.uin, status.nickname)
      ) {
        this.emitAccounts();
      }
    });
    this.stopAlertTracker = trackAccountAlerts(ctx, {
      onAlert: (alert) => {
        if (this.activeContext !== ctx) return;
        this.broadcastControl({ kind: 'alert', alert });
      },
      onDismiss: (dismiss) => {
        if (this.activeContext !== ctx) return;
        this.broadcastControl({ kind: 'alert-dismiss', dismiss });
      },
      onRequestAlert: (alert) => {
        if (this.activeContext !== ctx) return;
        this.broadcastControl({ kind: 'request-alert', alert });
      },
      onRequestDismiss: (dismiss) => {
        if (this.activeContext !== ctx) return;
        this.broadcastControl({ kind: 'request-alert-dismiss', dismiss });
      },
      onMailAlert: (alert) => {
        if (this.activeContext !== ctx) return;
        this.broadcastControl({ kind: 'mail-alert', alert });
      },
      onMailDismiss: () => {
        if (this.activeContext !== ctx) return;
        this.broadcastControl({ kind: 'mail-alert-dismiss' });
      },
    });
    this.logger.info(`Active account ready (${profileId ?? 'unconfigured'})`);
  }

  private async stopActiveAccount() {
    this.coreHandler?.closeSubscriptions();
    this.stopStatusTracker?.();
    this.stopStatusTracker = undefined;
    this.stopAlertTracker?.();
    this.stopAlertTracker = undefined;
    this.activeUpdates?.dispose();
    this.activeUpdates = undefined;
    const ctx = this.activeContext;
    this.activeContext = undefined;
    this.setStatus({ login: 'logged-out', unread: 0 });
    if (ctx) {
      await ctx.stop().catch((error: unknown) => {
        this.logger.error('Failed to stop active account cleanly', error);
      });
    }
  }

  private async addAccount(input: AddAccountInput) {
    if (this.options.mock) throw new ControlError('BAD_REQUEST', '模拟模式不支持添加账号');
    if (!this.profiles) throw new ControlError('PRECONDITION_FAILED', '服务尚未就绪');
    const signUrl = input.signUrl.trim();
    const signUrlError = validateSignUrl(signUrl);
    if (signUrlError) throw new ControlError('BAD_REQUEST', signUrlError);
    if (input.appInfo === customAppInfoId) {
      if (!parseCustomAppInfo(input.customAppInfo)) {
        throw new ControlError('BAD_REQUEST', '自定义协议版本参数不正确');
      }
    } else if (this.validAppInfos.size > 0 && !this.validAppInfos.has(input.appInfo)) {
      throw new ControlError('BAD_REQUEST', '所选的协议版本不存在');
    }
    const id = profileIdOf(input.uin);
    if (this.profiles.has(id)) {
      throw new ControlError('CONFLICT', '该 QQ 号已添加，请直接切换');
    }

    return this.runTransition(async () => {
      if (!this.profiles) throw new ControlError('PRECONDITION_FAILED', '服务尚未就绪');
      if (this.profiles.has(id)) throw new ControlError('CONFLICT', '该 QQ 号已添加，请直接切换');

      await this.stopActiveAccount();
      const initialSettings = this.profiles.resolveInitialSettings({ ...input, signUrl });
      await this.profiles.add(input.uin);
      await this.startActiveAccount(initialSettings);
      this.emitAccounts();
      return this.getAccountsState();
    });
  }

  private async switchAccount(id: string) {
    if (this.options.mock) throw new ControlError('BAD_REQUEST', '模拟模式不支持切换账号');
    if (!this.profiles) throw new ControlError('PRECONDITION_FAILED', '服务尚未就绪');
    if (!this.profiles.has(id)) throw new ControlError('NOT_FOUND', '账号不存在');
    if (this.profiles.activeId === id) return this.getAccountsState();

    return this.runTransition(async () => {
      if (!this.profiles?.has(id)) throw new ControlError('NOT_FOUND', '账号不存在');
      if (this.profiles.activeId === id) return this.getAccountsState();

      await this.stopActiveAccount();
      await this.profiles.activate(id);
      await this.startActiveAccount();
      this.emitAccounts();
      return this.getAccountsState();
    });
  }

  private async removeAccount(id: string) {
    if (this.options.mock) throw new ControlError('BAD_REQUEST', '模拟模式不支持删除账号');
    if (!this.profiles) throw new ControlError('PRECONDITION_FAILED', '服务尚未就绪');
    if (!this.profiles.has(id)) throw new ControlError('NOT_FOUND', '账号不存在');

    return this.runTransition(async () => {
      if (!this.profiles?.has(id)) throw new ControlError('NOT_FOUND', '账号不存在');
      const wasActive = this.profiles.activeId === id;
      if (wasActive) await this.stopActiveAccount();

      await this.profiles.remove(id);

      if (wasActive) await this.startActiveAccount();
      this.emitAccounts();
      return this.getAccountsState();
    });
  }

  private handleControlStream(stream: http2.ServerHttp2Stream, headers: http2.IncomingHttpHeaders) {
    stream.on('error', () => undefined);
    const rawPath = typeof headers[':path'] === 'string' ? headers[':path'] : '';
    const path = rawPath.split('?')[0] ?? '';

    if (
      path !== h2ControlStatePath &&
      path !== h2ControlAddAccountPath &&
      path !== h2ControlSwitchAccountPath &&
      path !== h2ControlRemoveAccountPath &&
      path !== h2ControlEventsPath
    ) {
      sendJson(stream, 404, { error: 'Not Found' });
      return;
    }

    if (!isAuthorized(headers, this.expectedTokenDigest)) {
      sendJson(stream, 401, { error: 'Unauthorized' });
      return;
    }

    const clientProtocol = parseProtocolHeader(headers[h2ProtocolHeader]);
    if (clientProtocol !== h2ProtocolVersion) {
      const incompatible: H2IncompatiblePayload = {
        error: 'INCOMPATIBLE_PROTOCOL',
        message: formatProtocolMismatchMessage(h2ProtocolVersion, clientProtocol, this.appVersion),
        serverProtocol: h2ProtocolVersion,
        clientProtocol,
        serverVersion: this.appVersion,
      };
      sendJson(stream, 426, incompatible as unknown as Record<string, unknown>, this.metaHeaders);
      return;
    }

    const method = typeof headers[':method'] === 'string' ? headers[':method'].toUpperCase() : '';
    if (path === h2ControlStatePath) {
      if (method !== 'GET') {
        sendJson(stream, 405, { error: 'Method Not Allowed' }, this.metaHeaders);
        return;
      }
      const snapshot: ControlStateSnapshot = {
        accounts: this.getAccountsState(),
        status: this.status,
        protocolVersion: h2ProtocolVersion,
        serverVersion: this.appVersion,
        allowPluginProtocolPackets: this.options.allowPluginProtocolPackets === true,
      };
      sendCbor(
        stream,
        200,
        { ok: true, data: snapshot } satisfies ControlResponse<ControlStateSnapshot>,
        this.metaHeaders,
      );
      return;
    }

    if (method !== 'POST') {
      sendJson(stream, 405, { error: 'Method Not Allowed' }, this.metaHeaders);
      return;
    }

    if (path === h2ControlEventsPath) {
      this.attachControlEvents(stream);
      return;
    }

    void this.handleControlMutation(stream, path);
  }

  private async handleControlMutation(stream: http2.ServerHttp2Stream, path: string) {
    try {
      const body = await readStreamBody(stream, maxH2FrameBytes);
      const input = decodeCbor(body);
      let data: AccountsState;
      if (path === h2ControlAddAccountPath) {
        data = await this.addAccount(input as ControlAddAccountPayload);
      } else if (path === h2ControlSwitchAccountPath) {
        data = await this.switchAccount((input as ControlAccountIdPayload).id);
      } else {
        data = await this.removeAccount((input as ControlAccountIdPayload).id);
      }
      sendCbor(stream, 200, { ok: true, data } satisfies ControlResponse<AccountsState>);
    } catch (error) {
      if (error instanceof ControlError) {
        sendCbor(stream, 200, {
          ok: false,
          code: error.code,
          message: error.message,
        } satisfies ControlResponse<never>);
        return;
      }
      this.logger.error(`Control mutation ${path} failed`, error);
      sendCbor(stream, 200, {
        ok: false,
        code: 'INTERNAL_SERVER_ERROR',
        message: '操作失败，请稍后重试',
      } satisfies ControlResponse<never>);
    }
  }

  private attachControlEvents(stream: http2.ServerHttp2Stream) {
    stream.resume();
    if (stream.closed || stream.destroyed) return;
    stream.respond({
      ':status': 200,
      'content-type': h2StreamContentType,
      'cache-control': 'no-store',
      ...this.metaHeaders,
    });

    const abort = new AbortController();
    let lastActivity = Date.now();
    const write = (frame: ControlStreamFrame) => {
      if (abort.signal.aborted || stream.closed || stream.destroyed) return;
      lastActivity = Date.now();
      stream.write(encodeControlFrame(frame));
    };

    const entry = { stream, abort, write };
    this.controlStreams.add(entry);

    const keepalive = setInterval(
      () => {
        if (abort.signal.aborted || stream.closed || stream.destroyed) return;
        if (Date.now() - lastActivity < controlKeepaliveMs) return;
        write({ kind: 'ping' });
      },
      Math.floor(controlKeepaliveMs / 2),
    );

    stream.once('close', () => {
      abort.abort();
      clearInterval(keepalive);
      this.controlStreams.delete(entry);
    });

    write({
      kind: 'snapshot',
      accounts: this.getAccountsState(),
      status: this.status,
      protocolVersion: h2ProtocolVersion,
      serverVersion: this.appVersion,
      allowPluginProtocolPackets: this.options.allowPluginProtocolPackets === true,
    });
  }
}
