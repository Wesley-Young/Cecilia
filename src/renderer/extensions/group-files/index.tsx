import { Button } from '@heroui/react';
import { FolderOpen } from 'lucide-react';

import { essentialExtensionIds } from '#core/model/extension.ts';
import { AnimatedChatOverlay } from '@/components/AnimatedChatOverlay';
import GroupFilesDialog from '@/components/GroupFilesDialog';
import { getActiveChatSession } from '@/lib/extensions/chat-session';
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
      run: (groupUin) => {
        const uin = typeof groupUin === 'number' ? groupUin : getActiveChatSession()?.peer.uin;
        if (typeof uin === 'number') open(uin);
      },
    });

    ctx.slots.register('chat.title.card-actions', {
      id: 'files',
      priority: 90,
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
            <FolderOpen className="size-4" />
            群文件
          </Button>
        ) : null,
    });
  },
};
