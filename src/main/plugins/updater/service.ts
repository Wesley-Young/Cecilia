import { type Logger, serviceToken } from '@fraqjs/kernel';
import { app } from 'electron';
import { HttpSource, type UpdateInfo, UpdateManager, type VelopackAsset } from 'velopack';

import { definePlugin } from '#main/context.ts';
import { ShellPrefsStore, type UpdateProxyMode } from '#main/plugins/prefs/service.ts';
import { type BridgeProxyOptions, GitHubUpdateBridge } from './bridge.ts';
import { releaseUrlFor, type UpdateErrorStage, type UpdateState } from './schema.ts';

export interface UpdaterOptions {
  /** GitHub repository URL hosting Velopack releases. */
  repoUrl: string;
  /** Currently running app version from Electron. */
  currentVersion: string;
  /** Whether the app is running from a packaged bundle. */
  packaged: boolean;
  /** Whether running in mock development mode (`CECILIA_MOCK=1`). */
  mock: boolean;
}

interface PendingUpdate {
  version: string;
  size: number;
  isDelta: boolean;
  notesMarkdown: string;
  releaseUrl: string;
  info?: UpdateInfo;
  asset?: VelopackAsset;
}

interface UpdateBackend {
  getPendingRestart(): PendingUpdate | null;
  setProxy(proxy: BridgeProxyOptions): void;
  check(prerelease: boolean): Promise<PendingUpdate | null>;
  download(target: PendingUpdate, onProgress: (percent: number) => void): Promise<PendingUpdate>;
  applyAndRestart(target: PendingUpdate): Promise<void>;
  consumeDiagnosticError(): string | null;
  dispose(): void;
}

const initialCheckDelayMs = 20_000;
const periodicCheckIntervalMs = 4 * 60 * 60 * 1000;
const progressEmitIntervalMs = 100;

function formatUpdateError(stage: UpdateErrorStage, error: unknown, diagnostic?: string | null): string {
  const raw = diagnostic || (error instanceof Error ? error.message : String(error));
  const lower = raw.toLowerCase();
  if (lower.includes('apptranslocation') || lower.includes('read-only') || lower.includes('erofs')) {
    return '请先将 Cecilia 移至“应用程序”目录后再更新';
  }
  if (lower.includes('rate limit') || lower.includes('429') || lower.includes('status code 403')) {
    return 'GitHub 请求频率受限，请稍后再试';
  }
  if (
    lower.includes('err_proxy') ||
    lower.includes('err_tunnel') ||
    lower.includes('err_socks') ||
    lower.includes('proxy')
  ) {
    return '无法连接代理服务器，请检查更新代理设置';
  }
  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('err_timed_out') ||
    lower.includes('dns') ||
    lower.includes('enotfound') ||
    lower.includes('econnrefused') ||
    lower.includes('err_name_not_resolved') ||
    lower.includes('err_connection') ||
    lower.includes('err_internet_disconnected') ||
    lower.includes('connect') ||
    lower.includes('network') ||
    lower.includes('tls') ||
    lower.includes('ssl') ||
    lower.includes('certificate')
  ) {
    return '网络连接失败，请检查网络或代理设置后重试';
  }
  if (lower.includes('checksum') || lower.includes('sha') || lower.includes('hash')) {
    return '更新包校验失败，请重新下载';
  }
  if (lower.includes('lock')) {
    return '已有更新任务正在进行，请稍后再试';
  }
  switch (stage) {
    case 'check':
      return '检查更新失败，请稍后重试';
    case 'download':
      return '下载更新失败，请稍后重试';
    case 'apply':
      return '应用更新失败，请前往项目主页手动下载最新版本';
  }
}

function updateSizeOf(info: UpdateInfo): { size: number; isDelta: boolean } {
  if (info.DeltasToTarget.length > 0) {
    const size = info.DeltasToTarget.reduce((total, asset) => total + Math.max(0, asset.Size), 0);
    return { size, isDelta: true };
  }
  return { size: Math.max(0, info.TargetFullRelease.Size), isDelta: false };
}

function nextMockVersion(current: string, prerelease: boolean): string {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(current);
  const major = match ? Number(match[1]) : 0;
  const minor = match ? Number(match[2]) : 5;
  const next = `${major}.${minor + 1}.0`;
  return prerelease ? `${next}-beta.1` : next;
}

function createVelopackBackend(
  repoUrl: string,
  currentVersion: string,
  initialPrerelease: boolean,
  initialProxy: BridgeProxyOptions,
  logger: Logger,
): UpdateBackend | null {
  // Probe Velopack's local manifest first without starting the HTTP bridge.
  let probeManager: UpdateManager;
  try {
    probeManager = new UpdateManager(new HttpSource('http://127.0.0.1:1'));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    logger.info(`Velopack installation not detected; auto-updates disabled (${detail})`);
    return null;
  }

  const bridge = new GitHubUpdateBridge(repoUrl, `Cecilia/${currentVersion}`, initialPrerelease, initialProxy, logger);
  let liveManager: UpdateManager | undefined;

  const ensureLiveManager = async (): Promise<UpdateManager> => {
    const endpoint = await bridge.ensureReady();
    if (!liveManager) {
      liveManager = new UpdateManager(
        new HttpSource(endpoint.baseUrl, {
          Headers: [{ Name: 'Authorization', Value: `Bearer ${endpoint.token}` }],
          TimeoutMilliseconds: 0,
        }),
      );
    }
    return liveManager;
  };

  return {
    getPendingRestart() {
      const asset = (liveManager ?? probeManager).getUpdatePendingRestart();
      if (!asset) return null;
      return {
        version: asset.Version,
        size: Math.max(0, asset.Size),
        isDelta: false,
        notesMarkdown: asset.NotesMarkdown,
        releaseUrl: releaseUrlFor(repoUrl, asset.Version),
        asset,
      };
    },
    setProxy(proxy) {
      bridge.setProxy(proxy);
    },
    async check(prerelease) {
      bridge.clearLastError();
      bridge.setAllowPrerelease(prerelease);
      const manager = await ensureLiveManager();
      const info = await manager.checkForUpdatesAsync();
      if (!info) return null;
      const { size, isDelta } = updateSizeOf(info);
      return {
        version: info.TargetFullRelease.Version,
        size,
        isDelta,
        notesMarkdown: info.TargetFullRelease.NotesMarkdown,
        releaseUrl: releaseUrlFor(repoUrl, info.TargetFullRelease.Version),
        info,
        asset: info.TargetFullRelease,
      };
    },
    async download(target, onProgress) {
      if (!target.info) throw new Error('Update metadata is missing');
      bridge.clearLastError();
      const manager = await ensureLiveManager();
      await manager.downloadUpdateAsync(target.info, onProgress);
      const pending = manager.getUpdatePendingRestart() ?? target.info.TargetFullRelease;
      return {
        ...target,
        version: pending.Version,
        notesMarkdown: pending.NotesMarkdown || target.notesMarkdown,
        releaseUrl: releaseUrlFor(repoUrl, pending.Version),
        asset: pending,
      };
    },
    async applyAndRestart(target) {
      const asset = target.asset ?? target.info;
      if (!asset) throw new Error('Downloaded update package is missing');
      (liveManager ?? probeManager).waitExitThenApplyUpdate(asset, false, true);
      app.quit();
    },
    consumeDiagnosticError() {
      return bridge.consumeLastError();
    },
    dispose() {
      bridge.dispose();
    },
  };
}

function createMockBackend(repoUrl: string, currentVersion: string, logger: Logger): UpdateBackend {
  let installed = false;
  return {
    getPendingRestart() {
      return null;
    },
    setProxy(proxy) {
      logger.debug(`Mock mode: update proxy set to ${proxy.mode}${proxy.mode === 'custom' ? ` (${proxy.url})` : ''}`);
    },
    async check(prerelease) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      if (installed) return null;
      const version = nextMockVersion(currentVersion, prerelease);
      return {
        version,
        size: 14_800_000,
        isDelta: true,
        notesMarkdown: '',
        releaseUrl: releaseUrlFor(repoUrl, version),
      };
    },
    async download(target, onProgress) {
      for (let percent = 0; percent <= 100; percent += 5) {
        onProgress(percent);
        await new Promise((resolve) => setTimeout(resolve, 75));
      }
      return target;
    },
    async applyAndRestart(target) {
      logger.info(`Mock mode: simulated restart to apply Cecilia v${target.version}`);
      installed = true;
    },
    consumeDiagnosticError() {
      return null;
    },
    dispose() {},
  };
}

/** Manages Velopack update checks, downloads, and graceful restart-to-apply in the main process. */
export class UpdaterService {
  static readonly token = serviceToken<UpdaterService>('cecilia/UpdaterService');
  private readonly prefs: ShellPrefsStore;
  private readonly logger: Logger;
  private readonly backend: UpdateBackend | null;
  private readonly mock: boolean;
  private readonly listeners = new Set<(state: UpdateState | null) => void>();
  private state: UpdateState;
  private pending: PendingUpdate | null = null;
  private lastAllowPrerelease: boolean;
  private lastAutoCheck: boolean;
  private lastProxyMode: UpdateProxyMode;
  private lastProxyUrl: string;
  private initialTimer: ReturnType<typeof setTimeout> | undefined;
  private periodicTimer: ReturnType<typeof setInterval> | undefined;
  private offPrefs: (() => void) | undefined;
  private checking = false;
  private applying = false;
  private disposed = false;

  constructor(options: UpdaterOptions, prefs: ShellPrefsStore, logger: Logger) {
    this.prefs = prefs;
    this.logger = logger;
    this.mock = options.mock && !options.packaged;
    const initialPrefs = prefs.get();
    this.lastAllowPrerelease = initialPrefs.allowPrerelease;
    this.lastAutoCheck = initialPrefs.autoCheckUpdates;
    this.lastProxyMode = initialPrefs.updateProxyMode;
    this.lastProxyUrl = initialPrefs.updateProxyUrl;

    if (options.packaged) {
      this.backend = createVelopackBackend(
        options.repoUrl,
        options.currentVersion,
        initialPrefs.allowPrerelease,
        { mode: initialPrefs.updateProxyMode, url: initialPrefs.updateProxyUrl },
        logger,
      );
      if (!this.backend) {
        this.state = { kind: 'unsupported', reason: 'not-installed' };
        return;
      }
    } else if (options.mock) {
      this.backend = createMockBackend(options.repoUrl, options.currentVersion, logger);
    } else {
      this.backend = null;
      this.state = { kind: 'unsupported', reason: 'dev' };
      return;
    }

    const pendingRestart = this.backend.getPendingRestart();
    if (pendingRestart) {
      this.pending = pendingRestart;
      this.state = {
        kind: 'ready',
        version: pendingRestart.version,
        notesMarkdown: pendingRestart.notesMarkdown,
        releaseUrl: pendingRestart.releaseUrl,
      };
    } else {
      this.state = { kind: 'idle', lastCheckedAt: null };
    }
  }

  getState(): UpdateState {
    return { ...this.state };
  }

  onStateChange(listener: (state: UpdateState | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  start() {
    if (!this.backend) return;
    this.offPrefs = this.prefs.onChange((next) =>
      this.handlePrefsChange(next.autoCheckUpdates, next.allowPrerelease, next.updateProxyMode, next.updateProxyUrl),
    );
    // Avoid kicking off background mock updates automatically so UX self-checks start from a predictable state.
    if (!this.mock && this.lastAutoCheck) {
      this.scheduleAutoChecks();
    }
  }

  async checkForUpdates(silent = false): Promise<UpdateState> {
    if (!this.backend || this.disposed) return this.getState();
    if (
      this.checking ||
      this.state.kind === 'checking' ||
      this.state.kind === 'downloading' ||
      this.state.kind === 'ready'
    ) {
      return this.getState();
    }

    this.checking = true;
    if (!silent) this.setState({ kind: 'checking' });

    try {
      const found = await this.backend.check(this.prefs.get().allowPrerelease);
      if (this.disposed) return this.getState();
      if (found) {
        this.pending = found;
        this.setState({
          kind: 'available',
          version: found.version,
          size: found.size,
          isDelta: found.isDelta,
          notesMarkdown: found.notesMarkdown,
          releaseUrl: found.releaseUrl,
        });
      } else {
        this.pending = null;
        this.setState({ kind: 'up-to-date', lastCheckedAt: Date.now() });
      }
    } catch (error) {
      const diagnostic = this.backend.consumeDiagnosticError();
      this.logger.warn('Update check failed', error);
      if (this.disposed) return this.getState();
      if (!silent) {
        this.setState({ kind: 'error', stage: 'check', message: formatUpdateError('check', error, diagnostic) });
      }
    } finally {
      this.checking = false;
    }
    return this.getState();
  }

  async downloadUpdate(): Promise<UpdateState> {
    if (!this.backend || this.disposed) return this.getState();
    if (this.state.kind === 'downloading' || this.state.kind === 'ready') return this.getState();
    const target = this.pending;
    if (!target) return this.getState();

    this.setState({ kind: 'downloading', version: target.version, progress: 0 });
    let lastPercent = 0;
    let lastEmitAt = Date.now();

    try {
      const ready = await this.backend.download(target, (rawPercent) => {
        if (this.disposed) return;
        const percent = Math.max(0, Math.min(100, Math.round(rawPercent)));
        const now = Date.now();
        if (percent === lastPercent) return;
        if (percent !== 100 && percent - lastPercent < 2 && now - lastEmitAt < progressEmitIntervalMs) return;
        lastPercent = percent;
        lastEmitAt = now;
        this.setState({ kind: 'downloading', version: target.version, progress: percent });
      });
      if (this.disposed) return this.getState();
      this.pending = ready;
      this.setState({
        kind: 'ready',
        version: ready.version,
        notesMarkdown: ready.notesMarkdown,
        releaseUrl: ready.releaseUrl,
      });
    } catch (error) {
      const diagnostic = this.backend.consumeDiagnosticError();
      this.logger.warn('Update download failed', error);
      if (!this.disposed) {
        this.setState({ kind: 'error', stage: 'download', message: formatUpdateError('download', error, diagnostic) });
      }
    }
    return this.getState();
  }

  async installAndRestart(): Promise<UpdateState> {
    if (!this.backend || this.disposed || this.applying) return this.getState();
    const canApply = this.state.kind === 'ready' || (this.state.kind === 'error' && this.state.stage === 'apply');
    if (!canApply || !this.pending) return this.getState();

    this.applying = true;
    try {
      await this.backend.applyAndRestart(this.pending);
      if (this.mock && !this.disposed) {
        this.applying = false;
        this.pending = null;
        this.setState({ kind: 'up-to-date', lastCheckedAt: Date.now() });
      }
    } catch (error) {
      this.applying = false;
      this.logger.error('Failed to apply update', error);
      if (!this.disposed) {
        this.setState({ kind: 'error', stage: 'apply', message: formatUpdateError('apply', error) });
      }
    }
    return this.getState();
  }

  private handlePrefsChange(
    autoCheckUpdates: boolean,
    allowPrerelease: boolean,
    updateProxyMode: UpdateProxyMode,
    updateProxyUrl: string,
  ) {
    if (autoCheckUpdates !== this.lastAutoCheck) {
      this.lastAutoCheck = autoCheckUpdates;
      if (!this.mock) {
        if (autoCheckUpdates) this.scheduleAutoChecks();
        else this.clearTimers();
      }
    }
    if (allowPrerelease !== this.lastAllowPrerelease) {
      this.lastAllowPrerelease = allowPrerelease;
      if (this.state.kind === 'up-to-date' || this.state.kind === 'available' || this.state.kind === 'error') {
        this.pending = null;
        this.setState({ kind: 'idle', lastCheckedAt: null });
      }
    }
    if (updateProxyMode !== this.lastProxyMode || updateProxyUrl !== this.lastProxyUrl) {
      this.lastProxyMode = updateProxyMode;
      this.lastProxyUrl = updateProxyUrl;
      this.backend?.setProxy({ mode: updateProxyMode, url: updateProxyUrl });
    }
  }

  private scheduleAutoChecks() {
    this.clearTimers();
    this.initialTimer = setTimeout(() => {
      this.initialTimer = undefined;
      void this.checkForUpdates(true);
    }, initialCheckDelayMs);
    this.periodicTimer = setInterval(() => {
      void this.checkForUpdates(true);
    }, periodicCheckIntervalMs);
  }

  private clearTimers() {
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = undefined;
    }
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = undefined;
    }
  }

  private setState(next: UpdateState) {
    this.state = next;
    for (const listener of this.listeners) listener({ ...next });
  }

  dispose() {
    this.disposed = true;
    this.clearTimers();
    this.offPrefs?.();
    this.offPrefs = undefined;
    this.backend?.dispose();
    for (const listener of this.listeners) listener(null);
    this.listeners.clear();
  }
}

export const UpdaterPlugin = definePlugin({
  name: 'updater',
  inject: { prefs: ShellPrefsStore },
  provides: [UpdaterService],
  apply(ctx, options: UpdaterOptions) {
    ctx.provide(UpdaterService, new UpdaterService(options, ctx.prefs, ctx.logger));
  },
  start(ctx) {
    ctx.resolve(UpdaterService).start();
  },
});
