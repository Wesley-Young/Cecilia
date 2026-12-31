import { type Peer, samePeer } from '@acidify/cecilia-core/model/peer';
import { useSyncExternalStore } from 'react';

import { getActiveChatSession, subscribeActiveChatSession } from './chat-session';
import type {
  ActiveWorkspaceView,
  Disposable,
  HostAppInfo,
  MessagePreviewOptions,
  WindowTitleProvider,
  WorkspaceWindowContext,
} from './types';

export type { HostAppInfo, MessagePreviewOptions, WindowTitleProvider, WorkspaceWindowContext };

export interface MessagePreviewRequest {
  peer: Peer;
  seq: number;
  reply: boolean;
  initialDraft?: string;
}

type MessagePreviewOpener = (request: MessagePreviewRequest) => void;

/** MainView-level navigation controller available across all tabs (chats, contacts, settings, and nav views). */
export interface WorkspaceController {
  openChat(peer: Peer): void;
  openNavView(extensionId: string, viewId: string): void;
}

const pendingJumpTimeoutMs = 5_000;

interface PendingJump {
  peer: Peer;
  seq: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: (jumped: boolean) => void;
}

let controller: WorkspaceController | null = null;
let messagePreviewOpener: MessagePreviewOpener | null = null;
let activeView: ActiveWorkspaceView = Object.freeze({ kind: 'builtin', tab: 'chats' });
const viewStoreListeners = new Set<() => void>();
const viewChangeListeners = new Set<(view: ActiveWorkspaceView) => void>();
let windowContext: WorkspaceWindowContext = Object.freeze({
  inMainView: false,
  tabLabel: '',
  selectedChat: null,
});
const windowContextStoreListeners = new Set<() => void>();
const windowContextChangeListeners = new Set<(ctx: WorkspaceWindowContext) => void>();
let pendingJump: PendingJump | null = null;

function clearPendingJump(result: boolean) {
  if (!pendingJump) return;
  const current = pendingJump;
  pendingJump = null;
  clearTimeout(current.timer);
  current.resolve(result);
}

subscribeActiveChatSession((session) => {
  if (!pendingJump || !session || !samePeer(session.peer, pendingJump.peer)) return;
  const current = pendingJump;
  pendingJump = null;
  clearTimeout(current.timer);
  void session.jumpToSeq(current.seq).then(
    (jumped) => current.resolve(jumped),
    () => current.resolve(false),
  );
});

function sameActiveView(a: ActiveWorkspaceView, b: ActiveWorkspaceView): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'builtin' && b.kind === 'builtin') return a.tab === b.tab;
  if (a.kind === 'nav-view' && b.kind === 'nav-view') {
    return a.extensionId === b.extensionId && a.viewId === b.viewId;
  }
  return false;
}

/** Registers `MainView`'s top-level navigation handlers so extensions can navigate regardless of the active tab. */
export function registerWorkspaceController(next: WorkspaceController): Disposable {
  controller = next;
  return () => {
    if (controller === next) {
      controller = null;
      clearPendingJump(false);
    }
  };
}

/** Publishes the currently active top-level view in `MainView`. */
export function setActiveWorkspaceView(next: ActiveWorkspaceView) {
  if (sameActiveView(activeView, next)) return;
  activeView = Object.freeze(next);
  for (const listener of viewStoreListeners) listener();
  for (const listener of [...viewChangeListeners]) {
    try {
      listener(activeView);
    } catch (error) {
      console.error('[extension] active view change listener failed', error);
    }
  }
}

export function getActiveWorkspaceView(): ActiveWorkspaceView {
  return activeView;
}

export function useActiveWorkspaceView(): ActiveWorkspaceView {
  return useSyncExternalStore(
    (listener) => {
      viewStoreListeners.add(listener);
      return () => {
        viewStoreListeners.delete(listener);
      };
    },
    () => activeView,
  );
}

export function subscribeActiveWorkspaceView(listener: (view: ActiveWorkspaceView) => void): Disposable {
  viewChangeListeners.add(listener);
  return () => {
    viewChangeListeners.delete(listener);
  };
}

function sameWindowContext(a: WorkspaceWindowContext, b: WorkspaceWindowContext): boolean {
  return a.inMainView === b.inMainView && a.tabLabel === b.tabLabel && a.selectedChat === b.selectedChat;
}

/** Publishes the main window's current view label and selected conversation for extensions such as window-title. */
export function setWorkspaceWindowContext(next: WorkspaceWindowContext) {
  if (sameWindowContext(windowContext, next)) return;
  windowContext = Object.freeze(next);
  for (const listener of windowContextStoreListeners) listener();
  for (const listener of [...windowContextChangeListeners]) {
    try {
      listener(windowContext);
    } catch (error) {
      console.error('[extension] workspace window context listener failed', error);
    }
  }
}

export function getWorkspaceWindowContext(): WorkspaceWindowContext {
  return windowContext;
}

export function useWorkspaceWindowContext(): WorkspaceWindowContext {
  return useSyncExternalStore(
    (listener) => {
      windowContextStoreListeners.add(listener);
      return () => {
        windowContextStoreListeners.delete(listener);
      };
    },
    () => windowContext,
  );
}

export function subscribeWorkspaceWindowContext(listener: (ctx: WorkspaceWindowContext) => void): Disposable {
  windowContextChangeListeners.add(listener);
  return () => {
    windowContextChangeListeners.delete(listener);
  };
}

let hostAppInfo: HostAppInfo = Object.freeze({
  name: 'Cecilia',
  version: '',
  backendMode: 'local',
});
const appInfoStoreListeners = new Set<() => void>();
const appInfoChangeListeners = new Set<(info: HostAppInfo) => void>();

interface RegisteredTitleProvider {
  extensionId: string;
  priority: number;
  provider: WindowTitleProvider;
}

const titleProviders: RegisteredTitleProvider[] = [];

function syncDocumentTitle() {
  let resolved: string | undefined;
  for (const entry of titleProviders) {
    try {
      const candidate = entry.provider()?.trim();
      if (candidate) {
        resolved = candidate;
        break;
      }
    } catch (error) {
      console.error(`[extension:${entry.extensionId}] window title provider failed`, error);
    }
  }
  const nextTitle = resolved || hostAppInfo.name || 'Cecilia';
  if (typeof document !== 'undefined' && document.title !== nextTitle) {
    document.title = nextTitle;
  }
}

/** Publishes read-only host shell metadata (app name, version, and local/remote backend mode) for extensions. */
export function setHostAppInfo(next: HostAppInfo) {
  if (
    hostAppInfo.name === next.name &&
    hostAppInfo.version === next.version &&
    hostAppInfo.backendMode === next.backendMode
  ) {
    return;
  }
  hostAppInfo = Object.freeze({
    name: next.name || 'Cecilia',
    version: next.version,
    backendMode: next.backendMode,
  });
  for (const listener of appInfoStoreListeners) listener();
  for (const listener of [...appInfoChangeListeners]) {
    try {
      listener(hostAppInfo);
    } catch (error) {
      console.error('[extension] app info change listener failed', error);
    }
  }
  syncDocumentTitle();
}

export function getHostAppInfo(): HostAppInfo {
  return hostAppInfo;
}

export function useHostAppInfo(): HostAppInfo {
  return useSyncExternalStore(
    (listener) => {
      appInfoStoreListeners.add(listener);
      return () => {
        appInfoStoreListeners.delete(listener);
      };
    },
    () => hostAppInfo,
  );
}

export function subscribeHostAppInfo(listener: (info: HostAppInfo) => void): Disposable {
  appInfoChangeListeners.add(listener);
  return () => {
    appInfoChangeListeners.delete(listener);
  };
}

export function registerWindowTitleProvider(
  extensionId: string,
  provider: WindowTitleProvider,
  priority = 0,
): Disposable {
  const entry: RegisteredTitleProvider = { extensionId, priority, provider };
  titleProviders.push(entry);
  titleProviders.sort((a, b) => b.priority - a.priority);
  syncDocumentTitle();
  return () => {
    const index = titleProviders.indexOf(entry);
    if (index !== -1) {
      titleProviders.splice(index, 1);
      syncDocumentTitle();
    }
  };
}

export function invalidateWindowTitle() {
  syncDocumentTitle();
}

export function openWorkspaceChat(peer: Peer) {
  if (controller) {
    controller.openChat(peer);
    return;
  }
  getActiveChatSession()?.openChat(peer);
}

export function openWorkspaceNavView(extensionId: string, viewId: string) {
  controller?.openNavView(extensionId, viewId);
}

export function registerMessagePreviewOpener(opener: MessagePreviewOpener): Disposable {
  messagePreviewOpener = opener;
  return () => {
    if (messagePreviewOpener === opener) {
      messagePreviewOpener = null;
    }
  };
}

export function openWorkspaceMessagePreview(peer: Peer, seq: number, options?: MessagePreviewOptions) {
  const normalizedPeer: Peer = { scene: peer.scene, uin: peer.uin };
  if (messagePreviewOpener) {
    messagePreviewOpener({
      peer: normalizedPeer,
      seq,
      reply: options?.reply ?? true,
      ...(options?.initialDraft ? { initialDraft: options.initialDraft } : {}),
    });
    return;
  }
  void jumpToWorkspaceMessage(normalizedPeer, seq);
}

/**
 * Jumps to `seq` in `peer`, switching tabs and opening the target conversation first when needed.
 * Resolves `true` when the message was located and scrolled into view.
 */
export function jumpToWorkspaceMessage(peer: Peer, seq: number): Promise<boolean> {
  const session = getActiveChatSession();
  if (activeView.kind === 'builtin' && activeView.tab === 'chats' && session && samePeer(session.peer, peer)) {
    clearPendingJump(false);
    return session.jumpToSeq(seq);
  }
  if (!controller && !session) {
    return Promise.resolve(false);
  }
  clearPendingJump(false);
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      clearPendingJump(false);
    }, pendingJumpTimeoutMs);
    pendingJump = {
      peer: { scene: peer.scene, uin: peer.uin },
      seq,
      timer,
      resolve,
    };
    openWorkspaceChat(peer);
  });
}
