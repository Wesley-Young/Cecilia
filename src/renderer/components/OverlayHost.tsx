import { ExtensionErrorBoundary } from '@/components/ExtensionErrorBoundary';
import { closeOverlay, useOverlays } from '@/lib/extensions/registry';

/** Mounts global modals and dialogs opened by extensions via `ctx.overlays.open(...)`. */
export function OverlayHost() {
  const overlays = useOverlays();
  if (overlays.length === 0) return null;
  return (
    <>
      {overlays.map((entry) => {
        const localKey = entry.key.slice(entry.extensionId.length + 1);
        return (
          <ExtensionErrorBoundary key={entry.key} extensionId={entry.extensionId}>
            {entry.render({ close: () => closeOverlay(entry.extensionId, localKey) })}
          </ExtensionErrorBoundary>
        );
      })}
    </>
  );
}
