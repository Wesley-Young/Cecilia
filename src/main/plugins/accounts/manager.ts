import type { QuickLoginCredentials } from '@acidify/cecilia-core/model/login';
import { type AccountsState, type AddAccountInput, ProfileStore } from '@acidify/cecilia-core/profiles';
import { Http2CoreClient, type Http2ProtocolMismatch, Http2TransportError } from '@acidify/cecilia-rpc/h2-client';
import type { Logger } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';
import { powerMonitor, type WebContents } from 'electron';

import type { AccountStatus, LocalFileUploadRequest } from '#account/control.ts';
import type { RemoteAccountConfig } from '#main/config.ts';
import type { NetworkService } from '#main/plugins/network/service.ts';
import { normalizeRemoteUrl, type ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import type { SecretStore } from '#main/plugins/secrets/service.ts';
import { spawnDevRemoteServer } from './dev-server.ts';
import { LocalAccountBackend } from './local.ts';
import { RemoteAccountBackend } from './remote.ts';
import {
  type AccountAlertEvent,
  AccountBackend,
  type AccountBackendMode,
  type AccountRunner,
  type ApplyBackendInput,
  type BackendConnectionState,
  type BackendState,
  type CoreRpcSubscribeHandlers,
  type FileUploadProgressCallback,
  type FileUploadTransport,
  type HistoryImportTransport,
  type TestRemoteInput,
  type TestRemoteResult,
} from './service.ts';

const remoteTokenSecretKey = 'remote-backend-token';
const testTimeoutMs = 6_000;
/** Bounded wait for the initial remote snapshot during cold start so an unreachable server never stalls window creation. */
const startupSnapshotTimeoutMs = 3_000;
/** Brief settle delay after OS resume so Wi-Fi/DHCP can re-associate and rapid Dark Wakes coalesce. */
const systemResumeDebounceMs = 1_500;

export interface AccountManagerOptions {
  appVersion: string;
  entry: string;
  serverEntry: string;
  profilesDir: string;
  devServerDataDir: string;
  logsDir: string;
  mock: boolean;
  mockQuiet?: boolean | undefined;
  remoteOverride: RemoteAccountConfig;
}

/**
 * Coordinates the active `AccountRunner` (`LocalAccountBackend` or `RemoteAccountBackend`), tracks live HTTP/2
 * connection state, and supports hot-switching between local and remote endpoints at runtime without restarting
 * Electron.
 */
export class AccountManager extends AccountBackend {
  private readonly options: AccountManagerOptions;
  private readonly prefs: ShellPrefsStore;
  private readonly secrets: SecretStore;
  private readonly network: NetworkService;
  private readonly logger: Logger;

  private active: AccountRunner | undefined;
  private offRunnerStatus: (() => void) | undefined;
  private offRunnerAlert: (() => void) | undefined;
  private offRunnerAccounts: (() => void) | undefined;
  private offRunnerConnection: (() => void) | undefined;

  private readonly windows = new Set<WebContents>();
  private readonly coreSubscriptions = new Set<{
    path: string;
    input: unknown;
    handlers: CoreRpcSubscribeHandlers<unknown>;
    stop?: (() => void) | undefined;
  }>();
  private readonly statusListeners = new Set<(status: AccountStatus) => void>();
  private readonly alertListeners = new Set<(event: AccountAlertEvent) => void>();
  private readonly accountsListeners = new Set<(state: AccountsState | null) => void>();
  private readonly backendListeners = new Set<(state: BackendState | null) => void>();

  private activeUrl = '';
  private activeInsecure = false;
  private hasSavedToken = false;
  private connectionState: BackendConnectionState = 'local';
  private connectionError: string | undefined;
  private protocolMismatch: Http2ProtocolMismatch | undefined;
  private serverVersion: string | undefined;
  private remoteAllowPluginProtocolPackets: boolean | undefined;
  private offPrefs: (() => void) | undefined;
  private started = false;
  private switching = false;
  private stopping = false;
  private suspendedAt: number | undefined;
  private resumeTimer: NodeJS.Timeout | undefined;
  private readonly onPowerSuspend = () => {
    clearTimeout(this.resumeTimer);
    this.resumeTimer = undefined;
    // Keep the earliest suspend timestamp until a resume is actually dispatched so brief Dark Wakes do not hide a long sleep.
    if (this.suspendedAt === undefined) this.suspendedAt = Date.now();
  };
  private readonly onPowerResume = () => {
    if (this.stopping) return;
    clearTimeout(this.resumeTimer);
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = undefined;
      if (this.stopping) return;
      const sleepMs = this.suspendedAt !== undefined ? Math.max(0, Date.now() - this.suspendedAt) : undefined;
      this.suspendedAt = undefined;
      this.active?.onSystemResume(sleepMs);
    }, systemResumeDebounceMs);
  };

  constructor(
    options: AccountManagerOptions,
    prefs: ShellPrefsStore,
    secrets: SecretStore,
    network: NetworkService,
    logger: Logger,
  ) {
    super();
    this.options = options;
    this.prefs = prefs;
    this.secrets = secrets;
    this.network = network;
    this.logger = logger;
  }

  get mode(): AccountBackendMode {
    return this.active?.mode ?? 'local';
  }

  private get overriddenByEnv(): boolean {
    return this.options.remoteOverride.kind !== 'local';
  }

  /** Initializes the initial runner according to env override or saved shell preferences. */
  async prepare(): Promise<void> {
    const savedToken = await this.secrets.get(remoteTokenSecretKey);
    this.hasSavedToken = Boolean(savedToken);

    const override = this.options.remoteOverride;
    if (override.kind === 'remote-dev') {
      const server = await spawnDevRemoteServer(
        {
          serverEntry: this.options.serverEntry,
          dataDir: this.options.devServerDataDir,
          logsDir: this.options.logsDir,
          mock: this.options.mock,
          mockQuiet: this.options.mockQuiet,
        },
        this.logger,
      );
      const runner = new RemoteAccountBackend(
        { url: server.url, token: server.token, appVersion: this.options.appVersion, onDispose: server.stop },
        this.logger,
      );
      await runner.initialize();
      this.activeUrl = server.url;
      this.activeInsecure = false;
      this.attachRunner(runner);
      return;
    }

    if (override.kind === 'remote') {
      const runner = new RemoteAccountBackend(
        {
          url: override.url,
          token: override.token,
          appVersion: this.options.appVersion,
          rejectUnauthorized: override.rejectUnauthorized,
        },
        this.logger,
      );
      await runner.initialize(startupSnapshotTimeoutMs);
      this.activeUrl = override.url;
      this.activeInsecure = override.rejectUnauthorized === false;
      this.attachRunner(runner);
      return;
    }

    const saved = this.prefs.get();
    if (!this.options.mock && saved.backendMode === 'remote' && saved.remoteUrl) {
      const runner = new RemoteAccountBackend(
        {
          url: saved.remoteUrl,
          token: savedToken,
          appVersion: this.options.appVersion,
          rejectUnauthorized: saved.remoteInsecure ? false : undefined,
        },
        this.logger,
      );
      await runner.initialize(startupSnapshotTimeoutMs);
      this.activeUrl = saved.remoteUrl;
      this.activeInsecure = saved.remoteInsecure;
      this.attachRunner(runner);
      return;
    }

    const runner = await this.createLocalRunner();
    this.activeUrl = saved.remoteUrl;
    this.activeInsecure = saved.remoteInsecure;
    this.attachRunner(runner);
  }

  start() {
    if (!this.started) {
      this.started = true;
      powerMonitor.on('suspend', this.onPowerSuspend);
      powerMonitor.on('resume', this.onPowerResume);
      this.offPrefs = this.prefs.onChange((next) => {
        this.active?.setPluginProtocolPacketsEnabled(next.allowPluginProtocolPackets);
      });
    }
    this.active?.setPluginProtocolPacketsEnabled(this.prefs.get().allowPluginProtocolPackets);
    this.active?.start();
  }

  onSystemResume(sleepMs?: number) {
    if (this.stopping) return;
    this.active?.onSystemResume(sleepMs);
  }

  getStatus(): AccountStatus {
    return this.active?.getStatus() ?? { login: 'logged-out', unread: 0 };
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
    return this.active?.getAccountsState() ?? { activeId: null, profiles: [] };
  }

  onAccountsChange(listener: (state: AccountsState | null) => void): () => void {
    this.accountsListeners.add(listener);
    return () => {
      this.accountsListeners.delete(listener);
    };
  }

  addAccount(input: AddAccountInput): Promise<AccountsState> {
    if (!this.active)
      return Promise.reject(new TRPCError({ code: 'PRECONDITION_FAILED', message: '账号服务尚未就绪' }));
    return this.active.addAccount(input);
  }

  switchAccount(id: string): Promise<AccountsState> {
    if (!this.active)
      return Promise.reject(new TRPCError({ code: 'PRECONDITION_FAILED', message: '账号服务尚未就绪' }));
    return this.active.switchAccount(id);
  }

  removeAccount(id: string): Promise<AccountsState> {
    if (!this.active)
      return Promise.reject(new TRPCError({ code: 'PRECONDITION_FAILED', message: '账号服务尚未就绪' }));
    return this.active.removeAccount(id);
  }

  getBackendState(): BackendState {
    const mode = this.mode;
    const override = this.options.remoteOverride;
    const hasToken =
      override.kind === 'remote-dev' ? true : override.kind === 'remote' ? Boolean(override.token) : this.hasSavedToken;
    return {
      mode,
      overriddenByEnv: this.overriddenByEnv,
      mock: this.options.mock,
      url: this.activeUrl,
      hasToken,
      insecure: this.activeInsecure,
      connection: mode === 'local' ? 'local' : this.connectionState,
      ...(mode === 'remote' && this.serverVersion ? { serverVersion: this.serverVersion } : {}),
      ...(mode === 'remote' && this.remoteAllowPluginProtocolPackets !== undefined
        ? { allowPluginProtocolPackets: this.remoteAllowPluginProtocolPackets }
        : {}),
      ...(mode === 'remote' && this.protocolMismatch ? { protocolMismatch: this.protocolMismatch } : {}),
      ...(mode === 'remote' && this.connectionError ? { error: this.connectionError } : {}),
    };
  }

  onBackendStateChange(listener: (state: BackendState | null) => void): () => void {
    this.backendListeners.add(listener);
    return () => {
      this.backendListeners.delete(listener);
    };
  }

  async testRemote(input: TestRemoteInput): Promise<TestRemoteResult> {
    const url = normalizeRemoteUrl(input.url);
    if (!url) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '地址须以 http:// 或 https:// 开头' });
    }
    let token = input.token?.trim() || undefined;
    if (!token && input.useSavedToken) {
      token = await this.secrets.get(remoteTokenSecretKey);
    }
    return this.probeRemote(url, token, Boolean(input.insecure));
  }

  private async probeRemote(url: string, token: string | undefined, insecure: boolean): Promise<TestRemoteResult> {
    const client = new Http2CoreClient({
      url,
      token,
      appVersion: this.options.appVersion,
      rejectUnauthorized: insecure ? false : undefined,
      connectWaitMs: testTimeoutMs,
      logger: this.logger,
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), testTimeoutMs);
    try {
      const health = await client.health(controller.signal);
      return { ok: true, serverVersion: health.appVersion };
    } catch (error) {
      if (error instanceof Http2TransportError) {
        const code = error.code === 'INCOMPATIBLE_PROTOCOL' ? 'PRECONDITION_FAILED' : error.code;
        const message =
          error.code === 'UNAUTHORIZED' || error.code === 'INCOMPATIBLE_PROTOCOL' || error.code === 'BAD_REQUEST'
            ? error.message
            : (client.lastError ?? (controller.signal.aborted ? '连接远端服务超时' : error.message));
        throw new TRPCError({ code, message });
      }
      throw new TRPCError({
        code: 'SERVICE_UNAVAILABLE',
        message: client.lastError ?? '无法连接到远端服务',
      });
    } finally {
      clearTimeout(timer);
      client.dispose();
    }
  }

  async applyBackend(input: ApplyBackendInput): Promise<BackendState> {
    if (this.stopping) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: '应用正在退出' });
    }
    if (this.options.mock) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '模拟模式不支持切换服务端连接' });
    }
    if (this.overriddenByEnv) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '服务端由环境变量指定，无法修改' });
    }
    if (this.switching) {
      throw new TRPCError({ code: 'CONFLICT', message: '正在切换服务端连接，请稍候' });
    }

    this.switching = true;
    try {
      if (input.mode === 'local') {
        await this.prefs.update({ backendMode: 'local' });
        const nextRunner = await this.createLocalRunner();
        await this.swapRunner(nextRunner, this.prefs.get().remoteUrl, this.prefs.get().remoteInsecure);
        return this.getBackendState();
      }

      const url = normalizeRemoteUrl(input.url);
      if (!url) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: '地址须以 http:// 或 https:// 开头' });
      }
      const insecure = input.insecure ?? false;
      const trimmedToken = input.token?.trim();
      const effectiveToken = input.clearToken
        ? undefined
        : trimmedToken || (await this.secrets.get(remoteTokenSecretKey));

      // Verify connectivity, TLS, auth, and protocol compatibility before persisting settings or replacing the active
      // backend, so a mistyped endpoint or token never traps the client in a broken remote state.
      await this.probeRemote(url, effectiveToken, insecure);

      if (input.clearToken) {
        await this.secrets.delete(remoteTokenSecretKey);
        this.hasSavedToken = false;
      } else if (trimmedToken) {
        await this.secrets.set(remoteTokenSecretKey, trimmedToken);
        this.hasSavedToken = true;
      } else {
        this.hasSavedToken = Boolean(effectiveToken);
      }

      await this.prefs.update({
        backendMode: 'remote',
        remoteUrl: url,
        remoteInsecure: insecure,
      });

      const nextRunner = new RemoteAccountBackend(
        {
          url,
          token: effectiveToken,
          appVersion: this.options.appVersion,
          rejectUnauthorized: insecure ? false : undefined,
        },
        this.logger,
      );
      await nextRunner.initialize(testTimeoutMs);
      await this.swapRunner(nextRunner, url, insecure);
      return this.getBackendState();
    } finally {
      this.switching = false;
    }
  }

  async reconnectRemote(): Promise<void> {
    if (this.active instanceof RemoteAccountBackend) {
      this.active.reconnectNow();
    }
  }

  connect(window: WebContents) {
    if (!this.windows.has(window)) {
      this.windows.add(window);
      window.once('destroyed', () => this.windows.delete(window));
    }
    this.active?.connect(window);
  }

  supportsLocalFileUpload(): boolean {
    return this.active?.supportsLocalFileUpload() ?? false;
  }

  uploadLocalFile(
    request: LocalFileUploadRequest,
    onProgress?: FileUploadProgressCallback,
  ): Promise<{ fileId: string }> {
    if (!this.active) {
      return Promise.reject(new TRPCError({ code: 'PRECONDITION_FAILED', message: '尚未登录' }));
    }
    return this.active.uploadLocalFile(request, onProgress);
  }

  openFileUploadTransport(): FileUploadTransport | undefined {
    return this.active?.openFileUploadTransport();
  }

  openHistoryImportTransport(): HistoryImportTransport | undefined {
    return this.active?.openHistoryImportTransport();
  }

  queryCore<TOutput = unknown>(path: string, input?: unknown, signal?: AbortSignal): Promise<TOutput> {
    if (!this.active) {
      return Promise.reject(new TRPCError({ code: 'PRECONDITION_FAILED', message: '账号服务尚未就绪' }));
    }
    return this.active.queryCore<TOutput>(path, input, signal);
  }

  mutateCore<TOutput = unknown>(path: string, input?: unknown, signal?: AbortSignal): Promise<TOutput> {
    if (!this.active) {
      return Promise.reject(new TRPCError({ code: 'PRECONDITION_FAILED', message: '账号服务尚未就绪' }));
    }
    return this.active.mutateCore<TOutput>(path, input, signal);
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
    if (this.active) {
      entry.stop = this.active.subscribeCore(path, input, entry.handlers);
    }
    return () => {
      if (!this.coreSubscriptions.delete(entry)) return;
      entry.stop?.();
      entry.stop = undefined;
    };
  }

  fetchQuickLoginCredentials(signal?: AbortSignal): Promise<QuickLoginCredentials> {
    if (!this.active) {
      return Promise.reject(new TRPCError({ code: 'PRECONDITION_FAILED', message: '尚未登录' }));
    }
    return this.active.fetchQuickLoginCredentials(signal);
  }

  setPluginProtocolPacketsEnabled(enabled: boolean): void {
    this.active?.setPluginProtocolPacketsEnabled(enabled);
  }

  async dispose(): Promise<void> {
    this.stopping = true;
    this.offPrefs?.();
    this.offPrefs = undefined;
    if (this.started) {
      powerMonitor.off('suspend', this.onPowerSuspend);
      powerMonitor.off('resume', this.onPowerResume);
    }
    clearTimeout(this.resumeTimer);
    this.resumeTimer = undefined;
    this.suspendedAt = undefined;
    this.detachRunnerListeners();
    for (const entry of this.coreSubscriptions) entry.stop?.();
    this.coreSubscriptions.clear();
    this.statusListeners.clear();
    this.alertListeners.clear();
    for (const listener of this.accountsListeners) listener(null);
    this.accountsListeners.clear();
    for (const listener of this.backendListeners) listener(null);
    this.backendListeners.clear();
    const runner = this.active;
    this.active = undefined;
    if (runner) await runner.dispose();
  }

  private async createLocalRunner(): Promise<LocalAccountBackend> {
    const profiles = await ProfileStore.load(this.options.profilesDir, this.options.mock, this.logger);
    return new LocalAccountBackend(
      {
        entry: this.options.entry,
        profilesDir: this.options.profilesDir,
        mock: this.options.mock,
        mockQuiet: this.options.mockQuiet,
        allowPluginProtocolPackets: this.prefs.get().allowPluginProtocolPackets,
      },
      profiles,
      this.secrets,
      this.network,
      this.logger,
    );
  }

  private attachRunner(runner: AccountRunner) {
    this.detachRunnerListeners();
    this.active = runner;

    this.offRunnerStatus = runner.onStatusChange((status) => {
      for (const listener of this.statusListeners) listener(status);
    });
    this.offRunnerAlert = runner.onAlert((event) => {
      for (const listener of this.alertListeners) listener(event);
    });
    this.offRunnerAccounts = runner.onAccountsChange((state) => {
      if (!state) return;
      for (const listener of this.accountsListeners) listener(state);
    });

    if (runner instanceof RemoteAccountBackend) {
      const info = runner.getConnectionInfo();
      this.connectionState = info.state;
      this.connectionError = info.error;
      this.protocolMismatch = info.protocolMismatch;
      this.serverVersion = info.serverVersion;
      this.remoteAllowPluginProtocolPackets = info.allowPluginProtocolPackets;
      this.offRunnerConnection = runner.onConnectionChange(
        (state, error, serverVersion, allowPluginProtocolPackets, protocolMismatch) => {
          this.connectionState = state;
          this.connectionError = error;
          this.protocolMismatch = protocolMismatch;
          this.serverVersion = serverVersion;
          this.remoteAllowPluginProtocolPackets = allowPluginProtocolPackets;
          this.emitBackendState();
        },
      );
    } else {
      this.connectionState = 'local';
      this.connectionError = undefined;
      this.protocolMismatch = undefined;
      this.serverVersion = undefined;
      this.remoteAllowPluginProtocolPackets = undefined;
    }
  }

  private detachRunnerListeners() {
    this.offRunnerStatus?.();
    this.offRunnerStatus = undefined;
    this.offRunnerAlert?.();
    this.offRunnerAlert = undefined;
    this.offRunnerAccounts?.();
    this.offRunnerAccounts = undefined;
    this.offRunnerConnection?.();
    this.offRunnerConnection = undefined;
  }

  private async swapRunner(nextRunner: AccountRunner, url: string, insecure: boolean) {
    const previous = this.active;
    this.detachRunnerListeners();
    for (const entry of this.coreSubscriptions) {
      entry.stop?.();
      entry.stop = undefined;
    }
    this.active = undefined;
    if (previous) await previous.dispose();

    this.activeUrl = url;
    this.activeInsecure = insecure;
    this.attachRunner(nextRunner);
    if (this.started) nextRunner.start();

    this.emitBackendState();
    const accountsSnapshot = this.getAccountsState();
    for (const listener of this.accountsListeners) listener(accountsSnapshot);
    const statusSnapshot = this.getStatus();
    for (const listener of this.statusListeners) listener(statusSnapshot);

    for (const window of this.windows) {
      if (!window.isDestroyed()) nextRunner.connect(window);
    }
    for (const entry of [...this.coreSubscriptions]) {
      entry.stop = nextRunner.subscribeCore(entry.path, entry.input, entry.handlers);
      entry.handlers.onReset?.();
    }
  }

  private emitBackendState() {
    const snapshot = this.getBackendState();
    for (const listener of this.backendListeners) listener(snapshot);
  }
}
