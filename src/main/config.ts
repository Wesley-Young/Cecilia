import { app } from 'electron';

import type { AccountConfig } from '#account/control.ts';

import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type RemoteAccountConfig =
  | { kind: 'local' }
  | { kind: 'remote'; url: string; token?: string | undefined; rejectUnauthorized?: boolean | undefined }
  | { kind: 'remote-dev' };

export interface AppConfig {
  version: string;
  /** Whether running from a packaged Electron app rather than a dev checkout. */
  packaged: boolean;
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

/**
 * Read once at startup; `app.ts` hands each plugin its part, and plugins never read `process.env` directly. Only
 * development switches come from the environment; how the account logs in is set in the app.
 */
export function loadConfig(): AppConfig {
  const base = app.getPath('userData');
  return {
    version: app.getVersion(),
    packaged: app.isPackaged,
    dirs: { data: join(base, 'data'), logs: join(base, 'logs'), downloads: app.getPath('downloads') },
    rendererDir: join(import.meta.dirname, '../renderer'),
    rendererDevUrl: app.isPackaged ? undefined : env.ELECTRON_RENDERER_URL,
    accountEntry: join(import.meta.dirname, 'account.js'),
    serverEntry: join(import.meta.dirname, 'server.js'),
    account: { mock: env.CECILIA_MOCK === '1', mockQuiet: env.CECILIA_MOCK_QUIET === '1' },
    remote: loadRemoteConfig(),
    noCustomCss: process.argv.includes('--no-custom-css'),
    noPlugins: process.argv.includes('--no-plugins'),
  };
}
