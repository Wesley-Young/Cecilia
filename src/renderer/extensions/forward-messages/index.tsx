import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';

import { ForwardCard } from '@/components/ForwardCard';
import { standaloneVisualClasses } from '@/components/standalone-style';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';

export const forwardMessagesEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.forwardMessages,
  activate(ctx) {
    ctx.messages.registerStandaloneRenderer({
      id: 'forward-standalone',
      segmentType: 'forward',
      render: ({ message, segment, outgoing, grouped, status, recalling, inForward, fileContext, actions }) => {
        if (segment.type !== 'forward') return null;
        const { cardClassName } = standaloneVisualClasses({ outgoing, grouped, status, recalling, inForward });
        return (
          <ForwardCard
            segment={segment}
            peer={fileContext?.peer ?? message?.peer}
            pending={status === 'sending' || status === 'failed'}
            onReply={actions.onReply}
            onForward={actions.onForward}
            onSelect={actions.onSelect}
            onRetry={actions.onRetry}
            onRecall={actions.onRecall}
            onDelete={actions.onDelete}
            className={cardClassName}
          />
        );
      },
    });

    ctx.messages.registerSegmentRenderer({
      id: 'forward-inline',
      segmentType: 'forward',
      render: ({ message, segment, fileContext, actions }) => {
        if (segment.type !== 'forward') return null;
        return (
          <ForwardCard
            segment={segment}
            peer={fileContext?.peer ?? message?.peer}
            pending={message?.status === 'sending' || message?.status === 'failed'}
            onReply={actions.onReply}
            onForward={actions.onForward}
            onSelect={actions.onSelect}
            onRecall={actions.onRecall}
            className="my-(--bubble-gap) rounded-xl border border-separator"
          />
        );
      },
    });
  },
};
