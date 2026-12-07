import { Button, Dropdown, Modal, Spinner, toast } from '@heroui/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Copy, FoldVertical, ImageOff, UnfoldVertical, X } from 'lucide-react';
import {
  createContext,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import type { Segment } from '#core/model/segment.ts';
import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { partsToHtml } from '@/lib/clipboard';
import { extractMarkdownImages, markdownImageItemId } from '@/lib/markdown';
import { core, errorMessage, shell } from '@/lib/rpc';

export type PictureSegment = Extract<Segment, { type: 'image' | 'market-face' }>;

/** Any picture the viewer can display: a message segment or a direct image URL (e.g. an announcement attachment). */
export type ViewerImage = PictureSegment | { type: 'url'; url: string; summary: string };

export const isPicture = (segment: Segment): segment is PictureSegment =>
  segment.type === 'image' || segment.type === 'market-face';

/** Image URLs expire; one this old is fetched again the next time it is shown. */
export const imageUrlLifetime = 30 * 60 * 1000;

export interface GalleryItem {
  /** Stable identifier within the current chat or forwarded-message context. */
  id: string;
  segment: ViewerImage;
}

/** Builds the stable gallery id for a picture at `segmentIndex` inside a message identified by `messageKey`. */
export const pictureItemId = (messageKey: string | number, segmentIndex: number) => `${messageKey}:${segmentIndex}`;

/** Collects every picture segment and Markdown image across messages in display order. */
export function collectPictures<T>(
  messages: readonly T[],
  getKey: (message: T, index: number) => string | number,
  getSegments: (message: T) => readonly Segment[],
): GalleryItem[] {
  const items: GalleryItem[] = [];
  for (const [messageIndex, message] of messages.entries()) {
    const messageKey = getKey(message, messageIndex);
    for (const [segmentIndex, segment] of getSegments(message).entries()) {
      const baseId = pictureItemId(messageKey, segmentIndex);
      if (isPicture(segment)) {
        items.push({ id: baseId, segment });
        continue;
      }
      if (segment.type === 'markdown') {
        for (const [imageIndex, image] of extractMarkdownImages(segment.content).entries()) {
          items.push({
            id: markdownImageItemId(baseId, imageIndex),
            segment: { type: 'url', url: image.url, summary: image.alt },
          });
        }
      }
    }
  }
  return items;
}

/** Scale is relative to the picture fitted in the window. */
const minScale = 0.25;
const maxScale = 20;
/** How much one pixel of wheel movement zooms; a pinch reports far smaller deltas than a wheel. */
const wheelSpeed = 0.0015;
const pinchSpeed = 0.01;
/** Height-to-width ratio at or above which a picture opens in scrollable long-image mode. */
const longImageAspect = 2.5;
/** Minimum natural height so tiny vertical graphics stay in normal fitted mode. */
const longImageMinHeight = 600;
/** Target reading width in long-image mode, capped by the picture's natural width and the window. */
const longImageWidth = 640;

const ViewerContext = createContext<((item: GalleryItem) => void) | undefined>(undefined);

/** Opens a picture in the viewer; undefined outside a provider, where pictures do not open. */
export const useImageViewer = () => useContext(ViewerContext);

interface OpenState {
  id: string;
  /** Snapshot of the opened or navigated item, so a message recalled while open does not blank the viewer. */
  fallback: GalleryItem;
}

/**
 * Hosts the viewer above a list whose rows come and go: a picture that scrolls out of the list while it is open
 * does not close it. `items` defines the navigable gallery for this context without loading additional messages.
 */
export function ImageViewerProvider({ items, children }: { items: readonly GalleryItem[]; children: ReactNode }) {
  const [shown, setShown] = useState<OpenState>();
  const open = useCallback((item: GalleryItem) => setShown({ id: item.id, fallback: item }), []);
  const close = useCallback(() => setShown(undefined), []);

  const index = shown ? items.findIndex((item) => item.id === shown.id) : -1;
  const current = shown ? (index >= 0 ? items[index] : shown.fallback) : undefined;
  const total = index >= 0 ? items.length : 1;
  const prevItem = index > 0 ? items[index - 1] : undefined;
  const nextItem = index >= 0 && index < items.length - 1 ? items[index + 1] : undefined;

  const goPrev = useCallback(() => {
    if (prevItem) setShown({ id: prevItem.id, fallback: prevItem });
  }, [prevItem]);
  const goNext = useCallback(() => {
    if (nextItem) setShown({ id: nextItem.id, fallback: nextItem });
  }, [nextItem]);

  return (
    <ViewerContext value={open}>
      {children}
      <Modal.Backdrop
        isOpen={current !== undefined}
        onOpenChange={(isOpen) => !isOpen && close()}
        className="app-no-drag bg-viewer"
      >
        <Modal.Container size="full">
          <Modal.Dialog
            aria-label="图片预览"
            className="size-full max-w-none rounded-none bg-transparent p-0 shadow-none"
          >
            {current && (
              <Stage
                item={current}
                index={Math.max(index, 0)}
                total={total}
                prevItem={prevItem}
                nextItem={nextItem}
                onPrev={goPrev}
                onNext={goNext}
                onClose={close}
              />
            )}
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </ViewerContext>
  );
}

interface View {
  scale: number;
  /** Offset of the picture's center from the window's center. */
  x: number;
  y: number;
}

const fitted: View = { scale: 1, x: 0, y: 0 };

function NavZone({
  side,
  label,
  disabled,
  insetRight,
  onPress,
}: {
  side: 'left' | 'right';
  label: string;
  disabled: boolean;
  /** Leaves the scrollbar strip along the right edge unobstructed in long-image mode. */
  insetRight?: boolean;
  onPress: () => void;
}) {
  const isLeft = side === 'left';
  const position = isLeft
    ? 'left-0 w-16 justify-start pl-3 sm:w-20 sm:pl-4 md:w-24'
    : insetRight
      ? 'right-3 w-12 justify-end sm:right-4 sm:w-16 md:w-20'
      : 'right-0 w-16 justify-end pr-3 sm:w-20 sm:pr-4 md:w-24';
  return (
    <button
      type="button"
      aria-label={label}
      aria-disabled={disabled}
      onClick={(event) => {
        // Keep clicks on the disabled end from reaching the stage backdrop and closing the viewer.
        event.stopPropagation();
        if (!disabled) onPress();
      }}
      className={`group absolute inset-y-14 z-10 flex select-none items-center outline-none ${position} ${
        disabled ? 'cursor-default' : 'cursor-pointer'
      }`}
    >
      <span
        className={`flex size-10 items-center justify-center rounded-full bg-viewer/70 text-viewer-foreground/85 ring-1 ring-viewer-foreground/15 transition ${
          disabled
            ? 'opacity-25'
            : 'group-hover:scale-105 group-hover:bg-viewer/90 group-hover:text-viewer-foreground group-hover:ring-viewer-foreground/35 group-active:scale-95 group-focus-visible:ring-2 group-focus-visible:ring-focus'
        }`}
      >
        {isLeft ? <ChevronLeft className="size-5" /> : <ChevronRight className="size-5" />}
      </span>
    </button>
  );
}

interface StageProps {
  item: GalleryItem;
  index: number;
  total: number;
  prevItem: GalleryItem | undefined;
  nextItem: GalleryItem | undefined;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}

interface LoadedImage {
  src: string;
  width: number;
  height: number;
}

type DragState =
  | { id: string; mode: 'pan'; pointerX: number; pointerY: number; x: number; y: number }
  | { id: string; mode: 'scroll'; pointerY: number; scrollTop: number };

/** The picture, fitted in the window (or fixed-width scrollable for long images); drag to pan/scroll, wheel to zoom. */
function Stage({ item, index, total, prevItem, nextItem, onPrev, onNext, onClose }: StageProps) {
  const stage = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const queryClient = useQueryClient();
  const copy = useMutation(shell.clipboard.copyImage.mutationOptions());

  const imageQuery = useQuery({
    ...core.media.imageUrl.queryOptions(
      { fileId: item.segment.type === 'image' ? item.segment.fileId : '' },
      { staleTime: imageUrlLifetime },
    ),
    enabled: item.segment.type === 'image',
  });
  const src = item.segment.type === 'image' ? imageQuery.data : item.segment.url;
  const alt = item.segment.summary;
  const queryFailed = item.segment.type === 'image' && imageQuery.isError;

  const [loaded, setLoaded] = useState<LoadedImage>();
  const [broken, setBroken] = useState<string>();
  const [menuState, setMenuState] = useState<{ id: string; at: MenuPosition }>();
  // Keyed by item id so navigating to another long image automatically enters long-image mode again.
  const [exitedLongId, setExitedLongId] = useState<string>();
  const failed = queryFailed || (src !== undefined && broken === src);
  const ready = src !== undefined && loaded?.src === src && !failed;
  const naturalSize = ready && loaded.width > 0 && loaded.height > 0 ? loaded : undefined;
  const isLongImage =
    naturalSize !== undefined &&
    naturalSize.height >= longImageMinHeight &&
    naturalSize.height / naturalSize.width >= longImageAspect;
  const longMode = isLongImage && exitedLongId !== item.id;
  const longDisplayWidth = naturalSize ? Math.min(naturalSize.width, longImageWidth) : longImageWidth;
  const menuAt = ready && menuState?.id === item.id ? menuState.at : undefined;

  const focusViewer = useCallback(() => {
    (scroller.current ?? stage.current)?.focus({ preventScroll: true });
  }, []);

  const closeMenu = useCallback(() => {
    setMenuState(undefined);
    // Keep focus inside the viewer dialog after the portal menu unmounts so Esc and scroll keys still work.
    queueMicrotask(focusViewer);
  }, [focusViewer]);

  const copyPicture = useCallback(() => {
    if (!src) return;
    const subType =
      item.segment.type === 'market-face'
        ? 'sticker'
        : item.segment.type === 'image'
          ? (item.segment.subType ?? 'normal')
          : 'normal';
    const fileId = item.segment.type === 'image' ? item.segment.fileId : undefined;
    const html = partsToHtml([{ type: 'image', ...(fileId ? { fileId } : {}), src, summary: alt, subType }]);
    copy.mutate({ src, html }, { onError: (error) => toast.danger(errorMessage(error)) });
  }, [copy, src, item.segment, alt]);

  // Already-cached images are complete before paint; mark them ready synchronously to avoid a spinner flash.
  useLayoutEffect(() => {
    const element = imageRef.current;
    if (src && element?.complete && element.naturalWidth > 0) {
      setLoaded({ src, width: element.naturalWidth, height: element.naturalHeight });
    }
  }, [src]);

  const longSessionKey = longMode ? item.id : undefined;

  // Always start at the top when opening or switching to a picture in long-image mode.
  useLayoutEffect(() => {
    if (longSessionKey && scroller.current) {
      scroller.current.scrollTop = 0;
    }
  }, [longSessionKey]);

  // Focus the scroll container when entering long-image mode so ArrowUp/ArrowDown/PageUp/PageDown/Space work immediately.
  useEffect(() => {
    if (longSessionKey && !menuAt) {
      focusViewer();
    }
  }, [focusViewer, longSessionKey, menuAt]);

  // Warm only the immediately adjacent URLs already in this context so stepping left/right feels instant.
  useEffect(() => {
    for (const neighbor of [prevItem, nextItem]) {
      if (neighbor?.segment.type === 'image') {
        void queryClient.prefetchQuery(
          core.media.imageUrl.queryOptions({ fileId: neighbor.segment.fileId }, { staleTime: imageUrlLifetime }),
        );
      }
    }
  }, [queryClient, prevItem, nextItem]);

  // Key zoom/pan and drag by item id so navigating resets to the fitted view on the very first render.
  const [viewState, setViewState] = useState<{ id: string; view: View }>({ id: item.id, view: fitted });
  const [dragState, setDragState] = useState<DragState>();
  const view = viewState.id === item.id ? viewState.view : fitted;
  const drag = dragState?.id === item.id ? dragState : undefined;

  const setView = useCallback(
    (next: View | ((current: View) => View)) => {
      setViewState((previous) => {
        const current = previous.id === item.id ? previous.view : fitted;
        return { id: item.id, view: typeof next === 'function' ? next(current) : next };
      });
    },
    [item.id],
  );

  const toggleLongMode = useCallback(() => {
    setDragState(undefined);
    setView(fitted);
    setExitedLongId((current) => (current === item.id ? undefined : item.id));
    queueMicrotask(focusViewer);
  }, [focusViewer, item.id, setView]);

  /** Scales by `factor`, keeping the point under the pointer in place. */
  const zoom = useCallback(
    (factor: number, clientX: number, clientY: number) => {
      const rect = stage.current?.getBoundingClientRect();
      if (!rect) return;
      const px = clientX - rect.left - rect.width / 2;
      const py = clientY - rect.top - rect.height / 2;
      setView((current) => {
        const scale = Math.min(Math.max(current.scale * factor, minScale), maxScale);
        const ratio = scale / current.scale;
        return { scale, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio };
      });
    },
    [setView],
  );

  // React's wheel listener is passive, so it cannot keep the page (or Chromium's own pinch zoom) from reacting.
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (longMode) {
        if (event.ctrlKey || menuAt) {
          event.preventDefault();
          return;
        }
        // Forward wheel scrolling over the side navigation overlays to the scroll container.
        if (scroller.current && event.target instanceof Node && !scroller.current.contains(event.target)) {
          event.preventDefault();
          const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaY;
          scroller.current.scrollTop += delta;
        }
        return;
      }
      event.preventDefault();
      if (!ready || menuAt) return;
      // Trackpad pinches arrive as wheel events with ctrlKey set; line-based deltas come from some mice.
      const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaY;
      zoom(Math.exp(-delta * (event.ctrlKey ? pinchSpeed : wheelSpeed)), event.clientX, event.clientY);
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [longMode, menuAt, ready, zoom]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (menuAt || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        onPrev();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        onNext();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuAt, onPrev, onNext]);

  const onContextMenu = (event: MouseEvent<HTMLImageElement>) => {
    if (!ready) return;
    event.preventDefault();
    event.stopPropagation();
    setMenuState({ id: item.id, at: { x: event.clientX, y: event.clientY } });
  };

  const onPointerDown = (event: PointerEvent<HTMLImageElement>) => {
    if (event.button !== 0 || !ready) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (longMode) {
      setDragState({
        id: item.id,
        mode: 'scroll',
        pointerY: event.clientY,
        scrollTop: scroller.current?.scrollTop ?? 0,
      });
      return;
    }
    setDragState({ id: item.id, mode: 'pan', pointerX: event.clientX, pointerY: event.clientY, x: view.x, y: view.y });
  };
  const onPointerMove = (event: PointerEvent<HTMLImageElement>) => {
    if (!drag) return;
    if (drag.mode === 'scroll') {
      if (scroller.current) scroller.current.scrollTop = drag.scrollTop - (event.clientY - drag.pointerY);
      return;
    }
    setView((current) => ({
      ...current,
      x: drag.x + event.clientX - drag.pointerX,
      y: drag.y + event.clientY - drag.pointerY,
    }));
  };
  const onPointerUp = () => setDragState(undefined);

  return (
    // Clicking the dimmed area around the picture closes the viewer; Esc does too.
    <div ref={stage} className="relative size-full overflow-hidden outline-none">
      <div
        ref={scroller}
        tabIndex={-1}
        onClick={(event) => !longMode && event.target === event.currentTarget && !menuAt && onClose()}
        className={
          longMode
            ? 'size-full overflow-y-auto overflow-x-hidden outline-none scheme-dark'
            : 'flex size-full items-center justify-center overflow-hidden outline-none'
        }
      >
        {failed ? (
          <div className="flex flex-col items-center gap-3 px-6 text-center text-viewer-foreground/80">
            <ImageOff className="size-8 opacity-75" aria-hidden="true" />
            <p className="text-sm">{queryFailed ? errorMessage(imageQuery.error) : '图片加载失败'}</p>
            {item.segment.type === 'image' && (
              <Button
                variant="secondary"
                size="sm"
                onPress={() => {
                  setBroken(undefined);
                  void imageQuery.refetch();
                }}
              >
                重试
              </Button>
            )}
          </div>
        ) : (
          <div
            onClick={(event) => event.target === event.currentTarget && !menuAt && onClose()}
            className={
              longMode
                ? `flex min-h-full w-full flex-col items-center py-16 ${
                    total > 1 ? 'px-16 sm:px-20 md:px-24' : 'px-8 sm:px-14'
                  }`
                : 'flex size-full items-center justify-center'
            }
          >
            {!ready && <Spinner color="current" className="pointer-events-none absolute text-viewer-foreground" />}
            {src && (
              <img
                ref={imageRef}
                key={src}
                src={src}
                alt={alt}
                draggable={false}
                referrerPolicy="no-referrer"
                onLoad={(event) =>
                  setLoaded({
                    src,
                    width: event.currentTarget.naturalWidth,
                    height: event.currentTarget.naturalHeight,
                  })
                }
                onError={() => setBroken(src)}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onContextMenu={onContextMenu}
                // Double-click returns to the fitted view, or zooms in from it (disabled in long-image mode).
                onDoubleClick={(event) =>
                  ready && !longMode && (view === fitted ? zoom(2, event.clientX, event.clientY) : setView(fitted))
                }
                className={`${
                  longMode ? 'my-auto block h-auto max-w-full shrink-0' : 'max-h-[90%] max-w-[90%] touch-none'
                } select-none ${ready ? '' : 'opacity-0'} ${drag ? 'cursor-grabbing' : 'cursor-grab'}`}
                style={
                  longMode
                    ? { width: longDisplayWidth }
                    : { transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }
                }
              />
            )}
          </div>
        )}
      </div>
      {total > 1 && (
        <>
          <span
            aria-live="polite"
            className="pointer-events-none absolute top-3 left-1/2 z-20 flex h-8 -translate-x-1/2 select-none items-center rounded-full bg-viewer/70 px-3 text-viewer-foreground/85 text-xs tabular-nums ring-1 ring-viewer-foreground/15"
          >
            {index + 1} / {total}
          </span>
          <NavZone side="left" label="上一张" disabled={!prevItem} onPress={onPrev} />
          <NavZone side="right" label="下一张" disabled={!nextItem} insetRight={longMode} onPress={onNext} />
        </>
      )}
      {isLongImage && (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            toggleLongMode();
          }}
          className="absolute bottom-4 left-1/2 z-20 flex h-8 -translate-x-1/2 cursor-pointer select-none items-center gap-1.5 rounded-full bg-viewer/75 px-3 text-viewer-foreground/90 text-xs ring-1 ring-viewer-foreground/15 backdrop-blur-sm transition hover:bg-viewer/90 hover:text-viewer-foreground hover:ring-viewer-foreground/35 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          {longMode ? (
            <>
              <FoldVertical className="size-3.5" aria-hidden="true" />
              退出长图模式
            </>
          ) : (
            <>
              <UnfoldVertical className="size-3.5" aria-hidden="true" />
              长图模式
            </>
          )}
        </button>
      )}
      <Button
        variant="ghost"
        size="sm"
        isIconOnly
        aria-label="关闭"
        onPress={onClose}
        className="absolute top-3 right-3 z-20 text-viewer-foreground hover:bg-viewer-foreground/15"
      >
        <X className="size-5" />
      </Button>
      <ContextMenu at={menuAt} onClose={closeMenu}>
        <Dropdown.Menu
          aria-label="图片操作"
          autoFocus="first"
          className="gap-0.5"
          onAction={(key) => {
            closeMenu();
            if (key === 'copy') copyPicture();
          }}
        >
          <ContextMenuItem id="copy" icon={<Copy className="size-3.5" />} label="复制" />
        </Dropdown.Menu>
      </ContextMenu>
    </div>
  );
}
