import { friendName } from '@acidify/cecilia-core/model/contact';
import { type QzoneFeed, qzoneSpaceUrl } from '@acidify/cecilia-core/model/qzone';
import { Button, Chip, Skeleton, Spinner } from '@heroui/react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ArrowLeft, Compass, ExternalLink, RefreshCw, WifiOff } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useExternalLink } from '@/components/ExternalLinkDialog';
import { type GalleryItem, ImageViewerProvider } from '@/components/ImageViewer';
import PeerAvatar from '@/components/PeerAvatar';
import QzoneFeedCard from '@/components/QzoneFeedCard';
import { hasCustomWindowControls } from '@/lib/preferences';
import {
  getQzoneScrollTop,
  goBackQzone,
  type QzoneTransition,
  qzoneTargetKey,
  saveQzoneScrollTop,
  selectQzoneUser,
  useQzoneState,
} from '@/lib/qzone';
import { core, errorMessage } from '@/lib/rpc';

const staleTimeMs = 2 * 60_000;
const loadThreshold = 240;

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
  const { target, navigationSeq, restoreScrollTop, transition, canGoBack } = useQzoneState();
  const targetKey = qzoneTargetKey(target);
  const initialSeqRef = useRef(navigationSeq);
  const activeTransition: QzoneTransition = navigationSeq === initialSeqRef.current ? 'none' : transition;
  const openLink = useExternalLink();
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
    (uin: number, fallback: string) => friendNameMap.get(uin) ?? (fallback || String(uin)),
    [friendNameMap],
  );

  const userTargetUin = target.kind === 'self' ? selfUin : target.kind === 'user' ? target.uin : null;
  const isFriendTimeline = target.kind === 'friends';

  const friendFeeds = useInfiniteQuery({
    ...core.qzone.friendFeeds.infiniteQueryOptions(
      { count: 15 },
      {
        getNextPageParam: (page) => (page.hasMore ? (page.nextCursor ?? undefined) : undefined),
      },
    ),
    enabled: online && isFriendTimeline,
    staleTime: staleTimeMs,
    retry: false,
  });

  const userFeeds = useInfiniteQuery({
    ...core.qzone.userFeeds.infiniteQueryOptions(
      { uin: userTargetUin ?? 1, count: 15 },
      {
        getNextPageParam: (page) => (page.hasMore ? (page.nextCursor ?? undefined) : undefined),
      },
    ),
    enabled: online && !isFriendTimeline && userTargetUin !== null,
    staleTime: staleTimeMs,
    retry: false,
  });

  const scrollerRef = useRef<HTMLDivElement>(null);
  const [galleryItems, setGalleryItems] = useState<readonly GalleryItem[]>([]);
  const activeQuery = isFriendTimeline ? friendFeeds : userFeeds;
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
  useLayoutEffect(() => {
    const element = scrollerRef.current;
    if (!element) return;
    if (activeQuery.isPending) return;
    if (restoredSeqRef.current === navigationSeq) return;
    const desiredScrollTop = initialMountRef.current ? getQzoneScrollTop(target) : restoreScrollTop;
    initialMountRef.current = false;
    element.scrollTop = desiredScrollTop;
    restoredSeqRef.current = navigationSeq;
  }, [activeQuery.isPending, navigationSeq, restoreScrollTop, target]);

  const maybeLoadMore = useCallback(() => {
    const element = scrollerRef.current;
    if (!element || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight <= loadThreshold) {
      void fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  const handleScroll = useCallback(() => {
    const element = scrollerRef.current;
    if (!element) return;
    if (restoredSeqRef.current === navigationSeq) {
      saveQzoneScrollTop(target, element.scrollTop);
    }
    maybeLoadMore();
  }, [maybeLoadMore, navigationSeq, target]);

  useEffect(() => {
    if (feeds.length > 0 && restoredSeqRef.current === navigationSeq) maybeLoadMore();
  }, [feeds.length, maybeLoadMore, navigationSeq]);

  const degraded = activeQuery.data?.pages.some((page) => page.degraded) ?? false;
  const isMock = statusQuery.data?.mode === 'mock';
  const webUrl =
    userTargetUin !== null
      ? qzoneSpaceUrl(userTargetUin)
      : selfUin !== null
        ? qzoneSpaceUrl(selfUin)
        : 'https://user.qzone.qq.com/';

  const headerTitle =
    target.kind === 'friends'
      ? '好友动态'
      : target.kind === 'self'
        ? '我的空间'
        : resolveName(target.uin, target.name ?? String(target.uin));

  const openUserSpace = useCallback((uin: number, name: string) => {
    selectQzoneUser(uin, name);
  }, []);

  return (
    <section className="flex min-h-0 flex-1 flex-col bg-background">
      <header
        className={`app-drag flex h-14 shrink-0 items-center justify-between gap-3 border-separator border-b pl-5 ${
          hasCustomWindowControls ? 'pr-[152px]' : 'pr-5'
        }`}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {(target.kind === 'user' || canGoBack) && (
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
          {degraded && (
            <Chip size="sm" variant="soft" color="warning" className="app-no-drag shrink-0">
              降级接口
            </Chip>
          )}
        </div>

        <div className="app-no-drag flex shrink-0 items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            isIconOnly
            aria-label="刷新动态"
            isDisabled={!online || activeQuery.isFetching}
            onPress={() => void activeQuery.refetch()}
            className="size-8 text-muted hover:text-foreground"
          >
            <RefreshCw className={`size-4 ${activeQuery.isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => openLink?.(webUrl)}
            className="h-8 gap-1.5 px-2.5 text-muted text-xs hover:text-foreground"
          >
            <ExternalLink className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">在浏览器打开</span>
          </Button>
        </div>
      </header>

      <div ref={scrollerRef} onScroll={handleScroll} className="min-h-0 flex-1 overflow-y-auto">
        <div key={targetKey} className={`flex min-h-full flex-col ${contentMotionClass[activeTransition]}`}>
          {!online ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-muted">
              <WifiOff className="size-9 opacity-45" aria-hidden="true" />
              <p className="text-sm">账号离线，上线后可浏览 QQ 空间动态</p>
            </div>
          ) : activeQuery.isPending ? (
            <div className="mx-auto flex w-full max-w-[660px] flex-col gap-3.5 px-4 py-4">
              <FeedSkeleton />
              <FeedSkeleton />
              <FeedSkeleton />
            </div>
          ) : activeQuery.isError && feeds.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
              <p className="max-w-sm text-danger text-sm">{errorMessage(activeQuery.error)}</p>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="secondary" onPress={() => void activeQuery.refetch()}>
                  重试
                </Button>
                <Button size="sm" variant="ghost" onPress={() => openLink?.(webUrl)}>
                  在浏览器查看
                </Button>
              </div>
            </div>
          ) : feeds.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-muted">
              <Compass className="size-9 opacity-40" aria-hidden="true" />
              <p className="text-sm">暂无可展示的动态</p>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="secondary" onPress={() => void activeQuery.refetch()}>
                  刷新
                </Button>
                <Button size="sm" variant="ghost" onPress={() => openLink?.(webUrl)}>
                  在浏览器查看
                </Button>
              </div>
            </div>
          ) : (
            <ImageViewerProvider items={galleryItems}>
              <div className="mx-auto flex w-full max-w-[660px] flex-col gap-3.5 px-4 py-4 pb-8">
                {feeds.map((feed) => (
                  <QzoneFeedCard
                    key={feed.id}
                    feed={feed}
                    resolveName={resolveName}
                    onOpenUserSpace={openUserSpace}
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
      </div>
    </section>
  );
}
