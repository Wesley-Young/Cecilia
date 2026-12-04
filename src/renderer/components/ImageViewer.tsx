import { Button, Dropdown, Modal, Spinner, toast } from '@heroui/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Copy, ImageOff, X } from 'lucide-react';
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

/** Collects every picture segment across messages in display order, matching the ids passed to `PictureView`. */
export function collectPictures<T>(
  messages: readonly T[],
  getKey: (message: T, index: number) => string | number,
  getSegments: (message: T) => readonly Segment[],
): GalleryItem[] {
  const items: GalleryItem[] = [];
  for (const [messageIndex, message] of messages.entries()) {
    const messageKey = getKey(message, messageIndex);
    for (const [segmentIndex, segment] of getSegments(message).entries()) {
      if (isPicture(segment)) {
        items.push({ id: pictureItemId(messageKey, segmentIndex), segment });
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
  onPress,
}: {
  side: 'left' | 'right';
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  const isLeft = side === 'left';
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
      className={`group absolute inset-y-14 z-10 flex w-16 select-none items-center outline-none sm:w-20 md:w-24 ${
        isLeft ? 'left-0 justify-start pl-3 sm:pl-4' : 'right-0 justify-end pr-3 sm:pr-4'
      } ${disabled ? 'cursor-default' : 'cursor-pointer'}`}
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

/** The picture, fitted in the window; drag to move it, wheel or pinch to zoom around the pointer. */
function Stage({ item, index, total, prevItem, nextItem, onPrev, onNext, onClose }: StageProps) {
  const stage = useRef<HTMLDivElement>(null);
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

  const [loaded, setLoaded] = useState<string>();
  const [broken, setBroken] = useState<string>();
  const [menuState, setMenuState] = useState<{ id: string; at: MenuPosition }>();
  const failed = queryFailed || (src !== undefined && broken === src);
  const ready = src !== undefined && loaded === src && !failed;
  const menuAt = ready && menuState?.id === item.id ? menuState.at : undefined;

  const closeMenu = useCallback(() => {
    setMenuState(undefined);
    // Keep focus inside the viewer dialog after the portal menu unmounts so Esc still closes the viewer.
    queueMicrotask(() => stage.current?.focus());
  }, []);

  const copyPicture = useCallback(() => {
    if (!src) return;
    const subType = item.segment.type === 'image' ? (item.segment.subType ?? 'normal') : 'sticker';
    const fileId = item.segment.type === 'image' ? item.segment.fileId : undefined;
    const html = partsToHtml([{ type: 'image', ...(fileId ? { fileId } : {}), src, summary: alt, subType }]);
    copy.mutate({ src, html }, { onError: (error) => toast.danger(errorMessage(error)) });
  }, [copy, src, item.segment, alt]);

  // Already-cached images are complete before paint; mark them ready synchronously to avoid a spinner flash.
  useLayoutEffect(() => {
    const element = imageRef.current;
    if (src && element?.complete && element.naturalWidth > 0) {
      setLoaded(src);
    }
  }, [src]);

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
  const [dragState, setDragState] = useState<{
    id: string;
    pointerX: number;
    pointerY: number;
    x: number;
    y: number;
  }>();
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
      event.preventDefault();
      if (!ready || menuAt) return;
      // Trackpad pinches arrive as wheel events with ctrlKey set; line-based deltas come from some mice.
      const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaY;
      zoom(Math.exp(-delta * (event.ctrlKey ? pinchSpeed : wheelSpeed)), event.clientX, event.clientY);
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [menuAt, ready, zoom]);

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
    setDragState({ id: item.id, pointerX: event.clientX, pointerY: event.clientY, x: view.x, y: view.y });
  };
  const onPointerMove = (event: PointerEvent<HTMLImageElement>) => {
    if (!drag) return;
    setView((current) => ({
      ...current,
      x: drag.x + event.clientX - drag.pointerX,
      y: drag.y + event.clientY - drag.pointerY,
    }));
  };
  const onPointerUp = () => setDragState(undefined);

  return (
    // Clicking the dimmed area around the picture closes the viewer; Esc does too.
    <div
      ref={stage}
      tabIndex={-1}
      className="relative flex size-full items-center justify-center overflow-hidden outline-none"
      onClick={(event) => event.target === event.currentTarget && !menuAt && onClose()}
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
        <>
          {!ready && <Spinner color="current" className="pointer-events-none absolute text-viewer-foreground" />}
          {src && (
            <img
              ref={imageRef}
              key={src}
              src={src}
              alt={alt}
              draggable={false}
              onLoad={() => setLoaded(src)}
              onError={() => setBroken(src)}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onContextMenu={onContextMenu}
              // Double-click returns to the fitted view, or zooms in from it.
              onDoubleClick={(event) =>
                ready && (view === fitted ? zoom(2, event.clientX, event.clientY) : setView(fitted))
              }
              className={`max-h-[90%] max-w-[90%] touch-none select-none ${ready ? '' : 'opacity-0'} ${
                drag ? 'cursor-grabbing' : 'cursor-grab'
              }`}
              style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
            />
          )}
        </>
      )}
      {total > 1 && (
        <>
          <span
            aria-live="polite"
            className="pointer-events-none absolute top-3 left-1/2 z-20 flex h-8 -translate-x-1/2 select-none items-center rounded-full bg-viewer/70 px-3 text-viewer-foreground/85 text-xs tabular-nums ring-1 ring-viewer-foreground/15"
          >
            {index + 1} / {total}
          </span>
          <NavZone side="left" label="上一张" disabled={!prevItem} onPress={onPrev} />
          <NavZone side="right" label="下一张" disabled={!nextItem} onPress={onNext} />
        </>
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
