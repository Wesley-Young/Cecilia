import { type Logger, serviceToken } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { AppError, type AppErrorKind } from '#core/errors.ts';
import {
  bundledExtensionIds,
  defaultCustomImageSummary,
  type ExtensionEvent,
  type ExtensionManifest,
  type ExtensionPermission,
  type ExtensionSnapshot,
  type ExtensionStatus,
  type ExtensionsState,
  extensionMethodPattern,
  type LegacyToolboxMigrationInput,
} from '#core/model/extension.ts';
import { maxImageSummaryLength } from '#core/model/segment.ts';
import type { NetworkService } from '#main/plugins/network/service.ts';
import type { SecretStore } from '#main/plugins/secrets/service.ts';
import {
  type Disposable,
  DisposableBag,
  type ExtensionCacheCategory,
  type MainExtensionContext,
  type MainExtensionDefinition,
  type MainExtensionRpcHandler,
} from './types.ts';

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export interface ExtensionHostOptions {
  stateFile: string;
  dataDir: string;
  cacheDir: string;
  secretsDir: string;
  legacyPreviewCacheFiles: readonly string[];
  userAgent: string;
  noPlugins: boolean;
  bundled: readonly MainExtensionDefinition[];
}

interface PersistedHostState {
  migratedLegacyToolbox?: boolean;
  enabled: Record<string, boolean>;
}

interface RegisteredCacheCleaner {
  id: string;
  category: ExtensionCacheCategory;
  cleaner: () => Promise<void>;
  getPaths: () => readonly string[];
}

interface ExtensionRecord {
  definition: MainExtensionDefinition;
  enabled: boolean;
  status: ExtensionStatus;
  error?: string;
  config: Record<string, unknown>;
  bag?: DisposableBag;
  rpcHandlers: Map<string, MainExtensionRpcHandler>;
  configListeners: Set<(config: Record<string, unknown>) => void>;
  eventListeners: Set<(event: ExtensionEvent | null) => void>;
}

const errorCodeMap: Record<AppErrorKind, TRPCError['code']> = {
  bad_request: 'BAD_REQUEST',
  not_found: 'NOT_FOUND',
  conflict: 'CONFLICT',
  precondition_failed: 'PRECONDITION_FAILED',
  bad_gateway: 'BAD_GATEWAY',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function readJsonFile(file: string, logger: Logger): Promise<Record<string, unknown> | null> {
  try {
    const raw = await readFile(file, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn(`Failed to read JSON file ${file}`, error);
    }
    return null;
  }
}

async function loadHostState(file: string, logger: Logger): Promise<PersistedHostState> {
  const parsed = await readJsonFile(file, logger);
  const enabled: Record<string, boolean> = {};
  if (parsed && isRecord(parsed.enabled)) {
    for (const [key, value] of Object.entries(parsed.enabled)) {
      if (typeof value === 'boolean') enabled[key] = value;
    }
  }
  return {
    ...(parsed?.migratedLegacyToolbox === true ? { migratedLegacyToolbox: true } : {}),
    enabled,
  };
}

function toTRPCError(error: unknown): TRPCError {
  if (error instanceof TRPCError) return error;
  if (error instanceof AppError) {
    return new TRPCError({ code: errorCodeMap[error.kind], message: error.message, cause: error });
  }
  if (error instanceof z.ZodError) {
    return new TRPCError({
      code: 'BAD_REQUEST',
      message: error.issues[0]?.message ?? '参数无效',
      cause: error,
    });
  }
  return new TRPCError({
    code: 'INTERNAL_SERVER_ERROR',
    message: error instanceof Error ? error.message : '操作失败，请稍后重试',
    cause: error,
  });
}

function hasPermission(manifest: ExtensionManifest, permission: ExtensionPermission): boolean {
  return manifest.permissions.includes(permission);
}

function assertPermission(manifest: ExtensionManifest, permission: ExtensionPermission) {
  if (!hasPermission(manifest, permission)) {
    throw new AppError('precondition_failed', `插件 ${manifest.id} 未声明 ${permission} 权限`);
  }
}

/**
 * Main-process host for bundled and future external Cecilia extensions: owns enablement, persisted per-extension
 * config, isolated capabilities (network, secrets, cache, RPC), lifecycle isolation, and safe mode (`--no-plugins`).
 */
export class ExtensionHostService {
  static readonly token = serviceToken<ExtensionHostService>('cecilia/ExtensionHostService');

  private readonly options: ExtensionHostOptions;
  private readonly network: NetworkService;
  private readonly secrets: SecretStore;
  private readonly logger: Logger;
  private readonly records = new Map<string, ExtensionRecord>();
  private readonly cacheCleaners = new Set<RegisteredCacheCleaner>();
  private readonly stateListeners = new Set<(state: ExtensionsState | null) => void>();
  private persistedState: PersistedHostState;
  private safeMode: boolean;
  private writeQueue: Promise<void> = Promise.resolve();
  private transitionQueue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(
    options: ExtensionHostOptions,
    network: NetworkService,
    secrets: SecretStore,
    logger: Logger,
    persistedState: PersistedHostState,
    initialConfigs: Map<string, Record<string, unknown>>,
  ) {
    this.options = options;
    this.network = network;
    this.secrets = secrets;
    this.logger = logger;
    this.persistedState = persistedState;
    this.safeMode = options.noPlugins;

    for (const definition of options.bundled) {
      const { manifest } = definition;
      const savedEnabled = persistedState.enabled[manifest.id];
      const baseEnabled = manifest.essential || !manifest.toggleable ? true : (savedEnabled ?? manifest.defaultEnabled);
      const enabled = this.safeMode && !manifest.essential ? false : baseEnabled;
      const savedConfig = initialConfigs.get(manifest.id) ?? {};
      const config = { ...(definition.defaultConfig ?? {}), ...savedConfig };
      this.records.set(manifest.id, {
        definition,
        enabled,
        status: 'inactive',
        config,
        rpcHandlers: new Map(),
        configListeners: new Set(),
        eventListeners: new Set(),
      });
    }
  }

  static async create(
    options: ExtensionHostOptions,
    network: NetworkService,
    secrets: SecretStore,
    logger: Logger,
  ): Promise<ExtensionHostService> {
    const persistedState = await loadHostState(options.stateFile, logger);
    const initialConfigs = new Map<string, Record<string, unknown>>();
    await Promise.all(
      options.bundled.map(async (definition) => {
        const configFile = join(options.dataDir, definition.manifest.id, 'config.json');
        const loaded = await readJsonFile(configFile, logger);
        if (loaded) initialConfigs.set(definition.manifest.id, loaded);
      }),
    );
    return new ExtensionHostService(options, network, secrets, logger, persistedState, initialConfigs);
  }

  /** Activates all enabled extensions in registration order, isolating startup failures per extension. */
  async start(): Promise<void> {
    for (const record of this.records.values()) {
      if (record.enabled) {
        await this.activateRecord(record);
      }
    }
    this.emitState();
  }

  getState(): ExtensionsState {
    const items: ExtensionSnapshot[] = [];
    for (const record of this.records.values()) {
      items.push({
        manifest: record.definition.manifest,
        enabled: record.enabled,
        status: record.status,
        ...(record.error !== undefined ? { error: record.error } : {}),
        config: { ...record.config },
      });
    }
    return { safeMode: this.safeMode, items };
  }

  onStateChange(listener: (state: ExtensionsState | null) => void): Disposable {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  setEnabled(id: string, enabled: boolean): Promise<ExtensionsState> {
    return this.enqueueTransition(async () => {
      const record = this.records.get(id);
      if (!record) throw new TRPCError({ code: 'NOT_FOUND', message: '未找到指定插件' });
      if (record.definition.manifest.essential || !record.definition.manifest.toggleable) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: '该基础内置插件不支持停用' });
      }
      if (record.enabled === enabled && (enabled ? record.status === 'active' : record.status === 'inactive')) {
        return this.getState();
      }
      record.enabled = enabled;
      if (enabled && this.safeMode) {
        this.safeMode = false;
      }
      this.persistedState = {
        ...this.persistedState,
        enabled: { ...this.persistedState.enabled, [id]: enabled },
      };
      await this.persistHostState();
      if (enabled) {
        await this.activateRecord(record);
      } else {
        await this.deactivateRecord(record);
      }
      this.emitState();
      return this.getState();
    });
  }

  updateConfig(id: string, patch: Record<string, unknown>): Promise<ExtensionsState> {
    return this.enqueueTransition(async () => {
      const record = this.records.get(id);
      if (!record) throw new TRPCError({ code: 'NOT_FOUND', message: '未找到指定插件' });
      const next = { ...record.config, ...patch };
      record.config = next;
      await this.persistExtensionConfig(id, next);
      for (const listener of record.configListeners) {
        try {
          listener({ ...next });
        } catch (error) {
          this.logger.warn(`Extension ${id} config listener threw`, error);
        }
      }
      this.emitState();
      return this.getState();
    });
  }

  /** Dispatches a renderer-to-main RPC call scoped to an active extension. */
  async invoke(id: string, method: string, payload: unknown, signal?: AbortSignal): Promise<unknown> {
    const record = this.records.get(id);
    if (!record) throw new TRPCError({ code: 'NOT_FOUND', message: '未找到指定插件' });
    if (!record.enabled || record.status !== 'active') {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: '插件未启用' });
    }
    const handler = record.rpcHandlers.get(method);
    if (!handler) {
      throw new TRPCError({ code: 'NOT_FOUND', message: `插件 ${id} 未提供方法 ${method}` });
    }
    const effectiveSignal = signal ?? new AbortController().signal;
    try {
      return await handler(payload, effectiveSignal);
    } catch (error) {
      throw toTRPCError(error);
    }
  }

  onPluginEvent(id: string, listener: (event: ExtensionEvent | null) => void): Disposable {
    const record = this.records.get(id);
    if (!record) {
      queueMicrotask(() => listener(null));
      return () => {};
    }
    record.eventListeners.add(listener);
    return () => {
      record.eventListeners.delete(listener);
    };
  }

  /**
   * One-time migration from legacy renderer localStorage Toolbox settings into persisted main-process extension state.
   * Existing user decisions already stored in `data/extensions.json` take precedence.
   */
  migrateLegacyToolbox(input: LegacyToolboxMigrationInput): Promise<ExtensionsState> {
    return this.enqueueTransition(async () => {
      if (this.persistedState.migratedLegacyToolbox) return this.getState();

      const nextEnabled = { ...this.persistedState.enabled };
      const applyEnabled = (id: string, value: boolean | undefined) => {
        if (typeof value !== 'boolean') return;
        if (Object.hasOwn(nextEnabled, id)) return;
        nextEnabled[id] = value;
      };
      applyEnabled(bundledExtensionIds.githubPreview, input.enabled?.['github-preview']);
      applyEnabled(bundledExtensionIds.autoPangu, input.enabled?.['auto-pangu']);
      applyEnabled(bundledExtensionIds.imageSummary, input.enabled?.['image-summary']);

      const configUpdates: Array<{ id: string; patch: Record<string, unknown> }> = [];
      if (input.githubPreview?.enhanced !== undefined) {
        configUpdates.push({
          id: bundledExtensionIds.githubPreview,
          patch: { enhanced: Boolean(input.githubPreview.enhanced) },
        });
      }
      if (input.autoPangu) {
        const patch: Record<string, unknown> = {};
        if (typeof input.autoPangu.outgoing === 'boolean') patch.outgoing = input.autoPangu.outgoing;
        if (typeof input.autoPangu.incoming === 'boolean') patch.incoming = input.autoPangu.incoming;
        if (Object.keys(patch).length > 0) configUpdates.push({ id: bundledExtensionIds.autoPangu, patch });
      }
      if (typeof input.imageSummary?.summary === 'string') {
        const trimmed = input.imageSummary.summary.trim().slice(0, maxImageSummaryLength);
        configUpdates.push({
          id: bundledExtensionIds.imageSummary,
          patch: { summary: trimmed || defaultCustomImageSummary },
        });
      }

      this.persistedState = { migratedLegacyToolbox: true, enabled: nextEnabled };
      await this.persistHostState();

      for (const { id, patch } of configUpdates) {
        const record = this.records.get(id);
        if (!record) continue;
        record.config = { ...record.config, ...patch };
        await this.persistExtensionConfig(id, record.config);
      }

      if (!this.safeMode) {
        for (const [id, enabled] of Object.entries(nextEnabled)) {
          const record = this.records.get(id);
          if (!record?.definition.manifest.toggleable) continue;
          if (record.enabled === enabled) continue;
          record.enabled = enabled;
          if (enabled) await this.activateRecord(record);
          else await this.deactivateRecord(record);
        }
      }

      this.emitState();
      return this.getState();
    });
  }

  /** Returns disk file paths belonging to extension preview caches (plus any leftover legacy preview cache files). */
  getPreviewCachePaths(): string[] {
    const paths = new Set<string>(this.options.legacyPreviewCacheFiles);
    for (const cleaner of this.cacheCleaners) {
      if (cleaner.category !== 'previews') continue;
      for (const file of cleaner.getPaths()) paths.add(file);
    }
    // Also include standard preview cache files of inactive preview-capable bundled extensions.
    for (const record of this.records.values()) {
      if (hasPermission(record.definition.manifest, 'cache')) {
        paths.add(join(this.options.cacheDir, record.definition.manifest.id, 'previews.json'));
      }
    }
    return [...paths];
  }

  /** Clears all extension preview caches (active in-memory + disk files, including legacy preview files). */
  async clearPreviewCaches(): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const cleaner of this.cacheCleaners) {
      if (cleaner.category !== 'previews') continue;
      tasks.push(
        cleaner.cleaner().catch((error: unknown) => {
          this.logger.warn(`Failed to clear preview cache for extension ${cleaner.id}`, error);
        }),
      );
    }
    for (const legacyFile of this.options.legacyPreviewCacheFiles) {
      tasks.push(rm(legacyFile, { force: true }).catch(() => undefined));
    }
    for (const record of this.records.values()) {
      if (record.status !== 'active' && hasPermission(record.definition.manifest, 'cache')) {
        tasks.push(
          rm(join(this.options.cacheDir, record.definition.manifest.id, 'previews.json'), { force: true }).catch(
            () => undefined,
          ),
        );
      }
    }
    await Promise.all(tasks);
  }

  private async activateRecord(record: ExtensionRecord): Promise<void> {
    if (this.disposed) return;
    if (record.status === 'active') return;
    const { definition } = record;
    const { manifest } = definition;
    const bag = new DisposableBag();
    record.bag = bag;
    record.error = undefined;

    if (!definition.activate) {
      record.status = 'active';
      return;
    }

    const ctx = this.createContext(record, bag);
    try {
      await definition.activate(ctx);
      record.status = 'active';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Extension ${manifest.id} failed to activate`, error);
      record.status = 'error';
      record.error = message;
      bag.dispose();
      record.bag = undefined;
      record.rpcHandlers.clear();
    }
  }

  private async deactivateRecord(record: ExtensionRecord): Promise<void> {
    const { definition } = record;
    try {
      await definition.deactivate?.();
    } catch (error) {
      this.logger.warn(`Extension ${definition.manifest.id} failed during deactivate`, error);
    }
    record.bag?.dispose();
    record.bag = undefined;
    record.rpcHandlers.clear();
    record.status = 'inactive';
    record.error = undefined;
  }

  private createContext(record: ExtensionRecord, bag: DisposableBag): MainExtensionContext {
    const { manifest } = record.definition;
    const id = manifest.id;
    const extCacheDir = join(this.options.cacheDir, id);
    const extSecrets = this.secrets.forDir(join(this.options.secretsDir, 'plugins', id));

    return {
      id,
      manifest,
      logger: this.logger,
      userAgent: this.options.userAgent,
      subscriptions: bag,
      rpc: {
        handle: (method, handler) => {
          if (!extensionMethodPattern.test(method)) {
            throw new Error(`Invalid extension RPC method name: ${method}`);
          }
          record.rpcHandlers.set(method, handler as MainExtensionRpcHandler);
          return bag.add(() => {
            if (record.rpcHandlers.get(method) === handler) {
              record.rpcHandlers.delete(method);
            }
          });
        },
        emit: (event, payload) => {
          const message: ExtensionEvent = payload === undefined ? { event } : { event, payload };
          for (const listener of record.eventListeners) listener(message);
        },
      },
      config: {
        get: <T extends Record<string, unknown>>() => ({ ...record.config }) as T,
        update: async (patch) => {
          const next = { ...record.config, ...patch };
          record.config = next;
          await this.persistExtensionConfig(id, next);
          for (const listener of record.configListeners) {
            try {
              listener({ ...next });
            } catch (error) {
              this.logger.warn(`Extension ${id} config listener threw`, error);
            }
          }
          this.emitState();
          return { ...next };
        },
        onChange: (listener) => {
          record.configListeners.add(listener);
          return bag.add(() => {
            record.configListeners.delete(listener);
          });
        },
      },
      net: {
        fetch: (url, init) => {
          assertPermission(manifest, 'network');
          return this.network.fetch(url, init);
        },
      },
      secrets: {
        get: (key) => {
          assertPermission(manifest, 'secrets');
          return extSecrets.get(key);
        },
        set: (key, value) => {
          assertPermission(manifest, 'secrets');
          return extSecrets.set(key, value);
        },
        delete: (key) => {
          assertPermission(manifest, 'secrets');
          return extSecrets.delete(key);
        },
        migrateLegacyKey: async (legacyKey, targetKey) => {
          assertPermission(manifest, 'secrets');
          const existing = await extSecrets.get(targetKey).catch(() => undefined);
          if (existing !== undefined) return;
          const legacy = await this.secrets.get(legacyKey).catch(() => undefined);
          if (legacy === undefined) return;
          await extSecrets.set(targetKey, legacy);
          await this.secrets.delete(legacyKey).catch(() => undefined);
        },
      },
      cache: {
        dir: extCacheDir,
        registerCleaner: (category, cleaner, getPaths) => {
          assertPermission(manifest, 'cache');
          const entry: RegisteredCacheCleaner = { id, category, cleaner, getPaths };
          this.cacheCleaners.add(entry);
          return bag.add(() => {
            this.cacheCleaners.delete(entry);
          });
        },
      },
    };
  }

  private emitState() {
    const snapshot = this.getState();
    for (const listener of this.stateListeners) listener(snapshot);
  }

  private enqueueTransition<T>(task: () => Promise<T>): Promise<T> {
    const next = this.transitionQueue.catch(() => undefined).then(task);
    this.transitionQueue = next;
    return next;
  }

  private persistHostState(): Promise<void> {
    const payload = `${JSON.stringify(this.persistedState, null, 2)}\n`;
    this.writeQueue = this.writeQueue.then(async () => {
      try {
        await mkdir(dirname(this.options.stateFile), { recursive: true });
        await writeFile(this.options.stateFile, payload, 'utf8');
      } catch (error) {
        this.logger.warn('Failed to save extensions state', error);
      }
    });
    return this.writeQueue;
  }

  private persistExtensionConfig(id: string, config: Record<string, unknown>): Promise<void> {
    const file = join(this.options.dataDir, id, 'config.json');
    const payload = `${JSON.stringify(config, null, 2)}\n`;
    this.writeQueue = this.writeQueue.then(async () => {
      try {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, payload, 'utf8');
      } catch (error) {
        this.logger.warn(`Failed to save config for extension ${id}`, error);
      }
    });
    return this.writeQueue;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const activeRecords = [...this.records.values()].reverse();
    for (const record of activeRecords) {
      if (record.status === 'active') {
        await this.deactivateRecord(record);
      }
      for (const listener of record.eventListeners) listener(null);
      record.eventListeners.clear();
    }
    for (const listener of this.stateListeners) listener(null);
    this.stateListeners.clear();
    this.cacheCleaners.clear();
    await this.writeQueue;
  }
}
