import { type Peer, samePeer } from '@acidify/cecilia-core/model/peer';
import { useSyncExternalStore } from 'react';

import { getActiveChatSession, subscribeActiveChatSession } from './chat-session';
import type { ActiveWorkspaceView, Disposable } from './types';

/** MainView-level navigation controller available across all tabs (chats, contacts, qzone, collections, and nav views). */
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
let activeView: ActiveWorkspaceView = Object.freeze({ kind: 'builtin', tab: 'chats' });
const viewStoreListeners = new Set<() => void>();
const viewChangeListeners = new Set<(view: ActiveWorkspaceView) => void>();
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
