import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { Sparkles } from 'lucide-react';

import { AnimatedChatOverlay } from '@/components/AnimatedChatOverlay';
import GroupEssenceDialog from '@/components/GroupEssenceDialog';
import { CardNavRow } from '@/components/ProfileCard';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';

export const groupEssenceEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.groupEssence,
  activate(ctx) {
    const open = (groupUin: number) => {
      ctx.overlays.open(`essence:${groupUin}`, ({ close }) => (
        <AnimatedChatOverlay close={close}>
          {({ isOpen, onClose }) => (
            <GroupEssenceDialog
              group={groupUin}
              isOpen={isOpen}
              onClose={onClose}
              onJumpToMessage={(seq) => ctx.workspace.jumpToMessage({ scene: 'group', uin: groupUin }, seq)}
            />
          )}
        </AnimatedChatOverlay>
      ));
    };

    ctx.commands.register({
      id: 'group.essence.open',
      title: '查看群精华',
      when: () => ctx.workspace.getActiveChat()?.peer.scene === 'group',
      run: (groupUin) => {
        const uin = typeof groupUin === 'number' ? groupUin : ctx.workspace.getActiveChat()?.peer.uin;
        if (typeof uin === 'number') open(uin);
      },
    });

    ctx.slots.register('chat.title.card-actions', {
      id: 'essence',
      priority: 100,
      render: ({ conversation, closePopover }) =>
        conversation.peer.scene === 'group' ? (
          <CardNavRow
            icon={<Sparkles />}
            label="群精华"
            onPress={() => {
              closePopover();
              open(conversation.peer.uin);
            }}
          />
        ) : null,
    });
  },
};
