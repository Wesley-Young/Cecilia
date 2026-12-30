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
  ProtocolIdentityResolver,
  ProtocolParseContext,
  ProtocolPushContext,
  ProtocolPushService,
  ProtocolSendOptions,
  ProtocolService,
  ProtocolServiceContext,
  ReadableMediaTarget,
  ResolvableMediaSegment,
  ResolveUidOptions,
  ResolveUinOptions,
} from '@acidify/cecilia-plugin-sdk/main';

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
  type ProtocolIdentityResolver,
  type ProtocolParseContext,
  type ProtocolPushContext,
  type ProtocolPushService,
  type ProtocolSendOptions,
  type ProtocolService,
  type ProtocolServiceContext,
  type ReadableMediaTarget,
  type ResolvableMediaSegment,
  type ResolveUidOptions,
  type ResolveUinOptions,
};

/** Internal host-extended context available only to bundled extensions for internal host integrations. */
export interface BundledMainExtensionContext extends MainExtensionContext {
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
