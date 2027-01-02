import { type NotificationScene, type Peer, samePeer } from '@acidify/cecilia-core/model/peer';
import { serviceToken } from '@fraqjs/kernel';
import { app, BrowserWindow, dialog, nativeImage, nativeTheme, session, shell } from 'electron';

import type { AccountBackend } from '#main/plugins/accounts/service.ts';
import type { AppearanceService } from '#main/plugins/appearance/service.ts';
import type { CustomCssService } from '#main/plugins/custom-css/service.ts';
import type { ExtensionHostService } from '#main/plugins/extensions/service.ts';
import type { ColorMode, ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import type { WindowEditAction, WindowState } from '#main/shell-rpc.ts';
import windowIcon from '../../../../build/icon.png?asset';

import { join } from 'node:path';

function openExternal(url: string) {
  if (/^https?:\/\//.test(url)) void shell.openExternal(url);
}

/** The main window. There is at most one; it is created on demand and kept hidden or recreated as needed. */
export class WindowService {
  static readonly token = serviceToken<WindowService>('cecilia/WindowService');
  private readonly origin: string;
  private readonly accounts: AccountBackend;
  private readonly prefs: ShellPrefsStore;
  private readonly customCss: CustomCssService;
  private readonly appearance: AppearanceService;
  private readonly extensions: ExtensionHostService;
  private window: BrowserWindow | undefined;
  /** The conversation currently selected in the window, kept so closing on macOS can remember it. */
  private activeChat: Peer | null = null;
  /** The conversation open when the previous window closed on macOS; cleared once the new window takes over. */
  private restoredChat: Peer | null = null;
  /** The conversation currently visible on screen (only when the Chats tab is active), used to suppress alerts. */
  private viewingChat: Peer | null = null;
  /** The contact notification pane currently visible on screen (only when Contacts -> Notifications is active). */
  private viewingNotifications: NotificationScene | null = null;
  /** Whether the standalone QQ Mail conversation pane is currently visible on screen. */
  private viewingMail = false;
  /** Conversation requested by clicking an OS notification while no renderer listener was attached yet. */
  private pendingOpenChat: Peer | null = null;
  /** Notification scene requested by clicking an OS request notification before any renderer listener attached. */
  private pendingOpenNotifications: NotificationScene | null = null;
  /** QQ Mail navigation requested by clicking an OS mail notification before any renderer listener attached. */
  private pendingOpenMail = false;
  private readonly stateListeners = new Set<(state: WindowState | null) => void>();
  private readonly openChatListeners = new Set<(peer: Peer | null) => void>();
  private readonly openNotificationsListeners = new Set<(scene: NotificationScene | null) => void>();
  private readonly openMailListeners = new Set<(open: boolean | null) => void>();
  private readonly focusChatListeners = new Set<(peer: Peer) => void>();
  private readonly focusNotificationsListeners = new Set<(scene: NotificationScene) => void>();
  private readonly focusMailListeners = new Set<() => void>();
  private lastMaximized = false;
  private quitting = false;
  private lastActiveProfileId: string | null = null;
  private offPrefs: (() => void) | undefined;
  private offAccounts: (() => void) | undefined;
  private offCustomCss: (() => void) | undefined;
  private offExtensionCss: (() => void) | undefined;
  private offExtensionFocus: (() => void) | undefined;
  private offAppearance: (() => void) | undefined;
  private insertedCssKey: string | undefined;
  private insertedCssText = '';
  private insertedExtCssKey: string | undefined;
  private insertedExtCssText = '';
  private cssGeneration = 0;
  private cssSync = Promise.resolve();
  private readonly onNativeThemeUpdated = () => {
    this.syncBackgroundColor();
    this.appearance.syncSystemAccent();
  };

  constructor(
    origin: string,
    accounts: AccountBackend,
    prefs: ShellPrefsStore,
    customCss: CustomCssService,
    appearance: AppearanceService,
    extensions: ExtensionHostService,
  ) {
    this.origin = origin;
    this.accounts = accounts;
    this.prefs = prefs;
    this.customCss = customCss;
    this.appearance = appearance;
    this.extensions = extensions;
  }

  /** Applies the saved color scheme, tracks future changes, and opens the main window. */
  start() {
    this.installPermissionHandlers();
    this.lastActiveProfileId = this.accounts.getAccountsState().activeId;
    this.offAccounts = this.accounts.onAccountsChange((state) => {
      if (!state || state.activeId === this.lastActiveProfileId) return;
      this.lastActiveProfileId = state.activeId;
      this.activeChat = null;
      this.restoredChat = null;
      this.viewingChat = null;
      this.viewingNotifications = null;
      this.viewingMail = false;
      this.pendingOpenChat = null;
      this.pendingOpenNotifications = null;
      this.pendingOpenMail = false;
    });
    this.applyColorMode(this.prefs.get().colorMode);
    this.offPrefs = this.prefs.onChange((prefs) => {
      this.applyColorMode(prefs.colorMode);
      this.window?.webContents.setZoomFactor(prefs.zoom / 100);
    });
    this.offCustomCss = this.customCss.onStateChange((state) => {
      if (state) this.syncCustomCss();
    });
    this.offExtensionCss = this.extensions.onExtensionCssChange(() => this.syncExtensionCss());
    this.offExtensionFocus = this.extensions.onWindowFocusRequest(() => this.show());
    this.offAppearance = this.appearance.onChange(() => this.syncBackgroundColor());
    nativeTheme.on('updated', this.onNativeThemeUpdated);
    this.show();
  }

  private applyColorMode(mode: ColorMode) {
    if (nativeTheme.themeSource !== mode) nativeTheme.themeSource = mode;
    this.syncBackgroundColor();
  }

  /** Applies the saved zoom to a freshly loaded page. */
  private syncZoom(contents: Electron.WebContents) {
    contents.setZoomFactor(this.prefs.get().zoom / 100);
  }

  private syncBackgroundColor() {
    this.window?.setBackgroundColor(this.windowBackgroundColor());
  }

  private windowBackgroundColor() {
    return this.appearance.windowBackground(nativeTheme.shouldUseDarkColors);
  }

  private resetInsertedCss() {
    this.cssGeneration += 1;
    this.insertedCssKey = undefined;
    this.insertedCssText = '';
    this.insertedExtCssKey = undefined;
    this.insertedExtCssText = '';
  }

  private syncExtensionCss() {
    const win = this.window;
    if (!win || win.isDestroyed()) return;
    const target = this.extensions.getActiveExtensionCss();
    const generation = this.cssGeneration;
    this.cssSync = this.cssSync.then(async () => {
      if (generation !== this.cssGeneration || this.window !== win || win.isDestroyed()) return;
      if (target === this.insertedExtCssText) return;
      const previousKey = this.insertedExtCssKey;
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
      this.insertedExtCssKey = nextKey;
      this.insertedExtCssText = target;
    });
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
    return process.platform === 'darwin' ? (this.pendingOpenChat ?? this.restoredChat) : null;
  }

  /** Tracks the selected and currently visible conversation across platforms. */
  setActiveChat(peer: Peer | null, viewing = true) {
    if (process.platform === 'darwin') {
      this.activeChat = peer;
      this.restoredChat = null;
    }
    this.viewingChat = viewing ? peer : null;
    if (this.viewingChat !== null && this.isFocused()) {
      this.emitFocusChat(this.viewingChat);
    }
  }

  /** Whether the main window is visible, unminimized, and focused. */
  isFocused(): boolean {
    return Boolean(
      this.window &&
        !this.window.isDestroyed() &&
        this.window.isVisible() &&
        !this.window.isMinimized() &&
        this.window.isFocused(),
    );
  }

  /** Whether the user is actively viewing `peer` in a focused main window. */
  isViewingChat(peer: Peer): boolean {
    return this.viewingChat !== null && samePeer(this.viewingChat, peer) && this.isFocused();
  }

  /** Subscribes to the user focusing or switching into a visible conversation. */
  onFocusChat(listener: (peer: Peer) => void): () => void {
    this.focusChatListeners.add(listener);
    return () => {
      this.focusChatListeners.delete(listener);
    };
  }

  /** Streams notification-driven chat navigation requests to the active renderer window. */
  onOpenChat(listener: (peer: Peer | null) => void): () => void {
    this.openChatListeners.add(listener);
    if (this.pendingOpenChat !== null) {
      const target = this.pendingOpenChat;
      this.pendingOpenChat = null;
      queueMicrotask(() => {
        if (this.openChatListeners.has(listener)) listener(target);
      });
    }
    return () => {
      this.openChatListeners.delete(listener);
    };
  }

  /** Tracks which contact notification pane (friend/group) is currently visible in the window. */
  setViewingNotifications(scene: NotificationScene | null) {
    this.viewingNotifications = scene;
    if (scene !== null && this.isFocused()) {
      this.emitFocusNotifications(scene);
    }
  }

  /** Whether the user is actively viewing the regular notifications pane for `scene` in a focused main window. */
  isViewingNotifications(scene: NotificationScene): boolean {
    return this.viewingNotifications === scene && this.isFocused();
  }

  /** Subscribes to the user focusing or switching into a visible contact notifications pane. */
  onFocusNotifications(listener: (scene: NotificationScene) => void): () => void {
    this.focusNotificationsListeners.add(listener);
    return () => {
      this.focusNotificationsListeners.delete(listener);
    };
  }

  /** Streams notification-driven navigation requests to open the friend or group notifications pane. */
  onOpenNotifications(listener: (scene: NotificationScene | null) => void): () => void {
    this.openNotificationsListeners.add(listener);
    if (this.pendingOpenNotifications !== null) {
      const target = this.pendingOpenNotifications;
      this.pendingOpenNotifications = null;
      queueMicrotask(() => {
        if (this.openNotificationsListeners.has(listener)) listener(target);
      });
    }
    return () => {
      this.openNotificationsListeners.delete(listener);
    };
  }

  /** Brings the main window forward and opens the friend or group notifications pane. */
  openNotifications(scene: NotificationScene) {
    this.pendingOpenChat = null;
    this.pendingOpenMail = false;
    if (this.openNotificationsListeners.size > 0) {
      this.pendingOpenNotifications = null;
      this.show();
      for (const listener of this.openNotificationsListeners) listener(scene);
      return;
    }
    this.pendingOpenNotifications = scene;
    this.show();
  }

  /** Tracks whether the standalone QQ Mail pane is currently visible in the window. */
  setViewingMail(viewing: boolean) {
    this.viewingMail = viewing;
    if (viewing && this.isFocused()) {
      this.emitFocusMail();
    }
  }

  /** Whether the user is actively viewing the QQ Mail pane in a focused main window. */
  isViewingMail(): boolean {
    return this.viewingMail && this.isFocused();
  }

  /** Subscribes to the user focusing or switching into the visible QQ Mail pane. */
  onFocusMail(listener: () => void): () => void {
    this.focusMailListeners.add(listener);
    return () => {
      this.focusMailListeners.delete(listener);
    };
  }

  /** Streams notification-driven navigation requests to open the QQ Mail pane. */
  onOpenMail(listener: (open: boolean | null) => void): () => void {
    this.openMailListeners.add(listener);
    if (this.pendingOpenMail) {
      this.pendingOpenMail = false;
      queueMicrotask(() => {
        if (this.openMailListeners.has(listener)) listener(true);
      });
    }
    return () => {
      this.openMailListeners.delete(listener);
    };
  }

  /** Brings the main window forward and navigates to the standalone QQ Mail pane. */
  openMail() {
    this.pendingOpenChat = null;
    this.pendingOpenNotifications = null;
    if (this.openMailListeners.size > 0) {
      this.pendingOpenMail = false;
      this.show();
      for (const listener of this.openMailListeners) listener(true);
      return;
    }
    this.pendingOpenMail = true;
    this.show();
  }

  /** Brings the main window forward and navigates to `peer` (recreating the window if closed on macOS). */
  openChat(peer: Peer) {
    this.pendingOpenNotifications = null;
    this.pendingOpenMail = false;
    if (this.openChatListeners.size > 0) {
      this.pendingOpenChat = null;
      this.show();
      for (const listener of this.openChatListeners) listener(peer);
      return;
    }
    this.pendingOpenChat = peer;
    if (process.platform === 'darwin') this.restoredChat = peer;
    this.show();
  }

  /** Flashes the taskbar button (Windows) or sets the urgency hint (Linux) when a notification arrives unfocused. */
  flashAttention() {
    if (process.platform !== 'win32' && process.platform !== 'linux') return;
    if (!this.window || this.window.isDestroyed() || this.isFocused()) return;
    this.window.flashFrame(true);
  }

  private emitFocusChat(peer: Peer) {
    for (const listener of this.focusChatListeners) listener(peer);
  }

  private emitFocusNotifications(scene: NotificationScene) {
    for (const listener of this.focusNotificationsListeners) listener(scene);
  }

  private emitFocusMail() {
    for (const listener of this.focusMailListeners) listener();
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

  /** Opens the native directory picker attached to the main window; returns the chosen folder path or null. */
  async openDirectoryDialog(options?: { title?: string; defaultPath?: string }): Promise<string | null> {
    const dialogOptions: Electron.OpenDialogOptions = {
      title: options?.title ?? '选择文件夹',
      properties: ['openDirectory', 'showHiddenFiles'],
      ...(options?.defaultPath ? { defaultPath: options.defaultPath } : {}),
    };
    const result =
      this.window && !this.window.isDestroyed()
        ? await dialog.showOpenDialog(this.window, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  }

  /** Opens the native save-file dialog attached to the main window; returns the chosen local path or null. */
  async saveFileDialog(options?: {
    title?: string;
    defaultPath?: string;
    filters?: Electron.FileFilter[];
  }): Promise<string | null> {
    const dialogOptions: Electron.SaveDialogOptions = {
      title: options?.title ?? '保存文件',
      ...(options?.defaultPath ? { defaultPath: options.defaultPath } : {}),
      ...(options?.filters ? { filters: options.filters } : {}),
    };
    const result =
      this.window && !this.window.isDestroyed()
        ? await dialog.showSaveDialog(this.window, dialogOptions)
        : await dialog.showSaveDialog(dialogOptions);
    return result.canceled || !result.filePath ? null : result.filePath;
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

  /** Runs a native Chromium edit command (`cut` / `copy` / `paste`) against the focused renderer selection. */
  edit(action: WindowEditAction) {
    const win = this.window;
    if (!win || win.isDestroyed()) return;
    if (action === 'cut') win.webContents.cut();
    else if (action === 'copy') win.webContents.copy();
    else win.webContents.paste();
  }

  /** Starts a native OS file drag from the main window so the file can be dropped into Explorer/Finder or other apps. */
  startDrag(filePath: string, icon?: Electron.NativeImage) {
    const win = this.window;
    if (!win || win.isDestroyed()) return;
    const resolvedIcon =
      icon && !icon.isEmpty() ? icon : nativeImage.createFromPath(windowIcon).resize({ width: 32, height: 32 });
    win.webContents.startDrag({ file: filePath, icon: resolvedIcon });
  }

  private computeMaximized() {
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
        this.viewingChat = null;
        this.viewingNotifications = null;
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
      backgroundColor: this.windowBackgroundColor(),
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
    window.on('focus', () => {
      if (process.platform === 'win32' || process.platform === 'linux') window.flashFrame(false);
      if (this.viewingChat !== null) this.emitFocusChat(this.viewingChat);
      if (this.viewingNotifications !== null) this.emitFocusNotifications(this.viewingNotifications);
      if (this.viewingMail) this.emitFocusMail();
    });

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
    // Re-inject custom CSS and reapply the zoom on every fresh document load before ready-to-show.
    window.webContents.on('dom-ready', () => {
      this.resetInsertedCss();
      this.syncCustomCss();
      this.syncExtensionCss();
      this.syncZoom(window.webContents);
    });
    // Every load (including a reload) starts a fresh page that needs its own port.
    window.webContents.on('did-finish-load', () => this.accounts.connect(window.webContents));

    window.once('ready-to-show', () => window.show());
    void window.loadURL(`${this.origin}/`);
    return window;
  }

  private isOwnOriginUrl(url: string | undefined) {
    if (!url) return false;
    return url === this.origin || url.startsWith(`${this.origin}/`);
  }

  /** Restricts web permissions on the default session to Cecilia's own origin and audio-only media capture. */
  private installPermissionHandlers() {
    const defaultSession = session.defaultSession;
    defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
      const originAllowed = requestingOrigin
        ? this.isOwnOriginUrl(requestingOrigin)
        : this.isOwnOriginUrl(webContents?.getURL());
      if (!originAllowed) return false;
      if (permission === 'clipboard-sanitized-write' || permission === 'fullscreen') return true;
      if (permission === 'media') {
        return !details.mediaType || details.mediaType === 'audio';
      }
      return false;
    });
    defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const originAllowed = this.isOwnOriginUrl(details.requestingUrl || webContents.getURL());
      if (!originAllowed) {
        callback(false);
        return;
      }
      if (permission === 'clipboard-sanitized-write' || permission === 'fullscreen') {
        callback(true);
        return;
      }
      if (permission === 'media') {
        const mediaTypes = 'mediaTypes' in details && Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
        callback(mediaTypes.length > 0 && mediaTypes.every((type) => type === 'audio'));
        return;
      }
      callback(false);
    });
  }

  dispose() {
    this.quitting = true;
    session.defaultSession.setPermissionCheckHandler(null);
    session.defaultSession.setPermissionRequestHandler(null);
    this.offPrefs?.();
    this.offPrefs = undefined;
    this.offAccounts?.();
    this.offAccounts = undefined;
    this.offCustomCss?.();
    this.offCustomCss = undefined;
    this.offExtensionCss?.();
    this.offExtensionCss = undefined;
    this.offExtensionFocus?.();
    this.offExtensionFocus = undefined;
    this.offAppearance?.();
    this.offAppearance = undefined;
    this.resetInsertedCss();
    nativeTheme.off('updated', this.onNativeThemeUpdated);
    for (const listener of this.stateListeners) listener(null);
    this.stateListeners.clear();
    for (const listener of this.openChatListeners) listener(null);
    this.openChatListeners.clear();
    for (const listener of this.openNotificationsListeners) listener(null);
    this.openNotificationsListeners.clear();
    for (const listener of this.openMailListeners) listener(null);
    this.openMailListeners.clear();
    this.focusChatListeners.clear();
    this.focusNotificationsListeners.clear();
    this.focusMailListeners.clear();
    this.window?.destroy();
  }
}
