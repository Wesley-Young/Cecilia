import { type Logger, serviceToken } from '@fraqjs/kernel';

import { definePlugin } from '#main/context.ts';

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Window and page color scheme: follow OS, force light, or force dark. */
export type ColorMode = 'system' | 'light' | 'dark';

function isColorMode(value: unknown): value is ColorMode {
  return value === 'system' || value === 'light' || value === 'dark';
}

/** Shell-level preferences that the main process needs before or without a window. */
export interface ShellPrefs {
  /** Window and page color scheme: follow OS, force light, or force dark. */
  colorMode: ColorMode;
  /** macOS: whether the menu bar icon is shown. */
  showTrayIcon: boolean;
  /** Windows / Linux: whether closing the main window hides it to the system tray instead of quitting. */
  closeToTray: boolean;
}

const defaultPrefs: ShellPrefs = {
  colorMode: 'system',
  showTrayIcon: true,
  closeToTray: true,
};

function parsePrefs(raw: unknown): ShellPrefs {
  if (!raw || typeof raw !== 'object') return { ...defaultPrefs };
  const record = raw as Record<string, unknown>;
  return {
    colorMode: isColorMode(record.colorMode) ? record.colorMode : defaultPrefs.colorMode,
    showTrayIcon: typeof record.showTrayIcon === 'boolean' ? record.showTrayIcon : defaultPrefs.showTrayIcon,
    closeToTray: typeof record.closeToTray === 'boolean' ? record.closeToTray : defaultPrefs.closeToTray,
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
    const next: ShellPrefs = {
      colorMode: patch.colorMode ?? this.current.colorMode,
      showTrayIcon: patch.showTrayIcon ?? this.current.showTrayIcon,
      closeToTray: patch.closeToTray ?? this.current.closeToTray,
    };
    if (
      next.colorMode === this.current.colorMode &&
      next.showTrayIcon === this.current.showTrayIcon &&
      next.closeToTray === this.current.closeToTray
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

async function loadPrefs(file: string, logger: Logger): Promise<ShellPrefs> {
  try {
    const text = await readFile(file, 'utf8');
    return parsePrefs(JSON.parse(text));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('Failed to read shell preferences; using defaults', error);
    }
    return { ...defaultPrefs };
  }
}

export const ShellPrefsPlugin = definePlugin({
  name: 'prefs',
  provides: [ShellPrefsStore],
  async apply(ctx, options: { file: string }) {
    const initial = await loadPrefs(options.file, ctx.logger);
    ctx.provide(ShellPrefsStore, new ShellPrefsStore(options.file, initial, ctx.logger));
  },
});
