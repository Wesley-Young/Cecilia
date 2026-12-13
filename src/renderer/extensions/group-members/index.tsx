import { Chip } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { Users } from 'lucide-react';

import { essentialExtensionIds } from '#core/model/extension.ts';
import MemberPanel from '@/components/MemberPanel';
import { getActiveChatSession } from '@/lib/extensions/chat-session';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { core } from '@/lib/rpc';

export const groupMembersPanelId = 'group-members';

/** Toggle for the right-side member column, showing the group's member count once loaded. */
function MemberToggle({ group, isOpen, onToggle }: { group: number; isOpen: boolean; onToggle: () => void }) {
  const info = useQuery(core.contacts.group.queryOptions({ uin: group }));
  const count = info.data?.memberCount;
  const action = isOpen ? '收起群成员' : '展开群成员';
  return (
    <button
      type="button"
      aria-expanded={isOpen}
      aria-label={count !== undefined ? `${action}（${count} 位成员）` : action}
      onClick={onToggle}
      className="app-no-drag flex shrink-0 cursor-pointer rounded-full outline-none press-scale hover:opacity-85 focus-visible:ring-2 focus-visible:ring-focus"
    >
      <Chip
        variant="soft"
        color={isOpen ? 'accent' : 'default'}
        className={`h-9 shrink-0 gap-1 rounded-full px-2.5 text-sm leading-none tabular-nums transition-colors duration-180 md:h-8 ${isOpen ? '' : 'bg-default-hover'}`}
      >
        <Users className="size-3.5 shrink-0" aria-hidden="true" />
        {count !== undefined && <span>{count}</span>}
      </Chip>
    </button>
  );
}

export const groupMembersEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.groupMembers,
  activate(ctx) {
    ctx.commands.register({
      id: 'group.members.toggle',
      title: '显示 / 隐藏群成员',
      run: () => {
        const session = getActiveChatSession();
        if (session?.peer.scene === 'group') session.toggleSidePanel(groupMembersPanelId);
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
      render: ({ conversation, activeSidePanel, toggleSidePanel, titleMotion }) =>
        conversation.peer.scene === 'group' ? (
          <div className={titleMotion}>
            <MemberToggle
              group={conversation.peer.uin}
              isOpen={activeSidePanel === groupMembersPanelId}
              onToggle={() => toggleSidePanel(groupMembersPanelId)}
            />
          </div>
        ) : null,
    });
  },
};
