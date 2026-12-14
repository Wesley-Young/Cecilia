import { bundledExtensionIds } from '@acidify/cecilia-core/model/extension';
import { maxMessageTextLength } from '@acidify/cecilia-core/model/segment';

import type { Disposable, RendererExtensionDefinition } from '@/lib/extensions/types';
import { formatPanguText } from './pangu';

interface AutoPanguConfig {
  outgoing: boolean;
  incoming: boolean;
}

function readConfig(raw: Record<string, unknown>): AutoPanguConfig {
  return {
    outgoing: raw.outgoing !== false,
    incoming: raw.incoming !== false,
  };
}

export const autoPanguRendererExtension: RendererExtensionDefinition = {
  id: bundledExtensionIds.autoPangu,
  activate(ctx) {
    let offTextTransform: Disposable | undefined;

    const syncTextTransform = (raw: Record<string, unknown>) => {
      const { incoming } = readConfig(raw);
      if (incoming && !offTextTransform) {
        offTextTransform = ctx.messages.registerInlineRule({
          id: 'pangu',
          transformText: (text) => formatPanguText(text),
        });
      } else if (!incoming && offTextTransform) {
        offTextTransform();
        offTextTransform = undefined;
      }
    };

    syncTextTransform(ctx.config.get());
    ctx.config.onChange(syncTextTransform);

    ctx.messages.onBeforeSend((draft) => {
      if (draft.source !== 'composer') return { action: 'continue' };
      if (!readConfig(ctx.config.get()).outgoing) return { action: 'continue' };
      let totalLength = 0;
      const formatted = draft.content.map((segment) => {
        if (segment.type !== 'text') return segment;
        const text = formatPanguText(segment.text);
        totalLength += text.length;
        return { type: 'text' as const, text };
      });
      if (totalLength > maxMessageTextLength) return { action: 'continue' };
      return { action: 'continue', content: formatted };
    });
  },
};
