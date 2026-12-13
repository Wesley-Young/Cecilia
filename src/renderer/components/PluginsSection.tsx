import { AlertDialog, Button, Chip, Modal, Spinner, Switch, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  Captions,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  type LucideIcon,
  Puzzle,
  QrCode,
  RefreshCw,
  SeparatorVertical,
  Settings,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { bundledExtensionIds, type ExtensionSnapshot } from '#core/model/extension.ts';
import { ExtensionErrorBoundary } from '@/components/ExtensionErrorBoundary';
import { syncExtensionsState, useRendererExtensionErrors } from '@/lib/extensions/host';
import { useSlotEntries } from '@/lib/extensions/registry';
import type { SlotContribution } from '@/lib/extensions/types';
import { errorMessage, queryClient, shell } from '@/lib/rpc';

const extensionIcons: Partial<Record<string, LucideIcon>> = {
  [bundledExtensionIds.githubPreview]: FolderGit2,
  [bundledExtensionIds.autoPangu]: SeparatorVertical,
  [bundledExtensionIds.imageSummary]: Captions,
  [bundledExtensionIds.qmPreview]: QrCode,
};

function PluginRow({
  item,
  hasConfig,
  rendererError,
  toggling,
  onToggle,
  onOpenConfig,
  onRequestUninstall,
}: {
  item: ExtensionSnapshot;
  hasConfig: boolean;
  rendererError?: string;
  toggling: boolean;
  onToggle: (enabled: boolean) => void;
  onOpenConfig: () => void;
  onRequestUninstall?: () => void;
}) {
  const { manifest, enabled, status } = item;
  const Icon = extensionIcons[manifest.id] ?? Puzzle;
  const effectiveError = item.error ?? rendererError;
  const hasError = status === 'error' || rendererError !== undefined;
  const isExternal = manifest.source === 'external';

  return (
    <div className="flex flex-col gap-1.5 px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-default text-muted"
          >
            <Icon className="size-4" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate font-medium text-sm">{manifest.name}</span>
              {isExternal && <span className="shrink-0 font-mono text-[11px] text-muted">v{manifest.version}</span>}
              {hasError && (
                <Chip size="sm" variant="soft" color="danger" className="h-5 shrink-0 px-2 text-[11px]">
                  异常
                </Chip>
              )}
            </div>
            {manifest.description && <p className="truncate text-muted text-xs">{manifest.description}</p>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {hasConfig && (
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
          {onRequestUninstall && (
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              aria-label={`卸载${manifest.name}`}
              onPress={onRequestUninstall}
              className="size-8 rounded-full text-muted hover:text-danger"
            >
              <Trash2 className="size-4" aria-hidden="true" />
            </Button>
          )}
          <Switch
            aria-label={manifest.name}
            isSelected={enabled}
            isDisabled={toggling}
            onChange={onToggle}
            className="ml-0.5 shrink-0"
          >
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch>
        </div>
      </div>
      {effectiveError && <p className="pl-11 text-danger text-xs">{effectiveError}</p>}
    </div>
  );
}

function PluginConfigDialog({
  item,
  entries,
  onClose,
  onUpdateConfig,
}: {
  item: ExtensionSnapshot | undefined;
  entries: readonly SlotContribution<'settings.extension-config'>[];
  onClose: () => void;
  onUpdateConfig: (id: string, patch: Record<string, unknown>) => Promise<void>;
}) {
  const lastRef = useRef<{
    item: ExtensionSnapshot;
    entries: readonly SlotContribution<'settings.extension-config'>[];
  }>(undefined);
  if (item && entries.length > 0) {
    lastRef.current = { item, entries };
  }
  const active = item && entries.length > 0 ? { item, entries } : lastRef.current;
  const isOpen = item !== undefined && entries.length > 0;

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container>
        <Modal.Dialog className="w-96 max-w-[calc(100vw-2rem)]">
          <Modal.Header>
            <Modal.Heading>{active?.item.manifest.name}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="max-h-[calc(100vh-10rem)] overflow-y-auto pt-1 pb-5">
            {active?.entries.map((entry) => (
              <ExtensionErrorBoundary key={`${entry.extensionId}:${entry.id}`} extensionId={entry.extensionId}>
                {entry.render({
                  id: active.item.manifest.id,
                  config: active.item.config,
                  updateConfig: (patch) => onUpdateConfig(active.item.manifest.id, patch),
                })}
              </ExtensionErrorBoundary>
            ))}
          </Modal.Body>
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
            <AlertDialog.Heading>卸载插件？</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body>
            <p>将从插件目录移除「{active?.manifest.name}」，此操作无法撤销。</p>
            {error && <p className="mt-2 text-danger text-xs">{error}</p>}
          </AlertDialog.Body>
          <AlertDialog.Footer>
            <Button variant="secondary" autoFocus onPress={onClose} isDisabled={pending}>
              取消
            </Button>
            <Button variant="danger" isPending={pending} onPress={() => active && onConfirm(active.manifest.id)}>
              卸载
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
  const rendererErrors = useRendererExtensionErrors();
  const allConfigEntries = useSlotEntries('settings.extension-config');
  const [configuringId, setConfiguringId] = useState<string>();
  const [uninstallingItem, setUninstallingItem] = useState<ExtensionSnapshot>();

  const configByExtension = useMemo(() => {
    const map = new Map<string, SlotContribution<'settings.extension-config'>[]>();
    for (const entry of allConfigEntries) {
      const list = map.get(entry.extensionId) ?? [];
      list.push(entry);
      map.set(entry.extensionId, list);
    }
    return map;
  }, [allConfigEntries]);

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
  const openPluginsFolder = useMutation(
    shell.extensions.openPluginsFolder.mutationOptions({
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const installFromFolder = useMutation(
    shell.extensions.installFromFolder.mutationOptions({
      onSuccess: (result) => {
        if (result.cancelled || !result.state) return;
        queryClient.setQueryData(shell.extensions.state.queryKey(), result.state);
        syncExtensionsState(result.state);
        const installed = result.state.items.find((entry) => entry.manifest.id === result.installedId);
        toast(`已安装「${installed?.manifest.name ?? result.installedId}」`);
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
        toast('已卸载插件');
      },
    }),
  );

  const handleUpdateConfig = useCallback(
    async (id: string, patch: Record<string, unknown>) => {
      await updateConfig.mutateAsync({ id, patch });
    },
    [updateConfig],
  );

  const items = stateQuery.data?.items ?? [];
  const configuringItem = configuringId ? items.find((item) => item.manifest.id === configuringId) : undefined;
  const configuringEntries =
    configuringItem?.enabled && configuringItem.status === 'active'
      ? (configByExtension.get(configuringItem.manifest.id) ?? [])
      : [];

  useEffect(() => {
    if (configuringId && (!configuringItem?.enabled || configuringEntries.length === 0)) {
      setConfiguringId(undefined);
    }
  }, [configuringEntries.length, configuringId, configuringItem]);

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
  const bundledItems = items.filter((item) => item.manifest.source === 'bundled' && !item.manifest.essential);
  const externalItems = items.filter((item) => item.manifest.source === 'external');
  const togglingId = setEnabled.isPending ? setEnabled.variables?.id : undefined;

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

      {bundledItems.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="px-1 font-medium text-muted text-xs">内置插件</h3>
          <div className="divide-y divide-separator overflow-hidden rounded-2xl border border-separator bg-surface">
            {bundledItems.map((item) => {
              const hasConfig =
                item.enabled && item.status === 'active' && (configByExtension.get(item.manifest.id)?.length ?? 0) > 0;
              return (
                <PluginRow
                  key={item.manifest.id}
                  item={item}
                  hasConfig={hasConfig}
                  rendererError={rendererErrors.get(item.manifest.id)}
                  toggling={togglingId === item.manifest.id}
                  onToggle={(enabled) => setEnabled.mutate({ id: item.manifest.id, enabled })}
                  onOpenConfig={() => setConfiguringId(item.manifest.id)}
                />
              );
            })}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2 px-1">
          <h3 className="font-medium text-muted text-xs">外部插件</h3>
          <div className="flex items-center gap-1">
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
            <Button
              variant="secondary"
              size="sm"
              isPending={installFromFolder.isPending}
              onPress={() => installFromFolder.mutate()}
              className="h-7 px-2.5 text-xs"
            >
              <FolderPlus className="size-3.5" aria-hidden="true" />
              从目录安装
            </Button>
          </div>
        </div>

        {externalItems.length > 0 ? (
          <div className="divide-y divide-separator overflow-hidden rounded-2xl border border-separator bg-surface">
            {externalItems.map((item) => {
              const hasConfig =
                item.enabled && item.status === 'active' && (configByExtension.get(item.manifest.id)?.length ?? 0) > 0;
              return (
                <PluginRow
                  key={item.manifest.id}
                  item={item}
                  hasConfig={hasConfig}
                  rendererError={rendererErrors.get(item.manifest.id)}
                  toggling={togglingId === item.manifest.id}
                  onToggle={(enabled) => setEnabled.mutate({ id: item.manifest.id, enabled })}
                  onOpenConfig={() => setConfiguringId(item.manifest.id)}
                  onRequestUninstall={() => {
                    uninstall.reset();
                    setUninstallingItem(item);
                  }}
                />
              );
            })}
          </div>
        ) : (
          <div className="rounded-2xl border border-separator bg-surface px-4 py-6 text-center text-muted text-xs">
            尚未安装外部插件
          </div>
        )}
      </div>

      <PluginConfigDialog
        item={configuringItem}
        entries={configuringEntries}
        onClose={() => setConfiguringId(undefined)}
        onUpdateConfig={handleUpdateConfig}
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
    </div>
  );
}
