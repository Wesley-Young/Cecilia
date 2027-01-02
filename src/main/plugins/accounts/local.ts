import type { AppErrorKind } from '@acidify/cecilia-core/errors';
import type { QuickLoginCredentials } from '@acidify/cecilia-core/model/login';
import {
  type AccountSettings,
  customAppInfoId,
  parseCustomAppInfo,
  validateSignUrl,
} from '@acidify/cecilia-core/model/settings';
import {
  type AccountsState,
  type AddAccountInput,
  type ProfileStore,
  profileIdOf,
} from '@acidify/cecilia-core/profiles';
import type { Logger } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';
import { MessageChannelMain, type UtilityProcess, utilityProcess, type WebContents } from 'electron';

import type {
  AccountConfig,
  AccountMessage,
  AccountStatus,
  HostMessage,
  LocalFileUploadError,
  LocalFileUploadRequest,
} from '#account/control.ts';
import { writeForwardedLog } from '#main/logging.ts';
import type { NetworkService } from '#main/plugins/network/service.ts';
import type { SecretStore } from '#main/plugins/secrets/service.ts';
import { type CoreRpcSubscribeHandlers, PortCoreRpcSession } from './core-rpc.ts';
import { callPortMutation, PortFileUploadTransport, PortHistoryImportTransport } from './port-upload.ts';
import type {
  AccountAlertEvent,
  AccountRunner,
  FileUploadProgressCallback,
  FileUploadTransport,
  HistoryImportTransport,
} from './service.ts';

import { join } from 'node:path';

/** The channel a window's preload listens on for the port to its account. */
export const corePortChannel = 'cecilia:core-port';

/** Delays before restarting an account process that exited on its own; the last one repeats. */
const restartDelays = [1_000, 5_000, 30_000];
/** How long an account may take to go offline and close its database before it is killed. */
const stopTimeout = 5_000;
/** Maximum time to wait for a newly started account process to report ready during a switch. */
const readyTimeout = 15_000;

const trpcCodeByKind = {
  bad_request: 'BAD_REQUEST',
  forbidden: 'FORBIDDEN',
  not_found: 'NOT_FOUND',
  conflict: 'CONFLICT',
  precondition_failed: 'PRECONDITION_FAILED',
  too_many_requests: 'TOO_MANY_REQUESTS',
  bad_gateway: 'BAD_GATEWAY',
  internal: 'INTERNAL_SERVER_ERROR',
} satisfies Record<AppErrorKind | 'internal', TRPCError['code']>;

function toUploadTrpcError(error: LocalFileUploadError) {
  return new TRPCError({ code: trpcCodeByKind[error.kind], message: error.message });
}

export interface LocalAccountOptions {
  entry: string;
  profilesDir: string;
  mock: boolean;
  mockQuiet?: boolean | undefined;
  allowPluginProtocolPackets?: boolean | undefined;
}

/**
 * Local all-in-one `AccountBackend` running the active profile in a colocated Electron `utilityProcess`. Switching
 * accounts stops the current process cleanly, starts the target profile without touching the old profile's files, and
 * hands every open window a fresh `MessagePort`.
 */
export class LocalAccountBackend implements AccountRunner {
  readonly mode = 'local' as const;
  private readonly options: LocalAccountOptions;
  private readonly profiles: ProfileStore;
  private readonly secrets: SecretStore;
  private readonly network: NetworkService;
  private readonly logger: Logger;
  private child: UtilityProcess | undefined;
  private coreSession: PortCoreRpcSession | undefined;
  private readonly coreSubscriptions = new Set<{
    path: string;
    input: unknown;
    handlers: CoreRpcSubscribeHandlers<unknown>;
    stop?: (() => void) | undefined;
  }>();
  private readonly stoppedChildren = new WeakSet<UtilityProcess>();
  private readonly windows = new Set<WebContents>();
  private readonly statusListeners = new Set<(status: AccountStatus) => void>();
  private readonly alertListeners = new Set<(event: AccountAlertEvent) => void>();
  private readonly accountsListeners = new Set<(state: AccountsState | null) => void>();
  private nextControlId = 1;
  private readonly pendingLocalUploads = new Map<
    number,
    {
      child: UtilityProcess;
      onProgress?: FileUploadProgressCallback | undefined;
      resolve: (result: { fileId: string }) => void;
      reject: (error: TRPCError) => void;
    }
  >();
  private status: AccountStatus = { login: 'logged-out', unread: 0 };
  private validAppInfos = new Set<string>();
  private restarts = 0;
  private restartTimer: NodeJS.Timeout | undefined;
  private pluginProtocolPacketsEnabled: boolean;
  private stopping = false;
  private transitioning = false;

  constructor(
    options: LocalAccountOptions,
    profiles: ProfileStore,
    secrets: SecretStore,
    network: NetworkService,
    logger: Logger,
  ) {
    this.options = options;
    this.profiles = profiles;
    this.secrets = secrets;
    this.network = network;
    this.logger = logger;
    this.pluginProtocolPacketsEnabled = options.allowPluginProtocolPackets === true;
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
    return this.profiles.getState();
  }

  onAccountsChange(listener: (state: AccountsState | null) => void): () => void {
    this.accountsListeners.add(listener);
    return () => {
      this.accountsListeners.delete(listener);
    };
  }

  private setStatus(status: AccountStatus) {
    this.status = status;
    for (const listener of this.statusListeners) listener(status);
  }

  private emitAlert(event: AccountAlertEvent) {
    for (const listener of this.alertListeners) listener(event);
  }

  private emitAccounts() {
    const snapshot = this.getAccountsState();
    for (const listener of this.accountsListeners) listener(snapshot);
  }

  start() {
    void this.startCurrentChild().catch((error: unknown) => {
      this.logger.error('Failed to start account process', error);
    });
  }

  /** Creates a new isolated profile for `input.uin`, switches to it, and seeds its initial settings. */
  async addAccount(input: AddAccountInput): Promise<AccountsState> {
    if (this.options.mock) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '模拟模式不支持添加账号' });
    }
    const signUrl = input.signUrl.trim();
    const signUrlError = validateSignUrl(signUrl);
    if (signUrlError) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: signUrlError });
    }
    if (input.appInfo === customAppInfoId) {
      if (!parseCustomAppInfo(input.customAppInfo)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: '自定义协议版本参数不正确' });
      }
    } else if (this.validAppInfos.size > 0 && !this.validAppInfos.has(input.appInfo)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '所选的协议版本不存在' });
    }
    const id = profileIdOf(input.uin);
    if (this.profiles.has(id)) {
      throw new TRPCError({ code: 'CONFLICT', message: '该 QQ 号已添加，请直接切换' });
    }

    return this.runTransition(async () => {
      if (this.profiles.has(id)) {
        throw new TRPCError({ code: 'CONFLICT', message: '该 QQ 号已添加，请直接切换' });
      }
      await this.stopCurrentChild();

      const initialSettings = this.profiles.resolveInitialSettings({ ...input, signUrl });
      await this.profiles.add(input.uin);
      await this.startCurrentChild(initialSettings);
      this.emitAccounts();
      return this.getAccountsState();
    });
  }

  /** Switches the active account process to another saved profile without touching the previous profile's data. */
  async switchAccount(id: string): Promise<AccountsState> {
    if (this.options.mock) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '模拟模式不支持切换账号' });
    }
    if (!this.profiles.has(id)) {
      throw new TRPCError({ code: 'NOT_FOUND', message: '账号不存在' });
    }
    if (this.profiles.activeId === id) {
      return this.getAccountsState();
    }

    return this.runTransition(async () => {
      if (!this.profiles.has(id)) throw new TRPCError({ code: 'NOT_FOUND', message: '账号不存在' });
      if (this.profiles.activeId === id) return this.getAccountsState();

      await this.stopCurrentChild();
      await this.profiles.activate(id);
      await this.startCurrentChild();
      this.emitAccounts();
      return this.getAccountsState();
    });
  }

  /** Permanently deletes a saved profile and all of its local messages, session, and caches. */
  async removeAccount(id: string): Promise<AccountsState> {
    if (this.options.mock) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '模拟模式不支持删除账号' });
    }
    if (!this.profiles.has(id)) {
      throw new TRPCError({ code: 'NOT_FOUND', message: '账号不存在' });
    }

    return this.runTransition(async () => {
      if (!this.profiles.has(id)) {
        throw new TRPCError({ code: 'NOT_FOUND', message: '账号不存在' });
      }
      const wasActive = this.profiles.activeId === id;
      if (wasActive) await this.stopCurrentChild();

      await this.profiles.remove(id);

      if (wasActive) await this.startCurrentChild();
      this.emitAccounts();
      return this.getAccountsState();
    });
  }

  private async runTransition<T>(task: () => Promise<T>) {
    if (this.stopping) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: '应用正在退出' });
    }
    if (this.transitioning) {
      throw new TRPCError({ code: 'CONFLICT', message: '正在切换账号，请稍候' });
    }
    this.transitioning = true;
    try {
      return await task();
    } finally {
      this.transitioning = false;
    }
  }

  private startCurrentChild(initialSettings?: AccountSettings) {
    clearTimeout(this.restartTimer);
    const { profileId, profileDir } = this.profiles.resolveActiveTarget();
    const child = utilityProcess.fork(this.options.entry, [], { serviceName: 'Cecilia Account', stdio: 'inherit' });
    this.child = child;

    let settleReady: ((error?: Error) => void) | undefined;
    const readyPromise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        settleReady = undefined;
        reject(new Error('Account process timed out before becoming ready'));
      }, readyTimeout);
      settleReady = (error?: Error) => {
        clearTimeout(timer);
        settleReady = undefined;
        if (error) reject(error);
        else resolve();
      };
    });

    child.on('message', (message: AccountMessage) =>
      this.handle(
        child,
        profileId,
        profileDir,
        message,
        () => settleReady?.(),
        (err) => settleReady?.(err),
      ),
    );
    child.once('exit', (code) => {
      settleReady?.(new Error(`Account process exited with code ${code}`));
      this.rejectPendingLocalUploads(child);
      if (this.child === child) {
        this.child = undefined;
        this.closeCoreSession();
      }
      if (this.stopping || this.stoppedChildren.has(child)) return;
      this.setStatus({ login: 'offline', unread: 0 });
      const delay = restartDelays[Math.min(this.restarts, restartDelays.length - 1)] ?? 30_000;
      this.restarts += 1;
      this.logger.warn(`Account process exited with code ${code}; restarting in ${delay / 1000}s`);
      this.restartTimer = setTimeout(() => {
        void this.startCurrentChild().catch((error: unknown) => {
          this.logger.error('Failed to restart account process', error);
        });
      }, delay);
    });

    const config: AccountConfig = {
      profileId,
      profileDir,
      signBridgeUrl: this.network.signBridgeUrl,
      mock: this.options.mock,
      mockQuiet: this.options.mockQuiet,
      allowPluginProtocolPackets: this.pluginProtocolPacketsEnabled,
      ...(initialSettings ? { initialSettings } : {}),
    };
    child.postMessage({ type: 'init', config } satisfies HostMessage);
    for (const window of this.windows) this.connectTo(window);
    this.reattachCoreSubscriptions();
    return readyPromise;
  }

  private async stopCurrentChild() {
    clearTimeout(this.restartTimer);
    this.restarts = 0;
    this.closeCoreSession();
    const child = this.child;
    if (!child) return;
    this.child = undefined;
    this.stoppedChildren.add(child);
    this.setStatus({ login: 'logged-out', unread: 0 });
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.logger.warn('Account process did not stop in time; killing it');
        child.kill();
      }, stopTimeout);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.postMessage({ type: 'stop' } satisfies HostMessage);
    });
  }

  private handle(
    child: UtilityProcess,
    profileId: string | null,
    profileDir: string | null,
    message: AccountMessage,
    onReady: () => void,
    onFailed: (error: Error) => void,
  ) {
    switch (message.type) {
      case 'ready':
        this.restarts = 0;
        this.validAppInfos = new Set(message.appInfoOptions.map((option) => option.id));
        this.logger.info(`Account process is ready (${profileId ?? 'unconfigured'})`);
        onReady();
        break;
      case 'failed':
        this.logger.error(`Account process failed: ${message.error}`);
        onFailed(new Error(message.error));
        break;
      case 'log':
        writeForwardedLog('account', message.log);
        break;
      case 'status':
        if (this.child !== child) return;
        this.setStatus(message.status);
        if (
          profileId &&
          message.status.login === 'online' &&
          message.status.nickname &&
          message.status.uin !== undefined
        ) {
          if (this.profiles.updateNickname(profileId, message.status.uin, message.status.nickname)) {
            this.emitAccounts();
          }
        }
        break;
      case 'alert':
        if (this.child !== child) return;
        this.emitAlert({ kind: 'show', profileId, alert: message.alert });
        break;
      case 'alert-dismiss':
        if (this.child !== child) return;
        this.emitAlert({ kind: 'dismiss', profileId, dismiss: message.dismiss });
        break;
      case 'request-alert':
        if (this.child !== child) return;
        this.emitAlert({ kind: 'show-request', profileId, alert: message.alert });
        break;
      case 'request-alert-dismiss':
        if (this.child !== child) return;
        this.emitAlert({ kind: 'dismiss-request', profileId, dismiss: message.dismiss });
        break;
      case 'mail-alert':
        if (this.child !== child) return;
        this.emitAlert({ kind: 'show-mail', profileId, alert: message.alert });
        break;
      case 'mail-alert-dismiss':
        if (this.child !== child) return;
        this.emitAlert({ kind: 'dismiss-mail', profileId });
        break;
      case 'secret': {
        const reply = (result: { value?: string | undefined; error?: string }) =>
          child.postMessage({ type: 'secret-result', id: message.id, ...result } satisfies HostMessage);
        if (!profileDir) {
          if (message.op === 'get') reply({ value: undefined });
          else reply({ error: 'No active account profile' });
          break;
        }
        const store = this.secrets.forDir(join(profileDir, 'secrets'));
        const run =
          message.op === 'get'
            ? store.get(message.key)
            : message.op === 'set'
              ? store.set(message.key, message.value).then(() => undefined)
              : store.delete(message.key).then(() => undefined);
        run
          .then((value) => reply({ value }))
          .catch((error: unknown) => {
            this.logger.error(`Secret ${message.op} ${message.key} failed`, error);
            reply({ error: error instanceof Error ? error.message : String(error) });
          });
        break;
      }
      case 'upload-local-file-progress': {
        const pending = this.pendingLocalUploads.get(message.id);
        if (!pending || pending.child !== child) break;
        pending.onProgress?.(message.uploaded, message.total);
        break;
      }
      case 'upload-local-file-result': {
        const pending = this.pendingLocalUploads.get(message.id);
        if (!pending || pending.child !== child) break;
        this.pendingLocalUploads.delete(message.id);
        if (message.error) pending.reject(toUploadTrpcError(message.error));
        else if (message.fileId) pending.resolve({ fileId: message.fileId });
        else pending.reject(new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: '文件上传失败' }));
        break;
      }
      case 'stopped':
        this.stoppedChildren.add(child);
        break;
    }
  }

  private rejectPendingLocalUploads(child: UtilityProcess) {
    const error = new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: '账号连接已断开' });
    for (const [id, pending] of this.pendingLocalUploads) {
      if (pending.child !== child) continue;
      this.pendingLocalUploads.delete(id);
      pending.reject(error);
    }
  }

  supportsLocalFileUpload(): boolean {
    return this.child !== undefined;
  }

  uploadLocalFile(
    request: LocalFileUploadRequest,
    onProgress?: FileUploadProgressCallback,
  ): Promise<{ fileId: string }> {
    const child = this.child;
    if (!child) {
      return Promise.reject(new TRPCError({ code: 'PRECONDITION_FAILED', message: '尚未登录' }));
    }
    const id = this.nextControlId++;
    return new Promise<{ fileId: string }>((resolve, reject) => {
      this.pendingLocalUploads.set(id, { child, onProgress, resolve, reject });
      child.postMessage({ type: 'upload-local-file', id, request } satisfies HostMessage);
    });
  }

  openFileUploadTransport(): FileUploadTransport | undefined {
    if (!this.child) return undefined;
    const { port1, port2 } = new MessageChannelMain();
    this.child.postMessage({ type: 'connect', role: 'host' } satisfies HostMessage, [port1]);
    return new PortFileUploadTransport(port2);
  }

  openHistoryImportTransport(): HistoryImportTransport | undefined {
    if (!this.child) return undefined;
    const { port1, port2 } = new MessageChannelMain();
    this.child.postMessage({ type: 'connect', role: 'host' } satisfies HostMessage, [port1]);
    return new PortHistoryImportTransport(port2);
  }

  queryCore<TOutput = unknown>(path: string, input?: unknown, signal?: AbortSignal): Promise<TOutput> {
    const session = this.ensureCoreSession();
    if (!session) {
      return Promise.reject(new TRPCError({ code: 'PRECONDITION_FAILED', message: '账号服务尚未就绪' }));
    }
    return session.query<TOutput>(path, input, signal);
  }

  mutateCore<TOutput = unknown>(path: string, input?: unknown, signal?: AbortSignal): Promise<TOutput> {
    const session = this.ensureCoreSession();
    if (!session) {
      return Promise.reject(new TRPCError({ code: 'PRECONDITION_FAILED', message: '账号服务尚未就绪' }));
    }
    return session.mutate<TOutput>(path, input, signal);
  }

  subscribeCore<TData = unknown>(path: string, input: unknown, handlers: CoreRpcSubscribeHandlers<TData>): () => void {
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
    const session = this.ensureCoreSession();
    if (session) {
      entry.stop = session.subscribe(path, input, entry.handlers);
    }
    return () => {
      if (!this.coreSubscriptions.delete(entry)) return;
      entry.stop?.();
      entry.stop = undefined;
    };
  }

  private ensureCoreSession() {
    if (this.stopping || !this.child) return undefined;
    if (this.coreSession && !this.coreSession.isClosed) return this.coreSession;
    const { port1, port2 } = new MessageChannelMain();
    this.child.postMessage({ type: 'connect', role: 'host' } satisfies HostMessage, [port1]);
    const session = new PortCoreRpcSession(port2, () => {
      if (this.coreSession === session) {
        this.coreSession = undefined;
      }
      for (const entry of this.coreSubscriptions) {
        entry.stop = undefined;
      }
    });
    this.coreSession = session;
    return session;
  }

  private closeCoreSession() {
    const session = this.coreSession;
    this.coreSession = undefined;
    for (const entry of this.coreSubscriptions) {
      entry.stop = undefined;
    }
    session?.close();
  }

  private reattachCoreSubscriptions() {
    if (this.coreSubscriptions.size === 0) return;
    const session = this.ensureCoreSession();
    if (!session) return;
    for (const entry of [...this.coreSubscriptions]) {
      entry.stop?.();
      entry.stop = session.subscribe(entry.path, entry.input, entry.handlers);
      entry.handlers.onReset?.();
    }
  }

  fetchQuickLoginCredentials(signal?: AbortSignal): Promise<QuickLoginCredentials> {
    if (!this.child) {
      return Promise.reject(new TRPCError({ code: 'PRECONDITION_FAILED', message: '尚未登录' }));
    }
    const { port1, port2 } = new MessageChannelMain();
    this.child.postMessage({ type: 'connect', role: 'host' } satisfies HostMessage, [port1]);
    return callPortMutation<QuickLoginCredentials>(port2, 'login.quickLoginCredentials', undefined, {
      signal,
      fallbackErrorMessage: '无法获取快捷登录凭据',
    });
  }

  setPluginProtocolPacketsEnabled(enabled: boolean): void {
    this.pluginProtocolPacketsEnabled = enabled;
    if (this.child && !this.stopping) {
      this.child.postMessage({ type: 'set-protocol-packets-enabled', enabled } satisfies HostMessage);
    }
  }

  /** Gives the window a port to the account, now and after every restart or switch, until the window is destroyed. */
  connect(window: WebContents) {
    if (!this.windows.has(window)) {
      this.windows.add(window);
      window.once('destroyed', () => this.windows.delete(window));
    }
    this.connectTo(window);
  }

  private connectTo(window: WebContents) {
    if (!this.child || window.isDestroyed()) return;
    const { port1, port2 } = new MessageChannelMain();
    this.child.postMessage({ type: 'connect', role: 'window' } satisfies HostMessage, [port1]);
    window.postMessage(corePortChannel, null, [port2]);
  }

  onSystemResume(sleepMs?: number) {
    if (this.stopping || this.transitioning) return;
    if (this.child) {
      this.child.postMessage({
        type: 'system-resume',
        ...(sleepMs !== undefined ? { sleepMs } : {}),
      } satisfies HostMessage);
      return;
    }
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = undefined;
      this.restarts = 0;
      void this.startCurrentChild().catch((error: unknown) => {
        this.logger.error('Failed to restart account process on system resume', error);
      });
    }
  }

  async dispose() {
    this.stopping = true;
    this.coreSubscriptions.clear();
    this.closeCoreSession();
    this.statusListeners.clear();
    this.alertListeners.clear();
    for (const listener of this.accountsListeners) listener(null);
    this.accountsListeners.clear();
    await this.stopCurrentChild();
    await this.profiles.flush();
  }
}
