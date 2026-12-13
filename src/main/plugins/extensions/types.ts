import type { Logger } from '@fraqjs/kernel';

import type { AccountStatus } from '#account/control.ts';
import type { MessageAlert } from '#core/model/alert.ts';
import type { ExtensionManifest } from '#core/model/extension.ts';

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

export type MainExtensionRpcHandler<TInput = unknown, TOutput = unknown> = (
  input: TInput,
  signal: AbortSignal,
) => TOutput | Promise<TOutput>;

export type ExtensionCacheCategory = 'previews';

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
  label: string;
  click: () => void | Promise<void>;
}

/** Capability facade handed to an extension's main-process `activate()` entrypoint. */
export interface MainExtensionContext {
  readonly id: string;
  readonly manifest: ExtensionManifest;
  readonly logger: Logger;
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

  readonly net: {
    fetch(url: string, init?: RequestInit): Promise<Response>;
  };

  readonly secrets: {
    get(key: string): Promise<string | undefined>;
    set(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
    /** Copies a legacy top-level secret key into this extension's isolated namespace once, if not yet migrated. */
    migrateLegacyKey(legacyKey: string, targetKey: string): Promise<void>;
  };

  readonly cache: {
    readonly dir: string;
    registerCleaner(
      category: ExtensionCacheCategory,
      cleaner: () => Promise<void>,
      getPaths: () => readonly string[],
    ): Disposable;
  };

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
  };

  readonly account: {
    getStatus(): AccountStatus;
    onStatusChange(listener: (status: AccountStatus) => void): Disposable;
  };
}

/** Bundled or dynamically loaded main-process extension definition. */
export interface MainExtensionDefinition {
  manifest: ExtensionManifest;
  defaultConfig?: Record<string, unknown>;
  activate?: (ctx: MainExtensionContext) => void | Promise<void>;
  deactivate?: () => void | Promise<void>;
}
