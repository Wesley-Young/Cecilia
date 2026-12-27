import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { Images } from 'lucide-react';

import { AnimatedChatOverlay } from '@/components/AnimatedChatOverlay';
import GroupAlbumsDialog from '@/components/GroupAlbumsDialog';
import { CardNavRow } from '@/components/ProfileCard';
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

    ctx.slots.register('chat.title.card-actions', {
      id: 'albums',
      priority: 80,
      render: ({ conversation, closePopover }) =>
        conversation.peer.scene === 'group' ? (
          <CardNavRow
            icon={<Images />}
            label="群相册"
            onPress={() => {
              closePopover();
              open(conversation.peer.uin);
            }}
          />
        ) : null,
    });
  },
};
