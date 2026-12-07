import { type Logger, serviceToken } from '@fraqjs/kernel';
import { shell } from 'electron';

import { definePlugin } from '#main/context.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Upper bound on custom CSS size (256 KiB). */
export const maxCustomCssLength = 256 * 1024;

/** How long an unconfirmed CSS change stays active before rolling back automatically. */
export const customCssConfirmTimeoutMs = 10_000;

export type CustomCssNoticeKind = 'auto-reverted' | 'reverted-externally' | 'disabled-externally';

export interface CustomCssNotice {
  id: number;
  kind: CustomCssNoticeKind;
}

export interface CustomCssState {
  /** Active CSS content (reflects the unconfirmed preview while confirmation is pending). */
  css: string;
  /** Whether custom CSS is currently active and injected into the window. */
  enabled: boolean;
  /** Whether `--no-custom-css` skipped injecting an enabled stylesheet for this session. */
  bypassed: boolean;
  /** Epoch ms when an unconfirmed change will automatically revert, or `null` when settled. */
  pendingRevertAt: number | null;
  /** One-shot notice emitted when the main process automatically reverts or externally disables CSS. */
  notice: CustomCssNotice | null;
}

interface PendingPreview {
  css: string;
  enabled: boolean;
  revertAt: number;
}

function normalizeCss(raw: string): string {
  return raw.replace(/\r\n?/g, '\n');
}

async function readCssFile(file: string, logger: Logger): Promise<string> {
  try {
    const content = await readFile(file, 'utf8');
    if (content.length > maxCustomCssLength) {
      logger.warn(`Custom CSS exceeds ${maxCustomCssLength} characters; ignoring file`);
      return '';
    }
    return normalizeCss(content);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('Failed to read custom CSS file; starting empty', error);
    }
    return '';
  }
}

/**
 * Owns the user's `data/custom.css` override and its safety lifecycle:
 * unconfirmed edits are previewed in memory with a main-process auto-revert timer and only written to disk once
 * confirmed, while disabling or recovery hooks (tray menu, emergency shortcut, `--no-custom-css`) act outside the DOM.
 */
export class CustomCssService {
  static readonly token = serviceToken<CustomCssService>('cecilia/CustomCssService');
  private readonly file: string;
  private readonly prefs: ShellPrefsStore;
  private readonly logger: Logger;
  private committedCss: string;
  private committedEnabled: boolean;
  private bypassed: boolean;
  private pending: PendingPreview | null = null;
  private revertTimer: ReturnType<typeof setTimeout> | undefined;
  private notice: CustomCssNotice | null = null;
  private nextNoticeId = 1;
  private readonly listeners = new Set<(state: CustomCssState | null) => void>();
  private pendingWrite: Promise<void> = Promise.resolve();

  constructor(file: string, initialCss: string, noCustomCss: boolean, prefs: ShellPrefsStore, logger: Logger) {
    this.file = file;
    this.prefs = prefs;
    this.logger = logger;
    this.committedCss = initialCss;
    this.committedEnabled = prefs.get().customCssEnabled;
    this.bypassed = noCustomCss && this.committedEnabled && initialCss.trim() !== '';
  }

  getState(): CustomCssState {
    if (this.pending) {
      return {
        css: this.pending.css,
        enabled: this.pending.enabled,
        bypassed: false,
        pendingRevertAt: this.pending.revertAt,
        notice: this.notice,
      };
    }
    return {
      css: this.committedCss,
      enabled: this.committedEnabled && !this.bypassed,
      bypassed: this.bypassed,
      pendingRevertAt: null,
      notice: this.notice,
    };
  }

  /** CSS text that should currently be injected into the main window (empty when disabled or bypassed). */
  getActiveCss(): string {
    const state = this.getState();
    return state.enabled ? state.css : '';
  }

  /** Whether an unconfirmed preview is currently waiting for user confirmation. */
  hasPending(): boolean {
    return this.pending !== null;
  }

  /** Whether any non-empty custom CSS is currently injected. */
  isActive(): boolean {
    return this.getActiveCss().trim() !== '';
  }

  onStateChange(listener: (state: CustomCssState | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Previews new CSS with an auto-revert timer, or clears immediately when empty. */
  async apply(rawCss: string): Promise<CustomCssState> {
    const css = normalizeCss(rawCss);
    if (css.trim() === '') {
      this.clearPending();
      this.bypassed = false;
      this.notice = null;
      this.committedCss = '';
      this.committedEnabled = false;
      this.emit();
      await this.persistCss('');
      await this.prefs.update({ customCssEnabled: false });
      return this.getState();
    }

    if (!this.pending && css === this.committedCss && this.committedEnabled && !this.bypassed) {
      return this.getState();
    }

    this.startPending(css, true);
    return this.getState();
  }

  /** Toggles custom CSS on (with confirmation when non-empty) or off immediately. */
  async setEnabled(enabled: boolean): Promise<CustomCssState> {
    if (!enabled) return this.disable(false);
    if (this.committedCss.trim() === '') {
      this.clearPending();
      this.bypassed = false;
      this.notice = null;
      this.committedEnabled = true;
      this.emit();
      await this.prefs.update({ customCssEnabled: true });
      return this.getState();
    }
    if (!this.pending && this.committedEnabled && !this.bypassed) {
      return this.getState();
    }
    this.startPending(this.committedCss, true);
    return this.getState();
  }

  /** Commits the pending preview to `data/custom.css` and shell preferences. */
  async confirm(): Promise<CustomCssState> {
    if (!this.pending) return this.getState();
    const { css, enabled } = this.pending;
    this.clearPending();
    this.bypassed = false;
    this.notice = null;
    this.committedCss = css;
    this.committedEnabled = enabled;
    this.emit();
    await this.persistCss(css);
    await this.prefs.update({ customCssEnabled: enabled });
    return this.getState();
  }

  /** Discards an unconfirmed preview and restores the last committed CSS state. */
  revert(reason: 'manual' | 'auto' | 'escape' = 'manual'): CustomCssState {
    if (!this.pending) return this.getState();
    this.clearPending();
    if (reason === 'auto') {
      this.notice = { id: this.nextNoticeId++, kind: 'auto-reverted' };
    } else if (reason === 'escape') {
      this.notice = { id: this.nextNoticeId++, kind: 'reverted-externally' };
    } else {
      this.notice = null;
    }
    this.emit();
    return this.getState();
  }

  /** Immediately disables custom CSS without erasing saved code (used by switch, tray menu, and shortcut). */
  async disable(external = false): Promise<CustomCssState> {
    const hadActive = this.pending !== null || this.committedEnabled || this.bypassed;
    this.clearPending();
    this.bypassed = false;
    this.committedEnabled = false;
    this.notice = external && hadActive ? { id: this.nextNoticeId++, kind: 'disabled-externally' } : null;
    this.emit();
    await this.prefs.update({ customCssEnabled: false });
    return this.getState();
  }

  /** Reveals `data/custom.css` in the system file manager, creating it if it does not exist yet. */
  async revealFile(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    try {
      await writeFile(this.file, this.committedCss, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    shell.showItemInFolder(this.file);
  }

  private startPending(css: string, enabled: boolean) {
    this.clearPending();
    this.notice = null;
    const revertAt = Date.now() + customCssConfirmTimeoutMs;
    this.pending = { css, enabled, revertAt };
    this.revertTimer = setTimeout(() => {
      this.revert('auto');
    }, customCssConfirmTimeoutMs);
    this.emit();
  }

  private clearPending() {
    if (this.revertTimer !== undefined) {
      clearTimeout(this.revertTimer);
      this.revertTimer = undefined;
    }
    this.pending = null;
  }

  private emit() {
    const state = this.getState();
    for (const listener of this.listeners) listener(state);
  }

  private async persistCss(css: string): Promise<void> {
    this.pendingWrite = this.pendingWrite.then(async () => {
      try {
        await mkdir(dirname(this.file), { recursive: true });
        await writeFile(this.file, css, 'utf8');
      } catch (error) {
        this.logger.warn('Failed to save custom CSS file', error);
      }
    });
    await this.pendingWrite;
  }

  dispose() {
    this.clearPending();
    for (const listener of this.listeners) listener(null);
    this.listeners.clear();
  }
}

export const CustomCssPlugin = definePlugin({
  name: 'custom-css',
  inject: { prefs: ShellPrefsStore },
  provides: [CustomCssService],
  async apply(ctx, options: { file: string; noCustomCss: boolean }) {
    const initialCss = await readCssFile(options.file, ctx.logger);
    ctx.provide(
      CustomCssService,
      new CustomCssService(options.file, initialCss, options.noCustomCss, ctx.prefs, ctx.logger),
    );
  },
});
