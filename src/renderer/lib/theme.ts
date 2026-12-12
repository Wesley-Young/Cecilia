import { useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

import { queryClient, type ShellInputs, type ShellOutputs, shell, shellClient } from '@/lib/rpc';

/** Window and page color scheme: follow OS, force light, or force dark. */
export type ColorMode = ShellOutputs['prefs']['get']['colorMode'];

export const colorModes: readonly ColorMode[] = ['system', 'light', 'dark'];

export const colorModeLabels = {
  system: '跟随系统',
  light: '浅色',
  dark: '深色',
} satisfies Record<ColorMode, string>;

export function isColorMode(value: string): value is ColorMode {
  return (colorModes as readonly string[]).includes(value);
}

/** Colors, fonts and sizes; stored by the main process, which serves them to the page as `/appearance.css`. */
export type Appearance = ShellOutputs['prefs']['get']['appearance'];
type AppearancePatch = NonNullable<ShellInputs['prefs']['update']['appearance']>;

/** A preset, the OS accent color, or a color the user picked. */
export type AccentColor = Appearance['accent'];
export type AccentPreset = Exclude<AccentColor, 'system' | 'custom'>;

export const accentPresets: readonly AccentPreset[] = ['blue', 'purple', 'pink', 'red', 'orange', 'yellow', 'green'];

const accentColors: readonly AccentColor[] = [...accentPresets, 'system', 'custom'];

export const accentColorLabels = {
  blue: '蓝色',
  purple: '紫色',
  pink: '粉色',
  red: '红色',
  orange: '橙色',
  yellow: '黄色',
  green: '绿色',
  system: '跟随系统',
  custom: '自定义',
} satisfies Record<AccentColor, string>;

export type BackgroundTint = Appearance['background'];

export const backgroundTints: readonly BackgroundTint[] = ['neutral', 'accent', 'custom'];

export const backgroundTintLabels = {
  neutral: '中性',
  accent: '跟随主题色',
  custom: '自定义',
} satisfies Record<BackgroundTint, string>;

export function isBackgroundTint(value: string): value is BackgroundTint {
  return (backgroundTints as readonly string[]).includes(value);
}

/** A built-in color theme as the settings list it; `default` stands for the app's own colors. */
export type ThemeSummary = ShellOutputs['system']['themes'][number];

export const defaultTheme = 'default';

function subscribeDarkMode(onChange: () => void): () => void {
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/** Whether the window is showing its dark scheme right now, whichever color mode leads to it. */
export function useDarkMode(): boolean {
  return useSyncExternalStore(subscribeDarkMode, () => window.matchMedia('(prefers-color-scheme: dark)').matches);
}

/** Message text size range in px; the default 14 matches the rest of the interface. */
export const minMessageFontSize = 12;
export const maxMessageFontSize = 20;
export const defaultMessageFontSize = 14;

/** Interface zoom range in percent; 100 is the actual size. */
export const minZoom = 50;
export const maxZoom = 200;
export const zoomStep = 10;
export const defaultZoom = 100;

/** Validates a CSS `font-family` value; empty means use the system default. */
export function isValidCssFontFamily(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  // The main process writes the value into a stylesheet and refuses anything that could leave the declaration.
  if (/[{};<>\\/]/.test(trimmed)) return false;
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return true;
  // CSS.supports auto-closes trailing strings at EOF, so also require balanced quotes.
  let quote: '"' | "'" | null = null;
  for (const ch of trimmed) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    }
  }
  if (quote !== null) return false;
  return CSS.supports('font-family', trimmed);
}

const prefsKey = shell.prefs.get.queryKey();

/** The saved appearance, or `undefined` until the preferences have loaded. */
export function useAppearance(): Appearance | undefined {
  return useQuery({ ...shell.prefs.get.queryOptions(), select: (prefs) => prefs.appearance }).data;
}

let stylesheetVersion = 0;

/** Loads the regenerated `/appearance.css`, dropping the previous copy only once the new one applies. */
export function reloadAppearanceStylesheet(): void {
  const previous = [...document.querySelectorAll<HTMLLinkElement>('link[data-appearance]')];
  const next = document.createElement('link');
  next.rel = 'stylesheet';
  next.dataset.appearance = '';
  stylesheetVersion += 1;
  next.href = `/appearance.css?v=${stylesheetVersion}`;
  const settle = () => {
    for (const link of previous) link.remove();
  };
  next.addEventListener('load', settle, { once: true });
  next.addEventListener('error', settle, { once: true });
  const last = previous.at(-1);
  if (last) last.after(next);
  else document.head.append(next);
}

interface Waiter {
  resolve: () => void;
  reject: (error: unknown) => void;
}

let pendingPatch: AppearancePatch | null = null;
let waiters: Waiter[] = [];
let saving = false;

/**
 * Shows an appearance change in the settings right away and saves it. Changes made while a save is in flight (such as
 * dragging a slider) are merged into the next one, so only the latest value travels and the stylesheet reloads once
 * per save. Rejects if the save fails; the saved preferences are then fetched again.
 */
export function updateAppearance(patch: AppearancePatch): Promise<void> {
  queryClient.setQueryData(prefsKey, (prev) =>
    prev ? { ...prev, appearance: { ...prev.appearance, ...patch } } : prev,
  );
  pendingPatch = { ...pendingPatch, ...patch };
  const done = new Promise<void>((resolve, reject) => waiters.push({ resolve, reject }));
  if (!saving) void saveAppearance();
  return done;
}

async function saveAppearance(): Promise<void> {
  saving = true;
  while (pendingPatch) {
    const patch = pendingPatch;
    const batch = waiters;
    pendingPatch = null;
    waiters = [];
    try {
      const next = await shellClient.prefs.update.mutate({ appearance: patch });
      // A newer change already shows optimistically; its own save brings the final state.
      if (!pendingPatch) queryClient.setQueryData(prefsKey, next);
      reloadAppearanceStylesheet();
      for (const waiter of batch) waiter.resolve();
    } catch (error) {
      void queryClient.invalidateQueries({ queryKey: prefsKey });
      for (const waiter of batch) waiter.reject(error);
    }
  }
  saving = false;
}

/** Where earlier versions kept appearance settings in this page's localStorage. */
const legacyKeys = {
  accent: 'cecilia:accent-color',
  customAccent: 'cecilia:accent-custom',
  messageFontSize: 'cecilia:message-font-size',
  uiFont: 'cecilia:ui-font',
  hdr: 'cecilia:hdr',
} satisfies Partial<Record<keyof Appearance, string>>;

function readLegacyAppearance(): AppearancePatch {
  const patch: AppearancePatch = {};
  const accent = localStorage.getItem(legacyKeys.accent);
  if (accent !== null && (accentColors as readonly string[]).includes(accent)) patch.accent = accent as AccentColor;
  const customAccent = localStorage.getItem(legacyKeys.customAccent);
  if (customAccent !== null && /^#[0-9a-f]{6}$/i.test(customAccent)) patch.customAccent = customAccent.toLowerCase();
  const size = Number(localStorage.getItem(legacyKeys.messageFontSize));
  if (Number.isInteger(size) && size >= minMessageFontSize && size <= maxMessageFontSize) patch.messageFontSize = size;
  const uiFont = localStorage.getItem(legacyKeys.uiFont)?.trim();
  if (uiFont && isValidCssFontFamily(uiFont)) patch.uiFont = uiFont;
  if (localStorage.getItem(legacyKeys.hdr) === 'true') patch.hdr = true;
  return patch;
}

/** Moves appearance settings saved by earlier versions into the main process once, then forgets them here. */
function migrateLegacyAppearance(): void {
  let patch: AppearancePatch;
  try {
    if (Object.values(legacyKeys).every((key) => localStorage.getItem(key) === null)) return;
    patch = readLegacyAppearance();
  } catch {
    return;
  }
  const forget = () => {
    for (const key of Object.values(legacyKeys)) localStorage.removeItem(key);
  };
  if (Object.keys(patch).length === 0) {
    forget();
    return;
  }
  updateAppearance(patch).then(forget, () => {
    // Try again on the next start.
  });
}

/** Tracks Electron's effective light or dark scheme (`nativeTheme.themeSource`) and migrates old local settings. */
export function syncTheme(): void {
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  const applyScheme = () => document.documentElement.classList.toggle('dark', query.matches);
  applyScheme();
  query.addEventListener('change', applyScheme);
  migrateLegacyAppearance();
}
