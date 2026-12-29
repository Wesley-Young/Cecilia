import type { ChatMessage } from '@acidify/cecilia-core/model/message';
import type { PluginContextMenuItem } from '@acidify/cecilia-plugin-sdk/ui';
import { createContext, useContext } from 'react';

import { filterSlotEntries, useMenuItems, useSlotEntries } from './registry';
import type { MediaViewerImage, ResolvedMenuItem } from './types';

/** Message-level context supplied by `MessageBubble` so context menus and floating headers stay decoupled from features. */
export interface MessageRowContextValue {
  message: ChatMessage;
  /** True while a recall request is currently in flight for this message. */
  recalling?: boolean;
  /** Called when dynamic content inside this row grows so the message list can keep it visible. */
  onContentResize?: (element?: HTMLElement | null) => void;
}

export const MessageRowContext = createContext<MessageRowContextValue | undefined>(undefined);

/** Returns the enclosing message row context, or undefined outside a non-selecting `MessageBubble`. */
export const useMessageRowContext = () => useContext(MessageRowContext);

/** Controls whether bubbles inside a subtree include host `menu.message` extensions and/or append custom menu items. */
export interface MessageMenuModeValue {
  includeExtensionMenu: boolean;
  customMenuItems?: readonly PluginContextMenuItem[];
}

export const MessageMenuModeContext = createContext<MessageMenuModeValue | undefined>(undefined);

/** Returns the enclosing message menu mode override, or undefined in the main chat. */
export const useMessageMenuMode = () => useContext(MessageMenuModeContext);

const emptyCustomMenuItems: readonly PluginContextMenuItem[] = [];

/** Returns custom menu items supplied for a non-chat message bubble subtree, if any. */
export function useCustomMessageMenuItems(): readonly PluginContextMenuItem[] {
  return useContext(MessageMenuModeContext)?.customMenuItems ?? emptyCustomMenuItems;
}

const customMenuPrefix = 'custom:';

/** Namespaces a plugin-supplied custom context menu item id so it never collides with built-in action ids. */
export function customMessageMenuKey(id: string): string {
  return `${customMenuPrefix}${id}`;
}

/** Collects disabled item keys for plugin-supplied custom context menu items. */
export function customMessageMenuDisabledKeys(items: readonly PluginContextMenuItem[]): string[] {
  const keys: string[] = [];
  for (const item of items) {
    if (item.type !== 'separator' && item.isDisabled) {
      keys.push(customMessageMenuKey(item.id));
    }
  }
  return keys;
}

/** Dispatches a selected key to a matching plugin-supplied custom context menu item. */
export function runCustomMessageMenuItem(items: readonly PluginContextMenuItem[], key: string): void {
  if (!key.startsWith(customMenuPrefix)) return;
  const id = key.slice(customMenuPrefix.length);
  const matched = items.find((item) => item.type !== 'separator' && item.id === id);
  if (matched && matched.type !== 'separator') {
    matched.onAction?.();
  }
}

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
    }).length > 0
  );
}

/** Resolves `menu.message` extension items for the enclosing message row or a standalone image target (e.g. forwards). */
export function useRowMessageMenuItems(
  enabled = true,
  extra?: { linkHref?: string; selectedText?: string; image?: MediaViewerImage; imageReady?: boolean },
): readonly ResolvedMenuItem[] {
  const row = useMessageRowContext();
  const menuMode = useContext(MessageMenuModeContext);
  const allowExtensionMenu = menuMode?.includeExtensionMenu !== false;
  return useMenuItems(
    'menu.message',
    enabled && allowExtensionMenu && (row || extra?.image)
      ? {
          ...(row ? { message: row.message, peer: row.message.peer } : {}),
          ...(row?.recalling ? { recalling: true } : {}),
          ...(extra?.selectedText ? { selectedText: extra.selectedText } : {}),
          ...(extra?.linkHref ? { linkHref: extra.linkHref } : {}),
          ...(extra?.image ? { image: extra.image } : {}),
          ...(extra?.imageReady !== undefined ? { imageReady: extra.imageReady } : {}),
        }
      : undefined,
  );
}
