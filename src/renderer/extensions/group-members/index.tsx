import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { Button, Tooltip } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { Users } from 'lucide-react';

import { ChatHeaderActionButton, useChatHeaderActionContext } from '@/components/ChatHeaderActions';
import MemberPanel from '@/components/MemberPanel';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { core } from '@/lib/rpc';

export const groupMembersPanelId = 'group-members';

/** Toggle for the right-side member column, showing the group's member count once loaded. */
function MemberToggle({ group, isOpen, onToggle }: { group: number; isOpen: boolean; onToggle: () => void }) {
  const { inOverflow } = useChatHeaderActionContext();
  const info = useQuery(core.contacts.group.queryOptions({ uin: group }));
  const count = info.data?.memberCount;
  const action = isOpen ? '收起群成员' : '展开群成员';
  const ariaLabel = count !== undefined ? `${action}（${count} 位成员）` : action;
  if (inOverflow) {
    return (
      <ChatHeaderActionButton
        icon={<Users />}
        label="群成员"
        ariaLabel={ariaLabel}
        active={isOpen}
        ariaExpanded={isOpen}
        trailing={count}
        onPress={onToggle}
      />
    );
  }
  return (
    <Tooltip delay={300}>
      <Button
        size="sm"
        variant={isOpen ? 'secondary' : 'ghost'}
        aria-expanded={isOpen}
        aria-label={ariaLabel}
        onPress={onToggle}
        className={`app-no-drag h-9 shrink-0 gap-1 rounded-full px-2.5 text-sm leading-none tabular-nums md:h-8 ${
          isOpen ? 'bg-accent-soft text-accent-soft-foreground' : 'text-muted hover:text-foreground'
        }`}
      >
        <Users className="size-3.5 shrink-0" aria-hidden="true" />
        {count !== undefined && <span>{count}</span>}
      </Button>
      <Tooltip.Content placement="bottom" className="text-xs">
        {action}
      </Tooltip.Content>
    </Tooltip>
  );
}

export const groupMembersEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.groupMembers,
  activate(ctx) {
    ctx.commands.register({
      id: 'group.members.toggle',
      title: '显示 / 隐藏群成员',
      category: '当前会话',
      keywords: ['群成员', '成员列表', 'members'],
      icon: <Users className="size-4" aria-hidden="true" />,
      priority: 90,
      when: () => ctx.workspace.getActiveChat()?.peer.scene === 'group',
      run: () => {
        const chat = ctx.workspace.getActiveChat();
        if (chat?.peer.scene === 'group') ctx.workspace.toggleSidePanel(groupMembersPanelId);
      },
    });

    ctx.panels.registerChatSidePanel({
      id: groupMembersPanelId,
      title: '群成员',
      priority: 100,
      when: ({ conversation }) => conversation.peer.scene === 'group',
      render: ({ conversation, isOpen }) => <MemberPanel group={conversation.peer.uin} isOpen={isOpen} />,
    });

    ctx.slots.register('chat.header.actions', {
      id: 'member-toggle',
      priority: 100,
      when: ({ conversation }) => conversation.peer.scene === 'group',
      render: ({ conversation, activeSidePanel, toggleSidePanel }) => (
        <MemberToggle
          group={conversation.peer.uin}
          isOpen={activeSidePanel === groupMembersPanelId}
          onToggle={() => toggleSidePanel(groupMembersPanelId)}
        />
      ),
    });
  },
};
