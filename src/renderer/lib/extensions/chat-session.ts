import { useSyncExternalStore } from 'react';

import type { Conversation } from '#core/model/contact.ts';
import type { ChatMessage } from '#core/model/message.ts';
import type { Peer } from '#core/model/peer.ts';
import type { ChatActions } from '@/components/ChatActions';

/** Live controller for the currently open chat pane, exposed to extensions and overlays. */
export interface ChatSession {
  readonly conversation: Conversation;
  readonly peer: Peer;
  readonly online: boolean;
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
}

let activeSession: ChatSession | null = null;
const listeners = new Set<() => void>();

/** Publishes the active chat pane's session so overlays, commands, and extensions can interact with it. */
export function setActiveChatSession(session: ChatSession | null) {
  if (activeSession === session) return;
  activeSession = session;
  for (const listener of listeners) listener();
}

export function getActiveChatSession(): ChatSession | null {
  return activeSession;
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
