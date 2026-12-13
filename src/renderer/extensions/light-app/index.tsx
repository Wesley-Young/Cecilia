import { essentialExtensionIds } from '#core/model/extension.ts';
import { parseLightApp } from '#core/model/light-app.ts';
import { LightAppCard } from '@/components/LightAppCard';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';

export const lightAppEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.lightApp,
  activate(ctx) {
    ctx.messages.registerStandaloneRenderer({
      id: 'light-app-standalone',
      segmentType: 'light-app',
      match: (segment) => segment.type === 'light-app' && parseLightApp(segment.appName, segment.payload) !== null,
      render: ({ segment, cardClassName, actions }) => {
        if (segment.type !== 'light-app') return null;
        const card = parseLightApp(segment.appName, segment.payload);
        if (!card) return null;
        return (
          <LightAppCard
            card={card}
            onReply={actions.onReply}
            onForward={actions.onForward}
            onSelect={actions.onSelect}
            onRecall={actions.onRecall}
            className={cardClassName}
          />
        );
      },
    });

    ctx.messages.registerSegmentRenderer({
      id: 'light-app-inline',
      segmentType: 'light-app',
      match: (segment) => segment.type === 'light-app' && parseLightApp(segment.appName, segment.payload) !== null,
      render: ({ segment, actions }) => {
        if (segment.type !== 'light-app') return null;
        const card = parseLightApp(segment.appName, segment.payload);
        if (!card) return null;
        return (
          <LightAppCard
            card={card}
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
