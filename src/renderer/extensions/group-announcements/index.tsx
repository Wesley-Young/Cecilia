import { Skeleton } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Megaphone } from 'lucide-react';

import type { Conversation } from '#core/model/contact.ts';
import { essentialExtensionIds } from '#core/model/extension.ts';
import { AnimatedChatOverlay } from '@/components/AnimatedChatOverlay';
import GroupAnnouncementsDialog from '@/components/GroupAnnouncementsDialog';
import { getActiveChatSession } from '@/lib/extensions/chat-session';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { core } from '@/lib/rpc';

function GroupAnnouncementCard({ conversation, onOpen }: { conversation: Conversation; onOpen: () => void }) {
  const groupQuery = useQuery(core.contacts.group.queryOptions({ uin: conversation.peer.uin }));
  const announcement = groupQuery.data?.announcement.trim() ?? '';
  return (
    <div className="mx-4 mb-3">
      <button
        type="button"
        onClick={onOpen}
        className="group block w-full cursor-pointer rounded-xl bg-default px-3 py-2 text-left outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
      >
        <span className="mb-0.5 flex items-center justify-between gap-1 text-muted text-xs">
          <span className="flex items-center gap-1">
            <Megaphone className="size-3" />
            公告
          </span>
          <ChevronRight
            aria-hidden="true"
            className="size-3.5 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
          />
        </span>
        {groupQuery.isPending ? (
          <Skeleton className="my-0.5 h-4 w-24 rounded-md" />
        ) : announcement ? (
          <span className="line-clamp-2 whitespace-pre-wrap break-words">{announcement}</span>
        ) : (
          <span className="block text-muted">暂无公告</span>
        )}
      </button>
    </div>
  );
}

export const groupAnnouncementsEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.groupAnnouncements,
  activate(ctx) {
    const open = (groupUin: number) => {
      ctx.overlays.open(`announcements:${groupUin}`, ({ close }) => (
        <AnimatedChatOverlay close={close}>
          {({ isOpen, onClose }) => <GroupAnnouncementsDialog group={groupUin} isOpen={isOpen} onClose={onClose} />}
        </AnimatedChatOverlay>
      ));
    };

    ctx.commands.register({
      id: 'group.announcements.open',
      title: '查看群公告',
      run: (groupUin) => {
        const uin = typeof groupUin === 'number' ? groupUin : getActiveChatSession()?.peer.uin;
        if (typeof uin === 'number') open(uin);
      },
    });

    ctx.slots.register('chat.title.card-body', {
      id: 'announcements',
      priority: 100,
      render: ({ conversation, closePopover }) =>
        conversation.peer.scene === 'group' ? (
          <GroupAnnouncementCard
            conversation={conversation}
            onOpen={() => {
              closePopover();
              open(conversation.peer.uin);
            }}
          />
        ) : null,
    });
  },
};
