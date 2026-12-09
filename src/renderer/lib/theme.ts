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
export type AccentPreset = 'blue' | 'purple' | 'pink' | 'red' | 'orange' | 'yellow' | 'green';

/** A preset, the OS accent color, or a color the user picked. */
export type AccentColor = AccentPreset | 'system' | 'custom';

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

/** Message text size range in px; the default 14 matches the rest of the interface. */
export const minMessageFontSize = 12;
export const maxMessageFontSize = 20;
export const defaultMessageFontSize = 14;

const accentStorageKey = 'cecilia:accent-color';
const customAccentStorageKey = 'cecilia:accent-custom';
const messageFontSizeStorageKey = 'cecilia:message-font-size';
const defaultCustomAccent = '#7c5cff';
const uiFontStorageKey = 'cecilia:ui-font';
const hdrStorageKey = 'cecilia:hdr';
const defaultAccentColor: AccentColor = 'blue';

const accentListeners = new Set<() => void>();
const uiFontListeners = new Set<() => void>();
const hdrListeners = new Set<() => void>();
const customAccentListeners = new Set<() => void>();
const systemAccentListeners = new Set<() => void>();
const messageFontSizeListeners = new Set<() => void>();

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

function isHexColor(value: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(value);
}

function isMessageFontSize(value: number): boolean {
  return Number.isInteger(value) && value >= minMessageFontSize && value <= maxMessageFontSize;
}

function srgbToLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

/** Converts `#rrggbb` to OKLCH (L 0–1, C, H in degrees). */
function hexToOklch(hex: string): { l: number; c: number; h: number } {
  const r = srgbToLinear(Number.parseInt(hex.slice(1, 3), 16) / 255);
  const g = srgbToLinear(Number.parseInt(hex.slice(3, 5), 16) / 255);
  const b = srgbToLinear(Number.parseInt(hex.slice(5, 7), 16) / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const hue = (Math.atan2(bb, a) * 180) / Math.PI;
  return { l: lightness, c: Math.hypot(a, bb), h: hue < 0 ? hue + 360 : hue };
}

/**
 * Derives light- and dark-mode accent tokens from any picked color, the way the presets are tuned: lightness is kept
 * in a range where the accent reads on both surfaces, dark mode lifts it slightly, and the text on it flips to dark
 * once the accent gets light (as with yellow).
 */
function accentTokens(hex: string) {
  const { l, c, h } = hexToOklch(hex);
  const chroma = Math.min(c, 0.24);
  const light = Math.min(Math.max(l, 0.5), 0.82);
  const dark = Math.min(Math.max(l + 0.04, 0.58), 0.86);
  const color = (lightness: number) => `oklch(${lightness.toFixed(3)} ${chroma.toFixed(3)} ${h.toFixed(1)})`;
  const foreground = (lightness: number) => (lightness >= 0.72 ? 'var(--eclipse)' : 'oklch(0.99 0 0)');
  return {
    light: color(light),
    lightForeground: foreground(light),
    dark: color(dark),
    darkForeground: foreground(dark),
  };
}

function readAccentColor(): AccentColor {
  try {
    const raw = localStorage.getItem(accentStorageKey);
    return raw !== null && isAccentColor(raw) ? raw : defaultAccentColor;
  } catch {
    return defaultAccentColor;
  }
}

function readCustomAccent(): string {
  try {
    const raw = localStorage.getItem(customAccentStorageKey);
    return raw !== null && isHexColor(raw) ? raw.toLowerCase() : defaultCustomAccent;
  } catch {
    return defaultCustomAccent;
  }
}

function readMessageFontSize(): number {
  try {
    const raw = localStorage.getItem(messageFontSizeStorageKey);
    return raw !== null && isMessageFontSize(Number(raw)) ? Number(raw) : defaultMessageFontSize;
  } catch {
    return defaultMessageFontSize;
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
let currentCustomAccent: string = readCustomAccent();
let currentSystemAccent: string | null = null;
let currentMessageFontSize: number = readMessageFontSize();

function applyAccentColor(accent: AccentColor): void {
  // Until the OS color arrives (or where there is none), the system choice shows the default blue.
  document.documentElement.dataset.accent = accent === 'system' && currentSystemAccent === null ? 'blue' : accent;
}

/** Writes the derived tokens for the `custom` or `system` accent onto `<html>`, where swatches inherit them too. */
function applyAccentTokens(name: 'custom' | 'system', hex: string | null): void {
  const style = document.documentElement.style;
  const tokens = hex === null ? null : accentTokens(hex);
  const entries = {
    [`--accent-${name}`]: tokens?.light,
    [`--accent-${name}-foreground`]: tokens?.lightForeground,
    [`--accent-${name}-dark`]: tokens?.dark,
    [`--accent-${name}-dark-foreground`]: tokens?.darkForeground,
  };
  for (const [key, value] of Object.entries(entries)) {
    if (value === undefined) style.removeProperty(key);
    else style.setProperty(key, value);
  }
}

function applyMessageFontSize(size: number): void {
  if (size === defaultMessageFontSize) {
    document.documentElement.style.removeProperty('--message-font-size');
  } else {
    document.documentElement.style.setProperty('--message-font-size', `${size / 16}rem`);
  }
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

function notify(listeners: Set<() => void>): void {
  for (const listener of listeners) listener();
}

function subscribeTo(listeners: Set<() => void>) {
  return (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
}

const subscribeCustomAccent = subscribeTo(customAccentListeners);
const subscribeSystemAccent = subscribeTo(systemAccentListeners);
const subscribeMessageFontSize = subscribeTo(messageFontSizeListeners);

/** Picks a custom accent (`#rrggbb`), switches to it, and persists both. */
export function setCustomAccent(hex: string): void {
  if (!isHexColor(hex)) return;
  const next = hex.toLowerCase();
  if (next !== currentCustomAccent) {
    currentCustomAccent = next;
    applyAccentTokens('custom', next);
    try {
      localStorage.setItem(customAccentStorageKey, next);
    } catch {
      // Keep the in-memory value when storage is unavailable.
    }
    notify(customAccentListeners);
  }
  setAccentColor('custom');
}

/** The last picked custom accent as `#rrggbb`. */
export function useCustomAccent(): string {
  return useSyncExternalStore(subscribeCustomAccent, () => currentCustomAccent);
}

/** Records the OS accent color reported by the main process (`null` where there is none). */
export function setSystemAccent(hex: string | null): void {
  const next = hex !== null && isHexColor(hex) ? hex.toLowerCase() : null;
  if (next === currentSystemAccent) return;
  currentSystemAccent = next;
  applyAccentTokens('system', next);
  applyAccentColor(currentAccentColor);
  notify(systemAccentListeners);
}

/** The OS accent color, or `null` until reported or where the platform has none. */
export function useSystemAccent(): string | null {
  return useSyncExternalStore(subscribeSystemAccent, () => currentSystemAccent);
}

/** Updates the message text size and persists it in localStorage. */
export function setMessageFontSize(next: number): void {
  if (!isMessageFontSize(next) || next === currentMessageFontSize) return;
  currentMessageFontSize = next;
  applyMessageFontSize(next);
  try {
    if (next === defaultMessageFontSize) {
      localStorage.removeItem(messageFontSizeStorageKey);
    } else {
      localStorage.setItem(messageFontSizeStorageKey, String(next));
    }
  } catch {
    // Keep the in-memory value when storage is unavailable.
  }
  notify(messageFontSizeListeners);
}

/** Current message text size in px. */
export function useMessageFontSize(): number {
  return useSyncExternalStore(subscribeMessageFontSize, () => currentMessageFontSize);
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

/** Tracks Electron's effective light or dark scheme (`nativeTheme.themeSource`) and applies saved accent, font, message size, and HDR preferences. */
export function syncTheme(): void {
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  const applyScheme = () => document.documentElement.classList.toggle('dark', query.matches);
  applyScheme();
  query.addEventListener('change', applyScheme);
  applyAccentTokens('custom', currentCustomAccent);
  applyAccentColor(currentAccentColor);
  applyUiFont(currentUiFont);
  applyHdrEnabled(currentHdrEnabled);
  applyMessageFontSize(currentMessageFontSize);
}
