/** Trust and distribution tier of an extension. */
export type ExtensionTier = 'core' | 'builtin' | 'external';

/** Capabilities an extension may request in its manifest. */
export type ExtensionPermission = 'network' | 'secrets' | 'storage' | 'cache';

/** Static metadata describing an extension, shared across main and renderer processes. */
export interface ExtensionManifest {
  id: string;
  name: string;
  description: string;
  version: string;
  tier: ExtensionTier;
  /** Whether the user can toggle this extension on or off in settings. */
  toggleable: boolean;
  defaultEnabled: boolean;
  permissions: readonly ExtensionPermission[];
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

export const builtinExtensionIds = {
  githubPreview: 'cecilia.github-preview',
  autoPangu: 'cecilia.auto-pangu',
  imageSummary: 'cecilia.image-summary',
  qmPreview: 'cecilia.qm-preview',
} as const;

export type BuiltinExtensionId = (typeof builtinExtensionIds)[keyof typeof builtinExtensionIds];

/** Default custom summary text used when the image-summary extension is enabled. */
export const defaultCustomImageSummary = '[发自我的 Cecilia]';

export const builtinExtensionManifests: readonly ExtensionManifest[] = [
  {
    id: builtinExtensionIds.githubPreview,
    name: 'GitHub 链接内联预览',
    description: '预览仓库、Issue、PR、Release、Commit 和用户主页',
    version: '1.0.0',
    tier: 'builtin',
    toggleable: true,
    defaultEnabled: false,
    permissions: ['network', 'secrets', 'cache'],
  },
  {
    id: builtinExtensionIds.autoPangu,
    name: 'Auto Pangu',
    description: '在中文与西文、数字间自动添加空格',
    version: '1.0.0',
    tier: 'builtin',
    toggleable: true,
    defaultEnabled: false,
    permissions: ['storage'],
  },
  {
    id: builtinExtensionIds.imageSummary,
    name: '自定义图片外显',
    description: '替换发送图片和动画表情时的外显文字',
    version: '1.0.0',
    tier: 'builtin',
    toggleable: true,
    defaultEnabled: false,
    permissions: ['storage'],
  },
  {
    id: builtinExtensionIds.qmPreview,
    name: 'QQ 分享链接名片',
    description: '在应用内解析 qm.qq.com 群与好友分享链接并展示二维码',
    version: '1.0.0',
    tier: 'builtin',
    toggleable: true,
    defaultEnabled: true,
    permissions: ['network', 'cache'],
  },
];

export const builtinExtensionDefaults: Record<BuiltinExtensionId, Record<string, unknown>> = {
  [builtinExtensionIds.githubPreview]: { enhanced: false },
  [builtinExtensionIds.autoPangu]: { outgoing: true, incoming: true },
  [builtinExtensionIds.imageSummary]: { summary: defaultCustomImageSummary },
  [builtinExtensionIds.qmPreview]: {},
};

export function findBuiltinManifest(id: BuiltinExtensionId): ExtensionManifest {
  const found = builtinExtensionManifests.find((item) => item.id === id);
  if (!found) throw new Error(`Missing built-in manifest: ${id}`);
  return found;
}
