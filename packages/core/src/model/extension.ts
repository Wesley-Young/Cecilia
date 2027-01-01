import {
  type ExtensionCacheCategory,
  type ExtensionEvent,
  type ExtensionManifest,
  type ExtensionPermission,
  type ExtensionSource,
  type ExtensionStorageScope,
  type ExternalPluginJsonUpdateFeed,
  type ExternalPluginManifest,
  type ExternalPluginUpdateConfig,
  extensionCacheCategories,
  extensionIdPattern,
  extensionMethodPattern,
  extensionPermissions,
  extensionStorageScopes,
  githubRepoPattern,
  maxPluginIconBytes,
  type PluginApiVersion,
  type PluginConfigField,
  type PluginConfigSchema,
  pluginApiVersion,
  pluginIconFilename,
} from '@acidify/cecilia-plugin-sdk';

export {
  type ExtensionCacheCategory,
  type ExtensionEvent,
  type ExtensionManifest,
  type ExtensionPermission,
  type ExtensionSource,
  type ExtensionStorageScope,
  type ExternalPluginJsonUpdateFeed,
  type ExternalPluginManifest,
  type ExternalPluginUpdateConfig,
  extensionCacheCategories,
  extensionIdPattern,
  extensionMethodPattern,
  extensionPermissions,
  extensionStorageScopes,
  githubRepoPattern,
  maxPluginIconBytes,
  type PluginApiVersion,
  type PluginConfigField,
  type PluginConfigSchema,
  pluginApiVersion,
  pluginIconFilename,
};

export type ExtensionStatus = 'active' | 'inactive' | 'error';

/** Live snapshot of one extension managed by the main-process host. */
export interface ExtensionSnapshot {
  manifest: ExtensionManifest;
  enabled: boolean;
  status: ExtensionStatus;
  error?: string;
  config: Record<string, unknown>;
  /** True when this external plugin is linked directly to a local development directory instead of copied. */
  devLink?: boolean;
  /** Absolute path to the linked local development directory (set when `devLink` is true). */
  devDir?: string;
  /** True when file-system hot-reload watching is currently active for this dev-linked plugin. */
  watching?: boolean;
}

/** Snapshot of all extensions and whether safe mode (`--no-plugins`) bypassed optional plugins. */
export interface ExtensionsState {
  safeMode: boolean;
  items: ExtensionSnapshot[];
}

/** Security-sensitive differences detected when updating an external plugin. */
export interface ExternalPluginUpdateDiff {
  addedPermissions: readonly ExtensionPermission[];
  addedMainEntry: boolean;
  addedProtocolCommands: readonly string[];
  addedProtocolPushCommands: readonly string[];
  updateSourceChanged: boolean;
  previousUpdate?: ExternalPluginUpdateConfig;
}

/** Preview metadata returned before installing an external plugin so the user can review permissions and confirm. */
export interface ExternalPluginInstallPreview {
  token: string;
  manifest: ExtensionManifest;
  hasMainEntry: boolean;
  hasRendererEntry: boolean;
  replacingVersion?: string;
  /** `'dev-link'` links a local development folder directly; `'update'` confirms a permission/source-changing update. */
  mode?: 'install' | 'dev-link' | 'update';
  /** Local directory path displayed for `'dev-link'` previews. */
  sourceDir?: string;
  /** Highlighted changes requiring explicit re-confirmation when `mode` is `'update'`. */
  updateDiff?: ExternalPluginUpdateDiff;
  /** Optional release notes shown alongside an update confirmation preview. */
  changelog?: string;
  /** Optional release page URL shown alongside an update confirmation preview. */
  releaseUrl?: string;
  /** Source GitHub `owner/name` repository when staged via GitHub install. */
  sourceGitHubRepo?: string;
  /** Base64 SVG data URL of the plugin's validated root `icon.svg` for pre-install confirmation previews. */
  iconDataUrl?: string;
}

/** One downloadable `.zip` asset found on a GitHub Release. */
export interface GitHubPluginReleaseAsset {
  name: string;
  size: number;
  downloadUrl: string;
  sha256?: string;
  sha256Url?: string;
}

/** Pre-download metadata returned when inspecting a GitHub plugin repository (`owner/repo`). */
export interface GitHubPluginPreview {
  repo: string;
  repoUrl: string;
  description?: string;
  stars?: number;
  tag: string;
  version: string;
  releaseName?: string;
  releaseUrl: string;
  prerelease: boolean;
  publishedAt?: string;
  assets: readonly GitHubPluginReleaseAsset[];
  /** Currently installed external plugin matching `update.repo === repo` (if any). */
  installedPlugin?: {
    id: string;
    name: string;
    version: string;
  };
}

/**
 * Parses user-entered GitHub plugin input (`owner/repo`, `github.com/owner/repo`, or a full GitHub URL including
 * optional `/releases/tag/<tag>`) into a normalized repository slug and optional release tag.
 */
export function parseGitHubPluginInput(raw: string): { repo: string; tag?: string } | null {
  let trimmed = raw.trim();
  if (!trimmed) return null;

  // Strip surrounding angle brackets or quotes if pasted from Markdown/CLI.
  trimmed = trimmed.replace(/^["'<]+|["'>]+$/g, '').trim();
  if (!trimmed) return null;

  let repoCandidate: string;
  let tag: string | undefined;

  if (/^https?:\/\//i.test(trimmed) || /^(?:www\.)?github\.com\//i.test(trimmed)) {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    let parsed: URL;
    try {
      parsed = new URL(withScheme);
    } catch {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') return null;
    const segments = parsed.pathname
      .split('/')
      .filter(Boolean)
      .map((seg) => {
        try {
          return decodeURIComponent(seg);
        } catch {
          return seg;
        }
      });
    if (segments.length < 2) return null;
    const owner = segments[0] ?? '';
    const rawName = (segments[1] ?? '').replace(/\.git$/i, '');
    repoCandidate = `${owner}/${rawName}`;
    if (segments[2] === 'releases' && segments[3] === 'tag' && segments[4]) {
      tag = segments.slice(4).join('/').trim() || undefined;
    }
  } else {
    const cleaned = trimmed.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
    const parts = cleaned.split('/').filter(Boolean);
    if (parts.length !== 2) return null;
    repoCandidate = `${parts[0]}/${parts[1]}`;
  }

  if (!githubRepoPattern.test(repoCandidate) || repoCandidate.length > 128) return null;
  const [owner, name] = repoCandidate.split('/');
  if (!owner || !name || owner === '.' || owner === '..' || name === '.' || name === '..') return null;
  return { repo: `${owner}/${name}`, ...(tag ? { tag } : {}) };
}

/** Per-plugin update check / download status tracked by the main-process plugin updater. */
export type PluginUpdateItemState =
  | { kind: 'idle'; lastCheckedAt: number | null }
  | { kind: 'checking' }
  | { kind: 'up-to-date'; lastCheckedAt: number }
  | {
      kind: 'available';
      latestVersion: string;
      changelog?: string;
      releaseUrl?: string;
      assetSize?: number;
      checkedAt: number;
    }
  | {
      kind: 'incompatible';
      latestVersion: string;
      reason: string;
      releaseUrl?: string;
      checkedAt: number;
    }
  | {
      kind: 'downloading';
      latestVersion: string;
      progress: number;
      stage: 'downloading' | 'verifying';
    }
  | {
      kind: 'error';
      stage: 'check' | 'download' | 'apply';
      message: string;
      latestVersion?: string;
      checkedAt?: number;
    };

/** Aggregate update state for all external plugins declaring `manifest.update`. */
export interface PluginUpdatesState {
  checking: boolean;
  lastCheckedAt: number | null;
  items: Record<string, PluginUpdateItemState>;
}

/** Result of applying an external plugin update: either applied immediately or paused for user re-confirmation. */
export type ApplyPluginUpdateResult =
  | { kind: 'updated'; id: string; state: ExtensionsState }
  | { kind: 'needs-confirmation'; preview: ExternalPluginInstallPreview };

/** Compares two declarative plugin update configs for semantic equality (normalizing default flags). */
export function sameExternalUpdateConfig(
  a: ExternalPluginUpdateConfig | undefined,
  b: ExternalPluginUpdateConfig | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.provider !== b.provider) return false;
  if (a.provider === 'github-release' && b.provider === 'github-release') {
    return (
      a.repo === b.repo &&
      (a.assetPattern ?? '') === (b.assetPattern ?? '') &&
      Boolean(a.includePrerelease) === Boolean(b.includePrerelease)
    );
  }
  if (a.provider === 'json' && b.provider === 'json') {
    return a.url === b.url;
  }
  return false;
}

/** Maximum accepted size for an external plugin ZIP archive (32 MiB). */
export const maxPluginZipFileBytes = 32 * 1024 * 1024;

export const essentialExtensionIds = {
  chatSearch: 'cecilia.essential.chat-search',
  groupMembers: 'cecilia.essential.group-members',
  groupAnnouncements: 'cecilia.essential.group-announcements',
  groupEssence: 'cecilia.essential.group-essence',
  groupFiles: 'cecilia.essential.group-files',
  groupAlbums: 'cecilia.essential.group-albums',
  composerFile: 'cecilia.essential.composer-file',
  composerVoice: 'cecilia.essential.composer-voice',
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
  qzone: 'cecilia.qzone',
  collections: 'cecilia.collections',
} as const;

export type EssentialExtensionId = (typeof essentialExtensionIds)[keyof typeof essentialExtensionIds];

export const bundledExtensionIds = {
  plusOne: 'cecilia.plus-one',
  slashFace: 'cecilia.slash-face',
  customFaceSuggest: 'cecilia.custom-face-suggest',
  githubPreview: 'cecilia.github-preview',
  autoPangu: 'cecilia.auto-pangu',
  imageSummary: 'cecilia.image-summary',
  windowTitle: 'cecilia.window-title',
  qmPreview: 'cecilia.qm-preview',
  qrScan: 'cecilia.qr-scan',
  quickLogin: 'cecilia.quick-login',
  messagePb: 'cecilia.message-pb',
} as const;

export type BundledExtensionId = (typeof bundledExtensionIds)[keyof typeof bundledExtensionIds];

/** Default custom summary text used when the image-summary extension is enabled. */
export const defaultCustomImageSummary = '[发自我的 Cecilia]';

/** Default template for the window-title extension (`{app}` renders the app name alone). */
export const defaultWindowTitleTemplate = '{app}';

/** Maximum accepted length for a window title template. */
export const maxWindowTitleTemplateLength = 200;

export const essentialExtensionManifests: readonly ExtensionManifest[] = [
  {
    id: essentialExtensionIds.chatSearch,
    name: '聊天记录搜索',
    description: '在当前会话中全文搜索本地聊天记录并定位原消息',
    version: '1.0.0',
    source: 'bundled',
    essential: true,
    toggleable: false,
    defaultEnabled: true,
    permissions: [],
  },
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
    id: essentialExtensionIds.groupAlbums,
    name: '群相册',
    description: '浏览群相册列表与相册中的照片和视频',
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
    id: essentialExtensionIds.composerVoice,
    name: '语音消息',
    description: '输入框麦克风录制与发送语音',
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
  {
    id: essentialExtensionIds.qzone,
    name: 'QQ 空间',
    description: '浏览好友动态、空友爱看与个人空间',
    version: '1.0.0',
    source: 'bundled',
    essential: true,
    toggleable: false,
    defaultEnabled: true,
    permissions: [],
  },
  {
    id: essentialExtensionIds.collections,
    name: 'QQ 收藏',
    description: '浏览与管理 QQ 收藏',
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
    id: bundledExtensionIds.plusOne,
    name: '消息 +1',
    description: '在群聊消息右键菜单中快速复读 (+1)',
    version: '1.0.0',
    source: 'bundled',
    essential: false,
    toggleable: true,
    defaultEnabled: true,
    permissions: ['chat:write'],
  },
  {
    id: bundledExtensionIds.slashFace,
    name: '斜杠快捷输入表情',
    description: '在输入框输入 / 后按名称或拼音搜索系统表情',
    version: '1.0.0',
    source: 'bundled',
    essential: false,
    toggleable: true,
    defaultEnabled: false,
    permissions: [],
  },
  {
    id: bundledExtensionIds.customFaceSuggest,
    name: '表情联想',
    description: '输入简短文字时，按备注或名称推荐收藏与市场表情',
    version: '1.0.0',
    source: 'bundled',
    essential: false,
    toggleable: true,
    defaultEnabled: false,
    permissions: ['media:read'],
  },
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
    permissions: [],
    configSchema: {
      outgoing: {
        type: 'boolean',
        title: '在消息发送时自动 Pangu',
        description: '不影响 +1',
        default: true,
      },
      incoming: {
        type: 'boolean',
        title: 'Pangu 所有消息',
        description: '只改变显示，不修改消息',
        default: true,
      },
    },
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
    permissions: [],
    configSchema: {
      summary: {
        type: 'string',
        title: '外显文字',
        placeholder: defaultCustomImageSummary,
        default: defaultCustomImageSummary,
        minLength: 1,
        maxLength: 32,
      },
    },
  },
  {
    id: bundledExtensionIds.windowTitle,
    name: '自定义窗口标题',
    description: '用模板变量自定义窗口标题显示内容',
    version: '1.0.0',
    source: 'bundled',
    essential: false,
    toggleable: true,
    defaultEnabled: false,
    permissions: ['chat:read', 'contacts:read'],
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
    permissions: ['network', 'cache', 'contacts:read'],
  },
  {
    id: bundledExtensionIds.qrScan,
    name: '二维码识别',
    description: '在看图器右键菜单中识别图片内的二维码',
    version: '1.0.0',
    source: 'bundled',
    essential: false,
    toggleable: true,
    defaultEnabled: true,
    permissions: ['media:read'],
  },
  {
    id: bundledExtensionIds.quickLogin,
    name: '网页快捷登录',
    description: '在浏览器 QQ 登录页一键快捷登录当前账号',
    version: '1.0.0',
    source: 'bundled',
    essential: false,
    toggleable: true,
    defaultEnabled: false,
    permissions: ['network'],
  },
  {
    id: bundledExtensionIds.messagePb,
    name: '消息 Protobuf 查看器',
    description: '在右键菜单中拉取并查看原始 Protobuf 结构',
    version: '1.0.0',
    source: 'bundled',
    essential: false,
    toggleable: true,
    defaultEnabled: false,
    permissions: ['chat:raw'],
  },
];

export const bundledExtensionDefaults: Record<BundledExtensionId, Record<string, unknown>> = {
  [bundledExtensionIds.plusOne]: {},
  [bundledExtensionIds.slashFace]: {},
  [bundledExtensionIds.customFaceSuggest]: {},
  [bundledExtensionIds.githubPreview]: { enhanced: false },
  [bundledExtensionIds.autoPangu]: { outgoing: true, incoming: true },
  [bundledExtensionIds.imageSummary]: { summary: defaultCustomImageSummary },
  [bundledExtensionIds.windowTitle]: { template: defaultWindowTitleTemplate },
  [bundledExtensionIds.qmPreview]: {},
  [bundledExtensionIds.qrScan]: {},
  [bundledExtensionIds.quickLogin]: {},
  [bundledExtensionIds.messagePb]: {},
};

export function findBundledManifest(id: BundledExtensionId): ExtensionManifest {
  const found = bundledExtensionManifests.find((item) => item.id === id);
  if (!found) throw new Error(`Missing bundled manifest: ${id}`);
  return found;
}
