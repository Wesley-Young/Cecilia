import {
  type FriendCategory,
  friendCategoryLabel,
  friendName,
  type GroupCategory,
  groupName,
  isRobotUin,
  maxFriendCategoryNameLength,
  maxGroupCategories,
  maxGroupCategoryNameLength,
  sortFriendCategories,
  sortGroupCategories,
} from '@acidify/cecilia-core/model/contact';
import type { NotificationScene, Peer } from '@acidify/cecilia-core/model/peer';
import {
  Button,
  Chip,
  Dropdown,
  Input,
  Modal,
  SearchField,
  Separator,
  Spinner,
  Tabs,
  TextField,
  toast,
} from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  Ellipsis,
  GripVertical,
  ListChecks,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import {
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { VList } from 'virtua';

import { ContextMenuItem } from '@/components/ContextMenu';
import PeerAvatar from '@/components/PeerAvatar';
import { compareNames } from '@/lib/collate';
import { useReducedMotion } from '@/lib/media';
import { core, errorMessage } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

const dragThresholdPx = 4;
const reorderEasing = 'cubic-bezier(0.22, 1, 0.36, 1)';
const reorderDurationMs = 220;
const dropSettleDurationMs = 180;

interface DragSession<T extends string | number> {
  id: T;
  pointerId: number;
  startY: number;
  lastClientY: number;
  grabOffsetY: number;
  lastOffsetY: number;
  active: boolean;
  didReorder: boolean;
}

interface PickerCandidate {
  uin: number;
  peer: Peer;
  name: string;
  searchNames: readonly string[];
  otherCategoryName?: string;
  locked?: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return [...items];
  const next = [...items];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return [...items];
  next.splice(to, 0, moved);
  return next;
}

function sameOrder<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function sameUinSet(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  if (a.size !== b.size) return false;
  for (const uin of a) {
    if (!b.has(uin)) return false;
  }
  return true;
}

/**
 * Coordinates smooth pointer drag-to-reorder and FLIP animations for a vertical list: the dragged item tracks the
 * pointer directly via `translate3d` without per-pixel React re-renders, settles smoothly on release, and sibling rows
 * glide into their new slots on drag, keyboard, button, or reset reorders.
 */
function useAnimatedReorder<T extends string | number>({
  displayedIds,
  canDrag,
  onOrderChange,
  onOrderCommit,
}: {
  displayedIds: readonly T[];
  canDrag: boolean;
  onOrderChange: (nextIds: T[]) => void;
  onOrderCommit: (nextIds: T[]) => void;
}) {
  const reducedMotion = useReducedMotion();
  const [draggingId, setDraggingId] = useState<T | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const rowRefs = useRef(new Map<T, HTMLLIElement>());
  const animationsRef = useRef(new Map<T, Animation>());
  const flipSnapshotRef = useRef<Map<T, number> | null>(null);
  const dragRef = useRef<DragSession<T> | null>(null);
  const displayedIdsRef = useRef(displayedIds);
  displayedIdsRef.current = displayedIds;
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;

  const captureFlipSnapshot = useCallback((excludeId?: T) => {
    if (reducedMotionRef.current) return;
    const snapshot = new Map<T, number>();
    for (const [id, element] of rowRefs.current) {
      if (excludeId !== undefined && id === excludeId) continue;
      snapshot.set(id, element.getBoundingClientRect().top);
    }
    flipSnapshotRef.current = snapshot;
  }, []);

  const applyDragTransform = useCallback((session: DragSession<T>) => {
    const list = listRef.current;
    const element = rowRefs.current.get(session.id);
    if (!list || !element) return;
    const listRect = list.getBoundingClientRect();
    const contentTop = listRect.top + list.clientTop;
    const minTop = contentTop;
    const maxTop = Math.max(minTop, contentTop + list.clientHeight - element.offsetHeight);
    const desiredTop = clamp(session.lastClientY - session.grabOffsetY, minTop, maxTop);
    const slotTop = contentTop + element.offsetTop;
    const offsetY = desiredTop - slotTop;
    session.lastOffsetY = offsetY;
    element.style.transform = reducedMotionRef.current
      ? `translate3d(0, ${offsetY}px, 0)`
      : `translate3d(0, ${offsetY}px, 0) scale(1.015)`;
  }, []);

  const reorderWithAnimation = useCallback(
    (nextIds: T[], excludeId?: T) => {
      captureFlipSnapshot(excludeId);
      onOrderChange(nextIds);
    },
    [captureFlipSnapshot, onOrderChange],
  );

  const moveBy = useCallback(
    (id: T, delta: -1 | 1) => {
      const ids = displayedIdsRef.current;
      const from = ids.indexOf(id);
      if (from === -1) return;
      const to = from + delta;
      if (to < 0 || to >= ids.length) return;
      const nextIds = moveItem(ids, from, to);
      reorderWithAnimation(nextIds);
      onOrderCommit(nextIds);
    },
    [onOrderCommit, reorderWithAnimation],
  );

  useLayoutEffect(() => {
    const snapshot = flipSnapshotRef.current;
    flipSnapshotRef.current = null;
    if (snapshot && !reducedMotion) {
      for (const id of displayedIds) {
        const previousTop = snapshot.get(id);
        if (previousTop === undefined) continue;
        if (dragRef.current?.active && dragRef.current.id === id) continue;
        const element = rowRefs.current.get(id);
        if (!element) continue;
        animationsRef.current.get(id)?.cancel();
        const nextTop = element.getBoundingClientRect().top;
        const deltaY = previousTop - nextTop;
        if (Math.abs(deltaY) < 0.5) continue;
        const animation = element.animate(
          [{ transform: `translate3d(0, ${deltaY}px, 0)` }, { transform: 'translate3d(0, 0, 0)' }],
          { duration: reorderDurationMs, easing: reorderEasing },
        );
        animationsRef.current.set(id, animation);
        animation.onfinish = () => {
          if (animationsRef.current.get(id) === animation) animationsRef.current.delete(id);
        };
      }
    }

    const activeSession = dragRef.current;
    if (activeSession?.active) {
      applyDragTransform(activeSession);
    }
  }, [applyDragTransform, displayedIds, reducedMotion]);

  useEffect(() => {
    if (draggingId === null) return;
    const previousCursor = document.body.style.cursor;
    const previousSelect = document.body.style.userSelect;
    document.body.style.cursor = 'grabbing';
    document.body.style.userSelect = 'none';
    return () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousSelect;
    };
  }, [draggingId]);

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const session = dragRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      session.lastClientY = event.clientY;
      if (!session.active) {
        if (Math.abs(event.clientY - session.startY) < dragThresholdPx) return;
        session.active = true;
        animationsRef.current.get(session.id)?.cancel();
        setDraggingId(session.id);
      }

      const list = listRef.current;
      const draggedElement = rowRefs.current.get(session.id);
      if (list && draggedElement) {
        const ids = displayedIdsRef.current;
        const from = ids.indexOf(session.id);
        if (from !== -1) {
          const contentTop = list.getBoundingClientRect().top + list.clientTop;
          const draggedHeight = draggedElement.offsetHeight;
          const minTop = contentTop;
          const maxTop = Math.max(minTop, contentTop + list.clientHeight - draggedHeight);
          const dragTop = clamp(event.clientY - session.grabOffsetY, minTop, maxTop);
          const dragBottom = dragTop + draggedHeight;

          // Symmetric 50% overlap hit-testing: moving up crosses a neighbor's midpoint with `dragTop`, moving down
          // crosses with `dragBottom`. Both directions share the exact same boundary, so swaps never oscillate and
          // reaching the first or last slot triggers halfway across that row rather than at the list wall.
          let target = from;
          while (target > 0) {
            const prevId = ids[target - 1];
            const prevElement = prevId === undefined ? undefined : rowRefs.current.get(prevId);
            if (!prevElement) break;
            const prevMidpoint = contentTop + prevElement.offsetTop + prevElement.offsetHeight / 2;
            if (dragTop < prevMidpoint) target -= 1;
            else break;
          }
          if (target === from) {
            while (target < ids.length - 1) {
              const nextId = ids[target + 1];
              const nextElement = nextId === undefined ? undefined : rowRefs.current.get(nextId);
              if (!nextElement) break;
              const nextMidpoint = contentTop + nextElement.offsetTop + nextElement.offsetHeight / 2;
              if (dragBottom > nextMidpoint) target += 1;
              else break;
            }
          }
          if (target !== from) {
            const nextIds = moveItem(ids, from, target);
            displayedIdsRef.current = nextIds;
            session.didReorder = true;
            reorderWithAnimation(nextIds, session.id);
          }
        }
      }
      applyDragTransform(session);
    };

    const settleDrag = () => {
      const session = dragRef.current;
      if (!session) return;
      dragRef.current = null;
      const element = rowRefs.current.get(session.id);
      if (element) {
        element.style.transform = '';
        if (session.active && !reducedMotionRef.current && Math.abs(session.lastOffsetY) > 0.5) {
          animationsRef.current.get(session.id)?.cancel();
          const animation = element.animate(
            [
              { transform: `translate3d(0, ${session.lastOffsetY}px, 0) scale(1.015)` },
              { transform: 'translate3d(0, 0, 0) scale(1)' },
            ],
            { duration: dropSettleDurationMs, easing: reorderEasing },
          );
          animationsRef.current.set(session.id, animation);
          animation.onfinish = () => {
            if (animationsRef.current.get(session.id) === animation) animationsRef.current.delete(session.id);
          };
        }
      }
      setDraggingId(null);
      if (session.didReorder) {
        onOrderCommit([...displayedIdsRef.current]);
      }
    };

    const endDrag = (event: PointerEvent) => {
      const session = dragRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      settleDrag();
    };

    const onScroll = () => {
      const session = dragRef.current;
      if (session?.active) applyDragTransform(session);
    };

    const scrollContainer = listRef.current?.parentElement;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    window.addEventListener('blur', settleDrag);
    scrollContainer?.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', endDrag);
      window.removeEventListener('pointercancel', endDrag);
      window.removeEventListener('blur', settleDrag);
      scrollContainer?.removeEventListener('scroll', onScroll);
    };
  }, [applyDragTransform, onOrderCommit, reorderWithAnimation]);

  const startDrag = useCallback(
    (id: T, event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 || !canDrag) return;
      const element = rowRefs.current.get(id);
      if (!element) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      dragRef.current = {
        id,
        pointerId: event.pointerId,
        startY: event.clientY,
        lastClientY: event.clientY,
        grabOffsetY: event.clientY - rect.top,
        lastOffsetY: 0,
        active: false,
        didReorder: false,
      };
    },
    [canDrag],
  );

  const handleDragKeyDown = useCallback(
    (id: T, event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (!canDrag) return;
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        moveBy(id, -1);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        moveBy(id, 1);
      }
    },
    [canDrag, moveBy],
  );

  const bindRowRef = useCallback(
    (id: T) => (element: HTMLLIElement | null) => {
      if (element) rowRefs.current.set(id, element);
      else rowRefs.current.delete(id);
    },
    [],
  );

  return {
    listRef,
    draggingId,
    bindRowRef,
    startDrag,
    handleDragKeyDown,
    moveBy,
  };
}

interface MemberPickerProps {
  heading: string;
  candidates: readonly PickerCandidate[];
  initialSelected: ReadonlySet<number>;
  isPending: boolean;
  error: unknown;
  isFetching: boolean;
  isSaving: boolean;
  disabled?: boolean;
  searchPlaceholder: string;
  emptyLabel: string;
  emptySearchLabel: string;
  unitLabel: string;
  onRetry: () => void;
  onSave: (selectedUins: number[]) => void;
  onBack: () => void;
  onClose: () => void;
}

function CategoryMembersPicker({
  heading,
  candidates,
  initialSelected,
  isPending,
  error,
  isFetching,
  isSaving,
  disabled = false,
  searchPlaceholder,
  emptyLabel,
  emptySearchLabel,
  unitLabel,
  onRetry,
  onSave,
  onBack,
  onClose,
}: MemberPickerProps) {
  const [query, setQuery] = useState('');
  const [draftSelected, setDraftSelected] = useState<ReadonlySet<number> | null>(null);
  const selected = draftSelected ?? initialSelected;

  const searchIndex = useMemo(
    () => new SearchIndex(candidates, ({ searchNames, uin }) => ({ names: searchNames, number: uin })),
    [candidates],
  );

  const trimmedQuery = query.trim();
  const visible = useMemo(
    () => (trimmedQuery ? searchIndex.search(trimmedQuery) : candidates),
    [candidates, searchIndex, trimmedQuery],
  );

  const selectableVisible = useMemo(() => visible.filter((item) => !item.locked), [visible]);
  const selectedVisibleCount = useMemo(
    () => selectableVisible.reduce((count, item) => count + (selected.has(item.uin) ? 1 : 0), 0),
    [selectableVisible, selected],
  );
  const allVisibleSelected = selectableVisible.length > 0 && selectedVisibleCount === selectableVisible.length;
  const noneVisibleSelected = selectedVisibleCount === 0;
  const isDirty = useMemo(() => !sameUinSet(selected, initialSelected), [initialSelected, selected]);

  const toggleItem = (item: PickerCandidate) => {
    if (isSaving || disabled || item.locked) return;
    setDraftSelected((prev) => {
      const next = new Set(prev ?? initialSelected);
      if (next.has(item.uin)) next.delete(item.uin);
      else next.add(item.uin);
      return sameUinSet(next, initialSelected) ? null : next;
    });
  };

  const selectAllVisible = () => {
    if (isSaving || disabled || selectableVisible.length === 0) return;
    setDraftSelected((prev) => {
      const next = new Set(prev ?? initialSelected);
      for (const item of selectableVisible) next.add(item.uin);
      return sameUinSet(next, initialSelected) ? null : next;
    });
  };

  const deselectAllVisible = () => {
    if (isSaving || disabled || selectableVisible.length === 0) return;
    setDraftSelected((prev) => {
      const next = new Set(prev ?? initialSelected);
      for (const item of selectableVisible) next.delete(item.uin);
      return sameUinSet(next, initialSelected) ? null : next;
    });
  };

  const handleSave = () => {
    if (isSaving || disabled || !isDirty) return;
    onSave([...selected]);
  };

  let listBody: ReactNode;
  if (isPending) {
    listBody = (
      <div className="flex flex-1 items-center justify-center py-12">
        <Spinner />
      </div>
    );
  } else if (error) {
    listBody = (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
        <p className="text-danger text-sm">{errorMessage(error)}</p>
        <Button size="sm" variant="secondary" onPress={onRetry} isPending={isFetching}>
          重试
        </Button>
      </div>
    );
  } else if (visible.length === 0) {
    listBody = <p className="py-10 text-center text-muted text-sm">{trimmedQuery ? emptySearchLabel : emptyLabel}</p>;
  } else {
    listBody = (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-separator bg-surface">
        <VList data={visible} className="min-h-0 flex-1 py-1.5">
          {(item) => {
            const checked = selected.has(item.uin);
            const subtitle = item.locked
              ? '已在默认分组'
              : item.otherCategoryName
                ? checked
                  ? `将从「${item.otherCategoryName}」移入`
                  : item.otherCategoryName
                : undefined;
            return (
              <div key={item.uin} className="px-1.5 py-0.5">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  disabled={isSaving || disabled || item.locked}
                  onClick={() => toggleItem(item)}
                  className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-default disabled:opacity-55 ${
                    checked ? 'bg-accent-soft/75 text-foreground' : 'hover:bg-default-hover'
                  }`}
                >
                  <PeerAvatar peer={item.peer} name={item.name} size="sm" />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="min-w-0 truncate font-medium text-sm">{item.name}</span>
                    {subtitle && <span className="truncate text-muted text-xs">{subtitle}</span>}
                  </div>
                  <span
                    aria-hidden="true"
                    className={`flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors ${
                      checked ? 'border-accent bg-accent text-accent-foreground' : 'border-separator bg-background'
                    }`}
                  >
                    {checked && <Check className="size-3" strokeWidth={2.5} />}
                  </span>
                </button>
              </div>
            );
          }}
        </VList>
      </div>
    );
  }

  return (
    <>
      <header className="grid h-12 shrink-0 grid-cols-[4.5rem_1fr_4.5rem] items-center gap-2 border-separator border-b bg-surface px-3.5">
        <div className="flex items-center">
          <Button variant="ghost" size="sm" isIconOnly aria-label="返回分组列表" isDisabled={isSaving} onPress={onBack}>
            <ChevronLeft className="size-4" aria-hidden="true" />
          </Button>
        </div>
        <Modal.Heading className="truncate text-center font-medium text-foreground text-sm">{heading}</Modal.Heading>
        <div className="flex items-center justify-end">
          <Button variant="ghost" size="sm" isIconOnly aria-label="关闭" isDisabled={isSaving} onPress={onClose}>
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </header>

      <div className="flex shrink-0 flex-col gap-2 px-4 pt-3.5 pb-2.5">
        <SearchField aria-label={searchPlaceholder} value={query} onChange={setQuery} isDisabled={isSaving}>
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input placeholder={searchPlaceholder} autoFocus />
            <SearchField.ClearButton />
          </SearchField.Group>
        </SearchField>
        {!isPending && !error && (
          <div className="flex items-center justify-between gap-2 px-0.5">
            <span className="text-muted text-xs tabular-nums">
              {trimmedQuery ? `匹配 ${visible.length} 项` : `共 ${visible.length} 项`}
            </span>
            <div className="flex items-center gap-1">
              <Button
                size="sm"
                variant="ghost"
                isDisabled={isSaving || disabled || selectableVisible.length === 0 || allVisibleSelected}
                onPress={selectAllVisible}
                className="h-7 px-2 text-xs"
              >
                全选
              </Button>
              <Button
                size="sm"
                variant="ghost"
                isDisabled={isSaving || disabled || selectableVisible.length === 0 || noneVisibleSelected}
                onPress={deselectAllVisible}
                className="h-7 px-2 text-xs"
              >
                全不选
              </Button>
            </div>
          </div>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col px-4 pb-4">{listBody}</div>

      <footer className="flex shrink-0 items-center justify-end gap-2 border-separator border-t bg-surface px-4 py-3">
        <span className="mr-auto text-muted text-xs tabular-nums">
          已选 {selected.size} {unitLabel}
        </span>
        <Button size="sm" variant="secondary" isDisabled={isSaving} onPress={onBack}>
          取消
        </Button>
        <Button
          size="sm"
          variant="primary"
          isDisabled={disabled || !isDirty || isSaving}
          isPending={isSaving}
          onPress={handleSave}
        >
          保存
        </Button>
      </footer>
    </>
  );
}

interface FriendPaneProps {
  online: boolean;
  autoFocusInput: boolean;
  refreshSeq: number;
  refreshPending: boolean;
  onClose: () => void;
  onMutatingChange: (mutating: boolean) => void;
  onPickingChange: (picking: boolean) => void;
}

function FriendCategoriesPane({
  online,
  autoFocusInput,
  refreshSeq,
  refreshPending,
  onClose,
  onMutatingChange,
  onPickingChange,
}: FriendPaneProps) {
  const categoriesQuery = useQuery(core.contacts.categories.queryOptions());
  const friendsQuery = useQuery(core.contacts.friends.queryOptions());

  const [draftIds, setDraftIds] = useState<number[] | null>(null);
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingName, setEditingName] = useState('');
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [pickingCategoryId, setPickingCategoryId] = useState<number | null>(null);

  useEffect(() => {
    if (refreshSeq === 0) return;
    setDraftIds(null);
    setEditingId(null);
    setDeletingId(null);
  }, [refreshSeq]);

  const serverCategories = useMemo(() => sortFriendCategories(categoriesQuery.data ?? []), [categoriesQuery.data]);
  const serverIds = useMemo(() => serverCategories.map((category) => category.id), [serverCategories]);
  const categoryNameById = useMemo(() => {
    const map = new Map<number, string>();
    for (const category of serverCategories) {
      map.set(category.id, friendCategoryLabel(category.id, category.name));
    }
    return map;
  }, [serverCategories]);

  const displayedCategories = useMemo<FriendCategory[]>(() => {
    if (!draftIds) return serverCategories;
    const byId = new Map(serverCategories.map((category) => [category.id, category]));
    const ordered: FriendCategory[] = [];
    for (const id of draftIds) {
      const match = byId.get(id);
      if (!match) continue;
      ordered.push(match);
      byId.delete(id);
    }
    for (const remaining of serverCategories) {
      if (byId.has(remaining.id)) ordered.push(remaining);
    }
    return ordered;
  }, [draftIds, serverCategories]);

  const displayedIds = useMemo(() => displayedCategories.map((category) => category.id), [displayedCategories]);

  const countsByCategory = useMemo(() => {
    const counts = new Map<number, number>();
    for (const friend of friendsQuery.data ?? []) {
      if (isRobotUin(friend.uin)) continue;
      counts.set(friend.categoryId, (counts.get(friend.categoryId) ?? 0) + 1);
    }
    return counts;
  }, [friendsQuery.data]);

  const createMutation = useMutation({
    ...core.contacts.createFriendCategory.mutationOptions(),
    onSuccess: () => {
      setNewName('');
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const renameMutation = useMutation({
    ...core.contacts.renameFriendCategory.mutationOptions(),
    onSuccess: () => {
      setEditingId(null);
      setEditingName('');
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const deleteMutation = useMutation({
    ...core.contacts.deleteFriendCategory.mutationOptions(),
    onSuccess: () => {
      setDeletingId(null);
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const reorderMutation = useMutation({
    ...core.contacts.reorderFriendCategories.mutationOptions(),
    onSuccess: () => {
      setDraftIds(null);
    },
    onError: (error) => {
      setDraftIds(null);
      toast.danger(errorMessage(error));
    },
  });

  const saveMembersMutation = useMutation({
    ...core.contacts.setFriendCategoryMembers.mutationOptions(),
    onSuccess: (result) => {
      if (result.failed > 0) {
        toast.danger(`已更新 ${result.updated} 位好友，${result.failed} 位更新失败`);
      }
      setPickingCategoryId(null);
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const isMutating =
    createMutation.isPending ||
    renameMutation.isPending ||
    deleteMutation.isPending ||
    reorderMutation.isPending ||
    saveMembersMutation.isPending;
  const isBusy = isMutating || refreshPending;

  useEffect(() => {
    onMutatingChange(isMutating);
    return () => onMutatingChange(false);
  }, [isMutating, onMutatingChange]);

  const updateOrder = useCallback(
    (nextIds: number[]) => {
      setDraftIds(sameOrder(nextIds, serverIds) ? null : nextIds);
    },
    [serverIds],
  );

  const { mutate: commitReorder } = reorderMutation;
  const commitOrder = useCallback(
    (nextIds: number[]) => {
      if (!online || nextIds.length === 0 || sameOrder(nextIds, serverIds)) {
        setDraftIds(null);
        return;
      }
      commitReorder({ categoryIds: nextIds });
    },
    [commitReorder, online, serverIds],
  );

  const canDrag = online && !isBusy && editingId === null && deletingId === null;
  const { listRef, draggingId, bindRowRef, startDrag, handleDragKeyDown, moveBy } = useAnimatedReorder({
    displayedIds,
    canDrag,
    onOrderChange: updateOrder,
    onOrderCommit: commitOrder,
  });

  const pickingCategory =
    pickingCategoryId !== null ? serverCategories.find((category) => category.id === pickingCategoryId) : undefined;

  useEffect(() => {
    onPickingChange(pickingCategory !== undefined);
    return () => onPickingChange(false);
  }, [onPickingChange, pickingCategory]);

  const pickerCandidates = useMemo<PickerCandidate[]>(() => {
    if (!pickingCategory) return [];
    return (friendsQuery.data ?? [])
      .filter((friend) => !isRobotUin(friend.uin))
      .toSorted((a, b) => compareNames(friendName(a), friendName(b)))
      .map((friend) => {
        const inOtherCategory = friend.categoryId !== pickingCategory.id;
        return {
          uin: friend.uin,
          peer: { scene: 'friend' as const, uin: friend.uin },
          name: friendName(friend),
          searchNames: [friend.remark, friend.nickname, friend.qid],
          otherCategoryName: inOtherCategory
            ? (categoryNameById.get(friend.categoryId) ?? friendCategoryLabel(friend.categoryId, friend.category))
            : undefined,
          locked: pickingCategory.id === 0 && friend.categoryId === 0,
        };
      });
  }, [categoryNameById, friendsQuery.data, pickingCategory]);

  const initialPickerSelected = useMemo(() => {
    const set = new Set<number>();
    if (!pickingCategory) return set;
    for (const friend of friendsQuery.data ?? []) {
      if (!isRobotUin(friend.uin) && friend.categoryId === pickingCategory.id) set.add(friend.uin);
    }
    return set;
  }, [friendsQuery.data, pickingCategory]);

  if (pickingCategory) {
    const label = friendCategoryLabel(pickingCategory.id, pickingCategory.name);
    return (
      <CategoryMembersPicker
        key={`friend:${pickingCategory.id}`}
        heading={label}
        candidates={pickerCandidates}
        initialSelected={initialPickerSelected}
        isPending={friendsQuery.isPending}
        error={friendsQuery.error}
        isFetching={friendsQuery.isFetching}
        isSaving={saveMembersMutation.isPending}
        disabled={!online}
        searchPlaceholder="搜索好友"
        emptyLabel="还没有好友"
        emptySearchLabel="没有找到好友"
        unitLabel="位好友"
        onRetry={() => void friendsQuery.refetch()}
        onSave={(friendUins) => saveMembersMutation.mutate({ categoryId: pickingCategory.id, friendUins })}
        onBack={() => setPickingCategoryId(null)}
        onClose={onClose}
      />
    );
  }

  const handleCreate = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = newName.trim();
    if (!online || isBusy || !trimmed) return;
    createMutation.mutate({ name: trimmed });
  };

  const startRename = (category: FriendCategory) => {
    if (!online || isBusy) return;
    setDeletingId(null);
    setEditingId(category.id);
    setEditingName(category.name);
  };

  const cancelRename = () => {
    if (renameMutation.isPending) return;
    setEditingId(null);
    setEditingName('');
  };

  const submitRename = (event: FormEvent, category: FriendCategory) => {
    event.preventDefault();
    if (!online || isBusy) return;
    const trimmed = editingName.trim();
    if (!trimmed) return;
    if (trimmed === category.name) {
      setEditingId(null);
      setEditingName('');
      return;
    }
    renameMutation.mutate({ categoryId: category.id, name: trimmed });
  };

  let listBody: ReactNode;
  if (categoriesQuery.isPending) {
    listBody = (
      <div className="flex flex-1 items-center justify-center py-12">
        <Spinner />
      </div>
    );
  } else if (categoriesQuery.isError) {
    listBody = (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
        <p className="text-danger text-sm">{errorMessage(categoriesQuery.error)}</p>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void categoriesQuery.refetch()}
          isPending={categoriesQuery.isFetching}
        >
          重试
        </Button>
      </div>
    );
  } else if (displayedCategories.length === 0) {
    listBody = <p className="py-10 text-center text-muted text-sm">暂无好友分组</p>;
  } else {
    listBody = (
      <ul
        ref={listRef}
        className="relative shrink-0 divide-y divide-separator rounded-2xl border border-separator bg-surface"
      >
        {displayedCategories.map((category, index) => {
          const label = friendCategoryLabel(category.id, category.name);
          const count = countsByCategory.get(category.id) ?? 0;
          const isEditing = editingId === category.id;
          const isDeleting = deletingId === category.id;
          const isDragging = draggingId === category.id;
          const isDefault = category.id === 0;
          const disableRowActions = !online || isBusy;

          return (
            <li
              key={category.id}
              ref={bindRowRef(category.id)}
              className={`first:rounded-t-2xl last:rounded-b-2xl ${
                isDragging ? 'relative z-10 rounded-xl bg-surface shadow-overlay ring-1 ring-accent/40' : ''
              }`}
            >
              {isDeleting ? (
                <div className="flex items-center justify-between gap-3 rounded-xl bg-danger-soft/50 px-3 py-2.5 motion-safe:animate-fade-in">
                  <p className="min-w-0 flex-1 text-danger-soft-foreground text-xs leading-relaxed">
                    {count > 0 ? `删除「${label}」？${count} 位好友将移至默认分组` : `删除「${label}」？`}
                  </p>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="secondary"
                      isDisabled={deleteMutation.isPending}
                      onPress={() => setDeletingId(null)}
                    >
                      取消
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      isDisabled={!online}
                      isPending={deleteMutation.isPending}
                      onPress={() => deleteMutation.mutate({ categoryId: category.id })}
                    >
                      删除
                    </Button>
                  </div>
                </div>
              ) : isEditing ? (
                <form
                  onSubmit={(event) => submitRename(event, category)}
                  className="flex items-center gap-1.5 px-3 py-2 motion-safe:animate-fade-in"
                  noValidate
                >
                  <TextField
                    variant="secondary"
                    aria-label="分组名称"
                    value={editingName}
                    onChange={setEditingName}
                    isDisabled={renameMutation.isPending}
                    className="min-w-0 flex-1"
                  >
                    <Input
                      placeholder="输入分组名称"
                      maxLength={maxFriendCategoryNameLength}
                      autoFocus
                      onFocus={(event) => event.currentTarget.select()}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.preventDefault();
                          event.stopPropagation();
                          cancelRename();
                        }
                      }}
                      className="h-8 px-2.5 py-1 text-sm"
                    />
                  </TextField>
                  <Button
                    type="submit"
                    size="sm"
                    variant="secondary"
                    isIconOnly
                    aria-label="保存分组名称"
                    isDisabled={!online || !editingName.trim()}
                    isPending={renameMutation.isPending}
                    className="size-8 shrink-0"
                  >
                    {renameMutation.isPending ? (
                      <Spinner size="sm" color="current" className="size-3.5" />
                    ) : (
                      <Check className="size-4" aria-hidden="true" />
                    )}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    isIconOnly
                    aria-label="取消重命名"
                    isDisabled={renameMutation.isPending}
                    onPress={cancelRename}
                    className="size-8 shrink-0 text-muted hover:text-foreground"
                  >
                    <X className="size-4" aria-hidden="true" />
                  </Button>
                </form>
              ) : (
                <div className="flex items-center gap-1.5 px-2 py-2">
                  <button
                    type="button"
                    aria-label={`拖动或按上下方向键排序：${label}`}
                    disabled={!canDrag}
                    onPointerDown={(event) => startDrag(category.id, event)}
                    onKeyDown={(event) => handleDragKeyDown(category.id, event)}
                    className="flex size-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-muted outline-none transition-colors hover:bg-default-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus active:cursor-grabbing disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
                  >
                    <GripVertical className="size-4" aria-hidden="true" />
                  </button>
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="min-w-0 truncate font-medium text-sm">{label}</span>
                    {isDefault && (
                      <Chip size="sm" variant="soft" className="h-5 shrink-0 px-1.5 text-[11px]">
                        默认
                      </Chip>
                    )}
                  </div>
                  <span className="shrink-0 pr-1 text-muted text-xs tabular-nums">{count}</span>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      isIconOnly
                      aria-label={`编辑 ${label} 中的好友`}
                      isDisabled={disableRowActions || editingId !== null || deletingId !== null}
                      onPress={() => setPickingCategoryId(category.id)}
                      className="size-7 text-muted hover:text-foreground"
                    >
                      <ListChecks className="size-3.5" aria-hidden="true" />
                    </Button>
                    <Dropdown>
                      <Button
                        variant="ghost"
                        size="sm"
                        isIconOnly
                        aria-label={`更多操作：${label}`}
                        isDisabled={disableRowActions}
                        className="size-7 text-muted hover:text-foreground"
                      >
                        <Ellipsis className="size-4" aria-hidden="true" />
                      </Button>
                      <Dropdown.Popover placement="bottom end" offset={4} className="app-no-drag min-w-32 rounded-xl">
                        <Dropdown.Menu
                          aria-label={`${label} 操作`}
                          className="gap-0.5"
                          disabledKeys={[
                            ...(index === 0 ? ['up'] : []),
                            ...(index === displayedCategories.length - 1 ? ['down'] : []),
                          ]}
                          onAction={(key) => {
                            if (key === 'rename') startRename(category);
                            else if (key === 'up') moveBy(category.id, -1);
                            else if (key === 'down') moveBy(category.id, 1);
                            else if (key === 'delete') {
                              setEditingId(null);
                              setDeletingId(category.id);
                            }
                          }}
                        >
                          <ContextMenuItem id="rename" icon={<Pencil className="size-3.5" />} label="重命名" />
                          <ContextMenuItem id="up" icon={<ArrowUp className="size-3.5" />} label="上移" />
                          <ContextMenuItem id="down" icon={<ArrowDown className="size-3.5" />} label="下移" />
                          {!isDefault && <Separator />}
                          {!isDefault && (
                            <ContextMenuItem
                              id="delete"
                              variant="danger"
                              icon={<Trash2 className="size-3.5" />}
                              label="删除"
                            />
                          )}
                        </Dropdown.Menu>
                      </Dropdown.Popover>
                    </Dropdown>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <>
      <form onSubmit={handleCreate} className="flex shrink-0 items-center gap-2 px-4 pt-3 pb-3" noValidate>
        <TextField
          variant="secondary"
          aria-label="新建分组名称"
          value={newName}
          onChange={setNewName}
          isDisabled={!online || isBusy}
          className="min-w-0 flex-1"
        >
          <Input placeholder="新建分组名称" maxLength={maxFriendCategoryNameLength} autoFocus={autoFocusInput} />
        </TextField>
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          isDisabled={!online || isBusy || !newName.trim()}
          isPending={createMutation.isPending}
          className="shrink-0"
        >
          {!createMutation.isPending && <Plus className="size-4" aria-hidden="true" />}
          新建
        </Button>
      </form>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4">{listBody}</div>
    </>
  );
}

interface GroupPaneProps {
  autoFocusInput: boolean;
  onClose: () => void;
  onMutatingChange: (mutating: boolean) => void;
  onPickingChange: (picking: boolean) => void;
}

function GroupCategoriesPane({ autoFocusInput, onClose, onMutatingChange, onPickingChange }: GroupPaneProps) {
  const categoriesQuery = useQuery(core.contacts.groupCategories.queryOptions());
  const groupsQuery = useQuery(core.contacts.groups.queryOptions());

  const [draftIds, setDraftIds] = useState<string[] | null>(null);
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pickingCategoryId, setPickingCategoryId] = useState<string | null>(null);

  const savedCategories = useMemo(
    () => sortGroupCategories(categoriesQuery.data?.categories ?? []),
    [categoriesQuery.data?.categories],
  );
  const savedIds = useMemo(() => savedCategories.map((category) => category.id), [savedCategories]);
  const categoriesById = useMemo(
    () => new Map(savedCategories.map((category) => [category.id, category])),
    [savedCategories],
  );
  const assignments = categoriesQuery.data?.assignments ?? {};

  const displayedCategories = useMemo<GroupCategory[]>(() => {
    if (!draftIds) return savedCategories;
    const byId = new Map(savedCategories.map((category) => [category.id, category]));
    const ordered: GroupCategory[] = [];
    for (const id of draftIds) {
      const match = byId.get(id);
      if (!match) continue;
      ordered.push(match);
      byId.delete(id);
    }
    for (const remaining of savedCategories) {
      if (byId.has(remaining.id)) ordered.push(remaining);
    }
    return ordered;
  }, [draftIds, savedCategories]);

  const displayedIds = useMemo(() => displayedCategories.map((category) => category.id), [displayedCategories]);

  const countsByCategory = useMemo(() => {
    const counts = new Map<string, number>();
    for (const group of groupsQuery.data ?? []) {
      const assignedId = assignments[String(group.uin)];
      if (assignedId) counts.set(assignedId, (counts.get(assignedId) ?? 0) + 1);
    }
    return counts;
  }, [assignments, groupsQuery.data]);

  const createMutation = useMutation({
    ...core.contacts.createGroupCategory.mutationOptions(),
    onSuccess: () => {
      setNewName('');
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const renameMutation = useMutation({
    ...core.contacts.renameGroupCategory.mutationOptions(),
    onSuccess: () => {
      setEditingId(null);
      setEditingName('');
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const deleteMutation = useMutation({
    ...core.contacts.deleteGroupCategory.mutationOptions(),
    onSuccess: () => {
      setDeletingId(null);
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const reorderMutation = useMutation({
    ...core.contacts.reorderGroupCategories.mutationOptions(),
    onSuccess: () => {
      setDraftIds(null);
    },
    onError: (error) => {
      setDraftIds(null);
      toast.danger(errorMessage(error));
    },
  });

  const saveMembersMutation = useMutation({
    ...core.contacts.setGroupCategoryMembers.mutationOptions(),
    onSuccess: () => {
      setPickingCategoryId(null);
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const isMutating =
    createMutation.isPending ||
    renameMutation.isPending ||
    deleteMutation.isPending ||
    reorderMutation.isPending ||
    saveMembersMutation.isPending;

  useEffect(() => {
    onMutatingChange(isMutating);
    return () => onMutatingChange(false);
  }, [isMutating, onMutatingChange]);

  const updateOrder = useCallback(
    (nextIds: string[]) => {
      setDraftIds(sameOrder(nextIds, savedIds) ? null : nextIds);
    },
    [savedIds],
  );

  const { mutate: commitReorder } = reorderMutation;
  const commitOrder = useCallback(
    (nextIds: string[]) => {
      if (nextIds.length === 0 || sameOrder(nextIds, savedIds)) {
        setDraftIds(null);
        return;
      }
      commitReorder({ categoryIds: nextIds });
    },
    [commitReorder, savedIds],
  );

  const canDrag = !isMutating && editingId === null && deletingId === null;
  const { listRef, draggingId, bindRowRef, startDrag, handleDragKeyDown, moveBy } = useAnimatedReorder({
    displayedIds,
    canDrag,
    onOrderChange: updateOrder,
    onOrderCommit: commitOrder,
  });

  const pickingCategory = pickingCategoryId ? categoriesById.get(pickingCategoryId) : undefined;

  useEffect(() => {
    onPickingChange(pickingCategory !== undefined);
    return () => onPickingChange(false);
  }, [onPickingChange, pickingCategory]);

  const pickerCandidates = useMemo<PickerCandidate[]>(() => {
    if (!pickingCategory) return [];
    return [...(groupsQuery.data ?? [])]
      .sort((a, b) => compareNames(groupName(a), groupName(b)))
      .map((group) => {
        const assignedId = assignments[String(group.uin)];
        const otherCategory =
          assignedId && assignedId !== pickingCategory.id ? categoriesById.get(assignedId) : undefined;
        return {
          uin: group.uin,
          peer: { scene: 'group' as const, uin: group.uin },
          name: groupName(group),
          searchNames: [group.remark, group.name],
          otherCategoryName: otherCategory?.name,
        };
      });
  }, [assignments, categoriesById, groupsQuery.data, pickingCategory]);

  const initialPickerSelected = useMemo(() => {
    const set = new Set<number>();
    if (!pickingCategory) return set;
    for (const group of groupsQuery.data ?? []) {
      if (assignments[String(group.uin)] === pickingCategory.id) set.add(group.uin);
    }
    return set;
  }, [assignments, groupsQuery.data, pickingCategory]);

  if (pickingCategory) {
    return (
      <CategoryMembersPicker
        key={`group:${pickingCategory.id}`}
        heading={pickingCategory.name}
        candidates={pickerCandidates}
        initialSelected={initialPickerSelected}
        isPending={groupsQuery.isPending}
        error={groupsQuery.error}
        isFetching={groupsQuery.isFetching}
        isSaving={saveMembersMutation.isPending}
        searchPlaceholder="搜索群聊"
        emptyLabel="还没有群聊"
        emptySearchLabel="没有找到群聊"
        unitLabel="个群聊"
        onRetry={() => void groupsQuery.refetch()}
        onSave={(groupUins) => saveMembersMutation.mutate({ categoryId: pickingCategory.id, groupUins })}
        onBack={() => setPickingCategoryId(null)}
        onClose={onClose}
      />
    );
  }

  const atLimit = savedCategories.length >= maxGroupCategories;

  const handleCreate = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = newName.trim();
    if (isMutating || !trimmed || atLimit) return;
    createMutation.mutate({ name: trimmed });
  };

  const startRename = (category: GroupCategory) => {
    if (isMutating) return;
    setDeletingId(null);
    setEditingId(category.id);
    setEditingName(category.name);
  };

  const cancelRename = () => {
    if (renameMutation.isPending) return;
    setEditingId(null);
    setEditingName('');
  };

  const submitRename = (event: FormEvent, category: GroupCategory) => {
    event.preventDefault();
    if (isMutating) return;
    const trimmed = editingName.trim();
    if (!trimmed) return;
    if (trimmed === category.name) {
      setEditingId(null);
      setEditingName('');
      return;
    }
    renameMutation.mutate({ categoryId: category.id, name: trimmed });
  };

  let listBody: ReactNode;
  if (categoriesQuery.isPending) {
    listBody = (
      <div className="flex flex-1 items-center justify-center py-12">
        <Spinner />
      </div>
    );
  } else if (categoriesQuery.isError) {
    listBody = (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
        <p className="text-danger text-sm">{errorMessage(categoriesQuery.error)}</p>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void categoriesQuery.refetch()}
          isPending={categoriesQuery.isFetching}
        >
          重试
        </Button>
      </div>
    );
  } else if (displayedCategories.length === 0) {
    listBody = <p className="py-10 text-center text-muted text-sm">暂无群聊分组</p>;
  } else {
    listBody = (
      <ul
        ref={listRef}
        className="relative shrink-0 divide-y divide-separator rounded-2xl border border-separator bg-surface"
      >
        {displayedCategories.map((category, index) => {
          const count = countsByCategory.get(category.id) ?? 0;
          const isEditing = editingId === category.id;
          const isDeleting = deletingId === category.id;
          const isDragging = draggingId === category.id;
          const disableRowActions = isMutating;

          return (
            <li
              key={category.id}
              ref={bindRowRef(category.id)}
              className={`first:rounded-t-2xl last:rounded-b-2xl ${
                isDragging ? 'relative z-10 rounded-xl bg-surface shadow-overlay ring-1 ring-accent/40' : ''
              }`}
            >
              {isDeleting ? (
                <div className="flex items-center justify-between gap-3 rounded-xl bg-danger-soft/50 px-3 py-2.5 motion-safe:animate-fade-in">
                  <p className="min-w-0 flex-1 text-danger-soft-foreground text-xs leading-relaxed">
                    {count > 0 ? `删除「${category.name}」？${count} 个群聊将移至未分组` : `删除「${category.name}」？`}
                  </p>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="secondary"
                      isDisabled={deleteMutation.isPending}
                      onPress={() => setDeletingId(null)}
                    >
                      取消
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      isPending={deleteMutation.isPending}
                      onPress={() => deleteMutation.mutate({ categoryId: category.id })}
                    >
                      删除
                    </Button>
                  </div>
                </div>
              ) : isEditing ? (
                <form
                  onSubmit={(event) => submitRename(event, category)}
                  className="flex items-center gap-1.5 px-3 py-2 motion-safe:animate-fade-in"
                  noValidate
                >
                  <TextField
                    variant="secondary"
                    aria-label="分组名称"
                    value={editingName}
                    onChange={setEditingName}
                    isDisabled={renameMutation.isPending}
                    className="min-w-0 flex-1"
                  >
                    <Input
                      placeholder="输入分组名称"
                      maxLength={maxGroupCategoryNameLength}
                      autoFocus
                      onFocus={(event) => event.currentTarget.select()}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.preventDefault();
                          event.stopPropagation();
                          cancelRename();
                        }
                      }}
                      className="h-8 px-2.5 py-1 text-sm"
                    />
                  </TextField>
                  <Button
                    type="submit"
                    size="sm"
                    variant="secondary"
                    isIconOnly
                    aria-label="保存分组名称"
                    isDisabled={!editingName.trim()}
                    isPending={renameMutation.isPending}
                    className="size-8 shrink-0"
                  >
                    {renameMutation.isPending ? (
                      <Spinner size="sm" color="current" className="size-3.5" />
                    ) : (
                      <Check className="size-4" aria-hidden="true" />
                    )}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    isIconOnly
                    aria-label="取消重命名"
                    isDisabled={renameMutation.isPending}
                    onPress={cancelRename}
                    className="size-8 shrink-0 text-muted hover:text-foreground"
                  >
                    <X className="size-4" aria-hidden="true" />
                  </Button>
                </form>
              ) : (
                <div className="flex items-center gap-1.5 px-2 py-2">
                  <button
                    type="button"
                    aria-label={`拖动或按上下方向键排序：${category.name}`}
                    disabled={!canDrag}
                    onPointerDown={(event) => startDrag(category.id, event)}
                    onKeyDown={(event) => handleDragKeyDown(category.id, event)}
                    className="flex size-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-muted outline-none transition-colors hover:bg-default-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus active:cursor-grabbing disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
                  >
                    <GripVertical className="size-4" aria-hidden="true" />
                  </button>
                  <span className="min-w-0 flex-1 truncate font-medium text-sm">{category.name}</span>
                  <span className="shrink-0 pr-1 text-muted text-xs tabular-nums">{count}</span>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      isIconOnly
                      aria-label={`编辑 ${category.name} 中的群聊`}
                      isDisabled={disableRowActions || editingId !== null || deletingId !== null}
                      onPress={() => setPickingCategoryId(category.id)}
                      className="size-7 text-muted hover:text-foreground"
                    >
                      <ListChecks className="size-3.5" aria-hidden="true" />
                    </Button>
                    <Dropdown>
                      <Button
                        variant="ghost"
                        size="sm"
                        isIconOnly
                        aria-label={`更多操作：${category.name}`}
                        isDisabled={disableRowActions}
                        className="size-7 text-muted hover:text-foreground"
                      >
                        <Ellipsis className="size-4" aria-hidden="true" />
                      </Button>
                      <Dropdown.Popover placement="bottom end" offset={4} className="app-no-drag min-w-32 rounded-xl">
                        <Dropdown.Menu
                          aria-label={`${category.name} 操作`}
                          className="gap-0.5"
                          disabledKeys={[
                            ...(index === 0 ? ['up'] : []),
                            ...(index === displayedCategories.length - 1 ? ['down'] : []),
                          ]}
                          onAction={(key) => {
                            if (key === 'rename') startRename(category);
                            else if (key === 'up') moveBy(category.id, -1);
                            else if (key === 'down') moveBy(category.id, 1);
                            else if (key === 'delete') {
                              setEditingId(null);
                              setDeletingId(category.id);
                            }
                          }}
                        >
                          <ContextMenuItem id="rename" icon={<Pencil className="size-3.5" />} label="重命名" />
                          <ContextMenuItem id="up" icon={<ArrowUp className="size-3.5" />} label="上移" />
                          <ContextMenuItem id="down" icon={<ArrowDown className="size-3.5" />} label="下移" />
                          <Separator />
                          <ContextMenuItem
                            id="delete"
                            variant="danger"
                            icon={<Trash2 className="size-3.5" />}
                            label="删除"
                          />
                        </Dropdown.Menu>
                      </Dropdown.Popover>
                    </Dropdown>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <>
      <form onSubmit={handleCreate} className="flex shrink-0 items-center gap-2 px-4 pt-3 pb-3" noValidate>
        <TextField
          variant="secondary"
          aria-label="新建分组名称"
          value={newName}
          onChange={setNewName}
          isDisabled={isMutating || atLimit}
          className="min-w-0 flex-1"
        >
          <Input placeholder="新建分组名称" maxLength={maxGroupCategoryNameLength} autoFocus={autoFocusInput} />
        </TextField>
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          isDisabled={isMutating || atLimit || !newName.trim()}
          isPending={createMutation.isPending}
          className="shrink-0"
        >
          {!createMutation.isPending && <Plus className="size-4" aria-hidden="true" />}
          新建
        </Button>
      </form>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4">{listBody}</div>
    </>
  );
}

interface ContentProps {
  initialTab: NotificationScene;
  online: boolean;
  onClose: () => void;
  onMutatingChange: (mutating: boolean) => void;
}

function CategoriesDialogContent({ initialTab, online, onClose, onMutatingChange }: ContentProps) {
  const [activeTab, setActiveTab] = useState<NotificationScene>(initialTab);
  const [hasSwitchedTab, setHasSwitchedTab] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const [isPicking, setIsPicking] = useState(false);
  const [friendRefreshSeq, setFriendRefreshSeq] = useState(0);

  const refreshFriendCategories = useMutation({
    ...core.contacts.refreshCategories.mutationOptions(),
    onSuccess: () => {
      setFriendRefreshSeq((seq) => seq + 1);
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const handleMutatingChange = useCallback(
    (mutating: boolean) => {
      setIsMutating(mutating);
      onMutatingChange(mutating);
    },
    [onMutatingChange],
  );

  return (
    <>
      {!isPicking && (
        <>
          <header className="grid h-12 shrink-0 grid-cols-[4.5rem_1fr_4.5rem] items-center gap-2 border-separator border-b bg-surface px-3.5">
            <div />
            <Modal.Heading className="truncate text-center font-medium text-foreground text-sm">管理分组</Modal.Heading>
            <div className="flex items-center justify-end gap-1">
              {activeTab === 'friend' && (
                <Button
                  variant="ghost"
                  size="sm"
                  isIconOnly
                  aria-label="刷新分组"
                  isDisabled={!online || isMutating || refreshFriendCategories.isPending}
                  onPress={() => refreshFriendCategories.mutate()}
                >
                  <RefreshCw
                    className={`size-4 ${refreshFriendCategories.isPending ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                </Button>
              )}
              <Button variant="ghost" size="sm" isIconOnly aria-label="关闭" isDisabled={isMutating} onPress={onClose}>
                <X className="size-4" aria-hidden="true" />
              </Button>
            </div>
          </header>

          <div className="shrink-0 px-4 pt-3.5">
            <Tabs
              selectedKey={activeTab}
              onSelectionChange={(key) => {
                if (isMutating) return;
                setHasSwitchedTab(true);
                setActiveTab(key as NotificationScene);
              }}
            >
              <Tabs.ListContainer>
                <Tabs.List aria-label="分组类型">
                  <Tabs.Tab id="friend" isDisabled={isMutating}>
                    好友分组
                    <Tabs.Indicator />
                  </Tabs.Tab>
                  <Tabs.Tab id="group" isDisabled={isMutating}>
                    群聊分组
                    <Tabs.Indicator />
                  </Tabs.Tab>
                </Tabs.List>
              </Tabs.ListContainer>
            </Tabs>
          </div>
        </>
      )}

      {activeTab === 'group' ? (
        <GroupCategoriesPane
          autoFocusInput={!hasSwitchedTab}
          onClose={onClose}
          onMutatingChange={handleMutatingChange}
          onPickingChange={setIsPicking}
        />
      ) : (
        <FriendCategoriesPane
          online={online}
          autoFocusInput={!hasSwitchedTab}
          refreshSeq={friendRefreshSeq}
          refreshPending={refreshFriendCategories.isPending}
          onClose={onClose}
          onMutatingChange={handleMutatingChange}
          onPickingChange={setIsPicking}
        />
      )}
    </>
  );
}

interface Props {
  isOpen: boolean;
  initialTab: NotificationScene;
  online: boolean;
  onClose: () => void;
}

/** Unified modal dialog for managing server friend categories and local per-profile group categories. */
export default function CategoriesDialog({ isOpen, initialTab, online, onClose }: Props) {
  const [isMutating, setIsMutating] = useState(false);

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !isMutating) onClose();
      }}
      isDismissable={!isMutating}
      className="app-no-drag"
    >
      <Modal.Container size="md" scroll="inside">
        <Modal.Dialog className="flex h-[min(78vh,560px)] flex-col overflow-hidden rounded-2xl bg-background p-0">
          {isOpen && (
            <CategoriesDialogContent
              initialTab={initialTab}
              online={online}
              onClose={onClose}
              onMutatingChange={setIsMutating}
            />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
