import type { ChatMessage } from '@acidify/cecilia-core/model/message';
import { useSyncExternalStore } from 'react';

import type { ComposerDraftSnapshot, ComposerInlineItem, Disposable } from './types';

/** Live imperative bridge for the active chat pane's composer editor, consumed by `ctx.composer.*`. */
export interface ActiveComposerController {
  getDraftText(): string;
  clearDraft(): void;
  replaceDraft(items: readonly ComposerInlineItem[], options?: { focus?: boolean }): void;
  insert(items: readonly ComposerInlineItem[], options?: { focus?: boolean }): void;
  insertText(text: string, options?: { focus?: boolean }): void;
  setReply(message: ChatMessage | undefined): void;
  focus(): void;
}

let activeController: ActiveComposerController | null = null;
let activeDraft: ComposerDraftSnapshot | null = null;
const draftListeners = new Set<(draft: ComposerDraftSnapshot | null) => void>();

export function setActiveComposerController(controller: ActiveComposerController | null) {
  activeController = controller;
}

export function getActiveComposerController(): ActiveComposerController | null {
  return activeController;
}

function sameDraftSnapshot(a: ComposerDraftSnapshot | null, b: ComposerDraftSnapshot | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.peer.scene === b.peer.scene &&
    a.peer.uin === b.peer.uin &&
    a.text === b.text &&
    a.plainTextOnly === b.plainTextOnly &&
    a.composing === b.composing &&
    a.focused === b.focused &&
    a.disabled === b.disabled &&
    a.hasReply === b.hasReply &&
    a.typeaheadOpen === b.typeaheadOpen
  );
}

export function setActiveComposerDraft(next: ComposerDraftSnapshot | null) {
  if (sameDraftSnapshot(activeDraft, next)) return;
  activeDraft = next;
  for (const listener of draftListeners) {
    try {
      listener(activeDraft);
    } catch (error) {
      console.error('[extension] composer draft listener failed', error);
    }
  }
}

export function getActiveComposerDraft(): ComposerDraftSnapshot | null {
  return activeDraft;
}

export function subscribeActiveComposerDraft(listener: (draft: ComposerDraftSnapshot | null) => void): Disposable {
  draftListeners.add(listener);
  return () => {
    draftListeners.delete(listener);
  };
}

export function useActiveComposerDraft(): ComposerDraftSnapshot | null {
  return useSyncExternalStore(
    (listener) => subscribeActiveComposerDraft(listener),
    () => activeDraft,
  );
}
