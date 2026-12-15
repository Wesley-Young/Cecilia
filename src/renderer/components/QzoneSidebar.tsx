import { type Friend, friendName, isRobotUin } from '@acidify/cecilia-core/model/contact';
import { Dropdown, Input, SearchField } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { Compass, Heart, Search, Sparkles, Trash2, User } from 'lucide-react';
import { type MouseEvent, useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import PeerAvatar from '@/components/PeerAvatar';
import {
  qzoneSectionNames,
  qzoneSections,
  qzoneTargetKey,
  removeRecentQzoneSpace,
  selectQzoneSection,
  selectQzoneUser,
  useQzoneState,
} from '@/lib/qzone';
import { core } from '@/lib/rpc';

const sectionIcons = { friends: Compass, recommended: Sparkles, self: User };

function matchesFriend(friend: Friend, query: string): boolean {
  const lower = query.toLowerCase();
  return (
    friend.nickname.toLowerCase().includes(lower) ||
    friend.remark.toLowerCase().includes(lower) ||
    String(friend.uin).includes(lower) ||
    (friend.qid ? friend.qid.toLowerCase().includes(lower) : false)
  );
}

interface IndicatorState {
  top: number;
  height: number;
  searching: boolean;
  animate: boolean;
}

export default function QzoneSidebar() {
  const { target, recentSpaces } = useQzoneState();
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query.trim());
  const searching = deferredQuery !== '';
  const friendsQuery = useQuery(core.contacts.friends.queryOptions());
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [indicator, setIndicator] = useState<IndicatorState>();
  const [menuState, setMenuState] = useState<{ at: MenuPosition; uin: number } | undefined>();
  const activeKey = qzoneTargetKey(target);

  const humanFriends = useMemo(
    () =>
      (friendsQuery.data ?? [])
        .filter((friend) => !isRobotUin(friend.uin))
        .sort((a, b) => {
          if (a.specialCare !== b.specialCare) return a.specialCare ? -1 : 1;
          return friendName(a).localeCompare(friendName(b), 'zh-Hans-CN');
        }),
    [friendsQuery.data],
  );

  const friendNameMap = useMemo(() => {
    const map = new Map<number, string>();
    for (const friend of friendsQuery.data ?? []) {
      const display = friendName(friend).trim();
      if (display) map.set(friend.uin, display);
    }
    return map;
  }, [friendsQuery.data]);

  const filteredFriends = useMemo(
    () => (deferredQuery ? humanFriends.filter((friend) => matchesFriend(friend, deferredQuery)) : humanFriends),
    [deferredQuery, humanFriends],
  );

  const recentSignature = recentSpaces.map((item) => item.uin).join(',');
  const filteredSignature = searching ? filteredFriends.map((friend) => friend.uin).join(',') : '';

  // Measure the active row inside the unified scroll container so one highlight pill glides across nav + recent items.
  useLayoutEffect(() => {
    void recentSignature;
    void filteredSignature;
    const button = refs.current[activeKey];
    if (!button) {
      setIndicator(undefined);
      return;
    }
    const top = button.offsetTop;
    const height = button.offsetHeight;
    setIndicator((previous) => ({
      top,
      height,
      searching,
      animate: previous !== undefined && previous.searching === searching,
    }));
  }, [activeKey, searching, recentSignature, filteredSignature]);

  const bindRowRef = (key: string) => (element: HTMLButtonElement | null) => {
    refs.current[key] = element;
  };

  const openRecentMenu = (uin: number) => (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setMenuState({ at: { x: event.clientX, y: event.clientY }, uin });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-3 pt-1 pb-2">
        <SearchField aria-label="搜索好友空间" value={query} onChange={setQuery}>
          <div className="relative flex items-center">
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 size-3.5 text-muted" />
            <Input
              type="search"
              placeholder="搜索好友空间"
              className="h-8 w-full rounded-xl bg-default/60 pr-3 pl-8 text-xs"
            />
          </div>
        </SearchField>
      </div>

      <div className="relative min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {indicator && (
          <span
            aria-hidden="true"
            style={{ translate: `0 ${indicator.top}px`, height: indicator.height }}
            className={`pointer-events-none absolute inset-x-2 top-0 z-0 rounded-xl bg-accent-soft ${
              indicator.animate
                ? 'transition-[translate,height] duration-260 ease-spring-gentle motion-reduce:transition-none'
                : ''
            }`}
          />
        )}

        <nav aria-label="QQ 空间视图" className="space-y-0.5 pb-2">
          {qzoneSections.map((kind) => {
            const Icon = sectionIcons[kind];
            return (
              <button
                key={kind}
                ref={bindRowRef(kind)}
                type="button"
                aria-current={target.kind === kind ? 'page' : undefined}
                onClick={() => selectQzoneSection(kind)}
                className={`relative z-1 flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar ${
                  target.kind === kind
                    ? 'font-medium text-accent-soft-foreground'
                    : 'text-foreground hover:bg-default-hover'
                }`}
              >
                <Icon className="size-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{qzoneSectionNames[kind]}</span>
              </button>
            );
          })}
        </nav>

        {(searching || recentSpaces.length > 0) && (
          <div
            key={searching ? 'search' : 'recent'}
            className="border-separator/70 border-t pt-2 motion-safe:animate-fade-in"
          >
            {searching ? (
              <>
                <p className="px-2.5 pb-1 font-medium text-[11px] text-muted">匹配好友（{filteredFriends.length}）</p>
                {filteredFriends.length === 0 ? (
                  <p className="px-2.5 py-4 text-center text-muted text-xs">没有找到匹配的好友</p>
                ) : (
                  <div className="space-y-0.5">
                    {filteredFriends.map((friend) => {
                      const name = friendName(friend).trim() || String(friend.uin);
                      const rowKey = `user:${friend.uin}`;
                      const selected = activeKey === rowKey;
                      return (
                        <button
                          key={friend.uin}
                          ref={bindRowRef(rowKey)}
                          type="button"
                          aria-current={selected ? 'page' : undefined}
                          onClick={() => selectQzoneUser(friend.uin, name)}
                          className={`relative z-1 flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left text-sm outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar ${
                            selected
                              ? 'font-medium text-accent-soft-foreground'
                              : 'text-foreground hover:bg-default-hover'
                          }`}
                        >
                          <PeerAvatar peer={{ scene: 'friend', uin: friend.uin }} name={name} size="xs" />
                          <span className="min-w-0 flex-1 truncate">{name}</span>
                          {friend.specialCare && (
                            <Heart className="size-3 shrink-0 fill-current text-danger opacity-80" aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </>
            ) : (
              <div>
                <p className="px-2.5 pb-1 font-medium text-[11px] text-muted">最近访问</p>
                <div className="space-y-0.5">
                  {recentSpaces.map((item) => {
                    const displayName = friendNameMap.get(item.uin) ?? (item.name.trim() || String(item.uin));
                    const rowKey = `user:${item.uin}`;
                    const selected = activeKey === rowKey;
                    return (
                      <button
                        key={item.uin}
                        ref={bindRowRef(rowKey)}
                        type="button"
                        aria-current={selected ? 'page' : undefined}
                        onClick={() => selectQzoneUser(item.uin, displayName, { promote: false })}
                        onContextMenu={openRecentMenu(item.uin)}
                        className={`relative z-1 flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left text-sm outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar ${
                          selected
                            ? 'font-medium text-accent-soft-foreground'
                            : 'text-foreground hover:bg-default-hover'
                        }`}
                      >
                        <PeerAvatar peer={{ scene: 'friend', uin: item.uin }} name={displayName} size="xs" />
                        <span className="min-w-0 flex-1 truncate">{displayName}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <ContextMenu at={menuState?.at} onClose={() => setMenuState(undefined)} reactions={false} className="min-w-36">
        <Dropdown.Menu
          aria-label="最近访问操作"
          onAction={(key) => {
            if (key === 'remove' && menuState) removeRecentQzoneSpace(menuState.uin);
            setMenuState(undefined);
          }}
        >
          <ContextMenuItem id="remove" variant="danger" icon={<Trash2 className="size-3.5" />} label="从最近访问移除" />
        </Dropdown.Menu>
      </ContextMenu>
    </div>
  );
}
