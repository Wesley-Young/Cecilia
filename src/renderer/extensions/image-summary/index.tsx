import { bundledExtensionIds, defaultCustomImageSummary } from '@acidify/cecilia-core/model/extension';
import { maxImageSummaryLength } from '@acidify/cecilia-core/model/segment';

import type { RendererExtensionDefinition } from '@/lib/extensions/types';

function readSummary(raw: Record<string, unknown>): string {
  const value = typeof raw.summary === 'string' ? raw.summary.trim() : '';
  if (!value || value.length > maxImageSummaryLength) return defaultCustomImageSummary;
  return value;
}

export const imageSummaryRendererExtension: RendererExtensionDefinition = {
  id: bundledExtensionIds.imageSummary,
  activate(ctx) {
    ctx.messages.onBeforeSend((draft) => {
      if (draft.source !== 'composer' && draft.source !== 'custom-face') return { action: 'continue' };
      const summary = readSummary(ctx.config.get());
      let changed = false;
      const next = draft.content.map((segment) => {
        if (segment.type !== 'image') return segment;
        changed = true;
        return { ...segment, summary };
      });
      return changed ? { action: 'continue', content: next } : { action: 'continue' };
    });
  },
};
