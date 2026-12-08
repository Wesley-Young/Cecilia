import { type Logger, serviceToken } from '@fraqjs/kernel';

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Window and page color scheme: follow OS, force light, or force dark. */
export type ColorMode = 'system' | 'light' | 'dark';

/** Proxy routing strategy shared by updates, Sign API requests, and GitHub link previews. */
export type ProxyMode = 'system' | 'direct' | 'custom';

/** Where the account core runs: colocated local process or a remote HTTP/2 daemon. */
export type BackendMode = 'local' | 'remote';

const allowedProxyProtocols = new Set(['http:', 'https:', 'socks4:', 'socks5:']);
const allowedRemoteProtocols = new Set(['http:', 'https:']);

function isColorMode(value: unknown): value is ColorMode {
  return value === 'system' || value === 'light' || value === 'dark';
}

function isProxyMode(value: unknown): value is ProxyMode {
  return value === 'system' || value === 'direct' || value === 'custom';
}

function isBackendMode(value: unknown): value is BackendMode {
  return value === 'local' || value === 'remote';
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
  /** macOS: whether the menu bar icon is shown. */
  showTrayIcon: boolean;
  /** Windows / Linux: whether closing the main window hides it to the system tray instead of quitting. */
  closeToTray: boolean;
  /** Whether to check for Velopack updates automatically in the background. */
  autoCheckUpdates: boolean;
  /** Whether to include GitHub prereleases when checking for updates. */
  allowPrerelease: boolean;
  /** Global proxy mode used by updates, Sign API requests, and GitHub previews. */
  proxyMode: ProxyMode;
  /** Custom proxy URL used when `proxyMode` is `'custom'`. */
  proxyUrl: string;
  /** Whether the user's `data/custom.css` override is enabled. */
  customCssEnabled: boolean;
  /** Saved account backend mode (`local` colocated process or `remote` HTTP/2 daemon). */
  backendMode: BackendMode;
  /** Saved remote daemon URL used when `backendMode` is `'remote'`. */
  remoteUrl: string;
  /** Whether to accept self-signed TLS certificates for the remote daemon. */
  remoteInsecure: boolean;
}

const defaultPrefs: ShellPrefs = {
  colorMode: 'system',
  showTrayIcon: true,
  closeToTray: true,
  autoCheckUpdates: true,
  allowPrerelease: false,
  proxyMode: 'system',
  proxyUrl: '',
  customCssEnabled: false,
  backendMode: 'local',
  remoteUrl: '',
  remoteInsecure: false,
};

function parsePrefs(raw: unknown, defaults: ShellPrefs): ShellPrefs {
  if (!raw || typeof raw !== 'object') return { ...defaults };
  const record = raw as Record<string, unknown>;
  const normalizedProxy = typeof record.proxyUrl === 'string' ? normalizeProxyUrl(record.proxyUrl) : null;
  const rawMode = isProxyMode(record.proxyMode) ? record.proxyMode : defaults.proxyMode;
  const normalizedRemote = typeof record.remoteUrl === 'string' ? normalizeRemoteUrl(record.remoteUrl) : null;
  const rawBackendMode = isBackendMode(record.backendMode) ? record.backendMode : defaults.backendMode;
  return {
    colorMode: isColorMode(record.colorMode) ? record.colorMode : defaults.colorMode,
    showTrayIcon: typeof record.showTrayIcon === 'boolean' ? record.showTrayIcon : defaults.showTrayIcon,
    closeToTray: typeof record.closeToTray === 'boolean' ? record.closeToTray : defaults.closeToTray,
    autoCheckUpdates:
      typeof record.autoCheckUpdates === 'boolean' ? record.autoCheckUpdates : defaults.autoCheckUpdates,
    allowPrerelease: typeof record.allowPrerelease === 'boolean' ? record.allowPrerelease : defaults.allowPrerelease,
    proxyMode: rawMode === 'custom' && !normalizedProxy ? 'system' : rawMode,
    proxyUrl: normalizedProxy ?? '',
    customCssEnabled:
      typeof record.customCssEnabled === 'boolean' ? record.customCssEnabled : defaults.customCssEnabled,
    backendMode: rawBackendMode === 'remote' && !normalizedRemote ? 'local' : rawBackendMode,
    remoteUrl: normalizedRemote ?? '',
    remoteInsecure: typeof record.remoteInsecure === 'boolean' ? record.remoteInsecure : defaults.remoteInsecure,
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
  private pendingWrite: Promise<void> = Promise.resolve();

  constructor(file: string, initial: ShellPrefs, logger: Logger) {
    this.file = file;
    this.current = initial;
    this.logger = logger;
  }

  static async create(options: ShellPrefsOptions, logger: Logger): Promise<ShellPrefsStore> {
    const defaults: ShellPrefs = {
      ...defaultPrefs,
      allowPrerelease: options.defaultAllowPrerelease ?? defaultPrefs.allowPrerelease,
    };
    const initial = await loadPrefs(options.file, defaults, logger);
    return new ShellPrefsStore(options.file, initial, logger);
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
      patch.proxyUrl !== undefined ? (normalizeProxyUrl(patch.proxyUrl) ?? '') : this.current.proxyUrl;
    const requestedMode = patch.proxyMode ?? this.current.proxyMode;
    const nextProxyMode = requestedMode === 'custom' && !nextProxyUrl ? this.current.proxyMode : requestedMode;
    const nextRemoteUrl =
      patch.remoteUrl !== undefined ? (normalizeRemoteUrl(patch.remoteUrl) ?? '') : this.current.remoteUrl;
    const requestedBackend = patch.backendMode ?? this.current.backendMode;
    const nextBackendMode = requestedBackend === 'remote' && !nextRemoteUrl ? 'local' : requestedBackend;
    const next: ShellPrefs = {
      colorMode: patch.colorMode ?? this.current.colorMode,
      showTrayIcon: patch.showTrayIcon ?? this.current.showTrayIcon,
      closeToTray: patch.closeToTray ?? this.current.closeToTray,
      autoCheckUpdates: patch.autoCheckUpdates ?? this.current.autoCheckUpdates,
      allowPrerelease: patch.allowPrerelease ?? this.current.allowPrerelease,
      proxyMode: nextProxyMode,
      proxyUrl: nextProxyUrl,
      customCssEnabled: patch.customCssEnabled ?? this.current.customCssEnabled,
      backendMode: nextBackendMode,
      remoteUrl: nextRemoteUrl,
      remoteInsecure: patch.remoteInsecure ?? this.current.remoteInsecure,
    };
    if (
      next.colorMode === this.current.colorMode &&
      next.showTrayIcon === this.current.showTrayIcon &&
      next.closeToTray === this.current.closeToTray &&
      next.autoCheckUpdates === this.current.autoCheckUpdates &&
      next.allowPrerelease === this.current.allowPrerelease &&
      next.proxyMode === this.current.proxyMode &&
      next.proxyUrl === this.current.proxyUrl &&
      next.customCssEnabled === this.current.customCssEnabled &&
      next.backendMode === this.current.backendMode &&
      next.remoteUrl === this.current.remoteUrl &&
      next.remoteInsecure === this.current.remoteInsecure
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
