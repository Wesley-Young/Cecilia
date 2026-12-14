import type { QuickLoginCredentials } from '@acidify/cecilia-core/model/login';
import { type Disposable, DisposableBag } from '@acidify/cecilia-plugin-sdk';
import type {
  BeforeNotifyHook,
  BeforeNotifyInput,
  BeforeNotifyResult,
  ExtensionCacheCategory,
  ExtensionLogger,
  ExtensionMenuItemInput,
  MainExtensionContext,
  MainExtensionDefinition,
  MainExtensionModule,
  MainExtensionRpcHandler,
} from '@acidify/cecilia-plugin-sdk/main';

export {
  type BeforeNotifyHook,
  type BeforeNotifyInput,
  type BeforeNotifyResult,
  type Disposable,
  DisposableBag,
  type ExtensionCacheCategory,
  type ExtensionLogger,
  type ExtensionMenuItemInput,
  type MainExtensionContext,
  type MainExtensionDefinition,
  type MainExtensionModule,
  type MainExtensionRpcHandler,
};

/** Internal host-extended context available only to bundled extensions for internal host integrations. */
export interface BundledMainExtensionContext extends MainExtensionContext {
  readonly secrets: MainExtensionContext['secrets'] & {
    /** Copies a legacy top-level secret key into this extension's isolated namespace once, if not yet migrated. */
    migrateLegacyKey(legacyKey: string, targetKey: string): Promise<void>;
  };
  readonly account: MainExtensionContext['account'] & {
    /** Whether the app is running against the mock client. */
    readonly isMock: boolean;
    /** Fetches fresh `0x773_0` channel cipher and `0x102a_1` clientKey from the active account backend. */
    fetchQuickLoginCredentials(signal?: AbortSignal): Promise<QuickLoginCredentials>;
  };
}

/** Main-process definition for a bundled extension (may optionally access `BundledMainExtensionContext`). */
export interface BundledMainExtensionDefinition extends Omit<MainExtensionDefinition, 'activate'> {
  activate?: (ctx: BundledMainExtensionContext) => void | Promise<void>;
}
