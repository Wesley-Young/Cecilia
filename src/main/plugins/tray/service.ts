import { serviceToken } from '@fraqjs/kernel';
import { app, Menu, type MenuItemConstructorOptions, Tray } from 'electron';

import type { AccountStatus } from '#account/control.ts';
import type { AccountBackend } from '#main/plugins/accounts/service.ts';
import type { CustomCssService } from '#main/plugins/custom-css/service.ts';
import type { ExtensionHostService, RegisteredExtensionMenuItem } from '#main/plugins/extensions/service.ts';
import type { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import type { UpdaterService } from '#main/plugins/updater/service.ts';
import type { WindowService } from '#main/plugins/window/service.ts';
import { getTrayIcon, type TrayIconState } from './icons.ts';

function trayExtKey(items: readonly RegisteredExtensionMenuItem[]): string {
  return items
    .map(
      (item) =>
        `${item.key}:${item.type}:${item.label ?? ''}:${item.enabled ?? true}:${item.checked ?? false}:${item.accelerator ?? ''}:${item.submenu ? trayExtKey(item.submenu) : ''}`,
    )
    .join('\0');
}

function toElectronTrayItems(items: readonly RegisteredExtensionMenuItem[]): MenuItemConstructorOptions[] {
  return items.map((item) => {
    if (item.type === 'separator') return { type: 'separator' as const };
    return {
      type: item.type,
      label: item.label ?? '',
      ...(item.enabled !== undefined ? { enabled: item.enabled } : {}),
      ...(item.checked !== undefined ? { checked: item.checked } : {}),
      ...(item.accelerator ? { accelerator: item.accelerator } : {}),
      ...(item.submenu && item.submenu.length > 0 ? { submenu: toElectronTrayItems(item.submenu) } : {}),
      ...(item.click ? { click: item.click } : {}),
    };
  });
}

function iconStateOf(status: AccountStatus): TrayIconState {
  if (status.login === 'online') return status.unread > 0 ? 'unread' : 'normal';
  if (status.login === 'logging-in') return 'normal';
  return 'offline';
}

function macTitleOf(status: AccountStatus): string {
  if (status.login !== 'online' || status.unread <= 0) return '';
  return status.unread > 99 ? '99+' : String(status.unread);
}

function tooltipOf(status: AccountStatus): string {
  switch (status.login) {
    case 'online':
      if (status.unread > 0) return `Cecilia · ${status.unread} 条未读消息`;
      return status.nickname ? `Cecilia · ${status.nickname}` : 'Cecilia';
    case 'logging-in':
      return 'Cecilia · 正在登录…';
    case 'offline':
      return 'Cecilia · 连接已断开';
    case 'logged-out':
      return 'Cecilia · 未登录';
  }
}

function statusHeaderOf(status: AccountStatus): string {
  switch (status.login) {
    case 'online': {
      const identity = status.nickname
        ? status.uin !== undefined
          ? `${status.nickname} (${status.uin})`
          : status.nickname
        : '已在线';
      return status.unread > 0 ? `${identity} · ${status.unread} 条未读` : identity;
    }
    case 'logging-in':
      return '正在登录…';
    case 'offline':
      return '连接已断开';
    case 'logged-out':
      return '未登录';
  }
}

/** Manages the system tray / menu bar icon and macOS Dock unread badge from live account status. */
export class TrayService {
  static readonly token = serviceToken<TrayService>('cecilia/TrayService');
  private readonly window: WindowService;
  private readonly accounts: AccountBackend;
  private readonly prefs: ShellPrefsStore;
  private readonly updater: UpdaterService;
  private readonly customCss: CustomCssService;
  private readonly extensions: ExtensionHostService;
  private tray: Tray | undefined;
  private menu: Menu | undefined;
  private lastIconState: TrayIconState | undefined;
  private lastTitle = '';
  private lastTooltip = '';
  private lastMenuKey = '';
  private offStatus: (() => void) | undefined;
  private offPrefs: (() => void) | undefined;
  private offUpdater: (() => void) | undefined;
  private offCustomCss: (() => void) | undefined;
  private offExtensions: (() => void) | undefined;

  constructor(
    window: WindowService,
    accounts: AccountBackend,
    prefs: ShellPrefsStore,
    updater: UpdaterService,
    customCss: CustomCssService,
    extensions: ExtensionHostService,
  ) {
    this.window = window;
    this.accounts = accounts;
    this.prefs = prefs;
    this.updater = updater;
    this.customCss = customCss;
    this.extensions = extensions;
  }

  start() {
    this.offStatus = this.accounts.onStatusChange(() => this.sync());
    this.offPrefs = this.prefs.onChange(() => this.sync());
    this.offUpdater = this.updater.onStateChange(() => this.sync());
    this.offCustomCss = this.customCss.onStateChange(() => this.sync());
    this.offExtensions = this.extensions.onTrayMenuChange(() => this.sync());
    this.sync();
  }

  private shouldShowTray(): boolean {
    return process.platform === 'darwin' ? this.prefs.get().showTrayIcon : true;
  }

  private sync() {
    const status = this.accounts.getStatus();
    if (process.platform === 'darwin') {
      app.setBadgeCount(status.login === 'online' ? status.unread : 0);
    }

    if (!this.shouldShowTray()) {
      this.destroyTray();
      return;
    }

    const mac = process.platform === 'darwin';
    const iconState = iconStateOf(status);
    if (!this.tray) {
      this.tray = new Tray(getTrayIcon(iconState));
      this.lastIconState = iconState;
      this.lastTitle = '';
      this.lastTooltip = '';
      this.lastMenuKey = '';
      if (mac) {
        // Skip setContextMenu on macOS so left-click summons the window directly; right-click / Ctrl+click still open it.
        this.tray.on('click', (event) => {
          if (event.ctrlKey) {
            if (this.menu) this.tray?.popUpContextMenu(this.menu);
            return;
          }
          this.window.show();
        });
        this.tray.on('right-click', () => {
          if (this.menu) this.tray?.popUpContextMenu(this.menu);
        });
      } else {
        this.tray.on('click', () => this.window.toggle());
      }
    } else if (iconState !== this.lastIconState) {
      this.tray.setImage(getTrayIcon(iconState));
      this.lastIconState = iconState;
    }

    if (mac) {
      const title = macTitleOf(status);
      if (title !== this.lastTitle) {
        if (title) this.tray.setTitle(title, { fontType: 'monospacedDigit' });
        else this.tray.setTitle('');
        this.lastTitle = title;
      }
    }

    const tooltip = tooltipOf(status);
    if (tooltip !== this.lastTooltip) {
      this.tray.setToolTip(tooltip);
      this.lastTooltip = tooltip;
    }

    const header = statusHeaderOf(status);
    const updateState = this.updater.getState();
    const readyVersion = updateState.kind === 'ready' ? updateState.version : '';
    const customCssActive = this.customCss.isActive();
    const extTrayItems = this.extensions.getTrayMenuItems();
    const extTrayKey = trayExtKey(extTrayItems);
    const menuKey = `${header}\0${readyVersion}\0${customCssActive ? '1' : '0'}\0${extTrayKey}`;
    if (menuKey !== this.lastMenuKey) {
      this.lastMenuKey = menuKey;
      this.menu = Menu.buildFromTemplate([
        { label: header, enabled: false },
        { type: 'separator' },
        { label: '打开 Cecilia', click: () => this.window.show() },
        ...(customCssActive ? [{ label: '停用自定义 CSS', click: () => void this.customCss.disable(true) }] : []),
        ...(readyVersion
          ? [{ label: `重启并更新到 v${readyVersion}`, click: () => void this.updater.installAndRestart() }]
          : []),
        ...(extTrayItems.length > 0 ? [{ type: 'separator' as const }, ...toElectronTrayItems(extTrayItems)] : []),
        { type: 'separator' },
        { label: '退出 Cecilia', click: () => app.quit() },
      ]);
      if (!mac) this.tray.setContextMenu(this.menu);
    }
  }

  private destroyTray() {
    if (!this.tray) return;
    this.tray.destroy();
    this.tray = undefined;
    this.menu = undefined;
    this.lastIconState = undefined;
    this.lastTitle = '';
    this.lastTooltip = '';
    this.lastMenuKey = '';
  }

  dispose() {
    this.offStatus?.();
    this.offStatus = undefined;
    this.offPrefs?.();
    this.offPrefs = undefined;
    this.offUpdater?.();
    this.offUpdater = undefined;
    this.offCustomCss?.();
    this.offCustomCss = undefined;
    this.offExtensions?.();
    this.offExtensions = undefined;
    this.destroyTray();
  }
}
