import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { Sparkles } from 'lucide-react';

import { AnimatedChatOverlay } from '@/components/AnimatedChatOverlay';
import { ChatHeaderActionButton } from '@/components/ChatHeaderActions';
import GroupEssenceDialog from '@/components/GroupEssenceDialog';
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
      category: '当前会话',
      keywords: ['群精华', '精华消息', 'essence'],
      icon: <Sparkles className="size-4" aria-hidden="true" />,
      priority: 70,
      when: () => ctx.workspace.getActiveChat()?.peer.scene === 'group',
      run: (groupUin) => {
        const active = ctx.workspace.getActiveChat();
        const uin =
          typeof groupUin === 'number' ? groupUin : active?.peer.scene === 'group' ? active.peer.uin : undefined;
        if (typeof uin === 'number') open(uin);
      },
    });

    ctx.slots.register('chat.header.actions', {
      id: 'essence',
      priority: 80,
      label: '群精华',
      renderIcon: (sizeClass) => <Sparkles className={sizeClass} aria-hidden="true" />,
      when: ({ conversation }) => conversation.peer.scene === 'group',
      render: ({ conversation }) => (
        <ChatHeaderActionButton icon={<Sparkles />} label="群精华" onPress={() => open(conversation.peer.uin)} />
      ),
    });
  },
};
