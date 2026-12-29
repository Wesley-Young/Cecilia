import type { ChatEvents } from '@acidify/cecilia-core/model/events';
import type { QuickLoginCredentials } from '@acidify/cecilia-core/model/login';
import { type Disposable, DisposableBag } from '@acidify/cecilia-plugin-sdk';
import type {
  BeforeNotifyHook,
  BeforeNotifyInput,
  BeforeNotifyResult,
  ExtensionAccountSnapshot,
  ExtensionCacheCategory,
  ExtensionDomainEventMap,
  ExtensionDomainEventName,
  ExtensionLogger,
  ExtensionMenuItemInput,
  MainChatSendOptions,
  MainExtensionContext,
  MainExtensionDefinition,
  MainExtensionModule,
  MainExtensionRpcHandler,
  MainExtensionStorage,
  MediaReadOptions,
  MediaReadResult,
  MessageAroundOptions,
  MessageAroundPage,
  MessageSearchOptions,
  MessageSearchPage,
  ReadableMediaTarget,
  ResolvableMediaSegment,
} from '@acidify/cecilia-plugin-sdk/main';

import type { NotificationPrefs } from '#main/plugins/prefs/service.ts';

export {
  type BeforeNotifyHook,
  type BeforeNotifyInput,
  type BeforeNotifyResult,
  type Disposable,
  DisposableBag,
  type ExtensionAccountSnapshot,
  type ExtensionCacheCategory,
  type ExtensionDomainEventMap,
  type ExtensionDomainEventName,
  type ExtensionLogger,
  type ExtensionMenuItemInput,
  type MainChatSendOptions,
  type MainExtensionContext,
  type MainExtensionDefinition,
  type MainExtensionModule,
  type MainExtensionRpcHandler,
  type MainExtensionStorage,
  type MediaReadOptions,
  type MediaReadResult,
  type MessageAroundOptions,
  type MessageAroundPage,
  type MessageSearchOptions,
  type MessageSearchPage,
  type ReadableMediaTarget,
  type ResolvableMediaSegment,
};

/** Internal host-extended context available only to bundled extensions for internal host integrations. */
export interface BundledMainExtensionContext extends MainExtensionContext {
  readonly account: MainExtensionContext['account'] & {
    /** Whether the app is running against the mock client. */
    readonly isMock: boolean;
    onMailReceived(listener: (mail: ChatEvents['client/mail'], prefs: NotificationPrefs) => void): Disposable;
    /** Fetches fresh `0x773_0` channel cipher and `0x102a_1` clientKey from the active account backend. */
    fetchQuickLoginCredentials(signal?: AbortSignal): Promise<QuickLoginCredentials>;
  };
}

/** Main-process definition for a bundled extension (may optionally access `BundledMainExtensionContext`). */
export interface BundledMainExtensionDefinition extends Omit<MainExtensionDefinition, 'activate'> {
  activate?: (ctx: BundledMainExtensionContext) => void | Promise<void>;
}
