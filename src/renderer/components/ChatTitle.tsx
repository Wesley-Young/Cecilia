import { type Conversation, groupName } from '@acidify/cecilia-core/model/contact';
import { Button, Chip, Popover } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, MicOff } from 'lucide-react';
import { useRef } from 'react';

import { ExtensionSlot } from '@/components/ExtensionSlot';
import { About, Badges, CardHeader, Field, Fields, FriendCard, useProfilePopover } from '@/components/ProfileCard';
import { fullDate } from '@/lib/format';
import { core } from '@/lib/rpc';

function GroupCard(props: {
  conversation: Conversation;
  onShowMembers: (() => void) | undefined;
  closePopover: () => void;
  openSidePanel: (id: string) => void;
}) {
  const { conversation, onShowMembers, closePopover, openSidePanel } = props;
  const { peer, name } = conversation;
  const uin = peer.uin;
  const groupQuery = useQuery(core.contacts.group.queryOptions({ uin }));
  const groupCategoriesQuery = useQuery(core.contacts.groupCategories.queryOptions());
  const group = groupQuery.data ?? undefined;
  const assignedCategoryId = groupCategoriesQuery.data?.assignments[String(uin)];
  const groupCategory = assignedCategoryId
    ? groupCategoriesQuery.data?.categories.find((category) => category.id === assignedCategoryId)
    : undefined;
  const title = group ? groupName(group) : name;
  const groupTitle = group?.name && group.name !== title ? group.name : undefined;
  return (
    <>
      <CardHeader peer={{ scene: 'group', uin }} name={title} subtitle={groupTitle} copyLabel="复制群号" />
      <Badges>
        {group?.wholeMuted && (
          <Chip size="sm" variant="soft" color="warning" className="gap-1">
            <MicOff className="size-3" aria-hidden="true" />
            全员禁言中
          </Chip>
        )}
      </Badges>
      {group?.description && <About text={group.description} />}
      <ExtensionSlot name="chat.title.card-body" props={{ conversation, closePopover, openSidePanel }} />
      <Fields>
        {group && !onShowMembers && (
          <Field label="成员">
            {group.memberCount} / {group.capacity}
          </Field>
        )}
        {group && onShowMembers && (
          <Field label="成员">
            <button
              type="button"
              onClick={onShowMembers}
              className="inline-flex cursor-pointer items-center gap-0.5 rounded text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
            >
              {group.memberCount} / {group.capacity}
              <ChevronRight className="size-3.5" />
            </button>
          </Field>
        )}
        {group && group.createdAt > 0 && <Field label="创建于">{fullDate(group.createdAt)}</Field>}
        {groupCategory && <Field label="分组">{groupCategory.name}</Field>}
      </Fields>
    </>
  );
}

interface Props {
  conversation: Conversation;
  /** Expands the member column when collapsed; absent while it is already open or for friend conversations. */
  onShowMembers: (() => void) | undefined;
  /** Opens a chat side panel registered by an extension. */
  openSidePanel: (id: string) => void;
}

/**
 * The conversation's name; opens a card about the friend or group. Its padding hangs into the header's gutter, so
 * the parent offsets it (a negative margin here would shrink the width it asks for and cut the name short).
 */
export default function ChatTitle({ conversation, onShowMembers, openSidePanel }: Props) {
  const { peer, name } = conversation;
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useProfilePopover(peer.uin, trigger, peer.scene === 'friend');
  if (peer.scene === 'dataline') {
    return <span className="min-w-0 max-w-full truncate px-2 font-semibold text-base">{name}</span>;
  }
  return (
    <Popover isOpen={popover.isOpen} onOpenChange={popover.onOpenChange}>
      <Button
        ref={trigger}
        variant="ghost"
        size="sm"
        onHoverStart={popover.schedulePrefetch}
        onHoverEnd={popover.cancelPrefetch}
        onPressStart={popover.prefetchNow}
        onFocus={popover.schedulePrefetch}
        onBlur={popover.cancelPrefetch}
        className="app-no-drag min-w-0 max-w-full gap-1 px-2 font-semibold text-base"
      >
        <span className="truncate">{name}</span>
        <ChevronDown
          aria-hidden="true"
          className={`size-4 shrink-0 text-muted transition-transform duration-200 ease-spring-gentle ${popover.isOpen ? 'rotate-180' : ''}`}
        />
      </Button>
      <Popover.Content placement="bottom start" offset={6} className="app-no-drag w-80">
        <Popover.Dialog aria-label={peer.scene === 'group' ? '群资料' : '好友资料'} className="p-0 text-sm">
          {peer.scene === 'group' ? (
            <GroupCard
              conversation={conversation}
              closePopover={popover.close}
              openSidePanel={openSidePanel}
              onShowMembers={
                onShowMembers &&
                (() => {
                  popover.close();
                  onShowMembers();
                })
              }
            />
          ) : (
            <>
              <FriendCard uin={peer.uin} name={name} onDone={popover.close} />
              <ExtensionSlot
                name="chat.title.card-body"
                props={{ conversation, closePopover: popover.close, openSidePanel }}
              />
            </>
          )}
          <div className="flex flex-col gap-0.5 border-separator border-t p-1.5 empty:hidden">
            <ExtensionSlot
              name="chat.title.card-actions"
              props={{ conversation, closePopover: popover.close, openSidePanel }}
            />
          </div>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}
