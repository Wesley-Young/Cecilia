import { friendName } from '@acidify/cecilia-core/model/contact';
import { hasQzoneFeedRef, type QzoneFeed, type QzoneFeedRef, qzoneSpaceUrl } from '@acidify/cecilia-core/model/qzone';
import { Button, Chip, Skeleton, Spinner } from '@heroui/react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Compass, ExternalLink, RefreshCw, WifiOff } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useExternalLink } from '@/components/ExternalLinkDialog';
import { type GalleryItem, ImageViewerProvider } from '@/components/ImageViewer';
import PeerAvatar from '@/components/PeerAvatar';
import QzoneDetailView from '@/components/QzoneDetailView';
import QzoneFeedCard from '@/components/QzoneFeedCard';
import { QzoneDirectoryProvider } from '@/components/QzoneUserLabel';
import { hasCustomWindowControls } from '@/lib/preferences';
import {
  getQzoneScrollTop,
  goBackQzone,
  type QzoneTransition,
  qzoneSectionNames,
  qzoneTargetKey,
  recordRecentQzoneSpace,
  removeRecentQzoneSpace,
  saveQzoneScrollTop,
  selectQzoneFeed,
  selectQzoneUser,
  useQzoneState,
} from '@/lib/qzone';
import { core, errorMessage } from '@/lib/rpc';

const staleTimeMs = 2 * 60_000;
const loadThreshold = 240;

const placeholderFeedRef: QzoneFeedRef = {
  feedId: '__placeholder__',
  ugcId: '',
  ufKey: '',
  rawUnionId: null,
  cellFeedTransfer: null,
};

const contentMotionClass = {
  none: '',
  up: 'motion-safe:animate-chat-enter-up',
  down: 'motion-safe:animate-chat-enter-down',
  forward: 'motion-safe:animate-slide-in-right',
  back: 'motion-safe:animate-slide-in-left',
  view: 'motion-safe:animate-view-enter',
} satisfies Record<QzoneTransition, string>;

const titleMotionClass = {
  none: '',
  up: 'motion-safe:animate-chat-title-up',
  down: 'motion-safe:animate-chat-title-down',
  forward: 'motion-safe:animate-slide-in-right',
  back: 'motion-safe:animate-slide-in-left',
  view: 'motion-safe:animate-fade-in',
} satisfies Record<QzoneTransition, string>;

function FeedSkeleton() {
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-separator bg-surface p-4">
      <div className="flex items-center gap-3">
        <Skeleton className="size-8 rounded-full" />
        <div className="flex flex-col gap-1.5">
          <Skeleton className="h-3.5 w-24 rounded-md" />
          <Skeleton className="h-3 w-16 rounded-md" />
        </div>
      </div>
      <div className="space-y-2">
        <Skeleton className="h-3.5 w-full rounded-md" />
        <Skeleton className="h-3.5 w-4/5 rounded-md" />
      </div>
      <Skeleton className="h-40 w-full rounded-xl" />
    </div>
  );
}

export default function QzonePane() {
  const { target, recentSpaces, navigationSeq, restoreScrollTop, transition, canGoBack } = useQzoneState();
  const targetKey = qzoneTargetKey(target);
  const initialSeqRef = useRef(navigationSeq);
  const activeTransition: QzoneTransition = navigationSeq === initialSeqRef.current ? 'none' : transition;
  const openLink = useExternalLink();
  const queryClient = useQueryClient();
  const loginQuery = useQuery(core.login.state.queryOptions());
  const statusQuery = useQuery(core.qzone.status.queryOptions());
  const friendsQuery = useQuery(core.contacts.friends.queryOptions());

  const loginState = loginQuery.data;
  const online = loginState?.kind === 'online';
  const selfUin = loginState?.kind === 'online' ? loginState.self.uin : (statusQuery.data?.selfUin ?? null);
  const selfName = loginState?.kind === 'online' ? loginState.self.nickname : '';

  const friendNameMap = useMemo(() => {
    const map = new Map<number, string>();
    for (const friend of friendsQuery.data ?? []) {
      map.set(friend.uin, friendName(friend));
    }
    if (selfUin && selfName) map.set(selfUin, selfName);
    return map;
  }, [friendsQuery.data, selfName, selfUin]);

  const resolveName = useCallback(
    (uin: number, fallback: string) => friendNameMap.get(uin) ?? (fallback || (uin > 0 ? String(uin) : '空间用户')),
    [friendNameMap],
  );

  const isDetail = target.kind === 'detail';
  const userTargetUin = target.kind === 'self' ? selfUin : target.kind === 'user' ? target.uin : null;

  const activeQuery = useInfiniteQuery({
    ...core.qzone.feeds.infiniteQueryOptions(
      { target: target.kind === 'recommended' ? 'recommended' : (userTargetUin ?? 'friends') },
      { getNextPageParam: (page) => page.nextCursor },
    ),
    enabled: online && !isDetail,
    staleTime: staleTimeMs,
    retry: false,
  });

  const detailFeedRef = isDetail ? target.feed.ref : undefined;
  const detailQuery = useQuery({
    ...core.qzone.detail.queryOptions({ feed: detailFeedRef ?? placeholderFeedRef }),
    enabled: online && isDetail && hasQzoneFeedRef(detailFeedRef),
    staleTime: staleTimeMs,
    retry: false,
  });

  const [detailRefreshNonce, setDetailRefreshNonce] = useState(0);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const [galleryItems, setGalleryItems] = useState<readonly GalleryItem[]>([]);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = activeQuery;

  const feeds = useMemo(() => {
    const seen = new Set<string>();
    const merged: QzoneFeed[] = [];
    for (const page of activeQuery.data?.pages ?? []) {
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        merged.push(item);
      }
    }
    return merged;
  }, [activeQuery.data]);

  const restoredSeqRef = useRef<number | null>(null);
  const initialMountRef = useRef(true);
  const waitingForInitialContent = !isDetail && activeQuery.isPending;

  useLayoutEffect(() => {
    const element = scrollerRef.current;
    if (!element) return;
    if (waitingForInitialContent) return;
    if (restoredSeqRef.current === navigationSeq) return;
    const desiredScrollTop = initialMountRef.current ? getQzoneScrollTop(target) : restoreScrollTop;
    initialMountRef.current = false;
    element.scrollTop = desiredScrollTop;
    restoredSeqRef.current = navigationSeq;
  }, [navigationSeq, restoreScrollTop, target, waitingForInitialContent]);

  const maybeLoadMore = useCallback(() => {
    if (isDetail) return;
    const element = scrollerRef.current;
    if (!element || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight <= loadThreshold) {
      void fetchNextPage();
    }
  }, [fetchNextPage, hasNextPage, isDetail, isFetchNextPageError, isFetchingNextPage]);

  const handleScroll = useCallback(() => {
    const element = scrollerRef.current;
    if (!element) return;
    if (restoredSeqRef.current === navigationSeq) {
      saveQzoneScrollTop(target, element.scrollTop);
    }
    maybeLoadMore();
  }, [maybeLoadMore, navigationSeq, target]);

  useEffect(() => {
    if (online && !isDetail && restoredSeqRef.current === navigationSeq) maybeLoadMore();
  }, [isDetail, maybeLoadMore, navigationSeq, online]);

  // Let Escape return from a post detail view when no overlay/dialog or text input has focus.
  useEffect(() => {
    if (!isDetail) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
      event.preventDefault();
      goBackQzone();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDetail]);

  const isMock = statusQuery.data?.mode === 'mock';
  const resolvedDetailFeed = isDetail ? (detailQuery.data?.feed ?? target.feed) : null;
  const webUrl = isDetail
    ? (resolvedDetailFeed?.webUrl ?? null)
    : userTargetUin !== null
      ? qzoneSpaceUrl(userTargetUin)
      : target.kind === 'friends' && selfUin
        ? `${qzoneSpaceUrl(selfUin)}/infocenter`
        : null;

  const headerTitle = isDetail
    ? '动态详情'
    : target.kind === 'user'
      ? resolveName(target.uin, target.name ?? String(target.uin))
      : qzoneSectionNames[target.kind];

  // Record a user's space into "最近访问" only after it loads successfully so restricted or failed spaces don't pollute it.
  const recordedVisitRef = useRef<{ seq: number; uin: number; name: string } | null>(null);
  useEffect(() => {
    if (target.kind !== 'user' || !activeQuery.isSuccess) return;
    const prev = recordedVisitRef.current;
    if (prev && prev.seq === navigationSeq && prev.uin === target.uin && prev.name === headerTitle) return;
    const alreadyRecordedThisVisit = Boolean(prev && prev.seq === navigationSeq && prev.uin === target.uin);
    recordedVisitRef.current = { seq: navigationSeq, uin: target.uin, name: headerTitle };
    recordRecentQzoneSpace(target.uin, headerTitle, {
      promote: alreadyRecordedThisVisit ? false : target.promote,
    });
  }, [activeQuery.isSuccess, headerTitle, navigationSeq, target]);

  const isTargetInRecent = target.kind === 'user' && recentSpaces.some((item) => item.uin === target.uin);

  const isRefreshing = isDetail ? detailQuery.isFetching : activeQuery.isFetching;

  const handleRefresh = useCallback(() => {
    if (isDetail) {
      if (hasQzoneFeedRef(detailFeedRef)) {
        queryClient.removeQueries({
          queryKey: core.qzone.comments.infiniteQueryKey({ feed: detailFeedRef }),
        });
        queryClient.removeQueries({
          queryKey: core.qzone.replies.pathKey(),
        });
        setDetailRefreshNonce((n) => n + 1);
        void detailQuery.refetch();
      }
      return;
    }
    void activeQuery.refetch();
  }, [activeQuery, detailFeedRef, detailQuery, isDetail, queryClient]);

  const openUserSpace = useCallback((uin: number, name: string) => {
    selectQzoneUser(uin, name);
  }, []);

  const openFeedDetail = useCallback((feed: QzoneFeed, options?: { focusComments?: boolean }) => {
    selectQzoneFeed(feed, options);
  }, []);

  return (
    <section className="flex min-h-0 flex-1 flex-col bg-background">
      <header
        className={`app-drag flex h-14 shrink-0 items-center justify-between gap-3 border-separator border-b pl-5 ${
          hasCustomWindowControls ? 'pr-[152px]' : 'pr-5'
        }`}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {(target.kind === 'user' || isDetail || canGoBack) && (
            <Button
              size="sm"
              variant="ghost"
              isIconOnly
              aria-label="返回"
              onPress={goBackQzone}
              className="app-no-drag -ml-1.5 size-8 shrink-0 text-muted hover:text-foreground"
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
            </Button>
          )}
          <div key={targetKey} className={`flex min-w-0 items-center gap-2.5 ${titleMotionClass[activeTransition]}`}>
            {userTargetUin !== null && (
              <PeerAvatar
                peer={{ scene: 'friend', uin: userTargetUin }}
                name={headerTitle}
                size="xs"
                className="app-no-drag"
              />
            )}
            <div className="flex min-w-0 items-baseline gap-2">
              <h2 className="truncate font-semibold text-base">{headerTitle}</h2>
              {target.kind === 'user' && (
                <span className="hidden truncate font-mono text-muted text-xs sm:inline">{target.uin}</span>
              )}
            </div>
          </div>
          {isMock && (
            <Chip size="sm" variant="soft" className="app-no-drag shrink-0">
              演示数据
            </Chip>
          )}
        </div>

        <div className="app-no-drag flex shrink-0 items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            isIconOnly
            aria-label={isDetail ? '刷新详情' : '刷新动态'}
            isDisabled={!online || isRefreshing || (isDetail && !hasQzoneFeedRef(detailFeedRef))}
            onPress={handleRefresh}
            className="size-8 text-muted hover:text-foreground"
          >
            <RefreshCw className={`size-4 ${isRefreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
          </Button>
          {webUrl && (
            <Button
              size="sm"
              variant="ghost"
              onPress={() => openLink?.(webUrl)}
              aria-label="在浏览器打开"
              className="h-8 gap-1.5 px-2.5 text-muted text-xs hover:text-foreground"
            >
              <ExternalLink className="size-3.5" aria-hidden="true" />
              <span className="hidden lg:inline">在浏览器打开</span>
            </Button>
          )}
        </div>
      </header>

      <div ref={scrollerRef} onScroll={handleScroll} className="min-h-0 flex-1 overflow-y-auto">
        <QzoneDirectoryProvider friendNameMap={friendNameMap} online={online}>
          <div key={targetKey} className={`flex min-h-full flex-col ${contentMotionClass[activeTransition]}`}>
            {!online ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-muted">
                <WifiOff className="size-9 opacity-45" aria-hidden="true" />
                <p className="text-sm">账号离线，上线后可浏览 QQ 空间动态</p>
              </div>
            ) : isDetail ? (
              <ImageViewerProvider items={galleryItems}>
                <QzoneDetailView
                  key={target.feed.id}
                  initialFeed={target.feed}
                  detail={detailQuery.data}
                  isDetailPending={detailQuery.isPending && hasQzoneFeedRef(detailFeedRef)}
                  isDetailError={detailQuery.isError}
                  detailError={detailQuery.error}
                  online={online}
                  focusComments={target.focusComments}
                  shouldRestoreScroll={restoreScrollTop > 0}
                  refreshNonce={detailRefreshNonce}
                  scrollerRef={scrollerRef}
                  onRetryDetail={() => void detailQuery.refetch()}
                  resolveName={resolveName}
                  onOpenUserSpace={openUserSpace}
                  onOpenDetail={openFeedDetail}
                  onSelectGallery={setGalleryItems}
                />
              </ImageViewerProvider>
            ) : activeQuery.isPending || (isFetchingNextPage && !feeds.length) ? (
              <div className="mx-auto flex w-full max-w-[660px] flex-col gap-3.5 px-4 py-4">
                <FeedSkeleton />
                <FeedSkeleton />
                <FeedSkeleton />
              </div>
            ) : activeQuery.isError && feeds.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
                <p className="max-w-sm text-danger text-sm">{errorMessage(activeQuery.error)}</p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button size="sm" variant="secondary" onPress={() => void activeQuery.refetch()}>
                    重试
                  </Button>
                  {isTargetInRecent && target.kind === 'user' && (
                    <Button size="sm" variant="ghost" onPress={() => removeRecentQzoneSpace(target.uin)}>
                      从最近访问移除
                    </Button>
                  )}
                </div>
              </div>
            ) : feeds.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-muted">
                <Compass className="size-9 opacity-40" aria-hidden="true" />
                <p className="text-sm">暂无可展示的动态</p>
                <Button size="sm" variant="secondary" onPress={() => void activeQuery.refetch()}>
                  刷新
                </Button>
              </div>
            ) : (
              <ImageViewerProvider items={galleryItems}>
                <div className="mx-auto flex w-full max-w-[660px] flex-col gap-3.5 px-4 py-4 pb-8">
                  {activeQuery.isRefetchError && (
                    <div className="flex items-center justify-center gap-2">
                      <p className="text-danger text-sm">{errorMessage(activeQuery.error)}</p>
                      <Button size="sm" variant="secondary" onPress={() => void activeQuery.refetch()}>
                        重试
                      </Button>
                    </div>
                  )}
                  {feeds.map((feed) => (
                    <QzoneFeedCard
                      key={feed.id}
                      feed={feed}
                      resolveName={resolveName}
                      onOpenUserSpace={openUserSpace}
                      onOpenDetail={openFeedDetail}
                      onSelectGallery={setGalleryItems}
                    />
                  ))}

                  {isFetchingNextPage ? (
                    <div className="flex justify-center py-2">
                      <Spinner size="sm" />
                    </div>
                  ) : isFetchNextPageError ? (
                    <div className="flex flex-col items-center gap-2 py-2 text-center">
                      <p className="text-danger text-xs">{errorMessage(activeQuery.error)}</p>
                      <Button size="sm" variant="secondary" onPress={() => void fetchNextPage()}>
                        重试
                      </Button>
                    </div>
                  ) : (
                    !hasNextPage && <p className="pt-1 text-center text-muted text-xs">没有更多动态了</p>
                  )}
                </div>
              </ImageViewerProvider>
            )}
          </div>
        </QzoneDirectoryProvider>
      </div>
    </section>
  );
}
