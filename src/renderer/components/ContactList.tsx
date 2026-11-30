import { Button, SearchField, Spinner, Tabs } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { VList } from 'virtua';

import { type Friend, friendName, type Group } from '#core/model/contact.ts';
import { type Peer, type Scene, samePeer } from '#core/model/peer.ts';
import PeerAvatar from '@/components/PeerAvatar';
import { core, errorMessage } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

const collator = new Intl.Collator('zh-Hans-CN', { numeric: true });
const kindLabels = { friend: '好友', group: '群聊' } satisfies Record<Scene, string>;
const emptyLabels = { friend: '还没有好友', group: '还没有群聊' } satisfies Record<Scene, string>;
const noMatchLabels = { friend: '没有找到好友', group: '没有找到群聊' } satisfies Record<Scene, string>;

type Row =
  | { kind: 'category'; key: string; id: number; name: string; count: number; open: boolean }
  | { kind: 'item'; key: string; peer: Peer; name: string; subtitle: string | undefined };

function friendRow(friend: Friend): Row {
  const name = friendName(friend);
  const subtitle = friend.remark && friend.nickname !== friend.remark ? friend.nickname : friend.bio || undefined;
  return { kind: 'item', key: `friend:${friend.uin}`, peer: { scene: 'friend', uin: friend.uin }, name, subtitle };
}

function groupRow(group: Group): Row {
  return {
    kind: 'item',
    key: `group:${group.uin}`,
    peer: { scene: 'group', uin: group.uin },
    name: group.name,
    subtitle: `${group.memberCount} 位成员`,
  };
}

/**
 * Friends grouped and ordered by `categoryId`, and sorted by display name within each category.
 * While searching, returns a flat list in match order instead.
 */
function buildFriendRows(
  friends: readonly Friend[],
  matched: readonly Friend[],
  searching: boolean,
  expanded: ReadonlySet<number>,
): Row[] {
  if (searching) return matched.map(friendRow);
  const byCategory = new Map<number, { name: string; members: Friend[] }>();
  for (const friend of friends) {
    const entry = byCategory.get(friend.categoryId);
    if (entry) {
      if (!entry.name && friend.category) entry.name = friend.category;
      entry.members.push(friend);
    } else {
      byCategory.set(friend.categoryId, { name: friend.category, members: [friend] });
    }
  }
  const rows: Row[] = [];
  for (const [id, { name, members }] of [...byCategory.entries()].sort(([a], [b]) => a - b)) {
    const open = expanded.has(id);
    const label = name || (id === 0 ? '未分组' : `分组 ${id}`);
    rows.push({ kind: 'category', key: `category:${id}`, id, name: label, count: members.length, open });
    if (!open) continue;
    for (const friend of members.toSorted((a, b) => collator.compare(friendName(a), friendName(b)))) {
      rows.push(friendRow(friend));
    }
  }
  return rows;
}

interface Props {
  selected: Peer | undefined;
  onSelect: (peer: Peer) => void;
  onOpenChat: (peer: Peer) => void;
}

export default function ContactList({ selected, onSelect, onOpenChat }: Props) {
  const [kind, setKind] = useState<Scene>(() => selected?.scene ?? 'friend');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set([0]));
  const friends = useQuery(core.contacts.friends.queryOptions());
  const groups = useQuery(core.contacts.groups.queryOptions());

  const sortedFriends = useMemo(
    () => friends.data?.toSorted((a, b) => collator.compare(friendName(a), friendName(b))),
    [friends.data],
  );
  const sortedGroups = useMemo(() => groups.data?.toSorted((a, b) => collator.compare(a.name, b.name)), [groups.data]);

  const friendIndex = useMemo(
    () =>
      new SearchIndex(sortedFriends ?? [], (friend) => ({
        names: [friend.remark, friend.nickname, friend.qid],
        number: friend.uin,
      })),
    [sortedFriends],
  );
  const groupIndex = useMemo(
    () => new SearchIndex(sortedGroups ?? [], (group) => ({ names: [group.name], number: group.uin })),
    [sortedGroups],
  );

  const searching = query.trim() !== '';
  const matchedFriends = useMemo(
    () => (searching ? friendIndex.search(query) : (sortedFriends ?? [])),
    [searching, friendIndex, query, sortedFriends],
  );
  const matchedGroups = useMemo(
    () => (searching ? groupIndex.search(query) : (sortedGroups ?? [])),
    [searching, groupIndex, query, sortedGroups],
  );

  const rows = useMemo<Row[]>(() => {
    if (kind === 'group') return matchedGroups.map(groupRow);
    return buildFriendRows(friends.data ?? [], matchedFriends, searching, expanded);
  }, [kind, friends.data, matchedFriends, matchedGroups, searching, expanded]);

  const toggleCategory = (id: number) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const activeQuery = kind === 'friend' ? friends : groups;
  let body: ReactNode;
  if (activeQuery.isPending) {
    body = (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  } else if (activeQuery.isError) {
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
        <p className="text-danger text-sm">{errorMessage(activeQuery.error)}</p>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void activeQuery.refetch()}
          isPending={activeQuery.isFetching}
        >
          重试
        </Button>
      </div>
    );
  } else if (rows.length === 0) {
    body = (
      <p className="px-6 py-10 text-center text-muted text-sm">{searching ? noMatchLabels[kind] : emptyLabels[kind]}</p>
    );
  } else {
    body = (
      <VList data={rows} className="min-h-0 flex-1 pb-2">
        {(row) => {
          if (row.kind === 'category') {
            return (
              <div key={row.key} className="px-2 pt-2 pb-0.5 first:pt-0.5">
                <button
                  type="button"
                  aria-expanded={row.open}
                  onClick={() => toggleCategory(row.id)}
                  className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-left text-muted text-xs outline-none transition-colors hover:bg-default-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus"
                >
                  <ChevronRight className={`size-3.5 shrink-0 transition-transform ${row.open ? 'rotate-90' : ''}`} />
                  <span className="min-w-0 flex-1 truncate font-medium">{row.name}</span>
                  <span className="shrink-0 opacity-70">{row.count}</span>
                </button>
              </div>
            );
          }
          const active = selected !== undefined && samePeer(selected, row.peer);
          return (
            <div key={row.key} className="px-2 py-0.5">
              <button
                type="button"
                aria-current={active ? 'true' : undefined}
                onClick={() => onSelect(row.peer)}
                onDoubleClick={() => onOpenChat(row.peer)}
                className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent ${
                  active ? 'bg-accent text-accent-foreground' : 'hover:bg-default-hover'
                }`}
              >
                <PeerAvatar peer={row.peer} name={row.name} size="sm" />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium text-sm">{row.name}</span>
                  {row.subtitle && (
                    <span className={`truncate text-xs ${active ? 'opacity-80' : 'text-muted'}`}>{row.subtitle}</span>
                  )}
                </div>
              </button>
            </div>
          );
        }}
      </VList>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SearchField aria-label="搜索联系人" value={query} onChange={setQuery} className="shrink-0 px-2 pb-1.5">
        <SearchField.Group>
          <SearchField.SearchIcon />
          <SearchField.Input placeholder="搜索" />
          <SearchField.ClearButton />
        </SearchField.Group>
      </SearchField>
      <Tabs
        selectedKey={kind}
        onSelectionChange={(key) => setKind(key as Scene)}
        className="flex min-h-0 flex-1 flex-col gap-0"
      >
        <div className="shrink-0 px-2 pb-1.5">
          <Tabs.ListContainer>
            <Tabs.List aria-label="联系人分类" className="w-full">
              <Tabs.Tab id="friend" className="h-7 gap-1.5 px-2 text-xs">
                {kindLabels.friend}
                {friends.data && <span className="text-[11px] opacity-70">{matchedFriends.length}</span>}
                <Tabs.Indicator />
              </Tabs.Tab>
              <Tabs.Tab id="group" className="h-7 gap-1.5 px-2 text-xs">
                {kindLabels.group}
                {groups.data && <span className="text-[11px] opacity-70">{matchedGroups.length}</span>}
                <Tabs.Indicator />
              </Tabs.Tab>
            </Tabs.List>
          </Tabs.ListContainer>
        </div>
        <Tabs.Panel id="friend" className="mt-0 flex min-h-0 flex-1 flex-col p-0">
          {body}
        </Tabs.Panel>
        <Tabs.Panel id="group" className="mt-0 flex min-h-0 flex-1 flex-col p-0">
          {body}
        </Tabs.Panel>
      </Tabs>
    </div>
  );
}
