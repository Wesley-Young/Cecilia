import type { DataTag, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type * as React from 'react';
import type { ReactNode } from 'react';
import type { Fragment as JsxFragment, jsx, jsxs } from 'react/jsx-runtime';
import type * as ReactDOM from 'react-dom';

import type { Disposable, DisposableBag, ExtensionCache, ExtensionStorage, PluginApiVersion } from './index.ts';
import type {
  AvatarSize,
  ChatMessage,
  Conversation,
  CustomFace,
  CustomFaceAsset,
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
  ImageFormat,
  ImageSubType,
  LocalMessageCountOptions,
  LocalMessageNoticeSummary,
  LocalMessagePeerCount,
  LocalMessagePeerCountOptions,
  LocalMessageScanCursor,
  LocalMessageScanOptions,
  LocalMessageScanOrder,
  LocalMessageScanPage,
  LocalMessageSummary,
  MarketFace,
  MediaReadOptions,
  MediaReadResult,
  MessageAroundOptions,
  MessageAroundPage,
  MessagePage,
  MessageSearchOptions,
  MessageSearchPage,
  MessageSearchSender,
  MessageStatus,
  NoticeSegment,
  OutgoingContentSegment,
  Peer,
  ReadableMediaTarget,
  ResolvableMediaSegment,
  SearchActiveDatesOptions,
  SearchActiveDatesResult,
  SearchDateWindow,
  Segment,
  SelfInfo,
  SystemFaceItem,
  UserProfile,
  VideoSegment,
  VoiceCodecSampleRate,
  VoiceDecodeFormat,
  VoiceDecodeOptions,
  VoiceDecodeResult,
  VoiceEncodeOptions,
  VoiceEncodeResult,
} from './model.ts';
import type { AnyRpcContract, RpcCallArgs, RpcPayloadArgs, RpcProcedureOutput } from './rpc.ts';
import type { CeciliaUiBridge } from './ui.ts';

export type {
  AvatarSize,
  ExtensionAccountSnapshot,
  ExtensionDomainEventMap,
  ExtensionDomainEventName,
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
};

/** Named UI slots and their strongly typed props contract. */
export interface SlotPropsMap {
  'message.header.badges': {
    message: ChatMessage;
    outgoing: boolean;
  };
  'message.beside': {
    message: ChatMessage;
    outgoing: boolean;
    selecting: boolean;
    recalling: boolean;
    resolveSenderName?: (uin: number) => string | undefined;
  };
  'message.below': {
    message?: ChatMessage;
    segments: readonly Segment[];
    outgoing?: boolean;
    standalone?: boolean;
    selecting?: boolean;
    recalling?: boolean;
    resolveSenderName?: (uin: number) => string | undefined;
    onResize?: () => void;
  };
  'context-menu.message-header': {
    message: ChatMessage;
    at: { x: number; y: number };
    onClose: () => void;
  };
  'chat.header.actions': {
    conversation: Conversation;
    online: boolean;
    activeSidePanel: string | null;
    openSidePanel: (id: string) => void;
    toggleSidePanel: (id: string) => void;
    closeSidePanel: () => void;
  };
  'chat.title.card-body': {
    conversation: Conversation;
    closePopover: () => void;
    openSidePanel: (id: string) => void;
  };
  'chat.title.card-actions': {
    conversation: Conversation;
    closePopover: () => void;
    openSidePanel: (id: string) => void;
  };
  /**
   * @deprecated Use `ctx.menus.register('menu.selection', ...)` instead so the multi-select dock bar renders compact
   * icon buttons with tooltips and automatic overflow folding.
   */
  'chat.selection.actions': {
    conversation: Conversation;
    selectedIds: readonly number[];
    online: boolean;
    exitSelection: () => void;
  };
  'profile.card.sections': {
    uin: number;
    name: string;
    kind: 'friend' | 'user' | 'member';
    groupUin?: number;
    closePopover: () => void;
  };
  'contact.detail.actions': {
    friend: Friend;
    name: string;
    online: boolean;
  };
  'composer.above': {
    peer: Peer;
    online: boolean;
  };
  'composer.overlay': {
    peer: Peer;
    online: boolean;
    disabled: boolean;
    draft: ComposerDraftSnapshot;
    clearDraft: () => void;
    replaceDraft: (items: readonly ComposerInlineItem[], options?: { focus?: boolean }) => void;
    sendContent: (content: OutgoingContentSegment[], options?: ComposerSendOptions) => Promise<void>;
    setError: (message: string | undefined) => void;
    focus: () => void;
  };
  'conversation.item.badges': {
    conversation: Conversation;
    active: boolean;
  };
}

export type SlotName = keyof SlotPropsMap;

/** Optional display metadata for `chat.header.actions` entries shown in Cecilia's chat header button configurator. */
export interface ChatHeaderActionMeta {
  /** Human-readable label shown in Cecilia's chat header button configurator. */
  label?: string;
  /** Icon renderer used in Cecilia's chat header button configurator (falls back to the plugin's icon). */
  renderIcon?: (sizeClass: string) => ReactNode;
}

/** Optional slot-specific metadata attached to slot contributions. */
export interface SlotMetaMap {
  'chat.header.actions': ChatHeaderActionMeta;
}

export interface SlotContribution<K extends SlotName = SlotName> {
  id: string;
  extensionId: string;
  priority: number;
  /** Optional display label (used by configurable slots such as `chat.header.actions`). */
  label?: string;
  /** Optional icon renderer (used by configurable slots such as `chat.header.actions`). */
  renderIcon?: (sizeClass: string) => ReactNode;
  when?: (props: SlotPropsMap[K]) => boolean;
  render: (props: SlotPropsMap[K]) => ReactNode;
}

/** Shared action callbacks passed to standalone and inline message content renderers. */
export interface MessageActionHandlers {
  onReply?: () => void;
  onForward?: () => void;
  onSelect?: () => void;
  onRecall?: () => void;
  onRetry?: () => void;
  onDelete?: () => void;
}

export interface ContentFileContext {
  peer: Peer;
  outgoing: boolean;
}

export interface ContentMarkdownSource {
  chat: Peer;
  message?: ChatMessage;
  bot?: { uin: number; name: string };
}

export type ContentInlineFaceSize = 'sm' | 'md' | 'lg';

export type MessageRowKind = 'bubble' | 'notice';

export type MessageRowBubbleActionOverrides = Partial<{
  [K in keyof MessageActionHandlers]: MessageActionHandlers[K] | false;
}>;

export interface MessageRowBubbleOptions {
  /** Optional message override rendered inside Cecilia's chat bubble row. */
  message?: ChatMessage;
  /** Visually dim the bubble, avatar, and sender header while keeping beside-bubble status slots crisp. */
  dimmed?: boolean;
  /** Optional override for whether the previous row visually joins this bubble (hides avatar and sender header). */
  continued?: boolean;
  /** Optional override for whether the next row visually joins this bubble (flattens the bottom corner). */
  followed?: boolean;
  /**
   * Optional per-action overrides for built-in context menu items (`false` hides an action; a callback replaces it).
   * Note: built-in forward actions operate on the persisted message record by `message.id`.
   */
  actions?: MessageRowBubbleActionOverrides;
}

export interface MessageRowRenderContext {
  readonly message: ChatMessage;
  readonly outgoing: boolean;
  readonly continued: boolean;
  readonly followed: boolean;
  readonly separated: boolean;
  readonly selecting: boolean;
  readonly recalling: boolean;
  readonly highlighted: boolean;
  readonly resolveSenderName?: (uin: number) => string | undefined;
  /** Delegates to the next lower-priority row renderer or Cecilia's default row (grey tip or bubble). */
  renderDefault: () => ReactNode;
  /**
   * Renders Cecilia's chat bubble row (bypassing recall/notice grey-tip short-circuits), optionally overriding the
   * message object or visual presentation.
   */
  renderBubble: (options?: MessageRowBubbleOptions) => ReactNode;
}

export interface MessageRowRendererContribution {
  id: string;
  priority?: number;
  match?: (message: ChatMessage) => boolean;
  /**
   * Optional synchronous layout hint consulted before rendering to compute bubble grouping (`continued` / `followed`),
   * image gallery inclusion, and multi-select / marquee geometry. Return `'bubble'`, `'notice'`, or `undefined` to
   * fall through to lower-priority renderers or Cecilia's default.
   */
  rowKind?: (message: ChatMessage) => MessageRowKind | undefined;
  render: (ctx: MessageRowRenderContext) => ReactNode;
}

export interface NoticeRenderContext {
  chat: Peer;
  segment: NoticeSegment;
  resolveSenderName?: (uin: number) => string | undefined;
  /** Delegates to the next lower-priority notice renderer or Cecilia's default fallback. */
  renderDefault: () => ReactNode;
}

export interface NoticeRendererContribution {
  id: string;
  /** Matches a specific notice segment type, or `*` for dynamic matching via `match`. */
  noticeType: NoticeSegment['type'] | '*';
  priority?: number;
  match?: (segment: NoticeSegment) => boolean;
  render: (ctx: NoticeRenderContext) => ReactNode;
}

export interface StandaloneRenderContext {
  message?: ChatMessage;
  messageKey: string | number;
  segment: Segment;
  outgoing: boolean;
  /** Whether this message is visually joined to the following message from the same sender. */
  grouped: boolean;
  status?: MessageStatus;
  recalling?: boolean;
  inForward?: boolean;
  fileContext?: ContentFileContext;
  actions: MessageActionHandlers;
  /** Delegates to the next lower-priority standalone renderer (or null if none). */
  renderDefault: () => ReactNode;
}

export interface StandaloneRendererContribution {
  id: string;
  /** Matches a specific segment type, or `*` for multi-type predicates via `match`. */
  segmentType: Segment['type'] | '*';
  priority?: number;
  match?: (segment: Segment, ctx: StandaloneRenderContext) => boolean;
  render: (ctx: StandaloneRenderContext) => ReactNode;
}

export interface SegmentRenderContext {
  message?: ChatMessage;
  segment: Segment;
  peer?: string;
  pictureId?: string;
  playbackId?: string;
  outgoing?: boolean;
  transformText?: TextTransform;
  faceSize: ContentInlineFaceSize;
  fileContext?: ContentFileContext;
  markdownSource?: ContentMarkdownSource;
  resolveSenderName?: (uin: number) => string | undefined;
  canMentionAll?: boolean;
  onMention?: (uin: number | null, name: string) => void;
  actions: MessageActionHandlers;
  /** Delegates to the next lower-priority segment renderer or Cecilia's built-in segment view. */
  renderDefault: () => ReactNode;
}

export interface SegmentRendererContribution {
  id: string;
  segmentType: Segment['type'] | '*';
  priority?: number;
  match?: (segment: Segment, ctx: SegmentRenderContext) => boolean;
  render: (ctx: SegmentRenderContext) => ReactNode;
}

export type MediaViewerImage =
  | Extract<Segment, { type: 'image' | 'market-face' }>
  | { type: 'url'; url: string; summary: string };

export interface ExtractedGalleryImage {
  id: string;
  segment: MediaViewerImage;
}

export interface GalleryExtractorContribution {
  id: string;
  segmentType: Segment['type'] | '*';
  priority?: number;
  extract: (segment: Segment, baseId: string) => readonly ExtractedGalleryImage[];
}

export type OutgoingMessageSource = 'composer' | 'super-face' | 'custom-face' | 'market-face' | 'voice' | 'extension';

export interface OutgoingMessageDraft {
  peer: Peer;
  source: OutgoingMessageSource;
  content: OutgoingContentSegment[];
  reply?: number | null;
}

export type BeforeSendResult =
  | { action: 'continue'; content?: OutgoingContentSegment[] }
  | { action: 'cancel'; reason?: string };

export type BeforeSendHook = (draft: OutgoingMessageDraft) => BeforeSendResult | Promise<BeforeSendResult>;

export interface AfterSendEvent {
  readonly peer: Peer;
  readonly source: OutgoingMessageSource;
  readonly content: readonly OutgoingContentSegment[];
  readonly reply?: number | null;
  readonly message?: ChatMessage;
}

export type AfterSendHook = (event: AfterSendEvent) => void | Promise<void>;

/** Searchable fields for one item indexed by `createSearchIndex`. */
export interface SearchFields {
  /** Display names or aliases matched by substring and Chinese pinyin (initials, full, or mixed). */
  readonly names: readonly string[];
  /** Optional numeric identifier (e.g. UIN or group number) matched against numeric queries. */
  readonly number?: number;
  /** Optional priority bucket (lower sorts first, defaults to `0`). */
  readonly tier?: number;
}

/** Reusable fuzzy + pinyin search index created by `createSearchIndex`. */
export interface SearchMatcher<T> {
  search(query: string): T[];
}

/** Outgoing send payload resolved from a favorited custom face or owned market face. */
export interface ResolvedFaceSendPayload {
  readonly content: OutgoingContentSegment[];
  readonly source: 'custom-face' | 'market-face';
}

/** Reactive cache state and reload trigger for one favorited custom face image asset. */
export interface CustomFaceAssetState {
  readonly asset: CustomFaceAsset | undefined;
  /** Cache-busted display URL ready for `<img src>`, or `undefined` while loading. */
  readonly src: string | undefined;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly isReloading: boolean;
  reload(): void;
}
/** Snapshot of the currently focused chat pane in the renderer window. */
export interface ActiveChatSnapshot {
  readonly conversation: Conversation;
  readonly peer: Peer;
  readonly online: boolean;
  /** True when the active chat currently permits sending messages (online, not muted/read-only). */
  readonly canSend: boolean;
  readonly activeSidePanel: string | null;
}

/** Snapshot of the main window's active view label and selected conversation (even while viewing another tab). */
export interface WorkspaceWindowContext {
  readonly inMainView: boolean;
  readonly tabLabel: string;
  readonly selectedChat: Conversation | null;
}

/** Whether Cecilia's account backend is hosted locally or connected to a remote server. */
export type HostBackendMode = 'local' | 'remote';

/** Read-only metadata about the running Cecilia desktop shell. */
export interface HostAppInfo {
  readonly name: string;
  readonly version: string;
  readonly backendMode: HostBackendMode;
}

/** Function returning a custom main window title (or null/undefined/empty to fall through). */
export type WindowTitleProvider = () => string | null | undefined;

/** Currently selected top-level view in the main window. */
export type ActiveWorkspaceView =
  | { readonly kind: 'builtin'; readonly tab: 'chats' | 'contacts' | 'settings' }
  | { readonly kind: 'nav-view'; readonly extensionId: string; readonly viewId: string };

/** Options for sending a message via `ctx.chat.send`. */
export interface ChatSendOptions {
  reply?: number | null;
  source?: OutgoingMessageSource;
}

/** Optional metadata attached when writing an image to the system clipboard via `getCeciliaSdk().clipboard.writeImage`. */
export interface ClipboardWriteImageOptions {
  /** Optional format hint; the host always sniffs image headers to verify the actual format. */
  readonly format?: ImageFormat;
  /** Optional summary preserved when pasting back into Cecilia's composer (defaults to `'[图片]'`). */
  readonly summary?: string;
  /** Optional image subtype preserved when pasting back into Cecilia's composer. */
  readonly subType?: ImageSubType;
}

/** Options for prompting the user to save an image to disk via `ctx.media.saveImage`. */
export interface SaveImageOptions {
  /** Suggested filename (directory segments are stripped; extension is normalized to match the sniffed format). */
  readonly suggestedName?: string;
  /** Optional format hint; the host always sniffs image headers to verify the actual format. */
  readonly format?: ImageFormat;
}

/** Outcome returned by `ctx.media.saveImage` without exposing local filesystem paths to the renderer. */
export interface SaveImageResult {
  readonly saved: boolean;
  /** Chosen basename when `saved` is `true`. */
  readonly fileName?: string;
}

/** Optional call controls passed to renderer-to-main plugin RPC calls. */
export interface RendererRpcCallOptions {
  signal?: AbortSignal;
}

export type TextTransform = (text: string) => string;

export interface InlineTextContext {
  readonly message?: ChatMessage;
  readonly peer?: Peer;
  readonly outgoing?: boolean;
}

export type InlineTextToken = string | ReactNode;

/**
 * Composable inline text rule:
 * - `transformText` runs synchronously in plain-text formatting pipelines (bubbles, quotes, Markdown).
 * - `render` splits a plain text run into rich inline tokens (strings and React elements) with message context.
 */
export interface InlineTextRuleContribution {
  id: string;
  priority?: number;
  transformText?: (text: string, ctx: InlineTextContext) => string;
  render?: (text: string, ctx: InlineTextContext) => readonly InlineTextToken[] | null;
}

export interface LinkOpenHelpers {
  openPeer?: (peer: Peer) => void;
}

export interface LinkResolveContext {
  readonly message?: ChatMessage;
  readonly peer?: Peer;
}

export type LinkResolution =
  | {
      kind: 'handle';
      label: string;
      icon?: ReactNode;
      open: (url: string, helpers: LinkOpenHelpers) => void;
    }
  | {
      kind: 'block';
      reason: string;
    };

export interface LinkHandler {
  id: string;
  priority?: number;
  resolve: (url: string, ctx?: LinkResolveContext) => LinkResolution | null;
}

export type OverlayRenderer = (controls: { close: () => void }) => ReactNode;

export interface CommandContribution {
  id: string;
  title: string;
  description?: string;
  category?: string;
  /** Optional extra search terms (aliases or English names) matched by the command palette. */
  keywords?: readonly string[];
  icon?: ReactNode;
  /** Optional ordering weight within the same category (higher appears first, defaults to `0`). */
  priority?: number;
  /** Optional default keyboard chord (e.g. `'Mod+Shift+KeyK'` or `'Mod+Shift+K'`). */
  defaultShortcut?: string;
  /** Optional predicate controlling visibility in the command palette and shortcut activation. */
  when?: () => boolean;
  run: (...args: unknown[]) => unknown | Promise<unknown>;
}

/** Named context menu locations and the data handed to `when` / `onAction`. */
export interface MenuContextMap {
  'menu.message': {
    message?: ChatMessage;
    peer?: Peer;
    selectedText?: string;
    linkHref?: string;
    /** Present when the context menu was opened directly on an image inside the message. */
    image?: MediaViewerImage;
    /** Whether the targeted image has finished loading. */
    imageReady?: boolean;
    /** True while a recall request is currently in flight for this message. */
    recalling?: boolean;
  };
  'menu.conversation': {
    conversation: Conversation;
    online: boolean;
  };
  'menu.composer': {
    peer: Peer;
    selectedText?: string;
    draftText: string;
  };
  'menu.image-viewer': {
    image: MediaViewerImage;
    ready: boolean;
    online: boolean;
  };
  'menu.selection': {
    conversation: Conversation;
    selectedIds: readonly number[];
    online: boolean;
    exitSelection: () => void;
  };
}

export type MenuLocation = keyof MenuContextMap;

export interface MenuItemContribution<K extends MenuLocation = MenuLocation> {
  id: string;
  command?: string;
  label: string | ((ctx: MenuContextMap[K]) => string);
  icon?: ReactNode | ((ctx: MenuContextMap[K]) => ReactNode);
  variant?: 'default' | 'danger';
  group?: string;
  priority?: number;
  when?: (ctx: MenuContextMap[K]) => boolean;
  disabled?: boolean | ((ctx: MenuContextMap[K]) => boolean);
  onAction?: (ctx: MenuContextMap[K]) => void | Promise<void>;
}

export interface ResolvedMenuItem {
  key: string;
  extensionId: string;
  label: string;
  icon?: ReactNode;
  variant?: 'default' | 'danger';
  disabled?: boolean;
  group: string;
  run: () => void | Promise<void>;
}

export interface ChatSidePanelContribution {
  id: string;
  title: string;
  priority?: number;
  when?: (ctx: { conversation: Conversation; online: boolean }) => boolean;
  render: (ctx: { conversation: Conversation; isOpen: boolean; close: () => void }) => ReactNode;
}

/** Shell layout mode for a top-level navigation view's right-hand main pane. */
export type NavViewLayout = 'standard' | 'custom';

/** Top-level navigation tab registered in the main sidebar tab bar alongside Chats / Contacts / Settings. */
export interface NavViewContribution {
  id: string;
  title: string;
  icon: ReactNode;
  priority?: number;
  /**
   * `'standard'` (default) renders Cecilia's `h-14` header bar and scrollable container around `renderMain()`.
   * `'custom'` hands the entire right-hand pane to `renderMain()` (matching Qzone / Collections), ideal for
   * full-bleed multi-column or agentic workspaces.
   */
  layout?: NavViewLayout;
  /** Optional action controls mounted on the right side of the standard header bar (ignored when `layout === 'custom'`). */
  renderHeaderActions?: () => ReactNode;
  /**
   * Keeps `renderSidebar()` and `renderMain()` mounted (hidden + inert) after first visit so switching tabs
   * preserves drafts, scroll positions, and live UI state. Defaults to `false`.
   */
  keepAlive?: boolean;
  /** Optional sidebar pane rendered when this view is active (defaults to a compact header if omitted). */
  renderSidebar?: () => ReactNode;
  /** Main right-hand pane rendered when this view is active. */
  renderMain: () => ReactNode;
}

export interface MessagePreviewOptions {
  /** Whether to include Cecilia's native reply composer in the preview modal. Defaults to `true`. */
  reply?: boolean;
  /** Optional initial plain text pre-filled into the reply composer for the user to review and send. */
  initialDraft?: string;
}

export type ComposerToolbarSide = 'left' | 'right';

export type ComposerInlineItem =
  | { type: 'text'; text: string }
  | { type: 'face'; faceId: number; summary: string }
  | { type: 'mention'; uin: number | null; name: string }
  | { type: 'image'; file: Blob; format: ImageFormat; width: number; height: number; subType?: ImageSubType };

/** Live snapshot of the active chat composer's editing state, without exposing Lexical internals. */
export interface ComposerDraftSnapshot {
  readonly peer: Peer;
  readonly text: string;
  /** True when the draft contains only a single line of plain text (no inline faces, mentions, images, or newlines). */
  readonly plainTextOnly: boolean;
  /** True while an IME composition session is active. */
  readonly composing: boolean;
  /** True when the composer editor or its floating overlay currently holds focus. */
  readonly focused: boolean;
  /** True when the composer is disabled (offline, muted, or read-only). */
  readonly disabled: boolean;
  /** True when a reply quote is currently attached to the composer. */
  readonly hasReply: boolean;
  /** True when a built-in or extension typeahead menu (`@`, triggers) is currently open. */
  readonly typeaheadOpen: boolean;
}

export interface ComposerSendOptions {
  /** Origin tag passed to `beforeSend` hooks (defaults to `'extension'`). */
  source?: OutgoingMessageSource;
  /** Whether to consume and clear the active reply quote when sending (default true). */
  consumeReply?: boolean;
  /** Whether to return focus to the composer editor after sending (default true). */
  focus?: boolean;
}

export interface ComposerToolbarContext {
  readonly peer: Peer;
  readonly disabled: boolean;
  readonly placement: 'top start' | 'top end';
  /** Inserts inline text, face, or mention items at the current caret. */
  insert(items: readonly ComposerInlineItem[], options?: { focus?: boolean }): void;
  /** Inserts plain text at the current caret. */
  insertText(text: string, options?: { focus?: boolean }): void;
  /** Sends outgoing segments immediately (runs `beforeSend`, consumes reply, records recent sent, notifies pane). */
  sendContent(content: OutgoingContentSegment[], options?: ComposerSendOptions): Promise<void>;
  /** Displays or clears a transient error message in the composer. */
  setError(message: string | undefined): void;
  /** Notifies the enclosing chat pane that a message or file was dispatched. */
  notifySent(): void;
  /** Moves focus back to the composer editor. */
  focus(): void;
}

export interface SettingsPanelProps {
  config: Record<string, unknown>;
  updateConfig: (patch: Record<string, unknown>) => Promise<void>;
}

export type SettingsPanelRenderer = (props: SettingsPanelProps) => ReactNode;

export interface ComposerToolbarButtonContribution {
  id: string;
  label: string;
  defaultSide: ComposerToolbarSide;
  priority?: number;
  renderIcon: (sizeClass: string) => ReactNode;
  render: (ctx: ComposerToolbarContext) => ReactNode;
}

export interface ComposerTriggerSuggestion {
  id: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  /** Optional text or inline items inserted to replace the typed trigger token. */
  insert?: string | readonly ComposerInlineItem[];
  /** Optional side-effect invoked when picked (after replacing the typed trigger token). */
  onSelect?: () => void | Promise<void>;
}

export interface ComposerTriggerMatch {
  /** Character offset in the text node where the replaceable trigger token begins. */
  leadOffset: number;
  /** Query text passed to `getSuggestions` (excluding the trigger prefix). */
  matchingString: string;
  /** Exact substring replaced when a suggestion is selected. */
  replaceableString: string;
}

export interface ComposerTriggerContribution {
  id: string;
  /** Prefix string that activates this trigger menu (e.g. `'/qr'`, `'::'`, `'!'`). */
  trigger: string;
  priority?: number;
  /**
   * Optional custom matcher replacing the default whitespace-bounded `trigger` matcher
   * (e.g. to trigger inline after CJK text or punctuation while excluding URLs or paths).
   */
  match?: (text: string) => ComposerTriggerMatch | null;
  getSuggestions: (
    query: string,
    ctx: { peer: Peer },
  ) => readonly ComposerTriggerSuggestion[] | Promise<readonly ComposerTriggerSuggestion[]>;
}

/** Low-priority keydown interceptor on the active composer editor; return `true` to mark the key handled. */
export type ComposerKeyDownHandler = (event: KeyboardEvent) => boolean;

export interface ComposerPasteContext {
  readonly peer: Peer;
  readonly text: string;
  readonly html: string;
  readonly files: readonly File[];
}

export interface ComposerDropContext {
  readonly peer: Peer;
  readonly files: readonly File[];
  readonly text: string;
}

export type ComposerInputInterceptResult =
  | undefined
  | { action: 'handled' }
  | { action: 'insert'; items: readonly ComposerInlineItem[] };

export type ComposerPasteHandler = (
  ctx: ComposerPasteContext,
) => ComposerInputInterceptResult | Promise<ComposerInputInterceptResult>;

export type ComposerDropHandler = (
  ctx: ComposerDropContext,
) => ComposerInputInterceptResult | Promise<ComposerInputInterceptResult>;

/** Capability facade handed to an extension's renderer-process `activate()` entrypoint. */
export interface RendererExtensionContext {
  readonly id: string;
  readonly subscriptions: DisposableBag;

  readonly rpc: {
    query<TOutput = unknown>(method: string, payload?: unknown, options?: RendererRpcCallOptions): Promise<TOutput>;
    mutate<TOutput = unknown>(method: string, payload?: unknown, options?: RendererRpcCallOptions): Promise<TOutput>;
    queryKey(method?: string, payload?: unknown): readonly unknown[];
    invalidate(method?: string): Promise<void>;
    /** Subscribes to push events emitted by this extension's main-process entrypoint via `ctx.rpc.emit(event, payload)`. */
    onEvent<TPayload = unknown>(event: string, listener: (payload: TPayload) => void): Disposable;
  };

  readonly config: {
    get<T extends Record<string, unknown> = Record<string, unknown>>(): T;
    useConfig<T extends Record<string, unknown> = Record<string, unknown>>(): T;
    update(patch: Record<string, unknown>): Promise<void>;
    onChange(listener: (config: Record<string, unknown>) => void): Disposable;
  };

  readonly settings: {
    /** Registers a custom settings panel for this extension (overrides auto-generated `configSchema` forms). */
    registerPanel(render: SettingsPanelRenderer): Disposable;
  };

  readonly storage: ExtensionStorage;

  readonly cache: ExtensionCache;

  readonly account: {
    getSelf(): SelfInfo | null;
    isOnline(): boolean;
    getSnapshot(): ExtensionAccountSnapshot;
    useAccount(): ExtensionAccountSnapshot;
  };

  readonly workspace: {
    getActiveChat(): ActiveChatSnapshot | null;
    useActiveChat(): ActiveChatSnapshot | null;
    onActiveChatChange(listener: (chat: ActiveChatSnapshot | null) => void): Disposable;
    getActiveView(): ActiveWorkspaceView;
    useActiveView(): ActiveWorkspaceView;
    onActiveViewChange(listener: (view: ActiveWorkspaceView) => void): Disposable;
    getWindowContext(): WorkspaceWindowContext;
    useWindowContext(): WorkspaceWindowContext;
    onWindowContextChange(listener: (ctx: WorkspaceWindowContext) => void): Disposable;
    /** Switches the main window to a registered top-level nav view (defaults to this extension's own `extensionId`). */
    openNavView(viewId: string, options?: { extensionId?: string }): void;
    openChat(peer: Peer): void;
    jumpToMessage(peer: Peer, seq: number): Promise<boolean>;
    /**
     * Opens Cecilia's native message context preview modal anchored on `seq`, with an optional host-owned native
     * reply composer (requires no `chat:write` permission on the calling extension).
     */
    openMessagePreview(peer: Peer, seq: number, options?: MessagePreviewOptions): void;
    openSidePanel(id: string): void;
    toggleSidePanel(id: string): void;
    closeSidePanel(): void;
  };

  readonly window: {
    getAppInfo(): HostAppInfo;
    useAppInfo(): HostAppInfo;
    onAppInfoChange(listener: (info: HostAppInfo) => void): Disposable;
    /**
     * Registers a provider controlling the main window title. Higher-priority providers take precedence; returning
     * null, undefined, or an empty string falls through to lower-priority providers or Cecilia's default app name.
     */
    registerTitleProvider(provider: WindowTitleProvider, options?: { priority?: number }): Disposable;
    /** Prompts Cecilia to re-evaluate registered title providers (e.g. after local config or preview updates). */
    invalidateTitle(): void;
  };

  readonly chat: {
    /** Requires `chat:read`. */
    listConversations(): Promise<Conversation[]>;
    /** Requires `chat:read`. Reactively reads the live conversation list from Cecilia's query cache. */
    useConversations(options?: { enabled?: boolean }): readonly Conversation[] | undefined;
    /** Requires `chat:read`. Subscribes to updates to Cecilia's cached conversation list. */
    onConversationsChange(listener: (conversations: readonly Conversation[] | undefined) => void): Disposable;
    /** Requires `chat:read`. */
    getConversation(peer: Peer): Promise<Conversation | null>;
    /** Requires `chat:read`. */
    getMessages(peer: Peer, options?: { cursor?: number | null }): Promise<MessagePage>;
    /** Requires `chat:read`. */
    getMessagesAround(peer: Peer, seq: number, options?: MessageAroundOptions): Promise<MessageAroundPage>;
    /**
     * Requires `chat:read`. Loads locally persisted messages by their local row IDs within `peer`, ordered
     * chronologically (at most 100 unique IDs per call).
     */
    getMessagesByIds(peer: Peer, ids: readonly number[], options?: RendererRpcCallOptions): Promise<ChatMessage[]>;
    /** Requires `chat:read`. */
    searchMessages(options: MessageSearchOptions): Promise<MessageSearchPage>;
    /**
     * Requires `chat:read`. Bulk read-only cursor scan over locally persisted messages without triggering server
     * history fetches (up to 500 rows per page).
     */
    scanLocalMessages(options?: LocalMessageScanOptions & RendererRpcCallOptions): Promise<LocalMessageScanPage>;
    /**
     * Requires `chat:read`. Counts locally persisted messages matching the given filters without triggering server
     * history fetches (matches `scanLocalMessages` SQL filters; server deleted placeholders are not excluded).
     */
    countLocalMessages(options?: LocalMessageCountOptions & RendererRpcCallOptions): Promise<number>;
    /**
     * Requires `chat:read`. Counts locally persisted messages grouped by conversation peer, ordered by descending
     * count (matches `scanLocalMessages` SQL filters; server deleted placeholders are not excluded).
     */
    countLocalMessagesByPeer(
      options?: LocalMessagePeerCountOptions & RendererRpcCallOptions,
    ): Promise<LocalMessagePeerCount[]>;
    /** Requires `chat:read`. Lists distinct speakers with locally stored messages in `peer`, most recent first. */
    listSearchSenders(peer: Peer, options?: RendererRpcCallOptions): Promise<MessageSearchSender[]>;
    /**
     * Requires `chat:read`. Returns earliest/latest local message timestamps and active local-day keys for a peer
     * across the requested day windows.
     */
    getSearchActiveDates(options: SearchActiveDatesOptions & RendererRpcCallOptions): Promise<SearchActiveDatesResult>;
    /** Requires `chat:read`. Fetches the messages inside a merged forward bundle by its `resId`. */
    getForwardedMessages(resId: string, options?: RendererRpcCallOptions): Promise<ForwardedMessage[]>;
    /** Requires `chat:write`. Runs `beforeSend` and `afterSend` pipelines. */
    send(peer: Peer, content: OutgoingContentSegment[], options?: ChatSendOptions): Promise<ChatMessage | undefined>;
    /** Requires `chat:write`. Repeats an existing message (`+1`) in a group chat. */
    repeat(peer: Peer, messageId: number): Promise<ChatMessage>;
    /** Requires `chat:write`. */
    toggleReaction(peer: Peer, seq: number, code: string, type: number, isAdd: boolean): Promise<void>;
    /** Requires `chat:write`. */
    recall(peer: Peer, seq: number): Promise<void>;
    /** Requires `chat:raw`. Fetches the raw server Protobuf bytes for a message by peer and sequence number. */
    getRawMessage(peer: Peer, seq: number, options?: RendererRpcCallOptions): Promise<Uint8Array>;
  };

  readonly contacts: {
    /** Requires `contacts:read`. */
    listFriends(): Promise<Friend[]>;
    /** Requires `contacts:read`. */
    getFriend(uin: number): Promise<Friend | null>;
    /** Requires `contacts:read`. Lists all server friend categories in display order. */
    listFriendCategories(): Promise<FriendCategory[]>;
    /** Requires `contacts:read`. */
    listGroups(): Promise<Group[]>;
    /** Requires `contacts:read`. */
    getGroup(uin: number): Promise<Group | null>;
    /** Requires `contacts:read`. */
    getGroupMembers(groupUin: number): Promise<GroupMember[]>;
    /**
     * Requires `contacts:read`. Returns the currently cached member list for `groupUin`, or `null` when not yet
     * loaded in memory (never triggers a server fetch).
     */
    getCachedGroupMembers(groupUin: number, options?: RendererRpcCallOptions): Promise<GroupMember[] | null>;
    /**
     * Requires `contacts:read`. Lists group UINs whose member lists are currently cached in memory (never triggers a
     * server fetch).
     */
    listCachedMemberGroups(options?: RendererRpcCallOptions): Promise<number[]>;
    /** Requires `contacts:read`. Fetches a QQ user's public profile (friend or non-friend). */
    getUserProfile(uin: number, options?: RendererRpcCallOptions): Promise<UserProfile>;
    /** Requires `contacts:read`. Returns local per-profile group categories and group-to-category assignments. */
    getGroupCategories(): Promise<GroupCategoriesState>;
    /** Requires `contacts:write`. Sets a friend's server remark (an empty string clears it). */
    setFriendRemark(uin: number, remark: string): Promise<void>;
    /** Requires `contacts:write`. Creates a new server friend category. */
    createFriendCategory(name: string): Promise<FriendCategory>;
    /** Requires `contacts:write`. Renames an existing server friend category. */
    renameFriendCategory(categoryId: number, name: string): Promise<FriendCategory[]>;
    /** Requires `contacts:write`. Deletes a non-default server friend category (moves its friends back to default `0`). */
    deleteFriendCategory(categoryId: number): Promise<FriendCategory[]>;
    /** Requires `contacts:write`. Saves a new display order for server friend categories. */
    reorderFriendCategories(categoryIds: readonly number[]): Promise<FriendCategory[]>;
    /** Requires `contacts:write`. Moves one non-robot friend into another server friend category. */
    setFriendCategory(uin: number, categoryId: number): Promise<void>;
    /**
     * Requires `contacts:write`. Replaces all non-robot friends assigned to `categoryId` (for non-default categories,
     * omitted previous members are moved back to default category `0`).
     */
    setFriendCategoryMembers(categoryId: number, friendUins: readonly number[]): Promise<FriendCategoryMembersResult>;
    /** Requires `contacts:write`. Creates a new local per-profile group category. */
    createGroupCategory(name: string): Promise<GroupCategoriesState>;
    /** Requires `contacts:write`. Renames an existing local group category. */
    renameGroupCategory(categoryId: string, name: string): Promise<GroupCategoriesState>;
    /** Requires `contacts:write`. Deletes a local group category and returns its groups to ungrouped. */
    deleteGroupCategory(categoryId: string): Promise<GroupCategoriesState>;
    /** Requires `contacts:write`. Saves a new display order for local group categories. */
    reorderGroupCategories(categoryIds: readonly string[]): Promise<GroupCategoriesState>;
    /** Requires `contacts:write`. Assigns a group chat to a local category, or ungroups it when `categoryId` is `null`. */
    setGroupCategory(groupUin: number, categoryId: string | null): Promise<GroupCategoriesState>;
    /** Requires `contacts:write`. Replaces all group chats assigned to one local group category. */
    setGroupCategoryMembers(categoryId: string, groupUins: readonly number[]): Promise<GroupCategoriesState>;
  };

  readonly events: {
    /** Subscribes to live domain events (`account:changed` needs no extra permission; chat events require `chat:read`). */
    on<K extends ExtensionDomainEventName>(
      event: K,
      listener: (payload: ExtensionDomainEventMap[K]) => void,
    ): Disposable;
  };

  readonly slots: {
    register<K extends SlotName>(
      slot: K,
      entry: {
        id: string;
        priority?: number;
        when?: (props: SlotPropsMap[K]) => boolean;
        render: (props: SlotPropsMap[K]) => ReactNode;
      } & (K extends keyof SlotMetaMap ? SlotMetaMap[K] : unknown),
    ): Disposable;
  };

  readonly commands: {
    register(command: CommandContribution): Disposable;
    execute<T = unknown>(id: string, ...args: unknown[]): Promise<T | undefined>;
  };

  readonly menus: {
    register<K extends MenuLocation>(location: K, item: MenuItemContribution<K>): Disposable;
  };

  readonly panels: {
    registerChatSidePanel(panel: ChatSidePanelContribution): Disposable;
    registerNavView(view: NavViewContribution): Disposable;
  };

  readonly composer: {
    registerToolbarButton(button: ComposerToolbarButtonContribution): Disposable;
    registerTrigger(trigger: ComposerTriggerContribution): Disposable;
    /** Reactively returns the non-empty trigger prefixes registered by active extensions. */
    useTriggerPrefixes(): readonly string[];
    onKeyDown(handler: ComposerKeyDownHandler, options?: { priority?: number }): Disposable;
    onPaste(handler: ComposerPasteHandler, options?: { priority?: number }): Disposable;
    onDrop(handler: ComposerDropHandler, options?: { priority?: number }): Disposable;
    /** Returns the plain text currently in the active chat composer, or empty string if none. */
    getDraftText(): string;
    /** Returns a snapshot of the active chat composer's editing state, or null if none is mounted. */
    getDraft(): ComposerDraftSnapshot | null;
    /** React hook subscribing to the active chat composer's editing state. */
    useDraft(): ComposerDraftSnapshot | null;
    /** Subscribes to active chat composer editing state changes. */
    onDraftChange(listener: (draft: ComposerDraftSnapshot | null) => void): Disposable;
    /** Requires `chat:write`. Clears the active chat composer draft. */
    clearDraft(): void;
    /** Requires `chat:write`. Replaces the active chat composer draft with the given inline items. */
    replaceDraft(items: readonly ComposerInlineItem[], options?: { focus?: boolean }): void;
    /** Requires `chat:write`. Inserts inline items into the active chat composer. */
    insert(items: readonly ComposerInlineItem[], options?: { focus?: boolean }): void;
    /** Requires `chat:write`. Inserts plain text into the active chat composer. */
    insertText(text: string, options?: { focus?: boolean }): void;
    /** Requires `chat:write`. Sets or clears the active composer's reply target. */
    setReply(message: ChatMessage | undefined): void;
    focus(): void;
  };

  readonly messages: {
    onBeforeSend(hook: BeforeSendHook, options?: { priority?: number }): Disposable;
    onAfterSend(hook: AfterSendHook, options?: { priority?: number }): Disposable;
    registerInlineRule(rule: InlineTextRuleContribution): Disposable;
    registerRowRenderer(renderer: MessageRowRendererContribution): Disposable;
    /** Notifies the message list to recompute row layout (`rowKind`, `continued`/`followed`, gallery) after local state changes. */
    invalidateRows(): void;
    registerNoticeRenderer(renderer: NoticeRendererContribution): Disposable;
    registerStandaloneRenderer(renderer: StandaloneRendererContribution): Disposable;
    registerSegmentRenderer(renderer: SegmentRendererContribution): Disposable;
    registerGalleryExtractor(extractor: GalleryExtractorContribution): Disposable;
  };

  readonly faces: {
    /** Synchronously reads active, picker-visible normal QQ system faces if already cached in memory. */
    getCachedSystemFaces(options?: { peer?: Peer }): readonly SystemFaceItem[] | undefined;
    /** Loads active, picker-visible normal QQ system faces (automatically filtered for `peer` when provided). */
    listSystemFaces(options?: { peer?: Peer }): Promise<readonly SystemFaceItem[]>;
    /** Returns recently used normal system face IDs, newest first. */
    getRecentSystemFaces(): readonly number[];
    /** Records a normal system face ID as recently used. */
    recordRecentSystemFace(faceId: number): void;
    /** Requires `media:read`. Reactively reads the account's favorited custom faces. */
    useCustomFaces(options?: { enabled?: boolean }): readonly CustomFace[] | undefined;
    /** Requires `media:read`. Reactively reads owned market faces across all packages. */
    useMarketFaces(options?: { enabled?: boolean }): readonly MarketFace[] | undefined;
    /** Requires `media:read`. Resolves and caches a local display URL for a favorited custom face, with reload support. */
    useCustomFaceAsset(url: string, options?: { enabled?: boolean }): CustomFaceAssetState;
    /** Reactively subscribes to recently used sticker keys (`resId` or `market:<pkgId>:<emojiId>`), newest first. */
    useRecentStickers(): readonly string[];
    /** Records a favorited custom face `resId` as recently used. */
    recordRecentCustomFace(resId: string): void;
    /** Records an owned market face as recently used. */
    recordRecentMarketFace(face: Pick<MarketFace, 'emojiPackageId' | 'emojiId'>): void;
    /** Requires `media:read`. Resolves outgoing segments for sending a favorited custom face. */
    resolveCustomFaceSend(face: CustomFace, asset?: CustomFaceAsset): Promise<ResolvedFaceSendPayload>;
    /** Requires `media:read`. Resolves outgoing segments for sending an owned market face. */
    resolveMarketFaceSend(face: MarketFace): Promise<ResolvedFaceSendPayload>;
    /** Requires `media:read`. Loads a favorited custom face as an inline image item ready for the composer. */
    loadCustomFaceInlineImage(
      face: CustomFace,
      asset?: CustomFaceAsset,
    ): Promise<Extract<ComposerInlineItem, { type: 'image' }>>;
  };

  readonly media: {
    openImage(image: MediaViewerImage | { url: string; summary?: string }): void;
    openVideo(segment: VideoSegment, posterSrc?: string): void;
    /**
     * Returns a same-origin cached avatar URL for `peer` (suitable for `<img>` and `<canvas>` without CORS tainting),
     * a deterministic mock SVG data URL in mock mode, or `null` when unavailable (e.g. `dataline` peers).
     */
    getAvatarUrl(peer: Peer, options?: { size?: AvatarSize; name?: string }): string | null;
    /** Requires `media:read`. Resolves a temporary media URL for an image, video, record, or file segment. */
    resolveUrl(segment: ResolvableMediaSegment, context?: { peer: Peer; outgoing?: boolean }): Promise<string | null>;
    /** Requires `media:read`. Reads bounded binary content for a media target, reusing host caches when available. */
    read(target: ReadableMediaTarget, options?: MediaReadOptions): Promise<MediaReadResult>;
    /** Opens a native save-file dialog and writes bounded image bytes to the chosen location. */
    saveImage(data: Uint8Array | Blob, options?: SaveImageOptions): Promise<SaveImageResult>;
    /** Encodes mono `pcm_s16le` or RIFF/WAVE audio into a Tencent SILK V3 voice payload ready for `record` messages. */
    encodeVoice(input: Uint8Array, options: VoiceEncodeOptions): Promise<VoiceEncodeResult>;
    /** Decodes a Tencent SILK V3 voice payload into mono RIFF/WAVE (default) or raw `pcm_s16le` bytes. */
    decodeVoice(silk: Uint8Array, options?: VoiceDecodeOptions): Promise<VoiceDecodeResult>;
  };

  readonly links: {
    registerHandler(handler: LinkHandler): Disposable;
    open(url: string): void;
  };

  readonly overlays: {
    open(key: string, render: OverlayRenderer): Disposable;
    close(key: string): void;
  };
}

/** Exports expected from an external plugin's renderer-process ESM entry module (`renderer` in `manifest.json`). */
export interface RendererExtensionModule {
  activate: (ctx: RendererExtensionContext) => void | Promise<void>;
  deactivate?: () => void | Promise<void>;
}

/** Renderer extension definition with an explicit `id` (used by bundled extensions and host internals). */
export interface RendererExtensionDefinition extends RendererExtensionModule {
  id: string;
}

export type HostTheme = 'light' | 'dark';
export type HostPlatform = 'darwin' | 'win32' | 'linux' | 'unknown';

/** Shared runtime bridge exposed to dynamically loaded external renderer extensions (`globalThis.__CECILIA_SDK__`). */
export interface CeciliaRendererSdk {
  readonly version: PluginApiVersion;
  readonly React: typeof React;
  readonly ReactDOM: typeof ReactDOM;
  readonly h: typeof React.createElement;
  readonly Fragment: typeof React.Fragment;
  readonly jsxRuntime: {
    readonly jsx: typeof jsx;
    readonly jsxs: typeof jsxs;
    readonly Fragment: typeof JsxFragment;
  };
  readonly query: {
    readonly useQuery: typeof useQuery;
    readonly useMutation: typeof useMutation;
    readonly useInfiniteQuery: typeof useInfiniteQuery;
    readonly useQueryClient: typeof useQueryClient;
  };
  readonly ui: CeciliaUiBridge;
  readonly toast: {
    (message: string): void;
    danger(message: string): void;
  };
  readonly env: {
    getTheme(): HostTheme;
    onThemeChange(listener: (theme: HostTheme) => void): Disposable;
    getReducedMotion(): boolean;
    useReducedMotion(): boolean;
    readonly platform: HostPlatform;
    /** True on Windows/Linux where Cecilia draws custom top-right caption buttons (reserve `152px` on the right of custom headers). */
    readonly hasCustomWindowControls: boolean;
  };
  createSearchIndex<T>(items: readonly T[], fields: (item: T) => SearchFields): SearchMatcher<T>;
  readonly clipboard: {
    writeText(text: string): Promise<void>;
    /**
     * Stages an image in Cecilia's neutral clipboard cache and writes both an OS file reference (`text/uri-list`)
     * and a PNG bitmap fallback to the system clipboard.
     */
    writeImage(data: Uint8Array | Blob, options?: ClipboardWriteImageOptions): Promise<void>;
  };
  openExternalLink(url: string): void;
}

declare global {
  var __CECILIA_SDK__: CeciliaRendererSdk | undefined;
}

/** Returns Cecilia's host-injected renderer runtime bridge, throwing if invoked outside Cecilia's renderer window. */
export function getCeciliaSdk(): CeciliaRendererSdk {
  const sdk = globalThis.__CECILIA_SDK__;
  if (!sdk) {
    throw new Error('Cecilia renderer SDK runtime bridge (`globalThis.__CECILIA_SDK__`) is not available.');
  }
  return sdk;
}

/** Creates a Chinese pinyin-aware search index backed by Cecilia's shared renderer runtime. */
export function createSearchIndex<T>(items: readonly T[], fields: (item: T) => SearchFields): SearchMatcher<T> {
  return getCeciliaSdk().createSearchIndex(items, fields);
}

/** Query method names declared on a plugin RPC contract. */
export type RendererRpcQueryName<TContract extends AnyRpcContract> = keyof TContract['queries'] & string;

/** Mutation method names declared on a plugin RPC contract. */
export type RendererRpcMutationName<TContract extends AnyRpcContract> = keyof TContract['mutations'] & string;

/** Push event names declared on a plugin RPC contract. */
export type RendererRpcEventName<TContract extends AnyRpcContract> = keyof TContract['events'] & string;

/** TanStack Query options object returned by `createRendererRpc(...).queryOptions(...)`. */
export interface RendererRpcQueryOptions<TOutput> {
  readonly queryKey: DataTag<readonly unknown[], TOutput>;
  readonly queryFn: (context: { readonly signal: AbortSignal }) => Promise<TOutput>;
}

/** Compile-time typed facade over `ctx.rpc` for a plugin's renderer-process entrypoint. */
export interface RendererRpcClient<TContract extends AnyRpcContract> {
  query<K extends RendererRpcQueryName<TContract>>(
    method: K,
    ...args: RpcCallArgs<TContract['queries'][K], RendererRpcCallOptions>
  ): Promise<RpcProcedureOutput<TContract['queries'][K]>>;
  mutate<K extends RendererRpcMutationName<TContract>>(
    method: K,
    ...args: RpcCallArgs<TContract['mutations'][K], RendererRpcCallOptions>
  ): Promise<RpcProcedureOutput<TContract['mutations'][K]>>;
  queryKey(): readonly unknown[];
  queryKey<K extends RendererRpcQueryName<TContract>>(
    method: K,
    ...args: RpcPayloadArgs<TContract['queries'][K]>
  ): DataTag<readonly unknown[], RpcProcedureOutput<TContract['queries'][K]>>;
  queryOptions<K extends RendererRpcQueryName<TContract>>(
    method: K,
    ...args: RpcPayloadArgs<TContract['queries'][K]>
  ): RendererRpcQueryOptions<RpcProcedureOutput<TContract['queries'][K]>>;
  invalidate(method?: RendererRpcQueryName<TContract>): Promise<void>;
  onEvent<K extends RendererRpcEventName<TContract>>(
    event: K,
    listener: (payload: TContract['events'][K]) => void,
  ): Disposable;
}

/** Wraps `ctx.rpc` with compile-time contract checking and TanStack Query integration. */
export function createRendererRpc<TContract extends AnyRpcContract>(
  ctx: Pick<RendererExtensionContext, 'rpc'>,
): RendererRpcClient<TContract> {
  function queryKey(): readonly unknown[];
  function queryKey<K extends RendererRpcQueryName<TContract>>(
    method: K,
    ...args: RpcPayloadArgs<TContract['queries'][K]>
  ): DataTag<readonly unknown[], RpcProcedureOutput<TContract['queries'][K]>>;
  function queryKey(method?: string, payload?: unknown) {
    return method === undefined
      ? ctx.rpc.queryKey()
      : payload === undefined
        ? ctx.rpc.queryKey(method)
        : ctx.rpc.queryKey(method, payload);
  }

  return {
    query(method, ...args) {
      const [payload, options] = args;
      return ctx.rpc.query(method, payload, options) as Promise<never>;
    },
    mutate(method, ...args) {
      const [payload, options] = args;
      return ctx.rpc.mutate(method, payload, options) as Promise<never>;
    },
    queryKey,
    queryOptions(method, ...args) {
      const [payload] = args;
      const key = (payload === undefined ? ctx.rpc.queryKey(method) : ctx.rpc.queryKey(method, payload)) as DataTag<
        readonly unknown[],
        never
      >;
      return {
        queryKey: key,
        queryFn: ({ signal }) => ctx.rpc.query(method, payload, { signal }) as Promise<never>,
      };
    },
    invalidate(method) {
      return ctx.rpc.invalidate(method);
    },
    onEvent(event, listener) {
      return ctx.rpc.onEvent(event, listener);
    },
  };
}

/** Identity helper providing type checking and autocompletion for an external plugin's renderer-process entry module. */
export function defineRendererPlugin(plugin: RendererExtensionModule): RendererExtensionModule {
  return plugin;
}
