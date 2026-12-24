import type { Peer } from '@acidify/cecilia-core/model/peer';
import { buildSearchSnippet, type MessageSearchHit, maxSearchQueryLength } from '@acidify/cecilia-core/model/search';
import { Button, SearchField, Spinner, toast } from '@heroui/react';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import { type KeyboardEvent, memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  active: boolean;
  jumping: boolean;
  onSelect: (hit: MessageSearchHit) => void;
}

const SearchHitRow = memo(function SearchHitRow({ hit, query, active, jumping, onSelect }: SearchHitRowProps) {
  const snippet = useMemo(() => buildSearchSnippet(hit.text, query), [hit.text, query]);
  return (
    <div role="listitem" className="px-2 pb-1">
      <button
        type="button"
        disabled={jumping}
        onClick={() => onSelect(hit)}
        className={`flex w-full cursor-pointer flex-col gap-1 rounded-xl px-2.5 py-2 text-left outline-none transition-colors press-scale focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-60 ${
          active ? 'bg-accent-soft/60 text-foreground' : 'hover:bg-default-hover'
        }`}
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

function ChatSearchPanelContent({ peer, isOpen, onClose, onJumpToMessage }: Props) {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [activeSeq, setActiveSeq] = useState<number>();
  const [jumpingSeq, setJumpingSeq] = useState<number>();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<VListHandle>(null);
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const frame = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(frame);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    if (input.value) input.setSelectionRange(0, input.value.length);
  }, [isOpen]);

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
    enabled: isOpen && hasQuery,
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

  const isIndexing = hasQuery && search.data?.pages.some((page) => page.indexing) === true;

  useEffect(() => {
    if (!hasQuery) setActiveSeq(undefined);
  }, [hasQuery]);

  const handleJump = useCallback(
    async (hit: MessageSearchHit) => {
      if (jumpingSeq !== undefined) return;
      setActiveSeq(hit.seq);
      setJumpingSeq(hit.seq);
      try {
        const ok = await onJumpToMessage(hit.seq);
        if (!ok) toast.danger('无法定位到该消息');
      } catch (error) {
        toast.danger(errorMessage(error));
      } finally {
        setJumpingSeq(undefined);
      }
    },
    [jumpingSeq, onJumpToMessage],
  );

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      // Let SearchField clear non-empty input first; close panel on empty input or when focus is outside input.
      if (!query || event.target !== inputRef.current) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    }
  };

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
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-5 text-center text-muted">
        <Search className="size-6 opacity-40" aria-hidden="true" />
        <p className="text-xs">输入关键词搜索本地聊天记录</p>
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
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
        <p className="text-danger text-sm">{errorMessage(search.error)}</p>
        <Button size="sm" variant="secondary" onPress={() => void search.refetch()} isPending={search.isFetching}>
          重试
        </Button>
      </div>
    );
  } else if (items.length === 0) {
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-1 px-5 text-center text-muted">
        <p className="text-sm">没有找到相关消息</p>
        <p className="text-xs">仅搜索本地已同步的聊天记录</p>
      </div>
    );
  } else {
    body = (
      <>
        <div className="flex shrink-0 items-center justify-between gap-2 px-3 pb-1 text-[11px] text-muted tabular-nums">
          <span>{search.hasNextPage ? `已加载 ${items.length} 条` : `共 ${items.length} 条结果`}</span>
          {search.isFetching && !search.isFetchingNextPage && <Spinner size="sm" className="size-3" />}
        </div>
        <VList
          ref={listRef}
          data={items}
          role="list"
          onScroll={handleScroll}
          className={`min-h-0 flex-1 pb-2 transition-opacity ${search.isPlaceholderData ? 'opacity-65' : ''}`}
        >
          {(hit) => (
            <SearchHitRow
              key={hit.id}
              hit={hit}
              query={trimmedQuery}
              active={activeSeq === hit.seq}
              jumping={jumpingSeq === hit.seq}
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

  const visible = isOpen && entered;

  return (
    <aside
      aria-label="搜索聊天记录"
      onKeyDown={handleKeyDown}
      className={`flex h-full min-h-0 w-60 flex-col border-separator border-l bg-background transition-[opacity,translate] duration-220 ease-spring-gentle motion-reduce:transition-none lg:w-72 ${
        visible ? 'translate-x-0 opacity-100' : 'translate-x-3 opacity-0'
      }`}
    >
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 pt-1 pr-2 pl-3">
        <h3 className="font-semibold text-sm">搜索记录</h3>
        <Button
          variant="ghost"
          size="sm"
          isIconOnly
          aria-label="关闭搜索"
          onPress={onClose}
          className="text-muted hover:text-foreground"
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
      <SearchField
        aria-label="搜索当前会话消息"
        value={query}
        onChange={(next) => setQuery(next.slice(0, maxSearchQueryLength))}
        onSubmit={() => {
          const first = items[0];
          if (first) void handleJump(first);
        }}
        className="shrink-0 px-2 pb-1.5"
      >
        <SearchField.Group>
          <SearchField.SearchIcon />
          <SearchField.Input ref={inputRef} placeholder="搜索消息内容…" />
          <SearchField.ClearButton />
        </SearchField.Group>
      </SearchField>
      {isIndexing && (
        <div className="mx-2 mb-1.5 flex shrink-0 items-center gap-1.5 rounded-lg bg-default px-2.5 py-1.5 text-[11px] text-muted">
          <Spinner size="sm" className="size-3 shrink-0" />
          <span className="truncate">正在建立历史索引，稍后结果更全…</span>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col motion-safe:animate-fade-in">{body}</div>
    </aside>
  );
}

/** Right-side full-text message search column scoped to the active conversation, with collapse animation. */
export default function ChatSearchPanel(props: Props) {
  const { isOpen } = props;
  const [hasOpened, setHasOpened] = useState(isOpen);
  if (isOpen && !hasOpened) setHasOpened(true);

  return (
    <div
      inert={!isOpen}
      aria-hidden={!isOpen}
      className={`min-h-0 shrink-0 overflow-hidden transition-[width] duration-260 ease-spring-gentle motion-reduce:transition-none ${
        isOpen ? 'w-60 lg:w-72' : 'w-0'
      }`}
    >
      {hasOpened && <ChatSearchPanelContent {...props} />}
    </div>
  );
}
