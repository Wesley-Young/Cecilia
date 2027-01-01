import { type GroupMember, isMemberMuted, isRobotUin } from '@acidify/cecilia-core/model/contact';
import { Button, SearchField, Spinner, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { MicOff, RefreshCw } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { VList } from 'virtua';

import MemberBadge, { RobotIcon } from '@/components/MemberBadge';
import PeerAvatar from '@/components/PeerAvatar';
import PersonButton from '@/components/PersonButton';
import { muteRemaining, roleLabels } from '@/lib/format';
import { displayMemberName, friendRemarksByUin, memberRoles, memberSearchFields, sortMembers } from '@/lib/members';
import { useShowFriendRemarkInGroup } from '@/lib/preferences';
import { core, errorMessage } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

type Row = { kind: 'section'; key: string; label: string } | { kind: 'member'; key: string; member: GroupMember };

const memberRow = (member: GroupMember): Row => ({ kind: 'member', key: `member:${member.uin}`, member });

/**
 * Every member under a heading per role, from members already in listing order; while searching, the members found,
 * best match first.
 */
function toRows(members: GroupMember[], index: SearchIndex<GroupMember> | undefined, query: string) {
  if (index) return index.search(query).map(memberRow);
  const rows: Row[] = [];
  for (const role of memberRoles) {
    const inRole = members.filter((member) => member.role === role);
    if (inRole.length === 0) continue;
    // There is one owner; counting it says nothing.
    const label = role === 'owner' ? roleLabels[role] : `${roleLabels[role]} (${inRole.length})`;
    rows.push({ kind: 'section', key: `section:${role}`, label });
    for (const member of inRole) rows.push(memberRow(member));
  }
  return rows;
}

/** Opens the member's card on a click, and their menu on a right click. */
function MemberRow({
  group,
  member,
  friendRemarks,
  showRole,
  nowSeconds,
}: {
  group: number;
  member: GroupMember;
  friendRemarks: ReadonlyMap<number, string> | undefined;
  showRole: boolean;
  nowSeconds: number;
}) {
  const name = displayMemberName(member, friendRemarks);
  const muted = isMemberMuted(member, nowSeconds);
  return (
    <PersonButton
      chat={{ scene: 'group', uin: group }}
      uin={member.uin}
      name={name}
      placement="left top"
      className="flex w-full items-center gap-2 px-3 py-1 text-left transition-colors hover:bg-default-hover"
    >
      <PeerAvatar peer={{ scene: 'friend', uin: member.uin }} name={name} size="xs" />
      <span className="flex min-w-0 flex-1 items-center gap-1">
        {isRobotUin(member.uin) && <RobotIcon />}
        <span className="min-w-0 truncate text-[13px]">{name}</span>
        {muted && (
          <span
            className="inline-flex shrink-0"
            title={`禁言中，剩余 ${muteRemaining(member.mutedUntil - nowSeconds)}`}
          >
            <MicOff className="size-3 text-warning-soft-foreground" aria-label="禁言中" />
          </span>
        )}
      </span>
      <MemberBadge member={member} showLevel={false} fallbackRole={showRole} className="max-w-24" />
    </PersonButton>
  );
}

interface Props {
  group: number;
  isOpen: boolean;
}

function MemberPanelContent({ group, isOpen }: Props) {
  const members = useQuery(core.contacts.members.queryOptions({ group }));
  const friends = useQuery(core.contacts.friends.queryOptions());
  const showFriendRemarkInGroup = useShowFriendRemarkInGroup();
  const online = useQuery(core.login.state.queryOptions()).data?.kind === 'online';
  const refreshMembers = useMutation({
    ...core.contacts.refreshMembers.mutationOptions(),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const [query, setQuery] = useState('');
  const [nowSeconds, setNowSeconds] = useState(() => Math.floor(Date.now() / 1000));

  const hasMutedMember = useMemo(
    () => members.data?.some((member) => isMemberMuted(member, nowSeconds)) ?? false,
    [members.data, nowSeconds],
  );

  useEffect(() => {
    if (!isOpen || !hasMutedMember) return;
    setNowSeconds(Math.floor(Date.now() / 1000));
    const timer = setInterval(() => setNowSeconds(Math.floor(Date.now() / 1000)), 15_000);
    return () => clearInterval(timer);
  }, [hasMutedMember, isOpen]);

  // Spelling out every name is the costly part of searching, so build the index only while searching. Search results
  // that match equally well keep the listing order.
  const searching = query.trim() !== '';
  const allFriendRemarks = useMemo(
    () => (showFriendRemarkInGroup || searching ? friendRemarksByUin(friends.data) : undefined),
    [showFriendRemarkInGroup, searching, friends.data],
  );
  const displayRemarks = showFriendRemarkInGroup ? allFriendRemarks : undefined;
  const sorted = useMemo(
    () => members.data && sortMembers(members.data, displayRemarks),
    [members.data, displayRemarks],
  );
  const index = useMemo(
    () =>
      searching && sorted
        ? new SearchIndex(sorted, (member) => memberSearchFields(member, allFriendRemarks))
        : undefined,
    [searching, sorted, allFriendRemarks],
  );
  const rows = useMemo(() => (sorted ? toRows(sorted, index, query) : []), [sorted, index, query]);

  let body: ReactNode;
  if (members.isPending) {
    body = (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  } else if (members.isError) {
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
        <p className="text-danger text-sm">{errorMessage(members.error)}</p>
        <Button size="sm" variant="secondary" onPress={() => void members.refetch()} isPending={members.isFetching}>
          重试
        </Button>
      </div>
    );
  } else if (rows.length === 0) {
    body = <p className="px-4 py-8 text-center text-muted text-sm">没有找到成员</p>;
  } else {
    body = (
      <VList data={rows} className="flex-1 pb-2">
        {(row) =>
          row.kind === 'section' ? (
            <p key={row.key} className="px-3 pt-3 pb-1 text-muted text-xs">
              {row.label}
            </p>
          ) : (
            <MemberRow
              key={row.key}
              group={group}
              member={row.member}
              friendRemarks={displayRemarks}
              showRole={Boolean(query.trim())}
              nowSeconds={nowSeconds}
            />
          )
        }
      </VList>
    );
  }

  return (
    <aside
      aria-label="群成员"
      className={`flex h-full min-h-0 w-52 flex-col border-separator border-l bg-background transition-[opacity,translate] motion-reduce:transition-none ${
        isOpen
          ? 'translate-x-0 opacity-100 duration-220 ease-spring-gentle'
          : 'translate-x-3 opacity-0 duration-160 ease-exit'
      }`}
    >
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 pt-1 pr-2 pl-3">
        <h3 className="font-semibold text-sm">成员</h3>
        <Button
          variant="ghost"
          size="sm"
          isIconOnly
          aria-label="刷新群成员"
          isDisabled={!online || refreshMembers.isPending}
          onPress={() => refreshMembers.mutate({ group })}
          className="text-muted hover:text-foreground"
        >
          <RefreshCw className={`size-3.5 ${refreshMembers.isPending ? 'animate-spin' : ''}`} aria-hidden="true" />
        </Button>
      </div>
      <SearchField aria-label="搜索成员" value={query} onChange={setQuery} className="shrink-0 px-2 pb-1">
        <SearchField.Group>
          <SearchField.SearchIcon />
          <SearchField.Input placeholder="搜索" />
          <SearchField.ClearButton />
        </SearchField.Group>
      </SearchField>
      <div className="flex min-h-0 flex-1 flex-col motion-safe:animate-fade-in">{body}</div>
    </aside>
  );
}

/** A group's members, in a collapsible column to the right of the conversation. */
export default function MemberPanel({ group, isOpen }: Props) {
  const [hasOpened, setHasOpened] = useState(isOpen);
  if (isOpen && !hasOpened) setHasOpened(true);

  return (
    <div
      inert={!isOpen}
      aria-hidden={!isOpen}
      className={`min-h-0 shrink-0 overflow-hidden transition-[width] motion-reduce:transition-none ${
        isOpen ? 'w-52 duration-260 ease-spring-gentle' : 'w-0 duration-200 ease-exit'
      }`}
    >
      {hasOpened && <MemberPanelContent group={group} isOpen={isOpen} />}
    </div>
  );
}
