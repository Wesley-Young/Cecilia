import { Button, Popover, Skeleton } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, FolderOpen, Megaphone, Sparkles } from 'lucide-react';
import { useRef } from 'react';

import { type Conversation, groupName } from '#core/model/contact.ts';
import { About, CardHeader, Field, Fields, FriendCard, useProfilePopover } from '@/components/ProfileCard';
import { fullDate } from '@/lib/format';
import { core } from '@/lib/rpc';

function GroupCard(props: {
  uin: number;
  name: string;
  onShowMembers: (() => void) | undefined;
  onShowAnnouncements: (() => void) | undefined;
  onShowEssence: (() => void) | undefined;
  onShowFiles: (() => void) | undefined;
}) {
  const { uin, name, onShowMembers, onShowAnnouncements, onShowEssence, onShowFiles } = props;
  const groupQuery = useQuery(core.contacts.group.queryOptions({ uin }));
  const group = groupQuery.data ?? undefined;
  const title = group ? groupName(group) : name;
  const groupTitle = group?.name && group.name !== title ? group.name : undefined;
  const announcement = group?.announcement.trim() ?? '';
  return (
    <>
      <CardHeader peer={{ scene: 'group', uin }} name={title} subtitle={groupTitle} copyLabel="复制群号" />
      {group?.description && <About text={group.description} />}
      {(announcement || onShowAnnouncements) && (
        <div className="mx-4 mb-3">
          {onShowAnnouncements ? (
            <button
              type="button"
              onClick={onShowAnnouncements}
              className="group block w-full cursor-pointer rounded-xl bg-default px-3 py-2 text-left outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
            >
              <span className="mb-0.5 flex items-center justify-between gap-1 text-muted text-xs">
                <span className="flex items-center gap-1">
                  <Megaphone className="size-3" />
                  公告
                </span>
                <ChevronRight
                  aria-hidden="true"
                  className="size-3.5 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
                />
              </span>
              {groupQuery.isPending ? (
                <Skeleton className="my-0.5 h-4 w-24 rounded-md" />
              ) : announcement ? (
                <span className="line-clamp-2 whitespace-pre-wrap break-words">{announcement}</span>
              ) : (
                <span className="block text-muted">暂无公告</span>
              )}
            </button>
          ) : (
            <div className="rounded-xl bg-default px-3 py-2">
              <p className="mb-0.5 flex items-center gap-1 text-muted text-xs">
                <Megaphone className="size-3" />
                公告
              </p>
              <p className="selectable line-clamp-2 whitespace-pre-wrap break-words">{announcement}</p>
            </div>
          )}
        </div>
      )}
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
      </Fields>
      {(onShowEssence || onShowFiles) && (
        <div className="flex gap-1 border-separator border-t p-1.5">
          {onShowEssence && (
            <Button variant="ghost" size="sm" className="flex-1" onPress={onShowEssence}>
              <Sparkles className="size-4" />
              群精华
            </Button>
          )}
          {onShowFiles && (
            <Button variant="ghost" size="sm" className="flex-1" onPress={onShowFiles}>
              <FolderOpen className="size-4" />
              群文件
            </Button>
          )}
        </div>
      )}
    </>
  );
}

interface Props {
  conversation: Conversation;
  /** Expands the member column when collapsed; absent while it is already open or for friend conversations. */
  onShowMembers: (() => void) | undefined;
  /** Opens the group's announcements dialog; absent for friend conversations. */
  onShowAnnouncements: (() => void) | undefined;
  /** Opens the group's essence messages dialog; absent for friend conversations. */
  onShowEssence: (() => void) | undefined;
  /** Opens the group's shared files dialog; absent for friend conversations. */
  onShowFiles: (() => void) | undefined;
}

/**
 * The conversation's name; opens a card about the friend or group. Its padding hangs into the header's gutter, so
 * the parent offsets it (a negative margin here would shrink the width it asks for and cut the name short).
 */
export default function ChatTitle({
  conversation,
  onShowMembers,
  onShowAnnouncements,
  onShowEssence,
  onShowFiles,
}: Props) {
  const { peer, name } = conversation;
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useProfilePopover(peer.uin, trigger, peer.scene === 'friend');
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
              uin={peer.uin}
              name={name}
              onShowMembers={
                onShowMembers &&
                (() => {
                  popover.close();
                  onShowMembers();
                })
              }
              onShowAnnouncements={
                onShowAnnouncements &&
                (() => {
                  popover.close();
                  onShowAnnouncements();
                })
              }
              onShowEssence={
                onShowEssence &&
                (() => {
                  popover.close();
                  onShowEssence();
                })
              }
              onShowFiles={
                onShowFiles &&
                (() => {
                  popover.close();
                  onShowFiles();
                })
              }
            />
          ) : (
            <FriendCard uin={peer.uin} name={name} />
          )}
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}
