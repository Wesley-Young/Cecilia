import { pluginApiVersion } from '@acidify/cecilia-plugin-sdk';
import { h2ProtocolVersion } from '@acidify/cecilia-rpc/h2-protocol';
import { type Logger, serviceToken } from '@fraqjs/kernel';
import { app, screen } from 'electron';

import type { AccountBackend } from '#main/plugins/accounts/service.ts';
import type { ExtensionHostService } from '#main/plugins/extensions/service.ts';
import type { NetworkService } from '#main/plugins/network/service.ts';
import type { ShellPrefsStore, TelemetryConsent } from '#main/plugins/prefs/service.ts';
import { isPrereleaseVersion, type UpdateState } from '#main/plugins/updater/schema.ts';
import type { UpdaterService } from '#main/plugins/updater/service.ts';
import {
  buildErrorFingerprint,
  classifyUpdaterError,
  sanitizeErrorCode,
  sanitizeErrorName,
  sanitizeTelemetryStack,
  sanitizeTelemetryText,
} from './sanitize.ts';
import {
  externalPluginBucketFor,
  normalizeArch,
  normalizePlatform,
  profileBucketFor,
  type TelemetryErrorProcess,
  type TelemetryEvent,
  type TelemetryEventsBatchPayload,
  type TelemetryHeartbeatPayload,
  type TelemetryOptions,
  type TelemetryPackageType,
  type TelemetryReleaseChannel,
  type TelemetryReportErrorInput,
  type TelemetryState,
  telemetrySchemaVersion,
} from './schema.ts';

import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { release as osRelease } from 'node:os';
import { basename, dirname, join } from 'node:path';

const initialHeartbeatDelayMs = 30_000;
const consentGrantedHeartbeatDelayMs = 3_000;
/** Grace window before rotating `installId` after turning telemetry off, so brief accidental off/on toggles keep the same ID. */
const disableRotateIdDelayMs = 60_000;
const periodicHeartbeatCheckMs = 60 * 60 * 1000;
const eventFlushIntervalMs = 10 * 60 * 1000;
const requestTimeoutMs = 5_000;
const shutdownFlushTimeoutMs = 1_500;
const maxQueuedEvents = 30;
const maxErrorsPerMinute = 5;

interface PersistedTelemetryData {
  installId: string;
  lastHeartbeatDay: string | null;
  lastSentAt: number | null;
  lastPayload: TelemetryHeartbeatPayload | null;
}

function utcDayString(epochMs = Date.now()): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}

async function loadPersistedData(file: string, logger: Logger): Promise<PersistedTelemetryData> {
  try {
    const raw = await readFile(file, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const installId = isUuid(parsed.installId) ? parsed.installId : randomUUID();
    const lastHeartbeatDay = typeof parsed.lastHeartbeatDay === 'string' ? parsed.lastHeartbeatDay : null;
    const lastSentAt =
      typeof parsed.lastSentAt === 'number' && Number.isFinite(parsed.lastSentAt) ? parsed.lastSentAt : null;
    const lastPayload =
      parsed.lastPayload && typeof parsed.lastPayload === 'object'
        ? (parsed.lastPayload as TelemetryHeartbeatPayload)
        : null;
    return { installId, lastHeartbeatDay, lastSentAt, lastPayload };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('Failed to read telemetry state; generating fresh anonymous id', error);
    }
    return {
      installId: randomUUID(),
      lastHeartbeatDay: null,
      lastSentAt: null,
      lastPayload: null,
    };
  }
}

export class TelemetryService {
  static readonly token = serviceToken<TelemetryService>('cecilia/TelemetryService');

  private readonly options: TelemetryOptions;
  private readonly prefs: ShellPrefsStore;
  private readonly network: NetworkService;
  private readonly extensions: ExtensionHostService;
  private readonly accounts: AccountBackend;
  private readonly updater: UpdaterService;
  private readonly logger: Logger;

  private persisted: PersistedTelemetryData;
  private readonly listeners = new Set<(state: TelemetryState | null) => void>();
  private readonly eventQueue: TelemetryEvent[] = [];
  private readonly errorBuckets = new Map<string, number>();
  private readonly errorWindowTimestamps: number[] = [];

  private pendingWrite: Promise<void> = Promise.resolve();
  private heartbeatInitialTimer: NodeJS.Timeout | undefined;
  private heartbeatPeriodicTimer: NodeJS.Timeout | undefined;
  private eventFlushTimer: NodeJS.Timeout | undefined;
  private rotateIdTimer: NodeJS.Timeout | undefined;
  private pendingIdRotation = false;
  private offPrefs: (() => void) | undefined;
  private offUpdater: (() => void) | undefined;
  private lastUpdaterKind: UpdateState['kind'];
  private startupReported = false;
  private flushing = false;
  private disposed = false;

  private readonly onUncaughtExceptionMonitor = (error: Error) => {
    this.recordError('main', {
      name: error.name,
      message: error.message,
      stack: error.stack,
      code:
        typeof (error as NodeJS.ErrnoException).code === 'string' ? (error as NodeJS.ErrnoException).code : undefined,
    });
  };

  private readonly onUnhandledRejection = (reason: unknown) => {
    if (reason instanceof Error) {
      this.recordError('main', {
        name: reason.name || 'UnhandledRejection',
        message: reason.message,
        stack: reason.stack,
        code:
          typeof (reason as NodeJS.ErrnoException).code === 'string'
            ? (reason as NodeJS.ErrnoException).code
            : undefined,
      });
    } else {
      this.recordError('main', {
        name: 'UnhandledRejection',
        message: String(reason),
      });
    }
  };

  private readonly onRenderProcessGone = (
    _event: Electron.Event,
    _webContents: Electron.WebContents,
    details: Electron.RenderProcessGoneDetails,
  ) => {
    if (details.reason === 'clean-exit') return;
    this.enqueueEvent({
      kind: 'process_gone',
      ts: Date.now(),
      process: 'renderer',
      reason: sanitizeTelemetryText(details.reason, 64) || 'unknown',
      exitCode: Number.isInteger(details.exitCode) ? details.exitCode : -1,
    });
  };

  private readonly onChildProcessGone = (_event: Electron.Event, details: Electron.Details) => {
    if (details.reason === 'clean-exit') return;
    const proc = details.type === 'Utility' ? 'account' : 'other';
    this.enqueueEvent({
      kind: 'process_gone',
      ts: Date.now(),
      process: proc,
      reason: sanitizeTelemetryText(details.reason, 64) || 'unknown',
      exitCode: Number.isInteger(details.exitCode) ? details.exitCode : -1,
    });
  };

  constructor(
    options: TelemetryOptions,
    persisted: PersistedTelemetryData,
    prefs: ShellPrefsStore,
    network: NetworkService,
    extensions: ExtensionHostService,
    accounts: AccountBackend,
    updater: UpdaterService,
    logger: Logger,
  ) {
    this.options = options;
    this.persisted = persisted;
    this.prefs = prefs;
    this.network = network;
    this.extensions = extensions;
    this.accounts = accounts;
    this.updater = updater;
    this.logger = logger;
    this.lastUpdaterKind = updater.getState().kind;
  }

  static async create(
    options: TelemetryOptions,
    prefs: ShellPrefsStore,
    network: NetworkService,
    extensions: ExtensionHostService,
    accounts: AccountBackend,
    updater: UpdaterService,
    logger: Logger,
  ): Promise<TelemetryService> {
    const persisted = await loadPersistedData(options.stateFile, logger);
    const service = new TelemetryService(options, persisted, prefs, network, extensions, accounts, updater, logger);
    await service.persist();
    return service;
  }

  start() {
    if (this.disposed) return;

    process.on('uncaughtExceptionMonitor', this.onUncaughtExceptionMonitor);
    process.on('unhandledRejection', this.onUnhandledRejection);
    app.on('render-process-gone', this.onRenderProcessGone);
    app.on('child-process-gone', this.onChildProcessGone);

    this.offPrefs = this.prefs.onChange(() => this.emitState());
    this.offUpdater = this.updater.onStateChange((state) => {
      if (state) this.handleUpdaterState(state);
    });

    if (this.isEnabled()) {
      this.scheduleHeartbeat(initialHeartbeatDelayMs);
    }
    this.heartbeatPeriodicTimer = setInterval(() => {
      if (this.isEnabled()) {
        void this.sendHeartbeatIfDue(false);
      }
    }, periodicHeartbeatCheckMs);
    this.heartbeatPeriodicTimer.unref();

    this.eventFlushTimer = setInterval(() => {
      if (this.isEnabled() && this.eventQueue.length > 0) {
        void this.flushEvents(requestTimeoutMs);
      }
    }, eventFlushIntervalMs);
    this.eventFlushTimer.unref();
  }

  getState(): TelemetryState {
    const consent = this.prefs.get().telemetryConsent;
    const enabled = consent === 'granted' && !this.options.disabledByEnv;
    const canTransmit = this.canTransmitNow(consent);
    return {
      consent,
      enabled,
      canTransmit,
      disabledByEnv: this.options.disabledByEnv,
      mock: this.options.mock,
      endpoint: this.options.endpoint,
      installId: this.persisted.installId,
      lastSentAt: this.persisted.lastSentAt,
      lastPayload: this.persisted.lastPayload,
      previewPayload: this.buildHeartbeatPayload(),
    };
  }

  onStateChange(listener: (state: TelemetryState | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async setConsent(consent: Exclude<TelemetryConsent, 'unset'>): Promise<TelemetryState> {
    const previous = this.prefs.get().telemetryConsent;
    await this.prefs.update({ telemetryConsent: consent });
    if (consent === 'denied') {
      this.clearHeartbeatInitialTimer();
      this.eventQueue.length = 0;
      this.errorBuckets.clear();
      if (previous === 'granted') {
        this.scheduleIdRotation();
      }
    } else if (consent === 'granted') {
      this.cancelIdRotation();
      if (!this.options.disabledByEnv) {
        this.scheduleHeartbeat(consentGrantedHeartbeatDelayMs);
      }
    }
    this.emitState();
    return this.getState();
  }

  private scheduleIdRotation() {
    this.cancelIdRotation();
    this.pendingIdRotation = true;
    this.rotateIdTimer = setTimeout(() => {
      this.rotateIdTimer = undefined;
      if (this.disposed || !this.pendingIdRotation || this.prefs.get().telemetryConsent !== 'denied') return;
      void this.applyIdRotation();
    }, disableRotateIdDelayMs);
    this.rotateIdTimer.unref();
  }

  private cancelIdRotation() {
    this.pendingIdRotation = false;
    if (this.rotateIdTimer) {
      clearTimeout(this.rotateIdTimer);
      this.rotateIdTimer = undefined;
    }
  }

  private async applyIdRotation(): Promise<void> {
    this.pendingIdRotation = false;
    // Rotate away the previous anonymous ID while keeping `lastHeartbeatDay` so re-enabling later on the same day
    // never emits a duplicate heartbeat.
    this.persisted = {
      installId: randomUUID(),
      lastHeartbeatDay: this.persisted.lastHeartbeatDay,
      lastSentAt: this.persisted.lastSentAt,
      lastPayload: null,
    };
    await this.persist();
    this.emitState();
  }

  reportStartup() {
    if (this.startupReported || !this.isEnabled()) return;
    this.startupReported = true;
    const elapsed = Math.max(0, Math.min(600_000, Date.now() - this.options.bootStartedAt));
    this.enqueueEvent({
      kind: 'startup_timing',
      ts: Date.now(),
      bootToReadyMs: elapsed,
      backendMode: this.accounts.getBackendState().mode,
    });
  }

  reportRendererError(input: TelemetryReportErrorInput) {
    this.recordError('renderer', input);
  }

  recordError(proc: TelemetryErrorProcess, input: TelemetryReportErrorInput) {
    if (!this.isEnabled() || this.disposed) return;

    const now = Date.now();
    // Rate-limit noisy error loops within a 60s rolling window.
    while (this.errorWindowTimestamps.length > 0 && now - (this.errorWindowTimestamps[0] ?? 0) > 60_000) {
      this.errorWindowTimestamps.shift();
    }
    if (this.errorWindowTimestamps.length >= maxErrorsPerMinute) return;
    this.errorWindowTimestamps.push(now);

    const name = sanitizeErrorName(input.name);
    const code = sanitizeErrorCode(input.code);
    const message = sanitizeTelemetryText(input.message || name);
    const stack = sanitizeTelemetryStack(input.stack);
    const fingerprint = buildErrorFingerprint(proc, name, code, message, stack);

    // Coalesce repeated identical errors already sitting in the pending queue.
    const existing = this.eventQueue.find((item) => item.kind === 'error' && item.fingerprint === fingerprint);
    if (existing && existing.kind === 'error') {
      existing.count = Math.min(1000, existing.count + 1);
      existing.ts = now;
      return;
    }

    // Cap per-fingerprint volume in a single app session to avoid flooding Lawrence.
    const seenInSession = this.errorBuckets.get(fingerprint) ?? 0;
    if (seenInSession >= 10) return;
    this.errorBuckets.set(fingerprint, seenInSession + 1);

    this.enqueueEvent({
      kind: 'error',
      ts: now,
      process: proc,
      fingerprint,
      name,
      ...(code ? { code } : {}),
      message,
      ...(stack ? { stack } : {}),
      count: 1,
    });
  }

  private isEnabled(): boolean {
    return !this.options.disabledByEnv && this.prefs.get().telemetryConsent === 'granted';
  }

  private canTransmitNow(consent = this.prefs.get().telemetryConsent): boolean {
    if (consent !== 'granted' || this.options.disabledByEnv) return false;
    if (this.options.endpointOverridden) return true;
    return this.options.packaged && !this.options.mock;
  }

  private scheduleHeartbeat(delayMs: number) {
    this.clearHeartbeatInitialTimer();
    this.heartbeatInitialTimer = setTimeout(() => {
      this.heartbeatInitialTimer = undefined;
      void this.sendHeartbeatIfDue(false);
    }, delayMs);
    this.heartbeatInitialTimer.unref();
  }

  private clearHeartbeatInitialTimer() {
    if (this.heartbeatInitialTimer) {
      clearTimeout(this.heartbeatInitialTimer);
      this.heartbeatInitialTimer = undefined;
    }
  }

  private handleUpdaterState(state: UpdateState) {
    const prev = this.lastUpdaterKind;
    this.lastUpdaterKind = state.kind;
    if (!this.isEnabled() || prev === state.kind) return;

    if (prev === 'checking' && (state.kind === 'up-to-date' || state.kind === 'available')) {
      this.enqueueEvent({
        kind: 'updater_result',
        ts: Date.now(),
        stage: 'check',
        outcome: state.kind,
        ...(state.kind === 'available' ? { targetVersion: state.version } : {}),
      });
      return;
    }

    if (prev === 'downloading' && state.kind === 'ready') {
      this.enqueueEvent({
        kind: 'updater_result',
        ts: Date.now(),
        stage: 'download',
        outcome: 'ready',
        targetVersion: state.version,
      });
      return;
    }

    if (state.kind === 'error') {
      this.enqueueEvent({
        kind: 'updater_result',
        ts: Date.now(),
        stage: state.stage,
        outcome: 'error',
        errorCategory: classifyUpdaterError(state.message),
      });
    }
  }

  private enqueueEvent(event: TelemetryEvent) {
    if (!this.isEnabled() || this.disposed) return;
    if (this.eventQueue.length >= maxQueuedEvents) {
      this.eventQueue.shift();
    }
    this.eventQueue.push(event);
  }

  private detectChannel(): TelemetryReleaseChannel {
    if (!this.options.packaged) return 'dev';
    return isPrereleaseVersion(this.options.appVersion) ? 'prerelease' : 'stable';
  }

  private detectPackageType(): TelemetryPackageType {
    if (this.options.portable) return 'portable';
    if (this.options.isAppImage) return 'appimage';
    if (this.options.packaged && this.updater.getState().kind !== 'unsupported') return 'velopack';
    if (this.options.packaged && process.platform === 'darwin') return 'dmg';
    return 'other';
  }

  private readScaleFactor(): number {
    try {
      const factor = screen.getPrimaryDisplay().scaleFactor;
      if (Number.isFinite(factor) && factor >= 0.5 && factor <= 8) return factor;
    } catch {
      // Screen module may not be ready before app ready.
    }
    return 1;
  }

  private buildHeartbeatPayload(): TelemetryHeartbeatPayload {
    const prefs = this.prefs.get();
    const backend = this.accounts.getBackendState();
    const accounts = this.accounts.getAccountsState();
    const extState = this.extensions.getState();

    const enabledBundledExtensions = extState.items
      .filter((item) => item.manifest.source === 'bundled' && !item.manifest.essential && item.enabled)
      .map((item) => item.manifest.id)
      .sort();
    const externalPluginCount = extState.items.filter((item) => item.manifest.source === 'external').length;

    return {
      schemaVersion: telemetrySchemaVersion,
      installId: this.persisted.installId,
      app: {
        version: this.options.appVersion,
        channel: this.detectChannel(),
        packaged: this.options.packaged,
        packageType: this.detectPackageType(),
        pluginApiVersion,
        h2ProtocolVersion,
      },
      env: {
        platform: normalizePlatform(process.platform),
        osRelease: osRelease().slice(0, 64) || 'unknown',
        arch: normalizeArch(process.arch),
        electron: process.versions.electron || 'unknown',
        displayServer: this.options.displayServer,
        scaleFactor: this.readScaleFactor(),
      },
      usage: {
        backendMode: backend.mode,
        profileBucket: profileBucketFor(accounts.profiles.length),
        colorMode: prefs.colorMode,
        accent: prefs.appearance.accent,
        enabledBundledExtensions,
        externalPluginBucket: externalPluginBucketFor(externalPluginCount),
      },
    };
  }

  private async sendHeartbeatIfDue(force: boolean): Promise<void> {
    if (!this.isEnabled() || this.disposed) return;
    const today = utcDayString();
    if (!force && this.persisted.lastHeartbeatDay === today) return;

    const payload = this.buildHeartbeatPayload();
    if (!this.canTransmitNow()) {
      // In dev/mock without an explicit override, update preview state locally without hitting production.
      this.persisted = {
        ...this.persisted,
        lastPayload: payload,
      };
      await this.persist();
      this.emitState();
      return;
    }

    const ok = await this.postJson('/v1/heartbeat', payload, requestTimeoutMs);
    if (!ok || this.disposed) return;

    this.persisted = {
      ...this.persisted,
      lastHeartbeatDay: today,
      lastSentAt: Date.now(),
      lastPayload: payload,
    };
    await this.persist();
    this.emitState();
  }

  private async flushEvents(timeoutMs: number): Promise<void> {
    if (this.flushing || this.eventQueue.length === 0 || !this.canTransmitNow()) {
      if (!this.canTransmitNow()) this.eventQueue.length = 0;
      return;
    }
    this.flushing = true;
    const batchEvents = this.eventQueue.splice(0, maxQueuedEvents);
    const payload: TelemetryEventsBatchPayload = {
      schemaVersion: telemetrySchemaVersion,
      installId: this.persisted.installId,
      appVersion: this.options.appVersion,
      platform: normalizePlatform(process.platform),
      events: batchEvents,
    };
    try {
      await this.postJson('/v1/events', payload, timeoutMs);
    } finally {
      this.flushing = false;
    }
  }

  private async postJson(path: string, body: unknown, timeoutMs: number): Promise<boolean> {
    const url = `${this.options.endpoint.replace(/\/+$/, '')}${path}`;
    try {
      const response = await this.network.fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': `Cecilia/${this.options.appVersion}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        this.logger.debug(`Telemetry POST ${path} returned HTTP ${response.status}`);
        return false;
      }
      return true;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.debug(`Telemetry POST ${path} skipped: ${detail}`);
      return false;
    }
  }

  private persist(): Promise<void> {
    const snapshot = { ...this.persisted };
    this.pendingWrite = this.pendingWrite.then(async () => {
      const dir = dirname(this.options.stateFile);
      const tmpPath = join(dir, `.${basename(this.options.stateFile)}.${randomBytes(6).toString('hex')}.tmp`);
      try {
        await mkdir(dir, { recursive: true });
        await writeFile(tmpPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
        await rename(tmpPath, this.options.stateFile);
      } catch (error) {
        await rm(tmpPath, { force: true }).catch(() => undefined);
        const detail = error instanceof Error ? error.message : String(error);
        this.logger.debug(`Failed to persist telemetry state: ${detail}`);
      }
    });
    return this.pendingWrite;
  }

  private emitState() {
    if (this.disposed || this.listeners.size === 0) return;
    const state = this.getState();
    for (const listener of this.listeners) listener(state);
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const shouldRotateOnExit = this.pendingIdRotation && this.prefs.get().telemetryConsent === 'denied';
    this.cancelIdRotation();
    this.clearHeartbeatInitialTimer();
    if (this.heartbeatPeriodicTimer) {
      clearInterval(this.heartbeatPeriodicTimer);
      this.heartbeatPeriodicTimer = undefined;
    }
    if (this.eventFlushTimer) {
      clearInterval(this.eventFlushTimer);
      this.eventFlushTimer = undefined;
    }
    process.off('uncaughtExceptionMonitor', this.onUncaughtExceptionMonitor);
    process.off('unhandledRejection', this.onUnhandledRejection);
    app.off('render-process-gone', this.onRenderProcessGone);
    app.off('child-process-gone', this.onChildProcessGone);
    this.offPrefs?.();
    this.offPrefs = undefined;
    this.offUpdater?.();
    this.offUpdater = undefined;

    for (const listener of this.listeners) listener(null);
    this.listeners.clear();

    if (shouldRotateOnExit) {
      await this.applyIdRotation().catch(() => undefined);
    } else if (this.eventQueue.length > 0 && this.canTransmitNow()) {
      // Best-effort bounded flush of pending events without stalling app exit.
      await this.flushEvents(shutdownFlushTimeoutMs).catch(() => undefined);
    }
    await this.pendingWrite.catch(() => undefined);
  }
}
