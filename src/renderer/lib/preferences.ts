import { useSyncExternalStore } from 'react';

/** How Enter and the platform modifier (Cmd on macOS, Ctrl on Windows/Linux) send vs insert a newline. */
export type SendShortcut = 'enter' | 'mod-enter';

export const sendShortcuts: readonly SendShortcut[] = ['enter', 'mod-enter'];

/** Whether the window is running on macOS, where Command replaces Control in shortcuts. */
export const isMac = navigator.userAgent.includes('Macintosh');

/** Whether the window renders custom top-right caption buttons instead of native macOS traffic lights. */
export const hasCustomWindowControls = !isMac;

/** Display name of the platform modifier key. */
export const modKeyLabel = isMac ? 'Cmd' : 'Ctrl';

export const sendShortcutActionLabels = {
  enter: 'Enter 发送',
  'mod-enter': `${modKeyLabel} + Enter 发送`,
} satisfies Record<SendShortcut, string>;

export const sendShortcutNewlineLabels = {
  enter: `${modKeyLabel} + Enter 换行`,
  'mod-enter': 'Enter 换行',
} satisfies Record<SendShortcut, string>;

export const sendShortcutHints = {
  enter: `${sendShortcutActionLabels.enter}，${sendShortcutNewlineLabels.enter}`,
  'mod-enter': `${sendShortcutActionLabels['mod-enter']}，${sendShortcutNewlineLabels['mod-enter']}`,
} satisfies Record<SendShortcut, string>;

const sendShortcutStorageKey = 'cecilia:send-shortcut';
const defaultSendShortcut: SendShortcut = 'enter';

const listeners = new Set<() => void>();

export function isSendShortcut(value: string): value is SendShortcut {
  return value === 'enter' || value === 'mod-enter';
}

function readSendShortcut(): SendShortcut {
  try {
    const raw = localStorage.getItem(sendShortcutStorageKey);
    return raw !== null && isSendShortcut(raw) ? raw : defaultSendShortcut;
  } catch {
    return defaultSendShortcut;
  }
}

let currentSendShortcut: SendShortcut = readSendShortcut();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Updates the send shortcut and persists it in localStorage. */
export function setSendShortcut(next: SendShortcut): void {
  if (next === currentSendShortcut) return;
  currentSendShortcut = next;
  try {
    localStorage.setItem(sendShortcutStorageKey, next);
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of listeners) listener();
}

/** Current send shortcut preference, following changes across components. */
export function useSendShortcut(): SendShortcut {
  return useSyncExternalStore(subscribe, () => currentSendShortcut);
}

/** Whether a keydown Enter event triggers sending under `shortcut`. */
export function isSendKeyEvent(event: KeyboardEvent, shortcut: SendShortcut): boolean {
  const mod = isMac ? event.metaKey : event.ctrlKey;
  const otherMod = isMac ? event.ctrlKey : event.metaKey;
  if (event.shiftKey || event.altKey || otherMod) return false;
  return shortcut === 'enter' ? !mod : mod;
}

/** What the top-left sidebar header displays while online: the signed-in account or the Cecilia logo. */
export type SidebarHeaderMode = 'account' | 'brand';

export const sidebarHeaderModes: readonly SidebarHeaderMode[] = ['account', 'brand'];

export const sidebarHeaderModeLabels = {
  account: '账号与 QQ 号',
  brand: 'Cecilia Logo',
} satisfies Record<SidebarHeaderMode, string>;

const sidebarHeaderStorageKey = 'cecilia:sidebar-header';
const defaultSidebarHeaderMode: SidebarHeaderMode = 'account';

const sidebarHeaderListeners = new Set<() => void>();

export function isSidebarHeaderMode(value: string): value is SidebarHeaderMode {
  return value === 'account' || value === 'brand';
}

function readSidebarHeaderMode(): SidebarHeaderMode {
  try {
    const raw = localStorage.getItem(sidebarHeaderStorageKey);
    return raw !== null && isSidebarHeaderMode(raw) ? raw : defaultSidebarHeaderMode;
  } catch {
    return defaultSidebarHeaderMode;
  }
}

let currentSidebarHeaderMode: SidebarHeaderMode = readSidebarHeaderMode();

function subscribeSidebarHeader(listener: () => void): () => void {
  sidebarHeaderListeners.add(listener);
  return () => {
    sidebarHeaderListeners.delete(listener);
  };
}

/** Updates the sidebar header display mode and persists it in localStorage. */
export function setSidebarHeaderMode(next: SidebarHeaderMode): void {
  if (next === currentSidebarHeaderMode) return;
  currentSidebarHeaderMode = next;
  try {
    localStorage.setItem(sidebarHeaderStorageKey, next);
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of sidebarHeaderListeners) listener();
}

/** Current sidebar header display mode, following changes across components. */
export function useSidebarHeaderMode(): SidebarHeaderMode {
  return useSyncExternalStore(subscribeSidebarHeader, () => currentSidebarHeaderMode);
}

/** The window title template the app starts with: its name alone. `@/lib/window-title` defines the syntax. */
export const defaultWindowTitleTemplate = '{app}';
export const maxWindowTitleTemplateLength = 200;

const windowTitleStorageKey = 'cecilia:window-title';

const windowTitleListeners = new Set<() => void>();

function readWindowTitleTemplate(): string {
  try {
    const raw = localStorage.getItem(windowTitleStorageKey);
    return raw !== null && raw.length <= maxWindowTitleTemplateLength ? raw : defaultWindowTitleTemplate;
  } catch {
    return defaultWindowTitleTemplate;
  }
}

let currentWindowTitleTemplate: string = readWindowTitleTemplate();

function subscribeWindowTitle(listener: () => void): () => void {
  windowTitleListeners.add(listener);
  return () => {
    windowTitleListeners.delete(listener);
  };
}

/** Updates the window title template and persists it in localStorage. */
export function setWindowTitleTemplate(next: string): void {
  if (next === currentWindowTitleTemplate) return;
  currentWindowTitleTemplate = next;
  try {
    localStorage.setItem(windowTitleStorageKey, next);
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of windowTitleListeners) listener();
}

/** Current window title template, following changes across components. */
export function useWindowTitleTemplate(): string {
  return useSyncExternalStore(subscribeWindowTitle, () => currentWindowTitleTemplate);
}

const slashFaceMenuStorageKey = 'cecilia:slash-face-menu';
const defaultSlashFaceMenu = false;

const slashFaceMenuListeners = new Set<() => void>();

function readSlashFaceMenu(): boolean {
  try {
    const raw = localStorage.getItem(slashFaceMenuStorageKey);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return defaultSlashFaceMenu;
  } catch {
    return defaultSlashFaceMenu;
  }
}

let currentSlashFaceMenu: boolean = readSlashFaceMenu();

function subscribeSlashFaceMenu(listener: () => void): () => void {
  slashFaceMenuListeners.add(listener);
  return () => {
    slashFaceMenuListeners.delete(listener);
  };
}

/** Toggles typing `/` in the composer to open an inline face typeahead menu, persisted in localStorage. */
export function setSlashFaceMenuEnabled(next: boolean): void {
  if (next === currentSlashFaceMenu) return;
  currentSlashFaceMenu = next;
  try {
    localStorage.setItem(slashFaceMenuStorageKey, String(next));
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of slashFaceMenuListeners) listener();
}

/** Whether typing `/` in the composer opens the inline face menu (disabled by default). */
export function useSlashFaceMenuEnabled(): boolean {
  return useSyncExternalStore(subscribeSlashFaceMenu, () => currentSlashFaceMenu);
}

const confirmExternalLinksStorageKey = 'cecilia:confirm-external-links';
const defaultConfirmExternalLinks = true;

const confirmExternalLinksListeners = new Set<() => void>();

function readConfirmExternalLinks(): boolean {
  try {
    const raw = localStorage.getItem(confirmExternalLinksStorageKey);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return defaultConfirmExternalLinks;
  } catch {
    return defaultConfirmExternalLinks;
  }
}

let currentConfirmExternalLinks: boolean = readConfirmExternalLinks();

function subscribeConfirmExternalLinks(listener: () => void): () => void {
  confirmExternalLinksListeners.add(listener);
  return () => {
    confirmExternalLinksListeners.delete(listener);
  };
}

/** Reads whether clicking an external link in a message bubble asks for confirmation first. */
export function getConfirmExternalLinks(): boolean {
  return currentConfirmExternalLinks;
}

/** Updates whether clicking an external link in a message bubble prompts before opening, persisted in localStorage. */
export function setConfirmExternalLinks(next: boolean): void {
  if (next === currentConfirmExternalLinks) return;
  currentConfirmExternalLinks = next;
  try {
    localStorage.setItem(confirmExternalLinksStorageKey, String(next));
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of confirmExternalLinksListeners) listener();
}

/** Whether clicking an external link in a message bubble shows a risk confirmation dialog (enabled by default). */
export function useConfirmExternalLinks(): boolean {
  return useSyncExternalStore(subscribeConfirmExternalLinks, () => currentConfirmExternalLinks);
}

/** A boolean preference persisted in localStorage, with a hook that follows changes across components. */
function booleanPreference(storageKey: string, fallback: boolean) {
  const listeners = new Set<() => void>();
  let current = fallback;
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw === 'true') current = true;
    else if (raw === 'false') current = false;
  } catch {
    // Use the default when storage is unavailable.
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return {
    get: () => current,
    set(next: boolean) {
      if (next === current) return;
      current = next;
      try {
        localStorage.setItem(storageKey, String(next));
      } catch {
        // Keep the in-memory value when storage is unavailable.
      }
      for (const listener of listeners) listener();
    },
    use: () => useSyncExternalStore(subscribe, () => current),
  };
}

const focusComposerOnOpen = booleanPreference('cecilia:focus-composer-on-open', true);
const typeToFocusComposer = booleanPreference('cecilia:type-to-focus-composer', true);
const assistantPinned = booleanPreference('cecilia:assistant-pinned', false);

/** Updates whether opening a conversation puts the caret in its composer. */
export const setFocusComposerOnOpen = focusComposerOnOpen.set;
/** Whether opening a conversation puts the caret in its composer (enabled by default). */
export const useFocusComposerOnOpen = focusComposerOnOpen.use;
/** Updates whether typing while nothing editable has focus moves the keystroke into the composer. */
export const setTypeToFocusComposer = typeToFocusComposer.set;
/** Whether typing while nothing editable has focus moves the keystroke into the composer (enabled by default). */
export const useTypeToFocusComposer = typeToFocusComposer.use;
/** Updates whether the group assistant entry is pinned. */
export const setAssistantPinned = assistantPinned.set;
/** Whether the group assistant entry is pinned; QQ only syncs pins of friends and groups, so this stays local. */
export const useAssistantPinned = assistantPinned.use;

/** Movable tool buttons that can be arranged on either side of the composer toolbar or hidden. */
export type ComposerToolButton = 'file' | 'face' | 'superFace' | 'customFace';

/** Individual action buttons supported by the bottom toolbar of the chat composer. */
export type ComposerButton = ComposerToolButton | 'send';

export const composerToolButtons: readonly ComposerToolButton[] = ['file', 'face', 'superFace', 'customFace'];

export const composerButtons: readonly ComposerButton[] = [...composerToolButtons, 'send'];

export type ComposerToolbarSide = 'left' | 'right';

export const composerButtonLabels = {
  file: '发送文件',
  face: '表情',
  superFace: '超级表情',
  customFace: '表情包',
  send: '发送按钮',
} satisfies Record<ComposerButton, string>;

/** Default side a hidden tool button returns to when quickly re-enabled. */
export const defaultComposerToolSide = {
  file: 'left',
  face: 'right',
  superFace: 'right',
  customFace: 'right',
} satisfies Record<ComposerToolButton, ComposerToolbarSide>;

/** Ordered layout of the composer bottom toolbar; when shown, the send button is always pinned to the far right. */
export interface ComposerToolbarLayout {
  left: readonly ComposerToolButton[];
  right: readonly ComposerToolButton[];
  showSend: boolean;
}

const composerButtonsStorageKey = 'cecilia:composer-buttons';

export const defaultComposerToolbarLayout: ComposerToolbarLayout = {
  left: ['file'],
  right: ['face', 'superFace', 'customFace'],
  showSend: true,
};

function isComposerToolButton(value: unknown): value is ComposerToolButton {
  return value === 'file' || value === 'face' || value === 'superFace' || value === 'customFace';
}

function normalizeComposerToolbarLayout(raw: {
  left?: readonly unknown[];
  right?: readonly unknown[];
  showSend?: unknown;
}): ComposerToolbarLayout {
  const seen = new Set<ComposerToolButton>();
  const left: ComposerToolButton[] = [];
  const right: ComposerToolButton[] = [];
  if (Array.isArray(raw.left)) {
    for (const item of raw.left) {
      if (isComposerToolButton(item) && !seen.has(item)) {
        seen.add(item);
        left.push(item);
      }
    }
  }
  if (Array.isArray(raw.right)) {
    for (const item of raw.right) {
      if (isComposerToolButton(item) && !seen.has(item)) {
        seen.add(item);
        right.push(item);
      }
    }
  }
  const showSend = typeof raw.showSend === 'boolean' ? raw.showSend : defaultComposerToolbarLayout.showSend;
  return { left, right, showSend };
}

function sameComposerToolbarLayout(a: ComposerToolbarLayout, b: ComposerToolbarLayout): boolean {
  return (
    a.showSend === b.showSend &&
    a.left.length === b.left.length &&
    a.right.length === b.right.length &&
    a.left.every((item, index) => item === b.left[index]) &&
    a.right.every((item, index) => item === b.right[index])
  );
}

/** Whether `layout` matches the built-in default toolbar arrangement. */
export function isDefaultComposerToolbarLayout(layout: ComposerToolbarLayout): boolean {
  return sameComposerToolbarLayout(layout, defaultComposerToolbarLayout);
}

const composerToolbarListeners = new Set<() => void>();

function readComposerToolbarLayout(): ComposerToolbarLayout {
  try {
    const raw = localStorage.getItem(composerButtonsStorageKey);
    if (!raw) return defaultComposerToolbarLayout;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return defaultComposerToolbarLayout;
    const record = parsed as Record<string, unknown>;
    if (!Array.isArray(record.left) && !Array.isArray(record.right) && typeof record.showSend !== 'boolean') {
      return defaultComposerToolbarLayout;
    }
    return normalizeComposerToolbarLayout({
      left: Array.isArray(record.left) ? record.left : defaultComposerToolbarLayout.left,
      right: Array.isArray(record.right) ? record.right : defaultComposerToolbarLayout.right,
      showSend: record.showSend,
    });
  } catch {
    return defaultComposerToolbarLayout;
  }
}

let currentComposerToolbarLayout: ComposerToolbarLayout = readComposerToolbarLayout();

function subscribeComposerToolbar(listener: () => void): () => void {
  composerToolbarListeners.add(listener);
  return () => {
    composerToolbarListeners.delete(listener);
  };
}

/** Updates the composer bottom toolbar layout and persists it in localStorage. */
export function setComposerToolbarLayout(next: ComposerToolbarLayout): void {
  const normalized = normalizeComposerToolbarLayout(next);
  if (sameComposerToolbarLayout(currentComposerToolbarLayout, normalized)) return;
  currentComposerToolbarLayout = normalized;
  try {
    localStorage.setItem(composerButtonsStorageKey, JSON.stringify(normalized));
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of composerToolbarListeners) listener();
}

/** Restores the composer bottom toolbar to its default button arrangement. */
export function resetComposerToolbarLayout(): void {
  setComposerToolbarLayout(defaultComposerToolbarLayout);
}

/** Current arrangement of buttons in the composer's bottom toolbar. */
export function useComposerToolbarLayout(): ComposerToolbarLayout {
  return useSyncExternalStore(subscribeComposerToolbar, () => currentComposerToolbarLayout);
}
