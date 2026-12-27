import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { Button } from '@heroui/react';
import { Search } from 'lucide-react';

import { AnimatedChatOverlay } from '@/components/AnimatedChatOverlay';
import ChatSearchDialog from '@/components/ChatSearchDialog';
import { CardNavRow } from '@/components/ProfileCard';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';

const overlayKey = 'chat-search';

export const chatSearchEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.chatSearch,
  activate(ctx) {
    let dismissOpen: (() => void) | null = null;

    const open = (peer: Peer) => {
      ctx.overlays.open(overlayKey, ({ close }) => (
        <AnimatedChatOverlay
          close={() => {
            dismissOpen = null;
            close();
          }}
        >
          {({ isOpen, onClose }) => {
            dismissOpen = isOpen ? onClose : null;
            return (
              <ChatSearchDialog
                peer={peer}
                isOpen={isOpen}
                onClose={onClose}
                onJumpToMessage={(seq) => ctx.workspace.jumpToMessage(peer, seq)}
              />
            );
          }}
        </AnimatedChatOverlay>
      ));
    };

    const toggle = (peer?: Peer) => {
      if (dismissOpen) {
        dismissOpen();
        return;
      }
      const target = peer ?? ctx.workspace.getActiveChat()?.peer;
      if (target) open(target);
    };

    ctx.commands.register({
      id: 'chat.search.toggle',
      title: '搜索聊天记录',
      category: '当前会话',
      keywords: ['搜索', '聊天记录', '消息', 'search'],
      icon: <Search className="size-4" aria-hidden="true" />,
      priority: 100,
      when: () => ctx.workspace.getActiveChat() !== null,
      run: () => toggle(),
    });

    ctx.slots.register('chat.title.card-actions', {
      id: 'chat-search',
      priority: 110,
      render: ({ conversation, closePopover }) => (
        <CardNavRow
          icon={<Search />}
          label="搜索聊天记录"
          onPress={() => {
            closePopover();
            open(conversation.peer);
          }}
        />
      ),
    });

    // Dataline conversations have no profile card popover; keep a header trigger there.
    ctx.slots.register('chat.header.actions', {
      id: 'chat-search-toggle',
      priority: 90,
      render: ({ conversation }) =>
        conversation.peer.scene === 'dataline' ? (
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label="搜索聊天记录"
            onPress={() => open(conversation.peer)}
            className="app-no-drag size-9 shrink-0 rounded-full text-muted hover:text-foreground md:size-8"
          >
            <Search className="size-3.5" aria-hidden="true" />
          </Button>
        ) : null,
    });
  },
};
