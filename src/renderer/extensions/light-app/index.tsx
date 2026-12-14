import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import {
  type LightAppCardData,
  type LightAppGroupAnnouncementData,
  type LightAppGroupCard,
  type LightAppGroupInvite,
  parseLightApp,
} from '@acidify/cecilia-core/model/light-app';

import { AnimatedChatOverlay } from '@/components/AnimatedChatOverlay';
import { GroupAnnouncementCard } from '@/components/GroupAnnouncementCard';
import { LightAppCard } from '@/components/LightAppCard';
import { standaloneVisualClasses } from '@/components/standalone-style';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { core, queryClient } from '@/lib/rpc';
import { GroupAnnouncementDialog } from './GroupAnnouncementDialog';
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

    const openAllGroupAnnouncements = (groupCode: number, highlightId?: string) => {
      void ctx.commands.execute('group.announcements.open', groupCode, highlightId);
    };

    const canOpenAllForGroup = (groupCode: number | undefined): groupCode is number => {
      if (groupCode === undefined) return false;
      const active = ctx.workspace.getActiveChat();
      if (active?.peer.scene === 'group' && active.peer.uin === groupCode) return true;
      const groups = queryClient.getQueryData(core.contacts.groups.queryKey());
      return groups?.some((group) => group.uin === groupCode) ?? false;
    };

    const openGroupAnnouncement = (
      announcement: LightAppGroupAnnouncementData,
      fallback?: { senderName?: string; time?: number },
    ) => {
      ctx.overlays.open(
        `group-announcement:${announcement.announcementId ?? announcement.time ?? 'detail'}`,
        ({ close }) => (
          <AnimatedChatOverlay close={close}>
            {({ isOpen, onClose }) => (
              <GroupAnnouncementDialog
                announcement={announcement}
                fallbackSenderName={fallback?.senderName}
                fallbackTime={fallback?.time}
                isOpen={isOpen}
                onClose={onClose}
                onOpenAll={openAllGroupAnnouncements}
              />
            )}
          </AnimatedChatOverlay>
        ),
      );
    };

    ctx.messages.registerStandaloneRenderer({
      id: 'light-app-standalone',
      segmentType: 'light-app',
      match: (segment) => segment.type === 'light-app' && parseLightApp(segment.appName, segment.payload) !== null,
      render: ({ message, segment, outgoing, grouped, status, recalling, inForward, actions }) => {
        if (segment.type !== 'light-app') return null;
        const parsed = parseLightApp(segment.appName, segment.payload);
        if (!parsed) return null;
        const { cardClassName } = standaloneVisualClasses({ outgoing, grouped, status, recalling, inForward });
        if (parsed.kind === 'group-announcement') {
          const groupCode = parsed.groupCode;
          return (
            <GroupAnnouncementCard
              announcement={parsed}
              onOpen={() =>
                openGroupAnnouncement(parsed, {
                  senderName: message?.sender.name,
                  time: message?.time,
                })
              }
              onOpenAll={
                canOpenAllForGroup(groupCode)
                  ? () => openAllGroupAnnouncements(groupCode, parsed.announcementId)
                  : undefined
              }
              onReply={actions.onReply}
              onForward={actions.onForward}
              onSelect={actions.onSelect}
              onRecall={actions.onRecall}
              className={cardClassName}
            />
          );
        }
        return (
          <LightAppCard
            card={parsed}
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
      render: ({ message, segment, actions }) => {
        if (segment.type !== 'light-app') return null;
        const parsed = parseLightApp(segment.appName, segment.payload);
        if (!parsed) return null;
        if (parsed.kind === 'group-announcement') {
          const groupCode = parsed.groupCode;
          return (
            <GroupAnnouncementCard
              announcement={parsed}
              onOpen={() =>
                openGroupAnnouncement(parsed, {
                  senderName: message?.sender.name,
                  time: message?.time,
                })
              }
              onOpenAll={
                canOpenAllForGroup(groupCode)
                  ? () => openAllGroupAnnouncements(groupCode, parsed.announcementId)
                  : undefined
              }
              onReply={actions.onReply}
              onForward={actions.onForward}
              onSelect={actions.onSelect}
              onRecall={actions.onRecall}
              className="my-(--bubble-gap) rounded-xl border border-separator"
            />
          );
        }
        return (
          <LightAppCard
            card={parsed}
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
