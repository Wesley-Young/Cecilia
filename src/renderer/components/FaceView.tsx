import { Dropdown, Separator, toast } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import lottie, { type AnimationItem } from 'lottie-web/build/player/lottie_light';
import { Copy, Forward, ListChecks, MessageCirclePlus, Quote, RotateCw, Trash2, Undo2 } from 'lucide-react';
import {
  type ClipboardEvent,
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';

import { faceSummary } from '#core/model/face.ts';
import { type Segment, summarize, visibleSegments } from '#core/model/segment.ts';
import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { useInViewport, useWindowActive } from '@/lib/animation';
import { copyParts, faceIdAttr, faceSummaryAttr, writePartsToDataTransfer } from '@/lib/clipboard';
import { faceAdvInput, faceBaseInput, useFaceDetail } from '@/lib/faces';
import { useMediaQuery } from '@/lib/media';
import { formatPanguText } from '@/lib/pangu';
import { shell } from '@/lib/rpc';

const inlineSizeClass = {
  sm: 'mx-px inline-block size-4 align-[-3px]',
  md: 'mx-px inline-block size-[18px] align-[-4px]',
  lg: 'mx-px inline-block size-[22px] align-[-5px]',
} satisfies Record<'sm' | 'md' | 'lg', string>;

export type InlineFaceSize = keyof typeof inlineSizeClass;

/** Default square size for super faces without explicit `aniStickerWidth` / `aniStickerHeight`. */
const superFaceSize = 120;

const isCopyShortcut = (event: KeyboardEvent) =>
  event.key.toLowerCase() === 'c' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey;

export type SuperFaceSegment = Extract<Segment, { type: 'face' }> & { isLarge: true };

export const isSuperFace = (segment: Segment): segment is SuperFaceSegment =>
  segment.type === 'face' && segment.isLarge;

function superFaceBox(width: number, height: number) {
  if (width > 0 && height > 0) return { width, height };
  return { width: superFaceSize, height: superFaceSize };
}

export function faceLottieQueryOptions(lottieUrl: string | null, enabled: boolean) {
  return {
    queryKey: ['face-lottie', lottieUrl] as const,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      if (!lottieUrl) return null;
      const response = await fetch(lottieUrl, { signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return (await response.json()) as Record<string, unknown>;
    },
    enabled: enabled && lottieUrl !== null,
    staleTime: Number.POSITIVE_INFINITY,
  };
}

export function LottieAnimation({
  data,
  label,
  playing,
  replay = 0,
  onError,
}: {
  data: Record<string, unknown>;
  /** Accessible label; omit when an outer control already labels the preview. */
  label?: string;
  playing: boolean;
  replay?: number;
  onError: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const animRef = useRef<AnimationItem | null>(null);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const reportError = useEffectEvent(onError);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let animation: AnimationItem;
    try {
      animation = lottie.loadAnimation({
        container,
        renderer: 'svg',
        loop: true,
        autoplay: playingRef.current,
        // lottie-web mutates animationData in place; clone so multiple instances of the same face stay isolated.
        animationData: structuredClone(data),
        rendererSettings: {
          preserveAspectRatio: 'xMidYMid meet',
          progressiveLoad: false,
        },
      });
    } catch {
      reportError();
      return;
    }
    animRef.current = animation;
    return () => {
      animation.destroy();
      animRef.current = null;
    };
  }, [data]);

  useEffect(() => {
    const animation = animRef.current;
    if (!animation) return;
    if (playing) animation.play();
    else animation.pause();
  }, [playing]);

  useEffect(() => {
    if (replay > 0 && playingRef.current) animRef.current?.goToAndPlay(0, true);
  }, [replay]);

  return (
    <div
      ref={containerRef}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      title={label}
      className="size-full [&>svg]:size-full"
    />
  );
}

export interface SuperFaceViewProps {
  segment: Extract<Segment, { type: 'face' }>;
  /** True when the super face is the sole element of a message and renders without a bubble background. */
  standalone?: boolean;
  className?: string;
  onReply?: () => void;
  onPlusOne?: () => void;
  onForward?: () => void;
  onSelect?: () => void;
  onRecall?: () => void;
  onRetry?: () => void;
  onDelete?: () => void;
}

/**
 * Renders a super face (`isLarge = true`) with Lottie vector animation, falling back to its static `_0.png` preview
 * while loading, under reduced motion, or when Lottie JSON is unavailable. Pauses automatically when scrolled out
 * of the viewport or when the window loses focus. Standalone super faces render directly without bubble chrome and
 * provide their own copy/reply/+1/recall/retry/delete context menu.
 */
export function SuperFaceView({
  segment,
  standalone = false,
  className = '',
  onReply,
  onPlusOne,
  onForward,
  onSelect,
  onRecall,
  onRetry,
  onDelete,
}: SuperFaceViewProps) {
  const { faceId, summary } = segment;
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const animate = !reducedMotion;
  const windowActive = useWindowActive(animate);
  const [inViewport, viewportRef] = useInViewport(animate);
  const shouldPlay = animate && windowActive && inViewport;

  const { detail, isPending: detailPending } = useFaceDetail(faceId);
  const resolvedSummary = detail && (!summary || summary === '[表情]') ? faceSummary(detail) : summary;
  const baseQuery = useQuery(
    shell.media.faceBase.queryOptions(faceBaseInput(detail), { enabled: Boolean(detail?.baseUrl) }),
  );
  // Defer fetching the heavier adv package and Lottie JSON until the face is actually visible in an active window.
  const advQuery = useQuery(
    shell.media.faceAdv.queryOptions(faceAdvInput(detail), { enabled: shouldPlay && Boolean(detail?.advUrl) }),
  );
  const lottieUrl = animate ? (advQuery.data?.lottie ?? null) : null;
  const lottieQuery = useQuery(faceLottieQueryOptions(lottieUrl, shouldPlay));

  const [brokenSrcs, setBrokenSrcs] = useState<readonly string[]>([]);
  const [brokenLottieUrl, setBrokenLottieUrl] = useState<string | null>(null);
  const [replay, setReplay] = useState(0);
  const [menuAt, setMenuAt] = useState<MenuPosition>();

  const isBroken = (src: string | null | undefined): src is string =>
    typeof src === 'string' && brokenSrcs.includes(src);
  const markBroken = (src: string) => {
    setBrokenSrcs((previous) => (previous.includes(src) ? previous : [...previous, src]));
  };

  // Keep the mounted Lottie SVG intact across pause/resume transitions so pausing freezes cleanly without teardown.
  const lottieData =
    animate && lottieUrl && brokenLottieUrl !== lottieUrl && lottieQuery.data ? lottieQuery.data : null;

  const baseLargePng = baseQuery.data?.largePng ?? null;
  const basePng = baseQuery.data?.png ?? null;
  const advApng = advQuery.data?.apng ?? null;
  const fallbackCandidates = shouldPlay ? [baseLargePng, advApng, basePng] : [baseLargePng, basePng, advApng];
  const fallbackSrc =
    fallbackCandidates.find((candidate): candidate is string => Boolean(candidate) && !isBroken(candidate)) ?? null;

  const loading =
    !lottieData &&
    !fallbackSrc &&
    (detailPending ||
      (Boolean(detail?.baseUrl) && baseQuery.isPending) ||
      (shouldPlay &&
        ((Boolean(detail?.advUrl) && advQuery.isPending) || (lottieUrl !== null && lottieQuery.isPending))));

  const box = superFaceBox(baseQuery.data?.width ?? 0, baseQuery.data?.height ?? 0);
  const boxStyle = { width: box.width, aspectRatio: `${box.width} / ${box.height}` };

  const faceAttrs = { [faceIdAttr]: faceId, [faceSummaryAttr]: resolvedSummary };
  const faceParts = [{ type: 'face' as const, faceId, summary: resolvedSummary }];

  const copySummary = () => {
    if (!resolvedSummary) return;
    copyParts(faceParts).catch(() => toast.danger('复制失败'));
  };

  const onCopy = (event: ClipboardEvent<HTMLDivElement>) => {
    if (!resolvedSummary || !event.clipboardData) return;
    if (writePartsToDataTransfer(event.clipboardData, faceParts)) {
      event.preventDefault();
    }
  };

  let body: React.ReactNode;
  if (lottieData) {
    body = (
      <LottieAnimation
        data={lottieData}
        label={resolvedSummary}
        playing={shouldPlay}
        replay={replay}
        onError={() => setBrokenLottieUrl(lottieUrl)}
      />
    );
  } else if (fallbackSrc) {
    body = (
      <img
        src={fallbackSrc}
        alt={resolvedSummary}
        title={resolvedSummary}
        draggable={false}
        decoding="async"
        onError={() => markBroken(fallbackSrc)}
        className="size-full object-contain"
      />
    );
  } else if (loading) {
    body = <span className="block size-full rounded-2xl bg-current/10" role="img" aria-label={resolvedSummary} />;
  } else {
    body = null;
  }

  if (!standalone) {
    if (!body) {
      return (
        <span ref={animate ? viewportRef : undefined} {...faceAttrs}>
          {resolvedSummary}
        </span>
      );
    }
    return (
      <div
        ref={animate ? viewportRef : undefined}
        {...faceAttrs}
        onClick={() => lottieData && setReplay((count) => count + 1)}
        className={`my-1 max-w-full select-none ${className}`}
        style={boxStyle}
      >
        {body}
      </div>
    );
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || !isCopyShortcut(event)) return;
    event.preventDefault();
    event.stopPropagation();
    copySummary();
  };

  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.focus();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };

  const menu = (
    <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
      <Dropdown.Menu
        aria-label="表情操作"
        autoFocus="first"
        className="gap-0.5"
        disabledKeys={resolvedSummary ? undefined : ['copy']}
        onAction={(key) => {
          setMenuAt(undefined);
          if (key === 'copy') copySummary();
          if (key === 'reply') onReply?.();
          if (key === 'plus-one') onPlusOne?.();
          if (key === 'forward') onForward?.();
          if (key === 'select') onSelect?.();
          if (key === 'retry') onRetry?.();
          if (key === 'recall') onRecall?.();
          if (key === 'delete') onDelete?.();
        }}
      >
        <ContextMenuItem id="copy" icon={<Copy className="size-3.5" />} label="复制" />
        {onReply && <ContextMenuItem id="reply" icon={<Quote className="size-3.5" />} label="引用" />}
        {onPlusOne && <ContextMenuItem id="plus-one" icon={<MessageCirclePlus className="size-3.5" />} label="+1" />}
        {onForward && <ContextMenuItem id="forward" icon={<Forward className="size-3.5" />} label="转发" />}
        {onSelect && <ContextMenuItem id="select" icon={<ListChecks className="size-3.5" />} label="多选" />}
        {onRetry && <ContextMenuItem id="retry" icon={<RotateCw className="size-3.5" />} label="重新发送" />}
        {(onRecall || onDelete) && <Separator />}
        {onRecall && (
          <ContextMenuItem id="recall" variant="danger" icon={<Undo2 className="size-3.5" />} label="撤回" />
        )}
        {onDelete && (
          <ContextMenuItem id="delete" variant="danger" icon={<Trash2 className="size-3.5" />} label="删除" />
        )}
      </Dropdown.Menu>
    </ContextMenu>
  );

  if (!body) {
    return (
      <>
        <div
          ref={animate ? viewportRef : undefined}
          {...faceAttrs}
          tabIndex={0}
          onCopy={onCopy}
          onKeyDown={onKeyDown}
          onContextMenu={onContextMenu}
          className={`selectable rounded-2xl bg-bubble-in px-3.5 py-2 text-bubble-in-foreground text-sm leading-relaxed shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-focus ${
            menuAt ? 'ring-2 ring-focus' : ''
          } ${className}`}
        >
          {resolvedSummary}
        </div>
        {menu}
      </>
    );
  }

  return (
    <>
      <div
        ref={animate ? viewportRef : undefined}
        {...faceAttrs}
        tabIndex={0}
        onClick={(event) => {
          event.currentTarget.focus();
          if (lottieData) setReplay((count) => count + 1);
        }}
        onCopy={onCopy}
        onKeyDown={onKeyDown}
        onContextMenu={onContextMenu}
        className={`max-w-full select-none rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-focus ${
          menuAt ? 'ring-2 ring-focus' : ''
        } ${className}`}
        style={boxStyle}
      >
        {body}
      </div>
      {menu}
    </>
  );
}

export interface FaceViewProps {
  faceId: number;
  summary: string;
  /** Super face flag from the protocol (`serviceType = 37`). */
  isLarge?: boolean;
  /** `animated` renders APNG (or Lottie for super faces) with PNG preview while loading; `preview` only loads the static PNG. */
  mode?: 'animated' | 'preview';
  size?: InlineFaceSize;
}

/**
 * Renders a QQ system face. Normal faces in message bubbles load the lightweight static PNG preview first and
 * upgrade to APNG once cached; when scrolled out of view or when the window loses focus, they fall back to the
 * static PNG to stop APNG frame decoding. Compact previews and reduced-motion mode stay on the static PNG.
 */
export function FaceView({ faceId, summary, isLarge = false, mode = 'animated', size = 'md' }: FaceViewProps) {
  if (isLarge && mode === 'animated') {
    return <SuperFaceView segment={{ type: 'face', faceId, summary, isLarge: true }} />;
  }
  return <NormalFaceView faceId={faceId} summary={summary} mode={mode} size={size} />;
}

function NormalFaceView({
  faceId,
  summary,
  mode,
  size,
}: {
  faceId: number;
  summary: string;
  mode: 'animated' | 'preview';
  size: InlineFaceSize;
}) {
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const animate = mode === 'animated' && !reducedMotion;
  const windowActive = useWindowActive(animate);
  const [inViewport, viewportRef] = useInViewport(animate);
  const shouldPlay = animate && windowActive && inViewport;

  const { detail, isPending: detailPending } = useFaceDetail(faceId);
  const resolvedSummary = detail && (!summary || summary === '[表情]') ? faceSummary(detail) : summary;
  const baseQuery = useQuery(
    shell.media.faceBase.queryOptions(faceBaseInput(detail), { enabled: Boolean(detail?.baseUrl) }),
  );
  const advQuery = useQuery(
    shell.media.faceAdv.queryOptions(faceAdvInput(detail), { enabled: shouldPlay && Boolean(detail?.advUrl) }),
  );

  const [brokenSrcs, setBrokenSrcs] = useState<readonly string[]>([]);
  const isBroken = (src: string | null | undefined): src is string =>
    typeof src === 'string' && brokenSrcs.includes(src);
  const markBroken = (src: string) => {
    setBrokenSrcs((previous) => (previous.includes(src) ? previous : [...previous, src]));
  };

  const basePng = baseQuery.data?.png ?? null;
  const baseLargePng = baseQuery.data?.largePng ?? null;
  const advApng = advQuery.data?.apng ?? null;

  // Swap APNG back to static PNG whenever offscreen or unfocused to halt Chromium's animated image repainting.
  const candidates = shouldPlay ? [advApng, basePng, baseLargePng] : [basePng, baseLargePng, advApng];
  const src = candidates.find((candidate): candidate is string => Boolean(candidate) && !isBroken(candidate)) ?? null;
  const loading =
    !src &&
    (detailPending ||
      (Boolean(detail?.baseUrl) && baseQuery.isPending) ||
      (shouldPlay && Boolean(detail?.advUrl) && advQuery.isPending));

  const boxClass = inlineSizeClass[size];
  const ref = animate ? viewportRef : undefined;
  const faceAttrs = { [faceIdAttr]: faceId, [faceSummaryAttr]: resolvedSummary };
  if (loading) {
    return (
      <span
        ref={ref}
        {...faceAttrs}
        className={`${boxClass} rounded-full bg-current/10`}
        role="img"
        aria-label={resolvedSummary}
      />
    );
  }
  if (!src) {
    return (
      <span ref={ref} {...faceAttrs}>
        {resolvedSummary}
      </span>
    );
  }
  return (
    <img
      ref={ref}
      {...faceAttrs}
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

/** One-line summary of message segments with inline static PNG previews for system faces. */
export function InlineSummary({
  segments,
  fallback = '[消息]',
  pangu = false,
}: {
  segments: readonly Segment[];
  fallback?: string;
  pangu?: boolean;
}) {
  const shown = visibleSegments(segments);
  const formatted = pangu
    ? shown.map((segment) => (segment.type === 'text' ? { ...segment, text: formatPanguText(segment.text) } : segment))
    : shown;
  const plain = summarize(formatted);
  if (!plain) return <>{fallback}</>;
  if (!formatted.some((segment) => segment.type === 'face')) return <>{plain}</>;

  return (
    <>
      {formatted.map((segment, index) => {
        if (segment.type === 'reply') return null;
        if (segment.type === 'face') {
          return (
            <FaceView
              // biome-ignore lint/suspicious/noArrayIndexKey: segments do not reorder within a message
              key={index}
              faceId={segment.faceId}
              summary={segment.summary}
              mode="preview"
              size="sm"
            />
          );
        }
        const text = summarize([segment]);
        if (!text) return null;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: segments do not reorder within a message
          <Fragment key={index}>{text}</Fragment>
        );
      })}
    </>
  );
}
