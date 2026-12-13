import { Button, Chip, Modal, Spinner, Switch, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  Captions,
  FolderGit2,
  type LucideIcon,
  Puzzle,
  QrCode,
  SeparatorVertical,
  Settings,
  ShieldAlert,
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
}: {
  item: ExtensionSnapshot;
  hasConfig: boolean;
  rendererError?: string;
  toggling: boolean;
  onToggle: (enabled: boolean) => void;
  onOpenConfig: () => void;
}) {
  const { manifest, enabled, status } = item;
  const Icon = extensionIcons[manifest.id] ?? Puzzle;
  const effectiveError = item.error ?? rendererError;
  const hasError = status === 'error' || rendererError !== undefined;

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
              {hasError && (
                <Chip size="sm" variant="soft" color="danger" className="h-5 shrink-0 px-2 text-[11px]">
                  异常
                </Chip>
              )}
            </div>
            <p className="truncate text-muted text-xs">{manifest.description}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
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
          <Switch
            aria-label={manifest.name}
            isSelected={enabled}
            isDisabled={toggling}
            onChange={onToggle}
            className="shrink-0"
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

/** Settings section for managing bundled (and future external) Cecilia plugins. */
export default function PluginsSection() {
  const stateQuery = useQuery(shell.extensions.state.queryOptions());
  const rendererErrors = useRendererExtensionErrors();
  const allConfigEntries = useSlotEntries('settings.extension-config');
  const [configuringId, setConfiguringId] = useState<string>();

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
  const visibleItems = items.filter((item) => !item.manifest.essential);
  const togglingId = setEnabled.isPending ? setEnabled.variables?.id : undefined;

  return (
    <div className="flex flex-col gap-4">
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

      {visibleItems.length > 0 && (
        <div className="divide-y divide-separator overflow-hidden rounded-2xl border border-separator bg-surface">
          {visibleItems.map((item) => {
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
      )}

      <PluginConfigDialog
        item={configuringItem}
        entries={configuringEntries}
        onClose={() => setConfiguringId(undefined)}
        onUpdateConfig={handleUpdateConfig}
      />
    </div>
  );
}
