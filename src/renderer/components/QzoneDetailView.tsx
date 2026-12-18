import {
  hasQzoneFeedRef,
  type QzoneComment,
  type QzoneCommentRef,
  type QzoneFeed,
  type QzoneFeedDetail,
  type QzoneFeedRef,
  qzoneAppLabel,
} from '@acidify/cecilia-core/model/qzone';
import { Button, Chip, Skeleton, Spinner } from '@heroui/react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Heart, MessageSquare, Smartphone } from 'lucide-react';
import { memo, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { GalleryItem } from '@/components/ImageViewer';
import PeerAvatar from '@/components/PeerAvatar';
import { QzoneInlineNodes, QzoneMediaGrid, QzoneQuoteBlock } from '@/components/QzoneFeedCard';
import { QzoneUserLink, useQzoneUserDisplay } from '@/components/QzoneUserLabel';
import { messageTime } from '@/lib/format';
import { getReducedMotion } from '@/lib/media';
import { core, errorMessage } from '@/lib/rpc';

const staleTimeMs = 2 * 60_000;
const commentLoadThreshold = 240;
const defaultVisibleLikes = 12;
const maxAutoAdvanceReplyPages = 2;

const placeholderFeedRef: QzoneFeedRef = {
  feedId: '__placeholder__',
  ugcId: '',
  ufKey: '',
  rawUnionId: null,
  cellFeedTransfer: null,
};

const placeholderCommentRef: QzoneCommentRef = {
  id: '__placeholder__',
};

interface QzoneDetailViewProps {
  initialFeed: QzoneFeed;
  detail: QzoneFeedDetail | undefined;
  isDetailPending: boolean;
  isDetailError: boolean;
  detailError: unknown;
  online: boolean;
  focusComments?: boolean | undefined;
  shouldRestoreScroll: boolean;
  refreshNonce: number;
  scrollerRef: RefObject<HTMLDivElement | null>;
  onRetryDetail: () => void;
  resolveName: (uin: number, fallback: string) => string;
  onOpenUserSpace: (uin: number, name: string) => void;
  onOpenDetail: (feed: QzoneFeed, options?: { focusComments?: boolean }) => void;
  onSelectGallery: (items: readonly GalleryItem[]) => void;
}

interface CommentWithCursor {
  comment: QzoneComment;
  commentAttachInfo?: string | undefined;
}

function ReplyRow({
  reply,
  resolveName,
  onOpenUserSpace,
}: {
  reply: QzoneComment;
  resolveName: (uin: number, fallback: string) => string;
  onOpenUserSpace: (uin: number, name: string) => void;
}) {
  const hasReplyTo = Boolean(reply.replyToUin || reply.replyToUid || reply.replyToName);

  return (
    <div className="selectable break-words text-xs leading-relaxed">
      <QzoneUserLink
        uin={reply.authorUin}
        uid={reply.authorUid}
        fallbackName={reply.authorName}
        onOpenUserSpace={onOpenUserSpace}
        buttonClassName="cursor-pointer font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
        textClassName="font-medium text-foreground"
      />
      {hasReplyTo && (
        <>
          <span className="mx-1 text-muted">回复</span>
          <QzoneUserLink
            uin={reply.replyToUin ?? 0}
            uid={reply.replyToUid}
            fallbackName={reply.replyToName ?? ''}
            onOpenUserSpace={onOpenUserSpace}
            buttonClassName="cursor-pointer font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
            textClassName="font-medium text-foreground"
          />
        </>
      )}
      <span className="text-muted">：</span>
      <span className={reply.time > 0 ? 'mr-2 text-foreground/90' : 'text-foreground/90'}>
        <QzoneInlineNodes
          nodes={reply.content}
          resolveName={resolveName}
          onOpenUserSpace={onOpenUserSpace}
          faceSize="sm"
        />
      </span>
      {reply.time > 0 && (
        <>
          <wbr />
          <time className="inline-block select-none whitespace-nowrap text-[11px] text-muted tabular-nums">
            {messageTime(reply.time)}
          </time>
        </>
      )}
    </div>
  );
}

const CommentThread = memo(function CommentThread({
  feedRef,
  comment,
  commentAttachInfo,
  online,
  refreshNonce,
  resolveName,
  onOpenUserSpace,
}: {
  feedRef: QzoneFeedRef | undefined;
  comment: QzoneComment;
  commentAttachInfo?: string | undefined;
  online: boolean;
  refreshNonce: number;
  resolveName: (uin: number, fallback: string) => string;
  onOpenUserSpace: (uin: number, name: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [autoAdvancedPages, setAutoAdvancedPages] = useState(0);
  const authorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void refreshNonce;
    setExpanded(false);
    setAutoAdvancedPages(0);
  }, [refreshNonce]);

  const { name: authorName, resolvedUin: authorUin } = useQzoneUserDisplay({
    uin: comment.authorUin,
    uid: comment.authorUid,
    fallbackName: comment.authorName,
    observeRef: authorRef,
  });

  const canFetchReplies = online && hasQzoneFeedRef(feedRef) && Boolean(comment.ref);
  const repliesQuery = useInfiniteQuery({
    ...core.qzone.replies.infiniteQueryOptions(
      {
        feed: feedRef ?? placeholderFeedRef,
        comment: comment.ref ?? placeholderCommentRef,
        ...(commentAttachInfo ? { commentAttachInfo } : {}),
      },
      {
        getNextPageParam: (page) => page.nextAttachInfo,
      },
    ),
    enabled: canFetchReplies && expanded,
    staleTime: staleTimeMs,
    retry: false,
  });

  const mergedReplies = useMemo(() => {
    const byId = new Map<string, QzoneComment>();
    const order: string[] = [];
    for (const reply of comment.replies) {
      if (!byId.has(reply.id)) order.push(reply.id);
      byId.set(reply.id, reply);
    }
    for (const page of repliesQuery.data?.pages ?? []) {
      for (const reply of page.replies) {
        if (!byId.has(reply.id)) order.push(reply.id);
        // Prefer the reply payload from `GetReplies` when IDs overlap so refreshed nicknames replace empty previews.
        byId.set(reply.id, reply);
      }
    }
    return order.map((id) => byId.get(id)).filter((item): item is QzoneComment => item !== undefined);
  }, [comment.replies, repliesQuery.data]);

  const needsAutoAdvance = Boolean(
    expanded &&
      repliesQuery.data &&
      mergedReplies.length <= comment.replies.length &&
      repliesQuery.hasNextPage &&
      !repliesQuery.isError &&
      autoAdvancedPages < maxAutoAdvanceReplyPages,
  );

  // Page 1 of `GetReplies` often repeats the exact preview slice already embedded in `comment.replies`.
  // Automatically advance to the next page so a single click on "展开全部回复" actually reveals new replies.
  useEffect(() => {
    if (!needsAutoAdvance || repliesQuery.isFetching) return;
    setAutoAdvancedPages((count) => count + 1);
    void repliesQuery.fetchNextPage();
  }, [needsAutoAdvance, repliesQuery.fetchNextPage, repliesQuery.isFetching]);

  const displayedReplies = expanded && repliesQuery.data ? mergedReplies : comment.replies;
  const remoteTotal = repliesQuery.data?.pages.at(-1)?.totalCount ?? 0;
  const totalReplies = Math.max(comment.replyCount, remoteTotal, displayedReplies.length);
  const hasUnloadedPreviewReplies = totalReplies > comment.replies.length;
  const hasReplySection = displayedReplies.length > 0 || totalReplies > 0;

  return (
    <div ref={authorRef} className="flex items-start gap-2.5 py-3 first:pt-0 last:pb-0">
      {authorUin > 0 ? (
        <button
          type="button"
          aria-label={`查看 ${authorName} 的空间`}
          onClick={() => onOpenUserSpace(authorUin, authorName)}
          className="mt-0.5 shrink-0 cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <PeerAvatar peer={{ scene: 'friend', uin: authorUin }} name={authorName} size="xs" />
        </button>
      ) : (
        <div className="mt-0.5 shrink-0">
          <PeerAvatar peer={{ scene: 'friend', uin: 0 }} name={authorName} size="xs" />
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
          {authorUin > 0 ? (
            <button
              type="button"
              onClick={() => onOpenUserSpace(authorUin, authorName)}
              className="max-w-full cursor-pointer truncate font-medium text-[13px] text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
            >
              {authorName}
            </button>
          ) : (
            <span className="truncate font-medium text-[13px] text-foreground">{authorName}</span>
          )}
          {comment.time > 0 && (
            <time className="shrink-0 text-[11px] text-muted tabular-nums">{messageTime(comment.time)}</time>
          )}
        </div>

        <div className="selectable whitespace-pre-wrap break-words text-foreground/95 text-sm leading-relaxed">
          <QzoneInlineNodes
            nodes={comment.content}
            resolveName={resolveName}
            onOpenUserSpace={onOpenUserSpace}
            faceSize="sm"
          />
        </div>

        {hasReplySection && (
          <div className="mt-1.5 flex flex-col gap-2 rounded-xl bg-default/40 px-3 py-2.5">
            {displayedReplies.map((reply) => (
              <ReplyRow key={reply.id} reply={reply} resolveName={resolveName} onOpenUserSpace={onOpenUserSpace} />
            ))}

            {!expanded ? (
              hasUnloadedPreviewReplies &&
              (canFetchReplies ? (
                <div>
                  <Button
                    size="sm"
                    variant="ghost"
                    onPress={() => {
                      setAutoAdvancedPages(0);
                      setExpanded(true);
                    }}
                    className="-ml-2 h-6 px-2 text-muted text-xs hover:text-foreground"
                  >
                    {comment.replies.length === 0 ? `展开 ${totalReplies} 条回复` : `展开全部 ${totalReplies} 条回复`}
                  </Button>
                </div>
              ) : (
                <p className="text-muted text-xs">共 {totalReplies} 条回复</p>
              ))
            ) : repliesQuery.isFetching || needsAutoAdvance ? (
              <div className="flex items-center gap-2 py-0.5 text-muted text-xs">
                <Spinner size="sm" />
                <span>加载回复中</span>
              </div>
            ) : repliesQuery.isError ? (
              <div className="flex flex-wrap items-center gap-2 py-0.5">
                <span className="text-danger text-xs">{errorMessage(repliesQuery.error)}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => void (repliesQuery.data ? repliesQuery.fetchNextPage() : repliesQuery.refetch())}
                >
                  重试
                </Button>
              </div>
            ) : (
              (repliesQuery.hasNextPage || displayedReplies.length > comment.replies.length) && (
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  {repliesQuery.hasNextPage && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onPress={() => void repliesQuery.fetchNextPage()}
                      className="-ml-2 h-6 px-2 text-muted text-xs hover:text-foreground"
                    >
                      加载更多
                    </Button>
                  )}
                  {displayedReplies.length > comment.replies.length && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onPress={() => {
                        setAutoAdvancedPages(0);
                        setExpanded(false);
                      }}
                      className="h-6 px-2 text-muted text-xs hover:text-foreground"
                    >
                      收起
                    </Button>
                  )}
                </div>
              )
            )}
          </div>
        )}
      </div>
    </div>
  );
});

function LikePersonPill({
  uin,
  uid,
  fallbackName,
  onOpenUserSpace,
}: {
  uin: number;
  uid?: string | undefined;
  fallbackName: string;
  onOpenUserSpace: (uin: number, name: string) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const { name, resolvedUin } = useQzoneUserDisplay({
    uin,
    uid,
    fallbackName,
    observeRef: ref,
  });

  if (resolvedUin > 0) {
    return (
      <button
        ref={ref as RefObject<HTMLButtonElement | null>}
        type="button"
        onClick={() => onOpenUserSpace(resolvedUin, name)}
        className="inline-flex max-w-44 cursor-pointer items-center gap-1.5 rounded-full bg-default/50 py-0.5 pr-2.5 pl-1 text-foreground text-xs outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
      >
        <PeerAvatar peer={{ scene: 'friend', uin: resolvedUin }} name={name} size="xs" />
        <span className="truncate">{name}</span>
      </button>
    );
  }

  return (
    <span
      ref={ref as RefObject<HTMLSpanElement | null>}
      className="inline-flex max-w-44 items-center gap-1.5 rounded-full bg-default/50 py-0.5 pr-2.5 pl-1 text-foreground text-xs"
    >
      <PeerAvatar peer={{ scene: 'friend', uin: 0 }} name={name} size="xs" />
      <span className="truncate">{name}</span>
    </span>
  );
}

function CommentsSkeleton() {
  return (
    <div className="flex flex-col gap-3 py-1">
      {[0, 1, 2].map((index) => (
        <div key={index} className="flex items-start gap-2.5">
          <Skeleton className="size-7 shrink-0 rounded-full" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-3.5 w-24 rounded-md" />
            <Skeleton className="h-3.5 w-4/5 rounded-md" />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function QzoneDetailView({
  initialFeed,
  detail,
  isDetailPending,
  isDetailError,
  detailError,
  online,
  focusComments,
  shouldRestoreScroll,
  refreshNonce,
  scrollerRef,
  onRetryDetail,
  resolveName,
  onOpenUserSpace,
  onOpenDetail,
  onSelectGallery,
}: QzoneDetailViewProps) {
  const commentsSectionRef = useRef<HTMLElement>(null);
  const authorHeaderRef = useRef<HTMLElement>(null);
  const scrolledToCommentsRef = useRef(false);
  const [showAllLikes, setShowAllLikes] = useState(false);
  const [moreCommentsRequested, setMoreCommentsRequested] = useState(false);

  useEffect(() => {
    void refreshNonce;
    setMoreCommentsRequested(false);
  }, [refreshNonce]);

  useEffect(() => {
    if (!focusComments || shouldRestoreScroll || scrolledToCommentsRef.current) return;
    scrolledToCommentsRef.current = true;
    const target = commentsSectionRef.current;
    if (!target) return;
    const reduced = getReducedMotion();
    target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  }, [focusComments, shouldRestoreScroll]);

  const detailFeed = detail?.feed ?? null;
  const feed: QzoneFeed = detailFeed
    ? {
        ...detailFeed,
        device: detailFeed.device ?? initialFeed.device,
      }
    : initialFeed;
  const feedRef = feed.ref ?? initialFeed.ref;
  const canFetch = online && hasQzoneFeedRef(feedRef);
  const detailNextCursor = detail?.nextAttachInfo ?? null;
  const detailLoaded = detail !== undefined;
  const notFound = detailLoaded && detailFeed === null;
  const baseComments = detailFeed ? detailFeed.comments : initialFeed.comments;
  const needsFallbackComments = Boolean(
    detailFeed && detailFeed.comments.length === 0 && detailFeed.commentCount > 0 && detailNextCursor === null,
  );
  const initialCommentCursor = needsFallbackComments ? null : detailNextCursor;

  const extraCommentsQuery = useInfiniteQuery({
    ...core.qzone.comments.infiniteQueryOptions(
      { feed: feedRef ?? placeholderFeedRef },
      {
        initialCursor: initialCommentCursor,
        getNextPageParam: (page) => page.nextAttachInfo,
      },
    ),
    enabled:
      canFetch &&
      detailLoaded &&
      !notFound &&
      (needsFallbackComments || (moreCommentsRequested && detailNextCursor !== null)),
    staleTime: staleTimeMs,
    retry: false,
  });

  const mergedComments = useMemo<CommentWithCursor[]>(() => {
    const seen = new Set<string>();
    const list: CommentWithCursor[] = [];
    for (const comment of baseComments) {
      if (seen.has(comment.id)) continue;
      seen.add(comment.id);
      list.push({ comment });
    }
    const pages = extraCommentsQuery.data?.pages ?? [];
    const pageParams = extraCommentsQuery.data?.pageParams ?? [];
    for (let i = 0; i < pages.length; i += 1) {
      const page = pages[i];
      if (!page) continue;
      const param = pageParams[i];
      const commentAttachInfo = typeof param === 'string' && param.length > 0 ? param : undefined;
      for (const comment of page.comments) {
        if (seen.has(comment.id)) continue;
        seen.add(comment.id);
        list.push({ comment, commentAttachInfo });
      }
    }
    return list;
  }, [baseComments, extraCommentsQuery.data]);

  const remoteCommentTotal = extraCommentsQuery.data?.pages.at(-1)?.totalCount ?? 0;
  const totalComments = Math.max(feed.commentCount, remoteCommentTotal, mergedComments.length);
  const hasCachedExtraPages = Boolean(extraCommentsQuery.data?.pages.length);
  const hasMoreComments = canFetch
    ? hasCachedExtraPages
      ? extraCommentsQuery.hasNextPage
      : detailNextCursor !== null
    : false;
  const isLoadingComments =
    (isDetailPending && mergedComments.length === 0) ||
    extraCommentsQuery.isFetching ||
    (extraCommentsQuery.isPending && (moreCommentsRequested || needsFallbackComments));

  const { name: authorName, resolvedUin: authorUin } = useQzoneUserDisplay({
    uin: feed.author.uin,
    uid: feed.author.uid,
    fallbackName: feed.author.name,
    observeRef: authorHeaderRef,
  });
  const appLabel = qzoneAppLabel(feed.appid);
  const totalLikes = Math.max(feed.likeCount, feed.likePreview.length);

  const likeEntries = useMemo(() => {
    const seen = new Map<string, number>();
    return feed.likePreview.map((person) => {
      const base = person.uin > 0 ? String(person.uin) : person.uid ? `uid:${person.uid}` : `anon:${person.name}`;
      const occurrence = seen.get(base) ?? 0;
      seen.set(base, occurrence + 1);
      return {
        key: occurrence === 0 ? base : `${base}:${occurrence}`,
        uin: person.uin,
        uid: person.uid,
        name: person.name,
      };
    });
  }, [feed.likePreview]);

  const visibleLikes = showAllLikes ? likeEntries : likeEntries.slice(0, defaultVisibleLikes);

  const { fetchNextPage: fetchNextComments, isError: isCommentsError } = extraCommentsQuery;
  const maybeLoadMoreComments = useCallback(() => {
    const element = scrollerRef.current;
    if (!element || !detailLoaded || !hasMoreComments || isLoadingComments || isCommentsError) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight <= commentLoadThreshold) {
      if (!hasCachedExtraPages) {
        setMoreCommentsRequested(true);
      } else {
        void fetchNextComments();
      }
    }
  }, [
    detailLoaded,
    fetchNextComments,
    hasCachedExtraPages,
    hasMoreComments,
    isCommentsError,
    isLoadingComments,
    scrollerRef,
  ]);

  useEffect(() => {
    const element = scrollerRef.current;
    if (!element) return;
    const onScroll = () => maybeLoadMoreComments();
    element.addEventListener('scroll', onScroll, { passive: true });
    return () => element.removeEventListener('scroll', onScroll);
  }, [maybeLoadMoreComments, scrollerRef]);

  useEffect(() => {
    void mergedComments.length;
    maybeLoadMoreComments();
  }, [maybeLoadMoreComments, mergedComments.length]);

  return (
    <div className="mx-auto flex w-full max-w-[660px] flex-col gap-3.5 px-4 py-4 pb-8">
      {isDetailError && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-separator bg-surface px-4 py-3">
          <p className="min-w-0 flex-1 text-danger text-xs">{errorMessage(detailError)}</p>
          <Button size="sm" variant="secondary" onPress={onRetryDetail}>
            重试
          </Button>
        </div>
      )}

      {notFound && (
        <div className="rounded-2xl border border-separator bg-surface px-4 py-3 text-muted text-xs">
          未能加载完整动态，该内容可能已被删除或暂不支持查看
        </div>
      )}

      <article className="flex flex-col gap-3.5 rounded-2xl border border-separator bg-surface p-4">
        <header ref={authorHeaderRef} className="flex items-center gap-3">
          {authorUin > 0 ? (
            <button
              type="button"
              aria-label={`查看 ${authorName} 的空间`}
              onClick={() => onOpenUserSpace(authorUin, authorName)}
              className="shrink-0 cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              <PeerAvatar peer={{ scene: 'friend', uin: authorUin }} name={authorName} size="sm" />
            </button>
          ) : (
            <PeerAvatar peer={{ scene: 'friend', uin: 0 }} name={authorName} size="sm" />
          )}
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {authorUin > 0 ? (
                <button
                  type="button"
                  onClick={() => onOpenUserSpace(authorUin, authorName)}
                  className="max-w-full cursor-pointer truncate font-medium text-foreground text-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
                >
                  {authorName}
                </button>
              ) : (
                <span className="truncate font-medium text-foreground text-sm">{authorName}</span>
              )}
              {appLabel && (
                <Chip size="sm" variant="soft" className="h-5 px-1.5 text-[11px]">
                  {appLabel}
                </Chip>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-muted text-xs">
              {feed.time > 0 && <time className="tabular-nums">{messageTime(feed.time)}</time>}
              {feed.device && (
                <span className="inline-flex max-w-52 items-center gap-1 truncate">
                  <Smartphone className="size-3 shrink-0 opacity-75" aria-hidden="true" />
                  <span className="truncate">{feed.device}</span>
                </span>
              )}
            </div>
          </div>
        </header>

        {feed.content.length > 0 && (
          <div className="selectable w-full whitespace-pre-wrap break-words text-sm leading-relaxed">
            <QzoneInlineNodes nodes={feed.content} resolveName={resolveName} onOpenUserSpace={onOpenUserSpace} />
          </div>
        )}

        <QzoneMediaGrid
          galleryId={`${feed.id}:detail`}
          media={feed.media}
          authorName={authorName}
          webUrl={feed.webUrl}
          onSelectGallery={onSelectGallery}
        />

        {feed.quote && (
          <QzoneQuoteBlock
            galleryId={`${feed.id}:detail-quote`}
            quote={feed.quote}
            webUrl={feed.webUrl}
            resolveName={resolveName}
            onOpenUserSpace={onOpenUserSpace}
            onOpenDetail={onOpenDetail}
            onSelectGallery={onSelectGallery}
            collapsible={false}
          />
        )}

        {feed.unsupportedSummary && (
          <div className="rounded-xl border border-separator/70 bg-default/40 px-3.5 py-2.5 break-words text-muted text-xs">
            {feed.unsupportedSummary}
          </div>
        )}

        {totalLikes > 0 && (
          <div className="flex flex-col gap-2 border-separator/70 border-t pt-3">
            <div className="flex items-center gap-1.5 text-muted text-xs">
              <Heart
                className={`size-3.5 shrink-0 ${feed.liked ? 'fill-current text-danger' : ''}`}
                aria-hidden="true"
              />
              <span className="tabular-nums">{totalLikes} 人赞过</span>
            </div>
            {visibleLikes.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {visibleLikes.map((person) => (
                  <LikePersonPill
                    key={person.key}
                    uin={person.uin}
                    uid={person.uid}
                    fallbackName={person.name}
                    onOpenUserSpace={onOpenUserSpace}
                  />
                ))}
                {likeEntries.length > defaultVisibleLikes && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onPress={() => setShowAllLikes((current) => !current)}
                    className="h-6 px-2 text-muted text-xs hover:text-foreground"
                  >
                    {showAllLikes ? '收起' : `展开全部 ${likeEntries.length} 人`}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </article>

      <section
        ref={commentsSectionRef}
        aria-label="评论"
        className="flex flex-col gap-3 rounded-2xl border border-separator bg-surface p-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MessageSquare className="size-4 text-muted" aria-hidden="true" />
            <h3 className="font-medium text-sm">评论</h3>
            {totalComments > 0 && (
              <Chip size="sm" variant="soft" className="h-5 px-1.5 text-[11px] tabular-nums">
                {totalComments}
              </Chip>
            )}
          </div>
          {isDetailPending && <Spinner size="sm" />}
        </div>

        {isDetailPending && mergedComments.length === 0 ? (
          <CommentsSkeleton />
        ) : mergedComments.length === 0 && !isLoadingComments && !extraCommentsQuery.isError ? (
          <p className="py-6 text-center text-muted text-xs">暂无评论</p>
        ) : (
          <div className="divide-y divide-separator/60">
            {mergedComments.map(({ comment, commentAttachInfo }) => (
              <CommentThread
                key={comment.id}
                feedRef={feedRef}
                comment={comment}
                commentAttachInfo={commentAttachInfo}
                online={online}
                refreshNonce={refreshNonce}
                resolveName={resolveName}
                onOpenUserSpace={onOpenUserSpace}
              />
            ))}
          </div>
        )}

        {isLoadingComments && mergedComments.length > 0 ? (
          <div className="flex justify-center py-2">
            <Spinner size="sm" />
          </div>
        ) : extraCommentsQuery.isError ? (
          <div className="flex flex-col items-center gap-2 pt-1 text-center">
            <p className="text-danger text-xs">{errorMessage(extraCommentsQuery.error)}</p>
            <Button
              size="sm"
              variant="secondary"
              onPress={() =>
                void (hasCachedExtraPages ? extraCommentsQuery.fetchNextPage() : extraCommentsQuery.refetch())
              }
            >
              重试
            </Button>
          </div>
        ) : (
          !hasMoreComments &&
          mergedComments.length > 0 &&
          detailLoaded && <p className="pt-1 text-center text-muted text-xs">没有更多评论了</p>
        )}
      </section>
    </div>
  );
}
