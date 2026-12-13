import { useSyncExternalStore } from 'react';

import type {
  BeforeSendHook,
  ChatSidePanelContribution,
  CommandContribution,
  ComposerToolbarButtonContribution,
  Disposable,
  LinkHandler,
  LinkResolution,
  MenuContextMap,
  MenuItemContribution,
  MenuLocation,
  OutgoingMessageDraft,
  OverlayRenderer,
  ResolvedMenuItem,
  SlotContribution,
  SlotName,
  TextTransform,
} from './types';

function comparePriority(
  a: { priority: number; extensionId: string; id: string },
  b: { priority: number; extensionId: string; id: string },
): number {
  return b.priority - a.priority || a.extensionId.localeCompare(b.extensionId) || a.id.localeCompare(b.id);
}

// --- Slot Registry ---

const slotEntries = new Map<SlotName, SlotContribution[]>();
const slotSnapshots = new Map<SlotName, readonly SlotContribution[]>();
const slotListeners = new Map<SlotName, Set<() => void>>();
const emptySlots: readonly SlotContribution[] = [];

function notifySlot(slot: SlotName) {
  const list = slotEntries.get(slot);
  slotSnapshots.set(slot, list ? [...list] : emptySlots);
  const listeners = slotListeners.get(slot);
  if (!listeners) return;
  for (const listener of listeners) listener();
}

export function registerSlot<K extends SlotName>(slot: K, contribution: SlotContribution<K>): Disposable {
  const list = slotEntries.get(slot) ?? [];
  list.push(contribution as unknown as SlotContribution);
  list.sort(comparePriority);
  slotEntries.set(slot, list);
  notifySlot(slot);
  return () => {
    const current = slotEntries.get(slot);
    if (!current) return;
    const index = current.indexOf(contribution as unknown as SlotContribution);
    if (index !== -1) {
      current.splice(index, 1);
      notifySlot(slot);
    }
  };
}

export function useSlotEntries<K extends SlotName>(slot: K): readonly SlotContribution<K>[] {
  return useSyncExternalStore(
    (listener) => {
      let set = slotListeners.get(slot);
      if (!set) {
        set = new Set();
        slotListeners.set(slot, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    },
    () => (slotSnapshots.get(slot) ?? emptySlots) as readonly SlotContribution<K>[],
  );
}

// --- Command Registry ---

interface RegisteredCommand {
  extensionId: string;
  command: CommandContribution;
}

const commandMap = new Map<string, RegisteredCommand>();

export function registerCommand(extensionId: string, command: CommandContribution): Disposable {
  const entry: RegisteredCommand = { extensionId, command };
  commandMap.set(command.id, entry);
  return () => {
    if (commandMap.get(command.id) === entry) {
      commandMap.delete(command.id);
    }
  };
}

export function hasCommand(id: string): boolean {
  return commandMap.has(id);
}

export async function executeCommand<T = unknown>(id: string, ...args: unknown[]): Promise<T | undefined> {
  const entry = commandMap.get(id);
  if (!entry) return undefined;
  try {
    return (await entry.command.run(...args)) as T;
  } catch (error) {
    console.error(`[extension:${entry.extensionId}] command "${id}" failed`, error);
    return undefined;
  }
}

// --- Menu Contribution Registry ---

interface RegisteredMenuItem<K extends MenuLocation = MenuLocation> {
  id: string;
  extensionId: string;
  priority: number;
  item: MenuItemContribution<K>;
}

const menuEntries = new Map<MenuLocation, RegisteredMenuItem[]>();
const menuListeners = new Map<MenuLocation, Set<() => void>>();
const menuVersions = new Map<MenuLocation, number>();

function notifyMenu(location: MenuLocation) {
  menuVersions.set(location, (menuVersions.get(location) ?? 0) + 1);
  const listeners = menuListeners.get(location);
  if (!listeners) return;
  for (const listener of listeners) listener();
}

export function registerMenuItem<K extends MenuLocation>(
  extensionId: string,
  location: K,
  item: MenuItemContribution<K>,
): Disposable {
  const entry: RegisteredMenuItem<K> = {
    id: item.id,
    extensionId,
    priority: item.priority ?? 0,
    item,
  };
  const list = menuEntries.get(location) ?? [];
  list.push(entry as unknown as RegisteredMenuItem);
  list.sort(comparePriority);
  menuEntries.set(location, list);
  notifyMenu(location);
  return () => {
    const current = menuEntries.get(location);
    if (!current) return;
    const index = current.indexOf(entry as unknown as RegisteredMenuItem);
    if (index !== -1) {
      current.splice(index, 1);
      notifyMenu(location);
    }
  };
}

export function useMenuItems<K extends MenuLocation>(
  location: K,
  ctx: MenuContextMap[K] | undefined,
): ResolvedMenuItem[] {
  useSyncExternalStore(
    (listener) => {
      let set = menuListeners.get(location);
      if (!set) {
        set = new Set();
        menuListeners.set(location, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    },
    () => menuVersions.get(location) ?? 0,
  );
  if (!ctx) return [];
  const entries = (menuEntries.get(location) ?? []) as RegisteredMenuItem<K>[];
  const resolved: ResolvedMenuItem[] = [];
  for (const entry of entries) {
    const { item, extensionId } = entry;
    try {
      if (item.when && !item.when(ctx)) continue;
      const label = typeof item.label === 'function' ? item.label(ctx) : item.label;
      const icon = typeof item.icon === 'function' ? item.icon(ctx) : item.icon;
      resolved.push({
        key: `ext:${extensionId}:${item.id}`,
        extensionId,
        label,
        ...(icon !== undefined ? { icon } : {}),
        ...(item.variant !== undefined ? { variant: item.variant } : {}),
        group: item.group ?? 'extension',
        run: () => {
          if (item.onAction) {
            void Promise.resolve(item.onAction(ctx)).catch((error: unknown) => {
              console.error(`[extension:${extensionId}] menu "${item.id}" action failed`, error);
            });
          } else if (item.command) {
            void executeCommand(item.command, ctx);
          }
        },
      });
    } catch (error) {
      console.error(`[extension:${extensionId}] menu "${item.id}" evaluation failed`, error);
    }
  }
  return resolved;
}

// --- Chat Side Panel Registry ---

export interface RegisteredSidePanel {
  id: string;
  extensionId: string;
  priority: number;
  panel: ChatSidePanelContribution;
}

const sidePanels: RegisteredSidePanel[] = [];
const sidePanelListeners = new Set<() => void>();
let sidePanelSnapshot: readonly RegisteredSidePanel[] = [];

function notifySidePanels() {
  sidePanelSnapshot = [...sidePanels];
  for (const listener of sidePanelListeners) listener();
}

export function registerSidePanel(extensionId: string, panel: ChatSidePanelContribution): Disposable {
  const entry: RegisteredSidePanel = {
    id: panel.id,
    extensionId,
    priority: panel.priority ?? 0,
    panel,
  };
  sidePanels.push(entry);
  sidePanels.sort(comparePriority);
  notifySidePanels();
  return () => {
    const index = sidePanels.indexOf(entry);
    if (index !== -1) {
      sidePanels.splice(index, 1);
      notifySidePanels();
    }
  };
}

export function useChatSidePanels(): readonly RegisteredSidePanel[] {
  return useSyncExternalStore(
    (listener) => {
      sidePanelListeners.add(listener);
      return () => {
        sidePanelListeners.delete(listener);
      };
    },
    () => sidePanelSnapshot,
  );
}

// --- Composer Toolbar Registry ---

export interface RegisteredComposerToolbarButton {
  id: string;
  extensionId: string;
  priority: number;
  button: ComposerToolbarButtonContribution;
}

const toolbarButtons: RegisteredComposerToolbarButton[] = [];
const toolbarListeners = new Set<() => void>();
let toolbarSnapshot: readonly RegisteredComposerToolbarButton[] = [];

function notifyToolbarButtons() {
  toolbarSnapshot = [...toolbarButtons];
  for (const listener of toolbarListeners) listener();
}

export function registerComposerToolbarButton(
  extensionId: string,
  button: ComposerToolbarButtonContribution,
): Disposable {
  const entry: RegisteredComposerToolbarButton = {
    id: button.id,
    extensionId,
    priority: button.priority ?? 0,
    button,
  };
  const existingIndex = toolbarButtons.findIndex((item) => item.id === button.id);
  if (existingIndex !== -1) toolbarButtons.splice(existingIndex, 1);
  toolbarButtons.push(entry);
  toolbarButtons.sort(comparePriority);
  notifyToolbarButtons();
  return () => {
    const index = toolbarButtons.indexOf(entry);
    if (index !== -1) {
      toolbarButtons.splice(index, 1);
      notifyToolbarButtons();
    }
  };
}

export function getComposerToolbarButtons(): readonly RegisteredComposerToolbarButton[] {
  return toolbarSnapshot;
}

export function useComposerToolbarButtons(): readonly RegisteredComposerToolbarButton[] {
  return useSyncExternalStore(
    (listener) => {
      toolbarListeners.add(listener);
      return () => {
        toolbarListeners.delete(listener);
      };
    },
    () => toolbarSnapshot,
  );
}

// --- Before-Send Pipeline ---

interface RegisteredBeforeSend {
  id: string;
  extensionId: string;
  priority: number;
  hook: BeforeSendHook;
}

const beforeSendHooks: RegisteredBeforeSend[] = [];
let nextHookId = 1;

export function registerBeforeSend(extensionId: string, hook: BeforeSendHook, priority = 0): Disposable {
  const entry: RegisteredBeforeSend = { id: String(nextHookId++), extensionId, priority, hook };
  beforeSendHooks.push(entry);
  beforeSendHooks.sort(comparePriority);
  return () => {
    const index = beforeSendHooks.indexOf(entry);
    if (index !== -1) beforeSendHooks.splice(index, 1);
  };
}

export async function runBeforeSend(
  draft: OutgoingMessageDraft,
): Promise<{ cancelled: true; reason?: string } | { cancelled: false; content: OutgoingMessageDraft['content'] }> {
  let content = draft.content;
  for (const entry of [...beforeSendHooks]) {
    try {
      const result = await entry.hook({ ...draft, content });
      if (result.action === 'cancel') {
        return { cancelled: true, ...(result.reason ? { reason: result.reason } : {}) };
      }
      if (result.content) {
        content = result.content;
      }
    } catch (error) {
      console.error(`[extension:${entry.extensionId}] beforeSend hook failed`, error);
    }
  }
  return { cancelled: false, content };
}

// --- Display Text Transform Pipeline ---

interface RegisteredTextTransform {
  id: string;
  extensionId: string;
  priority: number;
  transform: TextTransform;
}

const identityTextTransform: TextTransform = (text) => text;
const textTransforms: RegisteredTextTransform[] = [];
const textTransformListeners = new Set<() => void>();
let combinedTextTransform: TextTransform = identityTextTransform;

function rebuildTextTransform() {
  if (textTransforms.length === 0) {
    combinedTextTransform = identityTextTransform;
  } else {
    const chain = textTransforms.map((entry) => ({ extensionId: entry.extensionId, fn: entry.transform }));
    combinedTextTransform = (text: string) => {
      let current = text;
      for (const item of chain) {
        try {
          current = item.fn(current);
        } catch (error) {
          console.error(`[extension:${item.extensionId}] textTransform failed`, error);
        }
      }
      return current;
    };
  }
  for (const listener of textTransformListeners) listener();
}

export function registerTextTransform(extensionId: string, transform: TextTransform, priority = 0): Disposable {
  const entry: RegisteredTextTransform = { id: String(nextHookId++), extensionId, priority, transform };
  textTransforms.push(entry);
  textTransforms.sort(comparePriority);
  rebuildTextTransform();
  return () => {
    const index = textTransforms.indexOf(entry);
    if (index !== -1) {
      textTransforms.splice(index, 1);
      rebuildTextTransform();
    }
  };
}

/** Returns a stable display-text transform function (identity when no transform extensions are active). */
export function useDisplayTextTransform(): TextTransform {
  return useSyncExternalStore(
    (listener) => {
      textTransformListeners.add(listener);
      return () => {
        textTransformListeners.delete(listener);
      };
    },
    () => combinedTextTransform,
  );
}

/** Whether at least one display-text transform is currently active. */
export function isIdentityTextTransform(fn: TextTransform | undefined): boolean {
  return fn === undefined || fn === identityTextTransform;
}

// --- Link Handler Registry ---

interface RegisteredLinkHandler {
  id: string;
  extensionId: string;
  priority: number;
  handler: LinkHandler;
}

const linkHandlers: RegisteredLinkHandler[] = [];
const linkListeners = new Set<() => void>();
let linkVersion = 0;

function notifyLinkHandlers() {
  linkVersion += 1;
  for (const listener of linkListeners) listener();
}

export function registerLinkHandler(extensionId: string, handler: LinkHandler): Disposable {
  const entry: RegisteredLinkHandler = {
    id: handler.id,
    extensionId,
    priority: handler.priority ?? 0,
    handler,
  };
  linkHandlers.push(entry);
  linkHandlers.sort(comparePriority);
  notifyLinkHandlers();
  return () => {
    const index = linkHandlers.indexOf(entry);
    if (index !== -1) {
      linkHandlers.splice(index, 1);
      notifyLinkHandlers();
    }
  };
}

/** Resolves a URL through registered extension link handlers in priority order, or returns null for default handling. */
export function resolveLink(url: string): LinkResolution | null {
  for (const entry of linkHandlers) {
    try {
      const resolution = entry.handler.resolve(url);
      if (resolution !== null) return resolution;
    } catch (error) {
      console.error(`[extension:${entry.extensionId}] link handler "${entry.id}" failed`, error);
    }
  }
  return null;
}

/** Subscribes to link handler changes and resolves `url` reactively for context menus and cards. */
export function useLinkResolution(url: string | undefined): LinkResolution | null {
  useSyncExternalStore(
    (listener) => {
      linkListeners.add(listener);
      return () => {
        linkListeners.delete(listener);
      };
    },
    () => linkVersion,
  );
  return url ? resolveLink(url) : null;
}

// --- Overlay Registry ---

export interface ActiveOverlay {
  key: string;
  extensionId: string;
  render: OverlayRenderer;
}

const overlayMap = new Map<string, ActiveOverlay>();
const overlayListeners = new Set<() => void>();
let overlaySnapshot: readonly ActiveOverlay[] = [];

function notifyOverlays() {
  overlaySnapshot = [...overlayMap.values()];
  for (const listener of overlayListeners) listener();
}

export function openOverlay(extensionId: string, key: string, render: OverlayRenderer): Disposable {
  const scopedKey = `${extensionId}:${key}`;
  overlayMap.set(scopedKey, { key: scopedKey, extensionId, render });
  notifyOverlays();
  return () => {
    if (overlayMap.delete(scopedKey)) notifyOverlays();
  };
}

export function closeOverlay(extensionId: string, key: string) {
  const scopedKey = `${extensionId}:${key}`;
  if (overlayMap.delete(scopedKey)) notifyOverlays();
}

export function closeOverlaysForExtension(extensionId: string) {
  let changed = false;
  for (const [key, entry] of overlayMap) {
    if (entry.extensionId === extensionId) {
      overlayMap.delete(key);
      changed = true;
    }
  }
  if (changed) notifyOverlays();
}

export function useOverlays(): readonly ActiveOverlay[] {
  return useSyncExternalStore(
    (listener) => {
      overlayListeners.add(listener);
      return () => {
        overlayListeners.delete(listener);
      };
    },
    () => overlaySnapshot,
  );
}
