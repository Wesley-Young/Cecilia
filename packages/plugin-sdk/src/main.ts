import type {
  Disposable,
  DisposableBag,
  ExtensionCache,
  ExtensionCacheCategory,
  ExtensionManifest,
  ExtensionStorage,
} from './index.ts';
import type { AccountStatus, MessageAlert } from './model.ts';

export type { ExtensionCache, ExtensionCacheCategory, ExtensionStorage };

/** Minimal structured logger handed to main-process extensions (structurally compatible with `@fraqjs/kernel` Logger). */
export interface ExtensionLogger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string, error?: unknown): void;
  error(message: string, error?: unknown): void;
}

export type MainExtensionRpcHandler<TInput = unknown, TOutput = unknown> = (
  input: TInput,
  signal: AbortSignal,
) => TOutput | Promise<TOutput>;

export interface BeforeNotifyInput {
  readonly alert: MessageAlert;
  readonly count: number;
  readonly showPreview: boolean;
  title: string;
  body: string;
  silent: boolean;
}

export type BeforeNotifyResult =
  | undefined
  | {
      cancel?: boolean;
      title?: string;
      body?: string;
      silent?: boolean;
    };

export type BeforeNotifyHook = (input: BeforeNotifyInput) => BeforeNotifyResult | Promise<BeforeNotifyResult>;

export interface ExtensionMenuItemInput {
  id: string;
  type?: 'normal' | 'checkbox' | 'separator';
  label?: string;
  enabled?: boolean;
  checked?: boolean;
  accelerator?: string;
  submenu?: readonly ExtensionMenuItemInput[];
  click?: () => void | Promise<void>;
}

/** Main-process cache facade combining managed KV cache with optional custom disk cache cleaners. */
export interface MainExtensionCache extends ExtensionCache {
  readonly dir: string;
  registerCleaner(
    category: ExtensionCacheCategory,
    cleaner: () => Promise<void>,
    getPaths: () => readonly string[],
  ): Disposable;
}

/** Capability facade handed to an extension's main-process `activate()` entrypoint. */
export interface MainExtensionContext {
  readonly id: string;
  readonly manifest: ExtensionManifest;
  readonly logger: ExtensionLogger;
  readonly userAgent: string;
  readonly subscriptions: DisposableBag;

  readonly rpc: {
    handle<TInput = unknown, TOutput = unknown>(
      method: string,
      handler: MainExtensionRpcHandler<TInput, TOutput>,
    ): Disposable;
    emit(event: string, payload?: unknown): void;
  };

  readonly config: {
    get<T extends Record<string, unknown> = Record<string, unknown>>(): T;
    update(patch: Record<string, unknown>): Promise<Record<string, unknown>>;
    onChange(listener: (config: Record<string, unknown>) => void): Disposable;
  };

  readonly storage: ExtensionStorage;

  readonly net: {
    fetch(url: string, init?: RequestInit): Promise<Response>;
  };

  readonly secrets: {
    get(key: string): Promise<string | undefined>;
    set(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
  };

  readonly cache: MainExtensionCache;

  readonly notifications: {
    onBeforeNotify(hook: BeforeNotifyHook): Disposable;
  };

  readonly menu: {
    addItem(item: ExtensionMenuItemInput): Disposable;
  };

  readonly tray: {
    addMenuItem(item: ExtensionMenuItemInput): Disposable;
  };

  readonly window: {
    insertCSS(css: string): Disposable;
    focus(): void;
  };

  readonly account: {
    getStatus(): AccountStatus;
    onStatusChange(listener: (status: AccountStatus) => void): Disposable;
  };
}

/** Exports expected from an external plugin's main-process entry module (`main` in `manifest.json`). */
export interface MainExtensionModule {
  activate?: (ctx: MainExtensionContext) => void | Promise<void>;
  deactivate?: () => void | Promise<void>;
}

/** Full main-process extension definition including manifest metadata (used by bundled extensions and host internals). */
export interface MainExtensionDefinition extends MainExtensionModule {
  manifest: ExtensionManifest;
  defaultConfig?: Record<string, unknown>;
}

/** Identity helper providing type checking and autocompletion for an external plugin's main-process entry module. */
export function defineMainPlugin(plugin: MainExtensionModule): MainExtensionModule {
  return plugin;
}
