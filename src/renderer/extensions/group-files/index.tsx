import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { FolderOpen } from 'lucide-react';

import { AnimatedChatOverlay } from '@/components/AnimatedChatOverlay';
import GroupFilesDialog from '@/components/GroupFilesDialog';
import { CardNavRow } from '@/components/ProfileCard';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';

export const groupFilesEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.groupFiles,
  activate(ctx) {
    const open = (groupUin: number) => {
      ctx.overlays.open(`files:${groupUin}`, ({ close }) => (
        <AnimatedChatOverlay close={close}>
          {({ isOpen, onClose }) => <GroupFilesDialog group={groupUin} isOpen={isOpen} onClose={onClose} />}
        </AnimatedChatOverlay>
      ));
    };

    ctx.commands.register({
      id: 'group.files.open',
      title: '查看群文件',
      category: '当前会话',
      keywords: ['群文件', '文件', 'files'],
      icon: <FolderOpen className="size-4" aria-hidden="true" />,
      priority: 60,
      when: () => ctx.workspace.getActiveChat()?.peer.scene === 'group',
      run: (groupUin) => {
        const active = ctx.workspace.getActiveChat();
        const uin =
          typeof groupUin === 'number' ? groupUin : active?.peer.scene === 'group' ? active.peer.uin : undefined;
        if (typeof uin === 'number') open(uin);
      },
    });

    ctx.slots.register('chat.title.card-actions', {
      id: 'files',
      priority: 90,
      render: ({ conversation, closePopover }) =>
        conversation.peer.scene === 'group' ? (
          <CardNavRow
            icon={<FolderOpen />}
            label="群文件"
            onPress={() => {
              closePopover();
              open(conversation.peer.uin);
            }}
          />
        ) : null,
    });
  },
};
