import {
  type CollectionContent,
  type CollectionItem,
  collectionItemTitle,
  extractCollectionPlainText,
  isEditableCollection,
} from '@acidify/cecilia-core/model/collection';
import { Button, Dropdown, Modal, Separator, Skeleton, Spinner, toast } from '@heroui/react';
import { useInfiniteQuery, useIsFetching, useMutation, useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  Bookmark,
  Copy,
  ExternalLink,
  Eye,
  Film,
  Folder,
  Forward,
  Link2,
  MapPin,
  Mic,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  WifiOff,
} from 'lucide-react';
import {
  type MouseEvent,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import CollectionDetailView, { CollectionSourceMeta } from '@/components/CollectionDetailView';
import CollectionEditorDialog from '@/components/CollectionEditorDialog';
import CollectionFileRow from '@/components/CollectionFileRow';
import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { useExternalLink } from '@/components/ExternalLinkDialog';
import ForwardTargetDialog, { type ForwardTargetPeer } from '@/components/ForwardTargetDialog';
import { type GalleryItem, ImageViewerProvider, useImageViewer } from '@/components/ImageViewer';
import {
  type CollectionTransition,
  closeCollectionDetail,
  closeCollectionEditor,
  collectionAudioSeconds,
  collectionDisplayTime,
  collectionFilterKey,
  collectionKindLabels,
  collectionMediaUrl,
  getCollectionScrollTop,
  invalidateCollectionsQueries,
  openCollectionDetail,
  openCollectionEditor,
  resolveRichMediaHeading,
  saveCollectionScrollTop,
  useCollectionsState,
} from '@/lib/collections';
import { videoDuration, voiceDuration } from '@/lib/format';
import { hasCustomWindowControls } from '@/lib/preferences';
import { core, coreClient, errorMessage, queryClient } from '@/lib/rpc';

const staleTimeMs = 2 * 60_000;
const loadThreshold = 240;

const contentMotionClass = {
  none: '',
  up: 'motion-safe:animate-chat-enter-up',
  down: 'motion-safe:animate-chat-enter-down',
  forward: 'motion-safe:animate-slide-in-right',
  back: 'motion-safe:animate-slide-in-left',
  view: 'motion-safe:animate-view-enter',
} satisfies Record<CollectionTransition, string>;

function CardSkeleton() {
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-separator bg-surface p-4">
      <Skeleton className="h-4 w-2/3 rounded-md" />
      <Skeleton className="h-3.5 w-full rounded-md" />
      <Skeleton className="h-3.5 w-4/5 rounded-md" />
      <div className="flex items-center justify-between pt-1">
        <Skeleton className="h-3.5 w-24 rounded-md" />
        <Skeleton className="h-3.5 w-20 rounded-md" />
      </div>
    </div>
  );
}

function matchesSearch(item: CollectionItem, query: string): boolean {
  const needle = query.toLowerCase();
  const hay = [
    collectionItemTitle(item),
    extractCollectionPlainText(item),
    item.author.strId,
    item.author.groupName,
    item.summary?.link?.url,
    item.summary?.link?.publisher,
    item.summary?.file?.fileInfo?.name,
    item.summary?.video?.title,
    item.summary?.location?.address,
    item.shareUrl,
  ]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();
  return hay.includes(needle);
}

function CollectionCard({
  item,
  groupName,
  online,
  onOpen,
  onContextMenu,
  onOpenImage,
}: {
  item: CollectionItem;
  groupName?: string | undefined;
  online: boolean;
  onOpen: (item: CollectionItem) => void;
  onContextMenu: (event: MouseEvent, item: CollectionItem) => void;
  onOpenImage: (id: string) => void;
}) {
  const openLink = useExternalLink();
  const summary = item.summary;
  const timeText = collectionDisplayTime(item.modifyTime || item.collectTime || item.createTime);
  const galleryPics = summary?.gallery?.picList ?? summary?.richMedia?.picList ?? [];
  const fileInfo = summary?.file?.fileInfo ?? summary?.file?.srcFileInfo ?? null;
  const richResolved = resolveRichMediaHeading(summary?.richMedia?.title, summary?.richMedia?.brief);
  const audioSeconds = summary?.audio ? collectionAudioSeconds(summary.audio.duration) : 0;

  const explicitTitle =
    item.type === 'rich_media'
      ? richResolved.heading
      : item.type === 'link'
        ? (summary?.link?.title.trim() ?? '')
        : item.type === 'video'
          ? (summary?.video?.title.trim() ?? '')
          : item.type === 'location'
            ? (summary?.location?.name.trim() ?? '')
            : '';

  const hasTextualBlock =
    Boolean(explicitTitle) ||
    (item.type === 'text' && Boolean(summary?.text?.brief)) ||
    (item.type === 'rich_media' && Boolean(richResolved.body)) ||
    (item.type === 'link' && Boolean(summary?.link)) ||
    (item.type === 'gallery' && Boolean(summary?.gallery?.notes)) ||
    (item.type === 'audio' && Boolean(summary?.audio)) ||
    (item.type === 'location' && Boolean(summary?.location));

  const hasSource = Boolean(item.author.strId.trim() || item.author.numId > 0 || item.author.groupName.trim());
  const hasFooter =
    hasSource || Boolean(groupName) || Boolean(timeText) || Boolean(item.type === 'link' && summary?.link?.url);

  return (
    <article
      onContextMenu={(event) => onContextMenu(event, item)}
      className="group flex flex-col gap-2.5 rounded-2xl border border-separator bg-surface p-4 transition-colors hover:border-accent/40"
    >
      {hasTextualBlock && (
        <button
          type="button"
          onClick={() => onOpen(item)}
          className="flex cursor-pointer flex-col gap-1.5 rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          {explicitTitle && <h3 className="line-clamp-1 font-semibold text-sm">{explicitTitle}</h3>}

          {item.type === 'text' && (
            <p className="line-clamp-4 whitespace-pre-wrap break-words text-sm leading-relaxed">
              {summary?.text?.brief}
            </p>
          )}

          {item.type === 'rich_media' && richResolved.body && (
            <p
              className={`line-clamp-3 whitespace-pre-wrap break-words text-sm leading-relaxed ${
                explicitTitle ? 'text-muted' : 'text-foreground'
              }`}
            >
              {richResolved.body}
            </p>
          )}

          {item.type === 'link' && summary?.link && (
            <div className="flex items-start gap-3">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                {summary.link.brief && (
                  <p className="line-clamp-2 text-muted text-xs leading-relaxed">{summary.link.brief}</p>
                )}
                {summary.link.url && (
                  <span className="inline-flex items-center gap-1 truncate font-mono text-muted text-xs">
                    <Link2 className="size-3 shrink-0" aria-hidden="true" />
                    <span className="truncate">{summary.link.url}</span>
                  </span>
                )}
              </div>
              {summary.link.picList[0]?.uri && (
                <img
                  src={collectionMediaUrl(summary.link.picList[0].uri)}
                  alt=""
                  className="size-14 shrink-0 rounded-xl border border-separator object-cover"
                />
              )}
            </div>
          )}

          {item.type === 'gallery' && summary?.gallery?.notes && (
            <p className="line-clamp-2 text-sm leading-relaxed">{summary.gallery.notes}</p>
          )}

          {item.type === 'audio' && summary?.audio && (
            <div className="flex items-start gap-2.5">
              <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-soft-foreground">
                <Mic className="size-3.5" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                {audioSeconds > 0 && (
                  <span className="font-medium text-xs tabular-nums">{voiceDuration(audioSeconds)}</span>
                )}
                {(summary.audio.stt || summary.audio.note) && (
                  <p className="mt-0.5 line-clamp-2 text-muted text-xs leading-relaxed">
                    {summary.audio.stt || summary.audio.note}
                  </p>
                )}
              </div>
            </div>
          )}

          {item.type === 'location' && summary?.location && (
            <div className="flex items-start gap-2 text-muted text-xs">
              <MapPin className="mt-0.5 size-3.5 shrink-0 text-accent-soft-foreground" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                {summary.location.address && <p className="truncate">{summary.location.address}</p>}
                {summary.location.note && <p className="mt-0.5 line-clamp-2">{summary.location.note}</p>}
              </div>
            </div>
          )}
        </button>
      )}

      {galleryPics.length > 0 && (item.type === 'gallery' || item.type === 'rich_media') && (
        <div className="grid grid-cols-3 gap-2">
          {galleryPics.slice(0, 3).map((pic, index) => (
            <button
              key={pic.picId || index}
              type="button"
              onClick={() => onOpenImage(`collection:${item.cid}:${pic.picId || index}`)}
              className="relative aspect-16/10 cursor-pointer overflow-hidden rounded-xl border border-separator bg-default/40 outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              <img
                src={collectionMediaUrl(pic.uri)}
                alt={pic.name || '收藏图片'}
                className="size-full object-cover transition-transform duration-200 hover:scale-[1.03]"
              />
              {index === 2 && galleryPics.length > 3 && (
                <span className="absolute inset-0 flex items-center justify-center bg-black/50 font-semibold text-sm text-white tabular-nums">
                  +{galleryPics.length - 3}
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      {item.type === 'video' && summary?.video && (
        <div className="flex flex-col gap-2">
          {summary.video.previewPicInfo?.uri && (
            <button
              type="button"
              onClick={() => onOpen(item)}
              className="relative aspect-16/9 max-w-xs cursor-pointer overflow-hidden rounded-xl border border-separator bg-default/40 outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              <img
                src={collectionMediaUrl(summary.video.previewPicInfo.uri)}
                alt={summary.video.title || '视频封面'}
                className="size-full object-cover"
              />
              {summary.video.duration > 0 && (
                <span className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-md bg-black/65 px-1.5 py-0.5 font-medium text-[11px] text-white tabular-nums">
                  <Film className="size-3" aria-hidden="true" />
                  {videoDuration(summary.video.duration)}
                </span>
              )}
            </button>
          )}
          {summary.video.storeFileInfo && (
            <CollectionFileRow cid={item.cid} fileInfo={summary.video.storeFileInfo} online={online} compact />
          )}
        </div>
      )}

      {item.type === 'file' && fileInfo && (
        <CollectionFileRow cid={item.cid} fileInfo={fileInfo} online={online} compact />
      )}

      {hasFooter && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-muted text-xs">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <CollectionSourceMeta author={item.author} />
            {groupName && (
              <span className="inline-flex max-w-40 items-center gap-1">
                <Folder className="size-3 shrink-0 opacity-75" aria-hidden="true" />
                <span className="truncate">{groupName}</span>
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {item.type === 'link' &&
              summary?.link?.url &&
              (() => {
                const linkUrl = summary.link.url;
                return (
                  <Button size="sm" variant="ghost" onPress={() => openLink?.(linkUrl)} className="h-6 px-2 text-xs">
                    <ExternalLink className="size-3" aria-hidden="true" />
                    打开
                  </Button>
                );
              })()}
            {timeText && <span className="tabular-nums">{timeText}</span>}
          </div>
        </div>
      )}
    </article>
  );
}

function CollectionListContent({
  items,
  groupNameById,
  online,
  onOpen,
  onContextMenu,
  galleryItems,
}: {
  items: readonly CollectionItem[];
  groupNameById: ReadonlyMap<number, string>;
  online: boolean;
  onOpen: (item: CollectionItem) => void;
  onContextMenu: (event: MouseEvent, item: CollectionItem) => void;
  galleryItems: readonly GalleryItem[];
}) {
  const viewer = useImageViewer();
  const galleryById = useMemo(() => new Map(galleryItems.map((entry) => [entry.id, entry] as const)), [galleryItems]);

  return (
    <div className="flex flex-col gap-3">
      {items.map((item) => (
        <CollectionCard
          key={item.cid}
          item={item}
          groupName={item.customGroupId > 0 ? groupNameById.get(item.customGroupId) : undefined}
          online={online}
          onOpen={onOpen}
          onContextMenu={onContextMenu}
          onOpenImage={(id) => {
            const target = galleryById.get(id);
            if (target) viewer?.(target);
          }}
        />
      ))}
    </div>
  );
}

export default function CollectionsPane() {
  const { filter, searchQuery, selectedItem, editor, navigationSeq, restoreScrollTop, transition } =
    useCollectionsState();
  const initialSeqRef = useRef(navigationSeq);
  const activeTransition: CollectionTransition = navigationSeq === initialSeqRef.current ? 'none' : transition;
  const deferredSearch = useDeferredValue(searchQuery.trim());
  const openLink = useExternalLink();
  const loginQuery = useQuery(core.login.state.queryOptions());
  const online = loginQuery.data?.kind === 'online';

  const groupsQuery = useQuery({
    ...core.collections.customGroups.queryOptions(),
    enabled: online,
    staleTime: staleTimeMs,
    retry: false,
  });
  const mappingsQuery = useQuery({
    ...core.collections.groupMappings.queryOptions({ count: 200 }),
    enabled: online && filter.kind === 'group',
    staleTime: staleTimeMs,
    retry: false,
  });

  const groups = groupsQuery.data?.groups ?? [];
  const groupNameById = useMemo(() => new Map(groups.map((group) => [group.groupId, group.name] as const)), [groups]);
  const mappedGroupByCid = useMemo(() => {
    const map = new Map<string, number>();
    for (const mapping of mappingsQuery.data?.items ?? []) {
      map.set(mapping.cid, mapping.groupId);
    }
    return map;
  }, [mappingsQuery.data]);

  const listQuery = useInfiniteQuery({
    ...core.collections.list.infiniteQueryOptions(
      {
        count: 30,
        order: 'desc',
        type: filter.kind === 'type' ? filter.type : undefined,
      },
      {
        getNextPageParam: (page) => (page.hasMore && page.nextStartTime !== null ? page.nextStartTime : undefined),
      },
    ),
    enabled: online,
    staleTime: staleTimeMs,
    retry: false,
  });

  const detailFetchingCount = useIsFetching({
    queryKey: selectedItem ? core.collections.detail.queryKey({ cid: selectedItem.cid }) : ['__none__'],
  });

  const allItems = useMemo(() => {
    const seen = new Set<string>();
    const merged: CollectionItem[] = [];
    for (const page of listQuery.data?.pages ?? []) {
      for (const item of page.items) {
        if (seen.has(item.cid)) continue;
        seen.add(item.cid);
        merged.push(item);
      }
    }
    return merged;
  }, [listQuery.data]);

  const visibleItems = useMemo(() => {
    let result = allItems;
    if (filter.kind === 'group') {
      const targetId = filter.groupId;
      result = result.filter((item) => item.customGroupId === targetId || mappedGroupByCid.get(item.cid) === targetId);
    }
    if (deferredSearch) {
      result = result.filter((item) => matchesSearch(item, deferredSearch));
    }
    return result;
  }, [allItems, deferredSearch, filter, mappedGroupByCid]);

  const listGalleryItems = useMemo<GalleryItem[]>(() => {
    const result: GalleryItem[] = [];
    for (const item of visibleItems) {
      const pics = item.summary?.gallery?.picList ?? item.summary?.richMedia?.picList ?? [];
      for (let index = 0; index < pics.length; index += 1) {
        const pic = pics[index];
        if (!pic?.uri) continue;
        result.push({
          id: `collection:${item.cid}:${pic.picId || index}`,
          segment: {
            type: 'url',
            url: collectionMediaUrl(pic.uri),
            summary: pic.name || pic.note || '收藏图片',
          },
        });
      }
    }
    return result;
  }, [visibleItems]);

  const [detailGalleryItems, setDetailGalleryItems] = useState<readonly GalleryItem[]>([]);
  const [menuState, setMenuState] = useState<{ at: MenuPosition; item: CollectionItem } | undefined>();
  const [deleteTarget, setDeleteTarget] = useState<CollectionItem | null>(null);
  const [forwardText, setForwardText] = useState<string | null>(null);
  const [forwarding, setForwarding] = useState(false);

  const deleteMutation = useMutation({
    ...core.collections.delete.mutationOptions(),
    onSuccess: () => {
      const deletedCid = deleteTarget?.cid;
      setDeleteTarget(null);
      if (deletedCid && selectedItem?.cid === deletedCid) closeCollectionDetail();
      invalidateCollectionsQueries(deletedCid);
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const handleOpenEdit = useCallback(
    async (item: CollectionItem, content?: CollectionContent | null) => {
      let resolvedContent = content ?? null;
      if (!resolvedContent && online) {
        try {
          const full = await coreClient.collections.detail.query({ cid: item.cid });
          resolvedContent = full?.content ?? null;
        } catch {
          // Fall back to summary brief when full content lookup fails.
        }
      }
      const initialPics = resolvedContent?.richMedia?.picList.length
        ? resolvedContent.richMedia.picList
        : (item.summary?.richMedia?.picList ?? []);
      const initialFiles = resolvedContent?.richMedia?.fileList ?? [];
      openCollectionEditor({
        mode: 'edit',
        cid: item.cid,
        itemType: item.type === 'text' ? 'text' : 'rich_media',
        initialTitle: item.summary?.richMedia?.title ?? '',
        initialText: extractCollectionPlainText(item, resolvedContent),
        initialGroupId: item.customGroupId,
        initialPics,
        initialFiles,
      });
    },
    [online],
  );

  const handleOpenForward = useCallback((item: CollectionItem, content?: CollectionContent | null) => {
    const text = extractCollectionPlainText(item, content) || item.shareUrl || collectionItemTitle(item);
    if (!text.trim()) {
      toast.danger('该收藏暂无可转发的文本内容');
      return;
    }
    setForwardText(text);
  }, []);

  const handleConfirmForward = useCallback(
    async (targets: readonly ForwardTargetPeer[]) => {
      if (!forwardText || targets.length === 0) return;
      setForwarding(true);
      let succeeded = 0;
      let failed = 0;
      try {
        for (const target of targets) {
          try {
            await coreClient.messages.send.mutate({
              peer: target.peer,
              content: [{ type: 'text', text: forwardText }],
            });
            succeeded += 1;
          } catch {
            failed += 1;
          }
        }
        setForwardText(null);
        if (failed === 0) {
          toast(succeeded === 1 ? `已转发给 ${targets[0]?.name ?? '对方'}` : `已转发到 ${succeeded} 个会话`);
        } else if (succeeded > 0) {
          toast.danger(`已转发 ${succeeded} 个会话，${failed} 个失败`);
        } else {
          toast.danger('转发失败，请稍后重试');
        }
      } finally {
        setForwarding(false);
      }
    },
    [forwardText],
  );

  const scrollerRef = useRef<HTMLDivElement>(null);
  const restoredSeqRef = useRef<number | null>(null);
  const initialMountRef = useRef(true);
  const waitingForInitialContent = !selectedItem && listQuery.isPending;

  useLayoutEffect(() => {
    const element = scrollerRef.current;
    if (!element || waitingForInitialContent) return;
    if (restoredSeqRef.current === navigationSeq) return;
    const desiredScrollTop = selectedItem
      ? 0
      : initialMountRef.current
        ? getCollectionScrollTop(filter)
        : restoreScrollTop;
    initialMountRef.current = false;
    element.scrollTop = desiredScrollTop;
    restoredSeqRef.current = navigationSeq;
  }, [filter, navigationSeq, restoreScrollTop, selectedItem, waitingForInitialContent]);

  useEffect(() => {
    if (!selectedItem) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
      event.preventDefault();
      closeCollectionDetail();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedItem]);

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = listQuery;
  const onScroll = () => {
    const element = scrollerRef.current;
    if (!element) return;
    if (!selectedItem && restoredSeqRef.current === navigationSeq) {
      saveCollectionScrollTop(filter, element.scrollTop);
    }
    if (selectedItem || !hasNextPage || isFetchingNextPage) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight <= loadThreshold) {
      void fetchNextPage();
    }
  };

  const handleOpenDetail = useCallback((item: CollectionItem) => {
    openCollectionDetail(item, scrollerRef.current?.scrollTop ?? 0);
  }, []);

  const isRefreshing = selectedItem
    ? detailFetchingCount > 0
    : listQuery.isFetching || groupsQuery.isFetching || mappingsQuery.isFetching;

  const handleRefresh = useCallback(() => {
    if (!online) return;
    if (selectedItem) {
      void queryClient.refetchQueries({ queryKey: core.collections.detail.queryKey({ cid: selectedItem.cid }) });
      return;
    }
    void listQuery.refetch();
    void groupsQuery.refetch();
    if (filter.kind === 'group') void mappingsQuery.refetch();
    void queryClient.invalidateQueries({ queryKey: core.collections.userInfo.pathKey() });
  }, [filter.kind, groupsQuery, listQuery, mappingsQuery, online, selectedItem]);

  const heading = selectedItem
    ? '收藏详情'
    : filter.kind === 'all'
      ? '全部收藏'
      : filter.kind === 'type'
        ? collectionKindLabels[filter.type]
        : (groupNameById.get(filter.groupId) ?? '分组收藏');

  const totalCount =
    filter.kind === 'group' || deferredSearch
      ? visibleItems.length
      : (listQuery.data?.pages[0]?.totalCount ?? visibleItems.length);

  const headerRightPadding = hasCustomWindowControls ? 'pr-36' : 'pr-5';
  const menuItem = menuState?.item;
  const menuLink = menuItem?.summary?.link?.url || menuItem?.shareUrl || '';
  const activeGalleryItems = selectedItem ? detailGalleryItems : listGalleryItems;

  return (
    <ImageViewerProvider items={activeGalleryItems}>
      <section className="flex min-w-0 flex-1 flex-col bg-background">
        <header
          className={`app-drag flex h-14 shrink-0 items-center justify-between gap-3 border-separator border-b pl-5 ${headerRightPadding}`}
        >
          <div className="flex min-w-0 items-center gap-2">
            {selectedItem && (
              <Button
                isIconOnly
                size="sm"
                variant="ghost"
                aria-label="返回收藏列表"
                onPress={closeCollectionDetail}
                className="app-no-drag -ml-1.5 size-8 shrink-0 text-muted hover:text-foreground"
              >
                <ArrowLeft className="size-4" aria-hidden="true" />
              </Button>
            )}
            <h2 className="truncate font-semibold text-base">{heading}</h2>
            {!selectedItem && online && !listQuery.isPending && (
              <span className="shrink-0 text-muted text-xs tabular-nums">{totalCount}</span>
            )}
          </div>

          <div className="app-no-drag flex shrink-0 items-center gap-1.5">
            <Button
              isIconOnly
              size="sm"
              variant="ghost"
              aria-label="刷新收藏"
              isDisabled={!online || isRefreshing}
              onPress={handleRefresh}
              className="size-8 text-muted hover:text-foreground"
            >
              <RefreshCw className={`size-3.5 ${isRefreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            </Button>
            {!selectedItem && (
              <Button
                size="sm"
                variant="primary"
                isDisabled={!online}
                onPress={() =>
                  openCollectionEditor({
                    mode: 'create',
                    initialGroupId: filter.kind === 'group' ? filter.groupId : 0,
                  })
                }
              >
                <Plus className="size-4" aria-hidden="true" />
                新建收藏
              </Button>
            )}
          </div>
        </header>

        <div ref={scrollerRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
          {!online ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-muted">
              <WifiOff className="size-8 opacity-60" aria-hidden="true" />
              <p className="text-sm">登录后即可查看和管理 QQ 收藏</p>
            </div>
          ) : selectedItem ? (
            <div key={`detail:${selectedItem.cid}:${navigationSeq}`} className={contentMotionClass[activeTransition]}>
              <CollectionDetailView
                item={selectedItem}
                groups={groups}
                online={online}
                onEdit={(item, content) => void handleOpenEdit(item, content)}
                onForward={handleOpenForward}
                onDelete={setDeleteTarget}
                onGalleryChange={setDetailGalleryItems}
              />
            </div>
          ) : (
            <div
              key={`list:${collectionFilterKey(filter)}:${navigationSeq}`}
              className={`mx-auto flex w-full max-w-3xl flex-col gap-3 px-5 py-5 ${contentMotionClass[activeTransition]}`}
            >
              {listQuery.isPending ? (
                <>
                  <CardSkeleton />
                  <CardSkeleton />
                  <CardSkeleton />
                </>
              ) : listQuery.isError ? (
                <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-separator bg-surface px-6 py-10 text-center">
                  <p className="text-danger text-sm">{errorMessage(listQuery.error)}</p>
                  <Button size="sm" variant="secondary" onPress={() => void listQuery.refetch()}>
                    重试
                  </Button>
                </div>
              ) : visibleItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-3 py-16 text-center text-muted">
                  <Bookmark className="size-9 opacity-45" aria-hidden="true" />
                  <p className="text-sm">{deferredSearch ? '未找到匹配的收藏' : '这里还没有收藏内容'}</p>
                  {!deferredSearch && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onPress={() =>
                        openCollectionEditor({
                          mode: 'create',
                          initialGroupId: filter.kind === 'group' ? filter.groupId : 0,
                        })
                      }
                    >
                      <Plus className="size-3.5" aria-hidden="true" />
                      新建一条收藏
                    </Button>
                  )}
                </div>
              ) : (
                <>
                  <CollectionListContent
                    items={visibleItems}
                    groupNameById={groupNameById}
                    online={online}
                    onOpen={handleOpenDetail}
                    onContextMenu={(event, item) => {
                      event.preventDefault();
                      setMenuState({ at: { x: event.clientX, y: event.clientY }, item });
                    }}
                    galleryItems={listGalleryItems}
                  />

                  {hasNextPage && (
                    <div className="flex justify-center pt-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        isPending={isFetchingNextPage}
                        onPress={() => void fetchNextPage()}
                      >
                        {isFetchingNextPage ? (
                          <>
                            <Spinner size="sm" color="current" className="size-3.5" />
                            加载中…
                          </>
                        ) : (
                          '加载更多'
                        )}
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </section>

      <ContextMenu at={menuState?.at} reactions={false} onClose={() => setMenuState(undefined)}>
        <Dropdown.Menu
          aria-label="收藏操作"
          onAction={(key) => {
            const target = menuState?.item;
            setMenuState(undefined);
            if (!target) return;
            if (key === 'open') handleOpenDetail(target);
            if (key === 'edit') void handleOpenEdit(target);
            if (key === 'forward') handleOpenForward(target);
            if (key === 'copy') {
              const text = extractCollectionPlainText(target) || target.shareUrl || collectionItemTitle(target);
              if (text) {
                navigator.clipboard
                  .writeText(text)
                  .then(() => toast('已复制内容'))
                  .catch(() => toast.danger('复制失败'));
              }
            }
            if (key === 'open-link' && menuLink) openLink?.(menuLink);
            if (key === 'copy-link' && menuLink) {
              navigator.clipboard
                .writeText(menuLink)
                .then(() => toast('已复制链接'))
                .catch(() => toast.danger('复制失败'));
            }
            if (key === 'delete') setDeleteTarget(target);
          }}
        >
          <ContextMenuItem id="open" icon={<Eye className="size-3.5" />} label="查看详情" />
          {menuItem && isEditableCollection(menuItem) && (
            <ContextMenuItem id="edit" icon={<Pencil className="size-3.5" />} label="编辑" />
          )}
          <ContextMenuItem id="forward" icon={<Forward className="size-3.5" />} label="转发到会话" />
          <ContextMenuItem id="copy" icon={<Copy className="size-3.5" />} label="复制内容" />
          {menuLink && <Separator />}
          {menuLink && <ContextMenuItem id="open-link" icon={<ExternalLink className="size-3.5" />} label="打开链接" />}
          {menuLink && <ContextMenuItem id="copy-link" icon={<Link2 className="size-3.5" />} label="复制链接" />}
          <Separator />
          <ContextMenuItem id="delete" variant="danger" icon={<Trash2 className="size-3.5" />} label="删除收藏" />
        </Dropdown.Menu>
      </ContextMenu>

      <CollectionEditorDialog editor={editor} groups={groups} online={online} onClose={closeCollectionEditor} />

      <ForwardTargetDialog
        isOpen={forwardText !== null}
        online={online}
        heading="转发收藏到会话"
        isSubmitting={forwarding}
        onClose={() => !forwarding && setForwardText(null)}
        onConfirm={(targets) => void handleConfirmForward(targets)}
      />

      <Modal.Backdrop
        isOpen={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleteMutation.isPending) setDeleteTarget(null);
        }}
        isDismissable={!deleteMutation.isPending}
        className="app-no-drag"
      >
        <Modal.Container placement="center">
          <Modal.Dialog aria-label="删除收藏" className="w-96 max-w-[calc(100vw-2rem)]">
            <Modal.Header>
              <Modal.Heading>删除收藏</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <p className="text-muted text-sm leading-relaxed">
                确定要删除「{deleteTarget ? collectionItemTitle(deleteTarget) : ''}」吗？删除后将无法恢复。
              </p>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="secondary" isDisabled={deleteMutation.isPending} onPress={() => setDeleteTarget(null)}>
                取消
              </Button>
              <Button
                variant="danger"
                isPending={deleteMutation.isPending}
                onPress={() => {
                  if (deleteTarget) deleteMutation.mutate({ cids: [deleteTarget.cid] });
                }}
              >
                删除
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </ImageViewerProvider>
  );
}
