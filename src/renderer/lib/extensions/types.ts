import type { ReactNode } from 'react';

import type { Peer } from '#core/model/peer.ts';
import type { Segment } from '#core/model/segment.ts';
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
}

export type SlotName = keyof SlotPropsMap;

export interface SlotContribution<K extends SlotName = SlotName> {
  id: string;
  extensionId: string;
  priority: number;
  render: (props: SlotPropsMap[K]) => ReactNode;
}

export type OutgoingMessageSource = 'composer' | 'custom-face' | 'market-face';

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
