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

/** Updates whether opening a conversation puts the caret in its composer. */
export const setFocusComposerOnOpen = focusComposerOnOpen.set;
/** Whether opening a conversation puts the caret in its composer (enabled by default). */
export const useFocusComposerOnOpen = focusComposerOnOpen.use;
/** Updates whether typing while nothing editable has focus moves the keystroke into the composer. */
export const setTypeToFocusComposer = typeToFocusComposer.set;
/** Whether typing while nothing editable has focus moves the keystroke into the composer (enabled by default). */
export const useTypeToFocusComposer = typeToFocusComposer.use;

/** Individual action buttons shown along the bottom toolbar of the chat composer. */
export type ComposerButton = 'file' | 'face' | 'superFace' | 'customFace' | 'send';

export const composerButtons: readonly ComposerButton[] = ['file', 'face', 'superFace', 'customFace', 'send'];

export const composerButtonLabels = {
  file: '发送文件',
  face: '表情',
  superFace: '超级表情',
  customFace: '表情包',
  send: '发送按钮',
} satisfies Record<ComposerButton, string>;

export type ComposerButtonsVisibility = Record<ComposerButton, boolean>;

const composerButtonsStorageKey = 'cecilia:composer-buttons';

const defaultComposerButtons: ComposerButtonsVisibility = {
  file: true,
  face: true,
  superFace: true,
  customFace: true,
  send: true,
};

const composerButtonsListeners = new Set<() => void>();

function readComposerButtons(): ComposerButtonsVisibility {
  try {
    const raw = localStorage.getItem(composerButtonsStorageKey);
    if (!raw) return defaultComposerButtons;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return defaultComposerButtons;
    const record = parsed as Record<string, unknown>;
    return {
      file: typeof record.file === 'boolean' ? record.file : defaultComposerButtons.file,
      face: typeof record.face === 'boolean' ? record.face : defaultComposerButtons.face,
      superFace: typeof record.superFace === 'boolean' ? record.superFace : defaultComposerButtons.superFace,
      customFace: typeof record.customFace === 'boolean' ? record.customFace : defaultComposerButtons.customFace,
      send: typeof record.send === 'boolean' ? record.send : defaultComposerButtons.send,
    };
  } catch {
    return defaultComposerButtons;
  }
}

let currentComposerButtons: ComposerButtonsVisibility = readComposerButtons();

function subscribeComposerButtons(listener: () => void): () => void {
  composerButtonsListeners.add(listener);
  return () => {
    composerButtonsListeners.delete(listener);
  };
}

/** Shows or hides one button in the composer's bottom toolbar, persisted in localStorage. */
export function setComposerButtonVisible(button: ComposerButton, visible: boolean): void {
  if (currentComposerButtons[button] === visible) return;
  currentComposerButtons = { ...currentComposerButtons, [button]: visible };
  try {
    localStorage.setItem(composerButtonsStorageKey, JSON.stringify(currentComposerButtons));
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of composerButtonsListeners) listener();
}

/** Visibility of each button in the composer's bottom toolbar (all enabled by default). */
export function useComposerButtonsVisibility(): ComposerButtonsVisibility {
  return useSyncExternalStore(subscribeComposerButtons, () => currentComposerButtons);
}
