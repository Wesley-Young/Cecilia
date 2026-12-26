import type { Peer } from '@acidify/cecilia-core/model/peer';
import { buildSearchSnippet, type MessageSearchHit, maxSearchQueryLength } from '@acidify/cecilia-core/model/search';
import { Button, Modal, SearchField, Spinner, toast } from '@heroui/react';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { VList, type VListHandle } from 'virtua';

import PeerAvatar from '@/components/PeerAvatar';
import { listTime } from '@/lib/format';
import { core, errorMessage } from '@/lib/rpc';

/** Debounce interval before issuing an FTS5 search RPC while typing. */
const searchDebounceMs = 180;
/** Load the next page when the virtual list comes within this many pixels of the bottom. */
const loadMoreThresholdPx = 240;

interface SearchHitRowProps {
  hit: MessageSearchHit;
  query: string;
  jumping: boolean;
  onSelect: (hit: MessageSearchHit) => void;
}

const SearchHitRow = memo(function SearchHitRow({ hit, query, jumping, onSelect }: SearchHitRowProps) {
  const snippet = useMemo(() => buildSearchSnippet(hit.text, query), [hit.text, query]);
  return (
    <div role="listitem" className="px-3 pb-1">
      <button
        type="button"
        disabled={jumping}
        onClick={() => onSelect(hit)}
        className="flex w-full cursor-pointer flex-col gap-1.5 rounded-xl px-3 py-2.5 text-left outline-none transition-colors hover:bg-default-hover press-scale focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-60"
      >
        <div className="flex items-center gap-2">
          <PeerAvatar
            peer={hit.peer.scene === 'dataline' && !hit.outgoing ? hit.peer : { scene: 'friend', uin: hit.sender.uin }}
            name={hit.sender.name}
            size="xs"
          />
          <span className="min-w-0 flex-1 truncate font-medium text-foreground text-xs">{hit.sender.name}</span>
          <span className="shrink-0 text-[11px] text-muted tabular-nums">{listTime(hit.time)}</span>
        </div>
        <p className="line-clamp-2 break-words text-muted text-xs leading-relaxed">
          {snippet.leadingEllipsis && '…'}
          {snippet.pieces.map((piece) =>
            piece.matched ? (
              <mark key={piece.offset} className="rounded-xs bg-accent-soft px-0.5 text-accent-soft-foreground">
                {piece.text}
              </mark>
            ) : (
              <span key={piece.offset}>{piece.text}</span>
            ),
          )}
          {snippet.trailingEllipsis && '…'}
        </p>
      </button>
    </div>
  );
});

interface Props {
  peer: Peer;
  isOpen: boolean;
  onClose: () => void;
  onJumpToMessage: (seq: number) => Promise<boolean>;
}

function ChatSearchContent({
  peer,
  jumping,
  onClose,
  onJumpToMessage,
}: {
  peer: Peer;
  jumping: boolean;
  onClose: () => void;
  onJumpToMessage: (seq: number) => Promise<boolean>;
}) {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const listRef = useRef<VListHandle>(null);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setDebouncedQuery('');
      return;
    }
    const timer = setTimeout(() => setDebouncedQuery(trimmed), searchDebounceMs);
    return () => clearTimeout(timer);
  }, [query]);

  const trimmedQuery = debouncedQuery.trim();
  const hasQuery = trimmedQuery.length > 0;
  const peerInput = useMemo(() => ({ scene: peer.scene, uin: peer.uin }), [peer.scene, peer.uin]);

  const search = useInfiniteQuery({
    ...core.messages.search.infiniteQueryOptions(
      { peer: peerInput, query: trimmedQuery },
      {
        getNextPageParam: (page) => page.nextCursor,
      },
    ),
    enabled: hasQuery,
    placeholderData: keepPreviousData,
  });

  const items = useMemo(() => {
    if (!hasQuery || !search.data) return [];
    const seen = new Set<number>();
    const list: MessageSearchHit[] = [];
    for (const page of search.data.pages) {
      for (const hit of page.items) {
        if (seen.has(hit.id)) continue;
        seen.add(hit.id);
        list.push(hit);
      }
    }
    return list;
  }, [hasQuery, search.data]);

  const indexState = useQuery(core.messages.searchIndexState.queryOptions());
  const isIndexing =
    indexState.data?.indexing === true || (hasQuery && search.data?.pages.some((page) => page.indexing) === true);
  const remainingCount = indexState.data?.remaining ?? 0;

  const handleJump = useCallback(
    async (hit: MessageSearchHit) => {
      try {
        const ok = await onJumpToMessage(hit.seq);
        if (!ok) toast.danger('无法定位到该消息');
      } catch (error) {
        toast.danger(errorMessage(error));
      }
    },
    [onJumpToMessage],
  );

  const handleScroll = useCallback(() => {
    const list = listRef.current;
    if (!list || !search.hasNextPage || search.isFetchingNextPage) return;
    const distanceToBottom = list.scrollSize - (list.scrollOffset + list.viewportSize);
    if (distanceToBottom <= loadMoreThresholdPx) {
      void search.fetchNextPage();
    }
  }, [search]);

  let body: ReactNode;
  if (!hasQuery) {
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-muted">
        <Search className="size-6 opacity-40" aria-hidden="true" />
        <p className="text-xs">输入关键词搜索聊天记录</p>
      </div>
    );
  } else if (search.isPending) {
    body = (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  } else if (search.isError) {
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-danger text-sm">{errorMessage(search.error)}</p>
        <Button size="sm" variant="secondary" onPress={() => void search.refetch()} isPending={search.isFetching}>
          重试
        </Button>
      </div>
    );
  } else if (items.length === 0) {
    body = (
      <div className="flex flex-1 items-center justify-center px-6 text-center text-muted text-sm">
        没有找到相关消息
      </div>
    );
  } else {
    body = (
      <>
        <VList
          ref={listRef}
          data={items}
          role="list"
          onScroll={handleScroll}
          className={`min-h-0 flex-1 py-2 transition-opacity ${search.isPlaceholderData ? 'opacity-65' : ''}`}
        >
          {(hit) => (
            <SearchHitRow
              key={hit.id}
              hit={hit}
              query={trimmedQuery}
              jumping={jumping}
              onSelect={(selected) => void handleJump(selected)}
            />
          )}
        </VList>
        {search.isFetchingNextPage && (
          <div className="flex shrink-0 items-center justify-center py-2">
            <Spinner size="sm" />
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <header className="grid h-12 shrink-0 grid-cols-[2.5rem_1fr_2.5rem] items-center gap-2 border-separator border-b bg-surface px-3.5">
        <div />
        <Modal.Heading className="truncate text-center font-medium text-foreground text-sm">搜索聊天记录</Modal.Heading>
        <div className="flex items-center justify-end">
          <Button variant="ghost" size="sm" isIconOnly aria-label="关闭" onPress={onClose}>
            <X className="size-4" />
          </Button>
        </div>
      </header>
      <div className="flex shrink-0 flex-col gap-2 border-separator border-b bg-surface/50 px-3.5 py-2.5">
        <SearchField
          variant="secondary"
          aria-label="搜索聊天记录"
          value={query}
          onChange={(next) => setQuery(next.slice(0, maxSearchQueryLength))}
          onSubmit={() => {
            const first = items[0];
            if (first) void handleJump(first);
          }}
        >
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input placeholder="搜索消息内容" autoFocus />
            <SearchField.ClearButton />
          </SearchField.Group>
        </SearchField>
        {isIndexing && (
          <div className="flex items-center gap-1.5 px-1 text-muted text-xs tabular-nums">
            <Spinner size="sm" className="size-3 shrink-0" />
            <span>
              {remainingCount > 0 ? `正在建立索引，剩余 ${remainingCount.toLocaleString('zh-CN')} 条` : '正在建立索引…'}
            </span>
          </div>
        )}
      </div>
      {body}
      {hasQuery && items.length > 0 && (
        <footer className="flex shrink-0 items-center justify-between border-separator border-t bg-surface/50 px-4 py-2 text-muted text-xs tabular-nums">
          <span>{search.hasNextPage ? `已加载 ${items.length} 条` : `共 ${items.length} 条`}</span>
          {search.isFetching && !search.isFetchingNextPage && <Spinner size="sm" className="size-3" />}
        </footer>
      )}
    </>
  );
}

/** Modal full-text message search dialog scoped to the active conversation, leaving side panels undisturbed. */
export default function ChatSearchDialog({ peer, isOpen, onClose, onJumpToMessage }: Props) {
  const [jumping, setJumping] = useState(false);
  const jumpingRef = useRef(false);
  const mountedRef = useRef(true);
  const jumpSessionRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      jumpSessionRef.current += 1;
      jumpingRef.current = false;
      setJumping(false);
    }
  }, [isOpen]);

  const handleJump = useCallback(
    async (seq: number): Promise<boolean> => {
      if (jumpingRef.current) return false;
      const session = jumpSessionRef.current;
      jumpingRef.current = true;
      setJumping(true);
      try {
        const jumped = await onJumpToMessage(seq);
        if (jumped && mountedRef.current && jumpSessionRef.current === session) onClose();
        return jumped;
      } finally {
        if (jumpSessionRef.current === session) {
          jumpingRef.current = false;
          if (mountedRef.current) setJumping(false);
        }
      }
    },
    [onClose, onJumpToMessage],
  );

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      isDismissable
      className={`app-no-drag ${jumping ? 'cursor-wait **:cursor-wait!' : ''}`}
    >
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog className="h-[min(80vh,580px)] overflow-hidden rounded-2xl bg-background p-0">
          {isOpen && <ChatSearchContent peer={peer} jumping={jumping} onClose={onClose} onJumpToMessage={handleJump} />}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
