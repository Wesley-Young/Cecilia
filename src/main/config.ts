import { app } from 'electron';

import type { AccountConfig } from '#account/control.ts';

import { join } from 'node:path';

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
  account: Pick<AccountConfig, 'mock'>;
  /** Whether `--no-custom-css` was passed on the command line to bypass custom CSS for this session. */
  noCustomCss: boolean;
}

const env = process.env;

/**
 * With CECILIA_HOME, everything (including Chromium's state) lives there, so a development instance does not touch
 * the installed app. Must run before anything touches userData.
 */
export function applyUserDataPath() {
  if (env.CECILIA_HOME) app.setPath('userData', join(env.CECILIA_HOME, 'electron'));
}

/**
 * Ensures `127.0.0.1` bypasses environment HTTP proxies so Velopack's native HTTP client always connects directly
 * to the main process's local update bridge even when launched from a shell with `HTTP_PROXY` set.
 */
export function ensureLoopbackNoProxy() {
  if (!env.HTTP_PROXY && !env.http_proxy && !env.ALL_PROXY && !env.all_proxy) return;
  const append = (raw: string | undefined): string => {
    const entries = (raw ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    if (!entries.includes('127.0.0.1')) entries.push('127.0.0.1');
    return entries.join(',');
  };
  env.NO_PROXY = append(env.NO_PROXY);
  if (env.no_proxy !== undefined) env.no_proxy = append(env.no_proxy);
}

/**
 * Read once at startup; `app.ts` hands each plugin its part, and plugins never read `process.env` directly. Only
 * development switches come from the environment; how the account logs in is set in the app.
 */
export function loadConfig(): AppConfig {
  const base = env.CECILIA_HOME ?? app.getPath('userData');
  return {
    version: app.getVersion(),
    packaged: app.isPackaged,
    dirs: { data: join(base, 'data'), logs: join(base, 'logs'), downloads: app.getPath('downloads') },
    rendererDir: join(import.meta.dirname, '../renderer'),
    rendererDevUrl: app.isPackaged ? undefined : env.ELECTRON_RENDERER_URL,
    accountEntry: join(import.meta.dirname, 'account.js'),
    account: { mock: env.CECILIA_MOCK === '1' },
    noCustomCss: process.argv.includes('--no-custom-css'),
  };
}
