import {
  type AcidifyClient as AcidifyProtocolClient,
  ConnectionStateConnected,
  ConnectionStateOnline,
  isSignRequired,
  type SendPacketOptions,
  SignProvider,
  type SignRequest,
  SignResult,
  SsoEncryptType,
  SsoRequestType,
} from '@acidify/core';
import type { Logger } from '@fraqjs/kernel';

import { isFileSignUrl } from '#core/model/settings.ts';

import { mkdir, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { types } from 'node:util';

/** Payload passed to a local `.mjs` or `.node` sign module's `sign` function. */
export interface FileSignPayload {
  command: string;
  body: Uint8Array;
  seq: number;
  qua: string;
  uin: number;
  guid: string;
}

/**
 * Return shape expected from a local `.mjs` or `.node` sign module's `sign` function.
 * All three byte fields (`sign`, optional `token`, optional `extra`) are forwarded verbatim to `@acidify/core`'s
 * `SignResult` (e.g. `extra` carries the channel session id for `EcdhAccess` commands).
 */
export interface FileSignOutput {
  sign: Uint8Array;
  token?: Uint8Array | null | undefined;
  extra?: Uint8Array | null | undefined;
}

export type FileSignFn = (
  payload: FileSignPayload,
) => FileSignOutput | null | undefined | Promise<FileSignOutput | null | undefined>;

/** Plain-JS representation of `@acidify/core`'s `SsoRequestType`. */
export type FileSignSsoRequestType = 'D2Auth' | 'Simple';

/** Plain-JS representation of `@acidify/core`'s `SsoEncryptType`. */
export type FileSignSsoEncryptType = 'None' | 'WithD2Key' | 'WithEmptyKey';

/** Options mirrored from `@acidify/core`'s `SendPacketOptions`, accepting plain string enum names or enum instances. */
export interface FileSignSendPacketOptions {
  timeoutMillis?: number | null | undefined;
  requestType?: FileSignSsoRequestType | SsoRequestType | null | undefined;
  encryptType?: FileSignSsoEncryptType | SsoEncryptType | null | undefined;
  authenticating?: boolean | null | undefined;
  ssoReservedMsgType?: number | null | undefined;
}

/** Response shape mirrored from `@acidify/core`'s `SsoResponse` with a `Uint8Array` body. */
export interface FileSignSsoResponse {
  retCode: number;
  command: string;
  response: Uint8Array;
  sequence: number;
  extra: string | null;
}

/**
 * Host packet channel passed to a local sign module's `createSigner(context)` factory.
 *
 * Contract:
 * - Failure semantics: transport/host failures (not connected, disconnected, timeout, cancelled) **reject** with an
 *   `Error`; server-returned non-zero SSO status codes **resolve** with `retCode !== 0` and `extra`.
 * - Re-entrancy: `@acidify/core` routes every `sendPacket` through `SignProvider.sign`. Whitelisted channel commands
 *   (such as `trpc.o3.*`) will therefore re-enter `FileSigner.sign`. Implementations must not block `sign()` waiting
 *   for channel initialization; fall back to local signing until the channel token is ready.
 * - Defaults: omitted `options` fields pass straight through to `@acidify/core`'s defaults (`D2Auth`, `WithD2Key`,
 *   `authenticating: false`, 10s timeout).
 */
export type FileSignSendPacketFn = (
  cmd: string,
  payload: Uint8Array | Int8Array,
  options?: FileSignSendPacketOptions | null,
) => Promise<FileSignSsoResponse>;

/** Account and protocol identity passed to a local sign module's `createSigner(context)` factory. */
export interface FileSignerIdentity {
  /** Account UIN configured for this profile. */
  uin: number;
  /** 32-character lowercase hex device GUID (16 bytes), stable per profile across restarts. */
  guid: string;
  /** Client QUA string derived from the active PC AppInfo, e.g. `V1_LNX_NQ_3.2.35_54395_GW_B`. */
  qua: string;
  /** Client version from the active PC AppInfo (`CurrentVersion`), e.g. `3.2.35-54395`. */
  version: string;
  /** Active PC AppInfo SubAppId, e.g. `537403759`. */
  subAppId: number;
  /** Optional QIMEI36 when supplied by the protocol layer; currently `null` on PC. */
  qimei36: string | null;
}

/** Context passed to a local sign module's optional `createSigner` factory (one instance per account profile). */
export interface FileSignerHostContext {
  sendPacket: FileSignSendPacketFn;
  identity: FileSignerIdentity;
  /** Per-account isolated persistent directory (`<profileDir>/signer`), or `null` when running in-memory. */
  dataDir: string | null;
  /** Reports whether this account is currently online (after login and UIN verification). */
  isOnline: () => boolean;
}

/**
 * Stateful signer instance returned by a local sign module's optional `createSigner` factory.
 * Scoped strictly to one account (`AcidifyClient` instance) so channel sessions and tokens are isolated per account.
 */
export interface FileSigner {
  sign: FileSignFn;
  /** Optional hook invoked when this account finishes login and comes online. */
  onOnline?: (() => void | Promise<void>) | undefined;
  /** Optional hook invoked when an online account disconnects, logs out, or shuts down. */
  onOffline?: (() => void | Promise<void>) | undefined;
  /** Optional hook invoked when the cached signer is evicted or the account client is disposed. */
  dispose?: (() => void | Promise<void>) | undefined;
}

export type CreateFileSignerFn = (context: FileSignerHostContext) => FileSigner | Promise<FileSigner>;

/**
 * A deferred `SignProvider` shell passed into `AcidifyClient.createPc`, finalized by calling `ready(...)` once the
 * protocol client has generated or loaded its session `guid`.
 */
export interface DeferredFileSignProvider {
  readonly provider: SignProvider;
  ready(rawUrl: string, identity: FileSignerIdentity, client: AcidifyProtocolClient): Promise<void>;
}

export interface FileSignHostOptions {
  logger: Logger;
  getClient: () => AcidifyProtocolClient | undefined;
  dataDir: string | null;
}

type ResolvedModuleExport =
  | { kind: 'factory'; createSigner: CreateFileSignerFn }
  | { kind: 'legacy'; sign: FileSignFn };

interface ResolvedFileModule {
  parsedUrl: URL;
  filePath: string;
  ext: '.mjs' | '.node';
  mtimeMs: number;
}

interface CachedFileSigner {
  cacheKey: string;
  filePath: string;
  appInfoKey: string;
  sign: FileSignFn;
  onOnline?: (() => void | Promise<void>) | undefined;
  onOffline?: (() => void | Promise<void>) | undefined;
  dispose?: (() => void | Promise<void>) | undefined;
}

const emptyBytes = new Int8Array(0);

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

function toUint8Copy(data: Int8Array): Uint8Array {
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
}

function toInt8Copy(data: Uint8Array): Int8Array {
  return new Int8Array(data.buffer, data.byteOffset, data.byteLength).slice();
}

function toInt8Payload(data: unknown): Int8Array {
  if (types.isInt8Array(data)) {
    return data.slice();
  }
  if (types.isUint8Array(data)) {
    return toInt8Copy(data);
  }
  throw new TypeError('sendPacket 的 payload 必须是 Uint8Array 或 Int8Array');
}

function toHex(data: Int8Array): string {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('hex');
}

function identityCacheKey(identity: FileSignerIdentity): string {
  return `${identity.uin}|${identity.guid}|${identity.qua}|${identity.version}|${identity.subAppId}|${identity.qimei36 ?? ''}`;
}

function appInfoCacheKey(info: { qua: string; version: string; subAppId: number }): string {
  return `${info.qua}|${info.version}|${info.subAppId}`;
}

function tryResolveFilePath(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'file:') return undefined;
    return fileURLToPath(parsed);
  } catch {
    return undefined;
  }
}

async function resolveFileModule(rawUrl: string): Promise<ResolvedFileModule> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch (error) {
    throw new Error(`本地签名模块地址无效：${rawUrl}`, { cause: error });
  }
  if (parsedUrl.protocol !== 'file:') {
    throw new Error(`本地签名模块地址须使用 file:// 协议：${rawUrl}`);
  }

  let filePath: string;
  try {
    filePath = fileURLToPath(parsedUrl);
  } catch (error) {
    throw new Error(`无法解析本地签名模块路径：${rawUrl}`, { cause: error });
  }

  const ext = extname(filePath).toLowerCase();
  if (ext !== '.mjs' && ext !== '.node') {
    throw new Error(`本地签名模块仅支持 .mjs 或 .node 文件：${filePath}`);
  }

  let mtimeMs: number;
  try {
    const info = await stat(filePath);
    if (!info.isFile()) {
      throw new Error('目标路径不是文件');
    }
    mtimeMs = info.mtimeMs;
  } catch (error) {
    throw new Error(`无法访问本地签名模块（${filePath}）：${describe(error)}`, { cause: error });
  }

  return { parsedUrl, filePath, ext, mtimeMs };
}

async function loadRawModule(resolved: ResolvedFileModule): Promise<unknown> {
  try {
    if (resolved.ext === '.node') {
      const requireFromModule = createRequire(pathToFileURL(resolved.filePath));
      return requireFromModule(resolved.filePath);
    }
    const moduleUrl = new URL(resolved.parsedUrl.href);
    moduleUrl.searchParams.set('mtime', String(resolved.mtimeMs));
    return await import(moduleUrl.href);
  } catch (error) {
    throw new Error(`加载本地签名模块失败（${resolved.filePath}）：${describe(error)}`, { cause: error });
  }
}

function readNamedExport(target: unknown, key: string): ((...args: never[]) => unknown) | undefined {
  if (!target || (typeof target !== 'object' && typeof target !== 'function')) return undefined;
  const record = target as Record<string, unknown>;
  const fn = record[key];
  if (typeof fn === 'function') {
    return fn.bind(target) as (...args: never[]) => unknown;
  }
  return undefined;
}

function extractModuleExport(mod: unknown, filePath: string): ResolvedModuleExport {
  const defaultExport =
    mod && (typeof mod === 'object' || typeof mod === 'function')
      ? (mod as Record<string, unknown>).default
      : undefined;

  const createSigner = readNamedExport(mod, 'createSigner') ?? readNamedExport(defaultExport, 'createSigner');
  if (createSigner) {
    return { kind: 'factory', createSigner: createSigner as CreateFileSignerFn };
  }

  const sign = readNamedExport(mod, 'sign') ?? readNamedExport(defaultExport, 'sign');
  if (sign) {
    return { kind: 'legacy', sign: sign as FileSignFn };
  }

  throw new Error(`本地签名模块未导出 createSigner 或 sign 函数：${filePath}`);
}

function readOptionalHook(
  raw: unknown,
  record: Record<string, unknown>,
  field: 'onOnline' | 'onOffline' | 'dispose',
  filePath: string,
): (() => void | Promise<void>) | undefined {
  const value = record[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'function') {
    throw new TypeError(`本地签名模块 createSigner 返回的 ${field} 必须是函数：${filePath}`);
  }
  return (value as () => void | Promise<void>).bind(raw);
}

function normalizeSigner(raw: unknown, filePath: string): FileSigner {
  if (!raw || (typeof raw !== 'object' && typeof raw !== 'function')) {
    throw new TypeError(`本地签名模块 createSigner 返回值必须是包含 sign 方法的对象：${filePath}`);
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.sign !== 'function') {
    throw new TypeError(`本地签名模块 createSigner 返回值缺少 sign 方法：${filePath}`);
  }
  const onOnline = readOptionalHook(raw, record, 'onOnline', filePath);
  const onOffline = readOptionalHook(raw, record, 'onOffline', filePath);
  const dispose = readOptionalHook(raw, record, 'dispose', filePath);
  return {
    sign: (record.sign as FileSignFn).bind(raw),
    ...(onOnline ? { onOnline } : {}),
    ...(onOffline ? { onOffline } : {}),
    ...(dispose ? { dispose } : {}),
  };
}

function resolveRequestType(value: unknown): SsoRequestType {
  if (value === 'D2Auth' || value === SsoRequestType.D2Auth) return SsoRequestType.D2Auth;
  if (value === 'Simple' || value === SsoRequestType.Simple) return SsoRequestType.Simple;
  throw new TypeError(`无效的 sendPacket requestType：${String(value)}`);
}

function resolveEncryptType(value: unknown): SsoEncryptType {
  if (value === 'None' || value === SsoEncryptType.None) return SsoEncryptType.None;
  if (value === 'WithD2Key' || value === SsoEncryptType.WithD2Key) return SsoEncryptType.WithD2Key;
  if (value === 'WithEmptyKey' || value === SsoEncryptType.WithEmptyKey) return SsoEncryptType.WithEmptyKey;
  throw new TypeError(`无效的 sendPacket encryptType：${String(value)}`);
}

function toSendPacketOptions(options: FileSignSendPacketOptions | null | undefined): SendPacketOptions | null {
  if (options === undefined || options === null) return null;
  if (typeof options !== 'object') {
    throw new TypeError('sendPacket 的 options 必须是对象');
  }

  let timeoutMillis: number | undefined;
  if (options.timeoutMillis !== undefined && options.timeoutMillis !== null) {
    if (
      typeof options.timeoutMillis !== 'number' ||
      !Number.isSafeInteger(options.timeoutMillis) ||
      options.timeoutMillis <= 0
    ) {
      throw new TypeError('sendPacket 的 timeoutMillis 必须是正整数');
    }
    timeoutMillis = options.timeoutMillis;
  }

  let requestType: SsoRequestType | undefined;
  if (options.requestType !== undefined && options.requestType !== null) {
    requestType = resolveRequestType(options.requestType);
  }

  let encryptType: SsoEncryptType | undefined;
  if (options.encryptType !== undefined && options.encryptType !== null) {
    encryptType = resolveEncryptType(options.encryptType);
  }

  let authenticating: boolean | undefined;
  if (options.authenticating !== undefined && options.authenticating !== null) {
    if (typeof options.authenticating !== 'boolean') {
      throw new TypeError('sendPacket 的 authenticating 必须是布尔值');
    }
    authenticating = options.authenticating;
  }

  let ssoReservedMsgType: number | undefined;
  if (options.ssoReservedMsgType !== undefined && options.ssoReservedMsgType !== null) {
    if (typeof options.ssoReservedMsgType !== 'number' || !Number.isInteger(options.ssoReservedMsgType)) {
      throw new TypeError('sendPacket 的 ssoReservedMsgType 必须是整数');
    }
    ssoReservedMsgType = options.ssoReservedMsgType;
  }

  return {
    ...(timeoutMillis !== undefined ? { timeoutMillis } : {}),
    ...(requestType !== undefined ? { requestType } : {}),
    ...(encryptType !== undefined ? { encryptType } : {}),
    ...(authenticating !== undefined ? { authenticating } : {}),
    ...(ssoReservedMsgType !== undefined ? { ssoReservedMsgType } : {}),
  };
}

function expectOptionalBytes(value: unknown, field: 'token' | 'extra', cmd: string): Int8Array {
  if (value === undefined || value === null) return emptyBytes;
  if (!types.isUint8Array(value)) {
    throw new TypeError(`本地签名模块返回的 ${field} 必须是 Uint8Array（cmd=${cmd}）`);
  }
  return toInt8Copy(value);
}

function normalizeSignOutput(rawResult: unknown, cmd: string): SignResult | null {
  if (rawResult === null || rawResult === undefined) return null;
  if (typeof rawResult !== 'object') {
    throw new TypeError(`本地签名模块返回值必须是对象（cmd=${cmd}）`);
  }

  const record = rawResult as Record<string, unknown>;
  if (!types.isUint8Array(record.sign)) {
    throw new TypeError(`本地签名模块返回的 sign 必须是 Uint8Array（cmd=${cmd}）`);
  }

  const token = expectOptionalBytes(record.token, 'token', cmd);
  const extra = expectOptionalBytes(record.extra, 'extra', cmd);
  return new SignResult(toInt8Copy(record.sign), token, extra);
}

/**
 * Manages a per-account cached local `.mjs` / `.node` signer and bridges its optional `sendPacket` channel and
 * online/offline lifecycle hooks to the account's active `@acidify/core` protocol client across reconnects.
 */
export class FileSignHost {
  private readonly logger: Logger;
  private readonly getClient: () => AcidifyProtocolClient | undefined;
  private readonly dataDir: string | null;
  private readonly sendPacketFn: FileSignSendPacketFn;
  private readonly isOnlineFn: () => boolean;
  private cached: CachedFileSigner | undefined;
  private loading:
    | { cacheKey: string; filePath: string; appInfoKey: string; promise: Promise<CachedFileSigner> }
    | undefined;
  private generation = 0;
  private online = false;
  private readonly signFallbackClients: AcidifyProtocolClient[] = [];

  constructor(options: FileSignHostOptions) {
    this.logger = options.logger;
    this.getClient = options.getClient;
    this.dataDir = options.dataDir;
    this.sendPacketFn = (cmd, payload, sendOptions) => this.sendPacket(cmd, payload, sendOptions);
    this.isOnlineFn = () => this.online;
  }

  private isReadyClient(client: AcidifyProtocolClient | undefined): client is AcidifyProtocolClient {
    return (
      client !== undefined &&
      (client.connectionState instanceof ConnectionStateConnected ||
        client.connectionState instanceof ConnectionStateOnline)
    );
  }

  private resolveActiveClient(): AcidifyProtocolClient {
    const primary = this.getClient();
    if (this.isReadyClient(primary)) return primary;
    for (let i = this.signFallbackClients.length - 1; i >= 0; i -= 1) {
      const candidate = this.signFallbackClients[i];
      if (this.isReadyClient(candidate)) return candidate;
    }
    throw new Error('当前连接未就绪，无法发送协议包');
  }

  private async sendPacket(
    cmd: string,
    payload: Uint8Array | Int8Array,
    options?: FileSignSendPacketOptions | null,
  ): Promise<FileSignSsoResponse> {
    if (typeof cmd !== 'string' || cmd.length === 0) {
      throw new TypeError('sendPacket 的 cmd 必须是非空字符串');
    }
    const int8Payload = toInt8Payload(payload);
    const nativeOptions = toSendPacketOptions(options);
    const client = this.resolveActiveClient();
    const response = await client.sendPacket(cmd, int8Payload, nativeOptions);
    return {
      retCode: response.retCode,
      command: response.command,
      response: toUint8Copy(response.response),
      sequence: response.sequence,
      extra: response.extra ?? null,
    };
  }

  private invokeLifecycleHook(entry: CachedFileSigner | undefined, hook: 'onOnline' | 'onOffline'): void {
    const fn = entry?.[hook];
    if (!fn) return;
    try {
      const result = fn();
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).catch((error: unknown) => {
          this.logger.warn(`Local sign provider ${hook} hook failed (${entry.filePath})`, error);
        });
      }
    } catch (error) {
      this.logger.warn(`Local sign provider ${hook} hook failed (${entry.filePath})`, error);
    }
  }

  /**
   * Updates the account's online flag and fires the cached signer's `onOnline` / `onOffline` hook on transitions.
   * Idempotent: repeated calls with the same boolean value are ignored.
   */
  setOnline(next: boolean): void {
    if (this.online === next) return;
    this.online = next;
    this.invokeLifecycleHook(this.cached, next ? 'onOnline' : 'onOffline');
  }

  private async disposeSigner(entry: CachedFileSigner | undefined): Promise<void> {
    if (!entry?.dispose) return;
    try {
      await entry.dispose();
    } catch (error) {
      this.logger.warn(`Failed to dispose local sign provider (${entry.filePath})`, error);
    }
  }

  /** Drops any cached signer when the account switches module paths or changes PC AppInfo parameters. */
  async syncSettings(
    rawUrl: string | undefined,
    appInfo?: { qua: string; version: string; subAppId: number },
  ): Promise<void> {
    if (!rawUrl || !isFileSignUrl(rawUrl)) {
      await this.clear();
      return;
    }
    const nextPath = tryResolveFilePath(rawUrl);
    if (!nextPath) {
      await this.clear();
      return;
    }
    const expectedAppKey = appInfo ? appInfoCacheKey(appInfo) : undefined;
    if (
      (this.cached &&
        (this.cached.filePath !== nextPath ||
          (expectedAppKey !== undefined && this.cached.appInfoKey !== expectedAppKey))) ||
      (this.loading &&
        (this.loading.filePath !== nextPath ||
          (expectedAppKey !== undefined && this.loading.appInfoKey !== expectedAppKey)))
    ) {
      await this.clear();
    }
  }

  /** Evicts and disposes the currently cached signer, cancelling any in-flight initialization. */
  async clear(): Promise<void> {
    this.generation += 1;
    const previous = this.cached;
    this.cached = undefined;
    this.loading = undefined;
    await this.disposeSigner(previous);
  }

  async dispose(): Promise<void> {
    this.setOnline(false);
    await this.clear();
  }

  private async getOrLoad(rawUrl: string, identity: FileSignerIdentity): Promise<CachedFileSigner> {
    const resolved = await resolveFileModule(rawUrl);
    const idKey = identityCacheKey(identity);
    const appKey = appInfoCacheKey(identity);
    const moduleKey = resolved.ext === '.mjs' ? `${resolved.filePath}:${resolved.mtimeMs}` : resolved.filePath;
    const cacheKey = `${moduleKey}#${idKey}`;
    if (this.cached?.cacheKey === cacheKey) return this.cached;
    if (this.loading?.cacheKey === cacheKey) return this.loading.promise;

    const generation = ++this.generation;
    const previous = this.cached;
    this.cached = undefined;

    const promise = (async (): Promise<CachedFileSigner> => {
      await this.disposeSigner(previous);
      const loaded = await loadRawModule(resolved);
      const exported = extractModuleExport(loaded, resolved.filePath);

      let entry: CachedFileSigner;
      if (exported.kind === 'factory') {
        if (this.dataDir) {
          await mkdir(this.dataDir, { recursive: true });
        }
        const rawSigner = await exported.createSigner({
          sendPacket: this.sendPacketFn,
          identity: { ...identity },
          dataDir: this.dataDir,
          isOnline: this.isOnlineFn,
        });
        const signer = normalizeSigner(rawSigner, resolved.filePath);
        entry = {
          cacheKey,
          filePath: resolved.filePath,
          appInfoKey: appKey,
          sign: signer.sign,
          onOnline: signer.onOnline,
          onOffline: signer.onOffline,
          dispose: signer.dispose,
        };
      } else {
        entry = {
          cacheKey,
          filePath: resolved.filePath,
          appInfoKey: appKey,
          sign: exported.sign,
        };
      }

      if (this.generation !== generation) {
        await this.disposeSigner(entry);
        throw new Error('本地签名模块加载已取消');
      }
      this.cached = entry;
      return entry;
    })();

    this.loading = { cacheKey, filePath: resolved.filePath, appInfoKey: appKey, promise };
    try {
      return await promise;
    } finally {
      if (this.loading?.promise === promise) {
        this.loading = undefined;
      }
    }
  }

  /**
   * Creates a lightweight `SignProvider` shell suitable for passing into `AcidifyClient.createPc`, then loads or
   * reuses the cached signer via `ready(...)` once `createPc` has populated the session's `guid`.
   */
  createDeferredProvider(fallbackUin: number): DeferredFileSignProvider {
    let entry: CachedFileSigner | undefined;
    let boundClient: AcidifyProtocolClient | undefined;

    const provider: SignProvider = {
      sign: async (request: SignRequest): Promise<SignResult | null> => {
        if (!isSignRequired(request.qua, request.cmd)) return null;
        if (!entry) {
          throw new Error('本地签名模块尚未完成初始化');
        }

        const payload: FileSignPayload = {
          command: request.cmd,
          body: toUint8Copy(request.payload),
          seq: request.seq,
          qua: request.qua,
          uin: request.uin !== 0n ? Number(request.uin) : fallbackUin,
          guid: toHex(request.guid),
        };

        const client = boundClient;
        if (client) this.signFallbackClients.push(client);
        let rawResult: unknown;
        try {
          rawResult = await entry.sign(payload);
        } catch (error) {
          this.logger.warn(`Local sign provider failed for ${request.cmd}`, error);
          throw error;
        } finally {
          if (client) {
            const idx = this.signFallbackClients.lastIndexOf(client);
            if (idx !== -1) this.signFallbackClients.splice(idx, 1);
          }
        }

        return normalizeSignOutput(rawResult, request.cmd);
      },
      [SignProvider.Symbol]: true,
    };

    return {
      provider,
      ready: async (rawUrl: string, identity: FileSignerIdentity, client: AcidifyProtocolClient): Promise<void> => {
        boundClient = client;
        entry = await this.getOrLoad(rawUrl, identity);
      },
    };
  }
}
