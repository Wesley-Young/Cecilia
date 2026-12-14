import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';

import { FileCard } from '@/components/FileCard';
import { standaloneVisualClasses } from '@/components/standalone-style';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';

export const fileMessagesEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.fileMessages,
  activate(ctx) {
    ctx.messages.registerStandaloneRenderer({
      id: 'file-standalone',
      segmentType: 'file',
      render: ({ segment, fileContext, outgoing, grouped, status, recalling, inForward, actions }) => {
        if (segment.type !== 'file') return null;
        const { cardClassName } = standaloneVisualClasses({ outgoing, grouped, status, recalling, inForward });
        return (
          <FileCard
            segment={segment}
            context={fileContext}
            onReply={actions.onReply}
            onRecall={actions.onRecall}
            className={cardClassName}
          />
        );
      },
    });

    ctx.messages.registerSegmentRenderer({
      id: 'file-inline',
      segmentType: 'file',
      render: ({ segment, fileContext, actions }) => {
        if (segment.type !== 'file') return null;
        return (
          <FileCard
            segment={segment}
            context={fileContext}
            onReply={actions.onReply}
            onRecall={actions.onRecall}
            className="my-(--bubble-gap) rounded-xl border border-separator"
          />
        );
      },
    });
  },
};
