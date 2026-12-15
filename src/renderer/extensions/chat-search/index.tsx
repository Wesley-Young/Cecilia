import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { Button } from '@heroui/react';
import { Search } from 'lucide-react';

import ChatSearchPanel from '@/components/ChatSearchPanel';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';

export const chatSearchPanelId = 'chat-search';

function SearchToggle({ isOpen, onToggle }: { isOpen: boolean; onToggle: () => void }) {
  return (
    <Button
      isIconOnly
      size="sm"
      variant={isOpen ? 'secondary' : 'ghost'}
      aria-expanded={isOpen}
      aria-label={isOpen ? '关闭聊天记录搜索' : '搜索聊天记录'}
      onPress={onToggle}
      className={`app-no-drag size-9 shrink-0 rounded-full md:size-8 ${
        isOpen ? 'bg-accent-soft text-accent-soft-foreground' : 'text-muted hover:text-foreground'
      }`}
    >
      <Search className="size-3.5" aria-hidden="true" />
    </Button>
  );
}

export const chatSearchEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.chatSearch,
  activate(ctx) {
    ctx.commands.register({
      id: 'chat.search.toggle',
      title: '搜索当前会话记录',
      when: () => ctx.workspace.getActiveChat() !== null,
      run: () => {
        if (ctx.workspace.getActiveChat()) ctx.workspace.toggleSidePanel(chatSearchPanelId);
      },
    });

    ctx.panels.registerChatSidePanel({
      id: chatSearchPanelId,
      title: '搜索记录',
      priority: 90,
      render: ({ conversation, isOpen, close }) => (
        <ChatSearchPanel
          peer={conversation.peer}
          isOpen={isOpen}
          onClose={close}
          onJumpToMessage={(seq) => ctx.workspace.jumpToMessage(conversation.peer, seq)}
        />
      ),
    });

    ctx.slots.register('chat.header.actions', {
      id: 'chat-search-toggle',
      priority: 90,
      render: ({ activeSidePanel, toggleSidePanel }) => (
        <SearchToggle
          isOpen={activeSidePanel === chatSearchPanelId}
          onToggle={() => toggleSidePanel(chatSearchPanelId)}
        />
      ),
    });
  },
};
