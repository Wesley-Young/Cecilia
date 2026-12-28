import { compareSemVer, parseSemVer } from '@acidify/cecilia-core/model/semver';
import { type Logger, serviceToken } from '@fraqjs/kernel';

import type { AccountBackend } from '#main/plugins/accounts/service.ts';
import type { NetworkService } from '#main/plugins/network/service.ts';
import { isPrereleaseVersion } from '#main/plugins/updater/schema.ts';
import {
  type NoticeChannel,
  type NoticeItem,
  type NoticePlatform,
  type NoticeSeverity,
  type NoticesOptions,
  type NoticesState,
  noticeDismissKey,
  noticesFeedSchema,
} from './schema.ts';

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

const initialFetchDelayMs = 5_000;
const periodicFetchIntervalMs = 60 * 60 * 1000;
const requestTimeoutMs = 8_000;
const maxResponseBytes = 64 * 1024;
const maxDismissedKeys = 200;

const severityWeight: Record<NoticeSeverity, number> = {
  critical: 3,
  warning: 2,
  info: 1,
};

interface PersistedNoticesData {
  etag: string | null;
  fetchedAt: number | null;
  dismissed: string[];
  cached: NoticeItem[];
}

async function loadPersistedData(file: string, logger: Logger): Promise<PersistedNoticesData> {
  try {
    const raw = await readFile(file, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const etag = typeof parsed.etag === 'string' && parsed.etag.length <= 128 ? parsed.etag : null;
    const fetchedAt =
      typeof parsed.fetchedAt === 'number' && Number.isFinite(parsed.fetchedAt) ? parsed.fetchedAt : null;
    const dismissed = Array.isArray(parsed.dismissed)
      ? parsed.dismissed.filter((item): item is string => typeof item === 'string').slice(-maxDismissedKeys)
      : [];
    const cachedResult = Array.isArray(parsed.cached)
      ? noticesFeedSchema.shape.notices.safeParse(parsed.cached)
      : { success: false as const };
    return {
      etag,
      fetchedAt,
      dismissed,
      cached: cachedResult.success ? cachedResult.data : [],
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.debug(`Failed to read notices cache: ${error instanceof Error ? error.message : String(error)}`);
    }
    return {
      etag: null,
      fetchedAt: null,
      dismissed: [],
      cached: [],
    };
  }
}

/**
 * Fetches stateless, read-only public notices from Lawrence (`GET /v1/notices`) using ETag caching, evaluates
 * version/platform/mode targeting locally, and remembers dismissed notices independently of telemetry consent.
 */
export class NoticesService {
  static readonly token = serviceToken<NoticesService>('cecilia/NoticesService');

  private readonly options: NoticesOptions;
  private readonly network: NetworkService;
  private readonly accounts: AccountBackend;
  private readonly logger: Logger;

  private persisted: PersistedNoticesData;
  private readonly listeners = new Set<(state: NoticesState | null) => void>();
  private pendingWrite: Promise<void> = Promise.resolve();
  private initialTimer: NodeJS.Timeout | undefined;
  private periodicTimer: NodeJS.Timeout | undefined;
  private offBackend: (() => void) | undefined;
  private fetching = false;
  private disposed = false;

  constructor(
    options: NoticesOptions,
    persisted: PersistedNoticesData,
    network: NetworkService,
    accounts: AccountBackend,
    logger: Logger,
  ) {
    this.options = options;
    this.persisted = persisted;
    this.network = network;
    this.accounts = accounts;
    this.logger = logger;
  }

  static async create(
    options: NoticesOptions,
    network: NetworkService,
    accounts: AccountBackend,
    logger: Logger,
  ): Promise<NoticesService> {
    const persisted = await loadPersistedData(options.stateFile, logger);
    return new NoticesService(options, persisted, network, accounts, logger);
  }

  start() {
    if (this.disposed) return;

    this.offBackend = this.accounts.onBackendStateChange(() => this.emitState());

    if (this.canFetch()) {
      this.initialTimer = setTimeout(() => {
        this.initialTimer = undefined;
        void this.fetchFeed();
      }, initialFetchDelayMs);
      this.initialTimer.unref();

      this.periodicTimer = setInterval(() => {
        void this.fetchFeed();
      }, periodicFetchIntervalMs);
      this.periodicTimer.unref();
    }
  }

  getState(nowMs = Date.now()): NoticesState {
    const dismissedSet = new Set(this.persisted.dismissed);
    const matched = this.persisted.cached
      .filter((item) => this.matchesClient(item, nowMs, dismissedSet))
      .sort(
        (a, b) =>
          severityWeight[b.severity] - severityWeight[a.severity] ||
          b.startsAt - a.startsAt ||
          a.id.localeCompare(b.id),
      );
    return {
      active: matched[0] ?? null,
      notices: matched,
    };
  }

  onStateChange(listener: (state: NoticesState | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async dismiss(id: string, revision: number): Promise<NoticesState> {
    const key = noticeDismissKey(id, revision);
    if (!this.persisted.dismissed.includes(key)) {
      const nextDismissed = [...this.persisted.dismissed, key].slice(-maxDismissedKeys);
      this.persisted = { ...this.persisted, dismissed: nextDismissed };
      await this.persist();
      this.emitState();
    }
    return this.getState();
  }

  private canFetch(): boolean {
    if (this.options.endpointOverridden) return true;
    return !this.options.mock;
  }

  private currentChannel(): NoticeChannel {
    if (!this.options.packaged) return 'dev';
    return isPrereleaseVersion(this.options.appVersion) ? 'prerelease' : 'stable';
  }

  private matchesClient(item: NoticeItem, nowMs: number, dismissedSet: ReadonlySet<string>): boolean {
    if (item.startsAt > nowMs) return false;
    if (item.expiresAt !== null && item.expiresAt <= nowMs) return false;
    if (item.dismissible && dismissedSet.has(noticeDismissKey(item.id, item.revision))) return false;

    const target = item.target;
    if (!target) return true;

    if (target.platforms && target.platforms.length > 0) {
      if (!target.platforms.includes(process.platform as NoticePlatform)) return false;
    }

    if (target.channels && target.channels.length > 0) {
      if (!target.channels.includes(this.currentChannel())) return false;
    }

    if (target.backendModes && target.backendModes.length > 0) {
      const mode = this.accounts.getBackendState().mode;
      if (!target.backendModes.includes(mode)) return false;
    }

    if (target.minVersion || target.beforeVersion) {
      const current = parseSemVer(this.options.appVersion);
      if (!current) return false;
      if (target.minVersion) {
        const min = parseSemVer(target.minVersion);
        if (!min || compareSemVer(current, min) < 0) return false;
      }
      if (target.beforeVersion) {
        const before = parseSemVer(target.beforeVersion);
        if (!before || compareSemVer(current, before) >= 0) return false;
      }
    }

    return true;
  }

  private async fetchFeed(): Promise<void> {
    if (this.fetching || this.disposed || !this.canFetch()) return;
    this.fetching = true;

    const url = `${this.options.endpoint.replace(/\/+$/, '')}/v1/notices`;
    const headers: Record<string, string> = {
      accept: 'application/json',
      'user-agent': `Cecilia/${this.options.appVersion}`,
    };
    if (this.persisted.etag) {
      headers['if-none-match'] = this.persisted.etag;
    }

    try {
      const response = await this.network.fetch(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
      if (this.disposed) return;

      if (response.status === 304) {
        this.persisted = { ...this.persisted, fetchedAt: Date.now() };
        await this.persist();
        return;
      }

      if (!response.ok) {
        this.logger.debug(`Notices GET /v1/notices returned HTTP ${response.status}`);
        return;
      }

      const text = await response.text();
      if (Buffer.byteLength(text, 'utf8') > maxResponseBytes) {
        this.logger.debug('Notices response exceeded maximum allowed size');
        return;
      }

      const raw: unknown = JSON.parse(text);
      const parsed = noticesFeedSchema.safeParse(raw);
      if (!parsed.success) {
        this.logger.debug('Notices response failed schema validation');
        return;
      }

      const etag = response.headers.get('etag')?.trim() || null;
      const activeKeys = new Set(parsed.data.notices.map((item) => noticeDismissKey(item.id, item.revision)));
      // Keep only dismissed keys still referenced by the live feed so notices.json stays small.
      const prunedDismissed = this.persisted.dismissed.filter((key) => activeKeys.has(key));

      this.persisted = {
        etag,
        fetchedAt: Date.now(),
        dismissed: prunedDismissed,
        cached: parsed.data.notices,
      };
      await this.persist();
      this.emitState();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.debug(`Notices fetch skipped: ${detail}`);
    } finally {
      this.fetching = false;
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
        this.logger.debug(`Failed to persist notices state: ${detail}`);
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
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = undefined;
    }
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = undefined;
    }
    this.offBackend?.();
    this.offBackend = undefined;
    for (const listener of this.listeners) listener(null);
    this.listeners.clear();
    await this.pendingWrite.catch(() => undefined);
  }
}
