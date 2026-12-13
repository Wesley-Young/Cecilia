import { Button, Chip, Spinner, Switch, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  Captions,
  ChevronDown,
  FolderGit2,
  type LucideIcon,
  Puzzle,
  QrCode,
  SeparatorVertical,
  ShieldAlert,
} from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';

import { builtinExtensionIds, type ExtensionSnapshot } from '#core/model/extension.ts';
import { ExtensionErrorBoundary } from '@/components/ExtensionErrorBoundary';
import { syncExtensionsState, useRendererExtensionErrors } from '@/lib/extensions/host';
import { useSlotEntries } from '@/lib/extensions/registry';
import { errorMessage, queryClient, shell } from '@/lib/rpc';

const builtinIcons: Partial<Record<string, LucideIcon>> = {
  [builtinExtensionIds.githubPreview]: FolderGit2,
  [builtinExtensionIds.autoPangu]: SeparatorVertical,
  [builtinExtensionIds.imageSummary]: Captions,
  [builtinExtensionIds.qmPreview]: QrCode,
};

function PluginCard({
  item,
  rendererError,
  toggling,
  onToggle,
  onUpdateConfig,
}: {
  item: ExtensionSnapshot;
  rendererError?: string;
  toggling: boolean;
  onToggle: (enabled: boolean) => void;
  onUpdateConfig: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const { manifest, enabled, status, config } = item;
  const Icon = builtinIcons[manifest.id] ?? Puzzle;
  const effectiveError = item.error ?? rendererError;
  const hasError = status === 'error' || rendererError !== undefined;
  const configEntries = useSlotEntries('settings.extension-config').filter(
    (entry) => entry.extensionId === manifest.id,
  );
  const hasConfig = enabled && status === 'active' && configEntries.length > 0;
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();

  useEffect(() => {
    if (!hasConfig) setExpanded(false);
  }, [hasConfig]);

  const headerContent = (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="flex min-w-0 items-center gap-2 font-semibold text-sm">
        <Icon className="size-4 shrink-0 text-muted" aria-hidden="true" />
        <span className="truncate">{manifest.name}</span>
        {hasError && (
          <Chip size="sm" variant="soft" color="danger">
            异常
          </Chip>
        )}
      </span>
      <span className="text-muted text-xs">{manifest.description}</span>
    </div>
  );

  return (
    <div className="rounded-2xl border border-separator bg-surface p-5">
      <div className="flex items-center justify-between gap-4">
        {hasConfig ? (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={panelId}
            onClick={() => setExpanded((prev) => !prev)}
            className="-m-1.5 flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-xl p-1.5 text-left outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
          >
            {headerContent}
            <ChevronDown
              aria-hidden="true"
              className={`size-4 shrink-0 text-muted transition-transform duration-200 ${expanded ? 'rotate-180' : ''}`}
            />
          </button>
        ) : (
          headerContent
        )}

        {manifest.toggleable && (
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
        )}
      </div>

      {effectiveError && <p className="mt-3 text-danger text-xs">{effectiveError}</p>}

      {hasConfig && (
        <div id={panelId} inert={!expanded} data-open={expanded} className="collapsible-row">
          <div className="collapsible-row__inner -mx-1 px-1 pb-0.5">
            {configEntries.map((entry) => (
              <ExtensionErrorBoundary key={`${entry.extensionId}:${entry.id}`} extensionId={entry.extensionId}>
                {entry.render({
                  id: manifest.id,
                  config,
                  updateConfig: onUpdateConfig,
                })}
              </ExtensionErrorBoundary>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Settings section for managing built-in (and future external) Cecilia plugins. */
export default function PluginsSection() {
  const stateQuery = useQuery(shell.extensions.state.queryOptions());
  const rendererErrors = useRendererExtensionErrors();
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

  const { safeMode, items } = stateQuery.data;
  const optionalItems = items.filter((item) => item.manifest.toggleable);
  const coreItems = items.filter((item) => !item.manifest.toggleable);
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

      {optionalItems.length > 0 && (
        <div className="flex flex-col gap-4">
          {optionalItems.map((item) => (
            <PluginCard
              key={item.manifest.id}
              item={item}
              rendererError={rendererErrors.get(item.manifest.id)}
              toggling={togglingId === item.manifest.id}
              onToggle={(enabled) => setEnabled.mutate({ id: item.manifest.id, enabled })}
              onUpdateConfig={(patch) => handleUpdateConfig(item.manifest.id, patch)}
            />
          ))}
        </div>
      )}

      {coreItems.length > 0 && (
        <div className="flex flex-col gap-4">
          {coreItems.map((item) => (
            <PluginCard
              key={item.manifest.id}
              item={item}
              rendererError={rendererErrors.get(item.manifest.id)}
              toggling={false}
              onToggle={() => {}}
              onUpdateConfig={(patch) => handleUpdateConfig(item.manifest.id, patch)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
