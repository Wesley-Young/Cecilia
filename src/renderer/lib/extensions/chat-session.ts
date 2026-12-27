import type { Conversation } from '@acidify/cecilia-core/model/contact';
import type { ChatMessage } from '@acidify/cecilia-core/model/message';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { useSyncExternalStore } from 'react';

import type { ChatActions } from '@/components/ChatActions';
import type { ActiveChatSnapshot, Disposable } from './types';

/** Live controller for the currently open chat pane, exposed to extensions and overlays. */
export interface ChatSession {
  readonly conversation: Conversation;
  readonly peer: Peer;
  readonly online: boolean;
  readonly canSend: boolean;
  readonly actions: ChatActions;
  readonly activeSidePanel: string | null;
  openSidePanel(id: string): void;
  toggleSidePanel(id: string): void;
  closeSidePanel(): void;
  jumpToSeq(seq: number): Promise<boolean>;
  openChat(peer: Peer): void;
  insertText(text: string): void;
  mention(uin: number | null, name: string): void;
  setReply(message: ChatMessage | undefined): void;
  notifyMessageSent(message?: ChatMessage): void;
}

let activeSession: ChatSession | null = null;
let activeSnapshot: ActiveChatSnapshot | null = null;
const listeners = new Set<() => void>();
const sessionListeners = new Set<(session: ChatSession | null) => void>();
const snapshotListeners = new Set<(snapshot: ActiveChatSnapshot | null) => void>();

function buildSnapshot(session: ChatSession | null): ActiveChatSnapshot | null {
  if (!session) return null;
  return Object.freeze({
    conversation: session.conversation,
    peer: session.peer,
    online: session.online,
    canSend: session.canSend,
    activeSidePanel: session.activeSidePanel,
  });
}

/** Publishes the active chat pane's session so overlays, commands, and extensions can interact with it. */
export function setActiveChatSession(session: ChatSession | null) {
  if (activeSession === session) return;
  activeSession = session;
  activeSnapshot = buildSnapshot(session);
  for (const listener of listeners) listener();
  for (const listener of [...sessionListeners]) {
    try {
      listener(activeSession);
    } catch (error) {
      console.error('[extension] active chat session listener failed', error);
    }
  }
  for (const listener of [...snapshotListeners]) {
    try {
      listener(activeSnapshot);
    } catch (error) {
      console.error('[extension] active chat change listener failed', error);
    }
  }
}

export function subscribeActiveChatSession(listener: (session: ChatSession | null) => void): Disposable {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

export function getActiveChatSession(): ChatSession | null {
  return activeSession;
}

export function getActiveChatSnapshot(): ActiveChatSnapshot | null {
  return activeSnapshot;
}

export function useActiveChatSession(): ChatSession | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => activeSession,
  );
}

export function useActiveChatSnapshot(): ActiveChatSnapshot | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => activeSnapshot,
  );
}

export function subscribeActiveChatSnapshot(listener: (snapshot: ActiveChatSnapshot | null) => void): Disposable {
  snapshotListeners.add(listener);
  return () => {
    snapshotListeners.delete(listener);
  };
}
