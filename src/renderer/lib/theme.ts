import { useSyncExternalStore } from 'react';

import type { ShellOutputs } from '@/lib/rpc';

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

/** Accent color presets matching the default blue plus Apple's recommended macOS accents. */
export type AccentColor = 'blue' | 'purple' | 'pink' | 'red' | 'orange' | 'yellow' | 'green';

export const accentColors: readonly AccentColor[] = ['blue', 'purple', 'pink', 'red', 'orange', 'yellow', 'green'];

export const accentColorLabels = {
  blue: '蓝色',
  purple: '紫色',
  pink: '粉色',
  red: '红色',
  orange: '橙色',
  yellow: '黄色',
  green: '绿色',
} satisfies Record<AccentColor, string>;

const accentStorageKey = 'cecilia:accent-color';
const uiFontStorageKey = 'cecilia:ui-font';
const hdrStorageKey = 'cecilia:hdr';
const defaultAccentColor: AccentColor = 'blue';

const accentListeners = new Set<() => void>();
const uiFontListeners = new Set<() => void>();
const hdrListeners = new Set<() => void>();

export function isAccentColor(value: string): value is AccentColor {
  return (accentColors as readonly string[]).includes(value);
}

/** Validates a CSS `font-family` value; empty means use the system default. */
export function isValidCssFontFamily(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return true;
  // CSS.supports auto-closes trailing strings at EOF, so also require balanced quotes.
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    }
  }
  if (quote !== null) return false;
  return CSS.supports('font-family', trimmed);
}

function readAccentColor(): AccentColor {
  try {
    const raw = localStorage.getItem(accentStorageKey);
    return raw !== null && isAccentColor(raw) ? raw : defaultAccentColor;
  } catch {
    return defaultAccentColor;
  }
}

function readUiFont(): string {
  try {
    const raw = localStorage.getItem(uiFontStorageKey)?.trim() ?? '';
    return raw !== '' && isValidCssFontFamily(raw) ? raw : '';
  } catch {
    return '';
  }
}

function readHdrEnabled(): boolean {
  try {
    return localStorage.getItem(hdrStorageKey) === 'true';
  } catch {
    return false;
  }
}

let currentAccentColor: AccentColor = readAccentColor();
let currentUiFont: string = readUiFont();
let currentHdrEnabled: boolean = readHdrEnabled();

function applyAccentColor(accent: AccentColor): void {
  document.documentElement.dataset.accent = accent;
}

function applyUiFont(font: string): void {
  if (font) {
    document.documentElement.style.setProperty('--font-ui', font);
  } else {
    document.documentElement.style.removeProperty('--font-ui');
  }
}

function applyHdrEnabled(enabled: boolean): void {
  if (enabled) {
    document.documentElement.dataset.hdr = 'on';
  } else {
    delete document.documentElement.dataset.hdr;
  }
}

function subscribeAccent(listener: () => void): () => void {
  accentListeners.add(listener);
  return () => {
    accentListeners.delete(listener);
  };
}

function subscribeUiFont(listener: () => void): () => void {
  uiFontListeners.add(listener);
  return () => {
    uiFontListeners.delete(listener);
  };
}

function subscribeHdr(listener: () => void): () => void {
  hdrListeners.add(listener);
  return () => {
    hdrListeners.delete(listener);
  };
}

/** Updates the accent color, applies it to the document, and persists it in localStorage. */
export function setAccentColor(next: AccentColor): void {
  if (next === currentAccentColor) return;
  currentAccentColor = next;
  applyAccentColor(next);
  try {
    localStorage.setItem(accentStorageKey, next);
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of accentListeners) listener();
}

/** Current accent color preference, following changes across components. */
export function useAccentColor(): AccentColor {
  return useSyncExternalStore(subscribeAccent, () => currentAccentColor);
}

/** Updates the UI CSS font-family (empty restores the system default) and persists it in localStorage. */
export function setUiFont(next: string): void {
  const trimmed = next.trim();
  if (!isValidCssFontFamily(trimmed) || trimmed === currentUiFont) return;
  currentUiFont = trimmed;
  applyUiFont(trimmed);
  try {
    if (trimmed) {
      localStorage.setItem(uiFontStorageKey, trimmed);
    } else {
      localStorage.removeItem(uiFontStorageKey);
    }
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of uiFontListeners) listener();
}

/** Current UI CSS font-family preference (empty means system default). */
export function useUiFont(): string {
  return useSyncExternalStore(subscribeUiFont, () => currentUiFont);
}

/** Updates whether HDR peak luminance is allowed and persists it in localStorage. */
export function setHdrEnabled(next: boolean): void {
  if (next === currentHdrEnabled) return;
  currentHdrEnabled = next;
  applyHdrEnabled(next);
  try {
    if (next) {
      localStorage.setItem(hdrStorageKey, 'true');
    } else {
      localStorage.removeItem(hdrStorageKey);
    }
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  for (const listener of hdrListeners) listener();
}

/** Whether HDR media is allowed to exceed standard SDR brightness (off by default). */
export function useHdrEnabled(): boolean {
  return useSyncExternalStore(subscribeHdr, () => currentHdrEnabled);
}

/** Tracks Electron's effective light or dark scheme (`nativeTheme.themeSource`) and applies saved accent, font, and HDR preferences. */
export function syncTheme(): void {
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  const applyScheme = () => document.documentElement.classList.toggle('dark', query.matches);
  applyScheme();
  query.addEventListener('change', applyScheme);
  applyAccentColor(currentAccentColor);
  applyUiFont(currentUiFont);
  applyHdrEnabled(currentHdrEnabled);
}
