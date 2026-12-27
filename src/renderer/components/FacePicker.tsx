import {
  type FaceDetail,
  faceLabel,
  faceSummary,
  isFaceActiveAt,
  isFaceVisibleInPicker,
  normalizeFaceTimestamp,
  type SystemFaceCatalog,
  type SystemFacePanel,
} from '@acidify/cecilia-core/model/face';
import { Button, Chip, Popover, SearchField, Spinner } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { Clock, Smile, WandSparkles } from 'lucide-react';
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { faceLottieQueryOptions, LottieAnimation } from '@/components/FaceView';
import {
  faceAdvInput,
  faceBaseInput,
  getRecentNormalFaces,
  recordRecentNormalFace,
  useFaceDetail,
  useRecentNormalFaces,
} from '@/lib/faces';
import { useReducedMotion } from '@/lib/media';
import { core, errorMessage, queryClient, shell } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

export { getRecentNormalFaces, recordRecentNormalFace, useRecentNormalFaces };

const numericId = /^\d+$/;
/** Brief delay before fetching uncached animated assets on pointer sweep. */
const hoverFetchDelayMs = 80;

interface RecentStore {
  get: () => readonly number[];
  record: (faceId: number) => void;
  useRecent: () => readonly number[];
}

function createRecentStore(storageKey: string, limit: number): RecentStore {
  const listeners = new Set<() => void>();

  const read = (): readonly number[] => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      const ids: number[] = [];
      for (const item of parsed) {
        if (typeof item === 'number' && Number.isInteger(item) && item >= 0 && !ids.includes(item)) {
          ids.push(item);
          if (ids.length >= limit) break;
        }
      }
      return ids;
    } catch {
      return [];
    }
  };

  let current: readonly number[] = read();

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    get() {
      return current;
    },
    record(faceId: number) {
      const next = [faceId, ...current.filter((id) => id !== faceId)].slice(0, limit);
      current = next;
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // Keep the in-memory list when storage is unavailable.
      }
      for (const listener of listeners) listener();
    },
    useRecent() {
      return useSyncExternalStore(subscribe, () => current);
    },
  };
}

const recentNormalFaces: RecentStore = {
  get: getRecentNormalFaces,
  record: recordRecentNormalFace,
  useRecent: useRecentNormalFaces,
};
const recentSuperFaces = createRecentStore('cecilia:recent-super-faces', 5);

export interface FaceItem {
  faceId: number;
  label: string;
  summary: string;
  searchNames: readonly string[];
  /** Exact `FaceDetail` from the owning panel group when built from `SystemFaceCatalog`. */
  detail?: FaceDetail;
}

export interface FaceSection {
  id: string;
  /** Server-provided group name, or empty string when unnamed. */
  name: string;
  isLimited: boolean;
  /** Normalized Unix timestamp in seconds when this group expires, or 0 when unbounded. */
  endTime: number;
  items: FaceItem[];
}

function collectPanelSections(
  panel: SystemFacePanel | undefined,
  accept: (detail: FaceDetail) => boolean,
  options: { nowSec: number; maxFaceId?: number },
): FaceSection[] {
  if (!panel) return [];
  const { nowSec, maxFaceId } = options;
  const sections: FaceSection[] = [];
  for (const [index, group] of panel.groups.entries()) {
    if (!isFaceActiveAt(group, nowSec)) continue;
    const items: FaceItem[] = [];
    const seen = new Set<number>();
    for (const detail of group.emojis) {
      if (!numericId.test(detail.qSid) || !isFaceVisibleInPicker(detail, nowSec) || !accept(detail)) continue;
      const faceId = Number(detail.qSid);
      if (!Number.isSafeInteger(faceId) || (maxFaceId !== undefined && faceId > maxFaceId) || seen.has(faceId)) {
        continue;
      }
      seen.add(faceId);
      const label = faceLabel(detail);
      items.push({
        faceId,
        label,
        summary: faceSummary(detail),
        searchNames: [label, ...detail.emojiNameAlias],
        detail,
      });
    }
    if (items.length === 0) continue;
    sections.push({
      id: `group-${index}`,
      name: group.groupName.trim(),
      isLimited: group.groupType === 'limited-emoji',
      endTime: normalizeFaceTimestamp(group.endTime),
      items,
    });
  }
  return sections;
}

/** Flattens panel sections into a deduplicated item list preserving first-seen server order. */
export function flattenFaceSections(sections: readonly FaceSection[]): FaceItem[] {
  const items: FaceItem[] = [];
  const seen = new Set<number>();
  for (const section of sections) {
    for (const item of section.items) {
      if (seen.has(item.faceId)) continue;
      seen.add(item.faceId);
      items.push(item);
    }
  }
  return items;
}

/** Extracts visible, active normal-panel groups in the server's catalog order. */
export function toNormalFaceSections(
  catalog: SystemFaceCatalog | undefined,
  options?: { maxFaceId?: number; nowSec?: number },
): FaceSection[] {
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  return collectPanelSections(catalog?.normalPanel, (detail) => Boolean(detail.baseUrl), {
    nowSec,
    maxFaceId: options?.maxFaceId,
  });
}

/** Extracts visible, active small-sendable faces from `normalPanel` in the server's catalog order. */
export function toNormalFaceItems(
  catalog: SystemFaceCatalog | undefined,
  maxFaceId?: number,
  nowSec?: number,
): FaceItem[] {
  return flattenFaceSections(toNormalFaceSections(catalog, { maxFaceId, nowSec }));
}

/** Extracts visible, active super-panel groups with playable sticker metadata in the server's catalog order. */
function toSuperFaceSections(catalog: SystemFaceCatalog | undefined, nowSec: number): FaceSection[] {
  return collectPanelSections(
    catalog?.superPanel,
    (detail) => Boolean(detail.advUrl || detail.baseUrl) && detail.aniStickerType > 0 && detail.aniStickerId > 0,
    { nowSec },
  );
}

function formatShortExpiry(endTime: number, nowSec: number): string {
  const remaining = endTime - nowSec;
  if (remaining < 3600) return '即将截止';
  if (remaining < 24 * 3600) return `剩 ${Math.max(1, Math.floor(remaining / 3600))} 小时`;
  const end = new Date(endTime * 1000);
  const now = new Date(nowSec * 1000);
  const month = end.getMonth() + 1;
  const day = end.getDate();
  if (end.getFullYear() !== now.getFullYear()) {
    return `至 ${end.getFullYear()}/${month}/${day}`;
  }
  return `至 ${month}月${day}日`;
}

function formatExactExpiry(endTime: number): string {
  const date = new Date(endTime * 1000);
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `有效至 ${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

export function FaceSectionHeader({
  label,
  isLimited = false,
  endTime = 0,
  nowSec,
  first = false,
}: {
  label: string;
  isLimited?: boolean;
  endTime?: number;
  nowSec?: number;
  first?: boolean;
}) {
  const showLimitedChip = isLimited && !label.includes('限');
  const expiry = endTime > 0 && nowSec !== undefined && endTime > nowSec ? formatShortExpiry(endTime, nowSec) : null;
  return (
    <div className={`flex items-center justify-between gap-2 px-1 pb-1 ${first ? 'pt-0.5' : 'pt-2.5'}`}>
      <div className="flex min-w-0 items-center gap-1.5">
        <p className="truncate font-medium text-[11px] text-muted">{label}</p>
        {showLimitedChip && (
          <Chip size="sm" variant="soft" color="warning" className="h-4 shrink-0 px-1.5 text-[10px]">
            限时
          </Chip>
        )}
      </div>
      {expiry && (
        <span
          title={formatExactExpiry(endTime)}
          className="flex shrink-0 items-center gap-1 text-[11px] text-muted tabular-nums"
        >
          <Clock aria-hidden="true" className="size-3" />
          {expiry}
        </span>
      )}
    </div>
  );
}

export type ObserveVisibility = (element: Element, onVisible: () => void) => () => void;

export function useVisibilityObserver(open: boolean, scrollRoot: HTMLDivElement | null): ObserveVisibility {
  const callbacksRef = useRef(new Map<Element, () => void>());
  const observerRef = useRef<IntersectionObserver | null>(null);

  useEffect(() => {
    if (!open || !scrollRoot) return;
    const callbacks = callbacksRef.current;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const notify = callbacks.get(entry.target);
          if (notify) {
            callbacks.delete(entry.target);
            observer.unobserve(entry.target);
            notify();
          }
        }
      },
      { root: scrollRoot, rootMargin: '96px' },
    );
    observerRef.current = observer;
    for (const element of callbacks.keys()) observer.observe(element);
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [open, scrollRoot]);

  return useCallback<ObserveVisibility>((element, onVisible) => {
    callbacksRef.current.set(element, onVisible);
    observerRef.current?.observe(element);
    return () => {
      callbacksRef.current.delete(element);
      observerRef.current?.unobserve(element);
    };
  }, []);
}

export function useLazyFacePreview(
  faceId: number,
  preferLarge: boolean,
  observe: ObserveVisibility,
  providedDetail?: FaceDetail,
) {
  const elementRef = useRef<HTMLButtonElement>(null);
  const lookedUp = useFaceDetail(providedDetail ? null : faceId);
  const detail = providedDetail ?? lookedUp.detail;
  const detailPending = providedDetail ? false : lookedUp.isPending;
  const baseInput = faceBaseInput(detail);
  const [visible, setVisible] = useState(
    () => Boolean(detail?.baseUrl) && queryClient.getQueryData(shell.media.faceBase.queryKey(baseInput)) !== undefined,
  );
  const [brokenSrcs, setBrokenSrcs] = useState<readonly string[]>([]);

  useEffect(() => {
    if (visible) return;
    const element = elementRef.current;
    if (!element) return;
    return observe(element, () => setVisible(true));
  }, [visible, observe]);

  const baseQuery = useQuery(
    shell.media.faceBase.queryOptions(baseInput, { enabled: visible && Boolean(detail?.baseUrl) }),
  );
  const candidates = preferLarge
    ? [baseQuery.data?.largePng, baseQuery.data?.png]
    : [baseQuery.data?.png, baseQuery.data?.largePng];
  const src =
    candidates.find(
      (candidate): candidate is string =>
        typeof candidate === 'string' && candidate.length > 0 && !brokenSrcs.includes(candidate),
    ) ?? null;
  const loading = !src && (!visible || detailPending || (Boolean(detail?.baseUrl) && baseQuery.isPending));
  const isBroken = (candidate: string | null | undefined): candidate is string =>
    typeof candidate === 'string' && brokenSrcs.includes(candidate);
  const markBroken = (broken: string) =>
    setBrokenSrcs((previous) => (previous.includes(broken) ? previous : [...previous, broken]));

  return { elementRef, detail, src, loading, isBroken, markBroken };
}

function NormalFaceCell({
  item,
  observe,
  onPick,
}: {
  item: FaceItem;
  observe: ObserveVisibility;
  onPick: (item: FaceItem, keepOpen: boolean) => void;
}) {
  const { elementRef, src, loading, markBroken } = useLazyFacePreview(item.faceId, false, observe, item.detail);
  return (
    <button
      ref={elementRef}
      type="button"
      data-face-cell
      title={item.label}
      aria-label={item.label}
      onClick={(event) => onPick(item, event.shiftKey)}
      className="flex aspect-square w-full cursor-pointer items-center justify-center rounded-lg outline-none face-pop hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
    >
      {src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          decoding="async"
          onError={() => markBroken(src)}
          className="size-6 object-contain"
        />
      ) : loading ? (
        <span aria-hidden="true" className="size-6 rounded-full bg-default" />
      ) : (
        <span className="max-w-full truncate px-0.5 text-[10px] text-muted">{item.label}</span>
      )}
    </button>
  );
}

function SuperFaceCell({
  item,
  observe,
  onPick,
}: {
  item: FaceItem;
  observe: ObserveVisibility;
  onPick: (item: FaceItem, keepOpen: boolean) => void;
}) {
  const { faceId } = item;
  const reducedMotion = useReducedMotion();
  const { elementRef, detail, src, loading, isBroken, markBroken } = useLazyFacePreview(
    faceId,
    true,
    observe,
    item.detail,
  );
  const [hovered, setHovered] = useState(false);
  const [brokenLottieUrl, setBrokenLottieUrl] = useState<string | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  const advInput = faceAdvInput(detail);
  const animate = hovered && !reducedMotion;
  const advQuery = useQuery(
    shell.media.faceAdv.queryOptions(advInput, { enabled: animate && Boolean(detail?.advUrl) }),
  );
  const lottieUrl = animate ? (advQuery.data?.lottie ?? null) : null;
  const lottieQuery = useQuery(faceLottieQueryOptions(lottieUrl, animate));
  const lottieData =
    animate && lottieUrl && brokenLottieUrl !== lottieUrl && lottieQuery.data ? lottieQuery.data : null;
  const advApng = animate ? (advQuery.data?.apng ?? null) : null;
  const previewSrc = advApng && !isBroken(advApng) ? advApng : src;

  const onMouseEnter = () => {
    clearTimeout(hoverTimer.current);
    if (detail?.advUrl && queryClient.getQueryData(shell.media.faceAdv.queryKey(advInput)) !== undefined) {
      setHovered(true);
      return;
    }
    hoverTimer.current = setTimeout(() => setHovered(true), hoverFetchDelayMs);
  };

  const onMouseLeave = () => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = undefined;
    setHovered(false);
  };

  return (
    <button
      ref={elementRef}
      type="button"
      data-face-cell
      title={item.label}
      aria-label={item.label}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onClick={() => onPick(item, false)}
      className="flex w-full min-w-0 cursor-pointer flex-col items-center gap-0.5 rounded-lg px-0.5 py-1 outline-none face-pop hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
    >
      <span className="flex h-9 w-full items-center justify-center">
        {lottieData ? (
          <LottieAnimation data={lottieData} playing onError={() => setBrokenLottieUrl(lottieUrl)} />
        ) : previewSrc ? (
          <img
            src={previewSrc}
            alt=""
            draggable={false}
            decoding="async"
            onError={() => markBroken(previewSrc)}
            className="h-9 max-w-full object-contain"
          />
        ) : loading ? (
          <span aria-hidden="true" className="size-8 rounded-lg bg-default" />
        ) : (
          <WandSparkles aria-hidden="true" className="size-5 text-muted" />
        )}
      </span>
      <span className="max-w-full truncate text-[10px] text-muted leading-3.5">{item.label}</span>
    </button>
  );
}

/** Moves keyboard focus across face cells within and across sections, returning to the search field from the top row. */
export function moveGridFocus(
  event: KeyboardEvent<HTMLDivElement>,
  container: HTMLDivElement,
  searchInput: HTMLInputElement | null,
  columns: number,
) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
    return;
  }
  const active = document.activeElement;
  if (!(active instanceof HTMLButtonElement) || !active.hasAttribute('data-face-cell')) return;
  const grids = [...container.querySelectorAll<HTMLElement>('[data-face-grid]')];
  const currentGrid = active.closest<HTMLElement>('[data-face-grid]');
  const gridIndex = currentGrid ? grids.indexOf(currentGrid) : -1;
  if (gridIndex === -1 || !currentGrid) return;

  const cells = [...currentGrid.querySelectorAll<HTMLButtonElement>('[data-face-cell]')];
  const index = cells.indexOf(active);
  if (index === -1) return;

  event.preventDefault();
  if (event.key === 'ArrowRight') {
    const next = cells[index + 1] ?? grids[gridIndex + 1]?.querySelector<HTMLButtonElement>('[data-face-cell]');
    next?.focus();
    return;
  }
  if (event.key === 'ArrowLeft') {
    const prev = cells[index - 1];
    if (prev) {
      prev.focus();
      return;
    }
    const prevGrid = grids[gridIndex - 1];
    const prevCells = prevGrid ? [...prevGrid.querySelectorAll<HTMLButtonElement>('[data-face-cell]')] : [];
    prevCells.at(-1)?.focus();
    return;
  }
  const col = index % columns;
  if (event.key === 'ArrowDown') {
    const below = cells[index + columns];
    if (below) {
      below.focus();
      return;
    }
    const nextGrid = grids[gridIndex + 1];
    if (!nextGrid) return;
    const nextCells = [...nextGrid.querySelectorAll<HTMLButtonElement>('[data-face-cell]')];
    (nextCells[Math.min(col, nextCells.length - 1)] ?? nextCells[0])?.focus();
    return;
  }
  if (event.key === 'ArrowUp') {
    if (index >= columns) {
      cells[index - columns]?.focus();
      return;
    }
    const prevGrid = grids[gridIndex - 1];
    if (!prevGrid) {
      searchInput?.focus();
      return;
    }
    const prevCells = [...prevGrid.querySelectorAll<HTMLButtonElement>('[data-face-cell]')];
    const lastRowStart = Math.floor((prevCells.length - 1) / columns) * columns;
    (prevCells[Math.min(lastRowStart + col, prevCells.length - 1)] ?? prevCells.at(-1))?.focus();
  }
}

interface PickerShellProps {
  disabled: boolean;
  placement?: 'top start' | 'top end';
  icon: ReactNode;
  triggerLabel: string;
  dialogLabel: string;
  searchPlaceholder: string;
  allSectionLabel: string;
  emptyCatalogText: string;
  emptySearchText: string;
  columns: number;
  gridClass: string;
  recentStore: RecentStore;
  selectSections: (catalog: SystemFaceCatalog | undefined, nowSec: number) => FaceSection[];
  renderCell: (props: {
    key: string;
    item: FaceItem;
    observe: ObserveVisibility;
    onPick: (item: FaceItem, keepOpen: boolean) => void;
  }) => ReactNode;
  onPickItem: (item: FaceItem, keepOpen: boolean) => void;
}

function FacePickerShell({
  disabled,
  placement = 'top end',
  icon,
  triggerLabel,
  dialogLabel,
  searchPlaceholder,
  allSectionLabel,
  emptyCatalogText,
  emptySearchText,
  columns,
  gridClass,
  recentStore,
  selectSections,
  renderCell,
  onPickItem,
}: PickerShellProps) {
  const [open, setOpen] = useState(false);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [query, setQuery] = useState('');
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  const observe = useVisibilityObserver(open, scrollRoot);
  const catalogQuery = useQuery(core.faces.catalog.queryOptions(undefined, { enabled: open }));
  const sections = useMemo(
    () => selectSections(catalogQuery.data, nowSec),
    [catalogQuery.data, nowSec, selectSections],
  );
  const items = useMemo(() => flattenFaceSections(sections), [sections]);
  const byId = useMemo(() => new Map(items.map((item) => [item.faceId, item])), [items]);
  const recentIds = recentStore.useRecent();
  const recentItems = useMemo(
    () =>
      recentIds.flatMap((id) => {
        const item = byId.get(id);
        return item ? [item] : [];
      }),
    [recentIds, byId],
  );

  const searching = query.trim() !== '';
  const searchIndex = useMemo(
    () => (searching ? new SearchIndex(items, (item) => ({ names: item.searchNames })) : undefined),
    [searching, items],
  );
  const filtered = useMemo(() => (searchIndex ? searchIndex.search(query) : items), [searchIndex, query, items]);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      setNowSec(Math.floor(Date.now() / 1000));
      setQuery('');
    }
  };

  const handleQueryChange = (next: string) => {
    setQuery(next);
    if (scrollRoot && scrollRoot.scrollTop > 0) scrollRoot.scrollTop = 0;
  };

  const pick = (item: FaceItem, keepOpen: boolean) => {
    recentStore.record(item.faceId);
    if (!keepOpen) setOpen(false);
    onPickItem(item, keepOpen);
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'ArrowDown') return;
    const firstCell = scrollRoot?.querySelector<HTMLButtonElement>('[data-face-cell]');
    if (!firstCell) return;
    event.preventDefault();
    firstCell.focus();
  };

  const renderGrid = (list: readonly FaceItem[], keyPrefix: string) => (
    <div data-face-grid className={gridClass}>
      {list.map((item) => renderCell({ key: `${keyPrefix}:${item.faceId}`, item, observe, onPick: pick }))}
    </div>
  );

  return (
    <Popover isOpen={open} onOpenChange={handleOpenChange}>
      <Button
        variant="ghost"
        size="sm"
        isIconOnly
        isDisabled={disabled}
        aria-label={triggerLabel}
        className={`size-8 rounded-full ${open ? 'bg-default text-foreground' : 'text-muted hover:text-foreground'}`}
      >
        {icon}
      </Button>
      <Popover.Content placement={placement} offset={10} className="app-no-drag w-80">
        <Popover.Dialog aria-label={dialogLabel} className="flex h-[min(18rem,calc(100vh-15rem))] flex-col p-0 text-sm">
          <SearchField
            variant="secondary"
            aria-label={searchPlaceholder}
            value={query}
            onChange={handleQueryChange}
            onSubmit={() => {
              const first = searching ? filtered[0] : (recentItems[0] ?? items[0]);
              if (first) pick(first, false);
            }}
            className="shrink-0 p-2 pb-1.5"
          >
            <SearchField.Group>
              <SearchField.SearchIcon />
              <SearchField.Input
                ref={searchRef}
                autoFocus
                placeholder={searchPlaceholder}
                onKeyDown={onSearchKeyDown}
              />
              <SearchField.ClearButton />
            </SearchField.Group>
          </SearchField>
          <div
            ref={setScrollRoot}
            onKeyDown={(event) => {
              if (scrollRoot) moveGridFocus(event, scrollRoot, searchRef.current, columns);
            }}
            className="min-h-0 flex-1 overflow-y-auto px-2 pb-2"
          >
            {catalogQuery.isPending ? (
              <div className="flex h-full items-center justify-center">
                <Spinner size="sm" aria-label="正在加载表情" />
              </div>
            ) : catalogQuery.isError ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
                <p className="text-danger text-xs">{errorMessage(catalogQuery.error)}</p>
                <Button
                  variant="secondary"
                  size="sm"
                  onPress={() => void catalogQuery.refetch()}
                  isPending={catalogQuery.isFetching}
                >
                  重试
                </Button>
              </div>
            ) : items.length === 0 ? (
              <div className="flex h-full items-center justify-center px-4 text-center text-muted text-xs">
                {emptyCatalogText}
              </div>
            ) : searching ? (
              filtered.length === 0 ? (
                <div className="flex h-full items-center justify-center px-4 text-center text-muted text-xs">
                  {emptySearchText}
                </div>
              ) : (
                renderGrid(filtered, 'search')
              )
            ) : (
              <>
                {recentItems.length > 0 && (
                  <section>
                    <FaceSectionHeader label="最近使用" first />
                    {renderGrid(recentItems, 'recent')}
                  </section>
                )}
                {sections.map((section, index) => {
                  const isFirst = recentItems.length === 0 && index === 0;
                  const showHeader =
                    sections.length > 1 ||
                    recentItems.length > 0 ||
                    section.name.length > 0 ||
                    section.isLimited ||
                    section.endTime > 0;
                  return (
                    <section key={section.id}>
                      {showHeader && (
                        <FaceSectionHeader
                          label={section.name || allSectionLabel}
                          isLimited={section.isLimited}
                          endTime={section.endTime}
                          nowSec={nowSec}
                          first={isFirst}
                        />
                      )}
                      {renderGrid(section.items, section.id)}
                    </section>
                  );
                })}
              </>
            )}
          </div>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}

export interface PickedFace {
  faceId: number;
  summary: string;
}

interface NormalProps {
  disabled: boolean;
  placement?: 'top start' | 'top end';
  /** Upper bound on selectable face IDs (e.g. `255` for Dataline's 1-byte classic face escape). */
  maxFaceId?: number;
  onSelect: (face: PickedFace, options: { keepOpen: boolean }) => void;
}

/**
 * Toolbar trigger and popover for inserting small QQ system faces from `normalPanel` into the composer. Preserves
 * server-defined groups (including active limited-time groups), filters hidden/expired faces, and supports pinyin
 * search, recently used faces, and lazy preview loading.
 */
export default function FacePicker({ disabled, placement, maxFaceId, onSelect }: NormalProps) {
  const selectSections = useCallback(
    (catalog: SystemFaceCatalog | undefined, nowSec: number) => toNormalFaceSections(catalog, { maxFaceId, nowSec }),
    [maxFaceId],
  );
  return (
    <FacePickerShell
      disabled={disabled}
      placement={placement}
      icon={<Smile className="size-4" />}
      triggerLabel="表情"
      dialogLabel="选择表情"
      searchPlaceholder="搜索表情"
      allSectionLabel="全部表情"
      emptyCatalogText="暂无可用表情"
      emptySearchText="没有找到表情"
      columns={8}
      gridClass="grid grid-cols-8 gap-0.5"
      recentStore={recentNormalFaces}
      selectSections={selectSections}
      renderCell={({ key, item, observe, onPick }) => (
        <NormalFaceCell key={key} item={item} observe={observe} onPick={onPick} />
      )}
      onPickItem={(item, keepOpen) => onSelect({ faceId: item.faceId, summary: item.summary }, { keepOpen })}
    />
  );
}

interface SuperProps {
  disabled: boolean;
  placement?: 'top start' | 'top end';
  onSelect: (faceId: number) => void;
}

/**
 * Toolbar trigger and popover for sending Lottie super faces (`isLarge = true`) from `superPanel` immediately on click.
 */
export function SuperFacePicker({ disabled, placement, onSelect }: SuperProps) {
  return (
    <FacePickerShell
      disabled={disabled}
      placement={placement}
      icon={<WandSparkles className="size-4" />}
      triggerLabel="超级表情"
      dialogLabel="发送超级表情"
      searchPlaceholder="搜索超级表情"
      allSectionLabel="全部超级表情"
      emptyCatalogText="暂无可用超级表情"
      emptySearchText="没有找到超级表情"
      columns={5}
      gridClass="grid grid-cols-5 gap-0.5"
      recentStore={recentSuperFaces}
      selectSections={toSuperFaceSections}
      renderCell={({ key, item, observe, onPick }) => (
        <SuperFaceCell key={key} item={item} observe={observe} onPick={onPick} />
      )}
      onPickItem={(item) => onSelect(item.faceId)}
    />
  );
}
