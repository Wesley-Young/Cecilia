/**
 * Wire/contract version for Cecilia's Plugin SDK.
 * Decoupled from Cecilia's app version; only increments on breaking changes to manifest or host APIs.
 */
export const pluginApiVersion = 1 as const;
export type PluginApiVersion = typeof pluginApiVersion;

/** Where an extension is distributed from. */
export type ExtensionSource = 'bundled' | 'external';

/** Capabilities an extension may request in its manifest. */
export const extensionPermissions = [
  'chat:read',
  'chat:write',
  'chat:raw',
  'contacts:read',
  'contacts:write',
  'identity:read',
  'media:read',
  'protocol:send',
  'protocol:receive',
  'network',
  'secrets',
  'storage',
  'cache',
  'notifications',
  'shell:ui',
] as const;
export type ExtensionPermission = (typeof extensionPermissions)[number];

/** Scope for persisted plugin key-value storage. */
export const extensionStorageScopes = ['global', 'profile'] as const;
export type ExtensionStorageScope = (typeof extensionStorageScopes)[number];

/** Managed cache categories cleaned alongside Cecilia's local storage controls. */
export const extensionCacheCategories = ['previews', 'media', 'data'] as const;
export type ExtensionCacheCategory = (typeof extensionCacheCategories)[number];

/** Shared metadata for a declarative plugin configuration field. */
export interface PluginConfigFieldBase {
  title: string;
  description?: string;
}

/** One declarative field in a plugin's `manifest.json` `configSchema`. */
export type PluginConfigField =
  | (PluginConfigFieldBase & {
      type: 'boolean';
      default?: boolean;
    })
  | (PluginConfigFieldBase & {
      type: 'string';
      default?: string;
      placeholder?: string;
      minLength?: number;
      maxLength?: number;
      monospace?: boolean;
      multiline?: boolean;
    })
  | (PluginConfigFieldBase & {
      type: 'number';
      default?: number;
      min?: number;
      max?: number;
      step?: number;
    })
  | (PluginConfigFieldBase & {
      type: 'enum';
      default?: string;
      options: readonly { value: string; label: string }[];
    })
  | (PluginConfigFieldBase & {
      type: 'secret';
      placeholder?: string;
    })
  | (PluginConfigFieldBase & {
      type: 'string-list';
      default?: readonly string[];
      placeholder?: string;
      maxItems?: number;
    });

/** Declarative configuration schema rendered automatically by Cecilia's plugin settings dialog. */
export type PluginConfigSchema = Readonly<Record<string, PluginConfigField>>;

/** Isolated key-value storage bucket for one plugin and scope (`global` or `profile`). */
export interface ExtensionStorageArea {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  keys(prefix?: string): Promise<string[]>;
  clear(): Promise<void>;
}

/** Dual-scope key-value storage exposed to extensions declaring the `storage` permission. */
export interface ExtensionStorage {
  /** Shared across all accounts on this device. */
  readonly global: ExtensionStorageArea;
  /** Isolated per active account profile (`uin-<qq>` or `mock`). */
  readonly profile: ExtensionStorageArea;
}

export interface ExtensionCacheSetOptions {
  category?: ExtensionCacheCategory;
  /** Optional relative expiration in milliseconds. */
  ttlMs?: number;
}

/** Managed JSON-serializable cache exposed to extensions declaring the `cache` permission. */
export interface ExtensionCache {
  get<T = unknown>(key: string, category?: ExtensionCacheCategory): Promise<T | undefined>;
  set(key: string, value: unknown, options?: ExtensionCacheSetOptions): Promise<void>;
  delete(key: string, category?: ExtensionCacheCategory): Promise<void>;
  clear(category?: ExtensionCacheCategory): Promise<void>;
}

/** Validation pattern for plugin identifiers. */
export const extensionIdPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** Validation pattern for extension RPC method names. */
export const extensionMethodPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;

/** Validation pattern for GitHub `owner/name` repository identifiers. */
export const githubRepoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** Conventional filename for an external plugin's optional monochrome SVG icon at the plugin root. */
export const pluginIconFilename = 'icon.svg' as const;

/** Maximum accepted byte size for an external plugin's `icon.svg` (32 KiB). */
export const maxPluginIconBytes = 32 * 1024;

/** Declarative update source configured in an external plugin's `manifest.json`. */
export type ExternalPluginUpdateConfig =
  | {
      provider: 'github-release';
      /** GitHub repository in `owner/name` format. */
      repo: string;
      /** Optional release asset filename glob (e.g. `my-plugin-*.zip`). */
      assetPattern?: string;
      /** Include non-draft GitHub prereleases when checking for updates (default `false`). */
      includePrerelease?: boolean;
    }
  | {
      provider: 'json';
      /** HTTPS URL pointing to a static JSON update feed. */
      url: string;
    };

/** Expected payload returned by a `provider: "json"` static update feed. */
export interface ExternalPluginJsonUpdateFeed {
  version: string;
  downloadUrl: string;
  sha256?: string;
  changelog?: string;
  releaseUrl?: string;
  apiVersion?: number;
  minCeciliaVersion?: string;
}

/**
 * Schema of an external plugin's `manifest.json` file on disk.
 * Validated by Cecilia's main-process extension host before previewing or loading a plugin.
 */
export interface ExternalPluginManifest {
  apiVersion: PluginApiVersion;
  id: string;
  name: string;
  description?: string;
  version: string;
  author?: string;
  /** Minimum Cecilia host version (SemVer) required by this plugin. */
  minCeciliaVersion?: string;
  permissions?: readonly ExtensionPermission[];
  /** Exact SSO commands this plugin may send via `ctx.protocol.send` (required when requesting `protocol:send`). */
  protocolCommands?: readonly string[];
  /** Exact SSO push commands this plugin may subscribe to via `ctx.protocol.onPush` (required when requesting `protocol:receive`). */
  protocolPushCommands?: readonly string[];
  /** Relative path to the main-process entrypoint (`.mjs`, `.js`, or `.cjs`). */
  main?: string;
  /** Relative path to the renderer-process ESM entrypoint (`.mjs` or `.js`). */
  renderer?: string;
  /** Relative path to an optional renderer stylesheet (`.css`) auto-mounted while the plugin is active. */
  styles?: string;
  defaultConfig?: Record<string, unknown>;
  /** Optional declarative settings schema rendered automatically by Cecilia's plugin settings dialog. */
  configSchema?: PluginConfigSchema;
  /** Optional declarative update source managed by Cecilia's host updater. */
  update?: ExternalPluginUpdateConfig;
}

/** Static metadata describing a loaded extension, shared across main and renderer processes. */
export interface ExtensionManifest {
  id: string;
  name: string;
  description: string;
  version: string;
  author?: string;
  /** Minimum Cecilia host version (SemVer) required by this plugin. */
  minCeciliaVersion?: string;
  source: ExtensionSource;
  /** Always-on foundational extension (never disabled by `--no-plugins`). */
  essential: boolean;
  /** Whether the user can toggle this extension on or off in settings. */
  toggleable: boolean;
  defaultEnabled: boolean;
  permissions: readonly ExtensionPermission[];
  /** Exact SSO commands declared for `ctx.protocol.send`. */
  protocolCommands?: readonly string[];
  /** Exact SSO push commands declared for `ctx.protocol.onPush`. */
  protocolPushCommands?: readonly string[];
  /** Optional declarative settings schema rendered automatically by Cecilia's plugin settings dialog. */
  configSchema?: PluginConfigSchema;
  /** Optional declarative update source for external plugins. */
  update?: ExternalPluginUpdateConfig;
  /** Whether an external plugin declares a main-process code entrypoint (`main`). */
  hasMainEntry?: boolean;
  /** Relative renderer entry path (e.g. `renderer.mjs`) served via `app://cecilia/ext-plugins/<id>/...` for external plugins. */
  rendererEntry?: string;
  /** Relative stylesheet path (e.g. `styles.css`) auto-mounted into the renderer while active. */
  stylesEntry?: string;
  /** Whether an external plugin provides a validated monochrome `icon.svg` at its root directory. */
  hasIcon?: boolean;
  /** Monotonic revision incremented on reload/reinstall so dynamic ESM imports bypass module caches. */
  revision?: number;
}

/** Event pushed from an extension's main entrypoint to its renderer entrypoint. */
export interface ExtensionEvent {
  event: string;
  payload?: unknown;
}

export {
  type AnyRpcContract,
  type NormalizedRpcContract,
  type RpcContract,
  type RpcContractDefinition,
  type RpcProcedureDef,
  type RpcProcedureInput,
  type RpcProcedureOutput,
  RpcValidationError,
  type StandardSchemaIssue,
  type StandardSchemaV1,
} from './rpc.ts';

/** Cleanup callback returned by extension registrations. */
export type Disposable = () => void;

/** Collects cleanup callbacks for one extension instance and releases them in reverse registration order. */
export class DisposableBag {
  private readonly items: Disposable[] = [];
  private disposed = false;

  add(disposable: Disposable): Disposable {
    if (this.disposed) {
      try {
        disposable();
      } catch {
        // Ignore errors when immediately disposing after deactivation.
      }
      return () => {};
    }
    this.items.push(disposable);
    return () => {
      const index = this.items.indexOf(disposable);
      if (index !== -1) this.items.splice(index, 1);
      disposable();
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    while (this.items.length > 0) {
      const item = this.items.pop();
      try {
        item?.();
      } catch {
        // Isolate cleanup errors so remaining resources still release.
      }
    }
  }
}

/** Identity helper providing type checking and autocompletion when authoring a plugin manifest in TypeScript. */
export function defineManifest(manifest: ExternalPluginManifest): ExternalPluginManifest {
  return manifest;
}
