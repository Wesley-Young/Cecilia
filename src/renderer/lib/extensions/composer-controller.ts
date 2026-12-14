import type { ChatMessage } from '@acidify/cecilia-core/model/message';

import type { ComposerInlineItem } from './types';

/** Live imperative bridge for the active chat pane's composer editor, consumed by `ctx.composer.*`. */
export interface ActiveComposerController {
  getDraftText(): string;
  insert(items: readonly ComposerInlineItem[], options?: { focus?: boolean }): void;
  insertText(text: string, options?: { focus?: boolean }): void;
  setReply(message: ChatMessage | undefined): void;
  focus(): void;
}

let activeController: ActiveComposerController | null = null;

export function setActiveComposerController(controller: ActiveComposerController | null) {
  activeController = controller;
}

export function getActiveComposerController(): ActiveComposerController | null {
  return activeController;
}
