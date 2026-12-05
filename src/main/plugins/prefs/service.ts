import { type Logger, serviceToken } from '@fraqjs/kernel';

import { definePlugin } from '#main/context.ts';

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Window and page color scheme: follow OS, force light, or force dark. */
export type ColorMode = 'system' | 'light' | 'dark';

/** Proxy routing strategy for Velopack update requests. */
export type UpdateProxyMode = 'system' | 'direct' | 'custom';

const allowedProxyProtocols = new Set(['http:', 'https:', 'socks4:', 'socks5:']);

function isColorMode(value: unknown): value is ColorMode {
  return value === 'system' || value === 'light' || value === 'dark';
}

function isUpdateProxyMode(value: unknown): value is UpdateProxyMode {
  return value === 'system' || value === 'direct' || value === 'custom';
}

/** Validates and normalizes a custom update proxy URL (`http://`, `https://`, `socks4://`, or `socks5://`). */
export function normalizeUpdateProxyUrl(raw: string): string | null {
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
  /** macOS: whether the menu bar icon is shown. */
  showTrayIcon: boolean;
  /** Windows / Linux: whether closing the main window hides it to the system tray instead of quitting. */
  closeToTray: boolean;
  /** Whether to check for Velopack updates automatically in the background. */
  autoCheckUpdates: boolean;
  /** Whether to include GitHub prereleases when checking for updates. */
  allowPrerelease: boolean;
  /** Proxy mode used when checking and downloading updates. */
  updateProxyMode: UpdateProxyMode;
  /** Custom proxy URL used when `updateProxyMode` is `'custom'`. */
  updateProxyUrl: string;
}

const defaultPrefs: ShellPrefs = {
  colorMode: 'system',
  showTrayIcon: true,
  closeToTray: true,
  autoCheckUpdates: true,
  allowPrerelease: false,
  updateProxyMode: 'system',
  updateProxyUrl: '',
};

function parsePrefs(raw: unknown, defaults: ShellPrefs): ShellPrefs {
  if (!raw || typeof raw !== 'object') return { ...defaults };
  const record = raw as Record<string, unknown>;
  const normalizedProxy =
    typeof record.updateProxyUrl === 'string' ? normalizeUpdateProxyUrl(record.updateProxyUrl) : null;
  const rawMode = isUpdateProxyMode(record.updateProxyMode) ? record.updateProxyMode : defaults.updateProxyMode;
  return {
    colorMode: isColorMode(record.colorMode) ? record.colorMode : defaults.colorMode,
    showTrayIcon: typeof record.showTrayIcon === 'boolean' ? record.showTrayIcon : defaults.showTrayIcon,
    closeToTray: typeof record.closeToTray === 'boolean' ? record.closeToTray : defaults.closeToTray,
    autoCheckUpdates:
      typeof record.autoCheckUpdates === 'boolean' ? record.autoCheckUpdates : defaults.autoCheckUpdates,
    allowPrerelease: typeof record.allowPrerelease === 'boolean' ? record.allowPrerelease : defaults.allowPrerelease,
    updateProxyMode: rawMode === 'custom' && !normalizedProxy ? 'system' : rawMode,
    updateProxyUrl: normalizedProxy ?? '',
  };
}

/** Persists shell preferences in a JSON file under Cecilia's data directory. */
export class ShellPrefsStore {
  static readonly token = serviceToken<ShellPrefsStore>('cecilia/ShellPrefsStore');
  private readonly file: string;
  private readonly logger: Logger;
  private readonly listeners = new Set<(prefs: ShellPrefs) => void>();
  private current: ShellPrefs;
  private pendingWrite: Promise<void> = Promise.resolve();

  constructor(file: string, initial: ShellPrefs, logger: Logger) {
    this.file = file;
    this.current = initial;
    this.logger = logger;
  }

  get(): ShellPrefs {
    return { ...this.current };
  }

  onChange(listener: (prefs: ShellPrefs) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async update(patch: Partial<ShellPrefs>): Promise<ShellPrefs> {
    const nextProxyUrl =
      patch.updateProxyUrl !== undefined
        ? (normalizeUpdateProxyUrl(patch.updateProxyUrl) ?? '')
        : this.current.updateProxyUrl;
    const requestedMode = patch.updateProxyMode ?? this.current.updateProxyMode;
    const nextProxyMode = requestedMode === 'custom' && !nextProxyUrl ? this.current.updateProxyMode : requestedMode;
    const next: ShellPrefs = {
      colorMode: patch.colorMode ?? this.current.colorMode,
      showTrayIcon: patch.showTrayIcon ?? this.current.showTrayIcon,
      closeToTray: patch.closeToTray ?? this.current.closeToTray,
      autoCheckUpdates: patch.autoCheckUpdates ?? this.current.autoCheckUpdates,
      allowPrerelease: patch.allowPrerelease ?? this.current.allowPrerelease,
      updateProxyMode: nextProxyMode,
      updateProxyUrl: nextProxyUrl,
    };
    if (
      next.colorMode === this.current.colorMode &&
      next.showTrayIcon === this.current.showTrayIcon &&
      next.closeToTray === this.current.closeToTray &&
      next.autoCheckUpdates === this.current.autoCheckUpdates &&
      next.allowPrerelease === this.current.allowPrerelease &&
      next.updateProxyMode === this.current.updateProxyMode &&
      next.updateProxyUrl === this.current.updateProxyUrl
    ) {
      return this.get();
    }
    this.current = next;
    for (const listener of this.listeners) listener(this.get());
    this.pendingWrite = this.pendingWrite.then(async () => {
      try {
        await mkdir(dirname(this.file), { recursive: true });
        await writeFile(this.file, `${JSON.stringify(this.current, null, 2)}\n`, 'utf8');
      } catch (error) {
        this.logger.warn('Failed to save shell preferences', error);
      }
    });
    await this.pendingWrite;
    return this.get();
  }

  dispose() {
    this.listeners.clear();
  }
}

async function loadPrefs(file: string, defaults: ShellPrefs, logger: Logger): Promise<ShellPrefs> {
  try {
    const text = await readFile(file, 'utf8');
    return parsePrefs(JSON.parse(text), defaults);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('Failed to read shell preferences; using defaults', error);
    }
    return { ...defaults };
  }
}

export const ShellPrefsPlugin = definePlugin({
  name: 'prefs',
  provides: [ShellPrefsStore],
  async apply(ctx, options: { file: string; defaultAllowPrerelease?: boolean }) {
    const defaults: ShellPrefs = {
      ...defaultPrefs,
      allowPrerelease: options.defaultAllowPrerelease ?? defaultPrefs.allowPrerelease,
    };
    const initial = await loadPrefs(options.file, defaults, ctx.logger);
    ctx.provide(ShellPrefsStore, new ShellPrefsStore(options.file, initial, ctx.logger));
  },
});
