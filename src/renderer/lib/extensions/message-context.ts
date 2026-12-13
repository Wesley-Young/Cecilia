import { createContext, useContext } from 'react';

import type { ChatMessage } from '#core/model/message.ts';
import { filterSlotEntries, useSlotEntries } from './registry';

/** Message-level context supplied by `MessageBubble` so context menus and floating headers stay decoupled from features. */
export interface MessageRowContextValue {
  message: ChatMessage;
  onToggleReaction?: (code: string, type: number, isAdd: boolean) => void;
}

export const MessageRowContext = createContext<MessageRowContextValue | undefined>(undefined);

/** Returns the enclosing message row context, or undefined outside a non-selecting `MessageBubble`. */
export const useMessageRowContext = () => useContext(MessageRowContext);

const probePoint = { x: 0, y: 0 };
const noop = () => {};

/** Whether any active extension contributes a floating header capsule to this message's context menu. */
export function useHasMessageMenuHeader(): boolean {
  const row = useMessageRowContext();
  const entries = useSlotEntries('context-menu.message-header');
  if (!row || entries.length === 0) return false;
  return (
    filterSlotEntries(entries, {
      message: row.message,
      at: probePoint,
      onClose: noop,
      ...(row.onToggleReaction ? { onToggleReaction: row.onToggleReaction } : {}),
    }).length > 0
  );
}
