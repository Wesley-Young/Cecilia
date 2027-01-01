import { AppError, type AppErrorKind } from '@acidify/cecilia-core/errors';
import type {
  Conversation,
  Friend,
  FriendCategory,
  FriendCategoryMembersResult,
  Group,
  GroupCategoriesState,
  GroupMember,
} from '@acidify/cecilia-core/model/contact';
import {
  type ApplyPluginUpdateResult,
  bundledExtensionIds,
  type ExtensionCacheCategory,
  type ExtensionEvent,
  type ExtensionManifest,
  type ExtensionPermission,
  type ExtensionSnapshot,
  type ExtensionStatus,
  type ExtensionStorageScope,
  type ExtensionsState,
  type ExternalPluginInstallPreview,
  type ExternalPluginUpdateDiff,
  extensionCacheCategories,
  extensionIdPattern,
  extensionMethodPattern,
  type GitHubPluginPreview,
  type PluginUpdatesState,
} from '@acidify/cecilia-core/model/extension';
import type { ChatMessage, ForwardedMessage } from '@acidify/cecilia-core/model/message';
import { samePeer } from '@acidify/cecilia-core/model/peer';
import {
  checkProtocolCommandAllowed,
  clampProtocolTimeoutMs,
  maxProtocolPayloadBytes,
  type ProtocolContextSnapshot,
  type RawSsoPushPacket,
  type RawSsoResponse,
} from '@acidify/cecilia-core/model/protocol';
import { compareSemVer, parseVersionTag } from '@acidify/cecilia-core/model/semver';
import type { MessagePage } from '@acidify/cecilia-model';
import { ProtocolError } from '@acidify/cecilia-plugin-sdk/protocol';
import type { ChatUpdate } from '@acidify/cecilia-rpc/router';
import { type Logger, serviceToken } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';
import { dialog, shell } from 'electron';
import { z } from 'zod';

import type { AccountBackend } from '#main/plugins/accounts/service.ts';
import type { NetworkService } from '#main/plugins/network/service.ts';
import type { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import type { SecretStore } from '#main/plugins/secrets/service.ts';
import {
  cleanupStalePluginTempDirs,
  copyExternalPluginDir,
  type DiscoveredExternalExtension,
  discoverExternalExtensions,
  extractExternalPluginZip,
  extractExternalPluginZipBytes,
  loadExternalExtensionManifest,
  loadExternalMainModule,
} from './external.ts';
import {
  assertValidKvKey,
  maxStorageBytes,
  maxStorageKeys,
  readCacheMap,
  readKvMap,
  writeCacheMap,
  writeKvMap,
} from './kv.ts';
import { type ProtocolMediaReaders, readExtensionMediaTarget } from './media.ts';
import {
  type BeforeNotifyHook,
  type BeforeNotifyInput,
  type BundledMainExtensionContext,
  type BundledMainExtensionDefinition,
  type Disposable,
  DisposableBag,
  type ExtensionAccountSnapshot,
  type ExtensionDomainEventMap,
  type ExtensionDomainEventName,
  type ExtensionMenuItemInput,
  type LocalMessagePeerCount,
  type LocalMessageScanPage,
  type MainExtensionContext,
  type MainExtensionRpcHandler,
  type MediaReadOptions,
  type MediaReadResult,
  type MessageAroundPage,
  type MessageSearchPage,
  type MessageSearchSender,
  type ProtocolIdentityResolver,
  type ProtocolParseContext,
  type ProtocolPushContext,
  type ProtocolPushService,
  type ProtocolServiceContext,
  type ReadableMediaTarget,
  type SearchActiveDatesResult,
  type UserProfile,
} from './types.ts';
import { PluginUpdater, type UpdatablePluginTarget } from './updater.ts';

import { randomBytes } from 'node:crypto';
import { type FSWatcher, watch } from 'node:fs';
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

export interface ExtensionHostOptions {
  stateFile: string;
  crashGuardFile: string;
  updatesFile: string;
  pluginsDir: string;
  dataDir: string;
  profilesDir: string;
  cacheDir: string;
  secretsDir: string;
  appVersion: string;
  userAgent: string;
  mock: boolean;
  noPlugins: boolean;
  bundled: readonly BundledMainExtensionDefinition[];
}

export interface RegisteredExtensionMenuItem {
  key: string;
  extensionId: string;
  type: 'normal' | 'checkbox' | 'separator';
  label?: string;
  enabled?: boolean;
  checked?: boolean;
  accelerator?: string;
  submenu?: readonly RegisteredExtensionMenuItem[];
  click?: () => void;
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
      mode?: 'install' | 'update';
      preserveEnabled?: boolean;
    }
  | {
      kind: 'folder';
      sourceDir: string;
      validated: DiscoveredExternalExtension;
    }
  | {
      kind: 'dev-link';
      sourceDir: string;
      validated: DiscoveredExternalExtension;
    };

interface PersistedHostState {
  enabled: Record<string, boolean>;
  devLinks?: Record<string, string>;
}

interface DevWatcherEntry {
  dir: string;
  watchers: FSWatcher[];
  timer?: ReturnType<typeof setTimeout>;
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
  isDevLink?: boolean;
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
  forbidden: 'FORBIDDEN',
  not_found: 'NOT_FOUND',
  conflict: 'CONFLICT',
  precondition_failed: 'PRECONDITION_FAILED',
  too_many_requests: 'TOO_MANY_REQUESTS',
  bad_gateway: 'BAD_GATEWAY',
};

interface RegisteredProtocolPush {
  readonly cmd: string;
  readonly service: ProtocolPushService<unknown>;
  readonly listener: (payload: unknown, ctx: ProtocolPushContext) => void | Promise<void>;
  readonly identity: ProtocolIdentityResolver;
}

interface PluginPushSubscriptionState {
  readonly entries: Set<RegisteredProtocolPush>;
  commandsKey: string;
  stopCore?: (() => void) | undefined;
}

function toUint8Array(value: unknown, label: string): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new AppError('bad_gateway', `${label}返回了无效的二进制数据`);
}

function mapProtocolRpcError(error: unknown, fallbackMessage: string) {
  if (error instanceof AppError) return error;
  if (error instanceof TRPCError) {
    if (error.code === 'NOT_FOUND') {
      return new AppError('precondition_failed', '远端服务版本过旧，不支持插件底层协议收发');
    }
    if (error.code === 'FORBIDDEN') return new AppError('forbidden', error.message || fallbackMessage);
    if (error.code === 'TOO_MANY_REQUESTS') return new AppError('too_many_requests', error.message || fallbackMessage);
    if (error.code === 'BAD_REQUEST') return new AppError('bad_request', error.message || fallbackMessage);
    if (error.code === 'PRECONDITION_FAILED') {
      return new AppError('precondition_failed', error.message || fallbackMessage);
    }
    return new AppError('bad_gateway', error.message || fallbackMessage);
  }
  return new AppError('bad_gateway', error instanceof Error ? error.message : fallbackMessage);
}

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
  const devLinks: Record<string, string> = {};
  if (parsed && isRecord(parsed.devLinks)) {
    for (const [key, value] of Object.entries(parsed.devLinks)) {
      if (extensionIdPattern.test(key) && typeof value === 'string' && value.trim()) {
        devLinks[key] = value.trim();
      }
    }
  }
  return {
    enabled,
    ...(Object.keys(devLinks).length > 0 ? { devLinks } : {}),
  };
}

interface DiscoveredDevLink {
  id: string;
  dir: string;
  extension?: DiscoveredExternalExtension;
  error?: string;
}

async function discoverDevLinkedExtensions(
  devLinks: Readonly<Record<string, string>> | undefined,
  reservedIds: ReadonlySet<string>,
  revision: number,
  logger: Logger,
  appVersion?: string,
): Promise<DiscoveredDevLink[]> {
  if (!devLinks) return [];
  const entries = Object.entries(devLinks).sort(([a], [b]) => a.localeCompare(b));
  const results: DiscoveredDevLink[] = [];
  for (const [id, dir] of entries) {
    try {
      const ext = await loadExternalExtensionManifest(dir, reservedIds, revision, appVersion);
      if (ext.manifest.id !== id) {
        results.push({
          id,
          dir,
          error: `目录中的插件 ID 已变更为「${ext.manifest.id}」，请移除后重新链接`,
        });
        continue;
      }
      results.push({ id, dir: ext.dir, extension: ext });
    } catch (error) {
      const message = error instanceof Error ? error.message : '无法加载开发插件目录';
      logger.warn(`Failed to load dev-linked extension "${id}" from ${dir}`, error);
      results.push({ id, dir, error: message });
    }
  }
  return results;
}

const devWatchDebounceMs = 250;

function shouldIgnoreDevWatchPath(filename: string | null | undefined) {
  if (!filename) return false;
  const normalized = filename.replace(/\\/g, '/');
  const parts = normalized.split('/');
  for (const part of parts) {
    if (!part) continue;
    if (part === '.git' || part === 'node_modules' || part === '.DS_Store') return true;
  }
  const base = parts.at(-1) ?? '';
  if (base.endsWith('.zip') || base.endsWith('.tmp') || base.endsWith('.swp') || base.endsWith('~')) return true;
  return false;
}

function toTRPCError(error: unknown) {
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
  if (error instanceof Error && error.name === 'RpcValidationError') {
    return new TRPCError({
      code: 'BAD_REQUEST',
      message: error.message || '参数无效',
      cause: error,
    });
  }
  return new TRPCError({
    code: 'INTERNAL_SERVER_ERROR',
    message: error instanceof Error ? error.message : '操作失败，请稍后重试',
    cause: error,
  });
}

function hasPermission(manifest: ExtensionManifest, permission: ExtensionPermission) {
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
  private readonly prefs: ShellPrefsStore;
  private readonly logger: Logger;
  private readonly updater: PluginUpdater;
  private protocolMediaReaders: ProtocolMediaReaders | undefined;
  private readonly reservedBundledIds: ReadonlySet<string>;
  private readonly records = new Map<string, ExtensionRecord>();
  private readonly devWatchers = new Map<string, DevWatcherEntry>();
  private readonly cacheCleaners = new Set<RegisteredCacheCleaner>();
  private readonly stateListeners = new Set<(state: ExtensionsState | null) => void>();
  private readonly notifyHooks: RegisteredNotifyHook[] = [];
  private readonly appMenuItems: RegisteredExtensionMenuItem[] = [];
  private readonly appMenuListeners = new Set<() => void>();
  private readonly trayMenuItems: RegisteredExtensionMenuItem[] = [];
  private readonly trayMenuListeners = new Set<() => void>();
  private readonly cssEntries: RegisteredCssEntry[] = [];
  private readonly cssListeners = new Set<() => void>();
  private readonly windowFocusListeners = new Set<() => void>();
  private readonly domainEventListeners = new Map<
    ExtensionDomainEventName,
    Set<{ extensionId: string; listener: (payload: unknown) => void }>
  >();
  private stopCoreUpdates: (() => void) | undefined;
  private offAccountStatus: (() => void) | undefined;
  private offAccountProfiles: (() => void) | undefined;
  private lastAccountSnapshot: ExtensionAccountSnapshot | undefined;
  private readonly pendingInstalls = new Map<string, PendingExternalInstall>();
  private readonly githubPreviewCache = new Map<
    string,
    { expiresAt: number; preview: Omit<GitHubPluginPreview, 'installedPlugin'> }
  >();
  private readonly kvQueues = new Map<string, Promise<unknown>>();
  private readonly protocolPushSubscriptions = new Map<string, PluginPushSubscriptionState>();
  private cachedProtocolContext: { key: string; snapshot: ProtocolContextSnapshot } | undefined;
  private persistedState: PersistedHostState;
  private safeMode: boolean;
  private externalRevision = 1;
  private offPrefs: (() => void) | undefined;
  private offBackendState: (() => void) | undefined;
  private writeQueue = Promise.resolve();
  private transitionQueue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(
    options: ExtensionHostOptions,
    network: NetworkService,
    secrets: SecretStore,
    accounts: AccountBackend,
    prefs: ShellPrefsStore,
    logger: Logger,
    persistedState: PersistedHostState,
    initialConfigs: Map<string, Record<string, unknown>>,
    discoveredExternal: readonly DiscoveredExternalExtension[],
    discoveredDevLinks: readonly DiscoveredDevLink[],
    crashedPluginId: string | undefined,
    updater: PluginUpdater,
  ) {
    this.options = options;
    this.network = network;
    this.secrets = secrets;
    this.accounts = accounts;
    this.prefs = prefs;
    this.logger = logger;
    this.updater = updater;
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

    const devLinkIds = new Set(discoveredDevLinks.map((entry) => entry.id));
    for (const ext of discoveredExternal) {
      if (devLinkIds.has(ext.manifest.id)) continue;
      this.registerDiscoveredExternal(ext, initialConfigs.get(ext.manifest.id), crashedPluginId, false);
    }

    for (const entry of discoveredDevLinks) {
      if (entry.extension) {
        this.registerDiscoveredExternal(entry.extension, initialConfigs.get(entry.id), crashedPluginId, true);
      } else {
        this.registerBrokenDevLink(entry, initialConfigs.get(entry.id));
      }
    }
  }

  static async create(
    options: ExtensionHostOptions,
    network: NetworkService,
    secrets: SecretStore,
    accounts: AccountBackend,
    prefs: ShellPrefsStore,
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

    await cleanupStalePluginTempDirs(options.pluginsDir, logger);

    const reservedBundledIds = new Set(options.bundled.map((def) => def.manifest.id));
    const [discoveredExternal, discoveredDevLinks] = await Promise.all([
      discoverExternalExtensions(options.pluginsDir, reservedBundledIds, 1, logger, options.appVersion),
      discoverDevLinkedExtensions(persistedState.devLinks, reservedBundledIds, 1, logger, options.appVersion),
    ]);

    const allIds = new Set([
      ...options.bundled.map((def) => def.manifest.id),
      ...discoveredExternal.map((ext) => ext.manifest.id),
      ...discoveredDevLinks.map((entry) => entry.id),
    ]);
    const initialConfigs = new Map<string, Record<string, unknown>>();
    await Promise.all(
      [...allIds].map(async (id) => {
        const configFile = join(options.dataDir, id, 'config.json');
        const loaded = await readJsonFile(configFile, logger);
        if (loaded) initialConfigs.set(id, loaded);
      }),
    );

    let hostStateDirty = Boolean(crashedPluginId);
    let migratedWindowTitleConfig: Record<string, unknown> | undefined;
    // Migration introduced in v0.26.0 (2026-12-27): move legacy `shell-prefs.json -> ui.windowTitle` into the
    // `cecilia.window-title` bundled extension config and auto-enable it for users who customized the title.
    const legacyWindowTitle = prefs.consumeLegacyWindowTitle();
    const windowTitleId = bundledExtensionIds.windowTitle;
    if (
      legacyWindowTitle !== undefined &&
      persistedState.enabled[windowTitleId] === undefined &&
      !initialConfigs.has(windowTitleId)
    ) {
      migratedWindowTitleConfig = { template: legacyWindowTitle };
      initialConfigs.set(windowTitleId, migratedWindowTitleConfig);
      persistedState = {
        ...persistedState,
        enabled: { ...persistedState.enabled, [windowTitleId]: true },
      };
      hostStateDirty = true;
    }

    // Migration introduced in v0.26.0 (2026-12-27): move legacy `shell-prefs.json -> ui.slashFaceMenu` and
    // `ui.customFaceSuggest` into `cecilia.slash-face` and `cecilia.custom-face-suggest` enablement.
    const legacyComposer = prefs.consumeLegacyComposerExtensions();
    if (legacyComposer.slashFace && persistedState.enabled[bundledExtensionIds.slashFace] === undefined) {
      persistedState = {
        ...persistedState,
        enabled: { ...persistedState.enabled, [bundledExtensionIds.slashFace]: true },
      };
      hostStateDirty = true;
    }
    if (
      legacyComposer.customFaceSuggest &&
      persistedState.enabled[bundledExtensionIds.customFaceSuggest] === undefined
    ) {
      persistedState = {
        ...persistedState,
        enabled: { ...persistedState.enabled, [bundledExtensionIds.customFaceSuggest]: true },
      };
      hostStateDirty = true;
    }

    let hostRef: ExtensionHostService | undefined;
    const updater = await PluginUpdater.create(
      {
        cacheFile: options.updatesFile,
        appVersion: options.appVersion,
        userAgent: options.userAgent,
        mock: options.mock,
        getTargets: () => hostRef?.getUpdatableTargets() ?? [],
      },
      network,
      prefs,
      logger,
    );

    const host = new ExtensionHostService(
      options,
      network,
      secrets,
      accounts,
      prefs,
      logger,
      persistedState,
      initialConfigs,
      discoveredExternal,
      discoveredDevLinks,
      crashedPluginId,
      updater,
    );
    hostRef = host;
    updater.reconcileTargets(false);
    if (hostStateDirty) {
      await host.persistHostState();
    }
    if (migratedWindowTitleConfig) {
      await host.persistExtensionConfig(windowTitleId, migratedWindowTitleConfig);
    }
    return host;
  }

  attachProtocolMediaReaders(readers: ProtocolMediaReaders) {
    this.protocolMediaReaders = readers;
  }

  async readExtensionMedia(
    extensionId: string,
    target: ReadableMediaTarget,
    options?: MediaReadOptions,
  ): Promise<MediaReadResult> {
    const record = this.records.get(extensionId);
    if (!record) {
      throw new AppError('not_found', `未找到插件 ${extensionId}`);
    }
    const { manifest } = record.definition;
    if (!record.enabled && !manifest.essential) {
      throw new AppError('precondition_failed', `插件 ${extensionId} 未启用`);
    }
    if (!manifest.essential) {
      assertPermission(manifest, 'media:read');
    }
    if (!this.protocolMediaReaders) {
      throw new AppError('bad_gateway', '媒体服务尚未就绪');
    }
    return await readExtensionMediaTarget(target, options, {
      ...this.protocolMediaReaders,
      accounts: this.accounts,
    });
  }

  private getUpdatableTargets(): UpdatablePluginTarget[] {
    const targets: UpdatablePluginTarget[] = [];
    for (const record of this.records.values()) {
      const { manifest } = record.definition;
      if (manifest.source !== 'external' || record.isDevLink || !manifest.update) continue;
      targets.push({ id: manifest.id, version: manifest.version, update: manifest.update });
    }
    return targets;
  }

  private registerDiscoveredExternal(
    ext: DiscoveredExternalExtension,
    savedConfig: Record<string, unknown> | undefined,
    crashedPluginId?: string,
    isDevLink = false,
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
      ...(isDevLink ? { isDevLink: true } : {}),
      enabled,
      status: crashed ? 'error' : 'inactive',
      ...(crashed ? { error: '上次启动该插件时应用异常退出，已自动停用' } : {}),
      config,
      rpcHandlers: new Map(),
      configListeners: new Set(),
      eventListeners: new Set(),
    });
  }

  private registerBrokenDevLink(entry: DiscoveredDevLink, savedConfig: Record<string, unknown> | undefined) {
    const savedEnabled = this.persistedState.enabled[entry.id] ?? true;
    const enabled = this.safeMode ? false : savedEnabled;
    this.records.set(entry.id, {
      definition: {
        manifest: {
          id: entry.id,
          name: entry.id,
          description: '',
          version: '0.0.0',
          source: 'external',
          essential: false,
          toggleable: true,
          defaultEnabled: false,
          permissions: [],
          revision: this.externalRevision,
        },
      },
      externalDir: entry.dir,
      isDevLink: true,
      enabled,
      status: 'error',
      error: entry.error ?? '无法加载开发插件目录',
      config: { ...(savedConfig ?? {}) },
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

  onWindowFocusRequest(listener: () => void): Disposable {
    this.windowFocusListeners.add(listener);
    return () => {
      this.windowFocusListeners.delete(listener);
    };
  }

  private toRegisteredMenuItem(
    extensionId: string,
    item: ExtensionMenuItemInput,
    kind: 'app' | 'tray',
  ): RegisteredExtensionMenuItem {
    const type = item.type ?? 'normal';
    return {
      key: `${extensionId}:${item.id}`,
      extensionId,
      type,
      ...(item.label !== undefined ? { label: item.label } : {}),
      ...(item.enabled !== undefined ? { enabled: item.enabled } : {}),
      ...(item.checked !== undefined ? { checked: item.checked } : {}),
      ...(item.accelerator !== undefined ? { accelerator: item.accelerator } : {}),
      ...(item.submenu && item.submenu.length > 0
        ? { submenu: item.submenu.map((child) => this.toRegisteredMenuItem(extensionId, child, kind)) }
        : {}),
      ...(item.click
        ? {
            click: () => {
              void Promise.resolve(item.click?.()).catch((error: unknown) => {
                this.logger.warn(`Extension ${extensionId} ${kind} menu item "${item.id}" failed`, error);
              });
            },
          }
        : {}),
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

  /** Rescans `<dataDir>/plugins/` and linked dev directories, reloading external plugins in place. */
  reloadExternal(): Promise<ExtensionsState> {
    return this.enqueueTransition(async () => this.reloadExternalInner());
  }

  /** Reloads one external plugin in place without disrupting other loaded extensions. */
  reloadOne(id: string): Promise<ExtensionsState> {
    return this.enqueueTransition(async () => this.reloadOneInner(id));
  }

  private async reloadOneInner(id: string) {
    const record = this.records.get(id);
    if (!record) throw new TRPCError({ code: 'NOT_FOUND', message: '未找到指定插件' });
    if (record.definition.manifest.source !== 'external' || !record.externalDir) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '仅外部插件支持重载' });
    }

    if (record.status === 'active') {
      await this.deactivateRecord(record);
    }

    this.externalRevision += 1;
    const revision = this.externalRevision;
    const dir = record.externalDir;

    try {
      const validated = await loadExternalExtensionManifest(
        dir,
        this.reservedBundledIds,
        revision,
        this.options.appVersion,
      );
      if (validated.manifest.id !== id) {
        record.status = 'error';
        record.error = `目录中的插件 ID 已变更为「${validated.manifest.id}」，请移除后重新链接`;
      } else {
        const savedConfig = await readJsonFile(join(this.options.dataDir, id, 'config.json'), this.logger);
        record.definition = {
          manifest: validated.manifest,
          ...(validated.defaultConfig ? { defaultConfig: validated.defaultConfig } : {}),
        };
        record.externalDir = validated.dir;
        record.externalMainPath = validated.mainPath;
        record.config = { ...(validated.defaultConfig ?? {}), ...(savedConfig ?? {}) };
        record.error = undefined;
        record.status = 'inactive';
        if (record.enabled) {
          await this.activateRecord(record);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '重载插件失败';
      this.logger.warn(`Failed to reload external plugin "${id}" from ${dir}`, error);
      record.status = 'error';
      record.error = message;
    }

    this.syncDevWatchers(false);
    this.updater.reconcileTargets(true);
    this.emitState();
    return this.getState();
  }

  private async reloadExternalInner() {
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

    const [discovered, discoveredDevLinks] = await Promise.all([
      discoverExternalExtensions(
        this.options.pluginsDir,
        this.reservedBundledIds,
        revision,
        this.logger,
        this.options.appVersion,
      ),
      discoverDevLinkedExtensions(
        this.persistedState.devLinks,
        this.reservedBundledIds,
        revision,
        this.logger,
        this.options.appVersion,
      ),
    ]);

    const allIds = new Set([
      ...discovered.map((ext) => ext.manifest.id),
      ...discoveredDevLinks.map((entry) => entry.id),
    ]);
    const configs = new Map<string, Record<string, unknown>>();
    await Promise.all(
      [...allIds].map(async (id) => {
        const loaded = await readJsonFile(join(this.options.dataDir, id, 'config.json'), this.logger);
        if (loaded) configs.set(id, loaded);
      }),
    );

    const devLinkIds = new Set(discoveredDevLinks.map((entry) => entry.id));
    for (const ext of discovered) {
      if (devLinkIds.has(ext.manifest.id)) continue;
      this.registerDiscoveredExternal(ext, configs.get(ext.manifest.id), undefined, false);
    }
    for (const entry of discoveredDevLinks) {
      if (entry.extension) {
        this.registerDiscoveredExternal(entry.extension, configs.get(entry.id), undefined, true);
      } else {
        this.registerBrokenDevLink(entry, configs.get(entry.id));
      }
    }

    for (const record of this.records.values()) {
      if (record.definition.manifest.source === 'external' && record.enabled && record.status !== 'error') {
        await this.activateRecord(record);
      }
    }

    this.syncDevWatchers(false);
    this.updater.reconcileTargets(true);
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

  /** Opens one external plugin's directory (installed or dev-linked) in the OS file manager. */
  async openPluginDir(id: string): Promise<void> {
    const record = this.records.get(id);
    if (record?.definition.manifest.source !== 'external' || !record.externalDir) {
      throw new TRPCError({ code: 'NOT_FOUND', message: '未找到指定外部插件目录' });
    }
    const openError = await shell.openPath(record.externalDir);
    if (openError) {
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: `无法打开插件目录：${openError}` });
    }
  }

  private buildInstallPreview(
    token: string,
    validated: DiscoveredExternalExtension,
    options?: {
      mode?: 'install' | 'dev-link' | 'update';
      sourceDir?: string;
      updateDiff?: ExternalPluginUpdateDiff;
      changelog?: string;
      releaseUrl?: string;
      sourceGitHubRepo?: string;
    },
  ): ExternalPluginInstallPreview {
    const existing = this.records.get(validated.manifest.id);
    const replacingVersion =
      existing?.definition.manifest.source === 'external' ? existing.definition.manifest.version : undefined;
    return {
      token,
      manifest: validated.manifest,
      hasMainEntry: validated.mainPath !== undefined,
      hasRendererEntry: validated.manifest.rendererEntry !== undefined || validated.manifest.stylesEntry !== undefined,
      ...(replacingVersion !== undefined ? { replacingVersion } : {}),
      ...(options?.mode ? { mode: options.mode } : {}),
      ...(options?.sourceDir ? { sourceDir: options.sourceDir } : {}),
      ...(options?.updateDiff ? { updateDiff: options.updateDiff } : {}),
      ...(options?.changelog ? { changelog: options.changelog } : {}),
      ...(options?.releaseUrl ? { releaseUrl: options.releaseUrl } : {}),
      ...(options?.sourceGitHubRepo ? { sourceGitHubRepo: options.sourceGitHubRepo } : {}),
      ...(validated.iconDataUrl ? { iconDataUrl: validated.iconDataUrl } : {}),
    };
  }

  /** Atomically swaps a staged directory into `targetDir`, backing up any existing folder and rolling back on error. */
  private async swapPluginDirectory(stagingDir: string, targetDir: string, pluginsRoot: string, id: string) {
    let hasExisting = false;
    try {
      await stat(targetDir);
      hasExisting = true;
    } catch {
      hasExisting = false;
    }

    const backupDir = hasExisting ? join(pluginsRoot, `.backup-${id}-${randomBytes(6).toString('hex')}`) : undefined;
    if (backupDir) {
      await rename(targetDir, backupDir);
    }
    try {
      await rename(stagingDir, targetDir);
    } catch (error) {
      if (backupDir) {
        await rename(backupDir, targetDir).catch((rollbackError: unknown) => {
          this.logger.error(`Failed to roll back plugin "${id}" backup directory`, rollbackError);
        });
      }
      throw error;
    }
    if (backupDir) {
      await rm(backupDir, { recursive: true, force: true }).catch(() => undefined);
    }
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
    options?: {
      changelog?: string;
      releaseUrl?: string;
      sourceGitHubRepo?: string;
    },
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
        this.options.appVersion,
      );
      this.pendingInstalls.set(token, { kind: 'staged-zip', stagingDir, validated });
      return this.buildInstallPreview(token, validated, options);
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

  private findInstalledPluginByGitHubRepo(repo: string): GitHubPluginPreview['installedPlugin'] {
    const target = repo.toLowerCase();
    for (const record of this.records.values()) {
      const manifest = record.definition.manifest;
      if (manifest.source !== 'external') continue;
      if (manifest.update?.provider === 'github-release' && manifest.update.repo.toLowerCase() === target) {
        return { id: manifest.id, name: manifest.name, version: manifest.version };
      }
    }
    return undefined;
  }

  private cacheGitHubPreview(preview: Omit<GitHubPluginPreview, 'installedPlugin'>) {
    const now = Date.now();
    for (const [key, entry] of this.githubPreviewCache) {
      if (entry.expiresAt <= now) this.githubPreviewCache.delete(key);
    }
    while (this.githubPreviewCache.size >= 20) {
      const oldest = this.githubPreviewCache.keys().next().value;
      if (!oldest) break;
      this.githubPreviewCache.delete(oldest);
    }
    const key = `${preview.repo.toLowerCase()}|${preview.tag}`;
    this.githubPreviewCache.set(key, { expiresAt: now + 5 * 60 * 1000, preview });
  }

  /** Fetches public GitHub Release metadata for a plugin repository so the user can preview before downloading. */
  async inspectGitHubPlugin(
    input: { repo: string; includePrerelease?: boolean },
    signal?: AbortSignal,
  ): Promise<GitHubPluginPreview> {
    try {
      const preview = await this.updater.inspectGitHubRepo(input, signal);
      this.cacheGitHubPreview(preview);
      const installedPlugin = this.findInstalledPluginByGitHubRepo(preview.repo);
      return {
        ...preview,
        ...(installedPlugin ? { installedPlugin } : {}),
      };
    } catch (error) {
      throw toTRPCError(error);
    }
  }

  /** Downloads, SHA-256-verifies, and stages a `.zip` asset from a GitHub Release for user confirmation. */
  async prepareInstallFromGitHub(
    input: { repo: string; tag: string; assetName: string; includePrerelease?: boolean },
    signal?: AbortSignal,
  ): Promise<ExternalPluginInstallPreview> {
    const cacheKey = `${input.repo.toLowerCase()}|${input.tag}`;
    const cached = this.githubPreviewCache.get(cacheKey);
    let preview = cached && cached.expiresAt > Date.now() ? cached.preview : undefined;
    if (!preview) {
      try {
        preview = await this.updater.inspectGitHubRepo(
          { repo: input.repo, tag: input.tag, includePrerelease: input.includePrerelease },
          signal,
        );
        this.cacheGitHubPreview(preview);
      } catch (error) {
        throw toTRPCError(error);
      }
    }

    const asset = preview.assets.find((item) => item.name === input.assetName);
    if (!asset) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Release「${preview.tag}」中未找到附件「${input.assetName}」`,
      });
    }

    let bytes: Uint8Array;
    try {
      bytes = await this.updater.downloadGitHubAsset(asset, signal);
    } catch (error) {
      throw toTRPCError(error);
    }

    const resolvedPreview = preview;
    return this.enqueueTransition(async () =>
      this.stageZipAndBuildPreview((stagingDir) => extractExternalPluginZipBytes(bytes, stagingDir), {
        sourceGitHubRepo: resolvedPreview.repo,
        releaseUrl: resolvedPreview.releaseUrl,
      }),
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
          this.options.appVersion,
        );
      } catch (error) {
        throw toTRPCError(error);
      }
      const token = randomBytes(16).toString('hex');
      this.pendingInstalls.set(token, { kind: 'folder', sourceDir: validated.dir, validated });
      return { cancelled: false, preview: this.buildInstallPreview(token, validated, { mode: 'install' }) };
    });
  }

  /** Opens a directory picker in Developer Mode to link a local plugin folder directly for hot reload. */
  prepareLinkDevFolder(): Promise<PrepareExternalInstallResult> {
    return this.enqueueTransition(async () => {
      if (!this.prefs.get().developerMode) {
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: '请先在设置中开启开发者模式' });
      }
      const picked = await dialog.showOpenDialog({
        title: '选择本地插件开发目录',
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
          this.options.appVersion,
        );
      } catch (error) {
        throw toTRPCError(error);
      }
      const token = randomBytes(16).toString('hex');
      this.pendingInstalls.set(token, { kind: 'dev-link', sourceDir: validated.dir, validated });
      return {
        cancelled: false,
        preview: this.buildInstallPreview(token, validated, { mode: 'dev-link', sourceDir: validated.dir }),
      };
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

        const nextDevLinks = { ...(this.persistedState.devLinks ?? {}) };
        if (pending.kind === 'dev-link') {
          if (pending.sourceDir !== targetDir && targetDir.startsWith(pluginsRoot + sep)) {
            await rm(targetDir, { recursive: true, force: true });
          }
          nextDevLinks[id] = pending.sourceDir;
        } else {
          delete nextDevLinks[id];
          if (pending.kind === 'staged-zip') {
            await this.swapPluginDirectory(pending.stagingDir, targetDir, pluginsRoot, id);
          } else if (pending.sourceDir !== targetDir) {
            await rm(targetDir, { recursive: true, force: true });
            await copyExternalPluginDir(pending.sourceDir, targetDir);
          }
        }

        const preserveEnabled = pending.kind === 'staged-zip' && pending.preserveEnabled === true;
        const nextEnabledValue = preserveEnabled ? (existing?.enabled ?? false) : true;
        const hasDevLinks = Object.keys(nextDevLinks).length > 0;
        const { devLinks: _dropped, ...restState } = this.persistedState;
        this.persistedState = {
          ...restState,
          enabled: { ...this.persistedState.enabled, [id]: nextEnabledValue },
          ...(hasDevLinks ? { devLinks: nextDevLinks } : {}),
        };
        if (this.safeMode && nextEnabledValue) this.safeMode = false;
        await this.persistHostState();

        const canReloadSingle =
          pending.kind === 'staged-zip' &&
          existing !== undefined &&
          existing.definition.manifest.source === 'external' &&
          !existing.isDevLink;
        let state: ExtensionsState;
        if (canReloadSingle) {
          existing.externalDir = targetDir;
          existing.enabled = nextEnabledValue;
          state = await this.reloadOneInner(id);
        } else {
          state = await this.reloadExternalInner();
        }
        if (pending.kind === 'staged-zip' && pending.mode === 'update') {
          this.updater.markUpdated(id);
        }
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

  getUpdatesState(): PluginUpdatesState {
    return this.updater.getState();
  }

  onUpdatesStateChange(listener: (state: PluginUpdatesState | null) => void): Disposable {
    return this.updater.onStateChange(listener);
  }

  checkPluginUpdates(id?: string): Promise<PluginUpdatesState> {
    return this.updater.checkUpdates({ ...(id ? { id } : {}), silent: false });
  }

  cancelPluginUpdate(id: string): PluginUpdatesState {
    return this.updater.cancelDownload(id);
  }

  /**
   * Downloads, verifies, and stages an update for an installed external plugin.
   * Applies immediately when no permissions/main-entry/update-source escalations occurred; otherwise returns a
   * confirmation preview so the user can explicitly approve the diff.
   */
  async applyPluginUpdate(id: string): Promise<ApplyPluginUpdateResult> {
    const initial = this.records.get(id);
    if (initial?.definition.manifest.source !== 'external' || initial.isDevLink) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '该插件不支持在线更新' });
    }
    if (!initial.definition.manifest.update) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '该插件未声明更新源' });
    }

    let downloaded: Awaited<ReturnType<PluginUpdater['downloadRelease']>>;
    try {
      downloaded = await this.updater.downloadRelease(id);
    } catch (error) {
      throw toTRPCError(error);
    }

    return this.enqueueTransition(async () => {
      const record = this.records.get(id);
      if (record?.definition.manifest.source !== 'external' || record.isDevLink) {
        throw new TRPCError({ code: 'NOT_FOUND', message: '未找到可更新的外部插件' });
      }

      await mkdir(this.options.pluginsDir, { recursive: true });
      const pluginsRoot = await realpath(this.options.pluginsDir);
      const token = randomBytes(16).toString('hex');
      const stagingDir = join(pluginsRoot, `.staging-${token.slice(0, 16)}`);

      try {
        await extractExternalPluginZipBytes(downloaded.bytes, stagingDir);
        const validated = await loadExternalExtensionManifest(
          stagingDir,
          this.reservedBundledIds,
          this.externalRevision + 1,
          this.options.appVersion,
        );

        if (validated.manifest.id !== id) {
          throw new AppError('bad_request', `更新包中的插件 ID（${validated.manifest.id}）与当前插件（${id}）不一致`);
        }

        const currentManifest = record.definition.manifest;
        const currentVer = parseVersionTag(currentManifest.version);
        const nextVer = parseVersionTag(validated.manifest.version);
        if (!currentVer || !nextVer || compareSemVer(nextVer, currentVer) <= 0) {
          throw new AppError(
            'bad_request',
            `更新包版本（v${validated.manifest.version}）未高于当前已安装版本（v${currentManifest.version}）`,
          );
        }

        const { requiresConfirmation, diff } = PluginUpdater.computeUpdateDiff(
          currentManifest,
          validated.manifest,
          validated.mainPath !== undefined,
        );

        if (requiresConfirmation) {
          await this.cleanupAllPendingInstalls();
          this.pendingInstalls.set(token, {
            kind: 'staged-zip',
            stagingDir,
            validated,
            mode: 'update',
            preserveEnabled: true,
          });
          this.updater.restoreAvailableState(id);
          return {
            kind: 'needs-confirmation',
            preview: this.buildInstallPreview(token, validated, {
              mode: 'update',
              updateDiff: diff,
              ...(downloaded.release.changelog ? { changelog: downloaded.release.changelog } : {}),
              ...(downloaded.release.releaseUrl ? { releaseUrl: downloaded.release.releaseUrl } : {}),
            }),
          };
        }

        const targetDir = join(pluginsRoot, id);
        if (record.status === 'active') {
          await this.deactivateRecord(record);
        }
        await this.swapPluginDirectory(stagingDir, targetDir, pluginsRoot, id);
        record.externalDir = targetDir;
        const state = await this.reloadOneInner(id);
        this.updater.markUpdated(id);
        return { kind: 'updated', id, state };
      } catch (error) {
        await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
        const trpcError = toTRPCError(error);
        this.updater.recordApplyError(id, trpcError.message, downloaded.release.version);
        throw trpcError;
      }
    });
  }

  /** Deactivates and removes an installed external plugin (or unlinks a dev directory without deleting its files). */
  uninstall(id: string): Promise<ExtensionsState> {
    return this.enqueueTransition(async () => {
      const record = this.records.get(id);
      if (!record) throw new TRPCError({ code: 'NOT_FOUND', message: '未找到指定插件' });
      if (record.definition.manifest.source !== 'external' || !record.externalDir) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: '内置插件不支持卸载' });
      }
      this.closeDevWatcher(id);
      if (record.status === 'active') {
        await this.deactivateRecord(record);
      }
      if (!record.isDevLink) {
        const pluginsRoot = await realpath(this.options.pluginsDir).catch(() => this.options.pluginsDir);
        const targetDir = record.externalDir;
        if (targetDir.startsWith(pluginsRoot + sep)) {
          await rm(targetDir, { recursive: true, force: true });
        }
      }
      this.records.delete(id);
      const nextEnabled = { ...this.persistedState.enabled };
      delete nextEnabled[id];
      const nextDevLinks = { ...(this.persistedState.devLinks ?? {}) };
      delete nextDevLinks[id];
      const { devLinks: _dropped, ...restState } = this.persistedState;
      this.persistedState = {
        ...restState,
        enabled: nextEnabled,
        ...(Object.keys(nextDevLinks).length > 0 ? { devLinks: nextDevLinks } : {}),
      };
      await this.persistHostState();
      this.updater.reconcileTargets(true);
      this.emitState();
      return this.getState();
    });
  }

  /** Activates all enabled extensions in registration order, isolating startup failures per extension. */
  async start(): Promise<void> {
    for (const record of this.records.values()) {
      if (record.enabled && record.status !== 'error') {
        await this.activateRecord(record);
      }
    }
    this.offPrefs = this.prefs.onChange(() => {
      this.syncDevWatchers(true);
      this.syncAllPluginPushSubscriptions();
    });
    this.offBackendState = this.accounts.onBackendStateChange(() => {
      this.cachedProtocolContext = undefined;
      this.syncAllPluginPushSubscriptions();
    });
    this.syncDevWatchers(false);
    this.updater.start();
    this.emitState();
  }

  getState(): ExtensionsState {
    const items: ExtensionSnapshot[] = [];
    for (const record of this.records.values()) {
      const id = record.definition.manifest.id;
      items.push({
        manifest: record.definition.manifest,
        enabled: record.enabled,
        status: record.status,
        ...(record.error !== undefined ? { error: record.error } : {}),
        config: { ...record.config },
        ...(record.isDevLink ? { devLink: true, ...(record.externalDir ? { devDir: record.externalDir } : {}) } : {}),
        ...(this.devWatchers.has(id) ? { watching: true } : {}),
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
      this.syncDevWatchers(false);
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

  private requireActiveRecord(id: string) {
    const record = this.records.get(id);
    if (!record) throw new TRPCError({ code: 'NOT_FOUND', message: '未找到指定插件' });
    if (!record.enabled || record.status !== 'active') {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: '插件未启用' });
    }
    return record;
  }

  private enqueueKv<T>(bucketKey: string, task: () => Promise<T>) {
    const prev = this.kvQueues.get(bucketKey) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(task);
    this.kvQueues.set(bucketKey, next);
    void next.finally(() => {
      if (this.kvQueues.get(bucketKey) === next) {
        this.kvQueues.delete(bucketKey);
      }
    });
    return next;
  }

  private resolveStorageFile(id: string, scope: ExtensionStorageScope) {
    if (scope === 'global') {
      return join(this.options.dataDir, id, 'storage.json');
    }
    const activeProfileId = this.accounts.getAccountsState().activeId;
    if (!activeProfileId) {
      throw new AppError('precondition_failed', '当前没有活跃账号，无法访问账号隔离存储');
    }
    return join(this.options.profilesDir, activeProfileId, 'extensions', id, 'storage.json');
  }

  private resolveManagedCacheFile(id: string, category: ExtensionCacheCategory) {
    return join(this.options.cacheDir, id, `kv-${category}.json`);
  }

  async storageGet(id: string, scope: ExtensionStorageScope, key: string): Promise<unknown> {
    try {
      const record = this.requireActiveRecord(id);
      assertPermission(record.definition.manifest, 'storage');
      assertValidKvKey(key);
      const file = this.resolveStorageFile(id, scope);
      return await this.enqueueKv(file, async () => {
        const map = await readKvMap(file, this.logger);
        return Object.hasOwn(map, key) ? map[key] : undefined;
      });
    } catch (error) {
      throw toTRPCError(error);
    }
  }

  async storageSet(id: string, scope: ExtensionStorageScope, key: string, value: unknown): Promise<void> {
    try {
      const record = this.requireActiveRecord(id);
      assertPermission(record.definition.manifest, 'storage');
      assertValidKvKey(key);
      const file = this.resolveStorageFile(id, scope);
      await this.enqueueKv(file, async () => {
        const map = await readKvMap(file, this.logger);
        if (value === undefined) {
          delete map[key];
        } else {
          if (!Object.hasOwn(map, key) && Object.keys(map).length >= maxStorageKeys) {
            throw new AppError('bad_request', `插件存储键数量超出上限（最多 ${maxStorageKeys} 项）`);
          }
          map[key] = value;
        }
        await writeKvMap(file, map, maxStorageBytes);
      });
    } catch (error) {
      throw toTRPCError(error);
    }
  }

  async storageDelete(id: string, scope: ExtensionStorageScope, key: string): Promise<void> {
    try {
      const record = this.requireActiveRecord(id);
      assertPermission(record.definition.manifest, 'storage');
      assertValidKvKey(key);
      const file = this.resolveStorageFile(id, scope);
      await this.enqueueKv(file, async () => {
        const map = await readKvMap(file, this.logger);
        if (!Object.hasOwn(map, key)) return;
        delete map[key];
        await writeKvMap(file, map, maxStorageBytes);
      });
    } catch (error) {
      throw toTRPCError(error);
    }
  }

  async storageKeys(id: string, scope: ExtensionStorageScope, prefix?: string): Promise<string[]> {
    try {
      const record = this.requireActiveRecord(id);
      assertPermission(record.definition.manifest, 'storage');
      const file = this.resolveStorageFile(id, scope);
      return await this.enqueueKv(file, async () => {
        const map = await readKvMap(file, this.logger);
        const keys = Object.keys(map);
        return prefix ? keys.filter((key) => key.startsWith(prefix)) : keys;
      });
    } catch (error) {
      throw toTRPCError(error);
    }
  }

  async storageClear(id: string, scope: ExtensionStorageScope): Promise<void> {
    try {
      const record = this.requireActiveRecord(id);
      assertPermission(record.definition.manifest, 'storage');
      const file = this.resolveStorageFile(id, scope);
      await this.enqueueKv(file, async () => {
        await rm(file, { force: true }).catch(() => undefined);
      });
    } catch (error) {
      throw toTRPCError(error);
    }
  }

  async cacheGet(id: string, key: string, category: ExtensionCacheCategory = 'data'): Promise<unknown> {
    try {
      const record = this.requireActiveRecord(id);
      assertPermission(record.definition.manifest, 'cache');
      assertValidKvKey(key);
      const file = this.resolveManagedCacheFile(id, category);
      return await this.enqueueKv(file, async () => {
        const map = await readCacheMap(file, this.logger);
        return Object.hasOwn(map, key) ? map[key]?.value : undefined;
      });
    } catch (error) {
      throw toTRPCError(error);
    }
  }

  async cacheSet(
    id: string,
    key: string,
    value: unknown,
    options?: { category?: ExtensionCacheCategory; ttlMs?: number },
  ): Promise<void> {
    try {
      const record = this.requireActiveRecord(id);
      assertPermission(record.definition.manifest, 'cache');
      assertValidKvKey(key);
      const category = options?.category ?? 'data';
      const file = this.resolveManagedCacheFile(id, category);
      await this.enqueueKv(file, async () => {
        const map = await readCacheMap(file, this.logger);
        if (value === undefined) {
          delete map[key];
        } else {
          const expiresAt =
            typeof options?.ttlMs === 'number' && Number.isFinite(options.ttlMs) && options.ttlMs > 0
              ? Date.now() + options.ttlMs
              : undefined;
          delete map[key];
          map[key] = expiresAt !== undefined ? { value, expiresAt } : { value };
        }
        await writeCacheMap(file, map);
      });
    } catch (error) {
      throw toTRPCError(error);
    }
  }

  async cacheDelete(id: string, key: string, category: ExtensionCacheCategory = 'data'): Promise<void> {
    try {
      const record = this.requireActiveRecord(id);
      assertPermission(record.definition.manifest, 'cache');
      assertValidKvKey(key);
      const file = this.resolveManagedCacheFile(id, category);
      await this.enqueueKv(file, async () => {
        const map = await readCacheMap(file, this.logger);
        if (!Object.hasOwn(map, key)) return;
        delete map[key];
        await writeCacheMap(file, map);
      });
    } catch (error) {
      throw toTRPCError(error);
    }
  }

  async cacheClear(id: string, category?: ExtensionCacheCategory): Promise<void> {
    try {
      const record = this.requireActiveRecord(id);
      assertPermission(record.definition.manifest, 'cache');
      const categories = category ? [category] : [...extensionCacheCategories];
      await Promise.all(
        categories.map((cat) => {
          const file = this.resolveManagedCacheFile(id, cat);
          return this.enqueueKv(file, async () => {
            await rm(file, { force: true }).catch(() => undefined);
          });
        }),
      );
    } catch (error) {
      throw toTRPCError(error);
    }
  }

  /** Reports whether each `secret` field declared in `manifest.configSchema` is set (never returns secret values). */
  async getSchemaSecretStatus(id: string): Promise<Record<string, boolean>> {
    try {
      const record = this.records.get(id);
      if (!record) throw new TRPCError({ code: 'NOT_FOUND', message: '未找到指定插件' });
      const schema = record.definition.manifest.configSchema;
      if (!schema) return {};
      const secretKeys = Object.entries(schema)
        .filter(([, field]) => field.type === 'secret')
        .map(([key]) => key);
      if (secretKeys.length === 0) return {};
      assertPermission(record.definition.manifest, 'secrets');
      const extSecrets = this.secrets.forDir(join(this.options.secretsDir, 'plugins', id));
      const entries = await Promise.all(
        secretKeys.map(async (key) => {
          const val = await extSecrets.get(key).catch(() => undefined);
          return [key, Boolean(val)] as const;
        }),
      );
      return Object.fromEntries(entries);
    } catch (error) {
      throw toTRPCError(error);
    }
  }

  /** Sets or clears a `secret` field declared in `manifest.configSchema` (empty value deletes it). */
  async setSchemaSecret(id: string, key: string, value: string): Promise<Record<string, boolean>> {
    try {
      const record = this.records.get(id);
      if (!record) throw new TRPCError({ code: 'NOT_FOUND', message: '未找到指定插件' });
      const field = record.definition.manifest.configSchema?.[key];
      if (field?.type !== 'secret') {
        throw new AppError('bad_request', `插件 ${id} 未在配置中声明密钥项 ${key}`);
      }
      assertPermission(record.definition.manifest, 'secrets');
      const extSecrets = this.secrets.forDir(join(this.options.secretsDir, 'plugins', id));
      const trimmed = value.trim();
      if (trimmed) {
        await extSecrets.set(key, trimmed);
      } else {
        await extSecrets.delete(key);
      }
      return await this.getSchemaSecretStatus(id);
    } catch (error) {
      throw toTRPCError(error);
    }
  }

  /** Dispatches a renderer-to-main RPC call scoped to an active extension. */
  async invoke(id: string, method: string, payload: unknown, signal?: AbortSignal): Promise<unknown> {
    const record = this.requireActiveRecord(id);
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

  /** Returns disk file paths belonging to extension caches (optionally filtered by category). */
  getCachePaths(category?: ExtensionCacheCategory): string[] {
    const paths = new Set<string>();
    for (const cleaner of this.cacheCleaners) {
      if (category !== undefined && cleaner.category !== category) continue;
      for (const file of cleaner.getPaths()) paths.add(file);
    }
    const categories = category ? [category] : [...extensionCacheCategories];
    for (const record of this.records.values()) {
      if (!hasPermission(record.definition.manifest, 'cache')) continue;
      const extId = record.definition.manifest.id;
      for (const cat of categories) {
        paths.add(this.resolveManagedCacheFile(extId, cat));
      }
    }
    return [...paths];
  }

  /** Clears extension caches (active cleaners + managed KV caches). */
  async clearCaches(category?: ExtensionCacheCategory): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const cleaner of this.cacheCleaners) {
      if (category !== undefined && cleaner.category !== category) continue;
      tasks.push(
        cleaner.cleaner().catch((error: unknown) => {
          this.logger.warn(`Failed to clear ${cleaner.category} cache for extension ${cleaner.id}`, error);
        }),
      );
    }
    const categories = category ? [category] : [...extensionCacheCategories];
    for (const record of this.records.values()) {
      if (!hasPermission(record.definition.manifest, 'cache')) continue;
      const extId = record.definition.manifest.id;
      for (const cat of categories) {
        const file = this.resolveManagedCacheFile(extId, cat);
        tasks.push(
          this.enqueueKv(file, async () => {
            await rm(file, { force: true }).catch(() => undefined);
          }),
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

  private async activateRecord(record: ExtensionRecord) {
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

  private async deactivateRecord(record: ExtensionRecord) {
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
      storage: {
        global: {
          get: async <T = unknown>(key: string) => (await this.storageGet(id, 'global', key)) as T | undefined,
          set: (key, value) => this.storageSet(id, 'global', key, value),
          delete: (key) => this.storageDelete(id, 'global', key),
          keys: (prefix) => this.storageKeys(id, 'global', prefix),
          clear: () => this.storageClear(id, 'global'),
        },
        profile: {
          get: async <T = unknown>(key: string) => (await this.storageGet(id, 'profile', key)) as T | undefined,
          set: (key, value) => this.storageSet(id, 'profile', key, value),
          delete: (key) => this.storageDelete(id, 'profile', key),
          keys: (prefix) => this.storageKeys(id, 'profile', prefix),
          clear: () => this.storageClear(id, 'profile'),
        },
        getGlobalDir: () => {
          assertPermission(manifest, 'storage');
          return join(this.options.dataDir, id, 'files');
        },
        getProfileDir: () => {
          assertPermission(manifest, 'storage');
          const activeProfileId = this.accounts.getAccountsState().activeId;
          if (!activeProfileId) return null;
          return join(this.options.profilesDir, activeProfileId, 'extensions', id, 'files');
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
        get: async <T = unknown>(key: string, category?: ExtensionCacheCategory) =>
          (await this.cacheGet(id, key, category)) as T | undefined,
        set: (key, value, options) => this.cacheSet(id, key, value, options),
        delete: (key, category) => this.cacheDelete(id, key, category),
        clear: (category) => this.cacheClear(id, category),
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
          assertPermission(manifest, 'notifications');
          const entry: RegisteredNotifyHook = { extensionId: id, hook };
          this.notifyHooks.push(entry);
          return bag.add(() => {
            const index = this.notifyHooks.indexOf(entry);
            if (index !== -1) this.notifyHooks.splice(index, 1);
          });
        },
      },
      menu: {
        addItem: (item) => {
          assertPermission(manifest, 'shell:ui');
          const entry = this.toRegisteredMenuItem(id, item, 'app');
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
        addMenuItem: (item) => {
          assertPermission(manifest, 'shell:ui');
          const entry = this.toRegisteredMenuItem(id, item, 'tray');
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
        insertCSS: (css) => {
          assertPermission(manifest, 'shell:ui');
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
        focus: () => {
          assertPermission(manifest, 'shell:ui');
          for (const listener of this.windowFocusListeners) listener();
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
        getActiveProfileId: () => this.accounts.getAccountsState().activeId,
        getSnapshot: () => this.computeAccountSnapshot(),
      },
      chat: {
        listConversations: async (signal) => {
          assertPermission(manifest, 'chat:read');
          return await this.accounts.queryCore<Conversation[]>('conversations.list', undefined, signal);
        },
        getConversation: async (peer, signal) => {
          assertPermission(manifest, 'chat:read');
          const list = await this.accounts.queryCore<Conversation[]>('conversations.list', undefined, signal);
          return list.find((item) => samePeer(item.peer, peer)) ?? null;
        },
        getMessages: async (peer, options) => {
          assertPermission(manifest, 'chat:read');
          return await this.accounts.queryCore<MessagePage>(
            'messages.history',
            {
              peer: { scene: peer.scene, uin: peer.uin },
              ...(options?.cursor != null ? { cursor: options.cursor } : {}),
            },
            options?.signal,
          );
        },
        getMessagesAround: async (peer, seq, options) => {
          assertPermission(manifest, 'chat:read');
          return await this.accounts.queryCore<MessageAroundPage>(
            'messages.historyAround',
            {
              peer: { scene: peer.scene, uin: peer.uin },
              seq,
              ...(options?.cursor != null ? { cursor: options.cursor } : {}),
              ...(options?.direction !== undefined ? { direction: options.direction } : {}),
            },
            options?.signal,
          );
        },
        getMessagesByIds: async (peer, ids, signal) => {
          assertPermission(manifest, 'chat:read');
          const uniqueIds = [...new Set(ids.filter((value) => Number.isInteger(value) && value > 0))];
          if (uniqueIds.length === 0) return [];
          return await this.accounts.queryCore<ChatMessage[]>(
            'messages.byIds',
            { peer: { scene: peer.scene, uin: peer.uin }, ids: uniqueIds },
            signal,
          );
        },
        searchMessages: async (options) => {
          assertPermission(manifest, 'chat:read');
          return await this.accounts.queryCore<MessageSearchPage>(
            'messages.search',
            {
              query: options.query,
              ...(options.peer ? { peer: { scene: options.peer.scene, uin: options.peer.uin } } : {}),
              ...(options.type !== undefined ? { type: options.type } : {}),
              ...(options.startTime !== undefined ? { startTime: options.startTime } : {}),
              ...(options.endTime !== undefined ? { endTime: options.endTime } : {}),
              ...(options.senderUins && options.senderUins.length > 0 ? { senderUins: [...options.senderUins] } : {}),
              ...(options.cursor != null ? { cursor: options.cursor } : {}),
              ...(options.limit !== undefined ? { limit: options.limit } : {}),
            },
            options.signal,
          );
        },
        scanLocalMessages: async (options) => {
          assertPermission(manifest, 'chat:read');
          return await this.accounts.queryCore<LocalMessageScanPage>(
            'messages.scanLocal',
            {
              ...(options?.peer ? { peer: { scene: options.peer.scene, uin: options.peer.uin } } : {}),
              ...(options?.startTime !== undefined ? { startTime: options.startTime } : {}),
              ...(options?.endTime !== undefined ? { endTime: options.endTime } : {}),
              ...(options?.senderUins && options.senderUins.length > 0 ? { senderUins: [...options.senderUins] } : {}),
              ...(options?.includeRecalled !== undefined ? { includeRecalled: options.includeRecalled } : {}),
              ...(options?.includeNotices !== undefined ? { includeNotices: options.includeNotices } : {}),
              ...(options?.includeReactions !== undefined ? { includeReactions: options.includeReactions } : {}),
              ...(options?.order !== undefined ? { order: options.order } : {}),
              ...(options?.cursor != null ? { cursor: options.cursor } : {}),
              ...(options?.limit !== undefined ? { limit: options.limit } : {}),
            },
            options?.signal,
          );
        },
        countLocalMessages: async (options) => {
          assertPermission(manifest, 'chat:read');
          return await this.accounts.queryCore<number>(
            'messages.countLocal',
            {
              ...(options?.peer ? { peer: { scene: options.peer.scene, uin: options.peer.uin } } : {}),
              ...(options?.scene !== undefined ? { scene: options.scene } : {}),
              ...(options?.startTime !== undefined ? { startTime: options.startTime } : {}),
              ...(options?.endTime !== undefined ? { endTime: options.endTime } : {}),
              ...(options?.senderUins && options.senderUins.length > 0 ? { senderUins: [...options.senderUins] } : {}),
              ...(options?.includeRecalled !== undefined ? { includeRecalled: options.includeRecalled } : {}),
              ...(options?.includeNotices !== undefined ? { includeNotices: options.includeNotices } : {}),
            },
            options?.signal,
          );
        },
        countLocalMessagesByPeer: async (options) => {
          assertPermission(manifest, 'chat:read');
          return await this.accounts.queryCore<LocalMessagePeerCount[]>(
            'messages.countLocalByPeer',
            {
              ...(options?.scene !== undefined ? { scene: options.scene } : {}),
              ...(options?.startTime !== undefined ? { startTime: options.startTime } : {}),
              ...(options?.endTime !== undefined ? { endTime: options.endTime } : {}),
              ...(options?.senderUins && options.senderUins.length > 0 ? { senderUins: [...options.senderUins] } : {}),
              ...(options?.includeRecalled !== undefined ? { includeRecalled: options.includeRecalled } : {}),
              ...(options?.includeNotices !== undefined ? { includeNotices: options.includeNotices } : {}),
            },
            options?.signal,
          );
        },
        listSearchSenders: async (peer, signal) => {
          assertPermission(manifest, 'chat:read');
          return await this.accounts.queryCore<MessageSearchSender[]>(
            'messages.searchSenders',
            { peer: { scene: peer.scene, uin: peer.uin } },
            signal,
          );
        },
        getSearchActiveDates: async (options) => {
          assertPermission(manifest, 'chat:read');
          return await this.accounts.queryCore<SearchActiveDatesResult>(
            'messages.searchActiveDates',
            {
              peer: { scene: options.peer.scene, uin: options.peer.uin },
              windows: options.windows.map((window) => ({
                date: window.date,
                startTime: window.startTime,
                endTime: window.endTime,
              })),
              ...(options.type !== undefined ? { type: options.type } : {}),
              ...(options.senderUins && options.senderUins.length > 0 ? { senderUins: [...options.senderUins] } : {}),
            },
            options.signal,
          );
        },
        getForwardedMessages: async (resId, signal) => {
          assertPermission(manifest, 'chat:read');
          const normalizedResId = resId.trim();
          if (!normalizedResId) {
            throw new AppError('bad_request', '合并转发 resId 不能为空');
          }
          return await this.accounts.queryCore<ForwardedMessage[]>(
            'messages.forwarded',
            { resId: normalizedResId },
            signal,
          );
        },
        send: async (peer, content, options) => {
          assertPermission(manifest, 'chat:write');
          return await this.accounts.mutateCore<ChatMessage>(
            'messages.send',
            {
              peer: { scene: peer.scene, uin: peer.uin },
              content,
              ...(options?.reply != null ? { reply: options.reply } : {}),
            },
            options?.signal,
          );
        },
        toggleReaction: async (peer, seq, code, type, isAdd, signal) => {
          assertPermission(manifest, 'chat:write');
          await this.accounts.mutateCore<void>(
            'messages.setReaction',
            {
              peer: { scene: peer.scene, uin: peer.uin },
              seq,
              code,
              type,
              isAdd,
            },
            signal,
          );
        },
        recall: async (peer, seq, signal) => {
          assertPermission(manifest, 'chat:write');
          await this.accounts.mutateCore<void>(
            'messages.recall',
            { peer: { scene: peer.scene, uin: peer.uin }, seq },
            signal,
          );
        },
        repeat: async (peer, messageId, signal) => {
          assertPermission(manifest, 'chat:write');
          return await this.accounts.mutateCore<ChatMessage>(
            'messages.repeat',
            { peer: { scene: peer.scene, uin: peer.uin }, messageId },
            signal,
          );
        },
        getRawMessage: async (peer, seq, signal) => {
          assertPermission(manifest, 'chat:raw');
          const raw: unknown = await this.accounts.queryCore<Uint8Array>(
            'messages.rawProtobuf',
            { peer: { scene: peer.scene, uin: peer.uin }, seq },
            signal,
          );
          if (raw instanceof Uint8Array) return raw;
          if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
          if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
          throw new AppError('bad_gateway', '返回了无效的 Protobuf 字节数据');
        },
      },
      contacts: {
        listFriends: async (signal) => {
          assertPermission(manifest, 'contacts:read');
          return await this.accounts.queryCore<Friend[]>('contacts.friends', undefined, signal);
        },
        getFriend: async (uin, signal) => {
          assertPermission(manifest, 'contacts:read');
          return await this.accounts.queryCore<Friend | null>('contacts.friend', { uin }, signal);
        },
        listFriendCategories: async (signal) => {
          assertPermission(manifest, 'contacts:read');
          return await this.accounts.queryCore<FriendCategory[]>('contacts.categories', undefined, signal);
        },
        listGroups: async (signal) => {
          assertPermission(manifest, 'contacts:read');
          return await this.accounts.queryCore<Group[]>('contacts.groups', undefined, signal);
        },
        getGroup: async (uin, signal) => {
          assertPermission(manifest, 'contacts:read');
          return await this.accounts.queryCore<Group | null>('contacts.group', { uin }, signal);
        },
        getGroupMembers: async (group, signal) => {
          assertPermission(manifest, 'contacts:read');
          return await this.accounts.queryCore<GroupMember[]>('contacts.members', { group }, signal);
        },
        getCachedGroupMembers: async (group, signal) => {
          assertPermission(manifest, 'contacts:read');
          return await this.accounts.queryCore<GroupMember[] | null>('contacts.cachedMembers', { group }, signal);
        },
        listCachedMemberGroups: async (signal) => {
          assertPermission(manifest, 'contacts:read');
          return await this.accounts.queryCore<number[]>('contacts.cachedMemberGroups', undefined, signal);
        },
        getUserProfile: async (uin, signal) => {
          assertPermission(manifest, 'contacts:read');
          return await this.accounts.queryCore<UserProfile>('contacts.profile', { uin }, signal);
        },
        getGroupCategories: async (signal) => {
          assertPermission(manifest, 'contacts:read');
          return await this.accounts.queryCore<GroupCategoriesState>('contacts.groupCategories', undefined, signal);
        },
        setFriendRemark: async (uin, remark, signal) => {
          assertPermission(manifest, 'contacts:write');
          await this.accounts.mutateCore<void>('contacts.setFriendRemark', { uin, remark }, signal);
        },
        createFriendCategory: async (name, signal) => {
          assertPermission(manifest, 'contacts:write');
          return await this.accounts.mutateCore<FriendCategory>('contacts.createFriendCategory', { name }, signal);
        },
        renameFriendCategory: async (categoryId, name, signal) => {
          assertPermission(manifest, 'contacts:write');
          return await this.accounts.mutateCore<FriendCategory[]>(
            'contacts.renameFriendCategory',
            { categoryId, name },
            signal,
          );
        },
        deleteFriendCategory: async (categoryId, signal) => {
          assertPermission(manifest, 'contacts:write');
          return await this.accounts.mutateCore<FriendCategory[]>(
            'contacts.deleteFriendCategory',
            { categoryId },
            signal,
          );
        },
        reorderFriendCategories: async (categoryIds, signal) => {
          assertPermission(manifest, 'contacts:write');
          return await this.accounts.mutateCore<FriendCategory[]>(
            'contacts.reorderFriendCategories',
            { categoryIds: [...categoryIds] },
            signal,
          );
        },
        setFriendCategory: async (uin, categoryId, signal) => {
          assertPermission(manifest, 'contacts:write');
          await this.accounts.mutateCore<void>('contacts.setFriendCategory', { uin, categoryId }, signal);
        },
        setFriendCategoryMembers: async (categoryId, friendUins, signal) => {
          assertPermission(manifest, 'contacts:write');
          return await this.accounts.mutateCore<FriendCategoryMembersResult>(
            'contacts.setFriendCategoryMembers',
            { categoryId, friendUins: [...friendUins] },
            signal,
          );
        },
        createGroupCategory: async (name, signal) => {
          assertPermission(manifest, 'contacts:write');
          return await this.accounts.mutateCore<GroupCategoriesState>('contacts.createGroupCategory', { name }, signal);
        },
        renameGroupCategory: async (categoryId, name, signal) => {
          assertPermission(manifest, 'contacts:write');
          return await this.accounts.mutateCore<GroupCategoriesState>(
            'contacts.renameGroupCategory',
            { categoryId, name },
            signal,
          );
        },
        deleteGroupCategory: async (categoryId, signal) => {
          assertPermission(manifest, 'contacts:write');
          return await this.accounts.mutateCore<GroupCategoriesState>(
            'contacts.deleteGroupCategory',
            { categoryId },
            signal,
          );
        },
        reorderGroupCategories: async (categoryIds, signal) => {
          assertPermission(manifest, 'contacts:write');
          return await this.accounts.mutateCore<GroupCategoriesState>(
            'contacts.reorderGroupCategories',
            { categoryIds: [...categoryIds] },
            signal,
          );
        },
        setGroupCategory: async (group, categoryId, signal) => {
          assertPermission(manifest, 'contacts:write');
          return await this.accounts.mutateCore<GroupCategoriesState>(
            'contacts.setGroupCategory',
            { group, categoryId },
            signal,
          );
        },
        setGroupCategoryMembers: async (categoryId, groupUins, signal) => {
          assertPermission(manifest, 'contacts:write');
          return await this.accounts.mutateCore<GroupCategoriesState>(
            'contacts.setGroupCategoryMembers',
            { categoryId, groupUins: [...groupUins] },
            signal,
          );
        },
      },
      identity: this.createIdentityResolverFor(manifest),
      protocol: {
        isEnabled: () => this.isProtocolPacketsEnabled(),
        send: async (service, ...args) => {
          const [input, options] = args as [unknown, { timeoutMs?: number; signal?: AbortSignal } | undefined];
          return await this.sendPluginProtocolService(manifest, service, input, options);
        },
        onPush: (service, listener) => {
          assertPermission(manifest, 'protocol:receive');
          const declared = manifest.protocolPushCommands ?? [];
          if (!declared.includes(service.cmd)) {
            throw new AppError(
              'forbidden',
              `插件「${manifest.name}」未在 manifest.json 的 protocolPushCommands 中声明推送命令「${service.cmd}」`,
            );
          }
          const check = checkProtocolCommandAllowed(service.cmd);
          if (!check.ok) {
            throw new AppError('forbidden', check.reason ?? `推送命令被禁止：${service.cmd}`);
          }
          return bag.add(
            this.registerPluginPushListener(
              id,
              service as ProtocolPushService<unknown>,
              listener as (payload: unknown, ctx: ProtocolPushContext) => void | Promise<void>,
              this.createIdentityResolverFor(manifest),
            ),
          );
        },
      },
      media: {
        resolveUrl: async (segment, context) => {
          assertPermission(manifest, 'media:read');
          switch (segment.type) {
            case 'image':
              return await this.accounts.queryCore<string | null>(
                'media.imageUrl',
                { fileId: segment.fileId },
                context?.signal,
              );
            case 'video':
              return await this.accounts.queryCore<string | null>(
                'media.videoUrl',
                { fileId: segment.fileId },
                context?.signal,
              );
            case 'record':
              return await this.accounts.queryCore<string | null>(
                'media.recordUrl',
                { fileId: segment.fileId },
                context?.signal,
              );
            case 'file':
              if (!context?.peer) {
                throw new AppError('bad_request', '解析文件链接需要提供会话 context.peer');
              }
              return await this.accounts.queryCore<string | null>(
                'media.fileUrl',
                {
                  peer: { scene: context.peer.scene, uin: context.peer.uin },
                  fileId: segment.fileId,
                  hash: segment.hash,
                  outgoing: context.outgoing ?? false,
                },
                context.signal,
              );
          }
        },
        read: async (target, options) => {
          if (!manifest.essential) {
            assertPermission(manifest, 'media:read');
          }
          if (!this.protocolMediaReaders) {
            throw new AppError('bad_gateway', '媒体服务尚未就绪');
          }
          return await readExtensionMediaTarget(target, options, {
            ...this.protocolMediaReaders,
            accounts: this.accounts,
          });
        },
        encodeVoice: async (input, options) => {
          if (!this.protocolMediaReaders) {
            throw new AppError('bad_gateway', '媒体服务尚未就绪');
          }
          return await this.protocolMediaReaders.media.encodeVoiceBytes(input, options);
        },
        decodeVoice: async (silk, options) => {
          if (!this.protocolMediaReaders) {
            throw new AppError('bad_gateway', '媒体服务尚未就绪');
          }
          return await this.protocolMediaReaders.media.decodeVoiceBytes(silk, options);
        },
      },
      events: {
        on: (event, listener) => {
          if (event !== 'account:changed') {
            assertPermission(manifest, 'chat:read');
          }
          return bag.add(
            this.subscribeDomainEvent(id, event, listener as (payload: ExtensionDomainEventMap[typeof event]) => void),
          );
        },
      },
    };
  }

  private isProtocolPacketsEnabled() {
    if (!this.prefs.get().allowPluginProtocolPackets) return false;
    const backend = this.accounts.getBackendState();
    if (backend.mode === 'remote' && backend.allowPluginProtocolPackets === false) return false;
    return true;
  }

  private createIdentityResolverFor(manifest: ExtensionManifest): ProtocolIdentityResolver {
    const pluginId = manifest.id;
    const resolver: ProtocolIdentityResolver = {
      resolveUid: async (uin, options) => {
        assertPermission(manifest, 'identity:read');
        try {
          return await this.accounts.queryCore<string | null>(
            'protocol.resolveUid',
            {
              pluginId,
              uin,
              ...(options?.groupHint !== undefined ? { groupHint: options.groupHint } : {}),
              ...(options?.cacheOnly !== undefined ? { cacheOnly: options.cacheOnly } : {}),
            },
            options?.signal,
          );
        } catch (error) {
          throw mapProtocolRpcError(error, '查询 UID 映射失败');
        }
      },
      resolveUin: async (uid, options) => {
        assertPermission(manifest, 'identity:read');
        try {
          return await this.accounts.queryCore<number | null>(
            'protocol.resolveUin',
            {
              pluginId,
              uid,
              ...(options?.cacheOnly !== undefined ? { cacheOnly: options.cacheOnly } : {}),
            },
            options?.signal,
          );
        } catch (error) {
          throw mapProtocolRpcError(error, '查询 QQ 号映射失败');
        }
      },
    };
    return Object.freeze(resolver);
  }

  private async resolveProtocolContextSnapshot(signal?: AbortSignal): Promise<ProtocolContextSnapshot> {
    const status = this.accounts.getStatus();
    if (status.login !== 'online') {
      this.cachedProtocolContext = undefined;
      throw new AppError('precondition_failed', '账号尚未在线，无法执行协议操作');
    }
    const profileId = this.accounts.getAccountsState().activeId ?? '';
    const backend = this.accounts.getBackendState();
    const cacheKey = `${status.login}:${status.uin ?? ''}:${profileId}:${backend.mode}:${backend.connection}`;
    if (this.cachedProtocolContext && this.cachedProtocolContext.key === cacheKey) {
      return this.cachedProtocolContext.snapshot;
    }
    try {
      const snapshot = await this.accounts.queryCore<ProtocolContextSnapshot>('protocol.context', undefined, signal);
      const frozen: ProtocolContextSnapshot = Object.freeze({
        self: Object.freeze({ ...snapshot.self }),
        protocol: Object.freeze({ ...snapshot.protocol }),
        app: Object.freeze({ ...snapshot.app }),
      });
      this.cachedProtocolContext = { key: cacheKey, snapshot: frozen };
      return frozen;
    } catch (error) {
      throw mapProtocolRpcError(error, '无法获取协议上下文');
    }
  }

  private async sendPluginProtocolService<TReq, TResp>(
    manifest: ExtensionManifest,
    service: {
      readonly cmd: string;
      readonly timeoutMs?: number;
      readonly allowNonZeroRetCode?: boolean;
      build(input: TReq, ctx: ProtocolServiceContext): Uint8Array | Promise<Uint8Array>;
      parse(payload: Uint8Array, ctx: ProtocolParseContext): TResp | Promise<TResp>;
    },
    input: TReq,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<TResp> {
    assertPermission(manifest, 'protocol:send');
    if (!this.prefs.get().allowPluginProtocolPackets) {
      throw new AppError('forbidden', '未启用「允许插件收发底层协议包」，请在插件设置中开启');
    }
    const backend = this.accounts.getBackendState();
    if (backend.mode === 'remote' && backend.allowPluginProtocolPackets === false) {
      throw new AppError(
        'forbidden',
        '当前连接的远端服务未开启插件底层协议收发（需配置 --allow-plugin-protocol-packets）',
      );
    }

    const declared = manifest.protocolCommands ?? [];
    if (!declared.includes(service.cmd)) {
      throw new AppError(
        'forbidden',
        `插件「${manifest.name}」未在 manifest.json 的 protocolCommands 中声明命令「${service.cmd}」`,
      );
    }
    const check = checkProtocolCommandAllowed(service.cmd);
    if (!check.ok) {
      throw new AppError('forbidden', check.reason ?? `协议命令被禁止：${service.cmd}`);
    }

    const snapshot = await this.resolveProtocolContextSnapshot(options?.signal);
    const identity = this.createIdentityResolverFor(manifest);
    const serviceCtx: ProtocolServiceContext = Object.freeze({
      self: snapshot.self,
      protocol: snapshot.protocol,
      app: snapshot.app,
      identity,
    });

    const rawPayload = await service.build(input, serviceCtx);
    if (!(rawPayload instanceof Uint8Array)) {
      throw new AppError('bad_request', `协议服务 ${service.cmd} 的 build() 必须返回 Uint8Array`);
    }
    if (rawPayload.byteLength > maxProtocolPayloadBytes) {
      throw new AppError(
        'bad_request',
        `协议请求体超过上限（${rawPayload.byteLength} > ${maxProtocolPayloadBytes} 字节）`,
      );
    }

    const timeoutMs = clampProtocolTimeoutMs(options?.timeoutMs ?? service.timeoutMs);
    let rawResponse: RawSsoResponse;
    try {
      rawResponse = await this.accounts.mutateCore<RawSsoResponse>(
        'protocol.send',
        {
          pluginId: manifest.id,
          cmd: service.cmd,
          payload: rawPayload,
          timeoutMs,
        },
        options?.signal,
      );
    } catch (error) {
      throw mapProtocolRpcError(error, `发送协议包 ${service.cmd} 失败`);
    }

    const responseBytes = toUint8Array(rawResponse.response, `协议响应 ${service.cmd}`);
    if (rawResponse.retCode !== 0 && !service.allowNonZeroRetCode) {
      throw new ProtocolError({
        kind: 'sso',
        cmd: rawResponse.command || service.cmd,
        retCode: rawResponse.retCode,
        extra: rawResponse.extra ?? null,
      });
    }

    const parseCtx: ProtocolParseContext = Object.freeze({
      self: snapshot.self,
      protocol: snapshot.protocol,
      app: snapshot.app,
      identity,
      response: Object.freeze({
        cmd: rawResponse.command || service.cmd,
        sequence: rawResponse.sequence,
        retCode: rawResponse.retCode,
        extra: rawResponse.extra ?? null,
      }),
    });
    return await service.parse(responseBytes, parseCtx);
  }

  private registerPluginPushListener(
    pluginId: string,
    service: ProtocolPushService<unknown>,
    listener: (payload: unknown, ctx: ProtocolPushContext) => void | Promise<void>,
    identity: ProtocolIdentityResolver,
  ): Disposable {
    let state = this.protocolPushSubscriptions.get(pluginId);
    if (!state) {
      state = { entries: new Set(), commandsKey: '' };
      this.protocolPushSubscriptions.set(pluginId, state);
    }
    const entry: RegisteredProtocolPush = { cmd: service.cmd, service, listener, identity };
    state.entries.add(entry);
    this.syncPluginPushSubscription(pluginId);

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      const current = this.protocolPushSubscriptions.get(pluginId);
      if (!current) return;
      current.entries.delete(entry);
      this.syncPluginPushSubscription(pluginId);
    };
  }

  private syncAllPluginPushSubscriptions() {
    for (const pluginId of [...this.protocolPushSubscriptions.keys()]) {
      this.syncPluginPushSubscription(pluginId);
    }
  }

  private syncPluginPushSubscription(pluginId: string) {
    const state = this.protocolPushSubscriptions.get(pluginId);
    if (!state) return;

    const commands = [...new Set([...state.entries].map((entry) => entry.cmd))].sort();
    const shouldSubscribe = !this.disposed && commands.length > 0 && this.isProtocolPacketsEnabled();
    const nextKey = shouldSubscribe ? commands.join('\n') : '';

    if (state.commandsKey === nextKey) {
      if (state.entries.size === 0) this.protocolPushSubscriptions.delete(pluginId);
      return;
    }

    state.stopCore?.();
    state.stopCore = undefined;
    state.commandsKey = nextKey;

    if (!shouldSubscribe) {
      if (state.entries.size === 0) this.protocolPushSubscriptions.delete(pluginId);
      return;
    }

    state.stopCore = this.accounts.subscribeCore<RawSsoPushPacket>(
      'protocol.pushes',
      { pluginId, commands },
      {
        onData: (packet) => {
          void this.dispatchPluginPushPacket(pluginId, packet);
        },
        onError: (error) => {
          this.logger.warn(`Plugin ${pluginId} protocol push subscription error`, error);
        },
      },
    );
  }

  private async dispatchPluginPushPacket(pluginId: string, packet: RawSsoPushPacket) {
    if (this.disposed || !this.isProtocolPacketsEnabled()) return;
    const state = this.protocolPushSubscriptions.get(pluginId);
    if (!state || state.entries.size === 0) return;

    const matching = [...state.entries].filter((entry) => entry.cmd === packet.command);
    if (matching.length === 0) return;

    let snapshot: ProtocolContextSnapshot;
    try {
      snapshot = await this.resolveProtocolContextSnapshot();
    } catch (error) {
      this.logger.debug(`Skipping protocol push ${packet.command} for ${pluginId}: ${String(error)}`);
      return;
    }

    const payloadBytes = toUint8Array(packet.payload, `推送包 ${packet.command}`);
    const pushMeta = Object.freeze({
      cmd: packet.command,
      sequence: packet.sequence,
      handledInternally: packet.handledInternally,
    });

    for (const entry of matching) {
      const pushCtx: ProtocolPushContext = Object.freeze({
        self: snapshot.self,
        protocol: snapshot.protocol,
        app: snapshot.app,
        identity: entry.identity,
        push: pushMeta,
      });
      try {
        const parsed = await entry.service.parse(payloadBytes, pushCtx);
        await entry.listener(parsed, pushCtx);
      } catch (error) {
        this.logger.warn(`Plugin ${pluginId} protocol push handler for ${packet.command} failed`, error);
      }
    }
  }

  private computeAccountSnapshot(): ExtensionAccountSnapshot {
    const status = this.accounts.getStatus();
    const profileId = this.accounts.getAccountsState().activeId;
    const online = status.login === 'online';
    const self = online && status.uin !== undefined ? { uin: status.uin, nickname: status.nickname ?? '' } : null;
    return Object.freeze({ online, self, profileId });
  }

  private subscribeDomainEvent<K extends ExtensionDomainEventName>(
    extensionId: string,
    event: K,
    listener: (payload: ExtensionDomainEventMap[K]) => void,
  ): Disposable {
    let set = this.domainEventListeners.get(event);
    if (!set) {
      set = new Set();
      this.domainEventListeners.set(event, set);
    }
    const entry = { extensionId, listener: listener as (payload: unknown) => void };
    set.add(entry);
    this.syncDomainEventSubscriptions();

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      const current = this.domainEventListeners.get(event);
      current?.delete(entry);
      if (current && current.size === 0) {
        this.domainEventListeners.delete(event);
      }
      this.syncDomainEventSubscriptions();
    };
  }

  private emitDomainEvent<K extends ExtensionDomainEventName>(event: K, payload: ExtensionDomainEventMap[K]) {
    const listeners = this.domainEventListeners.get(event);
    if (!listeners || listeners.size === 0) return;
    for (const entry of [...listeners]) {
      try {
        entry.listener(payload);
      } catch (error) {
        this.logger.warn(`Extension ${entry.extensionId} domain event "${event}" listener threw`, error);
      }
    }
  }

  private hasChatDomainEventListeners() {
    for (const [event, set] of this.domainEventListeners) {
      if (event !== 'account:changed' && set.size > 0) return true;
    }
    return false;
  }

  private syncDomainEventSubscriptions() {
    if (this.disposed) return;

    const wantsAccount = (this.domainEventListeners.get('account:changed')?.size ?? 0) > 0;
    if (wantsAccount && !this.offAccountStatus) {
      this.lastAccountSnapshot = this.computeAccountSnapshot();
      const checkAndEmit = () => {
        const next = this.computeAccountSnapshot();
        const prev = this.lastAccountSnapshot;
        if (
          prev &&
          prev.online === next.online &&
          prev.profileId === next.profileId &&
          prev.self?.uin === next.self?.uin &&
          prev.self?.nickname === next.self?.nickname
        ) {
          return;
        }
        this.lastAccountSnapshot = next;
        this.emitDomainEvent('account:changed', next);
      };
      this.offAccountStatus = this.accounts.onStatusChange(checkAndEmit);
      this.offAccountProfiles = this.accounts.onAccountsChange(() => checkAndEmit());
    } else if (!wantsAccount && this.offAccountStatus) {
      this.offAccountStatus();
      this.offAccountStatus = undefined;
      this.offAccountProfiles?.();
      this.offAccountProfiles = undefined;
      this.lastAccountSnapshot = undefined;
    }

    const wantsCoreUpdates = this.hasChatDomainEventListeners();
    if (wantsCoreUpdates && !this.stopCoreUpdates) {
      this.stopCoreUpdates = this.accounts.subscribeCore<ChatUpdate>('updates', undefined, {
        onData: (update) => this.dispatchCoreUpdate(update),
        onError: (error) => {
          this.logger.warn('Main extension host core updates subscription error', error);
        },
      });
    } else if (!wantsCoreUpdates && this.stopCoreUpdates) {
      this.stopCoreUpdates();
      this.stopCoreUpdates = undefined;
    }
  }

  private dispatchCoreUpdate(update: ChatUpdate) {
    switch (update.type) {
      case 'conversation':
        this.emitDomainEvent('conversation:updated', { conversation: update.conversation });
        break;
      case 'conversation-deleted':
        this.emitDomainEvent('conversation:deleted', { peer: update.peer });
        break;
      case 'message':
        if (update.message.status === 'recalled') {
          this.emitDomainEvent('message:recalled', { peer: update.message.peer, message: update.message });
        } else if (update.message.outgoing && update.message.status === 'sent') {
          this.emitDomainEvent('message:sent', { peer: update.message.peer, message: update.message });
        } else if (!update.message.outgoing && update.message.status === 'sent') {
          this.emitDomainEvent('message:received', { peer: update.message.peer, message: update.message });
        }
        break;
      case 'reactions':
        this.emitDomainEvent('message:reaction', {
          peer: update.peer,
          seq: update.seq,
          reactions: update.reactions,
        });
        break;
      default:
        break;
    }
  }

  private createBundledContext(record: ExtensionRecord, bag: DisposableBag): BundledMainExtensionContext {
    const base = this.createExternalContext(record, bag);
    return {
      ...base,
      account: {
        ...base.account,
        isMock: this.accounts.getBackendState().mock,
        fetchQuickLoginCredentials: (signal) => this.accounts.fetchQuickLoginCredentials(signal),
      },
    };
  }

  private emitState() {
    const snapshot = this.getState();
    for (const listener of this.stateListeners) listener(snapshot);
  }

  private enqueueTransition<T>(task: () => Promise<T>) {
    const next = this.transitionQueue.catch(() => undefined).then(task);
    this.transitionQueue = next;
    return next;
  }

  private persistHostState() {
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

  private persistExtensionConfig(id: string, config: Record<string, unknown>) {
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

  private closeDevWatcher(id: string) {
    const entry = this.devWatchers.get(id);
    if (!entry) return false;
    this.devWatchers.delete(id);
    if (entry.timer) clearTimeout(entry.timer);
    for (const watcher of entry.watchers) {
      try {
        watcher.close();
      } catch {
        // Ignore errors while closing stale watchers.
      }
    }
    return true;
  }

  private openDevWatcher(id: string, record: ExtensionRecord) {
    const dir = record.externalDir;
    if (!dir) return false;
    const onChange = (_eventType: string, filename: string | Buffer | null) => {
      const name = typeof filename === 'string' ? filename : filename?.toString('utf8');
      if (shouldIgnoreDevWatchPath(name)) return;
      const entry = this.devWatchers.get(id);
      if (!entry || this.disposed) return;
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = setTimeout(() => {
        entry.timer = undefined;
        if (this.disposed || !this.prefs.get().developerMode) return;
        this.logger.info(`Dev plugin "${id}" changed; reloading`);
        void this.reloadOne(id).catch((error: unknown) => {
          this.logger.warn(`Auto-reload failed for dev plugin "${id}"`, error);
        });
      }, devWatchDebounceMs);
    };

    const watchers: FSWatcher[] = [];
    const preferRecursive = process.platform === 'darwin' || process.platform === 'win32';
    try {
      if (preferRecursive) {
        const watcher = watch(dir, { recursive: true }, onChange);
        watcher.on('error', (error) => {
          this.logger.warn(`Dev watcher error for "${id}"`, error);
        });
        watchers.push(watcher);
      } else {
        const watchDirs = new Set([dir]);
        const { manifest } = record.definition;
        for (const rel of [manifest.rendererEntry, manifest.stylesEntry]) {
          if (rel) watchDirs.add(dirname(resolve(dir, rel)));
        }
        if (record.externalMainPath) {
          watchDirs.add(dirname(record.externalMainPath));
        }
        for (const target of watchDirs) {
          const watcher = watch(target, onChange);
          watcher.on('error', (error) => {
            this.logger.warn(`Dev watcher error for "${id}" (${target})`, error);
          });
          watchers.push(watcher);
        }
      }
    } catch (error) {
      for (const watcher of watchers) {
        try {
          watcher.close();
        } catch {
          // Ignore cleanup errors.
        }
      }
      this.logger.warn(`Failed to start dev file watcher for "${id}" in ${dir}`, error);
      return false;
    }

    this.devWatchers.set(id, { dir, watchers });
    return true;
  }

  private syncDevWatchers(emitOnChange: boolean) {
    const devMode = !this.disposed && this.prefs.get().developerMode;
    const desired = new Map<string, ExtensionRecord>();
    if (devMode) {
      for (const [id, record] of this.records) {
        if (record.isDevLink && record.enabled && record.externalDir) {
          desired.set(id, record);
        }
      }
    }

    let changed = false;
    for (const [id, entry] of [...this.devWatchers.entries()]) {
      const target = desired.get(id);
      if (!target || target.externalDir !== entry.dir) {
        if (this.closeDevWatcher(id)) changed = true;
      }
    }
    for (const [id, record] of desired) {
      if (this.devWatchers.has(id)) continue;
      if (this.openDevWatcher(id, record)) changed = true;
    }

    if (changed && emitOnChange) {
      this.emitState();
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.stopCoreUpdates?.();
    this.stopCoreUpdates = undefined;
    this.offAccountStatus?.();
    this.offAccountStatus = undefined;
    this.offAccountProfiles?.();
    this.offAccountProfiles = undefined;
    this.domainEventListeners.clear();
    for (const state of this.protocolPushSubscriptions.values()) {
      state.stopCore?.();
      state.entries.clear();
    }
    this.protocolPushSubscriptions.clear();
    this.cachedProtocolContext = undefined;
    this.offPrefs?.();
    this.offPrefs = undefined;
    this.offBackendState?.();
    this.offBackendState = undefined;
    for (const id of [...this.devWatchers.keys()]) {
      this.closeDevWatcher(id);
    }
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
    await this.updater.dispose();
    await this.cleanupAllPendingInstalls();
    await this.writeQueue;
  }
}
