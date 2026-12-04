import { SearchField } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { Pin } from 'lucide-react';
import {
  type PointerEvent,
  type Ref,
  type UIEvent,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { Conversation } from '#core/model/contact.ts';
import { type Peer, peerKey, samePeer } from '#core/model/peer.ts';
import Flash from '@/components/Flash';
import PeerAvatar from '@/components/PeerAvatar';
import { listTime } from '@/lib/format';
import { useMediaQuery } from '@/lib/media';
import { core } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

/** Wait briefly for quiet bursts to settle before reordering the sidebar. */
const reorderDebounce = 400;
/** Guarantee periodic reordering even when active groups stream messages nonstop. */
const reorderMaxWait = 1800;
/** Brief grace period after the pointer leaves so brushing the edge does not reorder the list. */
const leaveGrace = 150;
/** Ignore tiny scroll offsets from trackpad bounce at the top of the list. */
const topThreshold = 4;
/** How long a user-sent message waits for its conversation row to arrive before dropping priority. */
const promoteTimeout = 3000;
/** How long a located unread conversation flashes, in ms; the length of `animate-flash`. */
const highlightDuration = 1500;

function sameOrder(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((key, index) => key === b[index]);
}

export interface PromotedPeer {
  key: string;
  seq: number;
}

export interface ConversationListHandle {
  /** Scrolls to and flashes the next unmuted unread conversation, or scrolls to the top when none are unread. */
  locateUnread: () => void;
}

interface Props {
  ref?: Ref<ConversationListHandle>;
  conversations: Conversation[];
  selected: Peer | undefined;
  /** Unsent draft previews keyed by `peerKey(peer)`. */
  draftPreviews?: ReadonlyMap<string, string>;
  /** Set when this window sends a message, so that conversation moves to the top right away. */
  promoted?: PromotedPeer;
  onSelect: (peer: Peer) => void;
}

export default function ConversationList({ ref, conversations, selected, draftPreviews, promoted, onSelect }: Props) {
  const { byKey, latestKeys } = useMemo(() => {
    const map = new Map<string, Conversation>();
    const keys: string[] = [];
    for (const conversation of conversations) {
      const key = peerKey(conversation.peer);
      map.set(key, conversation);
      keys.push(key);
    }
    return { byKey: map, latestKeys: keys };
  }, [conversations]);
  const selectedKey = selected ? peerKey(selected) : undefined;

  const [query, setQuery] = useState('');
  const friends = useQuery(core.contacts.friends.queryOptions());
  const friendsByUin = useMemo(
    () => new Map((friends.data ?? []).map((friend) => [friend.uin, friend])),
    [friends.data],
  );
  const listRef = useRef<HTMLDivElement>(null);
  const pendingScroll = useRef<string | undefined>(selectedKey);
  const pendingLocate = useRef<string>(undefined);
  const lastLocated = useRef<string>(undefined);
  const [highlight, setHighlight] = useState<{ key: string; seq: number }>();
  const highlightTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');

  const [order, setOrder] = useState<string[]>(() => latestKeys);
  const latestRef = useRef(latestKeys);
  const orderRef = useRef(order);
  const prevByKey = useRef(byKey);
  const pendingPromote = useRef<{ key: string; expiresAt: number }>(undefined);
  const hovered = useRef(false);
  const scrolled = useRef(false);
  const debounceTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const maxWaitTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const cancelReorder = useCallback(() => {
    clearTimeout(debounceTimer.current);
    clearTimeout(maxWaitTimer.current);
    debounceTimer.current = undefined;
    maxWaitTimer.current = undefined;
  }, []);

  const commitOrder = useCallback(() => {
    cancelReorder();
    const next = latestRef.current;
    if (!sameOrder(orderRef.current, next)) {
      orderRef.current = next;
      setOrder(next);
    }
  }, [cancelReorder]);

  useEffect(() => {
    if (!promoted) return;
    pendingPromote.current = { key: promoted.key, expiresAt: Date.now() + promoteTimeout };
  }, [promoted]);

  useEffect(() => {
    const onBlur = () => {
      clearTimeout(leaveTimer.current);
      leaveTimer.current = undefined;
      if (!hovered.current) return;
      hovered.current = false;
      if (!scrolled.current) commitOrder();
    };
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('blur', onBlur);
      cancelReorder();
      clearTimeout(leaveTimer.current);
      clearTimeout(highlightTimer.current);
    };
  }, [cancelReorder, commitOrder]);

  // Keep summaries and unread badges fresh in place while deferring row reordering during message bursts and
  // pointer/scroll interaction.
  useEffect(() => {
    latestRef.current = latestKeys;
    const prev = prevByKey.current;
    prevByKey.current = byKey;
    const current = orderRef.current;

    let promotedLanded = false;
    const target = pendingPromote.current;
    if (target) {
      if (Date.now() > target.expiresAt) {
        pendingPromote.current = undefined;
      } else {
        const nextRow = byKey.get(target.key);
        const prevRow = prev.get(target.key);
        if (nextRow && (!prevRow || nextRow !== prevRow)) {
          pendingPromote.current = undefined;
          promotedLanded = true;
        }
      }
    }

    if (sameOrder(current, latestKeys)) {
      cancelReorder();
      return;
    }

    const removed = current.some((key) => !byKey.has(key));
    const pinnedChanged = [...byKey.entries()].some(([key, row]) => {
      const before = prev.get(key);
      return before !== undefined && before.pinned !== row.pinned;
    });
    const selectedAdded = selectedKey !== undefined && byKey.has(selectedKey) && !current.includes(selectedKey);

    if (
      current.length === 0 ||
      latestKeys.length === 0 ||
      removed ||
      pinnedChanged ||
      selectedAdded ||
      (promotedLanded && !scrolled.current)
    ) {
      commitOrder();
      return;
    }

    if (hovered.current || scrolled.current) {
      cancelReorder();
      return;
    }

    clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(commitOrder, reorderDebounce);
    if (maxWaitTimer.current === undefined) {
      maxWaitTimer.current = setTimeout(commitOrder, reorderMaxWait);
    }
  }, [byKey, latestKeys, selectedKey, cancelReorder, commitOrder]);

  const onPointerActive = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') return;
    if (leaveTimer.current !== undefined) {
      clearTimeout(leaveTimer.current);
      leaveTimer.current = undefined;
    }
    if (!hovered.current) {
      hovered.current = true;
      cancelReorder();
    }
  };

  const onPointerLeave = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') return;
    clearTimeout(leaveTimer.current);
    leaveTimer.current = setTimeout(() => {
      leaveTimer.current = undefined;
      hovered.current = false;
      if (!scrolled.current) commitOrder();
    }, leaveGrace);
  };

  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const next = event.currentTarget.scrollTop > topThreshold;
    if (next === scrolled.current) return;
    scrolled.current = next;
    if (next) {
      cancelReorder();
    } else if (!hovered.current) {
      commitOrder();
    }
  };

  const onQueryChange = (next: string) => {
    setQuery(next);
    if (listRef.current && listRef.current.scrollTop > 0) {
      listRef.current.scrollTop = 0;
    }
  };

  const items = useMemo(() => {
    const keys = order.length === 0 ? latestKeys : order;
    const displayed: Conversation[] = [];
    for (const key of keys) {
      const conversation = byKey.get(key);
      if (conversation) displayed.push(conversation);
    }
    return displayed.length === 0 && conversations.length > 0 ? conversations : displayed;
  }, [order, latestKeys, byKey, conversations]);

  const searching = query.trim() !== '';
  const index = useMemo(() => {
    if (!searching) return undefined;
    return new SearchIndex(items, (conversation) => {
      const friend = conversation.peer.scene === 'friend' ? friendsByUin.get(conversation.peer.uin) : undefined;
      return {
        names: friend
          ? [...new Set([conversation.name, friend.remark, friend.nickname, friend.qid])]
          : [conversation.name],
        number: conversation.peer.uin,
      };
    });
  }, [searching, items, friendsByUin]);
  const visible = useMemo(() => (index ? index.search(query) : items), [index, query, items]);

  const focusRow = useCallback(
    (key: string) => {
      const element = listRef.current?.querySelector(`[data-peer="${CSS.escape(key)}"]`);
      if (!element) return;
      element.scrollIntoView({ block: 'center', behavior: reducedMotion ? 'auto' : 'smooth' });
      setHighlight((prev) => ({ key, seq: (prev?.seq ?? 0) + 1 }));
      clearTimeout(highlightTimer.current);
      highlightTimer.current = setTimeout(() => setHighlight(undefined), highlightDuration);
    },
    [reducedMotion],
  );

  useEffect(() => {
    if (searching || !pendingScroll.current) return;
    const target = pendingScroll.current;
    pendingScroll.current = undefined;
    listRef.current?.querySelector(`[data-peer="${CSS.escape(target)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [searching]);

  useEffect(() => {
    if (searching || !pendingLocate.current) return;
    const target = pendingLocate.current;
    if (!byKey.has(target)) {
      pendingLocate.current = undefined;
      return;
    }
    if (!visible.some((conversation) => peerKey(conversation.peer) === target)) return;
    pendingLocate.current = undefined;
    focusRow(target);
  }, [searching, byKey, visible, focusRow]);

  useImperativeHandle(
    ref,
    () => ({
      locateUnread: () => {
        const displayedKeys = orderRef.current.length === 0 ? latestRef.current : orderRef.current;
        const displayedSet = new Set(displayedKeys);
        const hasMissingUnread = conversations.some(
          (conversation) =>
            !conversation.muted && conversation.unread > 0 && !displayedSet.has(peerKey(conversation.peer)),
        );
        if (hasMissingUnread) commitOrder();

        const source = hasMissingUnread ? conversations : items;
        const unreadKeys = source
          .filter((conversation) => !conversation.muted && conversation.unread > 0)
          .map((conversation) => peerKey(conversation.peer));

        if (unreadKeys.length === 0) {
          lastLocated.current = undefined;
          if (query) setQuery('');
          listRef.current?.scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' });
          return;
        }

        const lastIndex = lastLocated.current ? unreadKeys.indexOf(lastLocated.current) : -1;
        const target = unreadKeys[(lastIndex + 1) % unreadKeys.length];
        if (!target) return;
        lastLocated.current = target;

        if (searching || hasMissingUnread) {
          pendingLocate.current = target;
          if (query) setQuery('');
        } else {
          focusRow(target);
        }
      },
    }),
    [conversations, items, query, searching, reducedMotion, commitOrder, focusRow],
  );

  const selectConversation = (peer: Peer) => {
    clearTimeout(highlightTimer.current);
    setHighlight(undefined);
    onSelect(peer);
    if (searching) pendingScroll.current = peerKey(peer);
    if (query) setQuery('');
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SearchField
        aria-label="搜索会话"
        value={query}
        onChange={onQueryChange}
        onSubmit={() => {
          if (searching && visible[0]) selectConversation(visible[0].peer);
        }}
        className="shrink-0 px-2 pb-1.5"
      >
        <SearchField.Group>
          <SearchField.SearchIcon />
          <SearchField.Input placeholder="搜索" />
          <SearchField.ClearButton />
        </SearchField.Group>
      </SearchField>
      <div
        ref={listRef}
        onPointerEnter={onPointerActive}
        onPointerMove={onPointerActive}
        onPointerLeave={onPointerLeave}
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {visible.length === 0 ? (
          <p className="px-6 py-10 text-center text-muted text-sm">
            {searching ? '没有找到会话' : '还没有会话，收到的消息会出现在这里'}
          </p>
        ) : (
          <ul className="flex flex-col gap-0.5 px-2 pb-2">
            {visible.map((conversation) => {
              const key = peerKey(conversation.peer);
              const active = selected !== undefined && samePeer(selected, conversation.peer);
              const highlighted = highlight?.key === key;
              const draft = active ? undefined : draftPreviews?.get(key);
              return (
                <li key={key} data-peer={key} className="relative isolate">
                  {highlighted && !active && <Flash key={highlight.seq} className="inset-y-0 rounded-xl" />}
                  <button
                    type="button"
                    onClick={() => selectConversation(conversation.peer)}
                    className={`relative flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent ${
                      active ? 'bg-accent text-accent-foreground' : 'hover:bg-default-hover'
                    }`}
                  >
                    {highlighted && active && (
                      <span
                        key={highlight.seq}
                        aria-hidden
                        className="pointer-events-none absolute inset-0 animate-flash rounded-xl bg-accent-foreground/25"
                      />
                    )}
                    <PeerAvatar peer={conversation.peer} name={conversation.name} />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-sm">{conversation.name}</span>
                        {conversation.pinned && (
                          <Pin
                            className={`size-3 shrink-0 ${active ? 'opacity-80' : 'text-muted'}`}
                            aria-label="已置顶"
                          />
                        )}
                        <span className={`ml-auto shrink-0 text-xs ${active ? 'opacity-80' : 'text-muted'}`}>
                          {listTime(conversation.time)}
                        </span>
                      </div>
                      <div className="flex h-5 items-center gap-2">
                        <span className={`truncate text-xs ${active ? 'opacity-80' : 'text-muted'}`}>
                          {draft ? (
                            <>
                              <span className="text-danger">[草稿]</span> {draft}
                            </>
                          ) : (
                            conversation.summary || ' '
                          )}
                        </span>
                        {conversation.unread > 0 && (
                          <span
                            className={`ml-auto min-w-5 shrink-0 rounded-full px-1.5 text-center font-medium text-[11px] leading-5 tabular-nums ${
                              active
                                ? conversation.muted
                                  ? 'bg-accent-foreground/20 text-accent-foreground'
                                  : 'bg-accent-foreground text-accent'
                                : conversation.muted
                                  ? 'bg-muted/20 text-muted'
                                  : 'bg-accent text-accent-foreground'
                            }`}
                          >
                            {conversation.unread > 99 ? '99+' : conversation.unread}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
