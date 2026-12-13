/** Where an extension is distributed from. */
export type ExtensionSource = 'bundled' | 'external';

/** Capabilities an extension may request in its manifest. */
export type ExtensionPermission = 'network' | 'secrets' | 'storage' | 'cache';

/** Static metadata describing an extension, shared across main and renderer processes. */
export interface ExtensionManifest {
  id: string;
  name: string;
  description: string;
  version: string;
  author?: string;
  source: ExtensionSource;
  /** Always-on foundational extension (never disabled by `--no-plugins`). */
  essential: boolean;
  /** Whether the user can toggle this extension on or off in settings. */
  toggleable: boolean;
  defaultEnabled: boolean;
  permissions: readonly ExtensionPermission[];
  /** Whether an external plugin declares a main-process code entrypoint (`main`). */
  hasMainEntry?: boolean;
  /** Relative renderer entry path (e.g. `renderer.mjs`) served via `app://cecilia/ext-plugins/<id>/...` for external plugins. */
  rendererEntry?: string;
  /** Monotonic revision incremented on reload/reinstall so dynamic ESM imports bypass module caches. */
  revision?: number;
}

export type ExtensionStatus = 'active' | 'inactive' | 'error';

/** Live snapshot of one extension managed by the main-process host. */
export interface ExtensionSnapshot {
  manifest: ExtensionManifest;
  enabled: boolean;
  status: ExtensionStatus;
  error?: string;
  config: Record<string, unknown>;
}

/** Snapshot of all extensions and whether safe mode (`--no-plugins`) bypassed optional plugins. */
export interface ExtensionsState {
  safeMode: boolean;
  items: ExtensionSnapshot[];
}

/** Preview metadata returned before installing an external plugin so the user can review permissions and confirm. */
export interface ExternalPluginInstallPreview {
  token: string;
  manifest: ExtensionManifest;
  hasMainEntry: boolean;
  hasRendererEntry: boolean;
  replacingVersion?: string;
}

/** Maximum accepted size for an external plugin ZIP archive (32 MiB). */
export const maxPluginZipFileBytes = 32 * 1024 * 1024;

/** Event pushed from an extension's main entrypoint to its renderer entrypoint. */
export interface ExtensionEvent {
  event: string;
  payload?: unknown;
}

/** One-time migration payload from legacy renderer localStorage Toolbox settings. */
export interface LegacyToolboxMigrationInput {
  enabled?: Partial<Record<'github-preview' | 'auto-pangu' | 'image-summary', boolean>>;
  githubPreview?: { enhanced?: boolean };
  autoPangu?: { outgoing?: boolean; incoming?: boolean };
  imageSummary?: { summary?: string };
}

export const extensionIdPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const extensionMethodPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;

export const essentialExtensionIds = {
  groupMembers: 'cecilia.essential.group-members',
  groupAnnouncements: 'cecilia.essential.group-announcements',
  groupEssence: 'cecilia.essential.group-essence',
  groupFiles: 'cecilia.essential.group-files',
  composerFile: 'cecilia.essential.composer-file',
  composerFace: 'cecilia.essential.composer-face',
  composerSuperFace: 'cecilia.essential.composer-super-face',
  composerCustomFace: 'cecilia.essential.composer-custom-face',
  notices: 'cecilia.essential.notices',
  lightApp: 'cecilia.essential.light-app',
  markdown: 'cecilia.essential.markdown',
  reactions: 'cecilia.essential.reactions',
  mediaMessages: 'cecilia.essential.media-messages',
  forwardMessages: 'cecilia.essential.forward-messages',
  fileMessages: 'cecilia.essential.file-messages',
} as const;

export type EssentialExtensionId = (typeof essentialExtensionIds)[keyof typeof essentialExtensionIds];

export const bundledExtensionIds = {
  githubPreview: 'cecilia.github-preview',
  autoPangu: 'cecilia.auto-pangu',
  imageSummary: 'cecilia.image-summary',
  qmPreview: 'cecilia.qm-preview',
} as const;

export type BundledExtensionId = (typeof bundledExtensionIds)[keyof typeof bundledExtensionIds];

/** Default custom summary text used when the image-summary extension is enabled. */
export const defaultCustomImageSummary = '[发自我的 Cecilia]';

export const essentialExtensionManifests: readonly ExtensionManifest[] = [
  {
    id: essentialExtensionIds.groupMembers,
    name: '群成员',
    description: '群聊右侧成员列表与搜索',
    version: '1.0.0',
    source: 'bundled',
    essential: true,
    toggleable: false,
    defaultEnabled: true,
    permissions: [],
  },
  {
    id: essentialExtensionIds.groupAnnouncements,
    name: '群公告',
    description: '查看群公告摘要与历史公告',
    version: '1.0.0',
    source: 'bundled',
    essential: true,
    toggleable: false,
    defaultEnabled: true,
    permissions: [],
  },
  {
    id: essentialExtensionIds.groupEssence,
    name: '群精华',
    description: '浏览群精华消息并定位原消息',
    version: '1.0.0',
    source: 'bundled',
    essential: true,
    toggleable: false,
    defaultEnabled: true,
    permissions: [],
  },
  {
    id: essentialExtensionIds.groupFiles,
    name: '群文件',
    description: '浏览、下载与管理群共享文件',
    version: '1.0.0',
    source: 'bundled',
    essential: true,
    toggleable: false,
    defaultEnabled: true,
    permissions: [],
  },
  {
    id: essentialExtensionIds.composerFile,
    name: '发送文件',
    description: '输入框文件选择与上传',
    version: '1.0.0',
    source: 'bundled',
    essential: true,
    toggleable: false,
    defaultEnabled: true,
    permissions: [],
  },
  {
    id: essentialExtensionIds.composerFace,
    name: '系统表情',
    description: '输入框系统表情选择器',
    version: '1.0.0',
    source: 'bundled',
    essential: true,
    toggleable: false,
    defaultEnabled: true,
    permissions: [],
  },
  {
    id: essentialExtensionIds.composerSuperFace,
    name: '超级表情',
    description: '输入框 Lottie 超级表情面板',
    version: '1.0.0',
    source: 'bundled',
    essential: true,
    toggleable: false,
    defaultEnabled: true,
    permissions: [],
  },
  {
    id: essentialExtensionIds.composerCustomFace,
    name: '表情包',
    description: '收藏表情与市场表情面板',
    version: '1.0.0',
    source: 'bundled',
    essential: true,
    toggleable: false,
    defaultEnabled: true,
    permissions: [],
  },
  {
    id: essentialExtensionIds.notices,
    name: '系统提示消息',
    description: '拍一拍、入群、禁言与群精华灰条提示渲染',
    version: '1.0.0',
    source: 'bundled',
    essential: true,
    toggleable: false,
    defaultEnabled: true,
    permissions: [],
  },
  {
    id: essentialExtensionIds.lightApp,
    name: '卡片应用消息',
    description: '解析与展示 QQ 小程序和富媒体卡片消息',
    version: '1.0.0',
    source: 'bundled',
    essential: true,
    toggleable: false,
    defaultEnabled: true,
    permissions: [],
  },
  {
    id: essentialExtensionIds.markdown,
    name: 'Markdown 消息',
    description: '渲染机器人 Markdown 消息、公式与内嵌图片画廊',
    version: '1.0.0',
    source: 'bundled',
    essential: true,
    toggleable: false,
    defaultEnabled: true,
    permissions: [],
  },
  {
    id: essentialExtensionIds.reactions,
    name: '表情回应',
    description: '群消息表情回应条、快捷胶囊与回应选择器',
    version: '1.0.0',
    source: 'bundled',
    essential: true,
    toggleable: false,
    defaultEnabled: true,
    permissions: [],
  },
  {
    id: essentialExtensionIds.mediaMessages,
    name: '媒体消息',
    description: '图片、视频、语音与超级表情消息渲染',
    version: '1.0.0',
    source: 'bundled',
    essential: true,
    toggleable: false,
    defaultEnabled: true,
    permissions: [],
  },
  {
    id: essentialExtensionIds.forwardMessages,
    name: '合并转发消息',
    description: '渲染合并转发卡片并打开嵌套记录查看器',
    version: '1.0.0',
    source: 'bundled',
    essential: true,
    toggleable: false,
    defaultEnabled: true,
    permissions: [],
  },
  {
    id: essentialExtensionIds.fileMessages,
    name: '文件消息',
    description: '渲染文件卡片并支持下载与定位本地文件',
    version: '1.0.0',
    source: 'bundled',
    essential: true,
    toggleable: false,
    defaultEnabled: true,
    permissions: [],
  },
];

export const bundledExtensionManifests: readonly ExtensionManifest[] = [
  {
    id: bundledExtensionIds.githubPreview,
    name: 'GitHub 链接内联预览',
    description: '预览 GitHub 仓库、Issue、PR 等',
    version: '1.0.0',
    source: 'bundled',
    essential: false,
    toggleable: true,
    defaultEnabled: false,
    permissions: ['network', 'secrets', 'cache'],
  },
  {
    id: bundledExtensionIds.autoPangu,
    name: 'Auto Pangu',
    description: '在中文与西文、数字间自动添加空格',
    version: '1.0.0',
    source: 'bundled',
    essential: false,
    toggleable: true,
    defaultEnabled: false,
    permissions: ['storage'],
  },
  {
    id: bundledExtensionIds.imageSummary,
    name: '自定义图片外显',
    description: '替换发送图片和动画表情时的外显文字',
    version: '1.0.0',
    source: 'bundled',
    essential: false,
    toggleable: true,
    defaultEnabled: false,
    permissions: ['storage'],
  },
  {
    id: bundledExtensionIds.qmPreview,
    name: 'QQ 分享链接名片',
    description: '在应用内解析 qm.qq.com 分享链接',
    version: '1.0.0',
    source: 'bundled',
    essential: false,
    toggleable: true,
    defaultEnabled: true,
    permissions: ['network', 'cache'],
  },
];

export const bundledExtensionDefaults: Record<BundledExtensionId, Record<string, unknown>> = {
  [bundledExtensionIds.githubPreview]: { enhanced: false },
  [bundledExtensionIds.autoPangu]: { outgoing: true, incoming: true },
  [bundledExtensionIds.imageSummary]: { summary: defaultCustomImageSummary },
  [bundledExtensionIds.qmPreview]: {},
};

export function findBundledManifest(id: BundledExtensionId): ExtensionManifest {
  const found = bundledExtensionManifests.find((item) => item.id === id);
  if (!found) throw new Error(`Missing bundled manifest: ${id}`);
  return found;
}
