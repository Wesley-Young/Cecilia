import { essentialExtensionIds } from '#core/model/extension.ts';
import { FileCard } from '@/components/FileCard';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';

export const fileMessagesEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.fileMessages,
  activate(ctx) {
    ctx.messages.registerStandaloneRenderer({
      id: 'file-standalone',
      segmentType: 'file',
      render: ({ segment, fileContext, cardClassName, actions }) => {
        if (segment.type !== 'file') return null;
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
