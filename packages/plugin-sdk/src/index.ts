/**
 * Wire/contract version for Cecilia's Plugin SDK.
 * Decoupled from Cecilia's app version; only increments on breaking changes to manifest or host APIs.
 */
export const pluginApiVersion = 1 as const;
export type PluginApiVersion = typeof pluginApiVersion;

/** Where an extension is distributed from. */
export type ExtensionSource = 'bundled' | 'external';

/** Capabilities an extension may request in its manifest. */
export const extensionPermissions = ['network', 'secrets', 'storage', 'cache'] as const;
export type ExtensionPermission = (typeof extensionPermissions)[number];

/** Validation pattern for plugin identifiers. */
export const extensionIdPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** Validation pattern for extension RPC method names. */
export const extensionMethodPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;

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
  permissions?: readonly ExtensionPermission[];
  /** Relative path to the main-process entrypoint (`.mjs`, `.js`, or `.cjs`). */
  main?: string;
  /** Relative path to the renderer-process ESM entrypoint (`.mjs` or `.js`). */
  renderer?: string;
  /** Relative path to an optional renderer stylesheet (`.css`) auto-mounted while the plugin is active. */
  styles?: string;
  defaultConfig?: Record<string, unknown>;
}

/** Static metadata describing a loaded extension, shared across main and renderer processes. */
export interface ExtensionManifest {
  id: string;
  name: string;
  description: string;
  version: string;
  author?: string;
  source: ExtensionSource;
  /** Always-on foundational extension (never disabled by `--no-plugins`). */
  essential: boolean;
  /** Whether the user can toggle this extension on or off in settings. */
  toggleable: boolean;
  defaultEnabled: boolean;
  permissions: readonly ExtensionPermission[];
  /** Whether an external plugin declares a main-process code entrypoint (`main`). */
  hasMainEntry?: boolean;
  /** Relative renderer entry path (e.g. `renderer.mjs`) served via `app://cecilia/ext-plugins/<id>/...` for external plugins. */
  rendererEntry?: string;
  /** Relative stylesheet path (e.g. `styles.css`) auto-mounted into the renderer while active. */
  stylesEntry?: string;
  /** Monotonic revision incremented on reload/reinstall so dynamic ESM imports bypass module caches. */
  revision?: number;
}

/** Event pushed from an extension's main entrypoint to its renderer entrypoint. */
export interface ExtensionEvent {
  event: string;
  payload?: unknown;
}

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
