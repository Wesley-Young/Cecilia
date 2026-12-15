import type { QzoneFeed } from '@acidify/cecilia-core/model/qzone';
import { useSyncExternalStore } from 'react';

export type QzoneTarget =
  | { kind: 'friends' }
  | { kind: 'recommended' }
  | { kind: 'self' }
  | { kind: 'user'; uin: number; name?: string | undefined; promote?: boolean | undefined }
  | { kind: 'detail'; feed: QzoneFeed; focusComments?: boolean | undefined };

export const qzoneSections = ['friends', 'recommended', 'self'] as const;
export const qzoneSectionNames = {
  friends: '好友动态',
  recommended: '空友爱看',
  self: '我的空间',
} satisfies Record<Exclude<QzoneTarget['kind'], 'user' | 'detail'>, string>;

export interface RecentQzoneSpace {
  uin: number;
  name: string;
}

interface StoredRecentSpace extends RecentQzoneSpace {
  visitedAt: number;
}

interface QzoneHistoryEntry {
  target: QzoneTarget;
  scrollTop: number;
}

export type QzoneTransition = 'none' | 'up' | 'down' | 'forward' | 'back' | 'view';

export interface QzoneState {
  target: QzoneTarget;
  recentSpaces: readonly RecentQzoneSpace[];
  /** Monotonic counter incremented on every navigation so views know when to restore or reset scroll position. */
  navigationSeq: number;
  /** Scroll offset to restore for the current `navigationSeq`. */
  restoreScrollTop: number;
  /** Directional motion hint for the latest navigation, matching Cecilia's sidebar and hierarchy transitions. */
  transition: QzoneTransition;
  canGoBack: boolean;
}

const maxRecentSpaces = 16;
const maxHistoryEntries = 20;
const recentStoragePrefix = 'cecilia:qzone-recent:';

let currentAccountUin: number | null = null;
const scrollPositions = new Map<string, number>();
let historyStack: QzoneHistoryEntry[] = [];
let recentEntries: StoredRecentSpace[] = [];
let visitClock = 0;

let state: QzoneState = {
  target: { kind: 'friends' },
  recentSpaces: [],
  navigationSeq: 0,
  restoreScrollTop: 0,
  transition: 'none',
  canGoBack: false,
};

const listeners = new Set<() => void>();
let qzoneOpener: (() => void) | undefined;

export function qzoneTargetKey(target: QzoneTarget): string {
  if (target.kind === 'user') return `user:${target.uin}`;
  if (target.kind === 'detail') return `detail:${target.feed.id}`;
  return target.kind;
}

function sameTarget(a: QzoneTarget, b: QzoneTarget): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'user' && b.kind === 'user') return a.uin === b.uin;
  if (a.kind === 'detail' && b.kind === 'detail') return a.feed.id === b.feed.id;
  return true;
}

function sidebarOrderIndex(target: QzoneTarget, entries: readonly StoredRecentSpace[]): number {
  if (target.kind === 'detail') return -1;
  if (target.kind !== 'user') return qzoneSections.indexOf(target.kind);
  const index = entries.findIndex((item) => item.uin === target.uin);
  return index >= 0 ? qzoneSections.length + index : -1;
}

function verticalTransition(
  from: QzoneTarget,
  to: QzoneTarget,
  entries: readonly StoredRecentSpace[],
): QzoneTransition {
  if (sameTarget(from, to)) return 'none';
  const prevIndex = sidebarOrderIndex(from, entries);
  const nextIndex = sidebarOrderIndex(to, entries);
  if (prevIndex >= 0 && nextIndex >= 0 && prevIndex !== nextIndex) {
    // Moving down the sidebar raises the new feed up into place; moving up drops it down (matches MainView/MessageList).
    return nextIndex > prevIndex ? 'up' : 'down';
  }
  return 'view';
}

function recentStorageKey(accountUin: number): string {
  return `${recentStoragePrefix}${accountUin}`;
}

function readRecentEntries(accountUin: number | null): StoredRecentSpace[] {
  if (accountUin === null) return [];
  try {
    const raw = localStorage.getItem(recentStorageKey(accountUin));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<number>();
    const items: RecentQzoneSpace[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const record = entry as Record<string, unknown>;
      const uin = typeof record.uin === 'number' && Number.isSafeInteger(record.uin) ? record.uin : 0;
      const name = typeof record.name === 'string' ? record.name.trim() : '';
      if (uin <= 0 || uin === accountUin || seen.has(uin)) continue;
      seen.add(uin);
      items.push({ uin, name: name || String(uin) });
      if (items.length >= maxRecentSpaces) break;
    }
    const baseClock = visitClock;
    visitClock += items.length;
    return items.map((item, index) => ({
      ...item,
      visitedAt: baseClock + (items.length - index),
    }));
  } catch {
    return [];
  }
}

function toPublicRecentSpaces(entries: readonly StoredRecentSpace[]): RecentQzoneSpace[] {
  return entries.map(({ uin, name }) => ({ uin, name }));
}

function writeRecentEntries(accountUin: number | null, entries: readonly StoredRecentSpace[]): void {
  if (accountUin === null) return;
  try {
    // Persist sorted by true recency so the next session reflects the latest visits without jumping mid-browse.
    const sorted = [...entries].sort((a, b) => b.visitedAt - a.visitedAt).map(({ uin, name }) => ({ uin, name }));
    localStorage.setItem(recentStorageKey(accountUin), JSON.stringify(sorted));
  } catch {
    // Ignore storage quota or access errors.
  }
}

function emit() {
  for (const listener of listeners) listener();
}

function setState(next: QzoneState) {
  state = next;
  emit();
}

/** Routes Qzone CDN image URLs through the main-process `/qzone-media` proxy while leaving mock `data:` URIs intact. */
export function qzoneMediaUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('data:image/')) return rawUrl;
  return `/qzone-media?url=${encodeURIComponent(rawUrl)}`;
}

export function registerQzoneOpener(opener: () => void): () => void {
  qzoneOpener = opener;
  return () => {
    if (qzoneOpener === opener) qzoneOpener = undefined;
  };
}

export function useQzoneState(): QzoneState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => state,
  );
}

/** Records the latest scroll offset of the active Qzone feed list so returning to it restores position. */
export function saveQzoneScrollTop(target: QzoneTarget, scrollTop: number): void {
  scrollPositions.set(qzoneTargetKey(target), Math.max(0, scrollTop));
}

export function getQzoneScrollTop(target: QzoneTarget): number {
  return scrollPositions.get(qzoneTargetKey(target)) ?? 0;
}

/** Binds Qzone recent-spaces persistence to the active signed-in account and resets transient state on account switch. */
export function setQzoneAccount(accountUin: number | null): void {
  if (accountUin === currentAccountUin) return;
  currentAccountUin = accountUin;
  scrollPositions.clear();
  historyStack = [];
  recentEntries = readRecentEntries(accountUin);
  setState({
    target: { kind: 'friends' },
    recentSpaces: toPublicRecentSpaces(recentEntries),
    navigationSeq: state.navigationSeq + 1,
    restoreScrollTop: 0,
    transition: 'none',
    canGoBack: false,
  });
}

export function selectQzoneSection(kind: (typeof qzoneSections)[number]) {
  const next = { kind };
  const restoreScrollTop = sameTarget(state.target, next) ? 0 : getQzoneScrollTop(next);
  const transition = verticalTransition(state.target, next, recentEntries);
  historyStack = [];
  setState({
    ...state,
    target: next,
    navigationSeq: state.navigationSeq + 1,
    restoreScrollTop,
    transition,
    canGoBack: false,
  });
}

export function recordRecentQzoneSpace(uin: number, name?: string, options?: { promote?: boolean }) {
  if (uin <= 0 || (currentAccountUin !== null && uin === currentAccountUin)) return;
  const displayName = name?.trim() || String(uin);
  const promote = options?.promote ?? true;
  const visitedAt = ++visitClock;
  const existingIndex = recentEntries.findIndex((item) => item.uin === uin);

  let nextEntries: StoredRecentSpace[];
  if (existingIndex >= 0 && !promote) {
    // Keep the visible order stable when clicking inside the "最近访问" list so rows never jump under the pointer.
    nextEntries = recentEntries.map((item, index) =>
      index === existingIndex ? { uin, name: displayName, visitedAt } : item,
    );
  } else {
    nextEntries = [{ uin, name: displayName, visitedAt }, ...recentEntries.filter((item) => item.uin !== uin)];
    while (nextEntries.length > maxRecentSpaces) {
      let oldestIndex = nextEntries.length - 1;
      for (let i = nextEntries.length - 2; i >= 1; i -= 1) {
        if ((nextEntries[i]?.visitedAt ?? 0) < (nextEntries[oldestIndex]?.visitedAt ?? 0)) {
          oldestIndex = i;
        }
      }
      nextEntries.splice(oldestIndex, 1);
    }
  }
  recentEntries = nextEntries;
  writeRecentEntries(currentAccountUin, recentEntries);
  setState({
    ...state,
    recentSpaces: toPublicRecentSpaces(recentEntries),
  });
}

export function removeRecentQzoneSpace(uin: number) {
  if (!recentEntries.some((item) => item.uin === uin)) return;
  recentEntries = recentEntries.filter((item) => item.uin !== uin);
  writeRecentEntries(currentAccountUin, recentEntries);
  setState({
    ...state,
    recentSpaces: toPublicRecentSpaces(recentEntries),
  });
}

export function selectQzoneUser(uin: number, name?: string, options?: { promote?: boolean }) {
  if (currentAccountUin !== null && uin === currentAccountUin) {
    const selfTarget: QzoneTarget = { kind: 'self' };
    const alreadySelf = sameTarget(state.target, selfTarget);
    if (!alreadySelf) {
      historyStack = [...historyStack, { target: state.target, scrollTop: getQzoneScrollTop(state.target) }].slice(
        -maxHistoryEntries,
      );
    }
    scrollPositions.set(qzoneTargetKey(selfTarget), 0);
    setState({
      ...state,
      target: selfTarget,
      navigationSeq: state.navigationSeq + 1,
      restoreScrollTop: 0,
      transition: alreadySelf ? 'none' : 'forward',
      canGoBack: historyStack.length > 0,
    });
    return;
  }

  const displayName = name?.trim() || String(uin);
  const promote = options?.promote ?? true;
  const nextTarget: QzoneTarget = { kind: 'user', uin, name: displayName, promote };
  const transition: QzoneTransition = sameTarget(state.target, nextTarget)
    ? 'none'
    : !promote
      ? verticalTransition(state.target, nextTarget, recentEntries)
      : 'forward';
  if (!sameTarget(state.target, nextTarget)) {
    historyStack = [...historyStack, { target: state.target, scrollTop: getQzoneScrollTop(state.target) }].slice(
      -maxHistoryEntries,
    );
  }
  scrollPositions.set(qzoneTargetKey(nextTarget), 0);
  setState({
    ...state,
    target: nextTarget,
    navigationSeq: state.navigationSeq + 1,
    restoreScrollTop: 0,
    transition,
    canGoBack: historyStack.length > 0,
  });
}

export function selectQzoneFeed(feed: QzoneFeed, options?: { focusComments?: boolean }) {
  const nextTarget: QzoneTarget = {
    kind: 'detail',
    feed,
    ...(options?.focusComments ? { focusComments: true } : {}),
  };
  const alreadyOpen = sameTarget(state.target, nextTarget);
  if (!alreadyOpen) {
    historyStack = [...historyStack, { target: state.target, scrollTop: getQzoneScrollTop(state.target) }].slice(
      -maxHistoryEntries,
    );
  }
  scrollPositions.set(qzoneTargetKey(nextTarget), 0);
  setState({
    ...state,
    target: nextTarget,
    navigationSeq: state.navigationSeq + 1,
    restoreScrollTop: 0,
    transition: alreadyOpen ? 'none' : 'forward',
    canGoBack: historyStack.length > 0,
  });
}

/** Navigates back to the previous Qzone view (falling back to friend timeline) and restores its saved scroll offset. */
export function goBackQzone() {
  const previous = historyStack.at(-1);
  if (previous) {
    historyStack = historyStack.slice(0, -1);
    scrollPositions.set(qzoneTargetKey(previous.target), previous.scrollTop);
    setState({
      ...state,
      target: previous.target,
      navigationSeq: state.navigationSeq + 1,
      restoreScrollTop: previous.scrollTop,
      transition: 'back',
      canGoBack: historyStack.length > 0,
    });
    return;
  }
  const fallback: QzoneTarget = { kind: 'friends' };
  setState({
    ...state,
    target: fallback,
    navigationSeq: state.navigationSeq + 1,
    restoreScrollTop: getQzoneScrollTop(fallback),
    transition: sameTarget(state.target, fallback) ? 'none' : 'back',
    canGoBack: false,
  });
}

export function openQzoneView(target?: QzoneTarget) {
  if (target?.kind === 'user') {
    selectQzoneUser(target.uin, target.name);
  } else if (target?.kind === 'detail') {
    selectQzoneFeed(target.feed, { focusComments: target.focusComments });
  } else if (target) {
    selectQzoneSection(target.kind);
  }
  qzoneOpener?.();
}

export function resetQzoneState() {
  scrollPositions.clear();
  historyStack = [];
  recentEntries = readRecentEntries(currentAccountUin);
  setState({
    target: { kind: 'friends' },
    recentSpaces: toPublicRecentSpaces(recentEntries),
    navigationSeq: state.navigationSeq + 1,
    restoreScrollTop: 0,
    transition: 'none',
    canGoBack: false,
  });
}
