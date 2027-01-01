import { type ChatMessage, noticeSegment, recallNotice } from '@acidify/cecilia-core/model/message';
import type { NoticeSegment, Segment, VideoSegment } from '@acidify/cecilia-core/model/segment';
import { useSyncExternalStore } from 'react';

import { compareNames } from '@/lib/collate';
import type {
  AfterSendEvent,
  AfterSendHook,
  BeforeSendHook,
  ChatSidePanelContribution,
  CommandContribution,
  ComposerDropContext,
  ComposerDropHandler,
  ComposerInputInterceptResult,
  ComposerKeyDownHandler,
  ComposerPasteContext,
  ComposerPasteHandler,
  ComposerToolbarButtonContribution,
  ComposerTriggerContribution,
  Disposable,
  ExtractedGalleryImage,
  GalleryExtractorContribution,
  InlineTextRuleContribution,
  LinkHandler,
  LinkResolution,
  LinkResolveContext,
  MediaViewerImage,
  MenuContextMap,
  MenuItemContribution,
  MenuLocation,
  MessageRowKind,
  MessageRowRendererContribution,
  NavViewContribution,
  NoticeRendererContribution,
  OutgoingMessageDraft,
  OverlayRenderer,
  ResolvedMenuItem,
  SegmentRenderContext,
  SegmentRendererContribution,
  SettingsPanelRenderer,
  SlotContribution,
  SlotName,
  SlotPropsMap,
  StandaloneRenderContext,
  StandaloneRendererContribution,
  TextTransform,
} from './types';

function comparePriority(
  a: { priority: number; extensionId: string; id: string },
  b: { priority: number; extensionId: string; id: string },
) {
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

/** Evaluates optional `when` predicates for a slot and returns only matching entries. */
export function filterSlotEntries<K extends SlotName>(
  entries: readonly SlotContribution<K>[],
  props: SlotPropsMap[K],
): SlotContribution<K>[] {
  const matched: SlotContribution<K>[] = [];
  for (const entry of entries) {
    if (!entry.when) {
      matched.push(entry);
      continue;
    }
    try {
      if (entry.when(props)) matched.push(entry);
    } catch (error) {
      console.error(`[extension:${entry.extensionId}] slot "${entry.id}" predicate failed`, error);
    }
  }
  return matched;
}

// --- Command Registry ---

export interface RegisteredCommand {
  extensionId: string;
  command: CommandContribution;
}

const commandStacks = new Map<string, RegisteredCommand[]>();
const commandListeners = new Set<() => void>();
let commandSnapshot: readonly RegisteredCommand[] = [];

function activeCommand(id: string) {
  return commandStacks.get(id)?.at(-1);
}

function notifyCommands() {
  const entries: RegisteredCommand[] = [];
  for (const stack of commandStacks.values()) {
    const top = stack.at(-1);
    if (top) entries.push(top);
  }
  entries.sort(
    (a, b) =>
      (b.command.priority ?? 0) - (a.command.priority ?? 0) ||
      compareNames(a.command.title, b.command.title) ||
      a.extensionId.localeCompare(b.extensionId) ||
      a.command.id.localeCompare(b.command.id),
  );
  commandSnapshot = entries;
  for (const listener of commandListeners) listener();
}

export function registerCommand(extensionId: string, command: CommandContribution): Disposable {
  const entry: RegisteredCommand = { extensionId, command };
  const stack = commandStacks.get(command.id) ?? [];
  const previous = stack.at(-1);
  if (previous) {
    console.warn(
      `[extension:${extensionId}] command "${command.id}" overrides existing command from "${previous.extensionId}"`,
    );
  }
  stack.push(entry);
  commandStacks.set(command.id, stack);
  notifyCommands();
  return () => {
    const current = commandStacks.get(command.id);
    if (!current) return;
    const index = current.lastIndexOf(entry);
    if (index !== -1) {
      current.splice(index, 1);
      if (current.length === 0) commandStacks.delete(command.id);
      notifyCommands();
    }
  };
}

export function getCommands(): readonly RegisteredCommand[] {
  return commandSnapshot;
}

export function useCommands(): readonly RegisteredCommand[] {
  return useSyncExternalStore(
    (listener) => {
      commandListeners.add(listener);
      return () => {
        commandListeners.delete(listener);
      };
    },
    () => commandSnapshot,
  );
}

export function hasCommand(id: string): boolean {
  return activeCommand(id) !== undefined;
}

/** Runs a registered command and propagates any rejection to the caller (used by UI triggers like CommandPalette). */
export async function runRegisteredCommand<T = unknown>(id: string, ...args: unknown[]): Promise<T | undefined> {
  const entry = activeCommand(id);
  if (!entry) return undefined;
  return (await entry.command.run(...args)) as T;
}

export async function executeCommand<T = unknown>(id: string, ...args: unknown[]): Promise<T | undefined> {
  const entry = activeCommand(id);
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
      const disabled = typeof item.disabled === 'function' ? item.disabled(ctx) : item.disabled;
      resolved.push({
        key: `ext:${extensionId}:${item.id}`,
        extensionId,
        label,
        ...(icon !== undefined ? { icon } : {}),
        ...(item.variant !== undefined ? { variant: item.variant } : {}),
        ...(disabled ? { disabled: true } : {}),
        group: item.group ?? 'extension',
        run: () => {
          if (disabled) return;
          if (item.onAction) {
            return Promise.resolve(item.onAction(ctx)).catch((error: unknown) => {
              console.error(`[extension:${extensionId}] menu "${item.id}" action failed`, error);
            });
          }
          if (item.command) {
            return executeCommand(item.command, ctx).then(() => undefined);
          }
          return undefined;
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

// --- Top-level Nav View Registry ---

export interface RegisteredNavView {
  id: string;
  extensionId: string;
  priority: number;
  view: NavViewContribution;
}

const navViews: RegisteredNavView[] = [];
const navViewListeners = new Set<() => void>();
let navViewSnapshot: readonly RegisteredNavView[] = [];

function notifyNavViews() {
  navViewSnapshot = [...navViews];
  for (const listener of navViewListeners) listener();
}

export function registerNavView(extensionId: string, view: NavViewContribution): Disposable {
  const entry: RegisteredNavView = {
    id: view.id,
    extensionId,
    priority: view.priority ?? 0,
    view,
  };
  const existing = navViews.findIndex((item) => item.extensionId === extensionId && item.id === view.id);
  if (existing !== -1) navViews.splice(existing, 1);
  navViews.push(entry);
  navViews.sort(comparePriority);
  notifyNavViews();
  return () => {
    const index = navViews.indexOf(entry);
    if (index !== -1) {
      navViews.splice(index, 1);
      notifyNavViews();
    }
  };
}

export function useNavViews(): readonly RegisteredNavView[] {
  return useSyncExternalStore(
    (listener) => {
      navViewListeners.add(listener);
      return () => {
        navViewListeners.delete(listener);
      };
    },
    () => navViewSnapshot,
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

// --- Composer Trigger & Paste/Drop Registries ---

export interface RegisteredComposerTrigger {
  id: string;
  extensionId: string;
  priority: number;
  trigger: ComposerTriggerContribution;
}

const composerTriggers: RegisteredComposerTrigger[] = [];
const composerTriggerListeners = new Set<() => void>();
let composerTriggerSnapshot: readonly RegisteredComposerTrigger[] = [];

function notifyComposerTriggers() {
  composerTriggerSnapshot = [...composerTriggers];
  for (const listener of composerTriggerListeners) listener();
}

export function registerComposerTrigger(extensionId: string, trigger: ComposerTriggerContribution): Disposable {
  const entry: RegisteredComposerTrigger = {
    id: trigger.id,
    extensionId,
    priority: trigger.priority ?? 0,
    trigger,
  };
  composerTriggers.push(entry);
  composerTriggers.sort(comparePriority);
  notifyComposerTriggers();
  return () => {
    const index = composerTriggers.indexOf(entry);
    if (index !== -1) {
      composerTriggers.splice(index, 1);
      notifyComposerTriggers();
    }
  };
}

export function useComposerTriggers(): readonly RegisteredComposerTrigger[] {
  return useSyncExternalStore(
    (listener) => {
      composerTriggerListeners.add(listener);
      return () => {
        composerTriggerListeners.delete(listener);
      };
    },
    () => composerTriggerSnapshot,
  );
}

interface RegisteredComposerKeyDown {
  id: string;
  extensionId: string;
  priority: number;
  handler: ComposerKeyDownHandler;
}

interface RegisteredComposerPaste {
  id: string;
  extensionId: string;
  priority: number;
  handler: ComposerPasteHandler;
}

interface RegisteredComposerDrop {
  id: string;
  extensionId: string;
  priority: number;
  handler: ComposerDropHandler;
}

const composerKeyDownHandlers: RegisteredComposerKeyDown[] = [];
const composerPasteHandlers: RegisteredComposerPaste[] = [];
const composerDropHandlers: RegisteredComposerDrop[] = [];

export function registerComposerKeyDown(
  extensionId: string,
  handler: ComposerKeyDownHandler,
  priority = 0,
): Disposable {
  const entry: RegisteredComposerKeyDown = { id: String(nextHookId++), extensionId, priority, handler };
  composerKeyDownHandlers.push(entry);
  composerKeyDownHandlers.sort(comparePriority);
  return () => {
    const index = composerKeyDownHandlers.indexOf(entry);
    if (index !== -1) composerKeyDownHandlers.splice(index, 1);
  };
}

export function runComposerKeyDown(event: KeyboardEvent): boolean {
  for (const entry of [...composerKeyDownHandlers]) {
    try {
      if (entry.handler(event)) return true;
    } catch (error) {
      console.error(`[extension:${entry.extensionId}] composer keydown handler failed`, error);
    }
  }
  return false;
}

export function registerComposerPaste(extensionId: string, handler: ComposerPasteHandler, priority = 0): Disposable {
  const entry: RegisteredComposerPaste = { id: String(nextHookId++), extensionId, priority, handler };
  composerPasteHandlers.push(entry);
  composerPasteHandlers.sort(comparePriority);
  return () => {
    const index = composerPasteHandlers.indexOf(entry);
    if (index !== -1) composerPasteHandlers.splice(index, 1);
  };
}

export function hasComposerPasteHandlers(): boolean {
  return composerPasteHandlers.length > 0;
}

export async function runComposerPaste(ctx: ComposerPasteContext): Promise<ComposerInputInterceptResult> {
  for (const entry of [...composerPasteHandlers]) {
    try {
      const result = await entry.handler(ctx);
      if (result) return result;
    } catch (error) {
      console.error(`[extension:${entry.extensionId}] composer paste handler failed`, error);
    }
  }
  return undefined;
}

export function registerComposerDrop(extensionId: string, handler: ComposerDropHandler, priority = 0): Disposable {
  const entry: RegisteredComposerDrop = { id: String(nextHookId++), extensionId, priority, handler };
  composerDropHandlers.push(entry);
  composerDropHandlers.sort(comparePriority);
  return () => {
    const index = composerDropHandlers.indexOf(entry);
    if (index !== -1) composerDropHandlers.splice(index, 1);
  };
}

export function hasComposerDropHandlers(): boolean {
  return composerDropHandlers.length > 0;
}

export async function runComposerDrop(ctx: ComposerDropContext): Promise<ComposerInputInterceptResult> {
  for (const entry of [...composerDropHandlers]) {
    try {
      const result = await entry.handler(ctx);
      if (result) return result;
    } catch (error) {
      console.error(`[extension:${entry.extensionId}] composer drop handler failed`, error);
    }
  }
  return undefined;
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

// --- After-Send Pipeline ---

interface RegisteredAfterSend {
  id: string;
  extensionId: string;
  priority: number;
  hook: AfterSendHook;
}

const afterSendHooks: RegisteredAfterSend[] = [];

export function registerAfterSend(extensionId: string, hook: AfterSendHook, priority = 0): Disposable {
  const entry: RegisteredAfterSend = { id: String(nextHookId++), extensionId, priority, hook };
  afterSendHooks.push(entry);
  afterSendHooks.sort(comparePriority);
  return () => {
    const index = afterSendHooks.indexOf(entry);
    if (index !== -1) afterSendHooks.splice(index, 1);
  };
}

export function runAfterSend(event: AfterSendEvent) {
  for (const entry of [...afterSendHooks]) {
    try {
      const result = entry.hook(event);
      if (result && typeof result.catch === 'function') {
        void result.catch((error: unknown) => {
          console.error(`[extension:${entry.extensionId}] afterSend hook failed`, error);
        });
      }
    } catch (error) {
      console.error(`[extension:${entry.extensionId}] afterSend hook failed`, error);
    }
  }
}

// --- Inline Text Rule Pipeline ---

export interface RegisteredInlineRule {
  id: string;
  extensionId: string;
  priority: number;
  rule: InlineTextRuleContribution;
}

const identityTextTransform: TextTransform = (text) => text;
const inlineRules: RegisteredInlineRule[] = [];
const inlineRuleListeners = new Set<() => void>();
let combinedTextTransform = identityTextTransform;
let inlineRuleSnapshot: readonly RegisteredInlineRule[] = [];

function rebuildInlineRules() {
  inlineRuleSnapshot = [...inlineRules];
  const transforms = inlineRules
    .filter(
      (
        entry,
      ): entry is RegisteredInlineRule & {
        rule: { transformText: NonNullable<InlineTextRuleContribution['transformText']> };
      } => entry.rule.transformText !== undefined,
    )
    .map((entry) => ({ extensionId: entry.extensionId, fn: entry.rule.transformText }));
  if (transforms.length === 0) {
    combinedTextTransform = identityTextTransform;
  } else {
    combinedTextTransform = (text) => {
      let current = text;
      for (const item of transforms) {
        try {
          current = item.fn(current, {});
        } catch (error) {
          console.error(`[extension:${item.extensionId}] inline rule transformText failed`, error);
        }
      }
      return current;
    };
  }
  for (const listener of inlineRuleListeners) listener();
}

export function registerInlineRule(extensionId: string, rule: InlineTextRuleContribution): Disposable {
  const entry: RegisteredInlineRule = {
    id: rule.id,
    extensionId,
    priority: rule.priority ?? 0,
    rule,
  };
  inlineRules.push(entry);
  inlineRules.sort(comparePriority);
  rebuildInlineRules();
  return () => {
    const index = inlineRules.indexOf(entry);
    if (index !== -1) {
      inlineRules.splice(index, 1);
      rebuildInlineRules();
    }
  };
}

/** Returns a stable display-text transform function (identity when no transform rules are active). */
export function useDisplayTextTransform(): TextTransform {
  return useSyncExternalStore(
    (listener) => {
      inlineRuleListeners.add(listener);
      return () => {
        inlineRuleListeners.delete(listener);
      };
    },
    () => combinedTextTransform,
  );
}

/** Returns all active inline text rules (both plain transforms and rich tokenizers) in priority order. */
export function useInlineTextRules(): readonly RegisteredInlineRule[] {
  return useSyncExternalStore(
    (listener) => {
      inlineRuleListeners.add(listener);
      return () => {
        inlineRuleListeners.delete(listener);
      };
    },
    () => inlineRuleSnapshot,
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
export function resolveLink(url: string, ctx?: LinkResolveContext): LinkResolution | null {
  for (const entry of linkHandlers) {
    try {
      const resolution = entry.handler.resolve(url, ctx);
      if (resolution !== null) return resolution;
    } catch (error) {
      console.error(`[extension:${entry.extensionId}] link handler "${entry.id}" failed`, error);
    }
  }
  return null;
}

/** Subscribes to link handler changes and resolves `url` reactively for context menus and cards. */
export function useLinkResolution(url: string | undefined, ctx?: LinkResolveContext): LinkResolution | null {
  useSyncExternalStore(
    (listener) => {
      linkListeners.add(listener);
      return () => {
        linkListeners.delete(listener);
      };
    },
    () => linkVersion,
  );
  return url ? resolveLink(url, ctx) : null;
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

// --- Content Renderer Registries (Row / Notice / Standalone / Inline Segment / Gallery) ---

export interface RegisteredMessageRowRenderer {
  id: string;
  extensionId: string;
  priority: number;
  renderer: MessageRowRendererContribution;
}

const messageRowRenderers: RegisteredMessageRowRenderer[] = [];
const messageRowListeners = new Set<() => void>();
let messageRowVersion = 0;

function notifyMessageRowRenderers() {
  messageRowVersion += 1;
  for (const listener of messageRowListeners) listener();
}

export function registerMessageRowRenderer(extensionId: string, renderer: MessageRowRendererContribution): Disposable {
  const entry: RegisteredMessageRowRenderer = {
    id: renderer.id,
    extensionId,
    priority: renderer.priority ?? 0,
    renderer,
  };
  messageRowRenderers.push(entry);
  messageRowRenderers.sort(comparePriority);
  notifyMessageRowRenderers();
  return () => {
    const index = messageRowRenderers.indexOf(entry);
    if (index !== -1) {
      messageRowRenderers.splice(index, 1);
      notifyMessageRowRenderers();
    }
  };
}

export function invalidateMessageRowLayout(): void {
  notifyMessageRowRenderers();
}

export function hasMessageRowRenderer(extensionId: string): boolean {
  return messageRowRenderers.some((entry) => entry.extensionId === extensionId);
}

export function defaultMessageRowKind(message: ChatMessage): MessageRowKind {
  return recallNotice(message) !== undefined || noticeSegment(message) !== undefined ? 'notice' : 'bubble';
}

export function resolveMessageRowKind(message: ChatMessage): MessageRowKind {
  for (const entry of messageRowRenderers) {
    try {
      if (entry.renderer.match && !entry.renderer.match(message)) continue;
      const kind = entry.renderer.rowKind?.(message);
      if (kind !== undefined) return kind;
    } catch (error) {
      console.error(`[extension:${entry.extensionId}] row renderer "${entry.id}" rowKind failed`, error);
    }
  }
  return defaultMessageRowKind(message);
}

export function useMessageRowLayoutVersion(): number {
  return useSyncExternalStore(
    (listener) => {
      messageRowListeners.add(listener);
      return () => {
        messageRowListeners.delete(listener);
      };
    },
    () => messageRowVersion,
  );
}

export function useMessageRowRenderers(message: ChatMessage): readonly RegisteredMessageRowRenderer[] {
  useMessageRowLayoutVersion();
  if (messageRowRenderers.length === 0) return [];
  const matched: RegisteredMessageRowRenderer[] = [];
  for (const entry of messageRowRenderers) {
    try {
      if (entry.renderer.match && !entry.renderer.match(message)) continue;
      matched.push(entry);
    } catch (error) {
      console.error(`[extension:${entry.extensionId}] row renderer "${entry.id}" match failed`, error);
    }
  }
  return matched;
}

export interface RegisteredNoticeRenderer {
  id: string;
  extensionId: string;
  priority: number;
  renderer: NoticeRendererContribution;
}

const noticeRenderers: RegisteredNoticeRenderer[] = [];
const noticeListeners = new Set<() => void>();
let noticeVersion = 0;

function notifyNoticeRenderers() {
  noticeVersion += 1;
  for (const listener of noticeListeners) listener();
}

export function registerNoticeRenderer(extensionId: string, renderer: NoticeRendererContribution): Disposable {
  const entry: RegisteredNoticeRenderer = {
    id: renderer.id,
    extensionId,
    priority: renderer.priority ?? 0,
    renderer,
  };
  noticeRenderers.push(entry);
  noticeRenderers.sort(comparePriority);
  notifyNoticeRenderers();
  return () => {
    const index = noticeRenderers.indexOf(entry);
    if (index !== -1) {
      noticeRenderers.splice(index, 1);
      notifyNoticeRenderers();
    }
  };
}

export function useNoticeRenderers(segment: NoticeSegment | undefined): readonly RegisteredNoticeRenderer[] {
  useSyncExternalStore(
    (listener) => {
      noticeListeners.add(listener);
      return () => {
        noticeListeners.delete(listener);
      };
    },
    () => noticeVersion,
  );
  if (!segment) return [];
  const matched: RegisteredNoticeRenderer[] = [];
  for (const entry of noticeRenderers) {
    if (entry.renderer.noticeType !== '*' && entry.renderer.noticeType !== segment.type) continue;
    try {
      if (entry.renderer.match && !entry.renderer.match(segment)) continue;
      matched.push(entry);
    } catch (error) {
      console.error(`[extension:${entry.extensionId}] notice renderer "${entry.id}" match failed`, error);
    }
  }
  return matched;
}

export interface RegisteredStandaloneRenderer {
  id: string;
  extensionId: string;
  priority: number;
  renderer: StandaloneRendererContribution;
}

const standaloneRenderers: RegisteredStandaloneRenderer[] = [];
const standaloneListeners = new Set<() => void>();
let standaloneVersion = 0;

function notifyStandaloneRenderers() {
  standaloneVersion += 1;
  for (const listener of standaloneListeners) listener();
}

export function registerStandaloneRenderer(extensionId: string, renderer: StandaloneRendererContribution): Disposable {
  const entry: RegisteredStandaloneRenderer = {
    id: renderer.id,
    extensionId,
    priority: renderer.priority ?? 0,
    renderer,
  };
  standaloneRenderers.push(entry);
  standaloneRenderers.sort(comparePriority);
  notifyStandaloneRenderers();
  return () => {
    const index = standaloneRenderers.indexOf(entry);
    if (index !== -1) {
      standaloneRenderers.splice(index, 1);
      notifyStandaloneRenderers();
    }
  };
}

export function useStandaloneRenderers(
  segment: Segment | undefined,
  ctx: StandaloneRenderContext | undefined,
): readonly RegisteredStandaloneRenderer[] {
  useSyncExternalStore(
    (listener) => {
      standaloneListeners.add(listener);
      return () => {
        standaloneListeners.delete(listener);
      };
    },
    () => standaloneVersion,
  );
  if (!segment || !ctx) return [];
  const matched: RegisteredStandaloneRenderer[] = [];
  for (const entry of standaloneRenderers) {
    if (entry.renderer.segmentType !== '*' && entry.renderer.segmentType !== segment.type) continue;
    try {
      if (entry.renderer.match && !entry.renderer.match(segment, ctx)) continue;
      matched.push(entry);
    } catch (error) {
      console.error(`[extension:${entry.extensionId}] standalone renderer "${entry.id}" match failed`, error);
    }
  }
  return matched;
}

export interface RegisteredSegmentRenderer {
  id: string;
  extensionId: string;
  priority: number;
  renderer: SegmentRendererContribution;
}

const segmentRenderers: RegisteredSegmentRenderer[] = [];
const segmentListeners = new Set<() => void>();
let segmentVersion = 0;

function notifySegmentRenderers() {
  segmentVersion += 1;
  for (const listener of segmentListeners) listener();
}

export function registerSegmentRenderer(extensionId: string, renderer: SegmentRendererContribution): Disposable {
  const entry: RegisteredSegmentRenderer = {
    id: renderer.id,
    extensionId,
    priority: renderer.priority ?? 0,
    renderer,
  };
  segmentRenderers.push(entry);
  segmentRenderers.sort(comparePriority);
  notifySegmentRenderers();
  return () => {
    const index = segmentRenderers.indexOf(entry);
    if (index !== -1) {
      segmentRenderers.splice(index, 1);
      notifySegmentRenderers();
    }
  };
}

export function useSegmentRenderers(segment: Segment, ctx: SegmentRenderContext): readonly RegisteredSegmentRenderer[] {
  useSyncExternalStore(
    (listener) => {
      segmentListeners.add(listener);
      return () => {
        segmentListeners.delete(listener);
      };
    },
    () => segmentVersion,
  );
  const matched: RegisteredSegmentRenderer[] = [];
  for (const entry of segmentRenderers) {
    if (entry.renderer.segmentType !== '*' && entry.renderer.segmentType !== segment.type) continue;
    try {
      if (entry.renderer.match && !entry.renderer.match(segment, ctx)) continue;
      matched.push(entry);
    } catch (error) {
      console.error(`[extension:${entry.extensionId}] segment renderer "${entry.id}" match failed`, error);
    }
  }
  return matched;
}

interface RegisteredGalleryExtractor {
  id: string;
  extensionId: string;
  priority: number;
  extractor: GalleryExtractorContribution;
}

const galleryExtractors: RegisteredGalleryExtractor[] = [];

export function registerGalleryExtractor(extensionId: string, extractor: GalleryExtractorContribution): Disposable {
  const entry: RegisteredGalleryExtractor = {
    id: extractor.id,
    extensionId,
    priority: extractor.priority ?? 0,
    extractor,
  };
  galleryExtractors.push(entry);
  galleryExtractors.sort(comparePriority);
  return () => {
    const index = galleryExtractors.indexOf(entry);
    if (index !== -1) galleryExtractors.splice(index, 1);
  };
}

/** Extracts additional gallery images from a segment via registered extension extractors (e.g. Markdown images). */
export function extractGalleryImages(segment: Segment, baseId: string): ExtractedGalleryImage[] {
  const results: ExtractedGalleryImage[] = [];
  for (const entry of galleryExtractors) {
    if (entry.extractor.segmentType !== '*' && entry.extractor.segmentType !== segment.type) continue;
    try {
      results.push(...entry.extractor.extract(segment, baseId));
    } catch (error) {
      console.error(`[extension:${entry.extensionId}] gallery extractor "${entry.id}" failed`, error);
    }
  }
  return results;
}

// --- Media Viewer Service Bridge ---

type ImageViewerOpener = (item: { id: string; segment: MediaViewerImage }) => void;
type VideoViewerOpener = (request: { segment: VideoSegment; posterSrc?: string | undefined }) => void;

const imageViewerOpeners: ImageViewerOpener[] = [];
const videoViewerOpeners: VideoViewerOpener[] = [];
let nextMediaId = 1;

export function registerImageViewerOpener(opener: ImageViewerOpener): Disposable {
  imageViewerOpeners.push(opener);
  return () => {
    const index = imageViewerOpeners.lastIndexOf(opener);
    if (index !== -1) imageViewerOpeners.splice(index, 1);
  };
}

export function registerVideoViewerOpener(opener: VideoViewerOpener): Disposable {
  videoViewerOpeners.push(opener);
  return () => {
    const index = videoViewerOpeners.lastIndexOf(opener);
    if (index !== -1) videoViewerOpeners.splice(index, 1);
  };
}

export function openMediaImage(image: MediaViewerImage | { url: string; summary?: string }) {
  const opener = imageViewerOpeners.at(-1);
  if (!opener) return;
  const segment: MediaViewerImage =
    'type' in image ? image : { type: 'url', url: image.url, summary: image.summary ?? '' };
  opener({ id: `ext-media:${nextMediaId++}`, segment });
}

export function openMediaVideo(segment: VideoSegment, posterSrc?: string) {
  const opener = videoViewerOpeners.at(-1);
  if (!opener) return;
  opener({ segment, posterSrc });
}

// --- External Link Opener Bridge ---

type ExternalLinkOpener = (url: string) => void;

const externalLinkOpeners: ExternalLinkOpener[] = [];

export function registerExternalLinkOpener(opener: ExternalLinkOpener): Disposable {
  externalLinkOpeners.push(opener);
  return () => {
    const index = externalLinkOpeners.lastIndexOf(opener);
    if (index !== -1) externalLinkOpeners.splice(index, 1);
  };
}

export function openExternalLink(url: string) {
  externalLinkOpeners.at(-1)?.(url);
}

// --- Settings Panel Registry ---

const settingsPanels = new Map<string, SettingsPanelRenderer>();
const settingsPanelListeners = new Set<() => void>();
let settingsPanelsSnapshot: ReadonlyMap<string, SettingsPanelRenderer> = new Map();

function notifySettingsPanels() {
  settingsPanelsSnapshot = new Map(settingsPanels);
  for (const listener of settingsPanelListeners) listener();
}

export function registerSettingsPanel(extensionId: string, render: SettingsPanelRenderer): Disposable {
  settingsPanels.set(extensionId, render);
  notifySettingsPanels();
  return () => {
    if (settingsPanels.get(extensionId) === render) {
      settingsPanels.delete(extensionId);
      notifySettingsPanels();
    }
  };
}

export function useSettingsPanels(): ReadonlyMap<string, SettingsPanelRenderer> {
  return useSyncExternalStore(
    (listener) => {
      settingsPanelListeners.add(listener);
      return () => {
        settingsPanelListeners.delete(listener);
      };
    },
    () => settingsPanelsSnapshot,
  );
}
