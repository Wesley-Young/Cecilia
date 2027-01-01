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
  FriendCategory,
  FriendCategoryMembersResult,
  Group,
  GroupCategoriesState,
  GroupMember,
  LocalMessageCountOptions,
  LocalMessageNoticeSummary,
  LocalMessagePeerCount,
  LocalMessagePeerCountOptions,
  LocalMessageScanCursor,
  LocalMessageScanOptions,
  LocalMessageScanOrder,
  LocalMessageScanPage,
  LocalMessageSummary,
  MediaReadOptions,
  MediaReadResult,
  MessageAlert,
  MessageAroundOptions,
  MessageAroundPage,
  MessagePage,
  MessageSearchOptions,
  MessageSearchPage,
  MessageSearchSender,
  OutgoingContentSegment,
  Peer,
  ReadableMediaTarget,
  ResolvableMediaSegment,
  SearchActiveDatesOptions,
  SearchActiveDatesResult,
  SearchDateWindow,
  UserProfile,
  VoiceCodecSampleRate,
  VoiceDecodeFormat,
  VoiceDecodeOptions,
  VoiceDecodeResult,
  VoiceEncodeOptions,
  VoiceEncodeResult,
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
import {
  type AnyRpcContract,
  type MainRpcInputValidator,
  type RpcEventEmitArgs,
  type RpcProcedureDef,
  type RpcProcedureInput,
  type RpcProcedureOutput,
  validateRpcInput,
} from './rpc.ts';

export type {
  ExtensionAccountSnapshot,
  ExtensionCache,
  ExtensionCacheCategory,
  ExtensionDomainEventMap,
  ExtensionDomainEventName,
  ExtensionStorage,
  LocalMessageCountOptions,
  LocalMessageNoticeSummary,
  LocalMessagePeerCount,
  LocalMessagePeerCountOptions,
  LocalMessageScanCursor,
  LocalMessageScanOptions,
  LocalMessageScanOrder,
  LocalMessageScanPage,
  LocalMessageSummary,
  MediaReadOptions,
  MediaReadResult,
  MessageAroundOptions,
  MessageAroundPage,
  MessageSearchOptions,
  MessageSearchPage,
  MessageSearchSender,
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
  SearchActiveDatesOptions,
  SearchActiveDatesResult,
  SearchDateWindow,
  UserProfile,
  VoiceCodecSampleRate,
  VoiceDecodeFormat,
  VoiceDecodeOptions,
  VoiceDecodeResult,
  VoiceEncodeOptions,
  VoiceEncodeResult,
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
    /**
     * Requires `chat:read`. Loads locally persisted messages by their local row IDs within `peer`, ordered
     * chronologically (at most 100 unique IDs per call).
     */
    getMessagesByIds(peer: Peer, ids: readonly number[], signal?: AbortSignal): Promise<ChatMessage[]>;
    /** Requires `chat:read`. */
    searchMessages(options: MessageSearchOptions & { signal?: AbortSignal }): Promise<MessageSearchPage>;
    /**
     * Requires `chat:read`. Bulk read-only cursor scan over locally persisted messages without triggering server
     * history fetches (up to 500 rows per page).
     */
    scanLocalMessages(options?: LocalMessageScanOptions & { signal?: AbortSignal }): Promise<LocalMessageScanPage>;
    /**
     * Requires `chat:read`. Counts locally persisted messages matching the given filters without triggering server
     * history fetches (matches `scanLocalMessages` SQL filters; server deleted placeholders are not excluded).
     */
    countLocalMessages(options?: LocalMessageCountOptions & { signal?: AbortSignal }): Promise<number>;
    /**
     * Requires `chat:read`. Counts locally persisted messages grouped by conversation peer, ordered by descending
     * count (matches `scanLocalMessages` SQL filters; server deleted placeholders are not excluded).
     */
    countLocalMessagesByPeer(
      options?: LocalMessagePeerCountOptions & { signal?: AbortSignal },
    ): Promise<LocalMessagePeerCount[]>;
    /** Requires `chat:read`. Lists distinct speakers with locally stored messages in `peer`, most recent first. */
    listSearchSenders(peer: Peer, signal?: AbortSignal): Promise<MessageSearchSender[]>;
    /**
     * Requires `chat:read`. Returns earliest/latest local message timestamps and active local-day keys for a peer
     * across the requested day windows.
     */
    getSearchActiveDates(
      options: SearchActiveDatesOptions & { signal?: AbortSignal },
    ): Promise<SearchActiveDatesResult>;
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
    /** Requires `contacts:read`. Lists all server friend categories in display order. */
    listFriendCategories(signal?: AbortSignal): Promise<FriendCategory[]>;
    /** Requires `contacts:read`. */
    listGroups(signal?: AbortSignal): Promise<Group[]>;
    /** Requires `contacts:read`. */
    getGroup(uin: number, signal?: AbortSignal): Promise<Group | null>;
    /** Requires `contacts:read`. */
    getGroupMembers(groupUin: number, signal?: AbortSignal): Promise<GroupMember[]>;
    /**
     * Requires `contacts:read`. Returns the currently cached member list for `groupUin`, or `null` when not yet
     * loaded in memory (never triggers a server fetch).
     */
    getCachedGroupMembers(groupUin: number, signal?: AbortSignal): Promise<GroupMember[] | null>;
    /**
     * Requires `contacts:read`. Lists group UINs whose member lists are currently cached in memory (never triggers a
     * server fetch).
     */
    listCachedMemberGroups(signal?: AbortSignal): Promise<number[]>;
    /** Requires `contacts:read`. Fetches a QQ user's public profile (friend or non-friend). */
    getUserProfile(uin: number, signal?: AbortSignal): Promise<UserProfile>;
    /** Requires `contacts:read`. Returns local per-profile group categories and group-to-category assignments. */
    getGroupCategories(signal?: AbortSignal): Promise<GroupCategoriesState>;
    /** Requires `contacts:write`. Sets a friend's server remark (an empty string clears it). */
    setFriendRemark(uin: number, remark: string, signal?: AbortSignal): Promise<void>;
    /** Requires `contacts:write`. Creates a new server friend category. */
    createFriendCategory(name: string, signal?: AbortSignal): Promise<FriendCategory>;
    /** Requires `contacts:write`. Renames an existing server friend category. */
    renameFriendCategory(categoryId: number, name: string, signal?: AbortSignal): Promise<FriendCategory[]>;
    /** Requires `contacts:write`. Deletes a non-default server friend category (moves its friends back to default `0`). */
    deleteFriendCategory(categoryId: number, signal?: AbortSignal): Promise<FriendCategory[]>;
    /** Requires `contacts:write`. Saves a new display order for server friend categories. */
    reorderFriendCategories(categoryIds: readonly number[], signal?: AbortSignal): Promise<FriendCategory[]>;
    /** Requires `contacts:write`. Moves one non-robot friend into another server friend category. */
    setFriendCategory(uin: number, categoryId: number, signal?: AbortSignal): Promise<void>;
    /**
     * Requires `contacts:write`. Replaces all non-robot friends assigned to `categoryId` (for non-default categories,
     * omitted previous members are moved back to default category `0`).
     */
    setFriendCategoryMembers(
      categoryId: number,
      friendUins: readonly number[],
      signal?: AbortSignal,
    ): Promise<FriendCategoryMembersResult>;
    /** Requires `contacts:write`. Creates a new local per-profile group category. */
    createGroupCategory(name: string, signal?: AbortSignal): Promise<GroupCategoriesState>;
    /** Requires `contacts:write`. Renames an existing local group category. */
    renameGroupCategory(categoryId: string, name: string, signal?: AbortSignal): Promise<GroupCategoriesState>;
    /** Requires `contacts:write`. Deletes a local group category and returns its groups to ungrouped. */
    deleteGroupCategory(categoryId: string, signal?: AbortSignal): Promise<GroupCategoriesState>;
    /** Requires `contacts:write`. Saves a new display order for local group categories. */
    reorderGroupCategories(categoryIds: readonly string[], signal?: AbortSignal): Promise<GroupCategoriesState>;
    /** Requires `contacts:write`. Assigns a group chat to a local category, or ungroups it when `categoryId` is `null`. */
    setGroupCategory(groupUin: number, categoryId: string | null, signal?: AbortSignal): Promise<GroupCategoriesState>;
    /** Requires `contacts:write`. Replaces all group chats assigned to one local group category. */
    setGroupCategoryMembers(
      categoryId: string,
      groupUins: readonly number[],
      signal?: AbortSignal,
    ): Promise<GroupCategoriesState>;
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
    /** Encodes mono `pcm_s16le` or RIFF/WAVE audio into a Tencent SILK V3 voice payload ready for `record` messages. */
    encodeVoice(input: Uint8Array, options: VoiceEncodeOptions): Promise<VoiceEncodeResult>;
    /** Decodes a Tencent SILK V3 voice payload into mono RIFF/WAVE (default) or raw `pcm_s16le` bytes. */
    decodeVoice(silk: Uint8Array, options?: VoiceDecodeOptions): Promise<VoiceDecodeResult>;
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

export type { MainRpcInputValidator };

type MainRpcProcedures<TContract extends AnyRpcContract> = TContract['queries'] & TContract['mutations'];

/** All query and mutation method names declared on a plugin RPC contract. */
export type MainRpcMethodName<TContract extends AnyRpcContract> = keyof MainRpcProcedures<TContract> & string;

/** All push event names declared on a plugin RPC contract. */
export type MainRpcEventName<TContract extends AnyRpcContract> = keyof TContract['events'] & string;

/** Typed handler function registered on the main-process side of a plugin RPC contract. */
export type MainRpcHandler<TInput, TOutput> = (input: TInput, signal: AbortSignal) => TOutput | Promise<TOutput>;

/** Handler paired with a runtime input validator (Standard Schema v1 such as Zod/Valibot, or a custom parser). */
export interface MainRpcValidatedHandler<TInput, TOutput> {
  readonly input: MainRpcInputValidator<TInput>;
  readonly handler: MainRpcHandler<TInput, TOutput>;
}

/** Single handler registration entry accepted by `createMainRpc(...).handle` and `.register`. */
export type MainRpcHandlerEntry<TInput, TOutput> =
  | MainRpcHandler<TInput, TOutput>
  | MainRpcValidatedHandler<TInput, TOutput>;

type MainRpcProcedureEntry<TProc> = TProc extends RpcProcedureDef
  ? MainRpcHandlerEntry<RpcProcedureInput<TProc>, RpcProcedureOutput<TProc>>
  : never;

/** Complete handler map covering every query and mutation declared on a plugin RPC contract. */
export type MainRpcHandlers<TContract extends AnyRpcContract> = {
  [K in MainRpcMethodName<TContract>]: MainRpcProcedureEntry<MainRpcProcedures<TContract>[K]>;
};

/** Compile-time typed facade over `ctx.rpc` for a plugin's main-process entrypoint. */
export interface MainRpcClient<TContract extends AnyRpcContract> {
  handle<K extends MainRpcMethodName<TContract>>(
    method: K,
    entry: MainRpcProcedureEntry<MainRpcProcedures<TContract>[K]>,
  ): Disposable;
  register(handlers: MainRpcHandlers<TContract>): Disposable;
  emit<K extends MainRpcEventName<TContract>>(event: K, ...args: RpcEventEmitArgs<TContract['events'][K]>): void;
}

/** Wraps `ctx.rpc` with compile-time contract checking and optional runtime input validation. */
export function createMainRpc<TContract extends AnyRpcContract>(
  ctx: Pick<MainExtensionContext, 'rpc'>,
): MainRpcClient<TContract> {
  const handle = <K extends MainRpcMethodName<TContract>>(
    method: K,
    entry: MainRpcProcedureEntry<MainRpcProcedures<TContract>[K]>,
  ): Disposable => {
    if (typeof entry === 'function') {
      return ctx.rpc.handle(method, (input, signal) => entry(input as never, signal));
    }
    return ctx.rpc.handle(method, async (rawInput, signal) => {
      const validated = await validateRpcInput(entry.input, rawInput);
      return await entry.handler(validated as never, signal);
    });
  };

  return {
    handle,
    register(handlers) {
      const disposables: Disposable[] = [];
      for (const method of Object.keys(handlers) as MainRpcMethodName<TContract>[]) {
        disposables.push(handle(method, handlers[method]));
      }
      return () => {
        for (let i = disposables.length - 1; i >= 0; i -= 1) {
          disposables[i]?.();
        }
      };
    },
    emit(event, ...args) {
      if (args.length > 0 && args[0] !== undefined) {
        ctx.rpc.emit(event, args[0]);
      } else {
        ctx.rpc.emit(event);
      }
    },
  };
}

/** Identity helper providing type checking and autocompletion for an external plugin's main-process entry module. */
export function defineMainPlugin(plugin: MainExtensionModule): MainExtensionModule {
  return plugin;
}
