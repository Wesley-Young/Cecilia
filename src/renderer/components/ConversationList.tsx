import { Pin } from 'lucide-react';
import { type PointerEvent, type UIEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Conversation } from '#core/model/contact.ts';
import { type Peer, peerKey, samePeer } from '#core/model/peer.ts';
import PeerAvatar from '@/components/PeerAvatar';
import { listTime } from '@/lib/format';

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

function sameOrder(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((key, index) => key === b[index]);
}

export interface PromotedPeer {
  key: string;
  seq: number;
}

interface Props {
  conversations: Conversation[];
  selected: Peer | undefined;
  /** Set when this window sends a message, so that conversation moves to the top right away. */
  promoted?: PromotedPeer;
  onSelect: (peer: Peer) => void;
}

export default function ConversationList({ conversations, selected, promoted, onSelect }: Props) {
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

  const keys = order.length === 0 ? latestKeys : order;
  const displayed: Conversation[] = [];
  for (const key of keys) {
    const conversation = byKey.get(key);
    if (conversation) displayed.push(conversation);
  }
  const items = displayed.length === 0 && conversations.length > 0 ? conversations : displayed;

  return (
    <div
      onPointerEnter={onPointerActive}
      onPointerMove={onPointerActive}
      onPointerLeave={onPointerLeave}
      onScroll={onScroll}
      className="min-h-0 flex-1 overflow-y-auto"
    >
      {items.length === 0 ? (
        <p className="px-6 py-10 text-center text-sm text-muted">还没有会话，收到的消息会出现在这里</p>
      ) : (
        <ul className="flex flex-col gap-0.5 px-2 pb-2">
          {items.map((conversation) => {
            const active = selected !== undefined && samePeer(selected, conversation.peer);
            return (
              <li key={peerKey(conversation.peer)}>
                <button
                  type="button"
                  onClick={() => onSelect(conversation.peer)}
                  className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent ${
                    active ? 'bg-accent text-accent-foreground' : 'hover:bg-default-hover'
                  }`}
                >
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
                        {conversation.summary || ' '}
                      </span>
                      {conversation.unread > 0 && (
                        <span
                          className={`ml-auto min-w-5 shrink-0 rounded-full px-1.5 text-center font-medium text-[11px] leading-5 ${
                            active ? 'bg-accent-foreground text-accent' : 'bg-accent text-accent-foreground'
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
  );
}
