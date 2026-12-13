import { Button } from '@heroui/react';
import { Sparkles } from 'lucide-react';

import { essentialExtensionIds } from '#core/model/extension.ts';
import { AnimatedChatOverlay } from '@/components/AnimatedChatOverlay';
import GroupEssenceDialog from '@/components/GroupEssenceDialog';
import { getActiveChatSession } from '@/lib/extensions/chat-session';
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
              onJumpToMessage={(seq) => getActiveChatSession()?.jumpToSeq(seq) ?? Promise.resolve(false)}
            />
          )}
        </AnimatedChatOverlay>
      ));
    };

    ctx.commands.register({
      id: 'group.essence.open',
      title: '查看群精华',
      run: (groupUin) => {
        const uin = typeof groupUin === 'number' ? groupUin : getActiveChatSession()?.peer.uin;
        if (typeof uin === 'number') open(uin);
      },
    });

    ctx.slots.register('chat.title.card-actions', {
      id: 'essence',
      priority: 100,
      render: ({ conversation, closePopover }) =>
        conversation.peer.scene === 'group' ? (
          <Button
            variant="ghost"
            size="sm"
            className="flex-1"
            onPress={() => {
              closePopover();
              open(conversation.peer.uin);
            }}
          >
            <Sparkles className="size-4" />
            群精华
          </Button>
        ) : null,
    });
  },
};
