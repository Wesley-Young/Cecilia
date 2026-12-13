import { ExtensionErrorBoundary } from '@/components/ExtensionErrorBoundary';
import { useSlotEntries } from '@/lib/extensions/registry';
import type { SlotName, SlotPropsMap } from '@/lib/extensions/types';

/** Renders all active extension contributions registered to a named UI slot, each isolated in an error boundary. */
export function ExtensionSlot<K extends SlotName>({ name, props }: { name: K; props: SlotPropsMap[K] }) {
  const entries = useSlotEntries(name);
  if (entries.length === 0) return null;
  return (
    <>
      {entries.map((entry) => (
        <ExtensionErrorBoundary key={`${entry.extensionId}:${entry.id}`} extensionId={entry.extensionId}>
          {entry.render(props)}
        </ExtensionErrorBoundary>
      ))}
    </>
  );
}
