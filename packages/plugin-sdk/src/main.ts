import type {
  Disposable,
  DisposableBag,
  ExtensionCache,
  ExtensionCacheCategory,
  ExtensionManifest,
  ExtensionStorage,
} from './index.ts';
import type {
  AccountStatus,
  ChatMessage,
  Conversation,
  ExtensionAccountSnapshot,
  ExtensionDomainEventMap,
  ExtensionDomainEventName,
  ForwardedMessage,
  Friend,
  Group,
  GroupMember,
  MediaReadOptions,
  MediaReadResult,
  MessageAlert,
  MessageAroundOptions,
  MessageAroundPage,
  MessagePage,
  MessageSearchOptions,
  MessageSearchPage,
  OutgoingContentSegment,
  Peer,
  ReadableMediaTarget,
  ResolvableMediaSegment,
} from './model.ts';
import type {
  OidbCommandPrefix,
  OidbParseContext,
  OidbResponseMeta,
  OidbServiceOptions,
  ProtocolError,
  ProtocolIdentityResolver,
  ProtocolParseContext,
  ProtocolPushContext,
  ProtocolPushMeta,
  ProtocolPushService,
  ProtocolPushServiceOptions,
  ProtocolResponseMeta,
  ProtocolSendOptions,
  ProtocolService,
  ProtocolServiceContext,
  ProtocolServiceOptions,
  ResolveUidOptions,
  ResolveUinOptions,
} from './protocol.ts';

export type {
  ExtensionAccountSnapshot,
  ExtensionCache,
  ExtensionCacheCategory,
  ExtensionDomainEventMap,
  ExtensionDomainEventName,
  ExtensionStorage,
  MediaReadOptions,
  MediaReadResult,
  MessageAroundOptions,
  MessageAroundPage,
  MessageSearchOptions,
  MessageSearchPage,
  OidbCommandPrefix,
  OidbParseContext,
  OidbResponseMeta,
  OidbServiceOptions,
  ProtocolError,
  ProtocolIdentityResolver,
  ProtocolParseContext,
  ProtocolPushContext,
  ProtocolPushMeta,
  ProtocolPushService,
  ProtocolPushServiceOptions,
  ProtocolResponseMeta,
  ProtocolSendOptions,
  ProtocolService,
  ProtocolServiceContext,
  ProtocolServiceOptions,
  ReadableMediaTarget,
  ResolvableMediaSegment,
  ResolveUidOptions,
  ResolveUinOptions,
};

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

/** Main-process storage facade extending KV storage with persistent file directories (not wiped by cache clearing). */
export interface MainExtensionStorage extends ExtensionStorage {
  /** Requires `storage`. Returns a persistent device-wide directory dedicated to this plugin's files (e.g. SQLite/JSONL). */
  getGlobalDir(): string;
  /** Requires `storage`. Returns a persistent per-account directory for the active profile, or `null` when none is active. */
  getProfileDir(): string | null;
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

/** Options for sending a message from a main-process extension via `ctx.chat.send`. */
export interface MainChatSendOptions {
  reply?: number | null;
  signal?: AbortSignal;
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

  readonly storage: MainExtensionStorage;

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
    getActiveProfileId(): string | null;
    getSnapshot(): ExtensionAccountSnapshot;
  };

  readonly chat: {
    /** Requires `chat:read`. */
    listConversations(signal?: AbortSignal): Promise<Conversation[]>;
    /** Requires `chat:read`. */
    getConversation(peer: Peer, signal?: AbortSignal): Promise<Conversation | null>;
    /** Requires `chat:read`. */
    getMessages(peer: Peer, options?: { cursor?: number | null; signal?: AbortSignal }): Promise<MessagePage>;
    /** Requires `chat:read`. */
    getMessagesAround(
      peer: Peer,
      seq: number,
      options?: MessageAroundOptions & { signal?: AbortSignal },
    ): Promise<MessageAroundPage>;
    /** Requires `chat:read`. */
    searchMessages(options: MessageSearchOptions & { signal?: AbortSignal }): Promise<MessageSearchPage>;
    /** Requires `chat:read`. Fetches the messages inside a merged forward bundle by its `resId`. */
    getForwardedMessages(resId: string, signal?: AbortSignal): Promise<ForwardedMessage[]>;
    /**
     * Requires `chat:write`. Sends directly through the active account backend without depending on a renderer window
     * (does not invoke renderer-only `beforeSend` composer hooks).
     */
    send(peer: Peer, content: OutgoingContentSegment[], options?: MainChatSendOptions): Promise<ChatMessage>;
    /** Requires `chat:write`. */
    toggleReaction(
      peer: Peer,
      seq: number,
      code: string,
      type: number,
      isAdd: boolean,
      signal?: AbortSignal,
    ): Promise<void>;
    /** Requires `chat:write`. */
    recall(peer: Peer, seq: number, signal?: AbortSignal): Promise<void>;
    /** Requires `chat:write`. Repeats an existing message (`+1`) in a group chat. */
    repeat(peer: Peer, messageId: number, signal?: AbortSignal): Promise<ChatMessage>;
    /** Requires `chat:raw`. Fetches the raw server Protobuf bytes for a message by peer and sequence number. */
    getRawMessage(peer: Peer, seq: number, signal?: AbortSignal): Promise<Uint8Array>;
  };

  readonly contacts: {
    /** Requires `contacts:read`. */
    listFriends(signal?: AbortSignal): Promise<Friend[]>;
    /** Requires `contacts:read`. */
    getFriend(uin: number, signal?: AbortSignal): Promise<Friend | null>;
    /** Requires `contacts:read`. */
    listGroups(signal?: AbortSignal): Promise<Group[]>;
    /** Requires `contacts:read`. */
    getGroup(uin: number, signal?: AbortSignal): Promise<Group | null>;
    /** Requires `contacts:read`. */
    getGroupMembers(groupUin: number, signal?: AbortSignal): Promise<GroupMember[]>;
  };

  /** Bidirectional `uin <-> uid` identity lookup (requires `identity:read`). */
  readonly identity: ProtocolIdentityResolver;

  /**
   * Low-level SSO/OIDB protocol gateway gated by explicit user preference, manifest command allowlists,
   * and account-side denylists & rate limits.
   */
  readonly protocol: {
    /** Reports whether the host user setting currently allows plugin protocol packet send/receive. */
    isEnabled(): boolean;
    /**
     * Requires `protocol:send`, `service.cmd` declared in `manifest.protocolCommands`, and the host
     * protocol-packet setting enabled.
     */
    send<TReq, TResp>(
      service: ProtocolService<TReq, TResp>,
      ...args: TReq extends void
        ? [input?: TReq, options?: ProtocolSendOptions]
        : [input: TReq, options?: ProtocolSendOptions]
    ): Promise<TResp>;
    /**
     * Requires `protocol:receive`, `service.cmd` declared in `manifest.protocolPushCommands`, and the host
     * protocol-packet setting enabled.
     */
    onPush<TPayload>(
      service: ProtocolPushService<TPayload>,
      listener: (payload: TPayload, ctx: ProtocolPushContext) => void | Promise<void>,
    ): Disposable;
  };

  readonly media: {
    /** Requires `media:read`. Resolves a temporary media URL for an image, video, record, or file segment. */
    resolveUrl(
      segment: ResolvableMediaSegment,
      context?: { peer?: Peer; outgoing?: boolean; signal?: AbortSignal },
    ): Promise<string | null>;
    /** Requires `media:read`. Reads bounded binary content for a media target, reusing host caches when available. */
    read(target: ReadableMediaTarget, options?: MediaReadOptions): Promise<MediaReadResult>;
  };

  readonly events: {
    /** Subscribes to live domain events (`account:changed` needs no extra permission; chat events require `chat:read`). */
    on<K extends ExtensionDomainEventName>(
      event: K,
      listener: (payload: ExtensionDomainEventMap[K]) => void,
    ): Disposable;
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
