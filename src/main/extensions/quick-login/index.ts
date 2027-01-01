import {
  bundledExtensionDefaults,
  bundledExtensionIds,
  findBundledManifest,
} from '@acidify/cecilia-core/model/extension';
import type { QuickLoginCredentials } from '@acidify/cecilia-core/model/login';
import type { AccountStatus } from '@acidify/cecilia-model';
import { createMainRpc, type MainRpcClient } from '@acidify/cecilia-plugin-sdk/main';
import type { QuickLoginRpcContract, QuickLoginStatus } from '@acidify/cecilia-quick-login/contract';

import type { BundledMainExtensionContext, BundledMainExtensionDefinition } from '#main/plugins/extensions/types.ts';
import { PtloginRelayServer } from './relay.ts';

const minRefreshMs = 60_000;
const maxRefreshMs = 1_800_000;
const proactiveLeadMs = 30_000;
const retryRefreshDelayMs = 60_000;

interface CachedCredentials {
  credentials: QuickLoginCredentials;
  expiresAt: number;
}

function refreshIntervalMs(expireSeconds: number) {
  const halfMs = Math.floor(expireSeconds / 2) * 1_000;
  return Math.max(minRefreshMs, Math.min(halfMs, maxRefreshMs));
}

function formatError(error: unknown) {
  return error instanceof Error && error.message ? error.message : '快捷登录服务启动失败';
}

class QuickLoginRuntime {
  private readonly ctx: BundledMainExtensionContext;
  private readonly rpc: MainRpcClient<QuickLoginRpcContract>;
  private status: QuickLoginStatus;
  private relay: PtloginRelayServer | undefined;
  private cached: CachedCredentials | undefined;
  private inflightFetch: Promise<QuickLoginCredentials> | undefined;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private activeUin: number | null = null;
  private generation = 0;
  private disposed = false;

  constructor(ctx: BundledMainExtensionContext, rpc: MainRpcClient<QuickLoginRpcContract>) {
    this.ctx = ctx;
    this.rpc = rpc;
    this.status = ctx.account.isMock
      ? { state: 'mock-unsupported', port: null, uin: null }
      : { state: 'waiting-login', port: null, uin: null };
  }

  getStatus(): QuickLoginStatus {
    return { ...this.status };
  }

  start() {
    if (this.ctx.account.isMock) return;
    this.handleAccountStatus(this.ctx.account.getStatus());
    this.ctx.account.onStatusChange((status) => {
      this.handleAccountStatus(status);
    });
  }

  async refresh(): Promise<QuickLoginStatus> {
    if (this.disposed) return this.getStatus();
    if (this.ctx.account.isMock) return this.getStatus();
    const account = this.ctx.account.getStatus();
    if (account.login !== 'online' || account.uin === undefined) {
      await this.stopRelay('waiting-login');
      return this.getStatus();
    }
    await this.activateForAccount(account.uin, account.nickname, true);
    return this.getStatus();
  }

  private handleAccountStatus(account: AccountStatus) {
    if (this.disposed || this.ctx.account.isMock) return;
    if (account.login !== 'online' || account.uin === undefined) {
      void this.stopRelay('waiting-login');
      return;
    }
    if (this.activeUin === account.uin && this.relay && this.status.state === 'running') {
      if (account.nickname && this.cached && this.cached.credentials.nickname !== account.nickname) {
        this.cached = {
          ...this.cached,
          credentials: { ...this.cached.credentials, nickname: account.nickname },
        };
      }
      return;
    }
    void this.activateForAccount(account.uin, account.nickname, false);
  }

  private async activateForAccount(uin: number, nickname: string | undefined, forceRefresh: boolean) {
    const gen = ++this.generation;
    this.clearRefreshTimer();

    const switchingAccount = this.activeUin !== null && this.activeUin !== uin;
    if (switchingAccount || forceRefresh) {
      this.cached = undefined;
      this.inflightFetch = undefined;
    }
    this.activeUin = uin;

    if (switchingAccount || !this.relay) {
      await this.closeRelay();
      if (this.disposed || gen !== this.generation) return;
    }

    this.setStatus({
      state: 'starting',
      port: this.relay?.port ?? null,
      uin,
    });

    try {
      // Pre-warm credentials before listening so the browser's 300ms port probe never stalls on OIDB RTT.
      await this.getCredentials(true);
      if (this.disposed || gen !== this.generation) return;

      if (nickname && this.cached && !this.cached.credentials.nickname) {
        this.cached = {
          ...this.cached,
          credentials: { ...this.cached.credentials, nickname },
        };
      }

      if (!this.relay) {
        const relay = new PtloginRelayServer({
          getCredentials: (signal) => this.getCredentials(false, signal),
          logger: this.ctx.logger,
        });
        const port = await relay.start();
        if (this.disposed || gen !== this.generation) {
          await relay.close();
          return;
        }
        this.relay = relay;
        this.setStatus({ state: 'running', port, uin });
      } else {
        this.setStatus({ state: 'running', port: this.relay.port, uin });
      }
    } catch (error) {
      if (this.disposed || gen !== this.generation) return;
      const message = formatError(error);
      this.ctx.logger.warn(`Quick-login failed to start for uin ${uin}: ${message}`, error);
      await this.closeRelay();
      if (this.disposed || gen !== this.generation) return;
      this.setStatus({ state: 'error', port: null, uin, error: message });
    }
  }

  private async getCredentials(forceRefresh: boolean, signal?: AbortSignal) {
    const now = Date.now();
    if (!forceRefresh && this.cached && now < this.cached.expiresAt) {
      return this.cached.credentials;
    }
    if (!this.inflightFetch) {
      const fetchGen = this.generation;
      const task = this.ctx.account
        .fetchQuickLoginCredentials(signal)
        .then((credentials) => {
          if (!this.disposed && fetchGen === this.generation) {
            const refreshIn = refreshIntervalMs(credentials.clientKeyExpireSeconds);
            this.cached = { credentials, expiresAt: Date.now() + refreshIn };
            this.scheduleProactiveRefresh(refreshIn, fetchGen);
          }
          return credentials;
        })
        .finally(() => {
          if (this.inflightFetch === task) this.inflightFetch = undefined;
        });
      this.inflightFetch = task;
    }
    return this.inflightFetch;
  }

  private scheduleProactiveRefresh(refreshInMs: number, expectedGen: number) {
    this.clearRefreshTimer();
    const delay = Math.max(proactiveLeadMs, refreshInMs - proactiveLeadMs);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      if (this.disposed || expectedGen !== this.generation || !this.relay) return;
      void this.getCredentials(true).catch((error: unknown) => {
        if (this.disposed || expectedGen !== this.generation) return;
        this.ctx.logger.warn('Background quick-login credential refresh failed; retrying later', error);
        this.scheduleProactiveRefresh(retryRefreshDelayMs + proactiveLeadMs, expectedGen);
      });
    }, delay);
  }

  private clearRefreshTimer() {
    if (this.refreshTimer !== undefined) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
  }

  private async closeRelay() {
    const relay = this.relay;
    this.relay = undefined;
    if (relay) await relay.close();
  }

  private async stopRelay(nextState: 'waiting-login' | 'mock-unsupported') {
    this.generation += 1;
    this.activeUin = null;
    this.cached = undefined;
    this.inflightFetch = undefined;
    this.clearRefreshTimer();
    await this.closeRelay();
    if (!this.disposed) {
      this.setStatus({ state: nextState, port: null, uin: null });
    }
  }

  private setStatus(next: QuickLoginStatus) {
    if (
      this.status.state === next.state &&
      this.status.port === next.port &&
      this.status.uin === next.uin &&
      this.status.error === next.error
    ) {
      return;
    }
    this.status = next;
    this.rpc.emit('status', this.getStatus());
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.generation += 1;
    this.activeUin = null;
    this.cached = undefined;
    this.inflightFetch = undefined;
    this.clearRefreshTimer();
    await this.closeRelay();
  }
}

let activeRuntime: QuickLoginRuntime | undefined;

export const quickLoginMainExtension: BundledMainExtensionDefinition = {
  manifest: findBundledManifest(bundledExtensionIds.quickLogin),
  defaultConfig: bundledExtensionDefaults[bundledExtensionIds.quickLogin],
  activate(ctx) {
    const rpc = createMainRpc<QuickLoginRpcContract>(ctx);
    const runtime = new QuickLoginRuntime(ctx, rpc);
    activeRuntime = runtime;
    rpc.register({
      status: () => runtime.getStatus(),
      refresh: () => runtime.refresh(),
    });
    ctx.subscriptions.add(() => {
      if (activeRuntime === runtime) activeRuntime = undefined;
      void runtime.dispose();
    });
    runtime.start();
  },
  async deactivate() {
    const runtime = activeRuntime;
    activeRuntime = undefined;
    if (runtime) await runtime.dispose();
  },
};
