import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import {
  type LightAppCardData,
  type LightAppGroupCard,
  type LightAppGroupInvite,
  parseLightApp,
} from '@acidify/cecilia-core/model/light-app';

import { LightAppCard } from '@/components/LightAppCard';
import { standaloneVisualClasses } from '@/components/standalone-style';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { GroupCardDialog } from './GroupCardDialog';
import { GroupInviteDialog } from './GroupInviteDialog';

export const lightAppEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.lightApp,
  activate(ctx) {
    const openGroupCard = (card: LightAppCardData, groupCard: LightAppGroupCard) => {
      ctx.overlays.open('group-card', ({ close }) => (
        <GroupCardDialog card={card} groupCard={groupCard} onClose={close} />
      ));
    };

    const openGroupInvite = (card: LightAppCardData, groupInvite: LightAppGroupInvite) => {
      ctx.overlays.open('group-invite', ({ close }) => (
        <GroupInviteDialog ctx={ctx} card={card} groupInvite={groupInvite} onClose={close} />
      ));
    };

    ctx.messages.registerStandaloneRenderer({
      id: 'light-app-standalone',
      segmentType: 'light-app',
      match: (segment) => segment.type === 'light-app' && parseLightApp(segment.appName, segment.payload) !== null,
      render: ({ segment, outgoing, grouped, status, recalling, inForward, actions }) => {
        if (segment.type !== 'light-app') return null;
        const card = parseLightApp(segment.appName, segment.payload);
        if (!card) return null;
        const { cardClassName } = standaloneVisualClasses({ outgoing, grouped, status, recalling, inForward });
        return (
          <LightAppCard
            card={card}
            onOpenGroupCard={openGroupCard}
            onOpenGroupInvite={openGroupInvite}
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
            onOpenGroupCard={openGroupCard}
            onOpenGroupInvite={openGroupInvite}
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
