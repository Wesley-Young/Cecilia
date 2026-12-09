import { serviceToken } from '@fraqjs/kernel';
import { app, BrowserWindow, dialog, nativeTheme, shell, systemPreferences } from 'electron';

import type { Peer } from '#core/model/peer.ts';
import type { AccountBackend } from '#main/plugins/accounts/service.ts';
import type { CustomCssService } from '#main/plugins/custom-css/service.ts';
import type { ColorMode, ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import type { SystemAccentState, WindowState } from '#main/shell-rpc.ts';
import windowIcon from '../../../../build/icon.png?asset';

import { join } from 'node:path';

function openExternal(url: string) {
  if (/^https?:\/\//.test(url)) void shell.openExternal(url);
}

/** Reads the OS accent color as `#rrggbb`; `null` where the platform has none or reports something unusable. */
function readSystemAccent(): string | null {
  try {
    const raw = systemPreferences.getAccentColor();
    if (typeof raw !== 'string') return null;
    const hex = raw.replace(/^#/, '');
    return /^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex) ? `#${hex.slice(0, 6).toLowerCase()}` : null;
  } catch {
    return null;
  }
}

function windowBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? '#18181b' : '#f5f5f5';
}

/** The main window. There is at most one; it is created on demand and kept hidden or recreated as needed. */
export class WindowService {
  static readonly token = serviceToken<WindowService>('cecilia/WindowService');
  private readonly origin: string;
  private readonly accounts: AccountBackend;
  private readonly prefs: ShellPrefsStore;
  private readonly customCss: CustomCssService;
  private window: BrowserWindow | undefined;
  /** The conversation currently open in the window, kept so closing on macOS can remember it. */
  private activeChat: Peer | null = null;
  /** The conversation open when the previous window closed on macOS; cleared once the new window takes over. */
  private restoredChat: Peer | null = null;
  private readonly stateListeners = new Set<(state: WindowState | null) => void>();
  private lastMaximized = false;
  private quitting = false;
  private lastActiveProfileId: string | null = null;
  private offPrefs: (() => void) | undefined;
  private offAccounts: (() => void) | undefined;
  private offCustomCss: (() => void) | undefined;
  private insertedCssKey: string | undefined;
  private insertedCssText = '';
  private cssGeneration = 0;
  private cssSync: Promise<void> = Promise.resolve();
  private readonly accentListeners = new Set<(state: SystemAccentState | null) => void>();
  private systemAccent: string | null = null;
  private macAccentSubscription: number | undefined;
  private readonly onSystemAccentChanged = () => this.syncSystemAccent();
  private readonly onNativeThemeUpdated = () => {
    this.syncBackgroundColor();
    this.syncSystemAccent();
  };

  constructor(origin: string, accounts: AccountBackend, prefs: ShellPrefsStore, customCss: CustomCssService) {
    this.origin = origin;
    this.accounts = accounts;
    this.prefs = prefs;
    this.customCss = customCss;
  }

  /** Applies the saved color scheme, tracks future changes, and opens the main window. */
  start() {
    this.lastActiveProfileId = this.accounts.getAccountsState().activeId;
    this.offAccounts = this.accounts.onAccountsChange((state) => {
      if (!state || state.activeId === this.lastActiveProfileId) return;
      this.lastActiveProfileId = state.activeId;
      this.activeChat = null;
      this.restoredChat = null;
    });
    this.applyColorMode(this.prefs.get().colorMode);
    this.offPrefs = this.prefs.onChange((prefs) => this.applyColorMode(prefs.colorMode));
    this.offCustomCss = this.customCss.onStateChange((state) => {
      if (state) this.syncCustomCss();
    });
    nativeTheme.on('updated', this.onNativeThemeUpdated);
    this.systemAccent = readSystemAccent();
    if (process.platform === 'darwin') {
      this.macAccentSubscription = systemPreferences.subscribeNotification(
        'AppleColorPreferencesChangedNotification',
        this.onSystemAccentChanged,
      );
    } else {
      systemPreferences.on('accent-color-changed', this.onSystemAccentChanged);
    }
    this.show();
  }

  private applyColorMode(mode: ColorMode) {
    if (nativeTheme.themeSource !== mode) nativeTheme.themeSource = mode;
    this.syncBackgroundColor();
  }

  private syncBackgroundColor() {
    this.window?.setBackgroundColor(windowBackgroundColor());
  }

  private resetInsertedCss() {
    this.cssGeneration += 1;
    this.insertedCssKey = undefined;
    this.insertedCssText = '';
  }

  private syncCustomCss() {
    const win = this.window;
    if (!win || win.isDestroyed()) return;
    const target = this.customCss.getActiveCss();
    const generation = this.cssGeneration;
    this.cssSync = this.cssSync.then(async () => {
      if (generation !== this.cssGeneration || this.window !== win || win.isDestroyed()) return;
      if (target === this.insertedCssText) return;
      const previousKey = this.insertedCssKey;
      let nextKey: string | undefined;
      if (target.trim() !== '') {
        try {
          nextKey = await win.webContents.insertCSS(target, { cssOrigin: 'author' });
        } catch {
          return;
        }
      }
      if (previousKey !== undefined) {
        await win.webContents.removeInsertedCSS(previousKey).catch(() => {});
      }
      if (generation !== this.cssGeneration || this.window !== win || win.isDestroyed()) {
        if (nextKey !== undefined && !win.isDestroyed()) {
          await win.webContents.removeInsertedCSS(nextKey).catch(() => {});
        }
        return;
      }
      this.insertedCssKey = nextKey;
      this.insertedCssText = target;
    });
  }

  /** Lets the window close cleanly during application shutdown instead of hiding to the tray. */
  markQuitting() {
    this.quitting = true;
  }

  /** The conversation to reopen on macOS after the window was closed; null on cold start or other platforms. */
  getRestoredChat(): Peer | null {
    return process.platform === 'darwin' ? this.restoredChat : null;
  }

  /** Tracks the conversation open in the current window so closing it on macOS can remember it. */
  setActiveChat(peer: Peer | null) {
    if (process.platform !== 'darwin') return;
    this.activeChat = peer;
    this.restoredChat = null;
  }

  getState(): WindowState {
    return { maximized: this.computeMaximized() };
  }

  onStateChange(listener: (state: WindowState | null) => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  getSystemAccent(): SystemAccentState {
    return { color: this.systemAccent };
  }

  onSystemAccentChange(listener: (state: SystemAccentState | null) => void): () => void {
    this.accentListeners.add(listener);
    return () => {
      this.accentListeners.delete(listener);
    };
  }

  private syncSystemAccent() {
    const next = readSystemAccent();
    if (next === this.systemAccent) return;
    this.systemAccent = next;
    for (const listener of this.accentListeners) listener({ color: next });
  }

  /** Opens the native file picker attached to the main window; returns selected local paths (main-process only). */
  async openFileDialog(options?: { title?: string; multiple?: boolean }): Promise<string[]> {
    const properties: ('openFile' | 'multiSelections')[] =
      options?.multiple === false ? ['openFile'] : ['openFile', 'multiSelections'];
    const dialogOptions = {
      title: options?.title ?? '选择文件',
      properties,
    };
    const result =
      this.window && !this.window.isDestroyed()
        ? await dialog.showOpenDialog(this.window, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
    return result.canceled ? [] : result.filePaths;
  }

  minimize() {
    this.window?.minimize();
  }

  toggleMaximize() {
    if (!this.window) return;
    if (this.window.isFullScreen()) {
      this.window.setFullScreen(false);
    } else if (this.window.isMaximized()) {
      this.window.unmaximize();
    } else {
      this.window.maximize();
    }
  }

  close() {
    this.window?.close();
  }

  private computeMaximized(): boolean {
    return Boolean(this.window && (this.window.isMaximized() || this.window.isFullScreen()));
  }

  private syncState() {
    const maximized = this.computeMaximized();
    if (maximized === this.lastMaximized) return;
    this.lastMaximized = maximized;
    for (const listener of this.stateListeners) listener({ maximized });
  }

  /** Bring the main window forward, creating or unhiding it when needed. */
  show() {
    if (!this.window) {
      this.window = this.create();
      this.window.once('closed', () => {
        this.window = undefined;
        this.resetInsertedCss();
        this.syncState();
        if (process.platform === 'darwin') {
          if (this.restoredChat === null) this.restoredChat = this.activeChat;
          this.activeChat = null;
        }
      });
      return;
    }
    if (this.window.isMinimized()) this.window.restore();
    if (!this.window.isVisible()) this.window.show();
    if (process.platform === 'darwin') app.focus({ steal: true });
    this.window.focus();
  }

  /** Hides the window when it is active on screen; otherwise brings it forward. */
  toggle() {
    if (this.window?.isVisible() && !this.window.isMinimized() && this.window.isFocused()) {
      this.window.hide();
      return;
    }
    this.show();
  }

  private create() {
    const mac = process.platform === 'darwin';
    const window = new BrowserWindow({
      width: 1080,
      height: 720,
      minWidth: 760,
      minHeight: 520,
      show: false,
      title: app.name,
      backgroundColor: windowBackgroundColor(),
      ...(mac
        ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 18 } }
        : { frame: false, autoHideMenuBar: true, icon: windowIcon }),
      webPreferences: {
        preload: join(import.meta.dirname, '../preload/index.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    if (!mac) {
      window.setMenuBarVisibility(false);
      window.on('close', (event) => {
        if (this.quitting || !this.prefs.get().closeToTray) return;
        event.preventDefault();
        if (window.isFullScreen()) {
          window.once('leave-full-screen', () => window.hide());
          window.setFullScreen(false);
        } else {
          window.hide();
        }
      });
    }

    this.lastMaximized = false;
    const onStateChange = () => this.syncState();
    window.on('maximize', onStateChange);
    window.on('unmaximize', onStateChange);
    window.on('enter-full-screen', onStateChange);
    window.on('leave-full-screen', onStateChange);
    window.on('resize', onStateChange);

    window.on('page-title-updated', (event) => event.preventDefault());
    // Only app:// pages load inside the window; http(s) links open in the system browser.
    window.webContents.setWindowOpenHandler(({ url }) => {
      openExternal(url);
      return { action: 'deny' };
    });
    window.webContents.on('will-navigate', (event, url) => {
      if (url.startsWith(`${this.origin}/`)) return;
      event.preventDefault();
      openExternal(url);
    });
    // Intercept escape-hatch shortcuts in the main process so broken CSS (`pointer-events: none`, drag regions, etc.) cannot trap the user.
    window.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.isAutoRepeat) return;
      if (
        input.key === 'Escape' &&
        !input.control &&
        !input.meta &&
        !input.alt &&
        !input.shift &&
        this.customCss.hasPending()
      ) {
        event.preventDefault();
        this.customCss.revert('escape');
        return;
      }
      const emergencyModifiers = mac
        ? input.meta && input.alt && input.shift && !input.control
        : input.control && input.alt && input.shift && !input.meta;
      if (emergencyModifiers && input.code === 'Digit0' && this.customCss.isActive()) {
        event.preventDefault();
        void this.customCss.disable(true);
      }
    });
    // Re-inject custom CSS on every fresh document load before ready-to-show.
    window.webContents.on('dom-ready', () => {
      this.resetInsertedCss();
      this.syncCustomCss();
    });
    // Every load (including a reload) starts a fresh page that needs its own port.
    window.webContents.on('did-finish-load', () => this.accounts.connect(window.webContents));

    window.once('ready-to-show', () => window.show());
    void window.loadURL(`${this.origin}/`);
    return window;
  }

  dispose() {
    this.quitting = true;
    this.offPrefs?.();
    this.offPrefs = undefined;
    this.offAccounts?.();
    this.offAccounts = undefined;
    this.offCustomCss?.();
    this.offCustomCss = undefined;
    this.resetInsertedCss();
    nativeTheme.off('updated', this.onNativeThemeUpdated);
    if (this.macAccentSubscription !== undefined) {
      systemPreferences.unsubscribeNotification(this.macAccentSubscription);
      this.macAccentSubscription = undefined;
    }
    systemPreferences.off('accent-color-changed', this.onSystemAccentChanged);
    for (const listener of this.stateListeners) listener(null);
    this.stateListeners.clear();
    for (const listener of this.accentListeners) listener(null);
    this.accentListeners.clear();
    this.window?.destroy();
  }
}
