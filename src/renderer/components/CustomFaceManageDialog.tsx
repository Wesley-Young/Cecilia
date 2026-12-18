import { type CustomFace, maxCustomFaceDescLength } from '@acidify/cecilia-core/model/face';
import {
  AlertDialog,
  Button,
  Checkbox,
  FieldError,
  Input,
  Label,
  Modal,
  SearchField,
  Spinner,
  Tabs,
  TextField,
  toast,
} from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Check, ImageOff, Pencil, RefreshCw, Sticker, Trash2, X } from 'lucide-react';
import { type FormEvent, type KeyboardEvent, useEffect, useEffectEvent, useMemo, useState } from 'react';
import { VList } from 'virtua';

import { customFaceSearchNames } from '@/lib/faces';
import { core, errorMessage, queryClient, shell } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

type FilterMode = 'all' | 'remarked' | 'unremarked';

const filterLabels = {
  all: '全部',
  remarked: '有备注',
  unremarked: '无备注',
} satisfies Record<FilterMode, string>;

/** Small cached thumbnail preview for a favorited custom face, used in dialogs. */
export function CustomFacePreview({ accountId, url }: { accountId: string | null; url: string }) {
  const cached =
    accountId !== null ? queryClient.getQueryData(shell.media.customFace.queryKey({ accountId, url })) : undefined;
  const assetQuery = useQuery(
    shell.media.customFace.queryOptions(
      { accountId: accountId ?? '', url },
      { enabled: accountId !== null && cached === undefined },
    ),
  );
  const src = cached?.src ?? assetQuery.data?.src;

  return (
    <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-default p-1">
      {src ? (
        <img src={src} alt="" draggable={false} decoding="async" className="size-full object-contain" />
      ) : (
        <Sticker aria-hidden="true" className="size-5 text-muted/60" />
      )}
    </span>
  );
}

/** Confirmation dialog for permanently removing one or more favorited custom faces. */
export function DeleteCustomFaceDialog({
  accountId,
  faces,
  onDeleted,
  onClose,
}: {
  accountId: string | null;
  faces: readonly CustomFace[];
  onDeleted?: (deletedIds: readonly string[]) => void;
  onClose: () => void;
}) {
  const remove = useMutation(
    core.faces.customDelete.mutationOptions({
      onSuccess: (next, variables) => {
        queryClient.setQueryData(core.faces.customList.queryKey(), next);
        toast(variables.resIds.length === 1 ? '已删除收藏表情' : `已删除 ${variables.resIds.length} 张收藏表情`);
        onDeleted?.(variables.resIds);
        onClose();
      },
    }),
  );

  const close = () => {
    if (remove.isPending) return;
    onClose();
  };

  const single = faces.length === 1 ? faces[0] : undefined;
  const singleDesc = single?.desc.trim();

  return (
    <AlertDialog.Backdrop
      isOpen
      onOpenChange={(open) => !open && close()}
      isDismissable={!remove.isPending}
      isKeyboardDismissDisabled={remove.isPending}
      className="app-no-drag"
    >
      <AlertDialog.Container>
        <AlertDialog.Dialog className="w-80">
          <AlertDialog.Header>
            <AlertDialog.Heading>{single ? '删除收藏表情？' : `删除 ${faces.length} 张收藏表情？`}</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body>
            {single ? (
              <div className="flex items-center gap-3">
                <CustomFacePreview accountId={accountId} url={single.url} />
                <p className="min-w-0 flex-1">
                  {singleDesc
                    ? `将从收藏表情中移除「${singleDesc}」，此操作无法撤销。`
                    : '将从收藏表情中移除这张表情，此操作无法撤销。'}
                </p>
              </div>
            ) : (
              <p>将从收藏表情中移除选中的 {faces.length} 张表情，此操作无法撤销。</p>
            )}
            {remove.error && <p className="mt-2 text-danger text-xs">{errorMessage(remove.error)}</p>}
          </AlertDialog.Body>
          <AlertDialog.Footer>
            <Button variant="secondary" autoFocus onPress={close} isDisabled={remove.isPending}>
              取消
            </Button>
            <Button
              variant="danger"
              isPending={remove.isPending}
              onPress={() => remove.mutate({ resIds: faces.map((face) => face.resId) })}
            >
              删除
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}

function RowThumbnail({
  accountId,
  url,
  refreshGeneration,
}: {
  accountId: string | null;
  url: string;
  refreshGeneration: number;
}) {
  const [brokenSrc, setBrokenSrc] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  const assetQuery = useQuery(
    shell.media.customFace.queryOptions({ accountId: accountId ?? '', url }, { enabled: accountId !== null }),
  );
  const reload = useMutation(
    shell.media.reloadCustomFace.mutationOptions({
      onSuccess: (next, variables) => {
        queryClient.setQueryData(shell.media.customFace.queryKey({ accountId: variables.accountId, url }), next);
        setBrokenSrc(undefined);
        setAttempt((count) => count + 1);
      },
    }),
  );

  const asset = assetQuery.data;
  const imgSrc = asset ? (attempt > 0 ? `${asset.src}?r=${attempt}` : asset.src) : undefined;
  const imgBroken = imgSrc !== undefined && brokenSrc === imgSrc;
  const reloading = reload.isPending || (assetQuery.isFetching && (!asset || imgBroken));
  const broken = !reloading && (reload.isError || assetQuery.isError || imgBroken);
  const loading = !broken && (reloading || accountId === null || assetQuery.isPending);

  const onRefresh = useEffectEvent(() => {
    if (accountId && (brokenSrc !== undefined || reload.isError) && !reload.isPending) {
      reload.mutate({ accountId, url });
    }
  });

  useEffect(() => {
    if (refreshGeneration === 0) return;
    onRefresh();
  }, [refreshGeneration]);

  if (broken) {
    return (
      <button
        type="button"
        aria-label="重新加载表情"
        onClick={() => accountId && reload.mutate({ accountId, url })}
        className="flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-default p-1 text-muted/60 outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
      >
        <ImageOff aria-hidden="true" className="size-5" />
      </button>
    );
  }

  return (
    <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-default p-1">
      {loading ? (
        <span aria-hidden="true" className="size-full rounded-lg bg-default-hover/60" />
      ) : imgSrc ? (
        <img
          key={imgSrc}
          src={imgSrc}
          alt=""
          draggable={false}
          decoding="async"
          onError={() => setBrokenSrc(imgSrc)}
          className="size-full object-contain"
        />
      ) : null}
    </span>
  );
}

function CustomFaceManageRow({
  accountId,
  face,
  index,
  online,
  refreshGeneration,
  selected,
  editing,
  draftDesc,
  saving,
  saveError,
  onToggleSelect,
  onStartEdit,
  onDraftChange,
  onCancelEdit,
  onSaveEdit,
  onDelete,
}: {
  accountId: string | null;
  face: CustomFace;
  index: number;
  online: boolean;
  refreshGeneration: number;
  selected: boolean;
  editing: boolean;
  draftDesc: string;
  saving: boolean;
  saveError?: string;
  onToggleSelect: (resId: string) => void;
  onStartEdit: (face: CustomFace) => void;
  onDraftChange: (value: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: (event: FormEvent) => void;
  onDelete: (face: CustomFace) => void;
}) {
  const desc = face.desc.trim();
  const canManage = online && Boolean(face.resId);

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!saving) onCancelEdit();
    }
  };

  return (
    <div
      className={`flex items-center gap-3 px-4 py-2 transition-colors ${
        selected ? 'bg-accent-soft/60' : 'hover:bg-default-hover'
      }`}
    >
      <Checkbox
        variant="secondary"
        isSelected={selected}
        isDisabled={!canManage}
        aria-label={desc ? `选择 ${desc}` : `选择收藏表情 ${index + 1}`}
        onChange={() => face.resId && onToggleSelect(face.resId)}
        className="shrink-0"
      >
        <Checkbox.Control>
          <Checkbox.Indicator />
        </Checkbox.Control>
      </Checkbox>

      <RowThumbnail accountId={accountId} url={face.url} refreshGeneration={refreshGeneration} />

      {editing ? (
        <form onSubmit={onSaveEdit} noValidate className="flex min-w-0 flex-1 items-start gap-1.5">
          <TextField
            variant="secondary"
            aria-label="表情备注"
            value={draftDesc}
            onChange={onDraftChange}
            maxLength={maxCustomFaceDescLength}
            isDisabled={saving}
            isInvalid={Boolean(saveError)}
            className="min-w-0 flex-1"
          >
            <Input placeholder="输入备注" autoFocus onKeyDown={onInputKeyDown} />
            <FieldError>{saveError}</FieldError>
          </TextField>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            isIconOnly
            isPending={saving}
            aria-label="保存备注"
            className="mt-0.5 size-8 shrink-0"
          >
            {!saving && <Check className="size-4" aria-hidden="true" />}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            isDisabled={saving}
            aria-label="取消编辑"
            onPress={onCancelEdit}
            className="mt-0.5 size-8 shrink-0 text-muted hover:text-foreground"
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </form>
      ) : (
        <>
          <div className="min-w-0 flex-1">
            {canManage ? (
              <button
                type="button"
                title={desc || '点击添加备注'}
                aria-label={desc ? `修改备注：${desc}` : '添加备注'}
                onClick={() => onStartEdit(face)}
                className="group flex max-w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5 text-left outline-none transition-colors hover:bg-default focus-visible:ring-2 focus-visible:ring-focus"
              >
                <span className={`min-w-0 truncate text-sm ${desc ? 'text-foreground' : 'text-muted'}`}>
                  {desc || '无备注'}
                </span>
              </button>
            ) : (
              <p
                title={desc || undefined}
                className={`truncate px-2 text-sm ${desc ? 'text-foreground' : 'text-muted'}`}
              >
                {desc || '无备注'}
              </p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              isDisabled={!canManage}
              aria-label={desc ? '修改备注' : '添加备注'}
              onPress={() => onStartEdit(face)}
              className="size-8 text-muted hover:text-foreground"
            >
              <Pencil className="size-3.5" aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              isDisabled={!canManage}
              aria-label="删除收藏"
              onPress={() => onDelete(face)}
              className="size-8 text-muted hover:text-danger"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function CustomFaceManageContent({
  onEditingChange,
  onDeletingChange,
  onClose,
}: {
  onEditingChange: (editing: boolean) => void;
  onDeletingChange: (deleting: boolean) => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState<FilterMode>('all');
  const [query, setQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [editingResId, setEditingResId] = useState<string | null>(null);
  const [draftDesc, setDraftDesc] = useState('');
  const [deletingFaces, setDeletingFaces] = useState<readonly CustomFace[]>();
  const [refreshGeneration, setRefreshGeneration] = useState(0);

  const loginState = useQuery(core.login.state.queryOptions());
  const online = loginState.data?.kind === 'online';
  const accountsQuery = useQuery(shell.accounts.state.queryOptions());
  const accountId = accountsQuery.data?.activeId ?? null;
  const customListQuery = useQuery(core.faces.customList.queryOptions());

  const customRefresh = useMutation(
    core.faces.customRefresh.mutationOptions({
      onSuccess: (next) => {
        queryClient.setQueryData(core.faces.customList.queryKey(), next);
        setRefreshGeneration((count) => count + 1);
      },
    }),
  );

  const saveDesc = useMutation(
    core.faces.customUpdateDesc.mutationOptions({
      onSuccess: (next) => {
        queryClient.setQueryData(core.faces.customList.queryKey(), next);
        setEditingResId(null);
        setDraftDesc('');
      },
    }),
  );

  useEffect(() => {
    onEditingChange(editingResId !== null);
  }, [editingResId, onEditingChange]);

  useEffect(() => {
    onDeletingChange(deletingFaces !== undefined && deletingFaces.length > 0);
  }, [deletingFaces, onDeletingChange]);

  useEffect(() => {
    if (!online && editingResId !== null) {
      setEditingResId(null);
      setDraftDesc('');
      saveDesc.reset();
    }
  }, [editingResId, online, saveDesc]);

  // Reverse so newly added favorites appear at the top, matching CustomFacePicker.
  const allFaces = useMemo(() => [...(customListQuery.data ?? [])].reverse(), [customListQuery.data]);
  const remarkedCount = useMemo(() => allFaces.filter((face) => face.desc.trim().length > 0).length, [allFaces]);
  const unremarkedCount = allFaces.length - remarkedCount;

  const filterCounts = {
    all: allFaces.length,
    remarked: remarkedCount,
    unremarked: unremarkedCount,
  } satisfies Record<FilterMode, number>;

  const filterFaces = useMemo(() => {
    if (filter === 'remarked') return allFaces.filter((face) => face.desc.trim().length > 0);
    if (filter === 'unremarked') return allFaces.filter((face) => face.desc.trim().length === 0);
    return allFaces;
  }, [allFaces, filter]);

  const searchIndex = useMemo(() => {
    const remarked = filterFaces.filter((face) => face.desc.trim().length > 0);
    if (remarked.length === 0) return undefined;
    return new SearchIndex(remarked, (face) => ({ names: customFaceSearchNames(face.desc) }));
  }, [filterFaces]);

  const trimmedQuery = query.trim();
  const visibleFaces = useMemo(() => {
    if (!trimmedQuery) return filterFaces;
    return searchIndex ? searchIndex.search(trimmedQuery) : [];
  }, [filterFaces, searchIndex, trimmedQuery]);

  const manageableVisibleFaces = useMemo(() => visibleFaces.filter((face) => Boolean(face.resId)), [visibleFaces]);
  const selectedFaces = useMemo(
    () => allFaces.filter((face) => Boolean(face.resId) && selectedIds.has(face.resId)),
    [allFaces, selectedIds],
  );
  const selectedVisibleCount = useMemo(
    () => manageableVisibleFaces.filter((face) => selectedIds.has(face.resId)).length,
    [manageableVisibleFaces, selectedIds],
  );
  const allVisibleSelected =
    manageableVisibleFaces.length > 0 && selectedVisibleCount === manageableVisibleFaces.length;
  const someVisibleSelected = selectedVisibleCount > 0 && !allVisibleSelected;

  const toggleSelect = (resId: string) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(resId)) next.delete(resId);
      else next.add(resId);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (allVisibleSelected) {
        for (const face of manageableVisibleFaces) next.delete(face.resId);
      } else {
        for (const face of manageableVisibleFaces) next.add(face.resId);
      }
      return next;
    });
  };

  const startEdit = (face: CustomFace) => {
    if (!online || !face.resId || saveDesc.isPending) return;
    saveDesc.reset();
    setEditingResId(face.resId);
    setDraftDesc(face.desc);
  };

  const cancelEdit = () => {
    if (saveDesc.isPending) return;
    saveDesc.reset();
    setEditingResId(null);
    setDraftDesc('');
  };

  const submitEdit = (face: CustomFace) => (event: FormEvent) => {
    event.preventDefault();
    if (saveDesc.isPending) return;
    saveDesc.mutate({ resId: face.resId, desc: draftDesc.trim(), md5: face.md5 || undefined });
  };

  const emptyMessage = trimmedQuery
    ? '没有匹配该备注的收藏表情'
    : filter === 'remarked'
      ? '还没有设置备注的收藏表情'
      : filter === 'unremarked'
        ? '所有收藏表情都已设置备注'
        : '还没有收藏的表情包';

  return (
    <>
      <header className="grid h-12 shrink-0 grid-cols-[4.5rem_1fr_4.5rem] items-center gap-2 border-separator border-b bg-surface px-3.5">
        <div />
        <Modal.Heading className="truncate text-center font-medium text-foreground text-sm">管理收藏表情</Modal.Heading>
        <div className="flex items-center justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label="刷新收藏表情"
            isDisabled={!online || customRefresh.isPending}
            onPress={() => customRefresh.mutate()}
          >
            <RefreshCw className={`size-4 ${customRefresh.isPending ? 'animate-spin' : ''}`} aria-hidden="true" />
          </Button>
          <Button variant="ghost" size="sm" isIconOnly aria-label="关闭" onPress={onClose}>
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </header>

      <div className="flex shrink-0 items-center gap-2 border-separator border-b bg-surface/50 px-3.5 py-2.5">
        <Tabs
          selectedKey={filter}
          onSelectionChange={(key) => {
            setFilter(key as FilterMode);
            if (!saveDesc.isPending) {
              saveDesc.reset();
              setEditingResId(null);
              setDraftDesc('');
            }
          }}
          className="shrink-0 gap-0"
        >
          <Tabs.ListContainer>
            <Tabs.List aria-label="备注筛选">
              {(['all', 'remarked', 'unremarked'] as const).map((mode) => (
                <Tabs.Tab key={mode} id={mode} className="h-7 w-auto shrink-0 whitespace-nowrap px-2.5 text-xs">
                  <span className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
                    <span>{filterLabels[mode]}</span>
                    <span className="text-muted">{filterCounts[mode]}</span>
                  </span>
                  <Tabs.Indicator />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>

        <SearchField
          variant="secondary"
          aria-label="搜索表情备注"
          value={query}
          onChange={setQuery}
          className="min-w-0 flex-1"
        >
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input placeholder="搜索备注" autoFocus />
            <SearchField.ClearButton />
          </SearchField.Group>
        </SearchField>
      </div>

      {customRefresh.isError && (
        <p className="shrink-0 border-separator border-b bg-surface px-4 py-1.5 text-danger text-xs">
          {errorMessage(customRefresh.error)}
        </p>
      )}

      <div className="flex min-h-0 flex-1 flex-col">
        {customListQuery.isPending ? (
          <div className="flex flex-1 items-center justify-center">
            <Spinner size="sm" aria-label="正在加载收藏表情" />
          </div>
        ) : customListQuery.isError ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
            <p className="text-danger text-sm">{errorMessage(customListQuery.error)}</p>
            <Button
              variant="secondary"
              size="sm"
              onPress={() => void customListQuery.refetch()}
              isPending={customListQuery.isFetching}
            >
              重试
            </Button>
          </div>
        ) : visibleFaces.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
            <Sticker aria-hidden="true" className="size-8 text-muted/40" />
            <p className="text-muted text-sm">{emptyMessage}</p>
            {(trimmedQuery || filter !== 'all') && (
              <Button
                variant="secondary"
                size="sm"
                onPress={() => {
                  setQuery('');
                  setFilter('all');
                }}
              >
                查看全部
              </Button>
            )}
          </div>
        ) : (
          <VList data={visibleFaces} className="min-h-0 flex-1 py-1.5">
            {(face, index) => {
              const isEditing = Boolean(face.resId) && editingResId === face.resId;
              return (
                <CustomFaceManageRow
                  key={face.resId || face.url}
                  accountId={accountId}
                  face={face}
                  index={index}
                  online={online}
                  refreshGeneration={refreshGeneration}
                  selected={Boolean(face.resId) && selectedIds.has(face.resId)}
                  editing={isEditing}
                  draftDesc={isEditing ? draftDesc : face.desc}
                  saving={isEditing && saveDesc.isPending}
                  saveError={isEditing && saveDesc.isError ? errorMessage(saveDesc.error) : undefined}
                  onToggleSelect={toggleSelect}
                  onStartEdit={startEdit}
                  onDraftChange={setDraftDesc}
                  onCancelEdit={cancelEdit}
                  onSaveEdit={submitEdit(face)}
                  onDelete={(target) => setDeletingFaces([target])}
                />
              );
            }}
          </VList>
        )}
      </div>

      <footer className="flex shrink-0 items-center justify-between gap-3 border-separator border-t bg-surface px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-3">
          {online && manageableVisibleFaces.length > 0 && (
            <Checkbox
              variant="secondary"
              isSelected={allVisibleSelected}
              isIndeterminate={someVisibleSelected}
              onChange={toggleSelectAllVisible}
              className="shrink-0"
            >
              <Checkbox.Content className="gap-2">
                <Checkbox.Control>
                  <Checkbox.Indicator />
                </Checkbox.Control>
                <Label className="text-foreground text-xs">全选</Label>
              </Checkbox.Content>
            </Checkbox>
          )}
          <span className="truncate text-muted text-xs tabular-nums">
            {selectedFaces.length > 0 ? `已选 ${selectedFaces.length} 张` : `共 ${visibleFaces.length} 张`}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {selectedFaces.length > 0 ? (
            <>
              <Button variant="secondary" size="sm" onPress={() => setSelectedIds(new Set())}>
                取消选择
              </Button>
              <Button
                variant="danger"
                size="sm"
                isDisabled={!online}
                onPress={() => setDeletingFaces(selectedFaces)}
                className="tabular-nums"
              >
                删除 ({selectedFaces.length})
              </Button>
            </>
          ) : (
            <Button variant="secondary" size="sm" onPress={onClose}>
              完成
            </Button>
          )}
        </div>
      </footer>

      {deletingFaces && deletingFaces.length > 0 && (
        <DeleteCustomFaceDialog
          accountId={accountId}
          faces={deletingFaces}
          onDeleted={(deletedIds) => {
            const removed = new Set(deletedIds);
            setSelectedIds((previous) => {
              if (previous.size === 0) return previous;
              return new Set([...previous].filter((id) => !removed.has(id)));
            });
            if (editingResId && removed.has(editingResId)) {
              setEditingResId(null);
              setDraftDesc('');
            }
          }}
          onClose={() => setDeletingFaces(undefined)}
        />
      )}
    </>
  );
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

/** Full-height modal dialog for browsing, filtering, inline remark editing, and batch deleting favorited custom faces. */
export default function CustomFaceManageDialog({ isOpen, onClose }: Props) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !deleting) onClose();
      }}
      isDismissable={!deleting}
      isKeyboardDismissDisabled={editing || deleting}
      className="app-no-drag"
    >
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog className="h-[min(80vh,600px)] overflow-hidden rounded-2xl bg-background p-0">
          {isOpen && (
            <CustomFaceManageContent onEditingChange={setEditing} onDeletingChange={setDeleting} onClose={onClose} />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
