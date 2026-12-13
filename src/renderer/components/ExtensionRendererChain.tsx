import type { ReactNode } from 'react';

import { ExtensionErrorBoundary } from '@/components/ExtensionErrorBoundary';

/** Composes prioritized extension renderers as an onion chain, wrapping each layer in its own error boundary. */
export function composeRendererChain<TEntry extends { extensionId: string }>(
  entries: readonly TEntry[],
  renderEntry: (entry: TEntry, renderDefault: () => ReactNode) => ReactNode,
  fallback: () => ReactNode,
): ReactNode {
  const invoke = (index: number): ReactNode => {
    const entry = entries[index];
    if (!entry) return fallback();
    return (
      <ExtensionErrorBoundary extensionId={entry.extensionId}>
        {renderEntry(entry, () => invoke(index + 1))}
      </ExtensionErrorBoundary>
    );
  };
  return invoke(0);
}
