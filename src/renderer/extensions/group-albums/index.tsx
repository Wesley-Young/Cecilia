import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { Images } from 'lucide-react';

import { AnimatedChatOverlay } from '@/components/AnimatedChatOverlay';
import { ChatHeaderActionButton } from '@/components/ChatHeaderActions';
import GroupAlbumsDialog from '@/components/GroupAlbumsDialog';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';

export const groupAlbumsEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.groupAlbums,
  activate(ctx) {
    const open = (groupUin: number) => {
      ctx.overlays.open(`albums:${groupUin}`, ({ close }) => (
        <AnimatedChatOverlay close={close}>
          {({ isOpen, onClose }) => <GroupAlbumsDialog group={groupUin} isOpen={isOpen} onClose={onClose} />}
        </AnimatedChatOverlay>
      ));
    };

    ctx.commands.register({
      id: 'group.albums.open',
      title: '查看群相册',
      category: '当前会话',
      keywords: ['群相册', '相册', 'albums'],
      icon: <Images className="size-4" aria-hidden="true" />,
      priority: 50,
      when: () => ctx.workspace.getActiveChat()?.peer.scene === 'group',
      run: (groupUin) => {
        const active = ctx.workspace.getActiveChat();
        const uin =
          typeof groupUin === 'number' ? groupUin : active?.peer.scene === 'group' ? active.peer.uin : undefined;
        if (typeof uin === 'number') open(uin);
      },
    });

    ctx.slots.register('chat.header.actions', {
      id: 'albums',
      priority: 60,
      label: '群相册',
      renderIcon: (sizeClass) => <Images className={sizeClass} aria-hidden="true" />,
      when: ({ conversation }) => conversation.peer.scene === 'group',
      render: ({ conversation }) => (
        <ChatHeaderActionButton icon={<Images />} label="群相册" onPress={() => open(conversation.peer.uin)} />
      ),
    });
  },
};
