import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

// Shared window focus / document visibility store so every animated face listens through one set of handlers.
let windowFocused = typeof document === 'undefined' ? true : document.hasFocus();
let windowActive = typeof document === 'undefined' ? true : windowFocused && document.visibilityState === 'visible';
const windowListeners = new Set<() => void>();
let windowAttached = false;

function syncWindowActive() {
  const next = windowFocused && document.visibilityState === 'visible';
  if (next === windowActive) return;
  windowActive = next;
  for (const listener of windowListeners) listener();
}

function onWindowFocus() {
  windowFocused = true;
  syncWindowActive();
}

function onWindowBlur() {
  windowFocused = false;
  syncWindowActive();
}

function attachWindowListeners() {
  if (windowAttached || typeof window === 'undefined' || typeof document === 'undefined') return;
  windowAttached = true;
  windowFocused = document.hasFocus();
  windowActive = windowFocused && document.visibilityState === 'visible';
  window.addEventListener('focus', onWindowFocus);
  window.addEventListener('blur', onWindowBlur);
  document.addEventListener('visibilitychange', syncWindowActive);
}

function detachWindowListeners() {
  if (!windowAttached || typeof window === 'undefined' || typeof document === 'undefined') return;
  windowAttached = false;
  window.removeEventListener('focus', onWindowFocus);
  window.removeEventListener('blur', onWindowBlur);
  document.removeEventListener('visibilitychange', syncWindowActive);
}

const noopSubscribe = () => () => {};
const getWindowActive = () => windowActive;
const getFalse = () => false;

function subscribeWindowActive(onChange: () => void) {
  windowListeners.add(onChange);
  attachWindowListeners();
  syncWindowActive();
  return () => {
    windowListeners.delete(onChange);
    if (windowListeners.size === 0) detachWindowListeners();
  };
}

/** Whether the window is both visible and focused; animations pause whenever this turns false. */
export function useWindowActive(enabled = true): boolean {
  return useSyncExternalStore(enabled ? subscribeWindowActive : noopSubscribe, enabled ? getWindowActive : getFalse);
}

// Shared IntersectionObserver across all animated elements; root: null intersects ancestor scroll containers too.
const viewportCallbacks = new WeakMap<Element, (visible: boolean) => void>();
let viewportObserver: IntersectionObserver | undefined;

function getViewportObserver(): IntersectionObserver | undefined {
  if (typeof IntersectionObserver === 'undefined') return undefined;
  viewportObserver ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      viewportCallbacks.get(entry.target)?.(entry.isIntersecting);
    }
  });
  return viewportObserver;
}

/**
 * Tracks whether the element attached to the returned callback ref intersects the visible viewport (including
 * scrollable ancestors like `VList` or `ForwardViewer`). Pass `enabled = false` for static previews to skip
 * observer registration entirely.
 */
export function useInViewport(enabled = true): [boolean, (node: Element | null) => void] {
  const [inViewport, setInViewport] = useState(() => !enabled || typeof IntersectionObserver === 'undefined');
  const observed = useRef<Element | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const unobserveCurrent = useCallback(() => {
    const current = observed.current;
    if (!current) return;
    viewportObserver?.unobserve(current);
    viewportCallbacks.delete(current);
    observed.current = null;
  }, []);

  const ref = useCallback(
    (node: Element | null) => {
      if (observed.current === node) return;
      unobserveCurrent();
      if (!node) return;
      observed.current = node;
      if (!enabledRef.current) return;
      const io = getViewportObserver();
      if (!io) {
        setInViewport(true);
        return;
      }
      viewportCallbacks.set(node, setInViewport);
      io.observe(node);
    },
    [unobserveCurrent],
  );

  useEffect(() => {
    const current = observed.current;
    if (!enabled) {
      if (current) {
        viewportObserver?.unobserve(current);
        viewportCallbacks.delete(current);
      }
      return;
    }
    if (!current) return;
    const io = getViewportObserver();
    if (!io) {
      setInViewport(true);
      return;
    }
    viewportCallbacks.set(current, setInViewport);
    io.observe(current);
    return () => {
      io.unobserve(current);
      viewportCallbacks.delete(current);
    };
  }, [enabled]);

  useEffect(() => unobserveCurrent, [unobserveCurrent]);

  return [enabled && inViewport, ref];
}
