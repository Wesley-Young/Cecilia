import { type Logger, serviceToken } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';
import { dialog, shell } from 'electron';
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
  type ExternalPluginInstallPreview,
  extensionMethodPattern,
  type LegacyToolboxMigrationInput,
} from '#core/model/extension.ts';
import { maxImageSummaryLength } from '#core/model/segment.ts';
import type { AccountBackend } from '#main/plugins/accounts/service.ts';
import type { NetworkService } from '#main/plugins/network/service.ts';
import type { SecretStore } from '#main/plugins/secrets/service.ts';
import {
  copyExternalPluginDir,
  type DiscoveredExternalExtension,
  discoverExternalExtensions,
  extractExternalPluginZip,
  extractExternalPluginZipBytes,
  loadExternalExtensionManifest,
  loadExternalMainModule,
} from './external.ts';
import {
  type BeforeNotifyHook,
  type BeforeNotifyInput,
  type BundledMainExtensionContext,
  type BundledMainExtensionDefinition,
  type Disposable,
  DisposableBag,
  type ExtensionCacheCategory,
  type ExtensionMenuItemInput,
  type MainExtensionContext,
  type MainExtensionRpcHandler,
} from './types.ts';

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';

export interface ExtensionHostOptions {
  stateFile: string;
  crashGuardFile: string;
  pluginsDir: string;
  dataDir: string;
  cacheDir: string;
  secretsDir: string;
  legacyPreviewCacheFiles: readonly string[];
  userAgent: string;
  noPlugins: boolean;
  bundled: readonly BundledMainExtensionDefinition[];
}

export interface RegisteredExtensionMenuItem {
  key: string;
  extensionId: string;
  label: string;
  click: () => void;
}

export interface PrepareExternalInstallResult {
  cancelled: boolean;
  preview?: ExternalPluginInstallPreview;
}

export interface ConfirmExternalInstallResult {
  installedId: string;
  state: ExtensionsState;
}

type PendingExternalInstall =
  | {
      kind: 'staged-zip';
      stagingDir: string;
      validated: DiscoveredExternalExtension;
    }
  | {
      kind: 'folder';
      sourceDir: string;
      validated: DiscoveredExternalExtension;
    };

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
  definition: BundledMainExtensionDefinition;
  externalDir?: string;
  externalMainPath?: string;
  loadedDeactivate?: () => void | Promise<void>;
  enabled: boolean;
  status: ExtensionStatus;
  error?: string;
  config: Record<string, unknown>;
  bag?: DisposableBag;
  rpcHandlers: Map<string, MainExtensionRpcHandler>;
  configListeners: Set<(config: Record<string, unknown>) => void>;
  eventListeners: Set<(event: ExtensionEvent | null) => void>;
}

interface RegisteredNotifyHook {
  extensionId: string;
  hook: BeforeNotifyHook;
}

interface RegisteredCssEntry {
  extensionId: string;
  css: string;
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
  private readonly accounts: AccountBackend;
  private readonly logger: Logger;
  private readonly reservedBundledIds: ReadonlySet<string>;
  private readonly records = new Map<string, ExtensionRecord>();
  private readonly cacheCleaners = new Set<RegisteredCacheCleaner>();
  private readonly stateListeners = new Set<(state: ExtensionsState | null) => void>();
  private readonly notifyHooks: RegisteredNotifyHook[] = [];
  private readonly appMenuItems: RegisteredExtensionMenuItem[] = [];
  private readonly appMenuListeners = new Set<() => void>();
  private readonly trayMenuItems: RegisteredExtensionMenuItem[] = [];
  private readonly trayMenuListeners = new Set<() => void>();
  private readonly cssEntries: RegisteredCssEntry[] = [];
  private readonly cssListeners = new Set<() => void>();
  private readonly pendingInstalls = new Map<string, PendingExternalInstall>();
  private persistedState: PersistedHostState;
  private safeMode: boolean;
  private externalRevision = 1;
  private writeQueue: Promise<void> = Promise.resolve();
  private transitionQueue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(
    options: ExtensionHostOptions,
    network: NetworkService,
    secrets: SecretStore,
    accounts: AccountBackend,
    logger: Logger,
    persistedState: PersistedHostState,
    initialConfigs: Map<string, Record<string, unknown>>,
    discoveredExternal: readonly DiscoveredExternalExtension[],
    crashedPluginId: string | undefined,
  ) {
    this.options = options;
    this.network = network;
    this.secrets = secrets;
    this.accounts = accounts;
    this.logger = logger;
    this.reservedBundledIds = new Set(options.bundled.map((def) => def.manifest.id));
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

    for (const ext of discoveredExternal) {
      this.registerDiscoveredExternal(ext, initialConfigs.get(ext.manifest.id), crashedPluginId);
    }
  }

  static async create(
    options: ExtensionHostOptions,
    network: NetworkService,
    secrets: SecretStore,
    accounts: AccountBackend,
    logger: Logger,
  ): Promise<ExtensionHostService> {
    let persistedState = await loadHostState(options.stateFile, logger);
    const guard = await readJsonFile(options.crashGuardFile, logger);
    const crashedPluginId = typeof guard?.activating === 'string' ? guard.activating : undefined;
    if (crashedPluginId) {
      logger.warn(`External plugin ${crashedPluginId} crashed during previous startup; auto-disabling`);
      persistedState = {
        ...persistedState,
        enabled: { ...persistedState.enabled, [crashedPluginId]: false },
      };
      await rm(options.crashGuardFile, { force: true }).catch(() => undefined);
    }

    const reservedBundledIds = new Set(options.bundled.map((def) => def.manifest.id));
    const discoveredExternal = await discoverExternalExtensions(options.pluginsDir, reservedBundledIds, 1, logger);

    const allIds = [
      ...options.bundled.map((def) => def.manifest.id),
      ...discoveredExternal.map((ext) => ext.manifest.id),
    ];
    const initialConfigs = new Map<string, Record<string, unknown>>();
    await Promise.all(
      allIds.map(async (id) => {
        const configFile = join(options.dataDir, id, 'config.json');
        const loaded = await readJsonFile(configFile, logger);
        if (loaded) initialConfigs.set(id, loaded);
      }),
    );

    const host = new ExtensionHostService(
      options,
      network,
      secrets,
      accounts,
      logger,
      persistedState,
      initialConfigs,
      discoveredExternal,
      crashedPluginId,
    );
    if (crashedPluginId) {
      await host.persistHostState();
    }
    return host;
  }

  private registerDiscoveredExternal(
    ext: DiscoveredExternalExtension,
    savedConfig: Record<string, unknown> | undefined,
    crashedPluginId?: string,
  ) {
    const { manifest } = ext;
    const crashed = crashedPluginId === manifest.id;
    const savedEnabled = this.persistedState.enabled[manifest.id];
    const baseEnabled = crashed ? false : (savedEnabled ?? manifest.defaultEnabled);
    const enabled = this.safeMode ? false : baseEnabled;
    const config = { ...(ext.defaultConfig ?? {}), ...(savedConfig ?? {}) };
    this.records.set(manifest.id, {
      definition: {
        manifest,
        ...(ext.defaultConfig ? { defaultConfig: ext.defaultConfig } : {}),
      },
      externalDir: ext.dir,
      ...(ext.mainPath ? { externalMainPath: ext.mainPath } : {}),
      enabled,
      status: crashed ? 'error' : 'inactive',
      ...(crashed ? { error: '上次启动该插件时应用异常退出，已自动停用' } : {}),
      config,
      rpcHandlers: new Map(),
      configListeners: new Set(),
      eventListeners: new Set(),
    });
  }

  /** Returns the verified host directory for a registered external plugin, or undefined if unknown. */
  getExternalDir(id: string): string | undefined {
    return this.records.get(id)?.externalDir;
  }

  /** Runs registered `notifications.onBeforeNotify` hooks in order; returns null when cancelled. */
  async runBeforeNotify(input: BeforeNotifyInput): Promise<{ title: string; body: string; silent: boolean } | null> {
    let title = input.title;
    let body = input.body;
    let silent = input.silent;
    for (const entry of [...this.notifyHooks]) {
      try {
        const result = await entry.hook({ ...input, title, body, silent });
        if (!result) continue;
        if (result.cancel) return null;
        if (typeof result.title === 'string') title = result.title;
        if (typeof result.body === 'string') body = result.body;
        if (typeof result.silent === 'boolean') silent = result.silent;
      } catch (error) {
        this.logger.warn(`Extension ${entry.extensionId} beforeNotify hook threw`, error);
      }
    }
    return { title, body, silent };
  }

  getAppMenuItems(): readonly RegisteredExtensionMenuItem[] {
    return this.appMenuItems;
  }

  onAppMenuChange(listener: () => void): Disposable {
    this.appMenuListeners.add(listener);
    return () => {
      this.appMenuListeners.delete(listener);
    };
  }

  getTrayMenuItems(): readonly RegisteredExtensionMenuItem[] {
    return this.trayMenuItems;
  }

  onTrayMenuChange(listener: () => void): Disposable {
    this.trayMenuListeners.add(listener);
    return () => {
      this.trayMenuListeners.delete(listener);
    };
  }

  getActiveExtensionCss(): string {
    if (this.cssEntries.length === 0) return '';
    return this.cssEntries.map((entry) => entry.css).join('\n');
  }

  onExtensionCssChange(listener: () => void): Disposable {
    this.cssListeners.add(listener);
    return () => {
      this.cssListeners.delete(listener);
    };
  }

  private notifyAppMenu() {
    for (const listener of this.appMenuListeners) listener();
  }

  private notifyTrayMenu() {
    for (const listener of this.trayMenuListeners) listener();
  }

  private notifyCss() {
    for (const listener of this.cssListeners) listener();
  }

  /** Rescans `<dataDir>/plugins/`, reloading changed or newly added external plugins in place. */
  reloadExternal(): Promise<ExtensionsState> {
    return this.enqueueTransition(async () => this.reloadExternalInner());
  }

  private async reloadExternalInner(): Promise<ExtensionsState> {
    this.externalRevision += 1;
    const revision = this.externalRevision;

    // Deactivate and detach all currently registered external records before rescanning.
    for (const [id, record] of [...this.records.entries()]) {
      if (record.definition.manifest.source !== 'external') continue;
      if (record.status === 'active') {
        await this.deactivateRecord(record);
      }
      this.records.delete(id);
    }

    const discovered = await discoverExternalExtensions(
      this.options.pluginsDir,
      this.reservedBundledIds,
      revision,
      this.logger,
    );

    const configs = new Map<string, Record<string, unknown>>();
    await Promise.all(
      discovered.map(async (ext) => {
        const loaded = await readJsonFile(join(this.options.dataDir, ext.manifest.id, 'config.json'), this.logger);
        if (loaded) configs.set(ext.manifest.id, loaded);
      }),
    );

    for (const ext of discovered) {
      this.registerDiscoveredExternal(ext, configs.get(ext.manifest.id));
    }

    for (const record of this.records.values()) {
      if (record.definition.manifest.source === 'external' && record.enabled) {
        await this.activateRecord(record);
      }
    }

    this.emitState();
    return this.getState();
  }

  /** Opens `<dataDir>/plugins/` in the OS file manager, creating it if needed. */
  async openPluginsFolder(): Promise<void> {
    await mkdir(this.options.pluginsDir, { recursive: true });
    const openError = await shell.openPath(this.options.pluginsDir);
    if (openError) {
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: `无法打开插件目录：${openError}` });
    }
  }

  private buildInstallPreview(token: string, validated: DiscoveredExternalExtension): ExternalPluginInstallPreview {
    const existing = this.records.get(validated.manifest.id);
    const replacingVersion =
      existing?.definition.manifest.source === 'external' ? existing.definition.manifest.version : undefined;
    return {
      token,
      manifest: validated.manifest,
      hasMainEntry: validated.mainPath !== undefined,
      hasRendererEntry: validated.manifest.rendererEntry !== undefined || validated.manifest.stylesEntry !== undefined,
      ...(replacingVersion !== undefined ? { replacingVersion } : {}),
    };
  }

  private async cleanupPendingInstall(token: string) {
    const pending = this.pendingInstalls.get(token);
    if (!pending) return;
    this.pendingInstalls.delete(token);
    if (pending.kind === 'staged-zip') {
      await rm(pending.stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async cleanupAllPendingInstalls() {
    for (const token of [...this.pendingInstalls.keys()]) {
      await this.cleanupPendingInstall(token);
    }
  }

  private async stageZipAndBuildPreview(
    extractor: (stagingDir: string) => Promise<void>,
  ): Promise<ExternalPluginInstallPreview> {
    await this.cleanupAllPendingInstalls();
    await mkdir(this.options.pluginsDir, { recursive: true });
    const pluginsRoot = await realpath(this.options.pluginsDir);
    const token = randomBytes(16).toString('hex');
    const stagingDir = join(pluginsRoot, `.staging-${token.slice(0, 16)}`);

    try {
      await extractor(stagingDir);
      const validated = await loadExternalExtensionManifest(
        stagingDir,
        this.reservedBundledIds,
        this.externalRevision + 1,
      );
      this.pendingInstalls.set(token, { kind: 'staged-zip', stagingDir, validated });
      return this.buildInstallPreview(token, validated);
    } catch (error) {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      throw toTRPCError(error);
    }
  }

  /** Opens a file picker for a `.zip` archive, extracts & validates `manifest.json`, and returns a pre-install preview. */
  prepareInstallFromZip(): Promise<PrepareExternalInstallResult> {
    return this.enqueueTransition(async () => {
      const picked = await dialog.showOpenDialog({
        title: '选择插件 ZIP 压缩包',
        buttonLabel: '下一步',
        properties: ['openFile'],
        filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
      });
      const selectedZip = picked.filePaths[0];
      if (picked.canceled || !selectedZip) {
        return { cancelled: true };
      }
      const preview = await this.stageZipAndBuildPreview((stagingDir) =>
        extractExternalPluginZip(selectedZip, stagingDir),
      );
      return { cancelled: false, preview };
    });
  }

  /** Extracts & validates a dropped `.zip` archive buffer and returns a pre-install preview for user confirmation. */
  prepareInstallFromZipBytes(bytes: Uint8Array): Promise<ExternalPluginInstallPreview> {
    return this.enqueueTransition(async () =>
      this.stageZipAndBuildPreview((stagingDir) => extractExternalPluginZipBytes(bytes, stagingDir)),
    );
  }

  /** Opens a directory picker, validates `manifest.json`, and returns a pre-install preview for user confirmation. */
  prepareInstallFromFolder(): Promise<PrepareExternalInstallResult> {
    return this.enqueueTransition(async () => {
      const picked = await dialog.showOpenDialog({
        title: '选择外部插件目录',
        buttonLabel: '下一步',
        properties: ['openDirectory'],
      });
      const selectedDir = picked.filePaths[0];
      if (picked.canceled || !selectedDir) {
        return { cancelled: true };
      }
      await this.cleanupAllPendingInstalls();
      let validated: DiscoveredExternalExtension;
      try {
        validated = await loadExternalExtensionManifest(
          selectedDir,
          this.reservedBundledIds,
          this.externalRevision + 1,
        );
      } catch (error) {
        throw toTRPCError(error);
      }
      const token = randomBytes(16).toString('hex');
      this.pendingInstalls.set(token, { kind: 'folder', sourceDir: validated.dir, validated });
      return { cancelled: false, preview: this.buildInstallPreview(token, validated) };
    });
  }

  /** Commits a previously staged external plugin after explicit user confirmation. */
  confirmInstall(token: string): Promise<ConfirmExternalInstallResult> {
    return this.enqueueTransition(async () => {
      const pending = this.pendingInstalls.get(token);
      if (!pending) {
        throw new TRPCError({ code: 'NOT_FOUND', message: '安装会话已过期，请重新选择插件' });
      }
      this.pendingInstalls.delete(token);

      const id = pending.validated.manifest.id;
      try {
        await mkdir(this.options.pluginsDir, { recursive: true });
        const pluginsRoot = await realpath(this.options.pluginsDir);
        const targetDir = join(pluginsRoot, id);

        const existing = this.records.get(id);
        if (existing?.status === 'active') {
          await this.deactivateRecord(existing);
        }

        if (pending.kind === 'staged-zip') {
          await rm(targetDir, { recursive: true, force: true });
          await rename(pending.stagingDir, targetDir);
        } else if (pending.sourceDir !== targetDir) {
          await rm(targetDir, { recursive: true, force: true });
          await copyExternalPluginDir(pending.sourceDir, targetDir);
        }

        this.persistedState = {
          ...this.persistedState,
          enabled: { ...this.persistedState.enabled, [id]: true },
        };
        if (this.safeMode) this.safeMode = false;
        await this.persistHostState();

        const state = await this.reloadExternalInner();
        return { installedId: id, state };
      } catch (error) {
        if (pending.kind === 'staged-zip') {
          await rm(pending.stagingDir, { recursive: true, force: true }).catch(() => undefined);
        }
        throw toTRPCError(error);
      }
    });
  }

  /** Cancels a pending external plugin install and deletes any temporary staging directory. */
  cancelInstall(token: string): Promise<void> {
    return this.enqueueTransition(async () => {
      await this.cleanupPendingInstall(token);
    });
  }

  /** Deactivates and removes an installed external plugin directory from `<dataDir>/plugins/`. */
  uninstall(id: string): Promise<ExtensionsState> {
    return this.enqueueTransition(async () => {
      const record = this.records.get(id);
      if (!record) throw new TRPCError({ code: 'NOT_FOUND', message: '未找到指定插件' });
      if (record.definition.manifest.source !== 'external' || !record.externalDir) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: '内置插件不支持卸载' });
      }
      if (record.status === 'active') {
        await this.deactivateRecord(record);
      }
      const pluginsRoot = await realpath(this.options.pluginsDir).catch(() => this.options.pluginsDir);
      const targetDir = record.externalDir;
      if (targetDir.startsWith(pluginsRoot + sep)) {
        await rm(targetDir, { recursive: true, force: true });
      }
      this.records.delete(id);
      const nextEnabled = { ...this.persistedState.enabled };
      delete nextEnabled[id];
      this.persistedState = { ...this.persistedState, enabled: nextEnabled };
      await this.persistHostState();
      this.emitState();
      return this.getState();
    });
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

  private async writeCrashGuard(id: string | null) {
    if (id === null) {
      await rm(this.options.crashGuardFile, { force: true }).catch(() => undefined);
      return;
    }
    try {
      await mkdir(dirname(this.options.crashGuardFile), { recursive: true });
      await writeFile(this.options.crashGuardFile, `${JSON.stringify({ activating: id })}\n`, 'utf8');
    } catch {
      // Best-effort crash guard.
    }
  }

  private async activateRecord(record: ExtensionRecord): Promise<void> {
    if (this.disposed) return;
    if (record.status === 'active') return;
    const { definition } = record;
    const { manifest } = definition;
    const bag = new DisposableBag();
    record.bag = bag;
    record.error = undefined;
    record.loadedDeactivate = undefined;

    const isExternalMain = manifest.source === 'external' && record.externalMainPath !== undefined;
    const bundledActivateFn = isExternalMain ? undefined : definition.activate;

    if (!bundledActivateFn && !isExternalMain) {
      record.status = 'active';
      return;
    }

    let externalActivateFn: ((ctx: MainExtensionContext) => void | Promise<void>) | undefined;
    if (isExternalMain) {
      await this.writeCrashGuard(manifest.id);
    }
    try {
      if (isExternalMain && record.externalMainPath) {
        const loaded = await loadExternalMainModule(
          record.externalMainPath,
          manifest.revision ?? this.externalRevision,
        );
        externalActivateFn = loaded.activate;
        record.loadedDeactivate = loaded.deactivate;
      }
      if (externalActivateFn) {
        await externalActivateFn(this.createExternalContext(record, bag));
      } else if (bundledActivateFn) {
        await bundledActivateFn(this.createBundledContext(record, bag));
      }
      record.status = 'active';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Extension ${manifest.id} failed to activate`, error);
      record.status = 'error';
      record.error = message;
      bag.dispose();
      record.bag = undefined;
      record.loadedDeactivate = undefined;
      record.rpcHandlers.clear();
    } finally {
      if (isExternalMain) {
        await this.writeCrashGuard(null);
      }
    }
  }

  private async deactivateRecord(record: ExtensionRecord): Promise<void> {
    const { definition } = record;
    const deactivateFn = record.loadedDeactivate ?? definition.deactivate;
    record.loadedDeactivate = undefined;
    try {
      await deactivateFn?.();
    } catch (error) {
      this.logger.warn(`Extension ${definition.manifest.id} failed during deactivate`, error);
    }
    record.bag?.dispose();
    record.bag = undefined;
    record.rpcHandlers.clear();
    record.status = 'inactive';
    record.error = undefined;
  }

  private createExternalContext(record: ExtensionRecord, bag: DisposableBag): MainExtensionContext {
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
      notifications: {
        onBeforeNotify: (hook) => {
          const entry: RegisteredNotifyHook = { extensionId: id, hook };
          this.notifyHooks.push(entry);
          return bag.add(() => {
            const index = this.notifyHooks.indexOf(entry);
            if (index !== -1) this.notifyHooks.splice(index, 1);
          });
        },
      },
      menu: {
        addItem: (item: ExtensionMenuItemInput) => {
          const entry: RegisteredExtensionMenuItem = {
            key: `${id}:${item.id}`,
            extensionId: id,
            label: item.label,
            click: () => {
              void Promise.resolve(item.click()).catch((error: unknown) => {
                this.logger.warn(`Extension ${id} app menu item "${item.id}" failed`, error);
              });
            },
          };
          this.appMenuItems.push(entry);
          this.notifyAppMenu();
          return bag.add(() => {
            const index = this.appMenuItems.indexOf(entry);
            if (index !== -1) {
              this.appMenuItems.splice(index, 1);
              this.notifyAppMenu();
            }
          });
        },
      },
      tray: {
        addMenuItem: (item: ExtensionMenuItemInput) => {
          const entry: RegisteredExtensionMenuItem = {
            key: `${id}:${item.id}`,
            extensionId: id,
            label: item.label,
            click: () => {
              void Promise.resolve(item.click()).catch((error: unknown) => {
                this.logger.warn(`Extension ${id} tray menu item "${item.id}" failed`, error);
              });
            },
          };
          this.trayMenuItems.push(entry);
          this.notifyTrayMenu();
          return bag.add(() => {
            const index = this.trayMenuItems.indexOf(entry);
            if (index !== -1) {
              this.trayMenuItems.splice(index, 1);
              this.notifyTrayMenu();
            }
          });
        },
      },
      window: {
        insertCSS: (css: string) => {
          const entry: RegisteredCssEntry = { extensionId: id, css };
          this.cssEntries.push(entry);
          this.notifyCss();
          return bag.add(() => {
            const index = this.cssEntries.indexOf(entry);
            if (index !== -1) {
              this.cssEntries.splice(index, 1);
              this.notifyCss();
            }
          });
        },
      },
      account: {
        getStatus: () => this.accounts.getStatus(),
        onStatusChange: (listener) => {
          const off = this.accounts.onStatusChange((status) => {
            try {
              listener(status);
            } catch (error) {
              this.logger.warn(`Extension ${id} account status listener threw`, error);
            }
          });
          return bag.add(off);
        },
      },
    };
  }

  private createBundledContext(record: ExtensionRecord, bag: DisposableBag): BundledMainExtensionContext {
    const base = this.createExternalContext(record, bag);
    const { manifest } = record.definition;
    const extSecrets = this.secrets.forDir(join(this.options.secretsDir, 'plugins', manifest.id));
    return {
      ...base,
      secrets: {
        ...base.secrets,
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
    await this.cleanupAllPendingInstalls();
    await this.writeQueue;
  }
}
