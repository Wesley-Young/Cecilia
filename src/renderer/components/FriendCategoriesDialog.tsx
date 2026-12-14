import {
  type FriendCategory,
  friendCategoryLabel,
  maxFriendCategoryNameLength,
  sortFriendCategories,
} from '@acidify/cecilia-core/model/contact';
import { Button, Chip, Input, Modal, Spinner, TextField, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Check, GripVertical, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import {
  type FormEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { core, errorMessage } from '@/lib/rpc';

const dragThresholdPx = 4;

interface DragSession {
  id: number;
  pointerId: number;
  startY: number;
  active: boolean;
}

function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return [...items];
  const next = [...items];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return [...items];
  next.splice(to, 0, moved);
  return next;
}

function sameIdOrder(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

interface ContentProps {
  online: boolean;
  onClose: () => void;
  onMutatingChange: (mutating: boolean) => void;
}

function FriendCategoriesContent({ online, onClose, onMutatingChange }: ContentProps) {
  const categoriesQuery = useQuery(core.contacts.categories.queryOptions());
  const friendsQuery = useQuery(core.contacts.friends.queryOptions());

  const [draftIds, setDraftIds] = useState<number[] | null>(null);
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingName, setEditingName] = useState('');
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [draggingId, setDraggingId] = useState<number | null>(null);

  const rowRefs = useRef(new Map<number, HTMLLIElement>());
  const dragRef = useRef<DragSession | null>(null);

  const serverCategories = useMemo(() => sortFriendCategories(categoriesQuery.data ?? []), [categoriesQuery.data]);
  const serverIds = useMemo(() => serverCategories.map((category) => category.id), [serverCategories]);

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
  const displayedIdsRef = useRef(displayedIds);
  displayedIdsRef.current = displayedIds;

  const isOrderDirty = useMemo(() => !sameIdOrder(displayedIds, serverIds), [displayedIds, serverIds]);

  const countsByCategory = useMemo(() => {
    const counts = new Map<number, number>();
    for (const friend of friendsQuery.data ?? []) {
      counts.set(friend.categoryId, (counts.get(friend.categoryId) ?? 0) + 1);
    }
    return counts;
  }, [friendsQuery.data]);

  const refreshMutation = useMutation({
    ...core.contacts.refreshCategories.mutationOptions(),
    onSuccess: () => {
      setDraftIds(null);
      setEditingId(null);
      setDeletingId(null);
      toast('好友分组已刷新');
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const createMutation = useMutation({
    ...core.contacts.createFriendCategory.mutationOptions(),
    onSuccess: () => {
      setNewName('');
      toast('已新建分组');
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const renameMutation = useMutation({
    ...core.contacts.renameFriendCategory.mutationOptions(),
    onSuccess: () => {
      setEditingId(null);
      setEditingName('');
      toast('分组名称已更新');
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const deleteMutation = useMutation({
    ...core.contacts.deleteFriendCategory.mutationOptions(),
    onSuccess: () => {
      setDeletingId(null);
      toast('分组已删除');
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const reorderMutation = useMutation({
    ...core.contacts.reorderFriendCategories.mutationOptions(),
    onSuccess: () => {
      setDraftIds(null);
      toast('分组顺序已保存');
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const isMutating =
    createMutation.isPending || renameMutation.isPending || deleteMutation.isPending || reorderMutation.isPending;
  const isBusy = isMutating || refreshMutation.isPending;

  useEffect(() => {
    onMutatingChange(isMutating);
    return () => onMutatingChange(false);
  }, [isMutating, onMutatingChange]);

  const updateOrder = useCallback(
    (nextIds: number[]) => {
      setDraftIds(sameIdOrder(nextIds, serverIds) ? null : nextIds);
    },
    [serverIds],
  );

  const moveBy = useCallback(
    (id: number, delta: -1 | 1) => {
      const ids = displayedIdsRef.current;
      const from = ids.indexOf(id);
      if (from === -1) return;
      const to = from + delta;
      if (to < 0 || to >= ids.length) return;
      updateOrder(moveItem(ids, from, to));
    },
    [updateOrder],
  );

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const session = dragRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      if (!session.active) {
        if (Math.abs(event.clientY - session.startY) < dragThresholdPx) return;
        session.active = true;
        setDraggingId(session.id);
      }
      const ids = displayedIdsRef.current;
      const from = ids.indexOf(session.id);
      if (from === -1) return;
      let target = ids.length - 1;
      for (let index = 0; index < ids.length; index++) {
        const candidateId = ids[index];
        if (candidateId === undefined) continue;
        const element = rowRefs.current.get(candidateId);
        if (!element) continue;
        const rect = element.getBoundingClientRect();
        if (event.clientY < rect.top + rect.height / 2) {
          target = index;
          break;
        }
      }
      if (target !== from) {
        updateOrder(moveItem(ids, from, target));
      }
    };

    const endDrag = (event: PointerEvent) => {
      const session = dragRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      dragRef.current = null;
      setDraggingId(null);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', endDrag);
      window.removeEventListener('pointercancel', endDrag);
    };
  }, [updateOrder]);

  const startDrag = (id: number, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !online || isBusy || editingId !== null || deletingId !== null) return;
    event.preventDefault();
    dragRef.current = {
      id,
      pointerId: event.pointerId,
      startY: event.clientY,
      active: false,
    };
  };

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

  const saveOrder = () => {
    if (!online || isBusy || !isOrderDirty || displayedIds.length === 0) return;
    reorderMutation.mutate({ categoryIds: displayedIds });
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
      <ul className="shrink-0 divide-y divide-separator overflow-hidden rounded-2xl border border-separator bg-surface">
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
              ref={(element) => {
                if (element) rowRefs.current.set(category.id, element);
                else rowRefs.current.delete(category.id);
              }}
              className={`transition-colors ${isDragging ? 'bg-accent-soft ring-2 ring-focus ring-inset' : ''}`}
            >
              {isDeleting ? (
                <div className="flex items-center justify-between gap-3 bg-danger-soft/50 px-3 py-2.5 motion-safe:animate-fade-in">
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
                    aria-label={`拖动排序：${label}`}
                    disabled={disableRowActions || editingId !== null || deletingId !== null}
                    onPointerDown={(event) => startDrag(category.id, event)}
                    className="flex size-7 shrink-0 cursor-grab items-center justify-center rounded-lg text-muted outline-none transition-colors hover:bg-default-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus active:cursor-grabbing disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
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
                      aria-label={`上移 ${label}`}
                      isDisabled={disableRowActions || index === 0}
                      onPress={() => moveBy(category.id, -1)}
                      className="size-7 text-muted hover:text-foreground"
                    >
                      <ArrowUp className="size-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      isIconOnly
                      aria-label={`下移 ${label}`}
                      isDisabled={disableRowActions || index === displayedCategories.length - 1}
                      onPress={() => moveBy(category.id, 1)}
                      className="size-7 text-muted hover:text-foreground"
                    >
                      <ArrowDown className="size-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      isIconOnly
                      aria-label={`重命名 ${label}`}
                      isDisabled={disableRowActions}
                      onPress={() => startRename(category)}
                      className="size-7 text-muted hover:text-foreground"
                    >
                      <Pencil className="size-3.5" aria-hidden="true" />
                    </Button>
                    {!isDefault && (
                      <Button
                        variant="ghost"
                        size="sm"
                        isIconOnly
                        aria-label={`删除 ${label}`}
                        isDisabled={disableRowActions}
                        onPress={() => {
                          setEditingId(null);
                          setDeletingId(category.id);
                        }}
                        className="size-7 text-muted hover:text-danger"
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      </Button>
                    )}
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
      <header className="grid h-12 shrink-0 grid-cols-[4.5rem_1fr_4.5rem] items-center gap-2 border-separator border-b bg-surface px-3.5">
        <div />
        <Modal.Heading className="truncate text-center font-medium text-foreground text-sm">管理好友分组</Modal.Heading>
        <div className="flex items-center justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label="刷新分组"
            isDisabled={!online || isBusy}
            onPress={() => refreshMutation.mutate()}
          >
            <RefreshCw className={`size-4 ${refreshMutation.isPending ? 'animate-spin' : ''}`} aria-hidden="true" />
          </Button>
          <Button variant="ghost" size="sm" isIconOnly aria-label="关闭" isDisabled={isMutating} onPress={onClose}>
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </header>

      <form onSubmit={handleCreate} className="flex shrink-0 items-center gap-2 px-4 pt-4 pb-3" noValidate>
        <TextField
          variant="secondary"
          aria-label="新建分组名称"
          value={newName}
          onChange={setNewName}
          isDisabled={!online || isBusy}
          className="min-w-0 flex-1"
        >
          <Input placeholder="新建分组名称" maxLength={maxFriendCategoryNameLength} autoFocus />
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

      <footer className="flex shrink-0 items-center justify-end gap-2 border-separator border-t bg-surface px-4 py-3">
        {isOrderDirty && (
          <Button
            size="sm"
            variant="ghost"
            isDisabled={isBusy}
            onPress={() => setDraftIds(null)}
            className="mr-auto text-muted hover:text-foreground"
          >
            重置顺序
          </Button>
        )}
        <Button size="sm" variant="secondary" isDisabled={isMutating} onPress={onClose}>
          关闭
        </Button>
        <Button
          size="sm"
          variant="primary"
          isDisabled={!online || !isOrderDirty || isBusy || editingId !== null || deletingId !== null}
          isPending={reorderMutation.isPending}
          onPress={saveOrder}
        >
          保存顺序
        </Button>
      </footer>
    </>
  );
}

interface Props {
  isOpen: boolean;
  online: boolean;
  onClose: () => void;
}

/** Unified modal dialog for refreshing, creating, renaming, deleting, and reordering server friend categories. */
export default function FriendCategoriesDialog({ isOpen, online, onClose }: Props) {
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
        <Modal.Dialog className="flex h-[min(78vh,540px)] flex-col overflow-hidden rounded-2xl bg-background p-0">
          {isOpen && <FriendCategoriesContent online={online} onClose={onClose} onMutatingChange={setIsMutating} />}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
