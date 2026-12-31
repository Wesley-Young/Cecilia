import {
  type BundledExtensionId,
  bundledExtensionIds,
  type ExtensionPermission,
  type ExtensionSnapshot,
  type ExternalPluginInstallPreview,
  type ExternalPluginUpdateConfig,
  type GitHubPluginPreview,
  maxPluginZipFileBytes,
  type PluginUpdateItemState,
  parseGitHubPluginInput,
} from '@acidify/cecilia-core/model/extension';
import {
  Accordion,
  AlertDialog,
  Button,
  Checkbox,
  Chip,
  Dropdown,
  Input,
  Label,
  ListBox,
  Modal,
  Select,
  Separator,
  Spinner,
  Switch,
  TextField,
  Tooltip,
  toast,
} from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ArrowUpCircle,
  ArrowUpRight,
  Bell,
  Binary,
  ChevronDown,
  Copy,
  Database,
  Download,
  Ellipsis,
  FileArchive,
  Fingerprint,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  Globe,
  HardDrive,
  Image as ImageIcon,
  KeyRound,
  LayoutPanelTop,
  Link2,
  type LucideIcon,
  MessageSquare,
  MessageSquarePlus,
  PanelTop,
  Plus,
  Radio,
  RefreshCw,
  Send,
  Settings,
  ShieldAlert,
  Star,
  Terminal,
  Trash2,
  TriangleAlert,
  UserPen,
  Users,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import { ContextMenuItem } from '@/components/ContextMenu';
import { ExtensionErrorBoundary } from '@/components/ExtensionErrorBoundary';
import { useExternalLink } from '@/components/ExternalLinkDialog';
import { hasDeclarativeConfigSchema } from '@/components/PluginConfigPane';
import { PluginConfigSchemaForm } from '@/components/PluginConfigSchemaForm';
import { PluginIconBadge } from '@/components/PluginIcon';
import { syncExtensionsState, useRendererExtensionErrors } from '@/lib/extensions/host';
import { useSettingsPanels } from '@/lib/extensions/registry';
import type { SettingsPanelRenderer } from '@/lib/extensions/types';
import { fileSize } from '@/lib/format';
import { errorMessage, queryClient, shell } from '@/lib/rpc';

type BundledPluginCategoryId = 'qq-ecosystem' | 'chat-enhance' | 'utilities';

const bundledPluginCategoryOrder: readonly BundledPluginCategoryId[] = ['qq-ecosystem', 'chat-enhance', 'utilities'];

const bundledPluginCategoryLabels = {
  'qq-ecosystem': 'QQ 生态',
  'chat-enhance': '聊天增强',
  utilities: '实用工具',
} satisfies Record<BundledPluginCategoryId, string>;

const bundledPluginCategoryMap = {
  [bundledExtensionIds.quickLogin]: 'qq-ecosystem',
  [bundledExtensionIds.plusOne]: 'chat-enhance',
  [bundledExtensionIds.slashFace]: 'chat-enhance',
  [bundledExtensionIds.customFaceSuggest]: 'chat-enhance',
  [bundledExtensionIds.autoPangu]: 'chat-enhance',
  [bundledExtensionIds.imageSummary]: 'chat-enhance',
  [bundledExtensionIds.qmPreview]: 'chat-enhance',
  [bundledExtensionIds.githubPreview]: 'utilities',
  [bundledExtensionIds.qrScan]: 'utilities',
  [bundledExtensionIds.windowTitle]: 'utilities',
  [bundledExtensionIds.messagePb]: 'utilities',
} satisfies Record<BundledExtensionId, BundledPluginCategoryId>;

function categoryOfBundledPlugin(id: string): BundledPluginCategoryId {
  return bundledPluginCategoryMap[id as BundledExtensionId] ?? 'utilities';
}

function groupBundledPlugins(items: readonly ExtensionSnapshot[], rendererErrors: ReadonlyMap<string, string>) {
  const grouped = new Map<BundledPluginCategoryId, ExtensionSnapshot[]>();
  for (const item of items) {
    if (item.manifest.source !== 'bundled' || item.manifest.essential) continue;
    const categoryId = categoryOfBundledPlugin(item.manifest.id);
    const list = grouped.get(categoryId);
    if (list) list.push(item);
    else grouped.set(categoryId, [item]);
  }
  return bundledPluginCategoryOrder
    .map((id) => {
      const groupItems = grouped.get(id) ?? [];
      const enabledCount = groupItems.filter((item) => item.enabled).length;
      const hasError = groupItems.some((item) => item.status === 'error' || rendererErrors.has(item.manifest.id));
      return {
        id,
        label: bundledPluginCategoryLabels[id],
        items: groupItems,
        enabledCount,
        hasError,
      };
    })
    .filter((group) => group.items.length > 0);
}

// Canonical display order: elevated permissions first, then standard permissions grouped by domain.
const permissionMeta = {
  'protocol:send': { label: '发送底层 QQ 协议包', icon: Send, elevated: true },
  'protocol:receive': { label: '接收底层 QQ 协议推送', icon: Radio, elevated: true },
  'chat:write': { label: '发送消息与编辑草稿', icon: MessageSquarePlus, elevated: true },
  'chat:raw': { label: '读取原始协议报文', icon: Binary, elevated: true },
  'contacts:write': { label: '修改联系人备注与分组', icon: UserPen, elevated: true },
  'shell:ui': { label: '扩展窗口样式与系统菜单', icon: PanelTop },
  notifications: { label: '拦截或修改系统通知', icon: Bell },
  'chat:read': { label: '读取会话与消息', icon: MessageSquare },
  'contacts:read': { label: '读取联系人与群资料', icon: Users },
  'identity:read': { label: '查询 QQ 号与 UID 映射', icon: Fingerprint },
  'media:read': { label: '读取消息媒体资源', icon: ImageIcon },
  network: { label: '访问外部网络', icon: Globe },
  secrets: { label: '存取加密凭据', icon: KeyRound },
  storage: { label: '读写持久化数据', icon: Database },
  cache: { label: '读写本地缓存', icon: HardDrive },
} satisfies Record<ExtensionPermission, { label: string; icon: LucideIcon; elevated?: boolean }>;

interface PluginCapabilityItem {
  key: string;
  icon: LucideIcon;
  label: string;
  note?: string;
  elevated?: boolean;
}

function capabilitiesOf(
  manifest: ExtensionSnapshot['manifest'],
  overrides?: { hasMainEntry?: boolean; hasRendererEntry?: boolean },
): PluginCapabilityItem[] {
  const protocolElevated: PluginCapabilityItem[] = [];
  const otherElevated: PluginCapabilityItem[] = [];
  const standard: PluginCapabilityItem[] = [];
  const hasMain = overrides?.hasMainEntry ?? manifest.hasMainEntry === true;
  const hasRenderer =
    overrides?.hasRendererEntry ?? (manifest.rendererEntry !== undefined || manifest.stylesEntry !== undefined);
  const mainEntry: PluginCapabilityItem | undefined = hasMain
    ? {
        key: 'main',
        icon: Terminal,
        label: '运行后台本地代码',
        note: '在完整 Node.js 环境中运行，可访问完整系统能力',
        elevated: true,
      }
    : undefined;
  if (hasRenderer) {
    standard.push({
      key: 'renderer',
      icon: LayoutPanelTop,
      label: '扩展应用界面',
    });
  }
  const declared = new Set(manifest.permissions);
  for (const permission of Object.keys(permissionMeta) as ExtensionPermission[]) {
    if (!declared.has(permission)) continue;
    const meta = permissionMeta[permission];
    const isElevated = 'elevated' in meta && meta.elevated === true;
    const item: PluginCapabilityItem = {
      key: permission,
      icon: meta.icon,
      label: meta.label,
      ...(isElevated ? { elevated: true } : {}),
    };
    if (isElevated) {
      if (permission.startsWith('protocol:')) protocolElevated.push(item);
      else otherElevated.push(item);
    } else {
      standard.push(item);
    }
  }
  return [...protocolElevated, ...(mainEntry ? [mainEntry] : []), ...otherElevated, ...standard];
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      if (comma === -1) {
        reject(new Error('无法读取压缩包内容'));
        return;
      }
      resolve(result.slice(comma + 1));
    };
    reader.onerror = () => reject(new Error('无法读取压缩包内容'));
    reader.readAsDataURL(file);
  });
}

function updateSourceSummary(update: ExternalPluginUpdateConfig): {
  label: string;
  target: string;
  href: string;
} {
  if (update.provider === 'github-release') {
    return {
      label: 'GitHub Releases',
      target: update.repo,
      href: `https://github.com/${update.repo}/releases`,
    };
  }
  return {
    label: 'JSON 更新源',
    target: update.url,
    href: update.url,
  };
}

function PluginManifestPreview({
  manifest,
  iconDataUrl,
  capabilitiesHeading,
  capabilitiesOverrides,
  addedCapabilityKeys,
  addedProtocolCommands,
  addedProtocolPushCommands,
  emptyCapabilitiesText,
  devLink,
  watching,
  devDir,
  onOpenDir,
  onOpenLink,
  footer,
}: {
  manifest: ExtensionSnapshot['manifest'];
  iconDataUrl?: string;
  capabilitiesHeading: string;
  capabilitiesOverrides?: { hasMainEntry?: boolean; hasRendererEntry?: boolean };
  addedCapabilityKeys?: ReadonlySet<string>;
  addedProtocolCommands?: ReadonlySet<string>;
  addedProtocolPushCommands?: ReadonlySet<string>;
  emptyCapabilitiesText?: string;
  devLink?: boolean;
  watching?: boolean;
  devDir?: string;
  onOpenDir?: () => void;
  onOpenLink?: (url: string) => void;
  footer?: ReactNode;
}) {
  const capabilities = capabilitiesOf(manifest, capabilitiesOverrides);
  const elevatedCapabilities = capabilities.filter((item) => item.elevated);
  const standardCapabilities = capabilities.filter((item) => !item.elevated);
  const protocolCommands = manifest.protocolCommands ?? [];
  const protocolPushCommands = manifest.protocolPushCommands ?? [];
  const updateInfo = manifest.update ? updateSourceSummary(manifest.update) : undefined;

  return (
    <>
      <div className="flex flex-col gap-2 rounded-xl border border-separator bg-default/50 px-3 py-2.5 text-xs">
        <div className="flex items-center gap-2.5">
          <PluginIconBadge manifest={manifest} iconDataUrl={iconDataUrl} devLink={devLink} watching={watching} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate font-medium text-foreground text-sm">{manifest.name}</span>
              <span className="shrink-0 font-mono text-muted">v{manifest.version}</span>
            </div>
            <div className="flex items-center justify-between gap-2 text-muted">
              <span className="truncate font-mono">{manifest.id}</span>
              {manifest.author && <span className="shrink-0 truncate">{manifest.author}</span>}
            </div>
          </div>
        </div>
        {manifest.description && <p className="text-muted leading-relaxed">{manifest.description}</p>}
        {manifest.minCeciliaVersion && (
          <div className="flex items-center justify-between gap-2 border-separator border-t pt-2 text-[11px]">
            <span className="text-muted">最低 Cecilia 版本</span>
            <span className="font-mono text-foreground">v{manifest.minCeciliaVersion}</span>
          </div>
        )}
        {updateInfo && (
          <div className="flex items-start justify-between gap-2 border-separator border-t pt-2 text-[11px]">
            <span className="shrink-0 text-muted">更新源</span>
            {onOpenLink ? (
              <button
                type="button"
                onClick={() => onOpenLink(updateInfo.href)}
                title={updateInfo.target}
                className="group/link flex min-w-0 cursor-pointer items-center gap-1 rounded-sm text-right font-mono text-foreground outline-none hover:underline hover:underline-offset-2 focus-visible:ring-2 focus-visible:ring-focus"
              >
                <span className="truncate">{updateInfo.target}</span>
                <ArrowUpRight
                  className="size-3 shrink-0 text-muted group-hover/link:text-foreground"
                  aria-hidden="true"
                />
              </button>
            ) : (
              <span className="break-all text-right font-mono text-foreground">{updateInfo.target}</span>
            )}
          </div>
        )}
        {devDir && (
          <div className="flex flex-col gap-0.5 border-separator border-t pt-2">
            {onOpenDir ? (
              <button
                type="button"
                onClick={onOpenDir}
                title="打开本地目录"
                className="group/dir flex cursor-pointer items-start gap-1.5 rounded-sm text-left font-mono text-[11px] text-foreground outline-none hover:underline hover:underline-offset-2 focus-visible:ring-2 focus-visible:ring-focus"
              >
                <FolderOpen
                  className="mt-0.5 size-3.5 shrink-0 text-muted transition-colors group-hover/dir:text-foreground"
                  aria-hidden="true"
                />
                <span className="break-all">{devDir}</span>
              </button>
            ) : (
              <span className="break-all font-mono text-[11px] text-foreground" title={devDir}>
                {devDir}
              </span>
            )}
          </div>
        )}
        {footer}
      </div>
      {(capabilities.length > 0 || emptyCapabilitiesText) && (
        <div className="flex flex-col gap-1.5">
          <p className="px-0.5 font-medium text-muted text-xs">{capabilitiesHeading}</p>
          {capabilities.length === 0 ? (
            <p className="rounded-xl bg-default/40 px-3 py-2 text-muted text-xs">{emptyCapabilitiesText}</p>
          ) : (
            <>
              {elevatedCapabilities.length > 0 && (
                <ul className="flex flex-col gap-1.5">
                  {elevatedCapabilities.map(({ key, icon: Icon, label, note }) => {
                    const isAdded = addedCapabilityKeys?.has(key) === true;
                    return (
                      <li
                        key={key}
                        className={`flex gap-2 rounded-xl border border-danger/25 bg-danger-soft/60 px-2.5 py-2 text-danger-soft-foreground text-xs ${
                          note ? 'items-start' : 'items-center'
                        }`}
                      >
                        <Icon className={`size-3.5 shrink-0 text-danger ${note ? 'mt-0.5' : ''}`} aria-hidden="true" />
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium leading-snug">{label}</span>
                            {isAdded && (
                              <Chip size="sm" variant="soft" color="danger" className="h-4 shrink-0 px-1.5 text-[10px]">
                                新增
                              </Chip>
                            )}
                          </div>
                          {note && <span className="text-[11px] opacity-85">{note}</span>}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
              {standardCapabilities.length > 0 && (
                <ul className={`grid gap-1.5 ${standardCapabilities.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
                  {standardCapabilities.map(({ key, icon: Icon, label }) => {
                    const isAdded = addedCapabilityKeys?.has(key) === true;
                    return (
                      <li
                        key={key}
                        className={`flex min-w-0 items-center gap-2 rounded-xl border px-2.5 py-2 text-xs ${
                          isAdded
                            ? 'border-warning/40 bg-warning-soft/50 text-warning-soft-foreground'
                            : 'border-transparent bg-default/40 text-foreground'
                        }`}
                      >
                        <Icon
                          className={`size-3.5 shrink-0 ${isAdded ? 'text-warning' : 'text-muted'}`}
                          aria-hidden="true"
                        />
                        <span className="min-w-0 flex-1 truncate font-medium leading-snug">{label}</span>
                        {isAdded && (
                          <Chip size="sm" variant="soft" color="warning" className="h-4 shrink-0 px-1.5 text-[10px]">
                            新增
                          </Chip>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </div>
      )}
      {(protocolCommands.length > 0 || protocolPushCommands.length > 0) && (
        <div className="flex flex-col gap-1.5">
          <p className="px-0.5 font-medium text-muted text-xs">声明的底层协议命令</p>
          <div className="flex flex-col gap-2 rounded-xl border border-danger/25 bg-danger-soft/40 px-3 py-2.5 text-xs">
            {protocolCommands.length > 0 && (
              <div className="flex flex-col gap-1">
                <span className="text-[11px] text-danger-soft-foreground opacity-85">主动发包（send）</span>
                <ul className="flex flex-col gap-1">
                  {protocolCommands.map((cmd) => {
                    const isAdded = addedProtocolCommands?.has(cmd) === true;
                    return (
                      <li key={cmd} className="flex items-center justify-between gap-2">
                        <span className="break-all font-mono text-[11px] text-foreground">{cmd}</span>
                        {isAdded && (
                          <Chip size="sm" variant="soft" color="danger" className="h-4 shrink-0 px-1.5 text-[10px]">
                            新增
                          </Chip>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {protocolPushCommands.length > 0 && (
              <div
                className={`flex flex-col gap-1 ${protocolCommands.length > 0 ? 'border-danger/20 border-t pt-2' : ''}`}
              >
                <span className="text-[11px] text-danger-soft-foreground opacity-85">监听推送（push）</span>
                <ul className="flex flex-col gap-1">
                  {protocolPushCommands.map((cmd) => {
                    const isAdded = addedProtocolPushCommands?.has(cmd) === true;
                    return (
                      <li key={cmd} className="flex items-center justify-between gap-2">
                        <span className="break-all font-mono text-[11px] text-foreground">{cmd}</span>
                        {isAdded && (
                          <Chip size="sm" variant="soft" color="danger" className="h-4 shrink-0 px-1.5 text-[10px]">
                            新增
                          </Chip>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function PluginRow({
  item,
  hasConfig,
  developerMode,
  rendererError,
  updateState,
  toggling,
  reloading,
  updatingBusy,
  onToggle,
  onReload,
  onCheckUpdate,
  onApplyUpdate,
  onCancelUpdate,
  onOpenDetails,
  onOpenConfig,
  onRequestUninstall,
}: {
  item: ExtensionSnapshot;
  hasConfig?: boolean;
  developerMode: boolean;
  rendererError?: string;
  updateState?: PluginUpdateItemState;
  toggling: boolean;
  reloading?: boolean;
  updatingBusy?: boolean;
  onToggle: (enabled: boolean) => void;
  onReload?: () => void;
  onCheckUpdate?: () => void;
  onApplyUpdate?: () => void;
  onCancelUpdate?: () => void;
  onOpenDetails: () => void;
  onOpenConfig?: () => void;
  onRequestUninstall?: () => void;
}) {
  const { manifest, enabled, status } = item;
  const effectiveError = item.error ?? rendererError;
  const hasError = status === 'error' || rendererError !== undefined;
  const isExternal = manifest.source === 'external';
  const canCheckUpdate = isExternal && !item.devLink && manifest.update !== undefined;
  const capabilities = isExternal ? capabilitiesOf(manifest) : [];
  const elevatedCapabilities = capabilities.filter((cap) => cap.elevated);
  const standardPermissions = capabilities.filter((cap) => !cap.elevated && cap.key !== 'renderer');
  const hasPermissionSummary = elevatedCapabilities.length > 0 || standardPermissions.length > 0;
  const updateAvailable = updateState?.kind === 'available' ? updateState : undefined;
  const updateDownloading = updateState?.kind === 'downloading' ? updateState : undefined;
  const updateChecking = updateState?.kind === 'checking';
  const updateIncompatible = updateState?.kind === 'incompatible' ? updateState : undefined;
  const updateError = updateState?.kind === 'error' ? updateState : undefined;

  const copyId = () => {
    void navigator.clipboard.writeText(manifest.id).then(
      () => toast('已复制插件 ID'),
      () => toast.danger('复制失败'),
    );
  };

  return (
    <div className="flex flex-col gap-1.5 px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <PluginIconBadge manifest={manifest} devLink={item.devLink} watching={item.watching} showTitle />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={onOpenDetails}
                className="cursor-pointer truncate rounded-sm text-left font-medium text-foreground text-sm outline-none hover:underline hover:underline-offset-2 focus-visible:ring-2 focus-visible:ring-focus"
              >
                {manifest.name}
              </button>
              {isExternal && updateAvailable ? (
                <button
                  type="button"
                  onClick={onOpenDetails}
                  title="查看更新说明"
                  className="shrink-0 cursor-pointer rounded-md bg-accent-soft px-1.5 py-0.5 font-mono text-[11px] text-accent-soft-foreground tabular-nums outline-none transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-focus"
                >
                  v{manifest.version} → v{updateAvailable.latestVersion}
                </button>
              ) : isExternal ? (
                <span className="shrink-0 font-mono text-[11px] text-muted">v{manifest.version}</span>
              ) : null}
              {hasError && (
                <Chip size="sm" variant="soft" color="danger" className="h-5 shrink-0 px-2 text-[11px]">
                  异常
                </Chip>
              )}
            </div>
            {isExternal
              ? hasPermissionSummary && (
                  <div className="flex min-h-4 flex-wrap items-center gap-1.5">
                    {elevatedCapabilities.map(({ key, icon: CapIcon, label }) => (
                      <Tooltip key={key} delay={300}>
                        <Tooltip.Trigger
                          role="img"
                          aria-label={label}
                          className="inline-flex items-center rounded-sm text-danger outline-none focus-visible:ring-2 focus-visible:ring-focus"
                        >
                          <CapIcon className="size-3.5" aria-hidden="true" />
                        </Tooltip.Trigger>
                        <Tooltip.Content placement="top" className="text-xs">
                          {label}
                        </Tooltip.Content>
                      </Tooltip>
                    ))}
                    {standardPermissions.length > 0 && (
                      <button
                        type="button"
                        onClick={onOpenDetails}
                        title={standardPermissions.map((cap) => cap.label).join('、')}
                        className="cursor-pointer rounded-sm text-muted text-xs tabular-nums outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus"
                      >
                        {elevatedCapabilities.length > 0
                          ? `+${standardPermissions.length} 个权限`
                          : `${standardPermissions.length} 个权限`}
                      </button>
                    )}
                  </div>
                )
              : manifest.description && <p className="truncate text-muted text-xs">{manifest.description}</p>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {updateDownloading ? (
            <div className="mr-1 flex items-center gap-1.5">
              <span className="font-mono text-[11px] text-muted tabular-nums">
                {updateDownloading.stage === 'verifying' ? '校验中' : `${updateDownloading.progress}%`}
              </span>
              {updateDownloading.stage === 'downloading' && onCancelUpdate && (
                <Button variant="ghost" size="sm" onPress={onCancelUpdate} className="h-7 px-2 text-xs text-muted">
                  取消
                </Button>
              )}
            </div>
          ) : updateAvailable && onApplyUpdate ? (
            <Button
              variant="secondary"
              size="sm"
              isDisabled={updatingBusy}
              onPress={onApplyUpdate}
              className="mr-1 h-7 gap-1 px-2.5 text-xs"
            >
              <Download className="size-3" aria-hidden="true" />
              更新
            </Button>
          ) : updateChecking ? (
            <Spinner size="sm" className="mr-1.5" />
          ) : null}
          {hasConfig && onOpenConfig && (
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              aria-label={`配置${manifest.name}`}
              onPress={onOpenConfig}
              className="size-8 rounded-full text-muted hover:text-foreground"
            >
              <Settings className="size-4" aria-hidden="true" />
            </Button>
          )}
          {isExternal && onRequestUninstall && (
            <Dropdown>
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                isPending={reloading}
                aria-label={`${manifest.name}更多操作`}
                className="size-8 rounded-full text-muted hover:text-foreground"
              >
                <Ellipsis className="size-4" aria-hidden="true" />
              </Button>
              <Dropdown.Popover placement="bottom end" offset={4} className="app-no-drag min-w-36 rounded-xl">
                <Dropdown.Menu
                  aria-label={`${manifest.name}操作`}
                  className="gap-0.5"
                  onAction={(key) => {
                    if (key === 'check-update') onCheckUpdate?.();
                    if (key === 'reload') onReload?.();
                    if (key === 'copy-id') copyId();
                    if (key === 'uninstall') onRequestUninstall();
                  }}
                >
                  {canCheckUpdate && onCheckUpdate && (
                    <ContextMenuItem id="check-update" icon={<ArrowUpCircle className="size-3.5" />} label="检查更新" />
                  )}
                  {developerMode && onReload && (
                    <ContextMenuItem id="reload" icon={<RefreshCw className="size-3.5" />} label="重载插件" />
                  )}
                  {developerMode && (
                    <ContextMenuItem id="copy-id" icon={<Copy className="size-3.5" />} label="复制插件 ID" />
                  )}
                  {(canCheckUpdate || developerMode) && <Separator />}
                  <ContextMenuItem
                    id="uninstall"
                    variant="danger"
                    icon={<Trash2 className="size-3.5" />}
                    label={item.devLink ? '移除开发链接' : '卸载插件'}
                  />
                </Dropdown.Menu>
              </Dropdown.Popover>
            </Dropdown>
          )}
          <Switch
            aria-label={manifest.name}
            isSelected={enabled}
            isDisabled={toggling || updateDownloading !== undefined}
            onChange={onToggle}
            className="ml-0.5 shrink-0"
          >
            <Switch.Content>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
            </Switch.Content>
          </Switch>
        </div>
      </div>
      {effectiveError && <p className="pl-11 text-danger text-xs">{effectiveError}</p>}
      {updateIncompatible && (
        <div className="flex items-center gap-2 pl-11 text-muted text-xs">
          <span className="min-w-0 flex-1">
            发现 <span className="font-mono">v{updateIncompatible.latestVersion}</span>：{updateIncompatible.reason}
          </span>
          <button
            type="button"
            onClick={onOpenDetails}
            className="shrink-0 cursor-pointer text-foreground underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-focus"
          >
            详情
          </button>
        </div>
      )}
      {updateError && (
        <div className="flex items-center gap-2 pl-11 text-xs">
          <span className="min-w-0 flex-1 text-danger">{updateError.message}</span>
          {(updateError.stage === 'check' ? onCheckUpdate : onApplyUpdate) && (
            <Button
              variant="secondary"
              size="sm"
              isDisabled={updatingBusy}
              onPress={updateError.stage === 'check' ? onCheckUpdate : onApplyUpdate}
              className="h-6 shrink-0 px-2 text-[11px]"
            >
              重试
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function PluginDetailsDialog({
  item,
  rendererError,
  updateState,
  onOpenDir,
  onApplyUpdate,
  onOpenLink,
  onClose,
}: {
  item: ExtensionSnapshot | undefined;
  rendererError?: string;
  updateState?: PluginUpdateItemState;
  onOpenDir?: () => void;
  onApplyUpdate?: () => void;
  onOpenLink?: (url: string) => void;
  onClose: () => void;
}) {
  const lastRef = useRef<{
    item: ExtensionSnapshot;
    rendererError?: string;
    updateState?: PluginUpdateItemState;
  }>(undefined);
  if (item) lastRef.current = { item, rendererError, updateState };
  const active = item ? { item, rendererError, updateState } : lastRef.current;
  const manifest = active?.item.manifest;
  const effectiveError = active ? (active.item.error ?? active.rendererError) : undefined;
  const activeUpdate = active?.updateState;
  const availableUpdate = activeUpdate?.kind === 'available' ? activeUpdate : undefined;
  const incompatibleUpdate = activeUpdate?.kind === 'incompatible' ? activeUpdate : undefined;
  const releaseUrl = availableUpdate?.releaseUrl ?? incompatibleUpdate?.releaseUrl;

  return (
    <Modal.Backdrop
      isOpen={item !== undefined}
      onOpenChange={(open) => !open && onClose()}
      isDismissable
      className="app-no-drag"
    >
      <Modal.Container>
        <Modal.Dialog className="w-96 max-w-[calc(100vw-2rem)]">
          <Modal.Header>
            <Modal.Heading>插件详情</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex max-h-[calc(100vh-10rem)] flex-col gap-3 overflow-y-auto pt-1 pb-5 text-foreground">
            {active && manifest && (
              <>
                <PluginManifestPreview
                  manifest={manifest}
                  capabilitiesHeading="所需权限与能力"
                  emptyCapabilitiesText="无需额外权限"
                  devLink={active.item.devLink}
                  watching={active.item.watching}
                  devDir={active.item.devLink ? active.item.devDir : undefined}
                  onOpenDir={active.item.devLink && active.item.devDir ? onOpenDir : undefined}
                  onOpenLink={onOpenLink}
                  footer={
                    effectiveError ? (
                      <p className="border-separator border-t pt-2 text-danger leading-relaxed">{effectiveError}</p>
                    ) : undefined
                  }
                />
                {(availableUpdate || incompatibleUpdate) && (
                  <div className="flex flex-col gap-2 rounded-xl border border-separator bg-default/40 px-3 py-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground">
                        {availableUpdate ? '发现新版本' : '新版本不兼容'}
                      </span>
                      <span className="font-mono text-accent-soft-foreground tabular-nums">
                        v{manifest.version} → v{(availableUpdate ?? incompatibleUpdate)?.latestVersion}
                      </span>
                    </div>
                    {incompatibleUpdate && <p className="text-danger leading-relaxed">{incompatibleUpdate.reason}</p>}
                    {availableUpdate?.assetSize !== undefined && availableUpdate.assetSize > 0 && (
                      <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
                        <span>安装包大小</span>
                        <span className="font-mono tabular-nums">{fileSize(availableUpdate.assetSize)}</span>
                      </div>
                    )}
                    {availableUpdate?.changelog && (
                      <div className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-separator bg-surface px-2.5 py-2 text-muted text-xs leading-relaxed">
                        {availableUpdate.changelog}
                      </div>
                    )}
                    <div className="flex items-center justify-end gap-2 pt-0.5">
                      {releaseUrl && onOpenLink && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onPress={() => onOpenLink(releaseUrl)}
                          className="h-7 gap-1 px-2 text-xs text-muted hover:text-foreground"
                        >
                          查看发布页
                          <ArrowUpRight className="size-3.5" aria-hidden="true" />
                        </Button>
                      )}
                      {availableUpdate && onApplyUpdate && (
                        <Button
                          variant="primary"
                          size="sm"
                          onPress={() => {
                            onClose();
                            onApplyUpdate();
                          }}
                          className="h-7 gap-1 px-2.5 text-xs"
                        >
                          <Download className="size-3" aria-hidden="true" />
                          立即更新
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

function PluginConfigDialog({
  item,
  customPanel,
  onClose,
  onUpdateConfig,
}: {
  item: ExtensionSnapshot | undefined;
  customPanel: SettingsPanelRenderer | undefined;
  onClose: () => void;
  onUpdateConfig: (id: string, patch: Record<string, unknown>) => Promise<void>;
}) {
  const canRender = item !== undefined && (customPanel !== undefined || hasDeclarativeConfigSchema(item));
  const lastRef = useRef<{
    item: ExtensionSnapshot;
    customPanel: SettingsPanelRenderer | undefined;
  }>(undefined);
  if (canRender && item) {
    lastRef.current = { item, customPanel };
  }
  const active = canRender && item ? { item, customPanel } : lastRef.current;
  const isOpen = canRender;

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container>
        <Modal.Dialog className="w-96 max-w-[calc(100vw-2rem)]">
          <Modal.Header>
            <Modal.Heading>{active?.item.manifest.name}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="max-h-[calc(100vh-10rem)] overflow-y-auto pt-1 pb-5 text-foreground">
            {active?.customPanel ? (
              <ExtensionErrorBoundary extensionId={active.item.manifest.id}>
                {active.customPanel({
                  config: active.item.config,
                  updateConfig: (patch) => onUpdateConfig(active.item.manifest.id, patch),
                })}
              </ExtensionErrorBoundary>
            ) : active?.item.manifest.configSchema ? (
              <PluginConfigSchemaForm
                extensionId={active.item.manifest.id}
                schema={active.item.manifest.configSchema}
                config={active.item.config}
                updateConfig={(patch) => onUpdateConfig(active.item.manifest.id, patch)}
              />
            ) : null}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

function InstallPluginDialog({
  preview,
  pending,
  error,
  onOpenLink,
  onCancel,
  onConfirm,
}: {
  preview: ExternalPluginInstallPreview | undefined;
  pending: boolean;
  error: string | undefined;
  onOpenLink?: (url: string) => void;
  onCancel: () => void;
  onConfirm: (token: string) => void;
}) {
  const lastRef = useRef<ExternalPluginInstallPreview>(undefined);
  if (preview) lastRef.current = preview;
  const active = preview ?? lastRef.current;
  const manifest = active?.manifest;
  const isDevLink = active?.mode === 'dev-link';
  const isUpdate = active?.mode === 'update';
  const isReplacing = active?.replacingVersion !== undefined;
  const diff = active?.updateDiff;

  const addedCapabilityKeys = new Set<string>();
  const addedProtocolCommands = new Set<string>();
  const addedProtocolPushCommands = new Set<string>();
  if (diff) {
    if (diff.addedMainEntry) addedCapabilityKeys.add('main');
    for (const perm of diff.addedPermissions) addedCapabilityKeys.add(perm);
    for (const cmd of diff.addedProtocolCommands ?? []) addedProtocolCommands.add(cmd);
    for (const cmd of diff.addedProtocolPushCommands ?? []) addedProtocolPushCommands.add(cmd);
  }
  const previousUpdateInfo = diff?.previousUpdate ? updateSourceSummary(diff.previousUpdate) : undefined;
  const nextUpdateInfo = manifest?.update ? updateSourceSummary(manifest.update) : undefined;
  const sourceRepoMismatch =
    Boolean(active?.sourceGitHubRepo) &&
    manifest?.update?.provider === 'github-release' &&
    manifest.update.repo.toLowerCase() !== active?.sourceGitHubRepo?.toLowerCase();

  return (
    <AlertDialog.Backdrop
      isOpen={preview !== undefined}
      onOpenChange={(open) => !open && !pending && onCancel()}
      isDismissable={!pending}
      isKeyboardDismissDisabled={pending}
      className="app-no-drag"
    >
      <AlertDialog.Container>
        <AlertDialog.Dialog className="w-96 max-w-[calc(100vw-2rem)]">
          <AlertDialog.Header>
            <AlertDialog.Icon status="danger">
              <TriangleAlert className="size-5" aria-hidden="true" />
            </AlertDialog.Icon>
            <AlertDialog.Heading>
              {isUpdate
                ? '确认插件变更并更新？'
                : isDevLink
                  ? '链接本地开发插件？'
                  : isReplacing
                    ? '覆盖安装外部插件？'
                    : '安装外部插件？'}
            </AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body className="flex max-h-[calc(100vh-14rem)] flex-col gap-3 overflow-y-auto">
            <div className="flex items-start gap-2.5 rounded-xl border border-danger/30 bg-danger-soft px-3 py-2.5 text-danger-soft-foreground text-xs leading-relaxed">
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
              <div className="flex flex-col gap-0.5">
                <p className="font-semibold">{isUpdate ? '新版本包含高风险变更' : '外部插件代码不受信任'}</p>
                <p className="opacity-90">
                  {isUpdate
                    ? '本次更新新增了权限或底层协议命令、引入了后台本地代码，或变更了更新源。请确认来源可信后再继续。'
                    : 'Cecilia 不会审查外部插件。恶意代码可能窃取账号与本地数据，甚至对计算机造成破坏，请仅安装来源完全可信的插件。'}
                </p>
              </div>
            </div>
            {diff?.updateSourceChanged && (
              <div className="flex flex-col gap-1.5 rounded-xl border border-warning/35 bg-warning-soft/50 px-3 py-2.5 text-warning-soft-foreground text-xs">
                <p className="font-semibold">更新源已变更</p>
                <div className="flex flex-col gap-1 text-[11px]">
                  <span className="break-all font-mono opacity-80">
                    原：{previousUpdateInfo ? previousUpdateInfo.target : '无'}
                  </span>
                  <span className="break-all font-mono font-medium">
                    新：{nextUpdateInfo ? nextUpdateInfo.target : '已移除更新源'}
                  </span>
                </div>
              </div>
            )}
            {sourceRepoMismatch && active?.sourceGitHubRepo && manifest?.update?.provider === 'github-release' && (
              <div className="flex flex-col gap-1.5 rounded-xl border border-warning/35 bg-warning-soft/50 px-3 py-2.5 text-warning-soft-foreground text-xs">
                <p className="font-semibold">更新源与安装仓库不一致</p>
                <div className="flex flex-col gap-1 text-[11px]">
                  <span className="break-all font-mono opacity-80">来源仓库：{active.sourceGitHubRepo}</span>
                  <span className="break-all font-mono font-medium">声明更新源：{manifest.update.repo}</span>
                </div>
              </div>
            )}
            {active && manifest && (
              <PluginManifestPreview
                manifest={manifest}
                iconDataUrl={active.iconDataUrl}
                capabilitiesHeading={isUpdate ? '更新后的权限与能力' : '将获得的能力'}
                capabilitiesOverrides={{
                  hasMainEntry: active.hasMainEntry,
                  hasRendererEntry: active.hasRendererEntry,
                }}
                addedCapabilityKeys={addedCapabilityKeys.size > 0 ? addedCapabilityKeys : undefined}
                addedProtocolCommands={addedProtocolCommands.size > 0 ? addedProtocolCommands : undefined}
                addedProtocolPushCommands={addedProtocolPushCommands.size > 0 ? addedProtocolPushCommands : undefined}
                devLink={isDevLink}
                devDir={isDevLink ? active.sourceDir : undefined}
                onOpenLink={onOpenLink}
                footer={
                  active.replacingVersion ? (
                    <div className="flex items-center justify-between gap-2 border-separator border-t pt-2 text-warning-soft-foreground">
                      <span>
                        {isUpdate ? (
                          <>
                            将从 <span className="font-mono">v{active.replacingVersion}</span> 更新至{' '}
                            <span className="font-mono">v{manifest.version}</span>
                          </>
                        ) : (
                          <>
                            将覆盖已安装的 <span className="font-mono">v{active.replacingVersion}</span>
                          </>
                        )}
                      </span>
                      {active.releaseUrl && onOpenLink && (
                        <button
                          type="button"
                          onClick={() => active.releaseUrl && onOpenLink(active.releaseUrl)}
                          className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 text-[11px] text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-focus"
                        >
                          发布页
                          <ArrowUpRight className="size-3" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  ) : undefined
                }
              />
            )}
            {error && <p className="text-danger text-xs">{error}</p>}
          </AlertDialog.Body>
          <AlertDialog.Footer>
            <Button variant="secondary" autoFocus onPress={onCancel} isDisabled={pending}>
              取消
            </Button>
            <Button variant="danger" isPending={pending} onPress={() => active && onConfirm(active.token)}>
              {isUpdate ? '信任并更新' : isDevLink ? '信任并链接' : isReplacing ? '信任并覆盖' : '信任并安装'}
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}

function formatPublishDate(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return undefined;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function InstallFromGitHubDialog({
  isOpen,
  onClose,
  onOpenLink,
  onPrepared,
}: {
  isOpen: boolean;
  onClose: () => void;
  onOpenLink?: (url: string) => void;
  onPrepared: (preview: ExternalPluginInstallPreview) => void;
}) {
  const [repoInput, setRepoInput] = useState('');
  const [includePrerelease, setIncludePrerelease] = useState(false);
  const [preview, setPreview] = useState<GitHubPluginPreview>();
  const [selectedAsset, setSelectedAsset] = useState('');

  const inspectMutation = useMutation(
    shell.extensions.inspectGitHubPlugin.mutationOptions({
      onSuccess: (data) => {
        setPreview(data);
        setSelectedAsset(data.assets[0]?.name ?? '');
      },
    }),
  );

  const prepareMutation = useMutation(
    shell.extensions.prepareInstallFromGitHub.mutationOptions({
      onSuccess: (installPreview) => {
        onClose();
        onPrepared(installPreview);
      },
    }),
  );

  const resetInspect = inspectMutation.reset;
  const resetPrepare = prepareMutation.reset;

  useEffect(() => {
    if (!isOpen) {
      setRepoInput('');
      setIncludePrerelease(false);
      setPreview(undefined);
      setSelectedAsset('');
      resetInspect();
      resetPrepare();
    }
  }, [isOpen, resetInspect, resetPrepare]);

  const busy = inspectMutation.isPending || prepareMutation.isPending;
  const parsedInput = parseGitHubPluginInput(repoInput);
  const activeAsset = preview?.assets.find((asset) => asset.name === selectedAsset) ?? preview?.assets[0];
  const errorText = prepareMutation.error
    ? errorMessage(prepareMutation.error)
    : inspectMutation.error
      ? errorMessage(inspectMutation.error)
      : undefined;
  const publishedDate = formatPublishDate(preview?.publishedAt);

  const handleInspect = () => {
    const trimmed = repoInput.trim();
    if (!trimmed || busy) return;
    prepareMutation.reset();
    inspectMutation.mutate({ repo: trimmed, includePrerelease });
  };

  const handleDownload = () => {
    if (!preview || !activeAsset || busy) return;
    prepareMutation.mutate({
      repo: preview.repo,
      tag: preview.tag,
      assetName: activeAsset.name,
      includePrerelease,
    });
  };

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => !open && !prepareMutation.isPending && onClose()}
      isDismissable={!prepareMutation.isPending}
      isKeyboardDismissDisabled={prepareMutation.isPending}
      className="app-no-drag"
    >
      <Modal.Container>
        <Modal.Dialog className="w-104 max-w-[calc(100vw-2rem)]">
          <Modal.Header>
            <Modal.Heading>从 GitHub 安装插件</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex max-h-[calc(100vh-14rem)] flex-col gap-3 overflow-y-auto pt-1 pb-2 text-foreground">
            <form
              className="flex flex-col gap-2.5"
              onSubmit={(event) => {
                event.preventDefault();
                handleInspect();
              }}
              noValidate
            >
              <div className="flex items-end gap-2">
                <TextField
                  variant="secondary"
                  value={repoInput}
                  isDisabled={prepareMutation.isPending}
                  onChange={(value) => {
                    setRepoInput(value);
                    setPreview(undefined);
                    setSelectedAsset('');
                    inspectMutation.reset();
                    prepareMutation.reset();
                  }}
                  className="min-w-0 flex-1"
                >
                  <Label className="font-medium text-xs">GitHub 仓库</Label>
                  <Input
                    autoFocus
                    spellCheck={false}
                    placeholder="owner/repo 或仓库链接"
                    className="font-mono text-xs"
                  />
                </TextField>
                {preview && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    aria-label="重新获取"
                    isPending={inspectMutation.isPending}
                    isDisabled={prepareMutation.isPending}
                    onPress={handleInspect}
                    className="size-9 shrink-0 rounded-xl text-muted hover:text-foreground"
                  >
                    <RefreshCw className={`size-4 ${inspectMutation.isPending ? 'animate-spin' : ''}`} />
                  </Button>
                )}
              </div>

              <Checkbox
                variant="secondary"
                isSelected={includePrerelease}
                isDisabled={busy}
                onChange={(checked) => {
                  setIncludePrerelease(checked);
                  setPreview(undefined);
                  setSelectedAsset('');
                  inspectMutation.reset();
                  prepareMutation.reset();
                }}
              >
                <Checkbox.Content>
                  <Checkbox.Control>
                    <Checkbox.Indicator />
                  </Checkbox.Control>
                  <Label className="text-muted text-xs">包含预发布版本</Label>
                </Checkbox.Content>
              </Checkbox>
            </form>

            {preview && (
              <div className="flex flex-col gap-2.5 rounded-xl border border-separator bg-default/40 px-3.5 py-3 text-xs">
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      {onOpenLink ? (
                        <button
                          type="button"
                          onClick={() => onOpenLink(preview.repoUrl)}
                          title={preview.repo}
                          className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-sm font-medium font-mono text-foreground text-sm hover:underline focus-visible:ring-2 focus-visible:ring-focus"
                        >
                          <span className="truncate">{preview.repo}</span>
                          <ArrowUpRight className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
                        </button>
                      ) : (
                        <p className="truncate font-medium font-mono text-foreground text-sm">{preview.repo}</p>
                      )}
                    </div>
                    {preview.stars !== undefined && (
                      <span className="inline-flex shrink-0 items-center gap-1 text-muted tabular-nums">
                        <Star className="size-3" aria-hidden="true" />
                        {preview.stars}
                      </span>
                    )}
                  </div>
                  {preview.description && (
                    <p className="line-clamp-2 text-muted text-xs leading-relaxed">{preview.description}</p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 border-separator border-t pt-2.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {onOpenLink ? (
                      <button
                        type="button"
                        onClick={() => onOpenLink(preview.releaseUrl)}
                        className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-sm font-medium font-mono text-foreground tabular-nums hover:underline focus-visible:ring-2 focus-visible:ring-focus"
                      >
                        <span className="truncate">{preview.tag}</span>
                        <ArrowUpRight className="size-3 shrink-0 text-muted" aria-hidden="true" />
                      </button>
                    ) : (
                      <span className="truncate font-medium font-mono text-foreground tabular-nums">{preview.tag}</span>
                    )}
                    {preview.prerelease && (
                      <Chip size="sm" variant="soft" color="warning" className="h-5 shrink-0 px-2 text-[11px]">
                        预发布
                      </Chip>
                    )}
                  </div>
                  {publishedDate && <span className="shrink-0 font-mono text-muted tabular-nums">{publishedDate}</span>}
                </div>

                {preview.installedPlugin && (
                  <div className="rounded-lg bg-accent-soft px-2.5 py-1.5 text-accent-soft-foreground">
                    已安装 {preview.installedPlugin.name}{' '}
                    <span className="font-mono tabular-nums">v{preview.installedPlugin.version}</span>
                  </div>
                )}

                {preview.assets.length === 1 && activeAsset ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-separator bg-surface px-2.5 py-2">
                    <span className="flex min-w-0 items-center gap-1.5 font-mono text-foreground">
                      <FileArchive className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
                      <span className="truncate">{activeAsset.name}</span>
                    </span>
                    {activeAsset.size > 0 && (
                      <span className="shrink-0 font-mono text-muted tabular-nums">{fileSize(activeAsset.size)}</span>
                    )}
                  </div>
                ) : (
                  <Select
                    variant="secondary"
                    value={activeAsset?.name ?? ''}
                    isDisabled={prepareMutation.isPending}
                    onChange={(next) => {
                      if (typeof next === 'string') setSelectedAsset(next);
                    }}
                  >
                    <Label className="font-medium text-xs">选择安装包</Label>
                    <Select.Trigger>
                      <Select.Value />
                      <Select.Indicator />
                    </Select.Trigger>
                    <Select.Popover className="app-no-drag">
                      <ListBox>
                        {preview.assets.map((asset) => (
                          <ListBox.Item key={asset.name} id={asset.name} textValue={asset.name}>
                            <div className="flex w-full items-center justify-between gap-3">
                              <span className="truncate font-mono text-xs">{asset.name}</span>
                              {asset.size > 0 && (
                                <span className="shrink-0 font-mono text-muted text-xs tabular-nums">
                                  {fileSize(asset.size)}
                                </span>
                              )}
                            </div>
                            <ListBox.ItemIndicator />
                          </ListBox.Item>
                        ))}
                      </ListBox>
                    </Select.Popover>
                  </Select>
                )}
              </div>
            )}

            {errorText && (
              <div className="flex flex-col items-start gap-1.5">
                <p className="text-danger text-xs leading-relaxed">{errorText}</p>
                {parsedInput && onOpenLink && (
                  <button
                    type="button"
                    onClick={() => onOpenLink(`https://github.com/${parsedInput.repo}/releases`)}
                    className="inline-flex cursor-pointer items-center gap-0.5 text-muted text-xs hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-focus"
                  >
                    在浏览器打开 Releases 手动下载
                    <ArrowUpRight className="size-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="secondary" onPress={onClose} isDisabled={prepareMutation.isPending}>
              取消
            </Button>
            {preview ? (
              <Button
                variant="primary"
                isPending={prepareMutation.isPending}
                isDisabled={!activeAsset || inspectMutation.isPending}
                onPress={handleDownload}
              >
                <Download className="size-3.5" aria-hidden="true" />
                下载
              </Button>
            ) : (
              <Button
                variant="primary"
                isPending={inspectMutation.isPending}
                isDisabled={!repoInput.trim()}
                onPress={handleInspect}
              >
                查看
              </Button>
            )}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

function UninstallPluginDialog({
  item,
  pending,
  error,
  onClose,
  onConfirm,
}: {
  item: ExtensionSnapshot | undefined;
  pending: boolean;
  error: string | undefined;
  onClose: () => void;
  onConfirm: (id: string) => void;
}) {
  const lastRef = useRef<ExtensionSnapshot>(undefined);
  if (item) lastRef.current = item;
  const active = item ?? lastRef.current;
  const isDevLink = active?.devLink === true;

  return (
    <AlertDialog.Backdrop
      isOpen={item !== undefined}
      onOpenChange={(open) => !open && !pending && onClose()}
      isDismissable={!pending}
      isKeyboardDismissDisabled={pending}
      className="app-no-drag"
    >
      <AlertDialog.Container>
        <AlertDialog.Dialog className="w-80">
          <AlertDialog.Header>
            <AlertDialog.Heading>{isDevLink ? '移除开发链接？' : '卸载插件？'}</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body>
            <p>
              {isDevLink
                ? `将取消「${active?.manifest.name}」的本地目录链接，不会删除本地目录中的文件。`
                : `将从插件目录移除「${active?.manifest.name}」，此操作无法撤销。`}
            </p>
            {error && <p className="mt-2 text-danger text-xs">{error}</p>}
          </AlertDialog.Body>
          <AlertDialog.Footer>
            <Button variant="secondary" autoFocus onPress={onClose} isDisabled={pending}>
              取消
            </Button>
            <Button variant="danger" isPending={pending} onPress={() => active && onConfirm(active.manifest.id)}>
              {isDevLink ? '移除链接' : '卸载'}
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}

function ProtocolPacketsWarningDialog({
  isOpen,
  pending,
  onCancel,
  onConfirm,
}: {
  isOpen: boolean;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [acknowledged, setAcknowledged] = useState(false);

  useEffect(() => {
    if (!isOpen) setAcknowledged(false);
  }, [isOpen]);

  return (
    <AlertDialog.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => !open && !pending && onCancel()}
      isDismissable={!pending}
      isKeyboardDismissDisabled={pending}
      className="app-no-drag"
    >
      <AlertDialog.Container>
        <AlertDialog.Dialog className="w-[26rem] max-w-[calc(100vw-2rem)]">
          <AlertDialog.Header>
            <AlertDialog.Icon status="danger">
              <TriangleAlert className="size-5" aria-hidden="true" />
            </AlertDialog.Icon>
            <AlertDialog.Heading>启用插件底层协议收发？</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body className="flex flex-col gap-3">
            <div className="rounded-xl border border-danger/30 bg-danger-soft px-3.5 py-3 text-danger-soft-foreground text-xs leading-relaxed">
              <ul className="flex list-disc flex-col gap-1.5 pl-4 opacity-90">
                <li>插件可直接向 QQ 服务器收发声明过的底层协议包，异常或高频调用可能触发账号风控、下线或冻结。</li>
                <li>
                  Cecilia
                  会硬性拦截已知登录凭据与系统敏感通道，但无法穷举全部协议命令的风险，仅应信任你审查过来源的插件。
                </li>
                <li>绕过常规接口的协议操作可能导致本地消息或状态与服务端不同步。</li>
              </ul>
            </div>
            <Checkbox isSelected={acknowledged} onChange={setAcknowledged} isDisabled={pending}>
              <Checkbox.Content className="items-start">
                <Checkbox.Control className="mt-0.5">
                  <Checkbox.Indicator />
                </Checkbox.Control>
                <Label className="cursor-pointer font-normal text-foreground text-xs leading-relaxed">
                  我已了解可能带来的账号风控与安全风险，确认启用
                </Label>
              </Checkbox.Content>
            </Checkbox>
          </AlertDialog.Body>
          <AlertDialog.Footer>
            <Button variant="secondary" autoFocus onPress={onCancel} isDisabled={pending}>
              取消
            </Button>
            <Button variant="danger" isDisabled={!acknowledged} isPending={pending} onPress={onConfirm}>
              确认启用
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}

/** Settings section for managing bundled and external Cecilia plugins. */
export default function PluginsSection() {
  const stateQuery = useQuery(shell.extensions.state.queryOptions());
  const updatesQuery = useQuery(shell.extensions.updateState.queryOptions());
  const prefsQuery = useQuery(shell.prefs.get.queryOptions());
  const backendQuery = useQuery(shell.backend.state.queryOptions());
  const openExternalLink = useExternalLink();
  const developerMode = prefsQuery.data?.developerMode ?? false;
  const allowPluginProtocolPackets = prefsQuery.data?.allowPluginProtocolPackets ?? false;
  const backend = backendQuery.data;
  const rendererErrors = useRendererExtensionErrors();
  const settingsPanels = useSettingsPanels();
  const [detailsId, setDetailsId] = useState<string>();
  const [configuringId, setConfiguringId] = useState<string>();
  const [uninstallingItem, setUninstallingItem] = useState<ExtensionSnapshot>();
  const [pendingInstall, setPendingInstall] = useState<ExternalPluginInstallPreview>();
  const [protocolWarningOpen, setProtocolWarningOpen] = useState(false);
  const [githubDialogOpen, setGithubDialogOpen] = useState(false);
  const [droppingZip, setDroppingZip] = useState(false);
  const [batchUpdating, setBatchUpdating] = useState(false);
  const batchQueueRef = useRef<string[]>([]);
  const drainBatchQueueRef = useRef<() => Promise<void>>(async () => {});

  const updatePrefs = useMutation(
    shell.prefs.update.mutationOptions({
      onSuccess: (next) => {
        queryClient.setQueryData(shell.prefs.get.queryKey(), next);
        setProtocolWarningOpen(false);
      },
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );

  const setEnabled = useMutation(
    shell.extensions.setEnabled.mutationOptions({
      onSuccess: (next) => {
        queryClient.setQueryData(shell.extensions.state.queryKey(), next);
        syncExtensionsState(next);
      },
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const updateConfig = useMutation(
    shell.extensions.updateConfig.mutationOptions({
      onSuccess: (next) => {
        queryClient.setQueryData(shell.extensions.state.queryKey(), next);
        syncExtensionsState(next);
      },
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const reloadExternal = useMutation(
    shell.extensions.reload.mutationOptions({
      onSuccess: (next) => {
        queryClient.setQueryData(shell.extensions.state.queryKey(), next);
        syncExtensionsState(next);
        toast('已重新扫描外部插件');
      },
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const reloadOne = useMutation(
    shell.extensions.reloadOne.mutationOptions({
      onSuccess: (next, variables) => {
        queryClient.setQueryData(shell.extensions.state.queryKey(), next);
        syncExtensionsState(next);
        const reloaded = next.items.find((entry) => entry.manifest.id === variables.id);
        if (reloaded?.status === 'error') {
          toast.danger(reloaded.error ?? '重载插件失败');
        } else {
          toast(`已重载「${reloaded?.manifest.name ?? variables.id}」`);
        }
      },
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const openPluginsFolder = useMutation(
    shell.extensions.openPluginsFolder.mutationOptions({
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const openPluginDir = useMutation(
    shell.extensions.openPluginDir.mutationOptions({
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const checkUpdates = useMutation(
    shell.extensions.checkUpdates.mutationOptions({
      onSuccess: (next, variables) => {
        queryClient.setQueryData(shell.extensions.updateState.queryKey(), next);
        if (variables.id) {
          const item = next.items[variables.id];
          if (item?.kind === 'up-to-date') toast('当前插件已是最新版本');
          return;
        }
        const entries = Object.values(next.items);
        const hasAvailableOrError = entries.some(
          (entry) => entry.kind === 'available' || entry.kind === 'incompatible' || entry.kind === 'error',
        );
        if (entries.length > 0 && !hasAvailableOrError) {
          toast('外部插件均已是最新版本');
        }
      },
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const applyUpdate = useMutation(
    shell.extensions.applyUpdate.mutationOptions({
      onSuccess: (result) => {
        if (result.kind === 'updated') {
          queryClient.setQueryData(shell.extensions.state.queryKey(), result.state);
          syncExtensionsState(result.state);
        }
      },
    }),
  );
  const cancelUpdate = useMutation(
    shell.extensions.cancelUpdate.mutationOptions({
      onSuccess: (next) => {
        queryClient.setQueryData(shell.extensions.updateState.queryKey(), next);
      },
    }),
  );
  const confirmInstall = useMutation(
    shell.extensions.confirmInstall.mutationOptions({
      onSuccess: (result) => {
        queryClient.setQueryData(shell.extensions.state.queryKey(), result.state);
        syncExtensionsState(result.state);
        setPendingInstall(undefined);
        void drainBatchQueueRef.current();
      },
    }),
  );
  const cancelInstall = useMutation(shell.extensions.cancelInstall.mutationOptions());

  const openInstallPreview = useCallback(
    (preview: ExternalPluginInstallPreview) => {
      confirmInstall.reset();
      setPendingInstall(preview);
    },
    [confirmInstall],
  );

  const runSingleUpdate = useCallback(
    async (id: string): Promise<'done' | 'paused'> => {
      try {
        const result = await applyUpdate.mutateAsync({ id });
        if (result.kind === 'needs-confirmation') {
          openInstallPreview(result.preview);
          return 'paused';
        }
        return 'done';
      } catch {
        // Error is surfaced inline on the plugin row via `updateState`.
        return 'done';
      }
    },
    [applyUpdate, openInstallPreview],
  );

  const drainBatchQueue = useCallback(async () => {
    if (batchQueueRef.current.length === 0) {
      setBatchUpdating(false);
      return;
    }
    setBatchUpdating(true);
    while (batchQueueRef.current.length > 0) {
      const nextId = batchQueueRef.current.shift();
      if (!nextId) break;
      const outcome = await runSingleUpdate(nextId);
      if (outcome === 'paused') {
        return;
      }
    }
    setBatchUpdating(false);
  }, [runSingleUpdate]);
  drainBatchQueueRef.current = drainBatchQueue;

  const handleUpdateAll = useCallback(
    (ids: readonly string[]) => {
      if (ids.length === 0 || batchUpdating) return;
      batchQueueRef.current = [...ids];
      void drainBatchQueue();
    },
    [batchUpdating, drainBatchQueue],
  );

  const prepareFromZip = useMutation(
    shell.extensions.prepareInstallFromZip.mutationOptions({
      onSuccess: (result) => {
        if (!result.cancelled && result.preview) openInstallPreview(result.preview);
      },
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const prepareFromZipBytes = useMutation(
    shell.extensions.prepareInstallFromZipBytes.mutationOptions({
      onSuccess: openInstallPreview,
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const prepareFromFolder = useMutation(
    shell.extensions.prepareInstallFromFolder.mutationOptions({
      onSuccess: (result) => {
        if (!result.cancelled && result.preview) openInstallPreview(result.preview);
      },
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const prepareLinkDevFolder = useMutation(
    shell.extensions.prepareLinkDevFolder.mutationOptions({
      onSuccess: (result) => {
        if (!result.cancelled && result.preview) openInstallPreview(result.preview);
      },
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const uninstall = useMutation(
    shell.extensions.uninstall.mutationOptions({
      onSuccess: (next) => {
        queryClient.setQueryData(shell.extensions.state.queryKey(), next);
        syncExtensionsState(next);
        setUninstallingItem(undefined);
      },
    }),
  );

  const handleUpdateConfig = useCallback(
    async (id: string, patch: Record<string, unknown>) => {
      await updateConfig.mutateAsync({ id, patch });
    },
    [updateConfig],
  );

  const handleDropZipFile = useCallback(
    (file: File) => {
      if (!file.name.toLowerCase().endsWith('.zip')) {
        toast.danger('请拖入 .zip 格式的插件压缩包');
        return;
      }
      if (file.size === 0) {
        toast.danger('压缩包为空');
        return;
      }
      if (file.size > maxPluginZipFileBytes) {
        toast.danger('插件压缩包过大（上限 32 MB）');
        return;
      }
      void readFileAsBase64(file)
        .then((dataBase64) => prepareFromZipBytes.mutate({ dataBase64 }))
        .catch((error: unknown) => toast.danger(errorMessage(error)));
    },
    [prepareFromZipBytes],
  );

  const preparing =
    prepareFromZip.isPending ||
    prepareFromZipBytes.isPending ||
    prepareFromFolder.isPending ||
    prepareLinkDevFolder.isPending;
  const dialogBusy =
    detailsId !== undefined ||
    configuringId !== undefined ||
    githubDialogOpen ||
    uninstallingItem !== undefined ||
    pendingInstall !== undefined ||
    preparing ||
    confirmInstall.isPending;

  useEffect(() => {
    if (dialogBusy) {
      setDroppingZip(false);
      return;
    }
    const carriesFiles = (dt: DataTransfer | null) => Boolean(dt?.types.includes('Files'));
    const onDragOver = (event: DragEvent) => {
      if (!carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      setDroppingZip(true);
    };
    const onDragLeave = (event: DragEvent) => {
      if (event.relatedTarget === null || (event.clientX === 0 && event.clientY === 0)) {
        setDroppingZip(false);
      }
    };
    const onDrop = (event: DragEvent) => {
      if (!carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      setDroppingZip(false);
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      if (files.length > 1) {
        toast.danger('一次只能安装一个插件压缩包');
        return;
      }
      const [file] = files;
      if (file) handleDropZipFile(file);
    };
    const onBlur = () => setDroppingZip(false);

    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('blur', onBlur);
    };
  }, [dialogBusy, handleDropZipFile]);

  const dismissPendingInstall = () => {
    const token = pendingInstall?.token;
    confirmInstall.reset();
    setPendingInstall(undefined);
    if (token) cancelInstall.mutate({ token });
    if (batchQueueRef.current.length > 0) {
      void drainBatchQueue();
    } else if (batchUpdating) {
      setBatchUpdating(false);
    }
  };

  const items = stateQuery.data?.items ?? [];
  const detailsItem = detailsId ? items.find((item) => item.manifest.id === detailsId) : undefined;
  const configuringItem = configuringId ? items.find((item) => item.manifest.id === configuringId) : undefined;
  const configuringPanel =
    configuringItem?.enabled && configuringItem.status === 'active'
      ? settingsPanels.get(configuringItem.manifest.id)
      : undefined;
  const configuringHasForm =
    Boolean(configuringItem?.enabled) &&
    configuringItem?.status === 'active' &&
    (configuringPanel !== undefined || hasDeclarativeConfigSchema(configuringItem));

  useEffect(() => {
    if (detailsId && !detailsItem) {
      setDetailsId(undefined);
    }
  }, [detailsId, detailsItem]);

  useEffect(() => {
    if (configuringId && !configuringHasForm) {
      setConfiguringId(undefined);
    }
  }, [configuringHasForm, configuringId]);

  if (stateQuery.isPending) {
    return (
      <div className="flex items-center justify-center py-12">
        <Spinner />
      </div>
    );
  }

  if (stateQuery.isError || !stateQuery.data) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-2xl border border-separator bg-surface p-5">
        <p className="text-danger text-sm">{errorMessage(stateQuery.error)}</p>
        <Button variant="secondary" size="sm" onPress={() => void stateQuery.refetch()}>
          重试
        </Button>
      </div>
    );
  }

  const { safeMode } = stateQuery.data;
  const updateItems = updatesQuery.data?.items ?? {};
  const checkingUpdates = updatesQuery.data?.checking === true || checkUpdates.isPending;
  const bundledGroups = groupBundledPlugins(items, rendererErrors);
  const externalItems = items.filter((item) => item.manifest.source === 'external');
  const updatableExternalItems = externalItems.filter((item) => !item.devLink && item.manifest.update !== undefined);
  const availableUpdateIds = updatableExternalItems
    .filter((item) => updateItems[item.manifest.id]?.kind === 'available')
    .map((item) => item.manifest.id);
  const togglingId = setEnabled.isPending ? setEnabled.variables?.id : undefined;
  const reloadingId = reloadOne.isPending ? reloadOne.variables?.id : undefined;
  const updatingBusy = batchUpdating || applyUpdate.isPending;

  return (
    <div className="flex flex-col gap-6">
      {safeMode && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-separator bg-surface p-4 text-sm">
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
          <div className="flex flex-col gap-0.5">
            <p className="font-medium">安全模式已启用</p>
            <p className="text-muted text-xs">
              本次启动传入了 <span className="font-mono">--no-plugins</span>，已跳过可选插件，可在此手动启用。
            </p>
          </div>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2 px-1">
          <h3 className="font-medium text-muted text-xs">外部插件</h3>
          <div className="flex items-center gap-1">
            {updatableExternalItems.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                isPending={checkingUpdates}
                isDisabled={updatingBusy}
                onPress={() => checkUpdates.mutate({})}
                className="h-7 gap-1 px-2 text-muted text-xs hover:text-foreground"
              >
                <ArrowUpCircle className="size-3.5" aria-hidden="true" />
                检查更新
              </Button>
            )}
            {availableUpdateIds.length > 1 && (
              <Button
                variant="primary"
                size="sm"
                isPending={batchUpdating}
                isDisabled={checkingUpdates}
                onPress={() => handleUpdateAll(availableUpdateIds)}
                className="h-7 gap-1 px-2.5 text-xs"
              >
                <Download className="size-3.5" aria-hidden="true" />
                全部更新
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              aria-label="打开插件目录"
              isPending={openPluginsFolder.isPending}
              onPress={() => openPluginsFolder.mutate()}
              className="size-7 rounded-lg text-muted hover:text-foreground"
            >
              <FolderOpen className="size-3.5" aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              aria-label="重新扫描插件"
              isPending={reloadExternal.isPending}
              onPress={() => reloadExternal.mutate()}
              className="size-7 rounded-lg text-muted hover:text-foreground"
            >
              <RefreshCw className={`size-3.5 ${reloadExternal.isPending ? 'animate-spin' : ''}`} aria-hidden="true" />
            </Button>
            <Dropdown>
              <Button variant="secondary" size="sm" isPending={preparing} className="h-7 gap-1 px-2.5 text-xs">
                <Plus className="size-3.5" aria-hidden="true" />
                安装插件
                <ChevronDown className="size-3 text-muted" aria-hidden="true" />
              </Button>
              <Dropdown.Popover placement="bottom end" offset={4} className="app-no-drag min-w-36 rounded-xl">
                <Dropdown.Menu
                  aria-label="选择安装方式"
                  className="gap-0.5"
                  onAction={(key) => {
                    if (key === 'github') setGithubDialogOpen(true);
                    if (key === 'zip') prepareFromZip.mutate();
                    if (key === 'folder') prepareFromFolder.mutate();
                    if (key === 'dev-link') prepareLinkDevFolder.mutate();
                  }}
                >
                  <ContextMenuItem id="github" icon={<FolderGit2 className="size-3.5" />} label="从 GitHub 安装" />
                  <ContextMenuItem id="zip" icon={<FileArchive className="size-3.5" />} label="从 ZIP 安装" />
                  <ContextMenuItem id="folder" icon={<FolderPlus className="size-3.5" />} label="从目录安装" />
                  {developerMode && (
                    <ContextMenuItem id="dev-link" icon={<Link2 className="size-3.5" />} label="链接开发目录" />
                  )}
                </Dropdown.Menu>
              </Dropdown.Popover>
            </Dropdown>
          </div>
        </div>

        {externalItems.length > 0 ? (
          <div className="divide-y divide-separator overflow-hidden rounded-2xl border border-separator bg-surface">
            {externalItems.map((item) => (
              <PluginRow
                key={item.manifest.id}
                item={item}
                developerMode={developerMode}
                rendererError={rendererErrors.get(item.manifest.id)}
                updateState={updateItems[item.manifest.id]}
                toggling={togglingId === item.manifest.id}
                reloading={reloadingId === item.manifest.id}
                updatingBusy={updatingBusy}
                onToggle={(enabled) => setEnabled.mutate({ id: item.manifest.id, enabled })}
                onReload={() => reloadOne.mutate({ id: item.manifest.id })}
                onCheckUpdate={() => checkUpdates.mutate({ id: item.manifest.id })}
                onApplyUpdate={() => void runSingleUpdate(item.manifest.id)}
                onCancelUpdate={() => cancelUpdate.mutate({ id: item.manifest.id })}
                onOpenDetails={() => setDetailsId(item.manifest.id)}
                onRequestUninstall={() => {
                  uninstall.reset();
                  setUninstallingItem(item);
                }}
              />
            ))}
          </div>
        ) : (
          <div className="rounded-2xl border border-separator bg-surface px-4 py-6 text-center text-muted text-xs">
            尚未安装外部插件，可将 ZIP 压缩包拖到此处
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="px-1 font-medium text-muted text-xs">协议与安全</h3>
        <div className="flex flex-col gap-2.5 rounded-2xl border border-separator bg-surface px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <span className="font-medium text-foreground text-sm">允许插件收发底层协议包</span>
                {allowPluginProtocolPackets && (
                  <Chip size="sm" variant="soft" color="warning" className="h-5 shrink-0 px-2 text-[11px]">
                    已启用
                  </Chip>
                )}
              </div>
            </div>
            <Switch
              aria-label="允许插件收发底层协议包"
              isSelected={allowPluginProtocolPackets}
              isDisabled={updatePrefs.isPending}
              onChange={(selected) => {
                if (selected) {
                  setProtocolWarningOpen(true);
                } else {
                  updatePrefs.mutate({ allowPluginProtocolPackets: false });
                }
              }}
              className="shrink-0"
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          </div>
          {allowPluginProtocolPackets && backend?.mode === 'remote' && backend.allowPluginProtocolPackets === false && (
            <div className="flex items-start gap-2 rounded-xl border border-warning/35 bg-warning-soft/50 px-3 py-2 text-warning-soft-foreground text-xs">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
              <span>
                当前连接的远端服务未开启此能力，启动服务端时需显式传入{' '}
                <span className="font-mono">--allow-plugin-protocol-packets</span>。
              </span>
            </div>
          )}
        </div>
      </div>

      {bundledGroups.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="px-1 font-medium text-muted text-xs">内置插件</h3>
          <Accordion allowsMultipleExpanded hideSeparator className="flex flex-col gap-2.5">
            {bundledGroups.map((group) => (
              <Accordion.Item
                key={group.id}
                id={group.id}
                className="overflow-hidden rounded-2xl border border-separator bg-surface"
              >
                <Accordion.Heading>
                  <Accordion.Trigger className="rounded-2xl px-4 py-3 text-foreground transition-colors hover:bg-default-hover focus-visible:ring-inset aria-expanded:rounded-b-none data-[focus-visible=true]:ring-inset motion-reduce:transition-none">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-medium text-sm">{group.label}</span>
                      {group.hasError && (
                        <Chip size="sm" variant="soft" color="danger" className="h-5 shrink-0 px-2 text-[11px]">
                          异常
                        </Chip>
                      )}
                    </span>
                    <span className="ms-auto flex shrink-0 items-center gap-2 text-muted">
                      <span className="text-xs tabular-nums">
                        {group.enabledCount} / {group.items.length}
                      </span>
                      <Accordion.Indicator className="ms-0">
                        <ChevronDown className="size-4" aria-hidden="true" />
                      </Accordion.Indicator>
                    </span>
                  </Accordion.Trigger>
                </Accordion.Heading>
                <Accordion.Panel>
                  <Accordion.Body className="divide-y divide-separator border-separator border-t p-0 text-foreground">
                    {group.items.map((item) => {
                      const hasConfig =
                        item.enabled &&
                        item.status === 'active' &&
                        (settingsPanels.has(item.manifest.id) || hasDeclarativeConfigSchema(item));
                      return (
                        <PluginRow
                          key={item.manifest.id}
                          item={item}
                          hasConfig={hasConfig}
                          developerMode={developerMode}
                          rendererError={rendererErrors.get(item.manifest.id)}
                          toggling={togglingId === item.manifest.id}
                          onToggle={(enabled) => setEnabled.mutate({ id: item.manifest.id, enabled })}
                          onOpenDetails={() => setDetailsId(item.manifest.id)}
                          onOpenConfig={() => setConfiguringId(item.manifest.id)}
                        />
                      );
                    })}
                  </Accordion.Body>
                </Accordion.Panel>
              </Accordion.Item>
            ))}
          </Accordion>
        </div>
      )}

      <div
        aria-hidden="true"
        data-visible={droppingZip}
        className="pointer-events-none fixed inset-4 z-30 flex items-center justify-center rounded-3xl border-2 border-accent border-dashed bg-background/70 backdrop-blur-xs transition-[opacity,scale,visibility] duration-200 ease-spring-gentle data-[visible=false]:invisible data-[visible=false]:scale-[0.97] data-[visible=false]:opacity-0 data-[visible=false]:duration-150 data-[visible=false]:ease-exit motion-reduce:transition-none"
      >
        <div className="flex flex-col items-center gap-2 rounded-2xl border border-separator bg-surface/95 px-6 py-4 shadow-overlay">
          <span className="flex size-10 items-center justify-center rounded-xl bg-accent-soft text-accent-soft-foreground">
            <FileArchive className="size-5" strokeWidth={1.75} />
          </span>
          <p className="font-medium text-foreground text-sm">松开以安装 ZIP 插件</p>
        </div>
      </div>

      <PluginDetailsDialog
        item={detailsItem}
        rendererError={detailsItem ? rendererErrors.get(detailsItem.manifest.id) : undefined}
        updateState={detailsItem ? updateItems[detailsItem.manifest.id] : undefined}
        onOpenDir={detailsItem?.devDir ? () => openPluginDir.mutate({ id: detailsItem.manifest.id }) : undefined}
        onApplyUpdate={detailsItem ? () => void runSingleUpdate(detailsItem.manifest.id) : undefined}
        onOpenLink={openExternalLink}
        onClose={() => setDetailsId(undefined)}
      />

      <PluginConfigDialog
        item={configuringItem}
        customPanel={configuringPanel}
        onClose={() => setConfiguringId(undefined)}
        onUpdateConfig={handleUpdateConfig}
      />

      <InstallFromGitHubDialog
        isOpen={githubDialogOpen}
        onClose={() => setGithubDialogOpen(false)}
        onOpenLink={openExternalLink}
        onPrepared={openInstallPreview}
      />

      <InstallPluginDialog
        preview={pendingInstall}
        pending={confirmInstall.isPending}
        error={confirmInstall.error ? errorMessage(confirmInstall.error) : undefined}
        onOpenLink={openExternalLink}
        onCancel={dismissPendingInstall}
        onConfirm={(token) => confirmInstall.mutate({ token })}
      />

      <UninstallPluginDialog
        item={uninstallingItem}
        pending={uninstall.isPending}
        error={uninstall.error ? errorMessage(uninstall.error) : undefined}
        onClose={() => {
          uninstall.reset();
          setUninstallingItem(undefined);
        }}
        onConfirm={(id) => uninstall.mutate({ id })}
      />

      <ProtocolPacketsWarningDialog
        isOpen={protocolWarningOpen}
        pending={updatePrefs.isPending}
        onCancel={() => setProtocolWarningOpen(false)}
        onConfirm={() => updatePrefs.mutate({ allowPluginProtocolPackets: true })}
      />
    </div>
  );
}
