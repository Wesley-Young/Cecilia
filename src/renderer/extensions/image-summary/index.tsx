import { maxImageSummaryLength } from '@acidify/cecilia-plugin-sdk/model';
import { defineRendererPlugin } from '@acidify/cecilia-plugin-sdk/renderer';

const defaultSummary = '[发自我的 Cecilia]';

function readSummary(raw: Record<string, unknown>): string {
  const value = typeof raw.summary === 'string' ? raw.summary.trim() : '';
  if (!value || value.length > maxImageSummaryLength) return defaultSummary;
  return value;
}

export const imageSummaryRendererPlugin = defineRendererPlugin({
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
});
