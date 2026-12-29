import {
  type Friend,
  type FriendCategory,
  friendCategoryLabel,
  friendName,
  type Group,
  type GroupCategoriesState,
  groupName,
  isRobotUin,
  isServerCategoryId,
  sortFriendCategories,
  sortGroupCategories,
} from '@acidify/cecilia-core/model/contact';
import type { NotificationUnreadCounts } from '@acidify/cecilia-core/model/notification';
import { type NotificationScene, type Peer, samePeer } from '@acidify/cecilia-core/model/peer';
import { Button, Dropdown, SearchField, Separator, Spinner, Tabs, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Bell, Check, ChevronRight, Ellipsis, FolderCog, FolderInput, Heart, RefreshCw, UserPlus } from 'lucide-react';
import { type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { VList } from 'virtua';

import CategoriesDialog from '@/components/CategoriesDialog';
import { ContextMenu, ContextMenuItem, ContextSubmenu, type MenuPosition } from '@/components/ContextMenu';
import PeerAvatar from '@/components/PeerAvatar';
import { prefetchUserProfile } from '@/components/ProfileCard';
import { useIncreaseCount } from '@/components/useIncreaseCount';
import { compareNames } from '@/lib/collate';
import { core, errorMessage } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

/** Synthetic section key for the virtual Special Care section at the top of the friend list. */
const specialCareCategoryKey = 'category:special-care';
/** Synthetic section key for ungrouped chats when local group categories exist. */
const ungroupedGroupCategoryKey = 'group-category:__ungrouped__';
const ungroupedGroupActionId = '__ungrouped__';

const kindLabels = { friend: '好友', group: '群聊' } satisfies Record<NotificationScene, string>;
const emptyLabels = { friend: '还没有好友', group: '还没有群聊' } satisfies Record<NotificationScene, string>;
const notificationEntries: readonly { scene: NotificationScene; label: string; icon: typeof UserPlus }[] = [
  { scene: 'friend', label: '好友通知', icon: UserPlus },
  { scene: 'group', label: '群通知', icon: Bell },
];

/** Delay before hover or focus prefetches a friend's profile, so sweeping across the list makes no requests. */
const profilePrefetchDelay = 120;

export type ContactSelection = { kind: 'peer'; peer: Peer } | { kind: 'notifications'; scene: NotificationScene };

type ItemRow = {
  kind: 'item';
  key: string;
  peer: Peer;
  name: string;
  subtitle: string | undefined;
  specialCare?: boolean;
};
type Row =
  | {
      kind: 'category';
      key: string;
      scene: NotificationScene;
      name: string;
      count: number;
      open: boolean;
      special?: boolean;
      manageable?: boolean;
    }
  | { kind: 'empty'; key: string; label: string }
  | ItemRow;

interface SearchEntry {
  row: ItemRow;
  names: readonly string[];
  number: number;
}

function friendRow(friend: Friend, options: { keyPrefix?: string; showSpecialBadge?: boolean } = {}): ItemRow {
  const { keyPrefix = 'friend', showSpecialBadge = true } = options;
  const name = friendName(friend);
  const subtitle = friend.remark && friend.nickname !== friend.remark ? friend.nickname : friend.bio || undefined;
  return {
    kind: 'item',
    key: `${keyPrefix}:${friend.uin}`,
    peer: { scene: 'friend', uin: friend.uin },
    name,
    subtitle,
    specialCare: showSpecialBadge && friend.specialCare,
  };
}

function groupRow(group: Group): ItemRow {
  const name = groupName(group);
  const subtitle = group.name && group.name !== name ? group.name : `${group.memberCount} 位成员`;
  return { kind: 'item', key: `group:${group.uin}`, peer: { scene: 'group', uin: group.uin }, name, subtitle };
}

/**
 * Friends grouped into Special Care first, then server categories in server display order (`sortId`), then synthetic
 * categories (such as robots), sorted by display name within each category.
 */
function buildFriendRows(
  friends: readonly Friend[],
  categories: readonly FriendCategory[] | undefined,
  expanded: ReadonlySet<string>,
): Row[] {
  const rows: Row[] = [];
  const specialCareFriends = friends.filter((friend) => friend.specialCare);
  if (specialCareFriends.length > 0) {
    const open = expanded.has(specialCareCategoryKey);
    rows.push({
      kind: 'category',
      key: specialCareCategoryKey,
      scene: 'friend',
      name: '特别关心',
      count: specialCareFriends.length,
      open,
      special: true,
    });
    if (open) {
      for (const friend of specialCareFriends.toSorted((a, b) => compareNames(friendName(a), friendName(b)))) {
        rows.push(friendRow(friend, { keyPrefix: 'special-friend', showSpecialBadge: false }));
      }
    }
  }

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

  const emitted = new Set<number>();
  const appendCategory = (id: number, name: string, members: readonly Friend[], server: boolean) => {
    emitted.add(id);
    const key = `category:${id}`;
    const open = expanded.has(key);
    const label = friendCategoryLabel(id, name);
    rows.push({
      kind: 'category',
      key,
      scene: 'friend',
      name: label,
      count: members.length,
      open,
      manageable: server,
    });
    if (!open) return;
    if (members.length === 0) {
      rows.push({ kind: 'empty', key: `empty:${id}`, label: '暂无好友' });
      return;
    }
    for (const friend of members.toSorted((a, b) => compareNames(friendName(a), friendName(b)))) {
      rows.push(friendRow(friend));
    }
  };

  if (categories && categories.length > 0) {
    for (const category of sortFriendCategories(categories)) {
      if (!isServerCategoryId(category.id) || emitted.has(category.id)) continue;
      const entry = byCategory.get(category.id);
      appendCategory(category.id, category.name || entry?.name || '', entry?.members ?? [], true);
    }
  }

  const remainingServer: [number, { name: string; members: Friend[] }][] = [];
  const remainingSynthetic: [number, { name: string; members: Friend[] }][] = [];
  for (const entry of byCategory.entries()) {
    if (emitted.has(entry[0])) continue;
    if (isServerCategoryId(entry[0])) remainingServer.push(entry);
    else remainingSynthetic.push(entry);
  }
  for (const [id, { name, members }] of remainingServer.sort(([a], [b]) => a - b)) {
    appendCategory(id, name, members, true);
  }
  for (const [id, { name, members }] of remainingSynthetic.sort(([a], [b]) => a - b)) {
    appendCategory(id, name, members, false);
  }
  return rows;
}

/**
 * Groups displayed flat when no local categories exist; once any local category exists, groups are organized into
 * user-ordered categories followed by an Ungrouped section (hidden when empty).
 */
function buildGroupRows(
  groups: readonly Group[],
  state: GroupCategoriesState | undefined,
  expanded: ReadonlySet<string>,
): Row[] {
  const categories = sortGroupCategories(state?.categories ?? []);
  if (categories.length === 0) {
    return groups.toSorted((a, b) => compareNames(groupName(a), groupName(b))).map(groupRow);
  }

  const validIds = new Set(categories.map((category) => category.id));
  const assignments = state?.assignments ?? {};
  const byCategory = new Map<string, Group[]>();
  const ungrouped: Group[] = [];
  for (const group of groups) {
    const assignedId = assignments[String(group.uin)];
    if (assignedId && validIds.has(assignedId)) {
      const list = byCategory.get(assignedId);
      if (list) list.push(group);
      else byCategory.set(assignedId, [group]);
    } else {
      ungrouped.push(group);
    }
  }

  const rows: Row[] = [];
  for (const category of categories) {
    const key = `group-category:${category.id}`;
    const open = expanded.has(key);
    const members = byCategory.get(category.id) ?? [];
    rows.push({
      kind: 'category',
      key,
      scene: 'group',
      name: category.name,
      count: members.length,
      open,
      manageable: true,
    });
    if (!open) continue;
    if (members.length === 0) {
      rows.push({ kind: 'empty', key: `empty:${key}`, label: '暂无群聊' });
      continue;
    }
    for (const group of members.toSorted((a, b) => compareNames(groupName(a), groupName(b)))) {
      rows.push(groupRow(group));
    }
  }

  if (ungrouped.length > 0) {
    const open = expanded.has(ungroupedGroupCategoryKey);
    rows.push({
      kind: 'category',
      key: ungroupedGroupCategoryKey,
      scene: 'group',
      name: '未分组',
      count: ungrouped.length,
      open,
      manageable: true,
    });
    if (open) {
      for (const group of ungrouped.toSorted((a, b) => compareNames(groupName(a), groupName(b)))) {
        rows.push(groupRow(group));
      }
    }
  }

  return rows;
}

function NotificationEntryButton({
  label,
  icon: Icon,
  active,
  unread,
  onClick,
}: {
  label: string;
  icon: typeof UserPlus;
  active: boolean;
  unread: number;
  onClick: () => void;
}) {
  const unreadIncreases = useIncreaseCount(unread);
  const badgeText = unread > 99 ? '99+' : String(unread);
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      aria-label={unread > 0 ? `${label}，${unread} 条未读` : label}
      onClick={onClick}
      className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar ${
        active ? 'bg-accent font-medium text-accent-foreground' : 'hover:bg-default-hover'
      }`}
    >
      <Icon className={`size-4 shrink-0 ${active ? '' : 'text-muted'}`} aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {unread > 0 && (
        <span
          key={unreadIncreases}
          aria-hidden="true"
          className={`min-w-5 ${unreadIncreases > 0 ? 'motion-safe:animate-pop' : ''} shrink-0 rounded-full px-1.5 text-center font-medium text-[11px] leading-5 tabular-nums ${
            active ? 'bg-accent-foreground/20 text-accent-foreground' : 'bg-accent text-accent-foreground'
          }`}
        >
          {badgeText}
        </span>
      )}
      <ChevronRight
        className={`size-3.5 shrink-0 ${active ? 'opacity-80' : 'text-muted opacity-60'}`}
        aria-hidden="true"
      />
    </button>
  );
}

interface Props {
  online: boolean;
  selected: ContactSelection | undefined;
  notificationUnread?: NotificationUnreadCounts;
  onSelect: (selection: ContactSelection) => void;
  onOpenChat: (peer: Peer) => void;
}

export default function ContactList({ online, selected, notificationUnread, onSelect, onOpenChat }: Props) {
  const [kind, setKind] = useState<NotificationScene>(() =>
    selected?.kind === 'peer' && selected.peer.scene === 'group' ? 'group' : 'friend',
  );
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set([specialCareCategoryKey, 'category:0', ungroupedGroupCategoryKey]),
  );
  const [categoriesDialog, setCategoriesDialog] = useState<{ open: boolean; tab: NotificationScene }>({
    open: false,
    tab: 'friend',
  });
  const [categoryMenu, setCategoryMenu] = useState<{ scene: NotificationScene; at: MenuPosition }>();
  const [groupMenu, setGroupMenu] = useState<{ uin: number; at: MenuPosition }>();
  const openCategories = (tab: NotificationScene) => setCategoriesDialog({ open: true, tab });
  const friends = useQuery(core.contacts.friends.queryOptions());
  const categories = useQuery(core.contacts.categories.queryOptions());
  const groups = useQuery(core.contacts.groups.queryOptions());
  const groupCategories = useQuery(core.contacts.groupCategories.queryOptions());
  const manualRefresh = useMutation({
    ...core.contacts.refresh.mutationOptions(),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const setGroupCategory = useMutation({
    ...core.contacts.setGroupCategory.mutationOptions(),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const { mutate: refreshIfStale } = useMutation(core.contacts.refresh.mutationOptions());
  useEffect(() => {
    if (online) refreshIfStale({ ifStale: true });
  }, [online, refreshIfStale]);

  const prefetchTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const cancelProfilePrefetch = useCallback(() => {
    clearTimeout(prefetchTimerRef.current);
    prefetchTimerRef.current = undefined;
  }, []);
  useEffect(() => cancelProfilePrefetch, [cancelProfilePrefetch]);

  const scheduleProfilePrefetch = useCallback(
    (peer: Peer) => {
      if (!online || peer.scene !== 'friend' || isRobotUin(peer.uin)) return;
      cancelProfilePrefetch();
      prefetchTimerRef.current = setTimeout(() => {
        prefetchTimerRef.current = undefined;
        void prefetchUserProfile(peer.uin);
      }, profilePrefetchDelay);
    },
    [online, cancelProfilePrefetch],
  );

  const prefetchProfileNow = useCallback(
    (peer: Peer) => {
      cancelProfilePrefetch();
      if (!online || peer.scene !== 'friend' || isRobotUin(peer.uin)) return;
      void prefetchUserProfile(peer.uin);
    },
    [online, cancelProfilePrefetch],
  );

  const sortedGroupCategories = useMemo(
    () => sortGroupCategories(groupCategories.data?.categories ?? []),
    [groupCategories.data?.categories],
  );

  const searchIndex = useMemo(() => {
    const entries: SearchEntry[] = [
      ...(friends.data ?? []).map((friend) => ({
        row: friendRow(friend),
        names: [friend.remark, friend.nickname, friend.qid],
        number: friend.uin,
      })),
      ...(groups.data ?? []).map((group) => ({
        row: groupRow(group),
        names: [group.remark, group.name],
        number: group.uin,
      })),
    ].sort((a, b) => compareNames(a.row.name, b.row.name));
    return new SearchIndex(entries, ({ names, number }) => ({ names, number }));
  }, [friends.data, groups.data]);

  const searching = query.trim() !== '';
  const rows = useMemo<Row[]>(() => {
    if (searching) return searchIndex.search(query).map((entry) => entry.row);
    if (kind === 'group') return buildGroupRows(groups.data ?? [], groupCategories.data, expanded);
    return buildFriendRows(friends.data ?? [], categories.data, expanded);
  }, [searching, searchIndex, query, kind, groups.data, groupCategories.data, friends.data, categories.data, expanded]);

  const toggleCategory = (key: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const activeQuery = kind === 'friend' ? friends : groups;
  const searchPending = rows.length === 0 && (friends.isPending || groups.isPending);
  const searchError = rows.length === 0 ? (friends.error ?? groups.error) : null;
  const retrySearch = () => {
    if (friends.isError) void friends.refetch();
    if (groups.isError) void groups.refetch();
  };

  let body: ReactNode;
  if (searching ? searchPending : activeQuery.isPending) {
    body = (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  } else if (searching ? searchError !== null : activeQuery.isError) {
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
        <p className="text-danger text-sm">{errorMessage(searching ? searchError : activeQuery.error)}</p>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => (searching ? retrySearch() : void activeQuery.refetch())}
          isPending={searching ? friends.isFetching || groups.isFetching : activeQuery.isFetching}
        >
          重试
        </Button>
      </div>
    );
  } else if (rows.length === 0) {
    body = (
      <p className="px-6 py-10 text-center text-muted text-sm">{searching ? '没有找到联系人' : emptyLabels[kind]}</p>
    );
  } else {
    body = (
      <VList data={rows} className="min-h-0 flex-1 pb-2">
        {(row) => {
          if (row.kind === 'category') {
            return (
              <div key={row.key} className="px-3 pt-2 pb-0.5 first:pt-0.5">
                <button
                  type="button"
                  aria-expanded={row.open}
                  onClick={() => toggleCategory(row.key)}
                  onContextMenu={
                    row.manageable
                      ? (event: MouseEvent) => {
                          event.preventDefault();
                          event.stopPropagation();
                          setCategoryMenu({ scene: row.scene, at: { x: event.clientX, y: event.clientY } });
                        }
                      : undefined
                  }
                  className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-left text-muted text-xs outline-none press-scale hover:bg-default-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus"
                >
                  <ChevronRight
                    className={`size-3.5 shrink-0 transition-transform duration-200 ease-spring-gentle ${row.open ? 'rotate-90' : ''}`}
                  />
                  {row.special && <Heart className="size-3 shrink-0" aria-hidden="true" />}
                  <span className="min-w-0 flex-1 truncate font-medium">{row.name}</span>
                  <span className="shrink-0 tabular-nums opacity-70">{row.count}</span>
                </button>
              </div>
            );
          }
          if (row.kind === 'empty') {
            return (
              <p key={row.key} className="px-8 py-2 text-muted text-xs opacity-70">
                {row.label}
              </p>
            );
          }
          const active = selected?.kind === 'peer' && samePeer(selected.peer, row.peer);
          return (
            <div key={row.key} className="px-3 py-0.5">
              <button
                type="button"
                aria-current={active ? 'true' : undefined}
                onClick={() => onSelect({ kind: 'peer', peer: row.peer })}
                onDoubleClick={() => onOpenChat(row.peer)}
                onPointerEnter={() => scheduleProfilePrefetch(row.peer)}
                onPointerLeave={cancelProfilePrefetch}
                onPointerDown={() => prefetchProfileNow(row.peer)}
                onFocus={() => scheduleProfilePrefetch(row.peer)}
                onBlur={cancelProfilePrefetch}
                onContextMenu={
                  row.peer.scene === 'group'
                    ? (event: MouseEvent) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setGroupMenu({ uin: row.peer.uin, at: { x: event.clientX, y: event.clientY } });
                      }
                    : undefined
                }
                className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar ${
                  active ? 'bg-accent text-accent-foreground' : 'hover:bg-default-hover'
                }`}
              >
                <PeerAvatar peer={row.peer} name={row.name} size="sm" onAccent={active} />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 items-center gap-1">
                    <span className="min-w-0 truncate font-medium text-sm">{row.name}</span>
                    {row.specialCare && (
                      <Heart
                        aria-label="特别关心"
                        className={`size-3 shrink-0 fill-current ${active ? 'opacity-90' : 'text-danger'}`}
                      />
                    )}
                  </span>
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
      <SearchField aria-label="搜索联系人" value={query} onChange={setQuery} className="shrink-0 px-3 pb-1.5">
        <SearchField.Group>
          <SearchField.SearchIcon />
          <SearchField.Input placeholder="搜索" />
          <SearchField.ClearButton />
        </SearchField.Group>
      </SearchField>
      {searching ? (
        body
      ) : (
        <>
          <div className="shrink-0 space-y-0.5 px-3 pb-1.5">
            {notificationEntries.map(({ scene, label, icon }) => (
              <NotificationEntryButton
                key={scene}
                label={label}
                icon={icon}
                active={selected?.kind === 'notifications' && selected.scene === scene}
                unread={notificationUnread?.[scene] ?? 0}
                onClick={() => onSelect({ kind: 'notifications', scene })}
              />
            ))}
          </div>
          <Tabs
            selectedKey={kind}
            onSelectionChange={(key) => setKind(key as NotificationScene)}
            className="flex min-h-0 flex-1 flex-col gap-0"
          >
            <div className="flex shrink-0 items-center gap-1.5 px-3 pb-1.5">
              <Tabs.ListContainer className="min-w-0 flex-1">
                <Tabs.List aria-label="联系人分类" className="w-full">
                  <Tabs.Tab id="friend" className="h-7 gap-1.5 px-2 text-xs">
                    {kindLabels.friend}
                    {friends.data && <span className="text-[11px] opacity-70">{friends.data.length}</span>}
                    <Tabs.Indicator />
                  </Tabs.Tab>
                  <Tabs.Tab id="group" className="h-7 gap-1.5 px-2 text-xs">
                    {kindLabels.group}
                    {groups.data && <span className="text-[11px] opacity-70">{groups.data.length}</span>}
                    <Tabs.Indicator />
                  </Tabs.Tab>
                </Tabs.List>
              </Tabs.ListContainer>
              <Dropdown>
                <Button
                  variant="ghost"
                  size="sm"
                  isIconOnly
                  aria-label="更多联系人操作"
                  className="shrink-0 text-muted hover:text-foreground"
                >
                  {manualRefresh.isPending ? (
                    <Spinner size="sm" color="current" className="size-3.5" />
                  ) : (
                    <Ellipsis className="size-4" aria-hidden="true" />
                  )}
                </Button>
                <Dropdown.Popover placement="bottom end" offset={4} className="app-no-drag min-w-36 rounded-xl">
                  <Dropdown.Menu
                    aria-label="联系人操作"
                    className="gap-0.5"
                    disabledKeys={!online || manualRefresh.isPending ? ['refresh'] : undefined}
                    onAction={(key) => {
                      if (key === 'manage') openCategories(kind);
                      if (key === 'refresh') manualRefresh.mutate({});
                    }}
                  >
                    <ContextMenuItem
                      id="manage"
                      icon={<FolderCog className="size-3.5" aria-hidden="true" />}
                      label="管理分组"
                    />
                    <ContextMenuItem
                      id="refresh"
                      icon={
                        <RefreshCw
                          className={`size-3.5 ${manualRefresh.isPending ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                      }
                      label="刷新联系人"
                    />
                  </Dropdown.Menu>
                </Dropdown.Popover>
              </Dropdown>
            </div>
            <Tabs.Panel id="friend" className="mt-0 flex min-h-0 flex-1 flex-col p-0">
              {body}
            </Tabs.Panel>
            <Tabs.Panel id="group" className="mt-0 flex min-h-0 flex-1 flex-col p-0">
              {body}
            </Tabs.Panel>
          </Tabs>
        </>
      )}
      <ContextMenu at={categoryMenu?.at} onClose={() => setCategoryMenu(undefined)}>
        {categoryMenu && (
          <Dropdown.Menu
            aria-label="分组操作"
            autoFocus="first"
            className="gap-0.5"
            disabledKeys={online ? undefined : ['refresh']}
            onAction={(key) => {
              const scene = categoryMenu.scene;
              setCategoryMenu(undefined);
              if (key === 'manage') openCategories(scene);
              if (key === 'refresh') manualRefresh.mutate({ scope: scene === 'group' ? 'groups' : 'friends' });
            }}
          >
            <ContextMenuItem id="manage" icon={<FolderCog className="size-3.5" />} label="管理分组" />
            <ContextMenuItem
              id="refresh"
              icon={<RefreshCw className="size-3.5" />}
              label={categoryMenu.scene === 'group' ? '刷新群聊' : '刷新好友与分组'}
            />
          </Dropdown.Menu>
        )}
      </ContextMenu>
      <ContextMenu at={groupMenu?.at} onClose={() => setGroupMenu(undefined)}>
        {groupMenu && (
          <Dropdown.Menu
            aria-label="群聊操作"
            autoFocus="first"
            className="gap-0.5"
            onAction={(key) => {
              setGroupMenu(undefined);
              if (key === 'manage') openCategories('group');
            }}
          >
            {sortedGroupCategories.length > 0 && (
              <ContextSubmenu id="move-category" icon={<FolderInput className="size-3.5" />} label="移至分组">
                <Dropdown.Menu
                  aria-label="选择群聊分组"
                  className="max-h-64 gap-0.5 overflow-y-auto"
                  onAction={(key) => {
                    const targetUin = groupMenu.uin;
                    const currentId = groupCategories.data?.assignments[String(targetUin)] ?? null;
                    const nextId = key === ungroupedGroupActionId ? null : String(key);
                    setGroupMenu(undefined);
                    if (nextId !== currentId) {
                      setGroupCategory.mutate({ group: targetUin, categoryId: nextId });
                    }
                  }}
                >
                  {sortedGroupCategories.map((category) => {
                    const selectedCategory =
                      (groupCategories.data?.assignments[String(groupMenu.uin)] ?? null) === category.id;
                    return (
                      <ContextMenuItem
                        key={category.id}
                        id={category.id}
                        icon={selectedCategory ? <Check className="size-3.5" /> : <span className="size-3.5" />}
                        label={category.name}
                      />
                    );
                  })}
                  <Separator />
                  <ContextMenuItem
                    id={ungroupedGroupActionId}
                    icon={
                      (groupCategories.data?.assignments[String(groupMenu.uin)] ?? null) === null ? (
                        <Check className="size-3.5" />
                      ) : (
                        <span className="size-3.5" />
                      )
                    }
                    label="未分组"
                  />
                </Dropdown.Menu>
              </ContextSubmenu>
            )}
            {sortedGroupCategories.length > 0 && <Separator />}
            <ContextMenuItem id="manage" icon={<FolderCog className="size-3.5" />} label="管理分组" />
          </Dropdown.Menu>
        )}
      </ContextMenu>
      <CategoriesDialog
        isOpen={categoriesDialog.open}
        initialTab={categoriesDialog.tab}
        online={online}
        onClose={() => setCategoriesDialog((previous) => ({ ...previous, open: false }))}
      />
    </div>
  );
}
