import { faceSummary } from '@acidify/cecilia-core/model/face';
import type {
  QzoneComment,
  QzoneFeed,
  QzoneInlineNode,
  QzoneMediaItem,
  QzoneQuotedFeed,
} from '@acidify/cecilia-core/model/qzone';
import { qzoneAppLabel } from '@acidify/cecilia-core/model/qzone';
import { Button, Chip, Popover } from '@heroui/react';
import { ChevronDown, ExternalLink, Heart, MessageSquare, Play, Repeat2, Smartphone } from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Pressable } from 'react-aria-components';

import { useExternalLink } from '@/components/ExternalLinkDialog';
import { type InlineFaceSize, inlineFaceSizeClass } from '@/components/FaceView';
import { type GalleryItem, useImageViewer } from '@/components/ImageViewer';
import PeerAvatar from '@/components/PeerAvatar';
import { useAnimatedFace, useFaceDetailByEmCode } from '@/lib/faces';
import { messageTime, videoDuration } from '@/lib/format';
import { qzoneMediaUrl } from '@/lib/qzone';

const defaultVisibleComments = 4;
/** Number of visible lines when a tall or long feed body is collapsed. */
const collapsedFeedContentLines = 6;
/** Collapse a feed body only when its full height exceeds this many lines, avoiding a toggle that saves <2 lines. */
const collapseFeedContentThresholdLines = 8;
/** Number of visible lines when a quoted feed body is collapsed. */
const collapsedQuoteContentLines = 4;
/** Collapse a quoted feed body only when its full height exceeds this many lines. */
const collapseQuoteContentThresholdLines = 6;
/** Fallback line height for `text-sm leading-relaxed` (14px * 1.625) if computed style is unavailable. */
const fallbackContentLineHeightPx = 22.75;
/** Safety fallback timeout matching `.collapsible-text` transition duration in `styles.css`. */
const contentToggleFallbackMs = 320;
/** Intentional dwell delay before opening the liker list on hover. */
const hoverLikesOpenDelayMs = 200;
/** Grace period when moving the pointer from the like summary into its hover popover. */
const hoverLikesCloseDelayMs = 160;

const contentClampClass = {
  4: 'line-clamp-4',
  6: 'line-clamp-6',
} as const;

interface FeedCardProps {
  feed: QzoneFeed;
  resolveName: (uin: number, fallback: string) => string;
  onOpenUserSpace: (uin: number, name: string) => void;
  onSelectGallery: (items: readonly GalleryItem[]) => void;
}

function FallbackQzoneFace({
  code,
  url,
  label,
  size,
}: {
  code: string;
  url?: string | undefined;
  label?: string | undefined;
  size: InlineFaceSize;
}) {
  const [failed, setFailed] = useState(false);
  const src = url ? qzoneMediaUrl(url) : '';
  const summary = label ? (label.startsWith('[') && label.endsWith(']') ? label : `[${label}]`) : `[${code}]`;
  if (!src || failed) {
    return <span className="text-muted text-xs">{summary}</span>;
  }
  return (
    <img
      src={src}
      alt={summary}
      title={summary}
      draggable={false}
      decoding="async"
      loading="lazy"
      onError={() => setFailed(true)}
      className={`${inlineFaceSizeClass[size]} object-contain`}
    />
  );
}

function CachedQzoneFace({
  faceId,
  fallbackSummary,
  fallbackCode,
  fallbackUrl,
  fallbackLabel,
  size,
}: {
  faceId: number;
  fallbackSummary: string;
  fallbackCode: string;
  fallbackUrl?: string | undefined;
  fallbackLabel?: string | undefined;
  size: InlineFaceSize;
}) {
  const { detail, src, loading, markBroken, ref } = useAnimatedFace(faceId, true);
  const resolvedSummary = detail ? faceSummary(detail) : fallbackSummary;
  const boxClass = inlineFaceSizeClass[size];

  if (loading) {
    return (
      <span ref={ref} className={`${boxClass} rounded-full bg-current/10`} role="img" aria-label={resolvedSummary} />
    );
  }
  if (!src) {
    return (
      <FallbackQzoneFace code={fallbackCode} url={fallbackUrl} label={fallbackLabel ?? resolvedSummary} size={size} />
    );
  }
  return (
    <img
      ref={ref}
      src={src}
      alt={resolvedSummary}
      title={resolvedSummary}
      draggable={false}
      decoding="async"
      onError={() => markBroken(src)}
      className={`${boxClass} object-contain`}
    />
  );
}

function InlineFace({
  code,
  url,
  label,
  size = 'md',
}: {
  code: string;
  url?: string | undefined;
  label?: string | undefined;
  size?: InlineFaceSize;
}) {
  const { detail, isPending } = useFaceDetailByEmCode(code);
  const parsedFaceId = detail && /^\d+$/.test(detail.qSid) ? Number(detail.qSid) : null;

  if (isPending) {
    return (
      <span
        className={`${inlineFaceSizeClass[size]} rounded-full bg-current/10`}
        role="img"
        aria-label={label ? `[${label}]` : `[${code}]`}
      />
    );
  }

  if (detail && parsedFaceId !== null && (detail.baseUrl || detail.advUrl)) {
    return (
      <CachedQzoneFace
        faceId={parsedFaceId}
        fallbackSummary={faceSummary(detail)}
        fallbackCode={code}
        fallbackUrl={url}
        fallbackLabel={label}
        size={size}
      />
    );
  }

  return <FallbackQzoneFace code={code} url={url} label={label} size={size} />;
}

function InlineNodes({
  nodes,
  resolveName,
  onOpenUserSpace,
  faceSize = 'md',
}: {
  nodes: readonly QzoneInlineNode[];
  resolveName: (uin: number, fallback: string) => string;
  onOpenUserSpace: (uin: number, name: string) => void;
  faceSize?: InlineFaceSize;
}) {
  const openLink = useExternalLink();
  return (
    <>
      {nodes.map((node, index) => {
        const key = `${node.type}:${index}`;
        switch (node.type) {
          case 'text':
            return <span key={key}>{node.text}</span>;
          case 'face':
            return <InlineFace key={key} code={node.code} url={node.url} label={node.label} size={faceSize} />;
          case 'mention': {
            const label = resolveName(node.uin, node.name);
            return (
              <span
                key={key}
                role="button"
                tabIndex={0}
                onClick={(event) => {
                  const selection = window.getSelection();
                  if (selection && !selection.isCollapsed) return;
                  event.stopPropagation();
                  onOpenUserSpace(node.uin, label);
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault();
                  event.stopPropagation();
                  onOpenUserSpace(node.uin, label);
                }}
                className="cursor-pointer rounded-xs font-medium underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
              >
                @{label}
              </span>
            );
          }
          case 'topic':
            return (
              <span
                key={key}
                className="mx-0.5 inline-block rounded-md bg-accent-soft px-1.5 py-0.5 font-medium text-accent-soft-foreground text-xs"
              >
                #{node.label}#
              </span>
            );
          case 'link':
            return (
              <button
                key={key}
                type="button"
                onClick={() => openLink?.(node.url)}
                className="inline cursor-pointer break-all text-left underline decoration-separator underline-offset-2 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus"
              >
                {node.label}
              </button>
            );
          default:
            return null;
        }
      })}
    </>
  );
}

function CollapsibleContent({
  nodes,
  clampLines,
  collapseThresholdLines,
  resolveName,
  onOpenUserSpace,
}: {
  nodes: readonly QzoneInlineNode[];
  clampLines: keyof typeof contentClampClass;
  collapseThresholdLines: number;
  resolveName: (uin: number, fallback: string) => string;
  onOpenUserSpace: (uin: number, name: string) => void;
}) {
  const clipRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const lastWidthRef = useRef<number>(-1);
  const animationTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [collapsible, setCollapsible] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [animating, setAnimating] = useState(false);
  const clampClass = contentClampClass[clampLines];

  const finishAnimation = useCallback(() => {
    clearTimeout(animationTimerRef.current);
    animationTimerRef.current = undefined;
    setAnimating(false);
  }, []);

  useEffect(
    () => () => {
      clearTimeout(animationTimerRef.current);
      animationTimerRef.current = undefined;
    },
    [],
  );

  useLayoutEffect(() => {
    if (!animating && clipRef.current) {
      clipRef.current.style.height = '';
    }
  }, [animating]);

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el || nodes.length === 0) return;

    const measure = () => {
      lastWidthRef.current = el.clientWidth;
      const parsedLineHeight = Number.parseFloat(getComputedStyle(el).lineHeight);
      const lineHeight =
        Number.isFinite(parsedLineHeight) && parsedLineHeight > 0 ? parsedLineHeight : fallbackContentLineHeightPx;
      const thresholdPx = lineHeight * collapseThresholdLines + 2;
      const wasClamped = el.classList.contains(clampClass);
      if (wasClamped) el.classList.remove(clampClass);
      const fullHeight = el.scrollHeight;
      if (wasClamped) el.classList.add(clampClass);
      const exceeds = fullHeight > thresholdPx;
      setCollapsible((current) => (current === exceeds ? current : exceeds));
    };

    measure();
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === lastWidthRef.current) return;
      finishAnimation();
      measure();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [clampClass, collapseThresholdLines, finishAnimation, nodes]);

  const handleToggle = () => {
    const nextExpanded = !expanded;
    const clipEl = clipRef.current;
    const contentEl = contentRef.current;
    if (!clipEl || !contentEl || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finishAnimation();
      setExpanded(nextExpanded);
      return;
    }

    const startHeight = clipEl.getBoundingClientRect().height;
    let targetHeight: number;
    if (nextExpanded) {
      contentEl.classList.remove(clampClass);
      targetHeight = contentEl.scrollHeight;
    } else {
      contentEl.classList.add(clampClass);
      targetHeight = contentEl.getBoundingClientRect().height;
      contentEl.classList.remove(clampClass);
    }

    if (Math.abs(targetHeight - startHeight) < 1) {
      finishAnimation();
      setExpanded(nextExpanded);
      return;
    }

    clearTimeout(animationTimerRef.current);
    clipEl.style.transition = 'none';
    clipEl.dataset.animating = 'true';
    clipEl.dataset.expanded = String(nextExpanded);
    clipEl.style.height = `${startHeight}px`;
    void clipEl.offsetHeight;
    clipEl.style.transition = '';
    clipEl.style.height = `${targetHeight}px`;

    setAnimating(true);
    setExpanded(nextExpanded);
    animationTimerRef.current = setTimeout(finishAnimation, contentToggleFallbackMs);
  };

  const clamped = collapsible && !expanded && !animating;

  return (
    <div className="flex flex-col items-start gap-1">
      <div
        ref={clipRef}
        data-animating={animating ? 'true' : undefined}
        data-expanded={expanded ? 'true' : 'false'}
        onTransitionEnd={(event) => {
          if (event.target === clipRef.current && event.propertyName === 'height') {
            finishAnimation();
          }
        }}
        className="collapsible-text w-full"
      >
        <div
          ref={contentRef}
          className={`selectable w-full whitespace-pre-wrap break-words text-sm leading-relaxed ${
            clamped ? clampClass : ''
          }`}
        >
          <InlineNodes nodes={nodes} resolveName={resolveName} onOpenUserSpace={onOpenUserSpace} />
        </div>
      </div>
      {collapsible && (
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={expanded}
          onPress={handleToggle}
          className="-ml-2 h-6 gap-1 px-2 font-medium text-muted text-xs hover:text-foreground"
        >
          <span>{expanded ? '收起' : '展开全文'}</span>
          <ChevronDown
            aria-hidden="true"
            className={`size-3.5 shrink-0 transition-transform duration-200 ease-spring-gentle motion-reduce:transition-none ${
              expanded ? 'rotate-180' : ''
            }`}
          />
        </Button>
      )}
    </div>
  );
}

function FeedImageTile({
  img,
  index,
  single,
  onOpen,
}: {
  img: Extract<QzoneMediaItem, { type: 'image' }>;
  index: number;
  single: boolean;
  onOpen: () => void;
}) {
  const thumbSrc = qzoneMediaUrl(img.thumbUrl || img.url);
  const fullSrc = qzoneMediaUrl(img.url || img.thumbUrl);
  // Single-image cards render the full-resolution URL directly to avoid square-cropped thumbnails; multi-image grids
  // keep using thumbnails for faster rendering while opening the full-resolution URL on preview.
  const primarySrc = single ? fullSrc : thumbSrc;
  const fallbackSrc = single ? thumbSrc : fullSrc;
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const displaySrc = failedSrc === primarySrc && fallbackSrc && fallbackSrc !== primarySrc ? fallbackSrc : primarySrc;

  return (
    <button
      type="button"
      aria-label={`查看第 ${index + 1} 张图片`}
      onClick={onOpen}
      className={`group relative overflow-hidden rounded-xl border border-separator/60 bg-default/40 outline-none focus-visible:ring-2 focus-visible:ring-focus ${
        single ? 'max-h-80 w-fit' : 'aspect-square w-full'
      }`}
    >
      <img
        src={displaySrc}
        alt=""
        loading="lazy"
        onError={() => {
          if (displaySrc === primarySrc && fallbackSrc && fallbackSrc !== primarySrc) {
            setFailedSrc(primarySrc);
          }
        }}
        className={
          single
            ? 'max-h-80 w-auto max-w-full cursor-zoom-in object-contain transition-transform duration-200 group-hover:scale-[1.01]'
            : 'size-full cursor-zoom-in object-cover transition-transform duration-200 group-hover:scale-[1.03]'
        }
      />
    </button>
  );
}

function MediaGrid({
  galleryId,
  media,
  authorName,
  webUrl,
  onSelectGallery,
}: {
  galleryId: string;
  media: readonly QzoneMediaItem[];
  authorName: string;
  webUrl: string;
  onSelectGallery: (items: readonly GalleryItem[]) => void;
}) {
  const openLink = useExternalLink();
  const openViewer = useImageViewer();

  const images = useMemo(
    () => media.filter((item): item is Extract<QzoneMediaItem, { type: 'image' }> => item.type === 'image'),
    [media],
  );
  const videos = useMemo(
    () => media.filter((item): item is Extract<QzoneMediaItem, { type: 'video' }> => item.type === 'video'),
    [media],
  );
  const galleryItems = useMemo<GalleryItem[]>(
    () =>
      images.map((img, index) => ({
        id: `${galleryId}:${index}`,
        segment: {
          type: 'url',
          url: qzoneMediaUrl(img.url || img.thumbUrl),
          summary: `${authorName} 的空间图片 (${index + 1}/${images.length})`,
        },
      })),
    [authorName, galleryId, images],
  );

  if (media.length === 0) return null;

  const gridClass =
    images.length === 1
      ? 'grid-cols-1 max-w-md'
      : images.length === 2 || images.length === 4
        ? 'grid-cols-2 max-w-lg'
        : 'grid-cols-3 max-w-xl';

  return (
    <div className="flex flex-col gap-2">
      {images.length > 0 && (
        <div className={`grid gap-1.5 ${gridClass}`}>
          {images.map((img, index) => (
            <FeedImageTile
              key={img.url || img.thumbUrl}
              img={img}
              index={index}
              single={images.length === 1}
              onOpen={() => {
                const item = galleryItems[index];
                if (!item) return;
                onSelectGallery(galleryItems);
                openViewer?.(item);
              }}
            />
          ))}
        </div>
      )}

      {videos.map((video) => {
        const coverSrc = qzoneMediaUrl(video.coverUrl);
        const duration = video.duration ? videoDuration(video.duration) : '';
        return (
          <button
            key={video.url || video.coverUrl}
            type="button"
            onClick={() => openLink?.(video.url || webUrl)}
            className="group relative max-w-md overflow-hidden rounded-xl border border-separator/60 bg-default/50 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            <img
              src={coverSrc}
              alt=""
              loading="lazy"
              className="aspect-video w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
            />
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25 transition-colors group-hover:bg-black/35">
              <span className="flex size-11 items-center justify-center rounded-full bg-black/60 text-white shadow-sm backdrop-blur-xs">
                <Play className="ml-0.5 size-5 fill-current" aria-hidden="true" />
              </span>
            </span>
            <span className="pointer-events-none absolute right-2.5 bottom-2.5 flex items-center gap-1.5 rounded-full bg-black/65 px-2.5 py-0.5 font-medium text-[11px] text-white tabular-nums">
              {duration || '浏览器观看视频'}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function QuoteBlock({
  galleryId,
  quote,
  webUrl,
  resolveName,
  onOpenUserSpace,
  onSelectGallery,
}: {
  galleryId: string;
  quote: QzoneQuotedFeed;
  webUrl: string;
  resolveName: (uin: number, fallback: string) => string;
  onOpenUserSpace: (uin: number, name: string) => void;
  onSelectGallery: (items: readonly GalleryItem[]) => void;
}) {
  const quoteAuthor = quote.authorUin > 0 ? resolveName(quote.authorUin, quote.authorName) : quote.authorName;
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-separator/70 bg-default/40 px-3.5 py-2.5">
      <div className="flex items-center gap-1.5 text-muted text-xs">
        <Repeat2 className="size-3.5 shrink-0" aria-hidden="true" />
        {quote.authorUin > 0 ? (
          <button
            type="button"
            onClick={() => onOpenUserSpace(quote.authorUin, quoteAuthor)}
            className="cursor-pointer truncate font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
          >
            {quoteAuthor}
          </button>
        ) : (
          <span className="truncate font-medium text-foreground">{quoteAuthor}</span>
        )}
      </div>
      {quote.content.length > 0 && (
        <CollapsibleContent
          nodes={quote.content}
          clampLines={collapsedQuoteContentLines}
          collapseThresholdLines={collapseQuoteContentThresholdLines}
          resolveName={resolveName}
          onOpenUserSpace={onOpenUserSpace}
        />
      )}
      <MediaGrid
        galleryId={galleryId}
        media={quote.media}
        authorName={quoteAuthor}
        webUrl={webUrl}
        onSelectGallery={onSelectGallery}
      />
    </div>
  );
}

function CommentRow({
  comment,
  resolveName,
  onOpenUserSpace,
}: {
  comment: QzoneComment;
  resolveName: (uin: number, fallback: string) => string;
  onOpenUserSpace: (uin: number, name: string) => void;
}) {
  const author = comment.authorUin > 0 ? resolveName(comment.authorUin, comment.authorName) : comment.authorName;
  const replyTo =
    comment.replyToUin && comment.replyToName
      ? resolveName(comment.replyToUin, comment.replyToName)
      : comment.replyToName;

  return (
    <div className="selectable break-words text-xs leading-relaxed">
      {comment.authorUin > 0 ? (
        <button
          type="button"
          onClick={() => onOpenUserSpace(comment.authorUin, author)}
          className="cursor-pointer font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
        >
          {author}
        </button>
      ) : (
        <span className="font-medium text-foreground">{author}</span>
      )}
      {replyTo && (
        <>
          <span className="mx-1 text-muted">回复</span>
          {comment.replyToUin ? (
            <button
              type="button"
              onClick={() => onOpenUserSpace(comment.replyToUin as number, replyTo)}
              className="cursor-pointer font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
            >
              {replyTo}
            </button>
          ) : (
            <span className="font-medium text-foreground">{replyTo}</span>
          )}
        </>
      )}
      <span className="text-muted">：</span>
      <span className="text-foreground/90">
        <InlineNodes
          nodes={comment.content}
          resolveName={resolveName}
          onOpenUserSpace={onOpenUserSpace}
          faceSize="sm"
        />
      </span>
    </div>
  );
}

function LikeSummary({
  liked,
  likeCount,
  likePreview,
  resolveName,
  onOpenUserSpace,
}: {
  liked: boolean;
  likeCount: number;
  likePreview: QzoneFeed['likePreview'];
  resolveName: (uin: number, fallback: string) => string;
  onOpenUserSpace: (uin: number, name: string) => void;
}) {
  const [mode, setMode] = useState<'hover' | 'pinned' | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const cancelTimers = useCallback(() => {
    clearTimeout(openTimerRef.current);
    openTimerRef.current = undefined;
    clearTimeout(closeTimerRef.current);
    closeTimerRef.current = undefined;
  }, []);

  useEffect(() => cancelTimers, [cancelTimers]);

  const closeImmediately = useCallback(() => {
    cancelTimers();
    setMode(null);
  }, [cancelTimers]);

  const scheduleHoverOpen = () => {
    clearTimeout(closeTimerRef.current);
    closeTimerRef.current = undefined;
    if (mode !== null || openTimerRef.current !== undefined) return;
    openTimerRef.current = setTimeout(() => {
      openTimerRef.current = undefined;
      setMode((current) => current ?? 'hover');
    }, hoverLikesOpenDelayMs);
  };

  const scheduleHoverClose = () => {
    clearTimeout(openTimerRef.current);
    openTimerRef.current = undefined;
    clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = undefined;
      setMode((current) => (current === 'hover' ? null : current));
    }, hoverLikesCloseDelayMs);
  };

  const totalLikes = Math.max(likeCount, likePreview.length);
  const resolvedLikes = useMemo(() => {
    const seen = new Map<string, number>();
    return likePreview.map((person) => {
      const name = person.uin > 0 ? resolveName(person.uin, person.name) : person.name;
      const base = person.uin > 0 ? String(person.uin) : `anon:${name}`;
      const occurrence = seen.get(base) ?? 0;
      seen.set(base, occurrence + 1);
      return {
        key: occurrence === 0 ? base : `${base}:${occurrence}`,
        uin: person.uin,
        name,
      };
    });
  }, [likePreview, resolveName]);

  if (resolvedLikes.length === 0) {
    return (
      <div className="flex min-w-0 items-center gap-1.5">
        <Heart className={`size-3.5 shrink-0 ${liked ? 'fill-current text-danger' : ''}`} aria-hidden="true" />
        <span className="tabular-nums">{totalLikes}</span>
      </div>
    );
  }

  const isOpen = mode !== null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        aria-label={`共 ${totalLikes} 人赞过`}
        onMouseEnter={scheduleHoverOpen}
        onMouseLeave={scheduleHoverClose}
        onClick={() => {
          cancelTimers();
          setMode((current) => (current === 'pinned' ? null : 'pinned'));
        }}
        className={`-mx-1.5 -my-0.5 flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left outline-none transition-colors hover:bg-default-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus ${
          isOpen ? 'bg-default-hover text-foreground' : 'text-muted'
        }`}
      >
        <Heart className={`size-3.5 shrink-0 ${liked ? 'fill-current text-danger' : ''}`} aria-hidden="true" />
        <span className="shrink-0 tabular-nums">{totalLikes}</span>
      </button>

      {isOpen && (
        <Popover
          isOpen
          onOpenChange={(open) => {
            if (!open) closeImmediately();
          }}
        >
          <Pressable>
            <span tabIndex={-1} aria-hidden="true" className="hidden" />
          </Pressable>
          <Popover.Content
            triggerRef={triggerRef}
            isNonModal={mode === 'hover'}
            shouldCloseOnInteractOutside={(element) => !triggerRef.current?.contains(element)}
            placement="top start"
            offset={6}
            className="app-no-drag w-60 rounded-xl"
          >
            <div
              role="dialog"
              aria-label="点赞列表"
              onMouseEnter={() => {
                clearTimeout(closeTimerRef.current);
                closeTimerRef.current = undefined;
              }}
              onMouseLeave={scheduleHoverClose}
              className="max-h-56 overflow-y-auto p-1.5 text-sm outline-none"
            >
              <ul className="space-y-0.5">
                {resolvedLikes.map((person) => (
                  <li key={person.key}>
                    {person.uin > 0 ? (
                      <button
                        type="button"
                        onClick={() => {
                          closeImmediately();
                          onOpenUserSpace(person.uin, person.name);
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-left text-foreground outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
                      >
                        <PeerAvatar peer={{ scene: 'friend', uin: person.uin }} name={person.name} size="xs" />
                        <span className="min-w-0 flex-1 truncate text-[13px]">{person.name}</span>
                      </button>
                    ) : (
                      <div className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-foreground">
                        <PeerAvatar peer={{ scene: 'friend', uin: 0 }} name={person.name} size="xs" />
                        <span className="min-w-0 flex-1 truncate text-[13px]">{person.name}</span>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </Popover.Content>
        </Popover>
      )}
    </>
  );
}

const FeedCard = memo(function FeedCard({ feed, resolveName, onOpenUserSpace, onSelectGallery }: FeedCardProps) {
  const openLink = useExternalLink();
  const [expandedComments, setExpandedComments] = useState(false);

  const authorName = feed.author.uin > 0 ? resolveName(feed.author.uin, feed.author.name) : feed.author.name;
  const appLabel = qzoneAppLabel(feed.appid);
  const visibleComments = expandedComments ? feed.comments : feed.comments.slice(0, defaultVisibleComments);
  const hiddenCommentCount = Math.max(0, feed.comments.length - visibleComments.length);
  const hasFooter =
    feed.likeCount > 0 || feed.likePreview.length > 0 || feed.commentCount > 0 || feed.comments.length > 0;

  return (
    <article className="flex flex-col gap-3 rounded-2xl border border-separator bg-surface p-4">
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          {feed.author.uin > 0 ? (
            <button
              type="button"
              aria-label={`查看 ${authorName} 的空间`}
              onClick={() => onOpenUserSpace(feed.author.uin, authorName)}
              className="shrink-0 cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              <PeerAvatar peer={{ scene: 'friend', uin: feed.author.uin }} name={authorName} size="sm" />
            </button>
          ) : (
            <PeerAvatar peer={{ scene: 'friend', uin: 0 }} name={authorName} size="sm" />
          )}
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {feed.author.uin > 0 ? (
                <button
                  type="button"
                  onClick={() => onOpenUserSpace(feed.author.uin, authorName)}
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
                <span className="inline-flex max-w-44 items-center gap-1 truncate">
                  <Smartphone className="size-3 shrink-0 opacity-75" aria-hidden="true" />
                  <span className="truncate">{feed.device}</span>
                </span>
              )}
            </div>
          </div>
        </div>
        <Button
          size="sm"
          variant="ghost"
          isIconOnly
          aria-label="在浏览器中打开原动态"
          onPress={() => openLink?.(feed.webUrl)}
          className="size-7 shrink-0 text-muted hover:text-foreground"
        >
          <ExternalLink className="size-3.5" aria-hidden="true" />
        </Button>
      </header>

      {feed.content.length > 0 && (
        <CollapsibleContent
          nodes={feed.content}
          clampLines={collapsedFeedContentLines}
          collapseThresholdLines={collapseFeedContentThresholdLines}
          resolveName={resolveName}
          onOpenUserSpace={onOpenUserSpace}
        />
      )}

      <MediaGrid
        galleryId={feed.id}
        media={feed.media}
        authorName={authorName}
        webUrl={feed.webUrl}
        onSelectGallery={onSelectGallery}
      />

      {feed.quote && (
        <QuoteBlock
          galleryId={`${feed.id}:quote`}
          quote={feed.quote}
          webUrl={feed.webUrl}
          resolveName={resolveName}
          onOpenUserSpace={onOpenUserSpace}
          onSelectGallery={onSelectGallery}
        />
      )}

      {feed.unsupportedSummary && (
        <div className="rounded-xl border border-separator/70 bg-default/40 px-3.5 py-2.5 break-words text-muted text-xs">
          {feed.unsupportedSummary}
        </div>
      )}

      {hasFooter && (
        <footer className="flex flex-col gap-2 border-separator/70 border-t pt-2.5">
          <div className="flex flex-wrap items-center gap-3 text-muted text-xs">
            {(feed.likeCount > 0 || feed.likePreview.length > 0) && (
              <LikeSummary
                liked={feed.liked}
                likeCount={feed.likeCount}
                likePreview={feed.likePreview}
                resolveName={resolveName}
                onOpenUserSpace={onOpenUserSpace}
              />
            )}
            {(feed.commentCount > 0 || feed.comments.length > 0) && (
              <div className="flex items-center gap-1">
                <MessageSquare className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="tabular-nums">{Math.max(feed.commentCount, feed.comments.length)}</span>
              </div>
            )}
          </div>

          {visibleComments.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-xl bg-default/40 px-3 py-2">
              {visibleComments.map((comment) => (
                <CommentRow
                  key={comment.id}
                  comment={comment}
                  resolveName={resolveName}
                  onOpenUserSpace={onOpenUserSpace}
                />
              ))}
              {hiddenCommentCount > 0 && (
                <div className="pt-0.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    onPress={() => setExpandedComments(true)}
                    className="h-6 px-2 text-muted text-xs hover:text-foreground"
                  >
                    展开其余 {hiddenCommentCount} 条评论
                  </Button>
                </div>
              )}
            </div>
          )}
        </footer>
      )}
    </article>
  );
});

export default FeedCard;
