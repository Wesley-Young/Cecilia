import {
  type DownloadStage,
  type FetchLike,
  GitHubReleasesSource,
  HttpSource,
  isAbortError,
  type PackageManifest,
  type UpdateInfo,
  UpdateManager,
  type UpdateSource,
  type VelopackAsset,
  type VelopackAssetFeed,
} from '@acidify/velopack-ts';
import { type Logger, serviceToken } from '@fraqjs/kernel';
import { app } from 'electron';

import type { NetworkService } from '#main/plugins/network/service.ts';
import type { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { releaseUrlFor, type UpdateErrorStage, type UpdateState } from './schema.ts';

export interface UpdaterOptions {
  /** Base URL hosting static Velopack channel feeds (`<base>/stable/` and `<base>/prerelease/`). */
  feedBaseUrl: string;
  /** GitHub repository URL used for release page links and as a fallback update source. */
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
  getPendingRestart(): Promise<PendingUpdate | null>;
  check(prerelease: boolean, signal: AbortSignal): Promise<PendingUpdate | null>;
  download(
    target: PendingUpdate,
    onProgress: (percent: number, stage: DownloadStage) => void,
    signal: AbortSignal,
  ): Promise<PendingUpdate>;
  applyAndRestart(target: PendingUpdate): Promise<void>;
  dispose(): void;
}

const initialCheckDelayMs = 20_000;
const periodicCheckIntervalMs = 4 * 60 * 60 * 1000;
const progressEmitIntervalMs = 100;

function formatUpdateError(stage: UpdateErrorStage, error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const lower = raw.toLowerCase();
  if (lower.includes('apptranslocation') || lower.includes('read-only') || lower.includes('erofs')) {
    return '请先将 Cecilia 移到“应用程序”目录';
  }
  if (lower.includes('rate limit') || lower.includes('429') || lower.includes('status code 403')) {
    return '更新源请求频率受限，请稍后再试';
  }
  if (
    lower.includes('err_proxy') ||
    lower.includes('err_tunnel') ||
    lower.includes('err_socks') ||
    lower.includes('proxy')
  ) {
    return '无法连接代理服务器';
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
    return '网络连接失败，请检查网络或代理';
  }
  if (lower.includes('checksum') || lower.includes('sha') || lower.includes('hash') || lower.includes('crc32')) {
    return '更新包校验失败，请重新下载';
  }
  if (lower.includes('lock')) {
    return '正在更新中';
  }
  switch (stage) {
    case 'check':
      return '检查更新失败，请稍后重试';
    case 'download':
      return '下载更新失败，请稍后重试';
    case 'apply':
      return '更新失败，请到项目主页下载';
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

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Serves Velopack updates from `<feedBaseUrl>/stable/` or `<feedBaseUrl>/prerelease/` (where full packages redirect to
 * R2) and falls back to GitHub Releases if the primary feed cannot be reached.
 */
class ChannelUpdateSource implements UpdateSource {
  private readonly stable: HttpSource;
  private readonly prerelease: HttpSource;
  private readonly fallback: GitHubReleasesSource;
  private readonly logger: Logger;
  private allowPrerelease: boolean;
  private activeSource: UpdateSource;

  constructor(
    feedBaseUrl: string,
    repoUrl: string,
    options: { prerelease: boolean; userAgent: string; fetch: FetchLike },
    logger: Logger,
  ) {
    const base = feedBaseUrl.replace(/\/+$/, '');
    const httpOptions = {
      headers: { 'User-Agent': options.userAgent },
      fetch: options.fetch,
    };
    this.stable = new HttpSource(`${base}/stable/`, httpOptions);
    this.prerelease = new HttpSource(`${base}/prerelease/`, httpOptions);
    this.fallback = new GitHubReleasesSource(repoUrl, {
      prerelease: options.prerelease,
      userAgent: options.userAgent,
      fetch: options.fetch,
    });
    this.logger = logger;
    this.allowPrerelease = options.prerelease;
    this.activeSource = options.prerelease ? this.prerelease : this.stable;
  }

  setAllowPrerelease(allow: boolean): void {
    this.allowPrerelease = allow;
    this.fallback.setAllowPrerelease(allow);
  }

  async getReleaseFeed(
    channel: string,
    manifest: PackageManifest,
    stagedUserId: string,
    signal?: AbortSignal,
  ): Promise<VelopackAssetFeed> {
    const primary = this.allowPrerelease ? this.prerelease : this.stable;
    try {
      const feed = await primary.getReleaseFeed(channel, manifest, stagedUserId, signal);
      this.activeSource = primary;
      return feed;
    } catch (primaryError) {
      if (isAbortError(primaryError, signal)) throw primaryError;
      this.logger.warn('Primary update feed failed; falling back to GitHub Releases', primaryError);
      const feed = await this.fallback.getReleaseFeed(channel, manifest, stagedUserId, signal);
      this.activeSource = this.fallback;
      return feed;
    }
  }

  downloadReleaseEntry(
    asset: VelopackAsset,
    localFile: string,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.activeSource.downloadReleaseEntry(asset, localFile, onProgress, signal);
  }
}

function createVelopackBackend(
  feedBaseUrl: string,
  repoUrl: string,
  currentVersion: string,
  initialPrerelease: boolean,
  network: NetworkService,
  logger: Logger,
): UpdateBackend | null {
  const source = new ChannelUpdateSource(
    feedBaseUrl,
    repoUrl,
    {
      prerelease: initialPrerelease,
      userAgent: `Cecilia/${currentVersion}`,
      fetch: (input, init) => network.fetch(input, init),
    },
    logger,
  );

  let manager: UpdateManager;
  try {
    manager = new UpdateManager(source, { logger });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    logger.info(`Velopack installation not detected; auto-updates disabled (${detail})`);
    return null;
  }

  return {
    async getPendingRestart() {
      const asset = await manager.getUpdatePendingRestart();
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
    async check(prerelease, signal) {
      source.setAllowPrerelease(prerelease);
      const info = await manager.checkForUpdates({ signal });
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
    async download(target, onProgress, signal) {
      if (!target.info) throw new Error('Update metadata is missing');
      await manager.downloadUpdate(target.info, { onProgress, signal });
      const pending = (await manager.getUpdatePendingRestart()) ?? target.info.TargetFullRelease;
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
      manager.waitExitThenApplyUpdate(asset, { silent: false, restart: true });
      app.quit();
    },
    dispose() {},
  };
}

function createMockBackend(repoUrl: string, currentVersion: string, logger: Logger): UpdateBackend {
  let installed = false;
  return {
    async getPendingRestart() {
      return null;
    },
    async check(prerelease, signal) {
      await sleep(600, signal);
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
    async download(target, onProgress, signal) {
      for (let percent = 0; percent <= 70; percent += 5) {
        onProgress(percent, 'downloading');
        await sleep(65, signal);
      }
      for (let percent = 75; percent <= 100; percent += 5) {
        onProgress(percent, 'patching');
        await sleep(55, signal);
      }
      return target;
    },
    async applyAndRestart(target) {
      logger.info(`Mock mode: simulated restart to apply Cecilia v${target.version}`);
      installed = true;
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
  private readonly abortController = new AbortController();
  private readonly listeners = new Set<(state: UpdateState | null) => void>();
  private state: UpdateState;
  private pending: PendingUpdate | null = null;
  private downloadController: AbortController | undefined;
  private activeDownload: Promise<UpdateState> | undefined;
  private lastAllowPrerelease: boolean;
  private lastAutoCheck: boolean;
  private initialTimer: ReturnType<typeof setTimeout> | undefined;
  private periodicTimer: ReturnType<typeof setInterval> | undefined;
  private offPrefs: (() => void) | undefined;
  private checking = false;
  private applying = false;
  private disposed = false;

  constructor(options: UpdaterOptions, prefs: ShellPrefsStore, network: NetworkService, logger: Logger) {
    this.prefs = prefs;
    this.logger = logger;
    this.mock = options.mock && !options.packaged;
    const initialPrefs = prefs.get();
    this.lastAllowPrerelease = initialPrefs.allowPrerelease;
    this.lastAutoCheck = initialPrefs.autoCheckUpdates;

    if (options.packaged) {
      this.backend = createVelopackBackend(
        options.feedBaseUrl,
        options.repoUrl,
        options.currentVersion,
        initialPrefs.allowPrerelease,
        network,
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

    this.state = { kind: 'idle', lastCheckedAt: null };
  }

  /** Probes the local packages directory for a previously downloaded update pending restart. */
  async init(): Promise<void> {
    if (!this.backend || this.disposed) return;
    const pendingRestart = await this.backend.getPendingRestart();
    if (this.disposed || !pendingRestart) return;
    this.pending = pendingRestart;
    this.state = {
      kind: 'ready',
      version: pendingRestart.version,
      notesMarkdown: pendingRestart.notesMarkdown,
      releaseUrl: pendingRestart.releaseUrl,
    };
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
    this.offPrefs = this.prefs.onChange((next) => this.handlePrefsChange(next.autoCheckUpdates, next.allowPrerelease));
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
      const found = await this.backend.check(this.prefs.get().allowPrerelease, this.abortController.signal);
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
      if (this.disposed || isAbortError(error, this.abortController.signal)) return this.getState();
      this.logger.warn('Update check failed', error);
      if (!silent) {
        this.setState({ kind: 'error', stage: 'check', message: formatUpdateError('check', error) });
      }
    } finally {
      this.checking = false;
    }
    return this.getState();
  }

  async downloadUpdate(): Promise<UpdateState> {
    const backend = this.backend;
    if (!backend || this.disposed) return this.getState();
    if (this.state.kind === 'downloading' || this.state.kind === 'ready') return this.getState();
    const target = this.pending;
    if (!target) return this.getState();

    const controller = new AbortController();
    this.downloadController = controller;
    const signal = AbortSignal.any([this.abortController.signal, controller.signal]);

    const run = (async (): Promise<UpdateState> => {
      this.setState({ kind: 'downloading', version: target.version, progress: 0, stage: 'downloading' });
      let lastPercent = 0;
      let lastStage: DownloadStage = 'downloading';
      let lastEmitAt = Date.now();

      try {
        const ready = await backend.download(
          target,
          (rawPercent, stage) => {
            if (this.disposed || controller.signal.aborted) return;
            const percent = Math.max(0, Math.min(100, Math.round(rawPercent)));
            const now = Date.now();
            const stageChanged = stage !== lastStage;
            if (!stageChanged && percent === lastPercent) return;
            if (
              !stageChanged &&
              percent !== 100 &&
              percent - lastPercent < 2 &&
              now - lastEmitAt < progressEmitIntervalMs
            ) {
              return;
            }
            lastPercent = percent;
            lastStage = stage;
            lastEmitAt = now;
            this.setState({ kind: 'downloading', version: target.version, progress: percent, stage });
          },
          signal,
        );
        if (this.disposed) return this.getState();
        this.pending = ready;
        this.setState({
          kind: 'ready',
          version: ready.version,
          notesMarkdown: ready.notesMarkdown,
          releaseUrl: ready.releaseUrl,
        });
      } catch (error) {
        if (this.disposed) return this.getState();
        if (controller.signal.aborted) {
          this.setState({
            kind: 'available',
            version: target.version,
            size: target.size,
            isDelta: target.isDelta,
            notesMarkdown: target.notesMarkdown,
            releaseUrl: target.releaseUrl,
          });
          return this.getState();
        }
        if (isAbortError(error, this.abortController.signal)) return this.getState();
        this.logger.warn('Update download failed', error);
        this.setState({ kind: 'error', stage: 'download', message: formatUpdateError('download', error) });
      } finally {
        if (this.downloadController === controller) this.downloadController = undefined;
      }
      return this.getState();
    })();

    this.activeDownload = run;
    try {
      return await run;
    } finally {
      if (this.activeDownload === run) this.activeDownload = undefined;
    }
  }

  async cancelDownload(): Promise<UpdateState> {
    if (!this.backend || this.disposed) return this.getState();
    if (this.state.kind !== 'downloading' || !this.downloadController) return this.getState();
    this.downloadController.abort();
    await this.activeDownload?.catch(() => undefined);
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

  private handlePrefsChange(autoCheckUpdates: boolean, allowPrerelease: boolean) {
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
    this.abortController.abort();
    this.clearTimers();
    this.offPrefs?.();
    this.offPrefs = undefined;
    this.backend?.dispose();
    for (const listener of this.listeners) listener(null);
    this.listeners.clear();
  }
}
