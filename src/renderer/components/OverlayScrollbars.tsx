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
  /** Cached container size to refresh corner insets only when resized. */
  lastClientW: number;
  lastClientH: number;
  insets: CornerInsets;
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
/** Pixel step used when a wheel event reports line-mode deltas. */
const WHEEL_LINE_PX = 24;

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

function isAxisScrollable(el: HTMLElement, axis: Axis): boolean {
  if (axis === 'y') {
    if (el.clientHeight <= 0 || el.scrollHeight <= el.clientHeight + OVERFLOW_EPSILON) return false;
    return isOverflowScrollable(getComputedStyle(el).overflowY);
  }
  if (el.clientWidth <= 0 || el.scrollWidth <= el.clientWidth + OVERFLOW_EPSILON) return false;
  return isOverflowScrollable(getComputedStyle(el).overflowX);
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

function computeCornerInsets(el: HTMLElement, inner: Rect): CornerInsets {
  const style = getComputedStyle(el);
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
 * or hover expansion.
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

    let drag: DragState | null = null;
    let suppressNextClick = false;
    let suppressClickTimer: ReturnType<typeof setTimeout> | null = null;
    let syncRaf: number | null = null;
    let pointerRaf: number | null = null;
    let pendingPointer: { x: number; y: number; target: EventTarget | null } | null = null;

    const getKey = (el: HTMLElement, axis: Axis): string => {
      let id = elementIds.get(el);
      if (id === undefined) {
        id = nextElementId++;
        elementIds.set(el, id);
      }
      return `${id}:${axis}`;
    };

    const scheduleSync = () => {
      if (syncRaf !== null || activeBars.size === 0) return;
      syncRaf = requestAnimationFrame(runSyncLoop);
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
      if (drag?.entry === entry) drag = null;
      trackToEntry.delete(entry.trackEl);
      entry.trackEl.remove();
      activeBars.delete(entry.key);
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

    const syncEntry = (entry: BarEntry): boolean => {
      const { el, axis } = entry;
      if (!el.isConnected || isOccludedByModal(el) || !isAxisScrollable(el, axis)) {
        destroyEntry(entry);
        return false;
      }

      const inner = getInnerRect(el);
      const visible = getVisibleRect(el, inner);
      if (!visible) {
        destroyEntry(entry);
        return false;
      }

      if (el.clientWidth !== entry.lastClientW || el.clientHeight !== entry.lastClientH) {
        entry.lastClientW = el.clientWidth;
        entry.lastClientH = el.clientHeight;
        entry.insets = computeCornerInsets(el, inner);
      }

      const otherAxis: Axis = axis === 'y' ? 'x' : 'y';
      const hasBothAxes = isAxisScrollable(el, otherAxis);

      let trackLeft: number;
      let trackTop: number;
      let trackWidth: number;
      let trackHeight: number;
      let trackLength: number;
      let viewportSize: number;
      let scrollSize: number;
      let scrollOffset: number;

      if (axis === 'y') {
        if (inner.right > visible.right + 1 || inner.right - HIT_WIDTH < visible.left - 1) {
          destroyEntry(entry);
          return false;
        }
        const topInset = visible.top > inner.top + 1 ? MIN_END_INSET : entry.insets.top;
        const bottomBase = visible.bottom < inner.bottom - 1 ? MIN_END_INSET : entry.insets.bottom;
        const bottomInset = hasBothAxes ? Math.max(bottomBase, HIT_WIDTH) : bottomBase;
        trackLeft = inner.right - HIT_WIDTH;
        trackTop = visible.top + topInset;
        trackWidth = HIT_WIDTH;
        trackHeight = visible.bottom - visible.top - topInset - bottomInset;
        trackLength = trackHeight;
        viewportSize = el.clientHeight;
        scrollSize = el.scrollHeight;
        scrollOffset = el.scrollTop;
      } else {
        if (inner.bottom > visible.bottom + 1 || inner.bottom - HIT_WIDTH < visible.top - 1) {
          destroyEntry(entry);
          return false;
        }
        const leftInset = visible.left > inner.left + 1 ? MIN_END_INSET : entry.insets.left;
        const rightBase = visible.right < inner.right - 1 ? MIN_END_INSET : entry.insets.right;
        const rightInset = hasBothAxes ? Math.max(rightBase, HIT_WIDTH) : rightBase;
        trackLeft = visible.left + leftInset;
        trackTop = inner.bottom - HIT_WIDTH;
        trackWidth = visible.right - visible.left - leftInset - rightInset;
        trackHeight = HIT_WIDTH;
        trackLength = trackWidth;
        viewportSize = el.clientWidth;
        scrollSize = el.scrollWidth;
        scrollOffset = el.scrollLeft;
      }

      if (trackLength <= 8) {
        destroyEntry(entry);
        return false;
      }

      const maxScroll = Math.max(0, scrollSize - viewportSize);
      const minThumb = Math.min(MIN_THUMB_SIZE, trackLength * 0.5);
      const thumbSize = clamp((viewportSize / scrollSize) * trackLength, minThumb, trackLength);
      const travel = Math.max(0, trackLength - thumbSize);
      const ratio = maxScroll > 0 ? clamp(scrollOffset / maxScroll, 0, 1) : 0;
      const thumbOffset = ratio * travel;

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
        if (axis === 'y') thumbStyle.height = `${thumbSize}px`;
        else thumbStyle.width = `${thumbSize}px`;
      }
      if (thumbOffset !== entry.thumbOffset) {
        entry.thumbOffset = thumbOffset;
        thumbStyle.transform =
          axis === 'y' ? `translate3d(0, ${thumbOffset}px, 0)` : `translate3d(${thumbOffset}px, 0, 0)`;
      }

      return true;
    };

    const ensureEntry = (el: HTMLElement, axis: Axis): BarEntry | null => {
      const key = getKey(el, axis);
      const existing = activeBars.get(key);
      if (existing) {
        return syncEntry(existing) ? existing : null;
      }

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
      };

      activeBars.set(key, entry);
      trackToEntry.set(trackEl, entry);
      overlayRoot.appendChild(trackEl);

      if (!syncEntry(entry)) return null;
      // Force initial opacity: 0 frame so newly mounted bars fade in smoothly.
      void trackEl.offsetWidth;
      return entry;
    };

    const summon = (el: HTMLElement, axis: Axis, reason: 'scroll' | 'hover'): BarEntry | null => {
      const entry = ensureEntry(el, axis);
      if (!entry) return null;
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
      scheduleSync();
      return entry;
    };

    const runSyncLoop = () => {
      syncRaf = null;
      if (activeBars.size === 0) return;
      for (const entry of [...activeBars.values()]) {
        syncEntry(entry);
      }
      if (activeBars.size > 0) {
        syncRaf = requestAnimationFrame(runSyncLoop);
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

      let foundY: HTMLElement | null = null;
      let foundX: HTMLElement | null = null;

      let node: Element | null =
        target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
      while (node && node !== document.documentElement) {
        if (node instanceof HTMLElement && !isIgnoredElement(node, overlayRoot) && !isOccludedByModal(node)) {
          const mayY = !foundY && node.clientHeight > 0 && node.scrollHeight > node.clientHeight + OVERFLOW_EPSILON;
          const mayX = !foundX && node.clientWidth > 0 && node.scrollWidth > node.clientWidth + OVERFLOW_EPSILON;
          if (mayY || mayX) {
            const inner = getInnerRect(node);
            if (
              mayY &&
              x >= inner.right - HIT_WIDTH &&
              x <= inner.right &&
              y >= inner.top &&
              y <= inner.bottom &&
              isAxisScrollable(node, 'y')
            ) {
              foundY = node;
            }
            if (
              mayX &&
              y >= inner.bottom - HIT_WIDTH &&
              y <= inner.bottom &&
              x >= inner.left &&
              x <= inner.right &&
              isAxisScrollable(node, 'x')
            ) {
              foundX = node;
            }
            if (foundY && foundX) break;
          }
        }
        node = node.parentElement;
      }

      const hoveredY = foundY ? summon(foundY, 'y', 'hover') : null;
      const hoveredX = foundX ? summon(foundX, 'x', 'hover') : null;
      if (hoveredY) setEntryThumbHovered(hoveredY, isPointOnThumb(hoveredY, x, y));
      if (hoveredX) setEntryThumbHovered(hoveredX, isPointOnThumb(hoveredX, x, y));
      clearHoverExcept(hoveredY, hoveredX);
    };

    const onScroll = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || isIgnoredElement(target, overlayRoot) || isOccludedByModal(target)) {
        return;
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
        const canY = isAxisScrollable(target, 'y');
        const canX = isAxisScrollable(target, 'x');
        if (canY && canX) {
          showY = top > 0 || left === 0;
          showX = left > 0;
        } else {
          showY = canY;
          showX = canX;
        }
      }

      if (showY && isAxisScrollable(target, 'y')) summon(target, 'y', 'scroll');
      if (showX && isAxisScrollable(target, 'x')) summon(target, 'x', 'scroll');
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
      syncEntry(entry);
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
      if (!(event.target instanceof Element) || !overlayRoot.contains(event.target)) return;
      const trackEl = event.target.closest<HTMLDivElement>('.overlay-scrollbar');
      const entry = trackEl ? (trackToEntry.get(trackEl) ?? null) : null;
      if (!entry?.visible) return;

      // Capture on window before document listeners (e.g. React Aria's useInteractOutside) so dragging a scrollbar
      // never closes open modals/popovers, steals focus, or starts text selection.
      event.preventDefault();
      event.stopPropagation();
      if (event.button !== 0) return;
      if (!syncEntry(entry)) return;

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
      scheduleSync();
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
      if (drag && event.pointerId === drag.pointerId) {
        finishDrag(event.clientX, event.clientY);
      }
    };

    const onWindowPointerCancel = (event: PointerEvent) => {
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
      if (drag) finishDrag();
      clearHoverExcept(null, null);
    };

    const onOverlayWheel = (event: WheelEvent) => {
      if (!(event.target instanceof Element)) return;
      const trackEl = event.target.closest<HTMLDivElement>('.overlay-scrollbar');
      const entry = trackEl ? (trackToEntry.get(trackEl) ?? null) : null;
      if (!entry) return;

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
    window.addEventListener('pointerdown', onWindowPointerDown, true);
    window.addEventListener('mousedown', onWindowMouseDown, true);
    window.addEventListener('click', onWindowClick, true);
    window.addEventListener('pointermove', onWindowPointerMove, { passive: true });
    window.addEventListener('pointerup', onWindowPointerUp, { passive: true });
    window.addEventListener('pointercancel', onWindowPointerCancel, { passive: true });
    window.addEventListener('blur', onWindowBlur, { passive: true });
    overlayRoot.addEventListener('wheel', onOverlayWheel, { passive: false });

    return () => {
      document.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('pointerleave', onPointerLeaveWindow);
      window.removeEventListener('pointerdown', onWindowPointerDown, true);
      window.removeEventListener('mousedown', onWindowMouseDown, true);
      window.removeEventListener('click', onWindowClick, true);
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerCancel);
      window.removeEventListener('blur', onWindowBlur);
      overlayRoot.removeEventListener('wheel', onOverlayWheel);
      if (syncRaf !== null) cancelAnimationFrame(syncRaf);
      if (pointerRaf !== null) cancelAnimationFrame(pointerRaf);
      if (suppressClickTimer !== null) clearTimeout(suppressClickTimer);
      for (const entry of [...activeBars.values()]) {
        destroyEntry(entry);
      }
    };
  }, []);

  return createPortal(<div ref={rootRef} aria-hidden="true" className="overlay-scrollbar-root" />, document.body);
}
