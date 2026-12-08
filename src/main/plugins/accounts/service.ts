import { type Logger, serviceToken } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';
import {
  MessageChannelMain,
  type MessagePortMain,
  type UtilityProcess,
  utilityProcess,
  type WebContents,
} from 'electron';

import type {
  AccountConfig,
  AccountMessage,
  AccountStatus,
  HostMessage,
  LocalFileUploadError,
  LocalFileUploadRequest,
} from '#account/control.ts';
import type { AppErrorKind } from '#core/errors.ts';
import type { AccountSettings } from '#core/model/settings.ts';
import { writeForwardedLog } from '#main/logging.ts';
import type { NetworkService } from '#main/plugins/network/service.ts';
import type { SecretStore } from '#main/plugins/secrets/service.ts';
import {
  type AccountProfile,
  type AccountsState,
  type ProfileRegistry,
  profileIdOf,
  readProfileSettings,
  saveRegistry,
} from './profiles.ts';

import { rm } from 'node:fs/promises';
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
  not_found: 'NOT_FOUND',
  conflict: 'CONFLICT',
  precondition_failed: 'PRECONDITION_FAILED',
  bad_gateway: 'BAD_GATEWAY',
  internal: 'INTERNAL_SERVER_ERROR',
} satisfies Record<AppErrorKind | 'internal', TRPCError['code']>;

function toUploadTrpcError(error: LocalFileUploadError): TRPCError {
  return new TRPCError({ code: trpcCodeByKind[error.kind], message: error.message });
}

export interface AccountHostOptions {
  entry: string;
  profilesDir: string;
  mock: boolean;
}

export interface AddAccountInput {
  uin: number;
  signUrl: string;
  signToken?: string | undefined;
  /** Optional profile id whose saved sign token may be reused when `signToken` is omitted and `signUrl` matches. */
  copySignTokenFrom?: string | undefined;
  appInfo: string;
}

/**
 * Manages isolated per-account profiles and runs the active account in a utilityProcess. Switching accounts stops
 * the current process cleanly, starts the target profile's process without touching the old profile's files, and
 * hands every open window a fresh MessagePort.
 */
export class AccountHost {
  static readonly token = serviceToken<AccountHost>('cecilia/AccountHost');
  private readonly options: AccountHostOptions;
  private readonly secrets: SecretStore;
  private readonly network: NetworkService;
  private readonly logger: Logger;
  private registry: ProfileRegistry;
  private child: UtilityProcess | undefined;
  private readonly stoppedChildren = new WeakSet<UtilityProcess>();
  private readonly windows = new Set<WebContents>();
  private readonly statusListeners = new Set<(status: AccountStatus) => void>();
  private readonly accountsListeners = new Set<(state: AccountsState | null) => void>();
  private nextControlId = 1;
  private readonly pendingLocalUploads = new Map<
    number,
    { child: UtilityProcess; resolve: (result: { fileId: string }) => void; reject: (error: TRPCError) => void }
  >();
  private status: AccountStatus = { login: 'logged-out', unread: 0 };
  private validAppInfos = new Set<string>();
  private restarts = 0;
  private restartTimer: NodeJS.Timeout | undefined;
  private stopping = false;
  private transitioning = false;
  private registryWrite: Promise<void> = Promise.resolve();

  constructor(
    options: AccountHostOptions,
    registry: ProfileRegistry,
    secrets: SecretStore,
    network: NetworkService,
    logger: Logger,
  ) {
    this.options = options;
    this.registry = registry;
    this.secrets = secrets;
    this.network = network;
    this.logger = logger;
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

  getAccountsState(): AccountsState {
    if (this.options.mock) {
      return { activeId: 'mock', profiles: [] };
    }
    return {
      activeId: this.registry.activeId,
      profiles: this.registry.profiles.map((profile) => ({ ...profile })),
    };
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

  private emitAccounts() {
    const snapshot = this.getAccountsState();
    for (const listener of this.accountsListeners) listener(snapshot);
  }

  private persistRegistry(): Promise<void> {
    if (this.options.mock) return Promise.resolve();
    const snapshot: ProfileRegistry = {
      activeId: this.registry.activeId,
      profiles: this.registry.profiles.map((profile) => ({ ...profile })),
    };
    this.registryWrite = this.registryWrite
      .catch(() => undefined)
      .then(() => saveRegistry(this.options.profilesDir, snapshot));
    return this.registryWrite;
  }

  private resolveActiveTarget(): { profileId: string | null; profileDir: string | null } {
    if (this.options.mock) {
      return { profileId: 'mock', profileDir: join(this.options.profilesDir, 'mock') };
    }
    if (!this.registry.activeId) {
      return { profileId: null, profileDir: null };
    }
    return { profileId: this.registry.activeId, profileDir: join(this.options.profilesDir, this.registry.activeId) };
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
    if (this.validAppInfos.size > 0 && !this.validAppInfos.has(input.appInfo)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '所选的协议版本不存在' });
    }
    const id = profileIdOf(input.uin);
    if (this.registry.profiles.some((profile) => profile.id === id)) {
      throw new TRPCError({ code: 'CONFLICT', message: '该 QQ 号已添加，请直接切换' });
    }
    const copySource = input.copySignTokenFrom
      ? this.registry.profiles.find((profile) => profile.id === input.copySignTokenFrom)
      : undefined;

    return this.runTransition(async () => {
      if (this.registry.profiles.some((profile) => profile.id === id)) {
        throw new TRPCError({ code: 'CONFLICT', message: '该 QQ 号已添加，请直接切换' });
      }
      await this.stopCurrentChild();

      let signToken = input.signToken ?? '';
      if (!signToken && copySource) {
        const sourceSettings = readProfileSettings(join(this.options.profilesDir, copySource.id), this.logger);
        if (sourceSettings && sourceSettings.signUrl === input.signUrl && sourceSettings.signToken) {
          signToken = sourceSettings.signToken;
        }
      }

      const initialSettings: AccountSettings = {
        uin: input.uin,
        signUrl: input.signUrl,
        signToken,
        appInfo: input.appInfo,
      };
      const entry: AccountProfile = { id, uin: input.uin, nickname: '', lastUsedAt: Date.now() };
      this.registry = {
        activeId: id,
        profiles: [entry, ...this.registry.profiles],
      };
      await this.persistRegistry();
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
    if (!this.registry.profiles.some((profile) => profile.id === id)) {
      throw new TRPCError({ code: 'NOT_FOUND', message: '账号不存在' });
    }
    if (this.registry.activeId === id) {
      return this.getAccountsState();
    }

    return this.runTransition(async () => {
      const target = this.registry.profiles.find((profile) => profile.id === id);
      if (!target) throw new TRPCError({ code: 'NOT_FOUND', message: '账号不存在' });
      if (this.registry.activeId === id) return this.getAccountsState();

      await this.stopCurrentChild();
      const updated = this.registry.profiles
        .map((profile) => (profile.id === id ? { ...profile, lastUsedAt: Date.now() } : profile))
        .sort((a, b) => b.lastUsedAt - a.lastUsedAt || a.uin - b.uin);
      this.registry = { activeId: id, profiles: updated };
      await this.persistRegistry();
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
    if (!this.registry.profiles.some((profile) => profile.id === id)) {
      throw new TRPCError({ code: 'NOT_FOUND', message: '账号不存在' });
    }

    return this.runTransition(async () => {
      if (!this.registry.profiles.some((profile) => profile.id === id)) {
        throw new TRPCError({ code: 'NOT_FOUND', message: '账号不存在' });
      }
      const wasActive = this.registry.activeId === id;
      if (wasActive) await this.stopCurrentChild();

      const remaining = this.registry.profiles.filter((profile) => profile.id !== id);
      const nextActiveId = wasActive ? (remaining[0]?.id ?? null) : this.registry.activeId;
      this.registry = { activeId: nextActiveId, profiles: remaining };
      await this.persistRegistry();
      await rm(join(this.options.profilesDir, id), { recursive: true, force: true });

      if (wasActive) await this.startCurrentChild();
      this.emitAccounts();
      return this.getAccountsState();
    });
  }

  private async runTransition<T>(task: () => Promise<T>): Promise<T> {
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

  private startCurrentChild(initialSettings?: AccountSettings): Promise<void> {
    clearTimeout(this.restartTimer);
    const { profileId, profileDir } = this.resolveActiveTarget();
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
      if (this.child === child) this.child = undefined;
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
      ...(initialSettings ? { initialSettings } : {}),
    };
    child.postMessage({ type: 'init', config } satisfies HostMessage);
    for (const window of this.windows) this.connectTo(window);
    return readyPromise;
  }

  private async stopCurrentChild() {
    clearTimeout(this.restartTimer);
    this.restarts = 0;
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
          !this.options.mock &&
          profileId &&
          message.status.login === 'online' &&
          message.status.nickname &&
          message.status.uin !== undefined
        ) {
          this.syncProfileNickname(profileId, message.status.uin, message.status.nickname);
        }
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

  private syncProfileNickname(profileId: string, uin: number, nickname: string) {
    const existing = this.registry.profiles.find((profile) => profile.id === profileId && profile.uin === uin);
    if (!existing || existing.nickname === nickname) return;
    this.registry = {
      ...this.registry,
      profiles: this.registry.profiles.map((profile) =>
        profile.id === profileId ? { ...profile, nickname } : profile,
      ),
    };
    this.emitAccounts();
    void this.persistRegistry().catch((error: unknown) => {
      this.logger.warn('Failed to persist updated profile nickname', error);
    });
  }

  private rejectPendingLocalUploads(child: UtilityProcess) {
    const error = new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: '账号连接已断开' });
    for (const [id, pending] of this.pendingLocalUploads) {
      if (pending.child !== child) continue;
      this.pendingLocalUploads.delete(id);
      pending.reject(error);
    }
  }

  /**
   * Whether the active account runs as a colocated local utilityProcess that can use the direct-path fast-path.
   * Remote account deployments will return `false` here so `UploadService` falls back to chunked streaming RPC.
   */
  supportsLocalFileUpload(): boolean {
    return this.child !== undefined;
  }

  /**
   * Local all-in-one fast-path: asks the colocated account process over the trusted `parentPort` control channel to
   * stream a dialog-picked file directly from disk without copying chunks across IPC or staging a `.tmp` duplicate.
   */
  uploadLocalFile(request: LocalFileUploadRequest): Promise<{ fileId: string }> {
    const child = this.child;
    if (!child) {
      return Promise.reject(new TRPCError({ code: 'PRECONDITION_FAILED', message: '尚未登录' }));
    }
    const id = this.nextControlId++;
    return new Promise<{ fileId: string }>((resolve, reject) => {
      this.pendingLocalUploads.set(id, { child, resolve, reject });
      child.postMessage({ type: 'upload-local-file', id, request } satisfies HostMessage);
    });
  }

  /** Opens a dedicated MessagePort to the active account process for main-process services, or undefined if stopped. */
  openPort(): MessagePortMain | undefined {
    if (!this.child) return undefined;
    const { port1, port2 } = new MessageChannelMain();
    this.child.postMessage({ type: 'connect' } satisfies HostMessage, [port1]);
    return port2;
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
    this.child.postMessage({ type: 'connect' } satisfies HostMessage, [port1]);
    window.postMessage(corePortChannel, null, [port2]);
  }

  async dispose() {
    this.stopping = true;
    this.statusListeners.clear();
    for (const listener of this.accountsListeners) listener(null);
    this.accountsListeners.clear();
    await this.stopCurrentChild();
    await this.registryWrite.catch(() => undefined);
  }
}
