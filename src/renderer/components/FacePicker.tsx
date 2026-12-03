import { Button, Popover, SearchField, Spinner } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { Smile } from 'lucide-react';
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { type FaceDetail, faceLabel, faceSummary } from '#core/model/face.ts';
import { core, errorMessage, queryClient } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

const columns = 8;
const recentFaceLimit = 16;
const recentFacesStorageKey = 'cecilia:recent-faces';
const numericId = /^\d+$/;

const recentListeners = new Set<() => void>();

function readRecentFaces(): readonly number[] {
  try {
    const raw = localStorage.getItem(recentFacesStorageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const ids: number[] = [];
    for (const item of parsed) {
      if (typeof item === 'number' && Number.isInteger(item) && item >= 0 && !ids.includes(item)) {
        ids.push(item);
        if (ids.length >= recentFaceLimit) break;
      }
    }
    return ids;
  } catch {
    return [];
  }
}

let currentRecentFaces: readonly number[] = readRecentFaces();

function subscribeRecentFaces(listener: () => void): () => void {
  recentListeners.add(listener);
  return () => {
    recentListeners.delete(listener);
  };
}

function recordRecentFace(faceId: number): void {
  const next = [faceId, ...currentRecentFaces.filter((id) => id !== faceId)].slice(0, recentFaceLimit);
  currentRecentFaces = next;
  try {
    localStorage.setItem(recentFacesStorageKey, JSON.stringify(next));
  } catch {
    // Keep the in-memory list when storage is unavailable.
  }
  for (const listener of recentListeners) listener();
}

function useRecentFaces(): readonly number[] {
  return useSyncExternalStore(subscribeRecentFaces, () => currentRecentFaces);
}

interface FaceItem {
  faceId: number;
  label: string;
  summary: string;
  searchNames: readonly string[];
}

/** Keeps small-sendable faces with static previews in the server's catalog order. */
function toFaceItems(catalog: readonly FaceDetail[]): FaceItem[] {
  const items: FaceItem[] = [];
  const seen = new Set<number>();
  for (const detail of catalog) {
    if (!numericId.test(detail.qSid) || !detail.baseUrl) continue;
    // Interactive/chain super-only stickers (aniStickerType >= 2) are not regular small faces.
    if (detail.aniStickerType > 1) continue;
    const faceId = Number(detail.qSid);
    if (!Number.isSafeInteger(faceId) || seen.has(faceId)) continue;
    seen.add(faceId);
    const label = faceLabel(detail);
    items.push({
      faceId,
      label,
      summary: faceSummary(detail),
      searchNames: [label, ...detail.emojiNameAlias],
    });
  }
  return items;
}

type ObserveVisibility = (element: Element, onVisible: () => void) => () => void;

function FaceCell({
  item,
  observe,
  onPick,
}: {
  item: FaceItem;
  observe: ObserveVisibility;
  onPick: (item: FaceItem, keepOpen: boolean) => void;
}) {
  const { faceId, label } = item;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(
    () => queryClient.getQueryData(core.faces.base.queryKey({ faceId })) !== undefined,
  );
  const [brokenSrcs, setBrokenSrcs] = useState<readonly string[]>([]);

  useEffect(() => {
    if (visible) return;
    const element = buttonRef.current;
    if (!element) return;
    return observe(element, () => setVisible(true));
  }, [visible, observe]);

  const baseQuery = useQuery(core.faces.base.queryOptions({ faceId }, { enabled: visible }));
  const candidates = [baseQuery.data?.png, baseQuery.data?.largePng];
  const src =
    candidates.find(
      (candidate): candidate is string =>
        typeof candidate === 'string' && candidate.length > 0 && !brokenSrcs.includes(candidate),
    ) ?? null;
  const loading = !src && (!visible || baseQuery.isPending);

  return (
    <button
      ref={buttonRef}
      type="button"
      data-face-cell
      title={label}
      aria-label={label}
      onClick={(event) => onPick(item, event.shiftKey)}
      className="flex aspect-square w-full cursor-pointer items-center justify-center rounded-lg outline-none transition-colors hover:bg-default focus-visible:ring-2 focus-visible:ring-focus"
    >
      {src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          decoding="async"
          onError={() => setBrokenSrcs((previous) => (previous.includes(src) ? previous : [...previous, src]))}
          className="size-6 object-contain"
        />
      ) : loading ? (
        <span aria-hidden="true" className="size-6 rounded-full bg-default" />
      ) : (
        <span className="max-w-full truncate px-0.5 text-[10px] text-muted">{label}</span>
      )}
    </button>
  );
}

function FaceGrid({
  items,
  observe,
  onPick,
}: {
  items: readonly FaceItem[];
  observe: ObserveVisibility;
  onPick: (item: FaceItem, keepOpen: boolean) => void;
}) {
  return (
    <div data-face-grid className="grid grid-cols-8 gap-0.5">
      {items.map((item) => (
        <FaceCell key={item.faceId} item={item} observe={observe} onPick={onPick} />
      ))}
    </div>
  );
}

/** Moves keyboard focus across face cells within and across sections, returning to the search field from the top row. */
function moveGridFocus(
  event: KeyboardEvent<HTMLDivElement>,
  container: HTMLDivElement,
  searchInput: HTMLInputElement | null,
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

export interface PickedFace {
  faceId: number;
  summary: string;
}

interface Props {
  disabled: boolean;
  onSelect: (face: PickedFace, options: { keepOpen: boolean }) => void;
}

/**
 * Toolbar trigger and popover for inserting QQ system faces into the composer. Supports pinyin search, recently used
 * faces, and lazy preview loading so opening the catalog only fetches visible faces.
 */
export default function FacePicker({ disabled, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const callbacksRef = useRef(new Map<Element, () => void>());
  const observerRef = useRef<IntersectionObserver | null>(null);

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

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

  const observe = useCallback<ObserveVisibility>((element, onVisible) => {
    callbacksRef.current.set(element, onVisible);
    observerRef.current?.observe(element);
    return () => {
      callbacksRef.current.delete(element);
      observerRef.current?.unobserve(element);
    };
  }, []);

  const catalogQuery = useQuery(core.faces.catalog.queryOptions(undefined, { enabled: open }));
  const items = useMemo(() => toFaceItems(catalogQuery.data ?? []), [catalogQuery.data]);
  const byId = useMemo(() => new Map(items.map((item) => [item.faceId, item])), [items]);
  const recentIds = useRecentFaces();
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
    if (next) setQuery('');
  };

  const handleQueryChange = (next: string) => {
    setQuery(next);
    if (scrollRoot && scrollRoot.scrollTop > 0) scrollRoot.scrollTop = 0;
  };

  const pick = (item: FaceItem, keepOpen: boolean) => {
    recordRecentFace(item.faceId);
    if (!keepOpen) setOpen(false);
    onSelect({ faceId: item.faceId, summary: item.summary }, { keepOpen });
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'ArrowDown') return;
    const firstCell = scrollRoot?.querySelector<HTMLButtonElement>('[data-face-cell]');
    if (!firstCell) return;
    event.preventDefault();
    firstCell.focus();
  };

  return (
    <Popover isOpen={open} onOpenChange={handleOpenChange}>
      <Button
        variant="ghost"
        size="sm"
        isIconOnly
        isDisabled={disabled}
        aria-label="表情"
        className={`size-7 rounded-lg ${open ? 'bg-default text-foreground' : 'text-muted hover:text-foreground'}`}
      >
        <Smile className="size-4" />
      </Button>
      <Popover.Content placement="top start" offset={8} className="app-no-drag w-80">
        <Popover.Dialog aria-label="选择表情" className="flex h-[min(18rem,calc(100vh-15rem))] flex-col p-0 text-sm">
          <SearchField
            aria-label="搜索表情"
            value={query}
            onChange={handleQueryChange}
            onSubmit={() => {
              const first = searching ? filtered[0] : (recentItems[0] ?? filtered[0]);
              if (first) pick(first, false);
            }}
            className="shrink-0 p-2 pb-1.5"
          >
            <SearchField.Group>
              <SearchField.SearchIcon />
              <SearchField.Input ref={searchRef} autoFocus placeholder="搜索表情" onKeyDown={onSearchKeyDown} />
              <SearchField.ClearButton />
            </SearchField.Group>
          </SearchField>
          <div
            ref={setScrollRoot}
            onKeyDown={(event) => {
              if (scrollRoot) moveGridFocus(event, scrollRoot, searchRef.current);
            }}
            className="min-h-0 flex-1 overflow-y-auto px-2 pb-2"
          >
            {catalogQuery.isPending ? (
              <div className="flex h-full items-center justify-center">
                <Spinner size="sm" aria-label="正在加载表情" />
              </div>
            ) : catalogQuery.isError ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
                <p className="text-muted text-xs">{errorMessage(catalogQuery.error)}</p>
                <Button variant="ghost" size="sm" onPress={() => void catalogQuery.refetch()}>
                  重试
                </Button>
              </div>
            ) : items.length === 0 ? (
              <div className="flex h-full items-center justify-center px-4 text-center text-muted text-xs">
                暂无可用表情
              </div>
            ) : filtered.length === 0 ? (
              <div className="flex h-full items-center justify-center px-4 text-center text-muted text-xs">
                没有找到表情
              </div>
            ) : (
              <>
                {!searching && recentItems.length > 0 && (
                  <>
                    <p className="px-1 pt-0.5 pb-1 font-medium text-[11px] text-muted">最近使用</p>
                    <FaceGrid items={recentItems} observe={observe} onPick={pick} />
                    <p className="px-1 pt-2 pb-1 font-medium text-[11px] text-muted">全部表情</p>
                  </>
                )}
                <FaceGrid items={filtered} observe={observe} onPick={pick} />
              </>
            )}
          </div>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}
