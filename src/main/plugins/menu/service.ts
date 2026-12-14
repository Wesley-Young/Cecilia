import { chordAccelerator, type KeybindingAction, resolveKeybindings } from '@acidify/cecilia-core/model/keybinding';
import { serviceToken } from '@fraqjs/kernel';
import { app, Menu, type MenuItemConstructorOptions, shell } from 'electron';

import type { CustomCssService } from '#main/plugins/custom-css/service.ts';
import type { ExtensionHostService, RegisteredExtensionMenuItem } from '#main/plugins/extensions/service.ts';
import { defaultZoom, type ShellPrefsStore, snapZoom, zoomStep } from '#main/plugins/prefs/service.ts';
import type { UpdaterService } from '#main/plugins/updater/service.ts';

export interface MenuOptions {
  /** Whether the app is running from a packaged bundle rather than a dev checkout. */
  packaged: boolean;
  /** Directory containing main and account process log files. */
  logsDir: string;
  /** GitHub repository URL for external help links. */
  repoUrl: string;
}

/** Installs and maintains the cross-platform application menu without any keyboard shortcut for quitting. */
function extensionMenuKey(items: readonly RegisteredExtensionMenuItem[]): string {
  return items
    .map(
      (item) =>
        `${item.key}:${item.type}:${item.label ?? ''}:${item.enabled ?? true}:${item.checked ?? false}:${item.accelerator ?? ''}:${item.submenu ? extensionMenuKey(item.submenu) : ''}`,
    )
    .join('\0');
}

function toElectronMenuItems(items: readonly RegisteredExtensionMenuItem[]): MenuItemConstructorOptions[] {
  return items.map((item) => {
    if (item.type === 'separator') return { type: 'separator' as const };
    return {
      type: item.type,
      label: item.label ?? '',
      ...(item.enabled !== undefined ? { enabled: item.enabled } : {}),
      ...(item.checked !== undefined ? { checked: item.checked } : {}),
      ...(item.accelerator ? { accelerator: item.accelerator } : {}),
      ...(item.submenu && item.submenu.length > 0 ? { submenu: toElectronMenuItems(item.submenu) } : {}),
      ...(item.click ? { click: item.click } : {}),
    };
  });
}

export class MenuService {
  static readonly token = serviceToken<MenuService>('cecilia/MenuService');
  private readonly options: MenuOptions;
  private readonly updater: UpdaterService;
  private readonly customCss: CustomCssService;
  private readonly prefs: ShellPrefsStore;
  private readonly extensions: ExtensionHostService;
  private lastMenuKey = '';
  private offUpdater: (() => void) | undefined;
  private offCustomCss: (() => void) | undefined;
  private offPrefs: (() => void) | undefined;
  private offExtensions: (() => void) | undefined;

  constructor(
    options: MenuOptions,
    updater: UpdaterService,
    customCss: CustomCssService,
    prefs: ShellPrefsStore,
    extensions: ExtensionHostService,
  ) {
    this.options = options;
    this.updater = updater;
    this.customCss = customCss;
    this.prefs = prefs;
    this.extensions = extensions;
  }

  start() {
    this.offUpdater = this.updater.onStateChange(() => this.sync());
    this.offCustomCss = this.customCss.onStateChange(() => this.sync());
    this.offPrefs = this.prefs.onChange(() => this.sync());
    this.offExtensions = this.extensions.onAppMenuChange(() => this.sync());
    this.sync();
  }

  private sync() {
    const updateState = this.updater.getState();
    const readyVersion = updateState.kind === 'ready' ? updateState.version : '';
    const customCssActive = this.customCss.isActive();
    const mac = process.platform === 'darwin';
    const bindings = resolveKeybindings(this.prefs.get().keybindings, mac);
    const zoomActions = ['view.zoomReset', 'view.zoomIn', 'view.zoomOut'] as const;
    const zoomKeys = zoomActions.map((action) => bindings[action].join(' ')).join('\0');
    const extItems = this.extensions.getAppMenuItems();
    const extKey = extensionMenuKey(extItems);
    const menuKey = `${readyVersion}\0${customCssActive ? '1' : '0'}\0${zoomKeys}\0${extKey}`;
    if (menuKey === this.lastMenuKey) return;
    this.lastMenuKey = menuKey;

    // A menu item shows one key only, so the further keys of an action get hidden items that keep working.
    const keyed = (label: string, action: KeybindingAction, click: () => void): MenuItemConstructorOptions[] => {
      const [shown, ...others] = bindings[action].flatMap((chord) => chordAccelerator(chord) ?? []);
      return [
        { label, click, ...(shown ? { accelerator: shown } : {}) },
        ...others.map((accelerator) => ({ label, click, accelerator, visible: false })),
      ];
    };
    const dynamicActions: MenuItemConstructorOptions[] = [
      ...(readyVersion
        ? [{ label: `重启并更新到 v${readyVersion}`, click: () => void this.updater.installAndRestart() }]
        : []),
      ...(customCssActive ? [{ label: '停用自定义 CSS', click: () => void this.customCss.disable(true) }] : []),
    ];
    // Never use `role: 'quit'` or bind an accelerator so Ctrl+Q / Cmd+Q cannot trigger an accidental exit.
    const quitItem: MenuItemConstructorOptions = {
      label: `退出 ${app.name}`,
      click: () => app.quit(),
    };

    const template: MenuItemConstructorOptions[] = [
      ...(mac
        ? [
            {
              label: app.name,
              submenu: [
                { label: `关于 ${app.name}`, role: 'about' as const },
                ...(dynamicActions.length > 0 ? [{ type: 'separator' as const }, ...dynamicActions] : []),
                { type: 'separator' as const },
                { label: '服务', role: 'services' as const },
                { type: 'separator' as const },
                { label: `隐藏 ${app.name}`, role: 'hide' as const },
                { label: '隐藏其他', role: 'hideOthers' as const },
                { label: '全部显示', role: 'unhide' as const },
                { type: 'separator' as const },
                quitItem,
              ],
            },
          ]
        : []),
      {
        label: '文件',
        submenu: [
          // No accelerator: the page listens for the key, so that an open viewer can use it for itself.
          { label: '关闭窗口', click: (_item, window) => window?.close() },
          ...(!mac
            ? [
                { type: 'separator' as const },
                ...dynamicActions,
                ...(dynamicActions.length > 0 ? [{ type: 'separator' as const }] : []),
                quitItem,
              ]
            : []),
        ],
      },
      {
        label: '编辑',
        submenu: [
          { label: '撤销', role: 'undo' },
          { label: '重做', role: 'redo' },
          { type: 'separator' },
          { label: '剪切', role: 'cut' },
          { label: '复制', role: 'copy' },
          { label: '粘贴', role: 'paste' },
          { label: '粘贴并匹配样式', role: 'pasteAndMatchStyle' },
          { label: '删除', role: 'delete' },
          { type: 'separator' },
          { label: '全选', role: 'selectAll' },
        ],
      },
      {
        label: '视图',
        submenu: [
          ...(!this.options.packaged
            ? [
                { label: '重新加载', role: 'reload' as const },
                { label: '强制重新加载', role: 'forceReload' as const },
                { type: 'separator' as const },
              ]
            : []),
          { label: '开发者工具', role: 'toggleDevTools' },
          { type: 'separator' },
          // Not the zoom roles: those change the page's zoom without saving it, so the settings would not follow.
          ...keyed('实际大小', 'view.zoomReset', () => this.setZoom(defaultZoom)),
          ...keyed('放大', 'view.zoomIn', () => this.stepZoom(1)),
          ...keyed('缩小', 'view.zoomOut', () => this.stepZoom(-1)),
          { type: 'separator' },
          { label: '切换全屏', role: 'togglefullscreen' },
        ],
      },
      ...(extItems.length > 0
        ? [
            {
              label: '插件',
              submenu: toElectronMenuItems(extItems),
            },
          ]
        : []),
      {
        label: '窗口',
        ...(mac ? { role: 'window' as const } : {}),
        submenu: [
          { label: '最小化', click: (_item, window) => window?.minimize() },
          ...(mac
            ? [
                { label: '缩放', role: 'zoom' as const },
                { type: 'separator' as const },
                { label: '前置全部窗口', role: 'front' as const },
              ]
            : []),
        ],
      },
      {
        label: '帮助',
        role: 'help',
        submenu: [
          { label: '打开日志目录', click: () => void shell.openPath(this.options.logsDir) },
          { type: 'separator' },
          { label: 'GitHub 仓库', click: () => void shell.openExternal(this.options.repoUrl) },
          { label: '问题反馈', click: () => void shell.openExternal(`${this.options.repoUrl}/issues`) },
        ],
      },
    ];

    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }

  private setZoom(zoom: number) {
    void this.prefs.update({ zoom });
  }

  private stepZoom(direction: 1 | -1) {
    this.setZoom(snapZoom((this.prefs.get().zoom ?? defaultZoom) + direction * zoomStep));
  }

  dispose() {
    this.offUpdater?.();
    this.offUpdater = undefined;
    this.offCustomCss?.();
    this.offCustomCss = undefined;
    this.offPrefs?.();
    this.offPrefs = undefined;
    this.offExtensions?.();
    this.offExtensions = undefined;
    this.lastMenuKey = '';
  }
}
