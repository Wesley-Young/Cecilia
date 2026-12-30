import type { ExtensionSnapshot } from '@acidify/cecilia-core/model/extension';
import { toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

import { ExtensionErrorBoundary } from '@/components/ExtensionErrorBoundary';
import { PluginConfigSchemaForm } from '@/components/PluginConfigSchemaForm';
import { syncExtensionsState } from '@/lib/extensions/host';
import { useSettingsPanels } from '@/lib/extensions/registry';
import type { SettingsPanelRenderer } from '@/lib/extensions/types';
import { errorMessage, queryClient, shell } from '@/lib/rpc';

/** Returns true when a plugin declares at least one field in `manifest.configSchema`. */
export function hasDeclarativeConfigSchema(item: ExtensionSnapshot): boolean {
  const schema = item.manifest.configSchema;
  return schema !== undefined && Object.keys(schema).length > 0;
}

/** Returns true when an active, enabled plugin exposes either a custom settings panel or declarative config schema. */
export function isPluginConfigurable(
  item: ExtensionSnapshot,
  settingsPanels: ReadonlyMap<string, SettingsPanelRenderer>,
): boolean {
  return (
    item.enabled &&
    item.status === 'active' &&
    (settingsPanels.has(item.manifest.id) || hasDeclarativeConfigSchema(item))
  );
}

/** Active, enabled external plugins that expose a settings page in the Settings sidebar. */
export function useConfigurableExternalPlugins(): readonly ExtensionSnapshot[] {
  const stateQuery = useQuery(shell.extensions.state.queryOptions());
  const settingsPanels = useSettingsPanels();
  const items = stateQuery.data?.items;

  return useMemo(() => {
    if (!items) return [];
    return items.filter((item) => item.manifest.source === 'external' && isPluginConfigurable(item, settingsPanels));
  }, [items, settingsPanels]);
}

interface Props {
  item: ExtensionSnapshot;
  customPanel: SettingsPanelRenderer | undefined;
}

/** Secondary settings page body for an external plugin's custom panel or declarative config schema. */
export default function PluginConfigPane({ item, customPanel }: Props) {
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
    async (patch: Record<string, unknown>) => {
      await updateConfig.mutateAsync({ id: item.manifest.id, patch });
    },
    [item.manifest.id, updateConfig],
  );

  if (customPanel) {
    return (
      <ExtensionErrorBoundary extensionId={item.manifest.id}>
        {customPanel({
          config: item.config,
          updateConfig: handleUpdateConfig,
        })}
      </ExtensionErrorBoundary>
    );
  }

  if (item.manifest.configSchema) {
    return (
      <div className="rounded-2xl border border-separator bg-surface p-5">
        <PluginConfigSchemaForm
          extensionId={item.manifest.id}
          schema={item.manifest.configSchema}
          config={item.config}
          updateConfig={handleUpdateConfig}
        />
      </div>
    );
  }

  return null;
}
