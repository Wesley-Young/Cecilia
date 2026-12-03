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
