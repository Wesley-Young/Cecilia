import type { ReactNode } from 'react';

import type { Conversation } from '#core/model/contact.ts';
import type { ChatMessage } from '#core/model/message.ts';
import type { Peer } from '#core/model/peer.ts';
import type { ImageFormat, ImageSubType, Segment } from '#core/model/segment.ts';
import type { CoreInputs } from '@/lib/rpc';

export type Disposable = () => void;

/** Collects cleanup callbacks for one renderer extension instance and runs them in reverse order on deactivation. */
export class DisposableBag {
  private readonly items: Disposable[] = [];
  private disposed = false;

  add(disposable: Disposable): Disposable {
    if (this.disposed) {
      try {
        disposable();
      } catch {
        // Ignore cleanup errors after disposal.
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

/** Named UI slots and their strongly typed props contract. */
export interface SlotPropsMap {
  'message.below': {
    segments: readonly Segment[];
    outgoing?: boolean;
    onResize?: () => void;
  };
  'settings.extension-config': {
    id: string;
    config: Record<string, unknown>;
    updateConfig: (patch: Record<string, unknown>) => Promise<void>;
  };
  'chat.header.actions': {
    conversation: Conversation;
    online: boolean;
    activeSidePanel: string | null;
    openSidePanel: (id: string) => void;
    toggleSidePanel: (id: string) => void;
    closeSidePanel: () => void;
    titleMotion: string;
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
  'composer.above': {
    peer: Peer;
    online: boolean;
  };
}

export type SlotName = keyof SlotPropsMap;

export interface SlotContribution<K extends SlotName = SlotName> {
  id: string;
  extensionId: string;
  priority: number;
  render: (props: SlotPropsMap[K]) => ReactNode;
}

export type OutgoingMessageSource = 'composer' | 'super-face' | 'custom-face' | 'market-face' | 'extension';

export interface OutgoingMessageDraft {
  peer: Peer;
  source: OutgoingMessageSource;
  content: CoreInputs['messages']['send']['content'];
  reply?: number | null;
}

export type BeforeSendResult =
  | { action: 'continue'; content?: CoreInputs['messages']['send']['content'] }
  | { action: 'cancel'; reason?: string };

export type BeforeSendHook = (draft: OutgoingMessageDraft) => BeforeSendResult | Promise<BeforeSendResult>;

export type TextTransform = (text: string) => string;

export interface LinkOpenHelpers {
  openPeer?: (peer: Peer) => void;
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
  resolve: (url: string) => LinkResolution | null;
}

export type OverlayRenderer = (controls: { close: () => void }) => ReactNode;

export interface CommandContribution {
  id: string;
  title: string;
  icon?: ReactNode;
  run: (...args: unknown[]) => unknown | Promise<unknown>;
}

/** Named context menu locations and the data handed to `when` / `onAction`. */
export interface MenuContextMap {
  'menu.message': {
    message?: ChatMessage;
    peer?: Peer;
    selectedText?: string;
    linkHref?: string;
  };
  'menu.conversation': {
    conversation: Conversation;
    online: boolean;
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
  onAction?: (ctx: MenuContextMap[K]) => void | Promise<void>;
}

export interface ResolvedMenuItem {
  key: string;
  extensionId: string;
  label: string;
  icon?: ReactNode;
  variant?: 'default' | 'danger';
  group: string;
  run: () => void;
}

export interface ChatSidePanelContribution {
  id: string;
  title: string;
  priority?: number;
  when?: (ctx: { conversation: Conversation; online: boolean }) => boolean;
  render: (ctx: { conversation: Conversation; isOpen: boolean; close: () => void }) => ReactNode;
}

export type ComposerToolbarSide = 'left' | 'right';

export type ComposerInlineItem =
  | { type: 'text'; text: string }
  | { type: 'face'; faceId: number; summary: string }
  | { type: 'mention'; uin: number | null; name: string };

export interface ComposerSendOptions {
  /** Origin tag passed to `beforeSend` hooks (defaults to `'extension'`). */
  source?: OutgoingMessageSource;
  /** Optional image payload recorded for the local recall-reedit window when the sent message is an editable sticker/image. */
  reeditImage?: {
    blob: Blob;
    format: ImageFormat;
    width: number;
    height: number;
    subType?: ImageSubType;
  };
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
  sendContent(content: CoreInputs['messages']['send']['content'], options?: ComposerSendOptions): Promise<void>;
  /** Displays or clears a transient error message in the composer. */
  setError(message: string | undefined): void;
  /** Notifies the enclosing chat pane that a message or file was dispatched. */
  notifySent(): void;
  /** Moves focus back to the composer editor. */
  focus(): void;
}

export interface ComposerToolbarButtonContribution {
  id: string;
  label: string;
  defaultSide: ComposerToolbarSide;
  priority?: number;
  renderIcon: (sizeClass: string) => ReactNode;
  render: (ctx: ComposerToolbarContext) => ReactNode;
}

/** Capability facade handed to an extension's renderer-process `activate()` entrypoint. */
export interface RendererExtensionContext {
  readonly id: string;
  readonly subscriptions: DisposableBag;

  readonly rpc: {
    query<TOutput = unknown>(method: string, payload?: unknown): Promise<TOutput>;
    mutate<TOutput = unknown>(method: string, payload?: unknown): Promise<TOutput>;
    queryKey(method?: string, payload?: unknown): readonly unknown[];
    invalidate(method?: string): Promise<void>;
  };

  readonly config: {
    get<T extends Record<string, unknown> = Record<string, unknown>>(): T;
    useConfig<T extends Record<string, unknown> = Record<string, unknown>>(): T;
    update(patch: Record<string, unknown>): Promise<void>;
    onChange(listener: (config: Record<string, unknown>) => void): Disposable;
  };

  readonly slots: {
    register<K extends SlotName>(
      slot: K,
      entry: {
        id: string;
        priority?: number;
        render: (props: SlotPropsMap[K]) => ReactNode;
      },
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
  };

  readonly composer: {
    registerToolbarButton(button: ComposerToolbarButtonContribution): Disposable;
  };

  readonly messages: {
    onBeforeSend(hook: BeforeSendHook, options?: { priority?: number }): Disposable;
    registerTextTransform(transform: TextTransform, options?: { priority?: number }): Disposable;
  };

  readonly links: {
    registerHandler(handler: LinkHandler): Disposable;
  };

  readonly overlays: {
    open(key: string, render: OverlayRenderer): Disposable;
    close(key: string): void;
  };
}

export interface RendererExtensionDefinition {
  id: string;
  activate: (ctx: RendererExtensionContext) => void | Promise<void>;
  deactivate?: () => void | Promise<void>;
}
