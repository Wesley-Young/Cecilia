import { defaultWindowTitleTemplate, maxWindowTitleTemplateLength } from '@acidify/cecilia-core/model/extension';
import {
  type KeybindingOverrides,
  normalizeKeybindingOverrides,
  sameKeybindingOverrides,
} from '@acidify/cecilia-core/model/keybinding';
import { type Logger, serviceToken } from '@fraqjs/kernel';

import { tintedBackground } from '#main/plugins/appearance/colors.ts';
import { defaultTheme, isThemeChoice } from '#main/plugins/appearance/themes.ts';
import {
  type ChatHeaderButtonsLayout,
  type ComposerMessageFlow,
  type ComposerToolbarLayout,
  cloneUiPrefs,
  defaultUiPrefs,
  maxPinnedNavModules,
  mergeUiPrefs,
  type SidebarHeaderMode,
  sameUiPrefs,
  type UiPrefs,
  type UiPrefsPatch,
} from './ui.ts';

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

export {
  type ChatHeaderButtonsLayout,
  type ComposerMessageFlow,
  type ComposerToolbarLayout,
  maxPinnedNavModules,
  type SidebarHeaderMode,
  type UiPrefs,
  type UiPrefsPatch,
};

/** Window and page color scheme: follow OS, force light, or force dark. */
export type ColorMode = 'system' | 'light' | 'dark';

/** Interface motion preference: follow OS, force full animations, or reduce motion. */
export type MotionMode = 'system' | 'full' | 'reduce';

/** Proxy routing strategy shared by app/plugin updates, local Sign API requests, and plugin network requests. */
export type ProxyMode = 'system' | 'direct' | 'custom';

/** Where the account core runs: colocated local process or a remote HTTP/2 daemon. */
export type BackendMode = 'local' | 'remote';

/** User decision for anonymous telemetry: unset triggers a one-time prompt; nothing is sent until granted. */
export type TelemetryConsent = 'unset' | 'granted' | 'denied';

/** Accent presets: the default blue plus Apple's recommended macOS accents. */
export const accentPresets = ['blue', 'purple', 'pink', 'red', 'orange', 'yellow', 'green'] as const;
export type AccentPreset = (typeof accentPresets)[number];

/** macOS font rendering style: antialiased (Cecilia default) or native (CoreText smoothing with QQ-like weight ladder). */
export const fontStyles = ['antialiased', 'native'] as const;
export type FontStyle = (typeof fontStyles)[number];

/** A preset, the OS accent color, or a color the user picked. */
export type AccentColor = AccentPreset | 'system' | 'custom';

/** Message text size range in px; the default 14 matches the rest of the interface. */
export const minMessageFontSize = 12;
export const maxMessageFontSize = 20;
export const defaultMessageFontSize = 14;

/** Interface zoom range in percent, in steps of `zoomStep`; 100 is the actual size. */
export const minZoom = 50;
export const maxZoom = 200;
export const zoomStep = 10;
export const defaultZoom = 100;

/** The nearest zoom within the range. */
export function snapZoom(percent: number): number {
  return Math.min(maxZoom, Math.max(minZoom, Math.round(percent / zoomStep) * zoomStep));
}

/** Colors, fonts and sizes the window's stylesheet is generated from. */
export interface AppearancePrefs {
  accent: AccentColor;
  /** The picked accent as `#rrggbb`, kept while another accent is chosen. */
  customAccent: string;
  /** The picked background of each mode as `#rrggbb`, used when that mode's theme is `custom`. */
  backgroundLight: string;
  backgroundDark: string;
  /** The theme used in light mode and the one used in dark mode (`default`, `tinted`, `custom`, or a built-in id). */
  lightTheme: string;
  darkTheme: string;
  /** CSS `font-family` for the interface; empty means the system default. */
  uiFont: string;
  /** macOS font rendering and weight style (`antialiased` or `native`). */
  fontStyle: FontStyle;
  /** Message text size in px. */
  messageFontSize: number;
  /** Whether HDR media may exceed SDR brightness. */
  hdr: boolean;
}

const defaultAppearance: AppearancePrefs = {
  accent: 'blue',
  customAccent: '#7c5cff',
  backgroundLight: tintedBackground(30, 'light'),
  backgroundDark: tintedBackground(30, 'dark'),
  lightTheme: defaultTheme,
  darkTheme: defaultTheme,
  uiFont: '',
  fontStyle: 'antialiased',
  messageFontSize: defaultMessageFontSize,
  hdr: false,
};

/** Desktop OS notification preferences managed by the main process. */
export interface NotificationPrefs {
  /** Master switch for OS desktop notifications. */
  enabled: boolean;
  /** Whether to show sender and message summary in notifications; false hides details for privacy. */
  showPreview: boolean;
  /** Whether notifications may play the OS alert sound. */
  sound: boolean;
}

const defaultNotifications: NotificationPrefs = {
  enabled: true,
  showPreview: true,
  sound: false,
};

export const videoCacheLimitOptionsMb = [256, 512, 1024, 2048] as const;
export const voiceCacheLimitOptionsMb = [50, 100, 200, 500] as const;
export const faceCacheLimitOptions = [500, 1000, 2000] as const;

export const minImageCacheMb = 128;
export const maxImageCacheMb = 8192;
export const minVideoCacheMb = 128;
export const maxVideoCacheMb = 8192;
export const minVoiceCacheMb = 20;
export const maxVoiceCacheMb = 2048;
export const minFaceCachePackages = 200;
export const maxFaceCachePackages = 5000;

/** Configurable upper bounds for local main-process media caches (custom faces remain fixed at 1000 items). */
export interface CacheLimitPrefs {
  /** Maximum per-profile chat image cache size in MiB. */
  imageMaxMb: number;
  /** Maximum per-profile video cache size in MiB. */
  videoMaxMb: number;
  /** Maximum per-profile decoded voice cache size in MiB. */
  voiceMaxMb: number;
  /** Maximum cached system face packages (`base-*` / `adv-*`). */
  faceMaxPackages: number;
}

const defaultCacheLimits: CacheLimitPrefs = {
  imageMaxMb: 1024,
  videoMaxMb: 1024,
  voiceMaxMb: 100,
  faceMaxPackages: 1000,
};

export function isAccentColor(value: unknown): value is AccentColor {
  return value === 'system' || value === 'custom' || (accentPresets as readonly unknown[]).includes(value);
}

function isFontStyle(value: unknown): value is FontStyle {
  return (fontStyles as readonly unknown[]).includes(value);
}

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

function isMessageFontSize(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= minMessageFontSize && (value as number) <= maxMessageFontSize;
}

function isZoom(value: unknown): value is number {
  return Number.isInteger(value) && snapZoom(value as number) === value;
}

/**
 * Validates a UI `font-family` value that is written into a generated stylesheet. Beyond the renderer's syntax check,
 * this refuses anything that could end the declaration or open a comment, so the value can never escape it.
 */
export function normalizeUiFont(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length > 300 || /[{};<>\\/\n\r]/.test(trimmed)) return null;
  let quote: '"' | "'" | null = null;
  for (const ch of trimmed) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    }
  }
  return quote === null ? trimmed : null;
}

function mergeAppearance(base: AppearancePrefs, raw: unknown): AppearancePrefs {
  if (!raw || typeof raw !== 'object') return base;
  const record = raw as Record<string, unknown>;
  const uiFont = typeof record.uiFont === 'string' ? normalizeUiFont(record.uiFont) : null;
  return {
    accent: isAccentColor(record.accent) ? record.accent : base.accent,
    customAccent: isHexColor(record.customAccent) ? record.customAccent.toLowerCase() : base.customAccent,
    backgroundLight: isHexColor(record.backgroundLight) ? record.backgroundLight.toLowerCase() : base.backgroundLight,
    backgroundDark: isHexColor(record.backgroundDark) ? record.backgroundDark.toLowerCase() : base.backgroundDark,
    lightTheme: isThemeChoice(record.lightTheme, false) ? record.lightTheme : base.lightTheme,
    darkTheme: isThemeChoice(record.darkTheme, true) ? record.darkTheme : base.darkTheme,
    uiFont: uiFont ?? base.uiFont,
    fontStyle: isFontStyle(record.fontStyle) ? record.fontStyle : base.fontStyle,
    messageFontSize: isMessageFontSize(record.messageFontSize) ? record.messageFontSize : base.messageFontSize,
    hdr: typeof record.hdr === 'boolean' ? record.hdr : base.hdr,
  };
}

function sameAppearance(a: AppearancePrefs, b: AppearancePrefs) {
  return (Object.keys(a) as (keyof AppearancePrefs)[]).every((key) => a[key] === b[key]);
}

function mergeNotifications(base: NotificationPrefs, raw: unknown): NotificationPrefs {
  if (!raw || typeof raw !== 'object') return base;
  const record = raw as Record<string, unknown>;
  return {
    enabled: typeof record.enabled === 'boolean' ? record.enabled : base.enabled,
    showPreview: typeof record.showPreview === 'boolean' ? record.showPreview : base.showPreview,
    sound: typeof record.sound === 'boolean' ? record.sound : base.sound,
  };
}

function sameNotifications(a: NotificationPrefs, b: NotificationPrefs) {
  return a.enabled === b.enabled && a.showPreview === b.showPreview && a.sound === b.sound;
}

function isIntInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function mergeCacheLimits(base: CacheLimitPrefs, raw: unknown): CacheLimitPrefs {
  if (!raw || typeof raw !== 'object') return base;
  const record = raw as Record<string, unknown>;
  return {
    imageMaxMb: isIntInRange(record.imageMaxMb, minImageCacheMb, maxImageCacheMb) ? record.imageMaxMb : base.imageMaxMb,
    videoMaxMb: isIntInRange(record.videoMaxMb, minVideoCacheMb, maxVideoCacheMb) ? record.videoMaxMb : base.videoMaxMb,
    voiceMaxMb: isIntInRange(record.voiceMaxMb, minVoiceCacheMb, maxVoiceCacheMb) ? record.voiceMaxMb : base.voiceMaxMb,
    faceMaxPackages: isIntInRange(record.faceMaxPackages, minFaceCachePackages, maxFaceCachePackages)
      ? record.faceMaxPackages
      : base.faceMaxPackages,
  };
}

function sameCacheLimits(a: CacheLimitPrefs, b: CacheLimitPrefs) {
  return (
    a.imageMaxMb === b.imageMaxMb &&
    a.videoMaxMb === b.videoMaxMb &&
    a.voiceMaxMb === b.voiceMaxMb &&
    a.faceMaxPackages === b.faceMaxPackages
  );
}

const allowedProxyProtocols = new Set(['http:', 'https:', 'socks4:', 'socks5:']);
const allowedRemoteProtocols = new Set(['http:', 'https:']);

function isColorMode(value: unknown): value is ColorMode {
  return value === 'system' || value === 'light' || value === 'dark';
}

function isMotionMode(value: unknown): value is MotionMode {
  return value === 'system' || value === 'full' || value === 'reduce';
}

function isProxyMode(value: unknown): value is ProxyMode {
  return value === 'system' || value === 'direct' || value === 'custom';
}

function isBackendMode(value: unknown): value is BackendMode {
  return value === 'local' || value === 'remote';
}

function isTelemetryConsent(value: unknown): value is TelemetryConsent {
  return value === 'unset' || value === 'granted' || value === 'denied';
}

/** Validates and normalizes a remote Cecilia HTTP/2 daemon URL (`http://` or `https://`). */
export function normalizeRemoteUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!allowedRemoteProtocols.has(parsed.protocol)) return null;
  if (!parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  const normalizedPath = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${normalizedPath}`;
}

/** Validates and normalizes a custom proxy URL (`http://`, `https://`, `socks4://`, or `socks5://`). */
export function normalizeProxyUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!allowedProxyProtocols.has(parsed.protocol)) return null;
  if (!parsed.hostname || parsed.username || parsed.password) return null;
  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) return null;
  const host = parsed.hostname.includes(':') ? `[${parsed.hostname}]` : parsed.hostname;
  return `${parsed.protocol}//${host}${parsed.port ? `:${parsed.port}` : ''}`;
}

/** Shell-level preferences that the main process needs before or without a window. */
export interface ShellPrefs {
  /** Window and page color scheme: follow OS, force light, or force dark. */
  colorMode: ColorMode;
  /** Interface motion preference: follow OS, force full animations, or reduce motion. */
  motionMode: MotionMode;
  /** Interface zoom in percent; 100 is the actual size. */
  zoom: number;
  /** Keyboard shortcuts that differ from the defaults, by action. */
  keybindings: KeybindingOverrides;
  /** macOS: whether the menu bar icon is shown. */
  showTrayIcon: boolean;
  /** Windows / Linux: whether closing the main window hides it to the system tray instead of quitting. */
  closeToTray: boolean;
  /** Whether to check for Velopack updates automatically in the background. */
  autoCheckUpdates: boolean;
  /** Whether to include GitHub prereleases when checking for updates. */
  allowPrerelease: boolean;
  /** Global proxy mode used by app/plugin updates, local Sign API requests, and plugin network requests. */
  proxyMode: ProxyMode;
  /** Custom proxy URL used when `proxyMode` is `'custom'`. */
  proxyUrl: string;
  /** Whether the user's `data/custom.css` override is enabled. */
  customCssEnabled: boolean;
  /** Whether Developer Mode is enabled (local plugin linking, hot reload, and inspection tools). */
  developerMode: boolean;
  /** Whether plugins are explicitly allowed to send and receive low-level QQ protocol packets (default `false`). */
  allowPluginProtocolPackets: boolean;
  /** Saved account backend mode (`local` colocated process or `remote` HTTP/2 daemon). */
  backendMode: BackendMode;
  /** Saved remote daemon URL used when `backendMode` is `'remote'`. */
  remoteUrl: string;
  /** Whether to accept self-signed TLS certificates for the remote daemon. */
  remoteInsecure: boolean;
  /** User consent state for anonymous telemetry (`unset` prompts once and sends nothing). */
  telemetryConsent: TelemetryConsent;
  /** Colors, fonts and sizes, served to the window as a stylesheet so the first frame is already styled. */
  appearance: AppearancePrefs;
  /** Desktop OS notification settings (Windows 10+ / macOS). */
  notifications: NotificationPrefs;
  /** Configurable local media cache limits. */
  cacheLimits: CacheLimitPrefs;
  /** Renderer UI and interaction preferences. */
  ui: UiPrefs;
}

/** A partial update; nested preference objects may name only the fields that change. */
export type ShellPrefsPatch = Partial<Omit<ShellPrefs, 'appearance' | 'notifications' | 'cacheLimits' | 'ui'>> & {
  appearance?: Partial<AppearancePrefs>;
  notifications?: Partial<NotificationPrefs>;
  cacheLimits?: Partial<CacheLimitPrefs>;
  ui?: UiPrefsPatch;
};

const defaultPrefs: ShellPrefs = {
  colorMode: 'system',
  motionMode: 'system',
  zoom: defaultZoom,
  keybindings: {},
  showTrayIcon: true,
  closeToTray: true,
  autoCheckUpdates: true,
  allowPrerelease: false,
  proxyMode: 'system',
  proxyUrl: '',
  customCssEnabled: false,
  developerMode: false,
  allowPluginProtocolPackets: false,
  backendMode: 'local',
  remoteUrl: '',
  remoteInsecure: false,
  telemetryConsent: 'unset',
  appearance: defaultAppearance,
  notifications: defaultNotifications,
  cacheLimits: defaultCacheLimits,
  ui: defaultUiPrefs,
};

function parsePrefs(raw: unknown, defaults: ShellPrefs): ShellPrefs {
  if (!raw || typeof raw !== 'object') {
    return {
      ...defaults,
      appearance: { ...defaults.appearance },
      notifications: { ...defaults.notifications },
      cacheLimits: { ...defaults.cacheLimits },
      keybindings: { ...defaults.keybindings },
      ui: cloneUiPrefs(defaults.ui),
    };
  }
  const record = raw as Record<string, unknown>;
  const normalizedProxy = typeof record.proxyUrl === 'string' ? normalizeProxyUrl(record.proxyUrl) : null;
  const rawMode = isProxyMode(record.proxyMode) ? record.proxyMode : defaults.proxyMode;
  const normalizedRemote = typeof record.remoteUrl === 'string' ? normalizeRemoteUrl(record.remoteUrl) : null;
  const rawBackendMode = isBackendMode(record.backendMode) ? record.backendMode : defaults.backendMode;
  return {
    colorMode: isColorMode(record.colorMode) ? record.colorMode : defaults.colorMode,
    motionMode: isMotionMode(record.motionMode) ? record.motionMode : defaults.motionMode,
    zoom: isZoom(record.zoom) ? record.zoom : defaults.zoom,
    keybindings: normalizeKeybindingOverrides(record.keybindings),
    showTrayIcon: typeof record.showTrayIcon === 'boolean' ? record.showTrayIcon : defaults.showTrayIcon,
    closeToTray: typeof record.closeToTray === 'boolean' ? record.closeToTray : defaults.closeToTray,
    autoCheckUpdates:
      typeof record.autoCheckUpdates === 'boolean' ? record.autoCheckUpdates : defaults.autoCheckUpdates,
    allowPrerelease: typeof record.allowPrerelease === 'boolean' ? record.allowPrerelease : defaults.allowPrerelease,
    proxyMode: rawMode === 'custom' && !normalizedProxy ? 'system' : rawMode,
    proxyUrl: normalizedProxy ?? '',
    customCssEnabled:
      typeof record.customCssEnabled === 'boolean' ? record.customCssEnabled : defaults.customCssEnabled,
    developerMode: typeof record.developerMode === 'boolean' ? record.developerMode : defaults.developerMode,
    allowPluginProtocolPackets:
      typeof record.allowPluginProtocolPackets === 'boolean'
        ? record.allowPluginProtocolPackets
        : defaults.allowPluginProtocolPackets,
    backendMode: rawBackendMode === 'remote' && !normalizedRemote ? 'local' : rawBackendMode,
    remoteUrl: normalizedRemote ?? '',
    remoteInsecure: typeof record.remoteInsecure === 'boolean' ? record.remoteInsecure : defaults.remoteInsecure,
    telemetryConsent: isTelemetryConsent(record.telemetryConsent) ? record.telemetryConsent : defaults.telemetryConsent,
    appearance: mergeAppearance(defaults.appearance, record.appearance),
    notifications: mergeNotifications(defaults.notifications, record.notifications),
    cacheLimits: mergeCacheLimits(defaults.cacheLimits, record.cacheLimits),
    ui: mergeUiPrefs(defaults.ui, record.ui),
  };
}

export interface ShellPrefsOptions {
  file: string;
  defaultAllowPrerelease?: boolean;
}

/** Persists shell preferences in a JSON file under Cecilia's data directory. */
export class ShellPrefsStore {
  static readonly token = serviceToken<ShellPrefsStore>('cecilia/ShellPrefsStore');
  private readonly file: string;
  private readonly logger: Logger;
  private readonly listeners = new Set<(prefs: ShellPrefs) => void>();
  private current: ShellPrefs;
  private legacyWindowTitle: string | undefined;
  private legacySlashFaceMenu: boolean | undefined;
  private legacyCustomFaceSuggest: boolean | undefined;
  private pendingWrite = Promise.resolve();

  constructor(file: string, initial: ShellPrefs, legacy: LegacyExtensionPrefs, logger: Logger) {
    this.file = file;
    this.current = initial;
    this.legacyWindowTitle = legacy.windowTitle;
    this.legacySlashFaceMenu = legacy.slashFaceMenu;
    this.legacyCustomFaceSuggest = legacy.customFaceSuggest;
    this.logger = logger;
  }

  static async create(options: ShellPrefsOptions, logger: Logger): Promise<ShellPrefsStore> {
    const defaults = {
      ...defaultPrefs,
      allowPrerelease: options.defaultAllowPrerelease ?? defaultPrefs.allowPrerelease,
    };
    const { prefs: initial, legacy } = await loadPrefs(options.file, defaults, logger);
    return new ShellPrefsStore(options.file, initial, legacy, logger);
  }

  /**
   * Returns and clears a legacy custom `ui.windowTitle` loaded from `shell-prefs.json` before it moved to the
   * `cecilia.window-title` bundled extension, rewriting `shell-prefs.json` so the legacy key is pruned.
   *
   * Migration introduced in v0.26.0 (2026-12-27): window title templating moved from `ShellPrefs.ui.windowTitle` into
   * the toggleable `cecilia.window-title` bundled extension.
   */
  consumeLegacyWindowTitle(): string | undefined {
    const value = this.legacyWindowTitle;
    if (value === undefined) return undefined;
    this.legacyWindowTitle = undefined;
    void this.persist();
    return value;
  }

  /**
   * Returns and clears legacy `ui.slashFaceMenu` / `ui.customFaceSuggest` booleans loaded from `shell-prefs.json`
   * before they moved to toggleable bundled extensions, rewriting `shell-prefs.json` so the legacy keys are pruned.
   *
   * Migration introduced in v0.26.0 (2026-12-27): slash face typeahead and custom face suggestion moved from
   * `ShellPrefs.ui` into `cecilia.slash-face` and `cecilia.custom-face-suggest`.
   */
  consumeLegacyComposerExtensions(): { slashFace: boolean; customFaceSuggest: boolean } {
    const slashFace = this.legacySlashFaceMenu === true;
    const customFaceSuggest = this.legacyCustomFaceSuggest === true;
    const hadAny = this.legacySlashFaceMenu !== undefined || this.legacyCustomFaceSuggest !== undefined;
    this.legacySlashFaceMenu = undefined;
    this.legacyCustomFaceSuggest = undefined;
    if (hadAny) void this.persist();
    return { slashFace, customFaceSuggest };
  }

  get(): ShellPrefs {
    return {
      ...this.current,
      appearance: { ...this.current.appearance },
      notifications: { ...this.current.notifications },
      cacheLimits: { ...this.current.cacheLimits },
      keybindings: { ...this.current.keybindings },
      ui: cloneUiPrefs(this.current.ui),
    };
  }

  onChange(listener: (prefs: ShellPrefs) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async update(patch: ShellPrefsPatch): Promise<ShellPrefs> {
    const nextProxyUrl =
      patch.proxyUrl !== undefined ? (normalizeProxyUrl(patch.proxyUrl) ?? '') : this.current.proxyUrl;
    const requestedMode = patch.proxyMode ?? this.current.proxyMode;
    const nextProxyMode = requestedMode === 'custom' && !nextProxyUrl ? this.current.proxyMode : requestedMode;
    const nextRemoteUrl =
      patch.remoteUrl !== undefined ? (normalizeRemoteUrl(patch.remoteUrl) ?? '') : this.current.remoteUrl;
    const requestedBackend = patch.backendMode ?? this.current.backendMode;
    const nextBackendMode = requestedBackend === 'remote' && !nextRemoteUrl ? 'local' : requestedBackend;
    const next: ShellPrefs = {
      colorMode: patch.colorMode ?? this.current.colorMode,
      motionMode: patch.motionMode ?? this.current.motionMode,
      zoom: patch.zoom ?? this.current.zoom,
      // Replaced as a whole, so that leaving an action out restores its default keys.
      keybindings:
        patch.keybindings === undefined ? this.current.keybindings : normalizeKeybindingOverrides(patch.keybindings),
      showTrayIcon: patch.showTrayIcon ?? this.current.showTrayIcon,
      closeToTray: patch.closeToTray ?? this.current.closeToTray,
      autoCheckUpdates: patch.autoCheckUpdates ?? this.current.autoCheckUpdates,
      allowPrerelease: patch.allowPrerelease ?? this.current.allowPrerelease,
      proxyMode: nextProxyMode,
      proxyUrl: nextProxyUrl,
      customCssEnabled: patch.customCssEnabled ?? this.current.customCssEnabled,
      developerMode: patch.developerMode ?? this.current.developerMode,
      allowPluginProtocolPackets: patch.allowPluginProtocolPackets ?? this.current.allowPluginProtocolPackets,
      backendMode: nextBackendMode,
      remoteUrl: nextRemoteUrl,
      remoteInsecure: patch.remoteInsecure ?? this.current.remoteInsecure,
      telemetryConsent: patch.telemetryConsent ?? this.current.telemetryConsent,
      appearance: mergeAppearance(this.current.appearance, patch.appearance),
      notifications: mergeNotifications(this.current.notifications, patch.notifications),
      cacheLimits: mergeCacheLimits(this.current.cacheLimits, patch.cacheLimits),
      ui: mergeUiPrefs(this.current.ui, patch.ui),
    };
    if (
      next.colorMode === this.current.colorMode &&
      next.motionMode === this.current.motionMode &&
      next.zoom === this.current.zoom &&
      sameKeybindingOverrides(next.keybindings, this.current.keybindings) &&
      next.showTrayIcon === this.current.showTrayIcon &&
      next.closeToTray === this.current.closeToTray &&
      next.autoCheckUpdates === this.current.autoCheckUpdates &&
      next.allowPrerelease === this.current.allowPrerelease &&
      next.proxyMode === this.current.proxyMode &&
      next.proxyUrl === this.current.proxyUrl &&
      next.customCssEnabled === this.current.customCssEnabled &&
      next.developerMode === this.current.developerMode &&
      next.allowPluginProtocolPackets === this.current.allowPluginProtocolPackets &&
      next.backendMode === this.current.backendMode &&
      next.remoteUrl === this.current.remoteUrl &&
      next.remoteInsecure === this.current.remoteInsecure &&
      next.telemetryConsent === this.current.telemetryConsent &&
      sameAppearance(next.appearance, this.current.appearance) &&
      sameNotifications(next.notifications, this.current.notifications) &&
      sameCacheLimits(next.cacheLimits, this.current.cacheLimits) &&
      sameUiPrefs(next.ui, this.current.ui)
    ) {
      return this.get();
    }
    this.current = next;
    for (const listener of this.listeners) listener(this.get());
    await this.persist();
    return this.get();
  }

  private persist() {
    this.pendingWrite = this.pendingWrite.then(async () => {
      const dir = dirname(this.file);
      const tmpPath = join(dir, `.${basename(this.file)}.${randomBytes(6).toString('hex')}.tmp`);
      try {
        await mkdir(dir, { recursive: true });
        await writeFile(tmpPath, `${JSON.stringify(this.current, null, 2)}\n`, 'utf8');
        await rename(tmpPath, this.file);
      } catch (error) {
        await rm(tmpPath, { force: true }).catch(() => undefined);
        this.logger.warn('Failed to save shell preferences', error);
      }
    });
    return this.pendingWrite;
  }

  dispose() {
    this.listeners.clear();
  }
}

interface LegacyExtensionPrefs {
  windowTitle?: string;
  slashFaceMenu?: boolean;
  customFaceSuggest?: boolean;
}

/**
 * Extracts legacy `ui.*` settings moved out of `shell-prefs.json` into bundled extensions for one-time migration.
 *
 * Migrations introduced in v0.26.0 (2026-12-27):
 * - `ui.windowTitle` -> `cecilia.window-title`
 * - `ui.slashFaceMenu` -> `cecilia.slash-face`
 * - `ui.customFaceSuggest` -> `cecilia.custom-face-suggest`
 */
function extractLegacyExtensionPrefs(raw: unknown): LegacyExtensionPrefs {
  if (!raw || typeof raw !== 'object') return {};
  const ui = (raw as Record<string, unknown>).ui;
  if (!ui || typeof ui !== 'object') return {};
  const record = ui as Record<string, unknown>;
  const result: LegacyExtensionPrefs = {};
  const value = record.windowTitle;
  if (
    typeof value === 'string' &&
    value.length <= maxWindowTitleTemplateLength &&
    value.trim() &&
    value !== defaultWindowTitleTemplate
  ) {
    result.windowTitle = value;
  }
  if (typeof record.slashFaceMenu === 'boolean') {
    result.slashFaceMenu = record.slashFaceMenu;
  }
  if (typeof record.customFaceSuggest === 'boolean') {
    result.customFaceSuggest = record.customFaceSuggest;
  }
  return result;
}

async function loadPrefs(
  file: string,
  defaults: ShellPrefs,
  logger: Logger,
): Promise<{ prefs: ShellPrefs; legacy: LegacyExtensionPrefs }> {
  try {
    const text = await readFile(file, 'utf8');
    const parsed: unknown = JSON.parse(text);
    return {
      prefs: parsePrefs(parsed, defaults),
      legacy: extractLegacyExtensionPrefs(parsed),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('Failed to read shell preferences; using defaults', error);
    }
    return {
      prefs: {
        ...defaults,
        appearance: { ...defaults.appearance },
        notifications: { ...defaults.notifications },
        cacheLimits: { ...defaults.cacheLimits },
        keybindings: { ...defaults.keybindings },
        ui: cloneUiPrefs(defaults.ui),
      },
      legacy: {},
    };
  }
}
