import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

type Axis = 'x' | 'y';

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface CornerInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface BarEntry {
  key: string;
  el: HTMLElement;
  axis: Axis;
  trackEl: HTMLDivElement;
  thumbEl: HTMLDivElement;
  visible: boolean;
  hovered: boolean;
  thumbHovered: boolean;
  dragging: boolean;
  hideAt: number;
  hideTimer: ReturnType<typeof setTimeout> | null;
  removeTimer: ReturnType<typeof setTimeout> | null;
  /** Cached track geometry for drag, track-click, and change detection. */
  trackLeft: number;
  trackTop: number;
  trackWidth: number;
  trackHeight: number;
  thumbOffset: number;
  thumbSize: number;
  /** Cached container size to refresh corner insets and geometry only when resized. */
  lastClientW: number;
  lastClientH: number;
  insets: CornerInsets;
  /** Whether bounding rects, ancestor clipping, and overflow styles must be re-measured on next sync. */
  layoutDirty: boolean;
  /** Observed first element child (e.g. VList inner sizing container) so content growth updates thumb length. */
  observedChild: Element | null;
  /** Whether `observedChild` is watched via `MutationObserver` on inline `style` instead of `ResizeObserver`. */
  observedChildByStyle: boolean;
}

interface ComputedMetrics {
  entry: BarEntry;
  trackLeft: number;
  trackTop: number;
  trackWidth: number;
  trackHeight: number;
  thumbOffset: number;
  thumbSize: number;
}

interface DragState {
  entry: BarEntry;
  pointerId: number;
  startCoord: number;
  startThumbOffset: number;
}

/** Width (vertical) or height (horizontal) of the invisible interactive edge strip. */
const HIT_WIDTH = 12;
/** Distance from the container's inner edge to the outer edge of the 6px pill thumb. */
const EDGE_INSET = 3;
/** Minimum padding at both ends of a scrollbar track. */
const MIN_END_INSET = 4;
/** Minimum thumb length (clamped to half the track on very small containers). */
const MIN_THUMB_SIZE = 28;
/** Minimum overflow (px) required before a scrollbar is considered scrollable. */
const OVERFLOW_EPSILON = 1;
/** Idle delay before fading out after scrolling stops. */
const SCROLL_HIDE_DELAY = 900;
/** Idle delay before fading out after the pointer leaves the scrollbar zone. */
const HOVER_HIDE_DELAY = 400;
/** Wait for the 300ms CSS fade-out transition before detaching the overlay element. */
const FADE_OUT_CLEANUP_MS = 340;
/** Low-frequency liveness sweep (no layout reads) while any bar is mounted to catch detached/occluded containers. */
const LIVENESS_INTERVAL_MS = 250;
/** Pixel step used when a wheel event reports line-mode deltas. */
const WHEEL_LINE_PX = 24;
/** Window after a user scroll input (wheel, touch, scroll key) during which a matching `scroll` event summons the bar. */
const USER_INPUT_WINDOW_MS = 250;
/** Continuation window between consecutive momentum/inertia `scroll` events belonging to the same user scroll gesture. */
const MOMENTUM_WINDOW_MS = 200;

const SCROLL_KEYS = new Set([
  'PageUp',
  'PageDown',
  'Home',
  'End',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  ' ',
]);

function targetElement(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target;
  if (target instanceof Node) return target.parentElement;
  return null;
}

function isEditableTarget(el: Element | null): boolean {
  if (!el) return false;
  return (
    el.closest(
      'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]',
    ) !== null
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function parseRadius(value: string): number {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Computes how far along an edge a scrollbar must stay inset so its pill clears a rounded corner of radius `r`.
 * Uses circle chord geometry at distance `EDGE_INSET` from the edge.
 */
function cornerInset(radius: number): number {
  if (radius <= EDGE_INSET) return MIN_END_INSET;
  const dx = radius - EDGE_INSET;
  const inset = Math.ceil(radius - Math.sqrt(Math.max(0, radius * radius - dx * dx))) + 1;
  return Math.max(MIN_END_INSET, inset);
}

function isIgnoredElement(el: HTMLElement, overlayRoot: HTMLElement): boolean {
  if (
    el === document.documentElement ||
    el === document.body ||
    el instanceof HTMLInputElement ||
    el instanceof HTMLSelectElement ||
    overlayRoot.contains(el)
  ) {
    return true;
  }
  if (el.classList.contains('scrollbar-none') || el.closest('[data-scrollbar="none"]') !== null) {
    return true;
  }
  return false;
}

function isOccludedByModal(el: HTMLElement): boolean {
  return el.closest('[aria-hidden="true"], [inert]') !== null;
}

function isOverflowScrollable(value: string): boolean {
  return value === 'auto' || value === 'scroll';
}

/**
 * Detects virtualized sizing wrappers (such as virtua's `VList` inner container) that update inline `style`
 * dimensions synchronously via `flushSync` inside a deeper item `ResizeObserver`. Watching them with a
 * `ResizeObserver` triggers Chromium's undelivered-notifications loop error, so we observe `style` mutations instead.
 */
function isVirtualSizingContainer(el: Element): boolean {
  return el instanceof HTMLElement && el.style.contain.includes('size') && el.style.overflowAnchor === 'none';
}

function hasAxisOverflow(el: HTMLElement, axis: Axis): boolean {
  return axis === 'y'
    ? el.clientHeight > 0 && el.scrollHeight > el.clientHeight + OVERFLOW_EPSILON
    : el.clientWidth > 0 && el.scrollWidth > el.clientWidth + OVERFLOW_EPSILON;
}

function isAxisScrollable(el: HTMLElement, axis: Axis, style?: CSSStyleDeclaration): boolean {
  if (!hasAxisOverflow(el, axis)) return false;
  const resolved = style ?? getComputedStyle(el);
  return isOverflowScrollable(axis === 'y' ? resolved.overflowY : resolved.overflowX);
}

function getInnerRect(el: HTMLElement): Rect {
  const rect = el.getBoundingClientRect();
  const left = rect.left + el.clientLeft;
  const top = rect.top + el.clientTop;
  return {
    left,
    top,
    right: left + el.clientWidth,
    bottom: top + el.clientHeight,
  };
}

function getVisibleRect(el: HTMLElement, inner: Rect): Rect | null {
  let left = Math.max(inner.left, 0);
  let top = Math.max(inner.top, 0);
  let right = Math.min(inner.right, window.innerWidth);
  let bottom = Math.min(inner.bottom, window.innerHeight);

  let parent = el.parentElement;
  while (parent && parent !== document.documentElement) {
    const style = getComputedStyle(parent);
    const clipsX = style.overflowX !== 'visible';
    const clipsY = style.overflowY !== 'visible';
    if (clipsX || clipsY) {
      const pInner = getInnerRect(parent);
      if (clipsX) {
        left = Math.max(left, pInner.left);
        right = Math.min(right, pInner.right);
      }
      if (clipsY) {
        top = Math.max(top, pInner.top);
        bottom = Math.min(bottom, pInner.bottom);
      }
    }
    if (style.position === 'fixed') break;
    parent = parent.parentElement;
  }

  if (right - left <= 0 || bottom - top <= 0) return null;
  return { left, top, right, bottom };
}

function computeCornerInsets(el: HTMLElement, inner: Rect, style: CSSStyleDeclaration): CornerInsets {
  let topRight = parseRadius(style.borderTopRightRadius);
  let bottomRight = parseRadius(style.borderBottomRightRadius);
  let bottomLeft = parseRadius(style.borderBottomLeftRadius);

  // Also check an immediate clipping parent whose rounded corners bound this scroll container (e.g. Composer).
  const parent = el.parentElement;
  if (parent && parent !== document.documentElement) {
    const pStyle = getComputedStyle(parent);
    if (
      pStyle.overflowX === 'hidden' ||
      pStyle.overflowX === 'clip' ||
      pStyle.overflowY === 'hidden' ||
      pStyle.overflowY === 'clip'
    ) {
      const pInner = getInnerRect(parent);
      if (Math.abs(pInner.right - inner.right) <= 2) {
        if (Math.abs(pInner.top - inner.top) <= 2) {
          topRight = Math.max(topRight, parseRadius(pStyle.borderTopRightRadius));
        }
        if (Math.abs(pInner.bottom - inner.bottom) <= 2) {
          bottomRight = Math.max(bottomRight, parseRadius(pStyle.borderBottomRightRadius));
        }
      }
      if (Math.abs(pInner.bottom - inner.bottom) <= 2 && Math.abs(pInner.left - inner.left) <= 2) {
        bottomLeft = Math.max(bottomLeft, parseRadius(pStyle.borderBottomLeftRadius));
      }
    }
  }

  return {
    top: cornerInset(topRight),
    right: cornerInset(bottomRight),
    bottom: cornerInset(bottomRight),
    left: cornerInset(bottomLeft),
  };
}

function wheelDeltaPx(delta: number, mode: number, pageSize: number): number {
  if (mode === WheelEvent.DOM_DELTA_LINE) return delta * WHEEL_LINE_PX;
  if (mode === WheelEvent.DOM_DELTA_PAGE) return delta * pageSize;
  return delta;
}

function applyWheelAxis(start: HTMLElement, axis: Axis, delta: number, overlayRoot: HTMLElement): boolean {
  if (delta === 0) return false;
  let el: HTMLElement | null = start;
  while (el && el !== document.documentElement) {
    if (!isIgnoredElement(el, overlayRoot) && isAxisScrollable(el, axis)) {
      if (axis === 'y') {
        const before = el.scrollTop;
        el.scrollTop = before + delta;
        if (el.scrollTop !== before) return true;
      } else {
        const before = el.scrollLeft;
        el.scrollLeft = before + delta;
        if (el.scrollLeft !== before) return true;
      }
    }
    el = el.parentElement;
  }
  return false;
}

/**
 * Global custom overlay scrollbar layer replacing native scrollbars across the entire renderer.
 * Appears on scroll and when hovering a container's scrollbar edge zone, keeping a fixed slim pill with no border
 * or hover expansion. Geometry updates are event-driven (scroll, ResizeObserver, window resize, and active ancestor
 * transitions) with a cached-track fast path during scrolling instead of polling every animation frame.
 */
export default function OverlayScrollbars() {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const overlayRoot = rootRef.current;
    if (!overlayRoot) return;

    const elementIds = new WeakMap<HTMLElement, number>();
    let nextElementId = 1;
    const lastScrollPos = new WeakMap<HTMLElement, { top: number; left: number }>();
    const activeBars = new Map<string, BarEntry>();
    const trackToEntry = new WeakMap<HTMLElement, BarEntry>();
    const observedElements = new Map<Element, Set<BarEntry>>();
    const styleObservedElements = new Map<Element, Set<BarEntry>>();
    const dirtyBars = new Set<BarEntry>();
    const pendingScrollSummons = new Map<string, { el: HTMLElement; axis: Axis }>();
    /** Counts active CSS transitions per ancestor element that wraps at least one active scrollbar. */
    const activeTransitionCounts = new Map<Element, number>();
    /** Tracks ongoing user scroll gestures (including trackpad/wheel inertia) per scroll container. */
    const userScrollGestureUntil = new WeakMap<HTMLElement, number>();

    let drag: DragState | null = null;
    let suppressNextClick = false;
    let suppressClickTimer: ReturnType<typeof setTimeout> | null = null;
    let flushRaf: number | null = null;
    let pointerRaf: number | null = null;
    let livenessRaf: number | null = null;
    let livenessTimer: ReturnType<typeof setInterval> | null = null;
    let pendingPointer: { x: number; y: number; target: EventTarget | null } | null = null;
    let lastWheelAt = 0;
    let lastWheelTarget: Element | null = null;
    let lastTouchAt = 0;
    let lastTouchTarget: Element | null = null;
    let lastKeyScrollAt = 0;
    let lastKeyScrollTarget: Element | null = null;
    let activePointerTarget: Element | null = null;

    const hasUserScrollIntent = (container: HTMLElement): boolean => {
      const now = performance.now();
      const gestureUntil = userScrollGestureUntil.get(container) ?? 0;
      const matched =
        now <= gestureUntil ||
        (now - lastWheelAt <= USER_INPUT_WINDOW_MS &&
          lastWheelTarget !== null &&
          container.contains(lastWheelTarget)) ||
        (now - lastTouchAt <= USER_INPUT_WINDOW_MS &&
          lastTouchTarget !== null &&
          container.contains(lastTouchTarget)) ||
        (now - lastKeyScrollAt <= USER_INPUT_WINDOW_MS &&
          lastKeyScrollTarget !== null &&
          (lastKeyScrollTarget === document.body ||
            lastKeyScrollTarget === document.documentElement ||
            container.contains(lastKeyScrollTarget))) ||
        (activePointerTarget !== null && container.contains(activePointerTarget));
      if (matched) userScrollGestureUntil.set(container, now + MOMENTUM_WINDOW_MS);
      return matched;
    };

    const getKey = (el: HTMLElement, axis: Axis): string => {
      let id = elementIds.get(el);
      if (id === undefined) {
        id = nextElementId++;
        elementIds.set(el, id);
      }
      return `${id}:${axis}`;
    };

    const scheduleFlush = () => {
      if (flushRaf !== null) return;
      flushRaf = requestAnimationFrame(flushSync);
    };

    const markDirty = (entry: BarEntry, layout: boolean) => {
      if (layout) entry.layoutDirty = true;
      dirtyBars.add(entry);
      scheduleFlush();
    };

    const resizeObserver = new ResizeObserver((entries) => {
      let scheduled = false;
      for (const roEntry of entries) {
        const bars = observedElements.get(roEntry.target);
        if (!bars) continue;
        for (const bar of bars) {
          bar.layoutDirty = true;
          dirtyBars.add(bar);
          scheduled = true;
        }
      }
      if (scheduled) scheduleFlush();
    });

    const styleObserver = new MutationObserver((mutations) => {
      let scheduled = false;
      for (const mutation of mutations) {
        if (!(mutation.target instanceof Element)) continue;
        const bars = styleObservedElements.get(mutation.target);
        if (!bars) continue;
        for (const bar of bars) {
          bar.layoutDirty = true;
          dirtyBars.add(bar);
          scheduled = true;
        }
      }
      if (scheduled) scheduleFlush();
    });

    const observeTarget = (target: Element, entry: BarEntry) => {
      let set = observedElements.get(target);
      if (!set) {
        set = new Set();
        observedElements.set(target, set);
        resizeObserver.observe(target);
      }
      set.add(entry);
    };

    const unobserveTarget = (target: Element, entry: BarEntry) => {
      const set = observedElements.get(target);
      if (!set) return;
      set.delete(entry);
      if (set.size === 0) {
        observedElements.delete(target);
        resizeObserver.unobserve(target);
      }
    };

    const observeStyleTarget = (target: Element, entry: BarEntry) => {
      let set = styleObservedElements.get(target);
      if (!set) {
        set = new Set();
        styleObservedElements.set(target, set);
        styleObserver.observe(target, { attributes: true, attributeFilter: ['style'] });
      }
      set.add(entry);
    };

    const unobserveStyleTarget = (target: Element, entry: BarEntry) => {
      const set = styleObservedElements.get(target);
      if (!set) return;
      set.delete(entry);
      if (set.size === 0) {
        styleObservedElements.delete(target);
        styleObserver.disconnect();
        for (const remaining of styleObservedElements.keys()) {
          styleObserver.observe(remaining, { attributes: true, attributeFilter: ['style'] });
        }
      }
    };

    const unobserveChild = (entry: BarEntry) => {
      if (!entry.observedChild) return;
      if (entry.observedChildByStyle) unobserveStyleTarget(entry.observedChild, entry);
      else unobserveTarget(entry.observedChild, entry);
      entry.observedChild = null;
      entry.observedChildByStyle = false;
    };

    const syncObservedChild = (entry: BarEntry) => {
      const nextChild = entry.el.firstElementChild;
      const nextByStyle = nextChild !== null && isVirtualSizingContainer(nextChild);
      if (nextChild === entry.observedChild && nextByStyle === entry.observedChildByStyle) return;
      unobserveChild(entry);
      entry.observedChild = nextChild;
      entry.observedChildByStyle = nextByStyle;
      if (!nextChild) return;
      if (nextByStyle) observeStyleTarget(nextChild, entry);
      else observeTarget(nextChild, entry);
    };

    const ensureLivenessTimer = () => {
      if (livenessTimer !== null || activeBars.size === 0) return;
      livenessTimer = setInterval(sweepDisconnectedBars, LIVENESS_INTERVAL_MS);
    };

    const stopLivenessTimerIfIdle = () => {
      if (activeBars.size > 0 || livenessTimer === null) return;
      clearInterval(livenessTimer);
      livenessTimer = null;
    };

    const clearEntryTimers = (entry: BarEntry) => {
      if (entry.hideTimer !== null) {
        clearTimeout(entry.hideTimer);
        entry.hideTimer = null;
      }
      if (entry.removeTimer !== null) {
        clearTimeout(entry.removeTimer);
        entry.removeTimer = null;
      }
    };

    const destroyEntry = (entry: BarEntry) => {
      clearEntryTimers(entry);
      dirtyBars.delete(entry);
      unobserveTarget(entry.el, entry);
      unobserveChild(entry);
      if (drag?.entry === entry) drag = null;
      trackToEntry.delete(entry.trackEl);
      entry.trackEl.remove();
      activeBars.delete(entry.key);
      if (activeBars.size === 0) {
        activeTransitionCounts.clear();
        stopLivenessTimerIfIdle();
      }
    };

    const sweepDisconnectedBars = () => {
      for (const entry of [...activeBars.values()]) {
        if (!entry.el.isConnected || isOccludedByModal(entry.el)) {
          destroyEntry(entry);
        }
      }
    };

    const scheduleLivenessSweep = () => {
      if (activeBars.size === 0 || livenessRaf !== null) return;
      livenessRaf = requestAnimationFrame(() => {
        livenessRaf = null;
        sweepDisconnectedBars();
      });
    };

    const setEntryVisible = (entry: BarEntry, visible: boolean) => {
      if (entry.visible === visible) return;
      entry.visible = visible;
      entry.trackEl.dataset.visible = visible ? 'true' : 'false';
      if (visible) {
        if (entry.removeTimer !== null) {
          clearTimeout(entry.removeTimer);
          entry.removeTimer = null;
        }
      } else if (entry.removeTimer === null) {
        entry.removeTimer = setTimeout(() => {
          entry.removeTimer = null;
          if (!entry.visible && !entry.hovered && !entry.dragging) {
            destroyEntry(entry);
          }
        }, FADE_OUT_CLEANUP_MS);
      }
    };

    const setEntryThumbHovered = (entry: BarEntry, hovered: boolean) => {
      if (entry.thumbHovered === hovered) return;
      entry.thumbHovered = hovered;
      entry.trackEl.dataset.thumbHovered = hovered ? 'true' : 'false';
    };

    const scheduleHide = (entry: BarEntry, delay: number) => {
      if (entry.hovered || entry.dragging) return;
      const targetAt = performance.now() + delay;
      if (entry.hideTimer !== null && entry.hideAt >= targetAt) return;
      if (entry.hideTimer !== null) clearTimeout(entry.hideTimer);
      entry.hideAt = targetAt;
      entry.hideTimer = setTimeout(() => {
        entry.hideTimer = null;
        entry.hideAt = 0;
        if (!entry.hovered && !entry.dragging) {
          setEntryVisible(entry, false);
        }
      }, delay);
    };

    /**
     * Measures a scrollbar entry without mutating the DOM. When `forceLayout` is false and the container's own
     * dimensions have not changed, uses the cached track geometry and only reads scroll size/offset (zero
     * `getComputedStyle` and zero `getBoundingClientRect`).
     */
    const measureEntry = (
      entry: BarEntry,
      forceLayout: boolean,
      knownStyle?: CSSStyleDeclaration,
    ): ComputedMetrics | null => {
      const { el, axis } = entry;
      if (!el.isConnected || isOccludedByModal(el)) return null;

      syncObservedChild(entry);

      const clientW = el.clientWidth;
      const clientH = el.clientHeight;
      if (clientW <= 0 || clientH <= 0) return null;

      const needsLayout =
        forceLayout ||
        entry.layoutDirty ||
        Number.isNaN(entry.trackLeft) ||
        clientW !== entry.lastClientW ||
        clientH !== entry.lastClientH;

      let trackLeft = entry.trackLeft;
      let trackTop = entry.trackTop;
      let trackWidth = entry.trackWidth;
      let trackHeight = entry.trackHeight;
      let trackLength = axis === 'y' ? trackHeight : trackWidth;
      let viewportSize: number;
      let scrollSize: number;
      let scrollOffset: number;

      if (axis === 'y') {
        viewportSize = clientH;
        scrollSize = el.scrollHeight;
        scrollOffset = el.scrollTop;
      } else {
        viewportSize = clientW;
        scrollSize = el.scrollWidth;
        scrollOffset = el.scrollLeft;
      }

      if (scrollSize <= viewportSize + OVERFLOW_EPSILON) return null;

      if (needsLayout) {
        const elStyle = knownStyle ?? getComputedStyle(el);
        if (!isOverflowScrollable(axis === 'y' ? elStyle.overflowY : elStyle.overflowX)) return null;

        const inner = getInnerRect(el);
        const visible = getVisibleRect(el, inner);
        if (!visible) return null;

        if (clientW !== entry.lastClientW || clientH !== entry.lastClientH) {
          entry.lastClientW = clientW;
          entry.lastClientH = clientH;
          entry.insets = computeCornerInsets(el, inner, elStyle);
        }

        const otherAxis: Axis = axis === 'y' ? 'x' : 'y';
        const hasBothAxes = isAxisScrollable(el, otherAxis, elStyle);

        if (axis === 'y') {
          if (inner.right > visible.right + 1 || inner.right - HIT_WIDTH < visible.left - 1) return null;
          const topInset = visible.top > inner.top + 1 ? MIN_END_INSET : entry.insets.top;
          const bottomBase = visible.bottom < inner.bottom - 1 ? MIN_END_INSET : entry.insets.bottom;
          const bottomInset = hasBothAxes ? Math.max(bottomBase, HIT_WIDTH) : bottomBase;
          trackLeft = inner.right - HIT_WIDTH;
          trackTop = visible.top + topInset;
          trackWidth = HIT_WIDTH;
          trackHeight = visible.bottom - visible.top - topInset - bottomInset;
          trackLength = trackHeight;
        } else {
          if (inner.bottom > visible.bottom + 1 || inner.bottom - HIT_WIDTH < visible.top - 1) return null;
          const leftInset = visible.left > inner.left + 1 ? MIN_END_INSET : entry.insets.left;
          const rightBase = visible.right < inner.right - 1 ? MIN_END_INSET : entry.insets.right;
          const rightInset = hasBothAxes ? Math.max(rightBase, HIT_WIDTH) : rightBase;
          trackLeft = visible.left + leftInset;
          trackTop = inner.bottom - HIT_WIDTH;
          trackWidth = visible.right - visible.left - leftInset - rightInset;
          trackHeight = HIT_WIDTH;
          trackLength = trackWidth;
        }

        entry.layoutDirty = false;
      }

      if (trackLength <= 8) return null;

      const maxScroll = Math.max(0, scrollSize - viewportSize);
      const minThumb = Math.min(MIN_THUMB_SIZE, trackLength * 0.5);
      const thumbSize = clamp((viewportSize / scrollSize) * trackLength, minThumb, trackLength);
      const travel = Math.max(0, trackLength - thumbSize);
      const ratio = maxScroll > 0 ? clamp(scrollOffset / maxScroll, 0, 1) : 0;
      const thumbOffset = ratio * travel;

      return { entry, trackLeft, trackTop, trackWidth, trackHeight, thumbOffset, thumbSize };
    };

    /** Writes previously measured track/thumb geometry to the DOM without reading layout. */
    const applyMetrics = (metrics: ComputedMetrics) => {
      const { entry, trackLeft, trackTop, trackWidth, trackHeight, thumbOffset, thumbSize } = metrics;
      const { style } = entry.trackEl;
      if (trackLeft !== entry.trackLeft) {
        entry.trackLeft = trackLeft;
        style.left = `${trackLeft}px`;
      }
      if (trackTop !== entry.trackTop) {
        entry.trackTop = trackTop;
        style.top = `${trackTop}px`;
      }
      if (trackWidth !== entry.trackWidth) {
        entry.trackWidth = trackWidth;
        style.width = `${trackWidth}px`;
      }
      if (trackHeight !== entry.trackHeight) {
        entry.trackHeight = trackHeight;
        style.height = `${trackHeight}px`;
      }

      const thumbStyle = entry.thumbEl.style;
      if (thumbSize !== entry.thumbSize) {
        entry.thumbSize = thumbSize;
        if (entry.axis === 'y') thumbStyle.height = `${thumbSize}px`;
        else thumbStyle.width = `${thumbSize}px`;
      }
      if (thumbOffset !== entry.thumbOffset) {
        entry.thumbOffset = thumbOffset;
        thumbStyle.transform =
          entry.axis === 'y' ? `translate3d(0, ${thumbOffset}px, 0)` : `translate3d(${thumbOffset}px, 0, 0)`;
      }
    };

    const syncEntryImmediate = (entry: BarEntry, forceLayout: boolean, knownStyle?: CSSStyleDeclaration): boolean => {
      const metrics = measureEntry(entry, forceLayout, knownStyle);
      if (!metrics) {
        destroyEntry(entry);
        return false;
      }
      applyMetrics(metrics);
      dirtyBars.delete(entry);
      return true;
    };

    const createEntry = (el: HTMLElement, axis: Axis): BarEntry => {
      const key = getKey(el, axis);
      const trackEl = document.createElement('div');
      trackEl.className = 'overlay-scrollbar';
      trackEl.dataset.axis = axis;
      trackEl.dataset.visible = 'false';
      trackEl.dataset.thumbHovered = 'false';
      trackEl.dataset.dragging = 'false';
      if (el.closest('.scheme-dark') !== null) {
        trackEl.dataset.tone = 'viewer';
      }

      const thumbEl = document.createElement('div');
      thumbEl.className = 'overlay-scrollbar__thumb';
      trackEl.appendChild(thumbEl);

      const entry: BarEntry = {
        key,
        el,
        axis,
        trackEl,
        thumbEl,
        visible: false,
        hovered: false,
        thumbHovered: false,
        dragging: false,
        hideAt: 0,
        hideTimer: null,
        removeTimer: null,
        trackLeft: Number.NaN,
        trackTop: Number.NaN,
        trackWidth: Number.NaN,
        trackHeight: Number.NaN,
        thumbOffset: Number.NaN,
        thumbSize: Number.NaN,
        lastClientW: -1,
        lastClientH: -1,
        insets: { top: MIN_END_INSET, right: MIN_END_INSET, bottom: MIN_END_INSET, left: MIN_END_INSET },
        layoutDirty: true,
        observedChild: null,
        observedChildByStyle: false,
      };

      activeBars.set(key, entry);
      trackToEntry.set(trackEl, entry);
      observeTarget(el, entry);
      syncObservedChild(entry);
      overlayRoot.appendChild(trackEl);
      ensureLivenessTimer();
      return entry;
    };

    const summonImmediate = (
      el: HTMLElement,
      axis: Axis,
      reason: 'scroll' | 'hover',
      knownStyle?: CSSStyleDeclaration,
    ): BarEntry | null => {
      const key = getKey(el, axis);
      const existing = activeBars.get(key);
      const entry = existing ?? createEntry(el, axis);
      if (!syncEntryImmediate(entry, !existing || reason === 'hover', knownStyle)) return null;
      if (reason === 'hover') {
        entry.hovered = true;
        if (entry.hideTimer !== null) {
          clearTimeout(entry.hideTimer);
          entry.hideTimer = null;
          entry.hideAt = 0;
        }
      }
      setEntryVisible(entry, true);
      if (reason === 'scroll' && !entry.hovered && !entry.dragging) {
        scheduleHide(entry, SCROLL_HIDE_DELAY);
      }
      return entry;
    };

    const flushSync = () => {
      flushRaf = null;

      // Resolve scroll summons that arrived since the last frame, sharing one getComputedStyle per element.
      const styleCache = new Map<HTMLElement, CSSStyleDeclaration>();
      if (pendingScrollSummons.size > 0) {
        const queued = [...pendingScrollSummons.values()];
        pendingScrollSummons.clear();
        for (const { el, axis } of queued) {
          if (!el.isConnected || isOccludedByModal(el) || !hasAxisOverflow(el, axis)) continue;
          let style = styleCache.get(el);
          if (!style) {
            style = getComputedStyle(el);
            styleCache.set(el, style);
          }
          if (!isOverflowScrollable(axis === 'y' ? style.overflowY : style.overflowX)) continue;
          const key = getKey(el, axis);
          const entry = activeBars.get(key) ?? createEntry(el, axis);
          setEntryVisible(entry, true);
          if (!entry.hovered && !entry.dragging) {
            scheduleHide(entry, SCROLL_HIDE_DELAY);
          }
          dirtyBars.add(entry);
        }
      }

      // While an ancestor CSS transition (e.g. sliding MemberPanel) is actively running, keep wrapped bars aligned.
      let keepTrackingTransitions = false;
      if (activeTransitionCounts.size > 0 && activeBars.size > 0) {
        for (const [ancestor, count] of [...activeTransitionCounts]) {
          if (count <= 0 || !ancestor.isConnected) {
            activeTransitionCounts.delete(ancestor);
            continue;
          }
          let matched = false;
          for (const bar of activeBars.values()) {
            if (ancestor.contains(bar.el)) {
              bar.layoutDirty = true;
              dirtyBars.add(bar);
              matched = true;
            }
          }
          if (matched) keepTrackingTransitions = true;
          else activeTransitionCounts.delete(ancestor);
        }
      }

      if (dirtyBars.size > 0) {
        const batch = [...dirtyBars];
        dirtyBars.clear();

        // Pass 1 (read): measure all dirty bars before writing styles so multiple bars never thrash layout.
        const toApply: ComputedMetrics[] = [];
        const toDestroy: BarEntry[] = [];
        for (const entry of batch) {
          const metrics = measureEntry(entry, false, styleCache.get(entry.el));
          if (metrics) toApply.push(metrics);
          else toDestroy.push(entry);
        }

        // Pass 2 (write): commit geometry updates and remove invalidated entries.
        for (const entry of toDestroy) destroyEntry(entry);
        for (const metrics of toApply) applyMetrics(metrics);
      }

      if (keepTrackingTransitions && activeBars.size > 0) {
        scheduleFlush();
      }
    };

    const isPointOnThumb = (entry: BarEntry, x: number, y: number): boolean => {
      if (entry.axis === 'y') {
        const thumbTop = entry.trackTop + entry.thumbOffset;
        return (
          x >= entry.trackLeft &&
          x <= entry.trackLeft + entry.trackWidth &&
          y >= thumbTop &&
          y <= thumbTop + entry.thumbSize
        );
      }
      const thumbLeft = entry.trackLeft + entry.thumbOffset;
      return (
        y >= entry.trackTop &&
        y <= entry.trackTop + entry.trackHeight &&
        x >= thumbLeft &&
        x <= thumbLeft + entry.thumbSize
      );
    };

    const clearHoverExcept = (keepY: BarEntry | null, keepX: BarEntry | null) => {
      for (const entry of activeBars.values()) {
        if (entry === keepY || entry === keepX) continue;
        if (entry.hovered) {
          entry.hovered = false;
          setEntryThumbHovered(entry, false);
          if (!entry.dragging) scheduleHide(entry, HOVER_HIDE_DELAY);
        } else if (entry.thumbHovered) {
          setEntryThumbHovered(entry, false);
        }
      }
    };

    const runPointerCheck = () => {
      pointerRaf = null;
      const pointer = pendingPointer;
      pendingPointer = null;
      if (!pointer || drag) return;

      const { x, y, target } = pointer;

      if (target instanceof Element && overlayRoot.contains(target)) {
        const trackEl = target.closest<HTMLDivElement>('.overlay-scrollbar');
        const entry = trackEl ? (trackToEntry.get(trackEl) ?? null) : null;
        if (entry) {
          entry.hovered = true;
          if (entry.hideTimer !== null) {
            clearTimeout(entry.hideTimer);
            entry.hideTimer = null;
            entry.hideAt = 0;
          }
          setEntryVisible(entry, true);
          setEntryThumbHovered(entry, isPointOnThumb(entry, x, y));
          clearHoverExcept(entry.axis === 'y' ? entry : null, entry.axis === 'x' ? entry : null);
          return;
        }
      }

      let foundY: { el: HTMLElement; style: CSSStyleDeclaration } | null = null;
      let foundX: { el: HTMLElement; style: CSSStyleDeclaration } | null = null;

      let node: Element | null =
        target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
      while (node && node !== document.documentElement) {
        if (node instanceof HTMLElement && !isIgnoredElement(node, overlayRoot) && !isOccludedByModal(node)) {
          const mayY = !foundY && hasAxisOverflow(node, 'y');
          const mayX = !foundX && hasAxisOverflow(node, 'x');
          if (mayY || mayX) {
            const inner = getInnerRect(node);
            const inEdgeY =
              mayY && x >= inner.right - HIT_WIDTH && x <= inner.right && y >= inner.top && y <= inner.bottom;
            const inEdgeX =
              mayX && y >= inner.bottom - HIT_WIDTH && y <= inner.bottom && x >= inner.left && x <= inner.right;
            if (inEdgeY || inEdgeX) {
              const style = getComputedStyle(node);
              if (inEdgeY && isOverflowScrollable(style.overflowY)) {
                foundY = { el: node, style };
              }
              if (inEdgeX && isOverflowScrollable(style.overflowX)) {
                foundX = { el: node, style };
              }
              if (foundY && foundX) break;
            }
          }
        }
        node = node.parentElement;
      }

      const hoveredY = foundY ? summonImmediate(foundY.el, 'y', 'hover', foundY.style) : null;
      const hoveredX = foundX ? summonImmediate(foundX.el, 'x', 'hover', foundX.style) : null;
      if (hoveredY) setEntryThumbHovered(hoveredY, isPointOnThumb(hoveredY, x, y));
      if (hoveredX) setEntryThumbHovered(hoveredX, isPointOnThumb(hoveredX, x, y));
      clearHoverExcept(hoveredY, hoveredX);
    };

    const onScroll = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || isIgnoredElement(target, overlayRoot) || isOccludedByModal(target)) {
        return;
      }

      // If an outer container scrolled, any active inner scrollbar inside it moved on screen.
      if (activeBars.size > 0) {
        for (const entry of activeBars.values()) {
          if (entry.el !== target && target.contains(entry.el)) {
            markDirty(entry, true);
          }
        }
      }

      const top = target.scrollTop;
      const left = target.scrollLeft;
      const prev = lastScrollPos.get(target);
      lastScrollPos.set(target, { top, left });

      let showY = false;
      let showX = false;
      if (prev) {
        showY = top !== prev.top;
        showX = left !== prev.left;
      } else {
        const canY = hasAxisOverflow(target, 'y');
        const canX = hasAxisOverflow(target, 'x');
        if (canY && canX) {
          showY = top > 0 || left === 0;
          showX = left > 0;
        } else {
          showY = canY;
          showX = canX;
        }
      }

      const userInitiated = hasUserScrollIntent(target);

      const queueAxis = (axis: Axis) => {
        const key = getKey(target, axis);
        const existing = activeBars.get(key);
        if (!userInitiated) {
          // Programmatic scrolls (e.g. incoming/outgoing messages pinning to bottom) keep an already-visible thumb in
          // sync without summoning a hidden scrollbar or extending its fade-out timer.
          if (existing?.visible) markDirty(existing, false);
          return;
        }
        if (existing) {
          setEntryVisible(existing, true);
          if (!existing.hovered && !existing.dragging) {
            scheduleHide(existing, SCROLL_HIDE_DELAY);
          }
          markDirty(existing, false);
          return;
        }
        pendingScrollSummons.set(key, { el: target, axis });
        scheduleFlush();
      };

      if (showY && hasAxisOverflow(target, 'y')) queueAxis('y');
      if (showX && hasAxisOverflow(target, 'x')) queueAxis('x');
    };

    const applyThumbOffset = (entry: BarEntry, nextThumbOffset: number) => {
      const { el, axis } = entry;
      const trackLength = axis === 'y' ? entry.trackHeight : entry.trackWidth;
      const travel = Math.max(0, trackLength - entry.thumbSize);
      const clamped = clamp(nextThumbOffset, 0, travel);
      const ratio = travel > 0 ? clamped / travel : 0;

      if (axis === 'y') {
        const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
        el.scrollTop = ratio * maxScroll;
      } else {
        const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
        el.scrollLeft = ratio * maxScroll;
      }
      syncEntryImmediate(entry, false);
    };

    const finishDrag = (clientX?: number, clientY?: number) => {
      if (!drag) return;
      const { entry, pointerId } = drag;
      drag = null;
      entry.dragging = false;
      entry.trackEl.dataset.dragging = 'false';
      try {
        if (entry.trackEl.hasPointerCapture(pointerId)) {
          entry.trackEl.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore capture release failures if the element was detached mid-drag.
      }

      suppressNextClick = true;
      if (suppressClickTimer !== null) clearTimeout(suppressClickTimer);
      suppressClickTimer = setTimeout(() => {
        suppressNextClick = false;
        suppressClickTimer = null;
      }, 0);

      if (clientX !== undefined && clientY !== undefined) {
        const stillInTrack =
          clientX >= entry.trackLeft &&
          clientX <= entry.trackLeft + entry.trackWidth &&
          clientY >= entry.trackTop &&
          clientY <= entry.trackTop + entry.trackHeight;
        entry.hovered = stillInTrack;
        setEntryThumbHovered(entry, stillInTrack && isPointOnThumb(entry, clientX, clientY));
      } else {
        entry.hovered = false;
        setEntryThumbHovered(entry, false);
      }

      if (!entry.hovered) {
        scheduleHide(entry, HOVER_HIDE_DELAY);
      }
    };

    const onWindowPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !overlayRoot.contains(event.target)) {
        activePointerTarget = targetElement(event.target);
        scheduleLivenessSweep();
        return;
      }
      const trackEl = event.target.closest<HTMLDivElement>('.overlay-scrollbar');
      const entry = trackEl ? (trackToEntry.get(trackEl) ?? null) : null;
      if (!entry?.visible) return;

      // Capture on window before document listeners (e.g. React Aria's useInteractOutside) so dragging a scrollbar
      // never closes open modals/popovers, steals focus, or starts text selection.
      event.preventDefault();
      event.stopPropagation();
      if (event.button !== 0) return;
      if (!syncEntryImmediate(entry, true)) return;

      const coord = entry.axis === 'y' ? event.clientY : event.clientX;
      const trackStart = entry.axis === 'y' ? entry.trackTop : entry.trackLeft;
      const trackLength = entry.axis === 'y' ? entry.trackHeight : entry.trackWidth;
      const travel = Math.max(0, trackLength - entry.thumbSize);

      if (!isPointOnThumb(entry, event.clientX, event.clientY)) {
        // Clicking the track jumps the thumb center to the clicked position, then allows immediate scrubbing.
        const jumped = clamp(coord - trackStart - entry.thumbSize / 2, 0, travel);
        applyThumbOffset(entry, jumped);
      }

      entry.dragging = true;
      entry.hovered = true;
      entry.trackEl.dataset.dragging = 'true';
      setEntryThumbHovered(entry, true);
      if (entry.hideTimer !== null) {
        clearTimeout(entry.hideTimer);
        entry.hideTimer = null;
        entry.hideAt = 0;
      }

      try {
        entry.trackEl.setPointerCapture(event.pointerId);
      } catch {
        // Non-fatal; window pointermove/pointerup still tracks the drag.
      }

      drag = {
        entry,
        pointerId: event.pointerId,
        startCoord: coord,
        startThumbOffset: entry.thumbOffset,
      };
    };

    const onWindowMouseDown = (event: MouseEvent) => {
      if (event.target instanceof Node && overlayRoot.contains(event.target)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    const onWindowClick = (event: MouseEvent) => {
      if (suppressNextClick || (event.target instanceof Node && overlayRoot.contains(event.target))) {
        suppressNextClick = false;
        if (suppressClickTimer !== null) {
          clearTimeout(suppressClickTimer);
          suppressClickTimer = null;
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      scheduleLivenessSweep();
    };

    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key)) {
        const el = targetElement(event.target);
        const ignoredSpace =
          event.key === ' ' && (event.ctrlKey || event.metaKey || event.altKey || isEditableTarget(el));
        if (!ignoredSpace && el) {
          lastKeyScrollAt = performance.now();
          lastKeyScrollTarget = el;
        }
      }
      scheduleLivenessSweep();
    };

    const onWindowWheel = (event: WheelEvent) => {
      lastWheelAt = performance.now();
      lastWheelTarget = targetElement(event.target);
    };

    const onWindowTouch = (event: TouchEvent) => {
      lastTouchAt = performance.now();
      lastTouchTarget = targetElement(event.target);
    };

    const onWindowResize = () => {
      if (activeBars.size === 0) return;
      for (const entry of activeBars.values()) {
        markDirty(entry, true);
      }
    };

    const onTransitionRun = (event: TransitionEvent) => {
      if (activeBars.size === 0 || !(event.target instanceof Element) || overlayRoot.contains(event.target)) return;
      const target = event.target;
      let wrapsBar = false;
      for (const entry of activeBars.values()) {
        if (target.contains(entry.el)) {
          wrapsBar = true;
          break;
        }
      }
      if (!wrapsBar) return;
      activeTransitionCounts.set(target, (activeTransitionCounts.get(target) ?? 0) + 1);
      scheduleFlush();
    };

    const onTransitionStop = (event: TransitionEvent) => {
      if (!(event.target instanceof Element)) return;
      const current = activeTransitionCounts.get(event.target);
      if (current === undefined) return;
      if (current <= 1) activeTransitionCounts.delete(event.target);
      else activeTransitionCounts.set(event.target, current - 1);
      for (const entry of activeBars.values()) {
        if (event.target.contains(entry.el)) {
          markDirty(entry, true);
        }
      }
    };

    const onWindowPointerMove = (event: PointerEvent) => {
      if (drag) {
        if (event.pointerId !== drag.pointerId) return;
        const coord = drag.entry.axis === 'y' ? event.clientY : event.clientX;
        applyThumbOffset(drag.entry, drag.startThumbOffset + (coord - drag.startCoord));
        return;
      }

      pendingPointer = { x: event.clientX, y: event.clientY, target: event.target };
      if (pointerRaf === null) {
        pointerRaf = requestAnimationFrame(runPointerCheck);
      }
    };

    const onWindowPointerUp = (event: PointerEvent) => {
      activePointerTarget = null;
      if (drag && event.pointerId === drag.pointerId) {
        finishDrag(event.clientX, event.clientY);
      }
    };

    const onWindowPointerCancel = (event: PointerEvent) => {
      activePointerTarget = null;
      if (drag && event.pointerId === drag.pointerId) {
        finishDrag();
      }
    };

    const onPointerLeaveWindow = () => {
      pendingPointer = null;
      if (drag) return;
      clearHoverExcept(null, null);
    };

    const onWindowBlur = () => {
      pendingPointer = null;
      activePointerTarget = null;
      if (drag) finishDrag();
      clearHoverExcept(null, null);
    };

    const onOverlayWheel = (event: WheelEvent) => {
      if (!(event.target instanceof Element)) return;
      const trackEl = event.target.closest<HTMLDivElement>('.overlay-scrollbar');
      const entry = trackEl ? (trackToEntry.get(trackEl) ?? null) : null;
      if (!entry) return;

      userScrollGestureUntil.set(entry.el, performance.now() + MOMENTUM_WINDOW_MS);
      const dx = wheelDeltaPx(event.deltaX, event.deltaMode, entry.el.clientWidth);
      const dy = wheelDeltaPx(event.deltaY, event.deltaMode, entry.el.clientHeight);
      const consumedX = applyWheelAxis(entry.el, 'x', dx, overlayRoot);
      const consumedY = applyWheelAxis(entry.el, 'y', dy, overlayRoot);
      if (consumedX || consumedY) {
        event.preventDefault();
      }
    };

    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    document.addEventListener('pointerleave', onPointerLeaveWindow, { passive: true });
    document.addEventListener('transitionrun', onTransitionRun, { capture: true, passive: true });
    document.addEventListener('transitionend', onTransitionStop, { capture: true, passive: true });
    document.addEventListener('transitioncancel', onTransitionStop, { capture: true, passive: true });
    window.addEventListener('wheel', onWindowWheel, { capture: true, passive: true });
    window.addEventListener('touchstart', onWindowTouch, { capture: true, passive: true });
    window.addEventListener('touchmove', onWindowTouch, { capture: true, passive: true });
    window.addEventListener('pointerdown', onWindowPointerDown, true);
    window.addEventListener('mousedown', onWindowMouseDown, true);
    window.addEventListener('click', onWindowClick, true);
    window.addEventListener('keydown', onWindowKeyDown, { capture: true, passive: true });
    window.addEventListener('resize', onWindowResize, { passive: true });
    window.addEventListener('pointermove', onWindowPointerMove, { passive: true });
    window.addEventListener('pointerup', onWindowPointerUp, { passive: true });
    window.addEventListener('pointercancel', onWindowPointerCancel, { passive: true });
    window.addEventListener('blur', onWindowBlur, { passive: true });
    overlayRoot.addEventListener('wheel', onOverlayWheel, { passive: false });

    return () => {
      document.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('pointerleave', onPointerLeaveWindow);
      document.removeEventListener('transitionrun', onTransitionRun, true);
      document.removeEventListener('transitionend', onTransitionStop, true);
      document.removeEventListener('transitioncancel', onTransitionStop, true);
      window.removeEventListener('wheel', onWindowWheel, true);
      window.removeEventListener('touchstart', onWindowTouch, true);
      window.removeEventListener('touchmove', onWindowTouch, true);
      window.removeEventListener('pointerdown', onWindowPointerDown, true);
      window.removeEventListener('mousedown', onWindowMouseDown, true);
      window.removeEventListener('click', onWindowClick, true);
      window.removeEventListener('keydown', onWindowKeyDown, true);
      window.removeEventListener('resize', onWindowResize);
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerCancel);
      window.removeEventListener('blur', onWindowBlur);
      overlayRoot.removeEventListener('wheel', onOverlayWheel);
      resizeObserver.disconnect();
      observedElements.clear();
      styleObserver.disconnect();
      styleObservedElements.clear();
      dirtyBars.clear();
      pendingScrollSummons.clear();
      activeTransitionCounts.clear();
      if (flushRaf !== null) cancelAnimationFrame(flushRaf);
      if (pointerRaf !== null) cancelAnimationFrame(pointerRaf);
      if (livenessRaf !== null) cancelAnimationFrame(livenessRaf);
      if (livenessTimer !== null) clearInterval(livenessTimer);
      if (suppressClickTimer !== null) clearTimeout(suppressClickTimer);
      for (const entry of [...activeBars.values()]) {
        destroyEntry(entry);
      }
    };
  }, []);

  // Opt out of React Aria's `ariaHideOutside` (`inert`) so scrollbars inside modals remain interactive.
  return createPortal(
    <div ref={rootRef} aria-hidden="true" data-react-aria-top-layer="" className="overlay-scrollbar-root" />,
    document.body,
  );
}
