import type { QuickLoginCredentials } from '@acidify/cecilia-core/model/login';
import type { AccountsState, AddAccountInput } from '@acidify/cecilia-core/profiles';
import {
  type ControlAccountIdPayload,
  type ControlAddAccountPayload,
  type ControlErrorCode,
  ControlFrameDecoder,
  type ControlResponse,
  type ControlStateSnapshot,
  type ControlStreamFrame,
  h2ControlAddAccountPath,
  h2ControlEventsPath,
  h2ControlRemoveAccountPath,
  h2ControlStatePath,
  h2ControlSwitchAccountPath,
} from '@acidify/cecilia-rpc/control-protocol';
import {
  type Http2ConnectionState,
  Http2CoreClient,
  type Http2ProtocolMismatch,
  Http2TransportError,
} from '@acidify/cecilia-rpc/h2-client';
import type { Logger } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';
import { MessageChannelMain, type WebContents } from 'electron';

import type { AccountStatus, LocalFileUploadRequest } from '#account/control.ts';
import { type CoreRpcSubscribeHandlers, callHttp2Core, mapCoreRpcError } from './core-rpc.ts';
import { bridgePortToHttp2, Http2FileUploadTransport, Http2HistoryImportTransport } from './h2-bridge.ts';
import { corePortChannel } from './local.ts';
import type {
  AccountAlertEvent,
  AccountRunner,
  FileUploadProgressCallback,
  FileUploadTransport,
  HistoryImportTransport,
} from './service.ts';

const remoteResumeReconnectThresholdMs = 15_000;
const defaultInitializeTimeoutMs = 4_000;

export interface RemoteAccountOptions {
  url: string;
  token?: string | undefined;
  appVersion?: string | undefined;
  rejectUnauthorized?: boolean | undefined;
  /** Optional cleanup hook invoked when this backend disposes (used by dev-mode managed remote server). */
  onDispose?: (() => Promise<void>) | undefined;
}

const controlTrpcCode = {
  BAD_REQUEST: 'BAD_REQUEST',
  UNAUTHORIZED: 'UNAUTHORIZED',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  PRECONDITION_FAILED: 'PRECONDITION_FAILED',
  INTERNAL_SERVER_ERROR: 'INTERNAL_SERVER_ERROR',
} satisfies Record<ControlErrorCode, TRPCError['code']>;

function toControlError(error: unknown) {
  if (error instanceof TRPCError) return error;
  if (error instanceof Http2TransportError) {
    const code = error.code === 'INCOMPATIBLE_PROTOCOL' ? 'PRECONDITION_FAILED' : error.code;
    return new TRPCError({ code, message: error.message });
  }
  return new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: '无法连接远端服务' });
}

function unwrapControlResponse<T>(response: ControlResponse<T>) {
  if (response.ok) return response.data;
  throw new TRPCError({ code: controlTrpcCode[response.code], message: response.message });
}

/**
 * Remote `AccountBackend` connecting Electron Main to a standalone HTTP/2 `CeciliaDaemon` over a single multiplexed
 * `ClientHttp2Session`. Renderers keep using `MessagePort` unchanged via `bridgePortToHttp2`, while file uploads
 * automatically fall back to `Http2FileUploadTransport` (`supportsLocalFileUpload() === false`).
 */
export class RemoteAccountBackend implements AccountRunner {
  readonly mode = 'remote' as const;
  private readonly client: Http2CoreClient;
  private readonly logger: Logger;
  private readonly onDisposeHook: (() => Promise<void>) | undefined;

  private readonly windowBridges = new Map<WebContents, () => void>();
  private readonly coreSubscriptions = new Set<{
    path: string;
    input: unknown;
    handlers: CoreRpcSubscribeHandlers<unknown>;
    stop?: (() => void) | undefined;
  }>();
  private readonly statusListeners = new Set<(status: AccountStatus) => void>();
  private readonly alertListeners = new Set<(event: AccountAlertEvent) => void>();
  private readonly accountsListeners = new Set<(state: AccountsState | null) => void>();
  private readonly connectionListeners = new Set<
    (
      state: Http2ConnectionState,
      error?: string,
      serverVersion?: string,
      allowPluginProtocolPackets?: boolean,
      protocolMismatch?: Http2ProtocolMismatch,
    ) => void
  >();

  private status: AccountStatus = { login: 'offline', unread: 0 };
  private accountsState: AccountsState = { activeId: null, profiles: [] };
  private connectionState: Http2ConnectionState = 'disconnected';
  private connectionError: string | undefined;
  private protocolMismatch: Http2ProtocolMismatch | undefined;
  private serverVersion: string | undefined;
  private allowPluginProtocolPackets: boolean | undefined;
  private hasInitialSnapshot = false;
  private stopControlStream: (() => void) | undefined;
  private offClientState: (() => void) | undefined;
  private stopping = false;

  constructor(options: RemoteAccountOptions, logger: Logger) {
    this.logger = logger;
    this.onDisposeHook = options.onDispose;
    this.client = new Http2CoreClient({
      url: options.url,
      token: options.token,
      appVersion: options.appVersion,
      rejectUnauthorized: options.rejectUnauthorized,
      logger,
    });
  }

  getConnectionInfo(): {
    state: Http2ConnectionState;
    error?: string | undefined;
    serverVersion?: string | undefined;
    allowPluginProtocolPackets?: boolean | undefined;
    protocolMismatch?: Http2ProtocolMismatch | undefined;
  } {
    return {
      state: this.connectionState,
      error: this.connectionError,
      serverVersion: this.serverVersion,
      allowPluginProtocolPackets: this.allowPluginProtocolPackets,
      protocolMismatch: this.protocolMismatch,
    };
  }

  onConnectionChange(
    listener: (
      state: Http2ConnectionState,
      error?: string,
      serverVersion?: string,
      allowPluginProtocolPackets?: boolean,
      protocolMismatch?: Http2ProtocolMismatch,
    ) => void,
  ): () => void {
    this.connectionListeners.add(listener);
    return () => {
      this.connectionListeners.delete(listener);
    };
  }

  reconnectNow() {
    if (this.stopping) return;
    this.connectionError = undefined;
    this.protocolMismatch = undefined;
    this.client.reconnectNow();
  }

  onSystemResume(sleepMs?: number) {
    if (this.stopping) return;
    if (this.connectionState !== 'connected' || sleepMs === undefined || sleepMs >= remoteResumeReconnectThresholdMs) {
      const duration = sleepMs === undefined ? 'unknown duration' : `${Math.round(sleepMs / 1000)}s`;
      this.logger.info(`System resumed after ${duration}; refreshing remote HTTP/2 connection`);
      this.client.reconnectOnResume();
    }
  }

  /** Fetches the initial control snapshot once so windows open with the active remote profile already known. */
  async initialize(timeoutMs = defaultInitializeTimeoutMs): Promise<void> {
    this.client.start();
    this.connectionState = this.client.state;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await this.client.requestCbor<ControlResponse<ControlStateSnapshot>>(
        'GET',
        h2ControlStatePath,
        undefined,
        controller.signal,
      );
      const snapshot = unwrapControlResponse(response);
      this.accountsState = snapshot.accounts;
      this.status = snapshot.status;
      this.serverVersion = snapshot.serverVersion || undefined;
      this.allowPluginProtocolPackets = snapshot.allowPluginProtocolPackets === true;
      this.connectionState = 'connected';
      this.connectionError = undefined;
      this.protocolMismatch = undefined;
      this.hasInitialSnapshot = true;
    } catch (error) {
      if (controller.signal.aborted) {
        this.connectionError = this.client.lastError ?? '连接远端服务超时';
        this.protocolMismatch = this.client.protocolMismatch;
      } else if (error instanceof Http2TransportError) {
        this.connectionError = error.message;
        this.protocolMismatch = error.protocolMismatch;
        if (error.serverVersion) this.serverVersion = error.serverVersion;
      } else if (error instanceof TRPCError) {
        this.connectionError = error.message;
        this.protocolMismatch = this.client.protocolMismatch;
      } else {
        this.connectionError = this.client.lastError ?? '无法连接到远端服务';
        this.protocolMismatch = this.client.protocolMismatch;
      }
      if (!this.serverVersion && this.client.protocolServerVersion) {
        this.serverVersion = this.client.protocolServerVersion;
      }
      this.connectionState = this.client.state;
      this.logger.warn('Initial remote daemon snapshot failed; will sync once connected', error);
    } finally {
      clearTimeout(timer);
    }
  }

  start() {
    this.client.start();
    this.offClientState = this.client.onStateChange((state, error) => {
      const nextError = state === 'connected' ? undefined : (error ?? this.connectionError);
      const nextMismatch = state === 'connected' ? undefined : (this.client.protocolMismatch ?? this.protocolMismatch);
      const nextServerVersion = this.client.protocolServerVersion ?? this.serverVersion;
      this.emitConnection(state, nextError, nextServerVersion, this.allowPluginProtocolPackets, nextMismatch);
      if (state === 'reconnecting' || state === 'disconnected') {
        this.setStatus({ login: 'offline', unread: 0 });
      }
    });

    let decoder = new ControlFrameDecoder();
    this.stopControlStream = this.client.openRawStream(h2ControlEventsPath, {
      onStart: () => {
        decoder = new ControlFrameDecoder();
        this.emitConnection('connected', undefined, this.serverVersion, this.allowPluginProtocolPackets, undefined);
      },
      onChunk: (chunk) => {
        try {
          for (const frame of decoder.push(chunk)) {
            this.applyControlFrame(frame);
          }
        } catch (error) {
          this.logger.warn('Malformed control stream frame from remote daemon', error);
        }
      },
      onError: (error) => {
        this.emitConnection(
          this.client.state,
          error.message,
          error.serverVersion ?? this.serverVersion,
          this.allowPluginProtocolPackets,
          error.protocolMismatch,
        );
        this.logger.warn(`Remote control stream error (${error.code}): ${error.message}`);
      },
    });
  }

  getStatus(): AccountStatus {
    return this.status;
  }

  onStatusChange(listener: (status: AccountStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  onAlert(listener: (event: AccountAlertEvent) => void): () => void {
    this.alertListeners.add(listener);
    return () => {
      this.alertListeners.delete(listener);
    };
  }

  getAccountsState(): AccountsState {
    return {
      activeId: this.accountsState.activeId,
      profiles: this.accountsState.profiles.map((profile) => ({ ...profile })),
    };
  }

  onAccountsChange(listener: (state: AccountsState | null) => void): () => void {
    this.accountsListeners.add(listener);
    return () => {
      this.accountsListeners.delete(listener);
    };
  }

  async addAccount(input: AddAccountInput): Promise<AccountsState> {
    try {
      const response = await this.client.requestCbor<ControlResponse<AccountsState>>(
        'POST',
        h2ControlAddAccountPath,
        input satisfies ControlAddAccountPayload,
      );
      const state = unwrapControlResponse(response);
      this.updateAccountsState(state);
      return this.getAccountsState();
    } catch (error) {
      throw toControlError(error);
    }
  }

  async switchAccount(id: string): Promise<AccountsState> {
    try {
      const response = await this.client.requestCbor<ControlResponse<AccountsState>>(
        'POST',
        h2ControlSwitchAccountPath,
        { id } satisfies ControlAccountIdPayload,
      );
      const state = unwrapControlResponse(response);
      this.updateAccountsState(state);
      return this.getAccountsState();
    } catch (error) {
      throw toControlError(error);
    }
  }

  /**
   * Deletes the profile on the remote daemon only; intentionally leaves local `data/profiles/<id>/` untouched so any
   * local SQLite profile for the same QQ number is never accidentally removed.
   */
  async removeAccount(id: string): Promise<AccountsState> {
    try {
      const response = await this.client.requestCbor<ControlResponse<AccountsState>>(
        'POST',
        h2ControlRemoveAccountPath,
        { id } satisfies ControlAccountIdPayload,
      );
      const state = unwrapControlResponse(response);
      this.updateAccountsState(state);
      return this.getAccountsState();
    } catch (error) {
      throw toControlError(error);
    }
  }

  connect(window: WebContents) {
    if (!this.windowBridges.has(window)) {
      window.once('destroyed', () => {
        const close = this.windowBridges.get(window);
        this.windowBridges.delete(window);
        close?.();
      });
    }
    this.connectTo(window);
  }

  supportsLocalFileUpload(): boolean {
    return false;
  }

  uploadLocalFile(
    _request: LocalFileUploadRequest,
    _onProgress?: FileUploadProgressCallback,
  ): Promise<{ fileId: string }> {
    return Promise.reject(new TRPCError({ code: 'PRECONDITION_FAILED', message: '远端模式不支持本地直传' }));
  }

  openFileUploadTransport(): FileUploadTransport | undefined {
    if (this.stopping) return undefined;
    return new Http2FileUploadTransport(this.client);
  }

  openHistoryImportTransport(): HistoryImportTransport | undefined {
    if (this.stopping) return undefined;
    return new Http2HistoryImportTransport(this.client);
  }

  queryCore<TOutput = unknown>(path: string, input?: unknown, signal?: AbortSignal): Promise<TOutput> {
    if (this.stopping) {
      return Promise.reject(new TRPCError({ code: 'PRECONDITION_FAILED', message: '账号连接已断开' }));
    }
    return callHttp2Core<TOutput>(this.client, 'query', path, input, signal);
  }

  mutateCore<TOutput = unknown>(path: string, input?: unknown, signal?: AbortSignal): Promise<TOutput> {
    if (this.stopping) {
      return Promise.reject(new TRPCError({ code: 'PRECONDITION_FAILED', message: '账号连接已断开' }));
    }
    return callHttp2Core<TOutput>(this.client, 'mutation', path, input, signal);
  }

  subscribeCore<TData = unknown>(path: string, input: unknown, handlers: CoreRpcSubscribeHandlers<TData>): () => void {
    if (this.stopping) return () => {};
    const entry: {
      path: string;
      input: unknown;
      handlers: CoreRpcSubscribeHandlers<unknown>;
      stop?: (() => void) | undefined;
    } = {
      path,
      input,
      handlers: handlers as CoreRpcSubscribeHandlers<unknown>,
    };
    this.coreSubscriptions.add(entry);
    entry.stop = this.attachRemoteSubscription(entry);
    return () => {
      if (!this.coreSubscriptions.delete(entry)) return;
      entry.stop?.();
      entry.stop = undefined;
    };
  }

  private attachRemoteSubscription(entry: {
    path: string;
    input: unknown;
    handlers: CoreRpcSubscribeHandlers<unknown>;
  }) {
    return this.client.subscribe(entry.path, entry.input, {
      onData: (data) => entry.handlers.onData(data),
      onError: (error) => entry.handlers.onError?.(mapCoreRpcError(error, '远端连接异常')),
      onReset: () => entry.handlers.onReset?.(),
    });
  }

  async fetchQuickLoginCredentials(signal?: AbortSignal): Promise<QuickLoginCredentials> {
    if (this.stopping) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: '账号连接已断开' });
    }
    try {
      const response = await this.client.call('mutation', 'login.quickLoginCredentials', undefined, signal);
      if (response.ok) return response.data as QuickLoginCredentials;
      const shape = response.error as { message?: unknown; data?: { code?: unknown } } | undefined;
      if (shape?.data?.code === 'NOT_FOUND') {
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: '远端服务版本暂不支持网页快捷登录' });
      }
      const message =
        typeof shape?.message === 'string' && shape.message ? shape.message : '无法从远端服务获取快捷登录凭据';
      throw new TRPCError({ code: 'BAD_GATEWAY', message });
    } catch (error) {
      throw toControlError(error);
    }
  }

  setPluginProtocolPacketsEnabled(_enabled: boolean): void {
    // Remote daemon enforces its own `--allow-plugin-protocol-packets` flag independently.
  }

  async dispose(): Promise<void> {
    this.stopping = true;
    this.offClientState?.();
    this.offClientState = undefined;
    this.stopControlStream?.();
    this.stopControlStream = undefined;

    for (const close of this.windowBridges.values()) close();
    this.windowBridges.clear();
    for (const entry of this.coreSubscriptions) entry.stop?.();
    this.coreSubscriptions.clear();

    this.statusListeners.clear();
    this.alertListeners.clear();
    for (const listener of this.accountsListeners) listener(null);
    this.accountsListeners.clear();
    this.connectionListeners.clear();

    this.client.dispose();
    await this.onDisposeHook?.().catch((error: unknown) => {
      this.logger.warn('Failed to stop managed dev remote server', error);
    });
  }

  private emitConnection(
    state: Http2ConnectionState,
    error: string | undefined,
    serverVersion = this.serverVersion,
    allowPluginProtocolPackets = this.allowPluginProtocolPackets,
    protocolMismatch = this.protocolMismatch,
  ) {
    if (
      this.connectionState === state &&
      this.connectionError === error &&
      this.serverVersion === serverVersion &&
      this.allowPluginProtocolPackets === allowPluginProtocolPackets &&
      this.protocolMismatch === protocolMismatch
    ) {
      return;
    }
    this.connectionState = state;
    this.connectionError = error;
    this.serverVersion = serverVersion;
    this.allowPluginProtocolPackets = allowPluginProtocolPackets;
    this.protocolMismatch = protocolMismatch;
    for (const listener of this.connectionListeners) {
      listener(state, error, serverVersion, allowPluginProtocolPackets, protocolMismatch);
    }
  }

  private setStatus(status: AccountStatus) {
    this.status = status;
    for (const listener of this.statusListeners) listener(status);
  }

  private updateAccountsState(next: AccountsState) {
    const previousActiveId = this.accountsState.activeId;
    const hadSnapshot = this.hasInitialSnapshot;
    this.accountsState = next;
    this.hasInitialSnapshot = true;

    const snapshot = this.getAccountsState();
    for (const listener of this.accountsListeners) listener(snapshot);

    if (hadSnapshot && previousActiveId !== next.activeId) {
      for (const window of this.windowBridges.keys()) this.connectTo(window);
      for (const entry of [...this.coreSubscriptions]) {
        entry.stop?.();
        entry.stop = this.attachRemoteSubscription(entry);
        entry.handlers.onReset?.();
      }
    }
  }

  private applyControlFrame(frame: ControlStreamFrame) {
    switch (frame.kind) {
      case 'snapshot':
        this.emitConnection(
          this.connectionState,
          this.connectionError,
          frame.serverVersion || this.serverVersion,
          frame.allowPluginProtocolPackets === true,
        );
        this.updateAccountsState(frame.accounts);
        this.setStatus(frame.status);
        break;
      case 'accounts':
        this.updateAccountsState(frame.state);
        break;
      case 'status':
        this.setStatus(frame.status);
        break;
      case 'alert':
        for (const listener of this.alertListeners) {
          listener({ kind: 'show', profileId: this.accountsState.activeId, alert: frame.alert });
        }
        break;
      case 'alert-dismiss':
        for (const listener of this.alertListeners) {
          listener({ kind: 'dismiss', profileId: this.accountsState.activeId, dismiss: frame.dismiss });
        }
        break;
      case 'request-alert':
        for (const listener of this.alertListeners) {
          listener({ kind: 'show-request', profileId: this.accountsState.activeId, alert: frame.alert });
        }
        break;
      case 'request-alert-dismiss':
        for (const listener of this.alertListeners) {
          listener({ kind: 'dismiss-request', profileId: this.accountsState.activeId, dismiss: frame.dismiss });
        }
        break;
      case 'mail-alert':
        for (const listener of this.alertListeners) {
          listener({ kind: 'show-mail', profileId: this.accountsState.activeId, alert: frame.alert });
        }
        break;
      case 'mail-alert-dismiss':
        for (const listener of this.alertListeners) {
          listener({ kind: 'dismiss-mail', profileId: this.accountsState.activeId });
        }
        break;
      case 'ping':
        break;
    }
  }

  private connectTo(window: WebContents) {
    if (this.stopping || window.isDestroyed()) return;
    this.windowBridges.get(window)?.();

    const { port1, port2 } = new MessageChannelMain();
    const close = bridgePortToHttp2(port1, this.client, {
      onReset: () => {
        if (!this.stopping && !window.isDestroyed()) this.connectTo(window);
      },
    });
    this.windowBridges.set(window, close);
    window.postMessage(corePortChannel, null, [port2]);
  }
}
