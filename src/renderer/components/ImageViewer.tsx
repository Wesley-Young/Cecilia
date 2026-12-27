import { chordOf } from '@acidify/cecilia-core/model/keybinding';
import { extractMarketFaceEmojiId, type Segment } from '@acidify/cecilia-core/model/segment';
import { Button, Dropdown, Modal, Spinner, toast } from '@heroui/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bookmark, Copy, FoldVertical, Heart, ImageOff, LocateFixed, UnfoldVertical, X } from 'lucide-react';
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

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import {
  ImageProgressRing,
  imageProgressLabel,
  imageProgressPercent,
  useDelayedVisible,
} from '@/components/ImageProgressRing';
import { useAddCustomFace } from '@/components/useAddCustomFace';
import { type CollectImageTarget, useCollectImage } from '@/components/useCollect';
import { copyImage } from '@/lib/clipboard';
import { extractGalleryImages, registerImageViewerOpener } from '@/lib/extensions/registry';
import { customFaceSourceOf } from '@/lib/faces';
import { fileSize } from '@/lib/format';
import { chatImageOptions, retryChatImage, useChatImageProgress } from '@/lib/image-cache';
import { useKeybindings, useKeybindingViewer } from '@/lib/keybindings';
import { core, errorMessage } from '@/lib/rpc';

export type PictureSegment = Extract<Segment, { type: 'image' | 'market-face' }>;

/** Any picture the viewer can display: a message segment or a direct image URL (e.g. an announcement attachment). */
export type ViewerImage = PictureSegment | { type: 'url'; url: string; summary: string };

export const isPicture = (segment: Segment): segment is PictureSegment =>
  segment.type === 'image' || segment.type === 'market-face';

export interface GalleryItem {
  /** Stable identifier within the current chat or forwarded-message context. */
  id: string;
  segment: ViewerImage;
  /** Enclosing message identifier (e.g. local message id or server seq) for jumping back to the source message. */
  messageKey?: string | number | undefined;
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
        items.push({ id: baseId, segment, messageKey });
        continue;
      }
      for (const extracted of extractGalleryImages(segment, baseId)) {
        items.push({
          id: extracted.id,
          segment: extracted.segment,
          messageKey,
        });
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
/** Minimum wait after a boundary fetch settles before another fetch in the same direction can start. */
const boundaryLoadCooldownMs = 600;
/** Longer wait when a fetched page yielded no new images, preventing rapid probing across text-only spans. */
const emptyPageCooldownMs = 1000;
/** Backoff after a failed boundary fetch before retrying. */
const errorLoadCooldownMs = 2500;
/** How long an edge status note (e.g. no images in the fetched page) stays visible in the top pill. */
const boundaryNoticeMs = 2000;

export interface GalleryBoundaryLoader {
  /** Whether more pages exist past this edge. */
  hasMore: boolean;
  /** Whether a page fetch in this direction is currently in flight. */
  isLoading: boolean;
  /** Fetches a single page past this edge; throws on failure. */
  load: () => Promise<void>;
}

export type JumpToMessageAction = () => boolean | Promise<boolean>;

type StepDirection = 'prev' | 'next';

const ViewerContext = createContext<((item: GalleryItem) => void) | undefined>(undefined);

/** Opens a picture in the viewer; undefined outside a provider, where pictures do not open. */
export const useImageViewer = () => useContext(ViewerContext);

interface OpenState {
  isOpen: boolean;
  id: string;
  /** Snapshot of the opened or navigated item, so a message recalled while open does not blank the viewer. */
  fallback: GalleryItem;
  /** Direction of the latest single-step gallery navigation (`-1` prev, `1` next, `0` initial open or fast repeat). */
  step: -1 | 0 | 1;
}

/**
 * Hosts the viewer above a list whose rows come and go: a picture that scrolls out of the list while it is open
 * does not close it. `items` defines the navigable gallery for this context; optional `loadPrev` / `loadNext`
 * loaders fetch at most one adjacent page at a time when keyboard navigation reaches an edge.
 */
export function ImageViewerProvider({
  items,
  loadPrev,
  loadNext,
  resolveJumpToMessage,
  registerGlobal = true,
  children,
}: {
  items: readonly GalleryItem[];
  /** Loads one page of older/earlier items before the start of `items` (left edge). */
  loadPrev?: GalleryBoundaryLoader;
  /** Loads one page of newer/later items after the end of `items` (right edge). */
  loadNext?: GalleryBoundaryLoader;
  /** Returns a jump handler for the current item when it corresponds to a message in the enclosing chat. */
  resolveJumpToMessage?: (item: GalleryItem) => JumpToMessageAction | undefined;
  /** Whether to register as the global image viewer opener for extensions. Defaults to `true`. */
  registerGlobal?: boolean;
  children: ReactNode;
}) {
  const [shown, setShown] = useState<OpenState>();
  const [pendingStep, setPendingStep] = useState<StepDirection>();
  const [loadingSide, setLoadingSide] = useState<StepDirection>();
  const [notice, setNotice] = useState<string>();
  const [jumping, setJumping] = useState(false);

  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const loadingSideRef = useRef<StepDirection>(undefined);
  const pendingStepRef = useRef<StepDirection>(undefined);
  const jumpingRef = useRef(false);
  const jumpSessionRef = useRef(0);
  const cooldownUntilRef = useRef<{ prev: number; next: number }>({ prev: 0, next: 0 });
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const clearNotice = useCallback(() => {
    clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = undefined;
    setNotice(undefined);
  }, []);

  const showNotice = useCallback((text: string) => {
    clearTimeout(noticeTimerRef.current);
    setNotice(text);
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = undefined;
      if (mountedRef.current) setNotice(undefined);
    }, boundaryNoticeMs);
  }, []);

  const clearPendingStep = useCallback(() => {
    pendingStepRef.current = undefined;
    setPendingStep(undefined);
  }, []);

  const open = useCallback(
    (item: GalleryItem) => {
      jumpSessionRef.current += 1;
      jumpingRef.current = false;
      setJumping(false);
      clearPendingStep();
      clearNotice();
      setShown({ isOpen: true, id: item.id, fallback: item, step: 0 });
    },
    [clearNotice, clearPendingStep],
  );
  useEffect(() => (registerGlobal ? registerImageViewerOpener(open) : undefined), [open, registerGlobal]);
  const close = useCallback(() => {
    jumpSessionRef.current += 1;
    jumpingRef.current = false;
    setJumping(false);
    clearPendingStep();
    clearNotice();
    // Keep the last item mounted until the modal exit animation finishes so the image fades out with it.
    setShown((previous) => (previous ? { ...previous, isOpen: false } : undefined));
  }, [clearNotice, clearPendingStep]);

  const isOpen = shown?.isOpen ?? false;
  const index = shown ? items.findIndex((item) => item.id === shown.id) : -1;
  const current = shown ? (index >= 0 ? items[index] : shown.fallback) : undefined;
  const prevItem = index > 0 ? items[index - 1] : undefined;
  const nextItem = index >= 0 && index < items.length - 1 ? items[index + 1] : undefined;

  const prevBoundaryBusy = loadingSide === 'prev' || (loadPrev?.isLoading ?? false);
  const nextBoundaryBusy = loadingSide === 'next' || (loadNext?.isLoading ?? false);

  const triggerLoad = useCallback(
    (direction: StepDirection, { stepWhenLoaded }: { stepWhenLoaded: boolean }) => {
      const loader = direction === 'prev' ? loadPrev : loadNext;
      if (!loader?.hasMore) return;

      // Piggyback on an in-flight request in the same direction instead of firing a duplicate fetch.
      const alreadyLoadingSameSide = (inFlightRef.current && loadingSideRef.current === direction) || loader.isLoading;
      if (alreadyLoadingSameSide) {
        if (stepWhenLoaded) {
          clearNotice();
          pendingStepRef.current = direction;
          setPendingStep(direction);
        }
        return;
      }

      if (inFlightRef.current) return;
      if (Date.now() < cooldownUntilRef.current[direction]) return;

      if (stepWhenLoaded) {
        clearNotice();
        pendingStepRef.current = direction;
        setPendingStep(direction);
      }

      inFlightRef.current = true;
      loadingSideRef.current = direction;
      setLoadingSide(direction);

      void loader
        .load()
        .then(
          () => {
            cooldownUntilRef.current[direction] = Date.now() + boundaryLoadCooldownMs;
          },
          (error: unknown) => {
            cooldownUntilRef.current[direction] = Date.now() + errorLoadCooldownMs;
            if (mountedRef.current && pendingStepRef.current === direction) {
              clearPendingStep();
              toast.danger(errorMessage(error));
            }
          },
        )
        .finally(() => {
          inFlightRef.current = false;
          loadingSideRef.current = undefined;
          if (mountedRef.current) setLoadingSide(undefined);
        });
    },
    [clearNotice, clearPendingStep, loadNext, loadPrev],
  );

  // When a boundary load completes, advance if a new adjacent picture appeared; otherwise stop without looping.
  useEffect(() => {
    if (!isOpen || !pendingStep) return;
    if (index < 0) {
      clearPendingStep();
      return;
    }
    const target = pendingStep === 'prev' ? prevItem : nextItem;
    if (target) {
      const step = pendingStep === 'prev' ? -1 : 1;
      clearPendingStep();
      clearNotice();
      setShown({ isOpen: true, id: target.id, fallback: target, step });
      return;
    }
    const busy = pendingStep === 'prev' ? prevBoundaryBusy : nextBoundaryBusy;
    if (!busy) {
      const direction = pendingStep;
      clearPendingStep();
      cooldownUntilRef.current[direction] = Math.max(
        cooldownUntilRef.current[direction],
        Date.now() + emptyPageCooldownMs,
      );
      const hasMore = direction === 'prev' ? (loadPrev?.hasMore ?? false) : (loadNext?.hasMore ?? false);
      showNotice(hasMore ? '没有更多图片' : '没有更多图片了');
    }
  }, [
    clearNotice,
    clearPendingStep,
    index,
    isOpen,
    loadNext?.hasMore,
    loadPrev?.hasMore,
    nextBoundaryBusy,
    nextItem,
    pendingStep,
    prevBoundaryBusy,
    prevItem,
    showNotice,
  ]);

  const goPrev = useCallback(
    (repeat = false) => {
      if (prevItem) {
        clearPendingStep();
        clearNotice();
        setShown({ isOpen: true, id: prevItem.id, fallback: prevItem, step: repeat ? 0 : -1 });
        if (!repeat && index === 1) {
          triggerLoad('prev', { stepWhenLoaded: false });
        }
        return;
      }
      if (!repeat && index >= 0) {
        triggerLoad('prev', { stepWhenLoaded: true });
      }
    },
    [clearNotice, clearPendingStep, index, prevItem, triggerLoad],
  );

  const goNext = useCallback(
    (repeat = false) => {
      if (nextItem) {
        clearPendingStep();
        clearNotice();
        setShown({ isOpen: true, id: nextItem.id, fallback: nextItem, step: repeat ? 0 : 1 });
        if (!repeat && index === items.length - 2) {
          triggerLoad('next', { stepWhenLoaded: false });
        }
        return;
      }
      if (!repeat && index >= 0) {
        triggerLoad('next', { stepWhenLoaded: true });
      }
    },
    [clearNotice, clearPendingStep, index, items.length, nextItem, triggerLoad],
  );

  const jumpToCurrentMessage = isOpen && current ? resolveJumpToMessage?.(current) : undefined;
  const handleJump = useCallback(() => {
    if (!jumpToCurrentMessage || jumpingRef.current) return;
    const result = jumpToCurrentMessage();
    if (result instanceof Promise) {
      const session = jumpSessionRef.current;
      jumpingRef.current = true;
      setJumping(true);
      void result
        .then(
          (jumped) => {
            if (mountedRef.current && jumpSessionRef.current === session && jumped) {
              close();
            }
          },
          () => {},
        )
        .finally(() => {
          if (jumpSessionRef.current === session) {
            jumpingRef.current = false;
            if (mountedRef.current) setJumping(false);
          }
        });
      return;
    }
    if (result) close();
  }, [close, jumpToCurrentMessage]);

  return (
    <ViewerContext value={open}>
      {children}
      <Modal.Backdrop
        isOpen={isOpen}
        onOpenChange={(open) => !open && close()}
        className={`app-no-drag bg-viewer ${jumping ? 'cursor-wait **:cursor-wait!' : ''}`}
      >
        <Modal.Container size="full" className="viewer-zoom">
          <Modal.Dialog
            aria-label="图片预览"
            className="size-full max-w-none rounded-none bg-transparent p-0 shadow-none"
          >
            {current && (
              <Stage
                item={current}
                prevItem={prevItem}
                nextItem={nextItem}
                step={shown?.step ?? 0}
                loadingMore={pendingStep !== undefined}
                jumping={jumping}
                exiting={!isOpen}
                notice={notice}
                onPrev={goPrev}
                onNext={goNext}
                onJumpToMessage={jumpToCurrentMessage ? handleJump : undefined}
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

interface StageProps {
  item: GalleryItem;
  prevItem: GalleryItem | undefined;
  nextItem: GalleryItem | undefined;
  step: -1 | 0 | 1;
  loadingMore: boolean;
  jumping: boolean;
  exiting: boolean;
  notice: string | undefined;
  onPrev: (repeat?: boolean) => void;
  onNext: (repeat?: boolean) => void;
  onJumpToMessage: (() => void) | undefined;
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
function Stage({
  item,
  prevItem,
  nextItem,
  step,
  loadingMore,
  jumping,
  exiting,
  notice,
  onPrev,
  onNext,
  onJumpToMessage,
  onClose,
}: StageProps) {
  const stage = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const queryClient = useQueryClient();
  const copy = useMutation({ mutationFn: copyImage });
  const loginState = useQuery(core.login.state.queryOptions());
  const online = loginState.data?.kind === 'online';
  const favoriteSource = online ? customFaceSourceOf(item.segment) : undefined;
  const addCustomFace = useAddCustomFace(favoriteSource);
  const collectTarget: CollectImageTarget | undefined = (() => {
    if (!online) return undefined;
    if (item.segment.type === 'image') {
      return {
        type: 'image',
        fileId: item.segment.fileId,
        ...(item.segment.width > 0 ? { width: item.segment.width } : {}),
        ...(item.segment.height > 0 ? { height: item.segment.height } : {}),
      };
    }
    if (item.segment.type === 'market-face') {
      const emojiId = extractMarketFaceEmojiId(item.segment);
      if (emojiId) return { type: 'market-face', emojiId };
    }
    return undefined;
  })();
  const collectImage = useCollectImage(collectTarget);

  const imageFileId = item.segment.type === 'image' ? item.segment.fileId : undefined;
  const imageQuery = useQuery({
    ...chatImageOptions(imageFileId ?? ''),
    enabled: imageFileId !== undefined,
  });
  const progress = useChatImageProgress(imageFileId);
  const progressPercent = imageProgressPercent(progress);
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
  const showLoading = useDelayedVisible(!ready && !failed, 120);
  const naturalSize = ready && loaded.width > 0 && loaded.height > 0 ? loaded : undefined;
  const isLongImage =
    naturalSize !== undefined &&
    naturalSize.height >= longImageMinHeight &&
    naturalSize.height / naturalSize.width >= longImageAspect;
  const longMode = isLongImage && exitedLongId !== item.id;
  const longDisplayWidth = naturalSize ? Math.min(naturalSize.width, longImageWidth) : longImageWidth;
  const hasMenuActions = ready || onJumpToMessage !== undefined;
  const menuAt = !exiting && hasMenuActions && menuState?.id === item.id ? menuState.at : undefined;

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
    copy.mutate(
      { src, ...(fileId ? { fileId } : {}), summary: alt, subType },
      { onError: (error) => toast.danger(errorMessage(error)) },
    );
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

  // Focus the scroll container when entering long-image mode so ArrowUp/ArrowDown/PageUp/PageDown work immediately.
  useEffect(() => {
    if (!exiting && longSessionKey && !menuAt) {
      focusViewer();
    }
  }, [exiting, focusViewer, longSessionKey, menuAt]);

  // Warm only the immediately adjacent pictures already in this context so stepping left/right feels instant.
  useEffect(() => {
    for (const neighbor of [prevItem, nextItem]) {
      if (neighbor?.segment.type === 'image') {
        void queryClient.prefetchQuery(chatImageOptions(neighbor.segment.fileId));
      }
    }
  }, [queryClient, prevItem, nextItem]);

  // Key zoom/pan and drag by item id so navigating resets to the fitted view on the very first render.
  const [viewState, setViewState] = useState<{ id: string; view: View; animated: boolean }>({
    id: item.id,
    view: fitted,
    animated: false,
  });
  const [dragState, setDragState] = useState<DragState>();
  const view = viewState.id === item.id ? viewState.view : fitted;
  const animatedTransform = viewState.id === item.id && viewState.animated;
  const drag = dragState?.id === item.id ? dragState : undefined;

  const setView = useCallback(
    (next: View | ((current: View) => View), animated = false) => {
      setViewState((previous) => {
        const current = previous.id === item.id ? previous.view : fitted;
        return { id: item.id, view: typeof next === 'function' ? next(current) : next, animated };
      });
    },
    [item.id],
  );

  const toggleLongMode = useCallback(() => {
    setDragState(undefined);
    setView(fitted, false);
    setExitedLongId((current) => (current === item.id ? undefined : item.id));
    queueMicrotask(focusViewer);
  }, [focusViewer, item.id, setView]);

  /** Scales by `factor`, keeping the point under the pointer in place. */
  const zoom = useCallback(
    (factor: number, clientX: number, clientY: number, animated = false) => {
      const rect = stage.current?.getBoundingClientRect();
      if (!rect) return;
      const px = clientX - rect.left - rect.width / 2;
      const py = clientY - rect.top - rect.height / 2;
      setView((current) => {
        const scale = Math.min(Math.max(current.scale * factor, minScale), maxScale);
        const ratio = scale / current.scale;
        return { scale, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio };
      }, animated);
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
        // Forward wheel scrolling over floating controls to the scroll container.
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

  const bindings = useKeybindings();
  useKeybindingViewer('image-viewer');
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (exiting || menuAt || jumping || event.isComposing) return;
      const chord = chordOf(event);
      if (!chord) return;
      if (bindings['image.previous'].includes(chord)) {
        event.preventDefault();
        onPrev(event.repeat);
      } else if (bindings['image.next'].includes(chord)) {
        event.preventDefault();
        onNext(event.repeat);
      } else if (
        bindings['image.close'].includes(chord) &&
        !event.repeat &&
        !(event.target instanceof HTMLButtonElement)
      ) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [bindings, exiting, jumping, menuAt, onClose, onNext, onPrev]);

  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    if (exiting || !hasMenuActions || jumping) return;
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

  const lastNoticeRef = useRef<string | undefined>(undefined);
  if (notice) lastNoticeRef.current = notice;
  const showStatusPill = loadingMore || notice !== undefined;
  const stepMotion =
    ready && step > 0
      ? 'motion-safe:animate-slide-in-right'
      : ready && step < 0
        ? 'motion-safe:animate-slide-in-left'
        : '';

  return (
    // Clicking the dimmed area around the picture closes the viewer; Esc and Space do too.
    <div ref={stage} onContextMenu={onContextMenu} className="relative size-full overflow-hidden outline-none">
      <div
        ref={scroller}
        tabIndex={-1}
        onClick={(event) => !longMode && event.target === event.currentTarget && !menuAt && !jumping && onClose()}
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
            {imageFileId && (
              <Button
                variant="secondary"
                size="sm"
                onPress={() => {
                  setBroken(undefined);
                  void retryChatImage(imageFileId);
                }}
              >
                重试
              </Button>
            )}
          </div>
        ) : (
          <div
            onClick={(event) => event.target === event.currentTarget && !menuAt && !jumping && onClose()}
            className={
              longMode
                ? 'flex min-h-full w-full flex-col items-center px-8 py-16 sm:px-14'
                : 'flex size-full items-center justify-center'
            }
          >
            {showLoading && (
              <div
                role="status"
                aria-label={imageProgressLabel(progress)}
                className="pointer-events-none absolute flex flex-col items-center gap-2.5 text-center text-viewer-foreground motion-safe:animate-fade-in"
              >
                <ImageProgressRing progress={progress} complete={Boolean(src?.startsWith('/images/'))} size="lg" />
                {progress?.phase === 'queued' ? (
                  <span className="text-viewer-foreground/75 text-xs">等待下载</span>
                ) : progress && (progress.total > 0 || progress.received > 0) ? (
                  <div className="flex flex-col items-center gap-0.5 tabular-nums">
                    {progressPercent !== undefined && (
                      <span className="font-medium text-sm leading-tight">{progressPercent}%</span>
                    )}
                    <span className="text-viewer-foreground/75 text-xs leading-tight">
                      {progress.total > 0
                        ? `${fileSize(progress.received)} / ${fileSize(progress.total)}`
                        : fileSize(progress.received)}
                    </span>
                  </div>
                ) : null}
              </div>
            )}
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
                // Double-click returns to the fitted view, or zooms in from it (disabled in long-image mode).
                onDoubleClick={(event) =>
                  ready &&
                  !longMode &&
                  (view === fitted ? zoom(2, event.clientX, event.clientY, true) : setView(fitted, true))
                }
                className={`${
                  longMode ? 'my-auto block h-auto max-w-full shrink-0' : 'max-h-[90%] max-w-[90%] touch-none'
                } select-none ${ready ? 'opacity-100' : 'opacity-0'} ${stepMotion} ${
                  animatedTransform && !drag && !longMode
                    ? 'transition-[transform,opacity] duration-240 ease-spring-gentle motion-reduce:transition-none'
                    : 'transition-opacity duration-150'
                } ${drag ? 'cursor-grabbing' : 'cursor-grab'}`}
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
      <span
        aria-live="polite"
        data-hidden={!showStatusPill}
        data-edge="top"
        className="pill-toggle pointer-events-none absolute top-3 left-1/2 z-20 flex h-8 -translate-x-1/2 select-none items-center gap-1.5 rounded-full bg-viewer/70 px-3 text-viewer-foreground/85 text-xs tabular-nums ring-1 ring-viewer-foreground/15"
      >
        {loadingMore ? (
          <>
            <Spinner size="sm" color="current" className="size-3.5" />
            <span>加载中</span>
          </>
        ) : (
          (notice ?? lastNoticeRef.current)
        )}
      </span>
      <button
        type="button"
        inert={!isLongImage}
        data-hidden={!isLongImage}
        data-edge="bottom"
        onClick={(event) => {
          event.stopPropagation();
          toggleLongMode();
        }}
        className="pill-toggle absolute bottom-4 left-1/2 z-20 flex h-8 -translate-x-1/2 cursor-pointer select-none items-center gap-1.5 rounded-full bg-viewer/75 px-3 text-viewer-foreground/90 text-xs ring-1 ring-viewer-foreground/15 backdrop-blur-sm hover:bg-viewer/90 hover:text-viewer-foreground hover:ring-viewer-foreground/35 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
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
          disabledKeys={[
            ...(addCustomFace.isPending ? ['favorite'] : []),
            ...(collectImage.isPending ? ['collect'] : []),
          ]}
          onAction={(key) => {
            if (key === 'copy') {
              closeMenu();
              copyPicture();
            } else if (key === 'collect' && collectTarget) {
              closeMenu();
              collectImage.mutate(collectTarget);
            } else if (key === 'favorite' && favoriteSource) {
              closeMenu();
              addCustomFace.mutate(favoriteSource);
            } else if (key === 'jump' && onJumpToMessage) {
              setMenuState(undefined);
              onJumpToMessage();
            }
          }}
        >
          {ready && <ContextMenuItem id="copy" icon={<Copy className="size-3.5" />} label="复制" />}
          {onJumpToMessage && (
            <ContextMenuItem id="jump" icon={<LocateFixed className="size-3.5" />} label="跳转到原消息" />
          )}
          {ready && collectTarget && (
            <ContextMenuItem id="collect" icon={<Bookmark className="size-3.5" />} label="收藏" />
          )}
          {ready && favoriteSource && (
            <ContextMenuItem id="favorite" icon={<Heart className="size-3.5" />} label="存表情" />
          )}
        </Dropdown.Menu>
      </ContextMenu>
    </div>
  );
}
