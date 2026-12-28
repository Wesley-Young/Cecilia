import { app } from 'electron';

import type { AccountConfig } from '#account/control.ts';

import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type RemoteAccountConfig =
  | { kind: 'local' }
  | { kind: 'remote'; url: string; token?: string | undefined; rejectUnauthorized?: boolean | undefined }
  | { kind: 'remote-dev' };

export type DisplayServerKind = 'quartz' | 'win32' | 'wayland' | 'x11' | 'unknown';

export interface TelemetryRuntimeConfig {
  /** Optional custom Lawrence telemetry endpoint set via `CECILIA_TELEMETRY_URL`. */
  endpointOverride?: string | undefined;
  /** Optional custom Lawrence notices endpoint set via `CECILIA_NOTICES_URL`. */
  noticesEndpointOverride?: string | undefined;
  /** True when `DO_NOT_TRACK=1` or `CECILIA_NO_TELEMETRY=1` disables telemetry for this session. */
  disabledByEnv: boolean;
}

export interface AppConfig {
  version: string;
  /** Epoch timestamp (ms) captured as early as possible in main-process startup. */
  bootStartedAt: number;
  /** Whether running from a packaged Electron app rather than a dev checkout. */
  packaged: boolean;
  /** Whether running in portable mode (a sibling `data` directory next to the executable). */
  portable: boolean;
  /** Whether running from a Linux AppImage bundle. */
  isAppImage: boolean;
  /** Detected desktop display server, read once from platform and environment. */
  displayServer: DisplayServerKind;
  /** Where Cecilia keeps its files. */
  dirs: { data: string; logs: string; downloads: string };
  /** Built renderer files, served in production. */
  rendererDir: string;
  /** Vite dev server URL; set by electron-vite in development only. */
  rendererDevUrl: string | undefined;
  /** The built account process entry. */
  accountEntry: string;
  /** The built standalone pure-Node HTTP/2 server entry (used by dev remote mode). */
  serverEntry: string;
  account: Pick<AccountConfig, 'mock' | 'mockQuiet'>;
  /** Account backend selection read once from environment switches (`CECILIA_REMOTE_URL` / `CECILIA_REMOTE_DEV`). */
  remote: RemoteAccountConfig;
  /** Telemetry environment overrides read once at startup. */
  telemetry: TelemetryRuntimeConfig;
  /** Whether `--no-custom-css` was passed on the command line to bypass custom CSS for this session. */
  noCustomCss: boolean;
  /** Whether `--no-plugins` was passed on the command line to bypass optional plugins for this session. */
  noPlugins: boolean;
}

const env = process.env;

function portableDataDir(): string | undefined {
  const dir = join(dirname(process.execPath), 'data');
  try {
    return statSync(dir).isDirectory() ? dir : undefined;
  } catch {
    return undefined;
  }
}

/**
 * With CECILIA_HOME, everything (including Chromium's state) lives there, so a development instance does not touch
 * the installed app. In portable mode, userData moves inside the detected `data` directory instead. Must run before
 * anything touches userData.
 */
export function applyUserDataPath() {
  const path = env.CECILIA_HOME ?? portableDataDir();
  if (path) app.setPath('userData', join(path, 'electron'));
}

function loadRemoteConfig(): RemoteAccountConfig {
  const remoteUrl = env.CECILIA_REMOTE_URL?.trim();
  if (remoteUrl) {
    return {
      kind: 'remote',
      url: remoteUrl,
      token: env.CECILIA_REMOTE_TOKEN?.trim() || undefined,
      rejectUnauthorized: env.CECILIA_REMOTE_INSECURE === '1' ? false : undefined,
    };
  }
  if (!app.isPackaged && env.CECILIA_REMOTE_DEV === '1') {
    return { kind: 'remote-dev' };
  }
  return { kind: 'local' };
}

function detectDisplayServer(): DisplayServerKind {
  if (process.platform === 'darwin') return 'quartz';
  if (process.platform === 'win32') return 'win32';
  if (process.platform === 'linux') {
    const sessionType = env.XDG_SESSION_TYPE?.trim().toLowerCase();
    if (sessionType === 'wayland') return 'wayland';
    if (sessionType === 'x11') return 'x11';
    if (env.WAYLAND_DISPLAY?.trim()) return 'wayland';
    if (env.DISPLAY?.trim()) return 'x11';
  }
  return 'unknown';
}

function normalizeTelemetryUrl(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return `${parsed.origin}${parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return undefined;
  }
}

/**
 * Read once at startup; `app.ts` hands each plugin its part, and plugins never read `process.env` directly. Only
 * development switches come from the environment; how the account logs in is set in the app.
 */
export function loadConfig(bootStartedAt = Date.now()): AppConfig {
  const base = app.getPath('userData');
  const portable = !env.CECILIA_HOME && portableDataDir() !== undefined;
  return {
    version: app.getVersion(),
    bootStartedAt,
    packaged: app.isPackaged,
    portable,
    isAppImage: Boolean(env.APPIMAGE?.trim()),
    displayServer: detectDisplayServer(),
    dirs: { data: join(base, 'data'), logs: join(base, 'logs'), downloads: app.getPath('downloads') },
    rendererDir: join(import.meta.dirname, '../renderer'),
    rendererDevUrl: app.isPackaged ? undefined : env.ELECTRON_RENDERER_URL,
    accountEntry: join(import.meta.dirname, 'account.js'),
    serverEntry: join(import.meta.dirname, 'server.js'),
    account: { mock: env.CECILIA_MOCK === '1', mockQuiet: env.CECILIA_MOCK_QUIET === '1' },
    remote: loadRemoteConfig(),
    telemetry: {
      endpointOverride: normalizeTelemetryUrl(env.CECILIA_TELEMETRY_URL),
      noticesEndpointOverride: normalizeTelemetryUrl(env.CECILIA_NOTICES_URL),
      disabledByEnv: env.DO_NOT_TRACK === '1' || env.CECILIA_NO_TELEMETRY === '1',
    },
    noCustomCss: process.argv.includes('--no-custom-css'),
    noPlugins: process.argv.includes('--no-plugins'),
  };
}
