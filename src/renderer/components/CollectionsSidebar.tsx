import type { CollectionKind } from '@acidify/cecilia-core/model/collection';
import { Button, Input, SearchField } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import {
  Bookmark,
  File,
  FileText,
  Film,
  Folder,
  Image,
  Link2,
  MapPin,
  Mic,
  NotebookPen,
  Plus,
  Search,
} from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import {
  type CollectionFilter,
  collectionFilterKey,
  collectionKindLabels,
  openCollectionEditor,
  selectCollectionFilter,
  setCollectionSearchQuery,
  sidebarCollectionKinds,
  useCollectionsState,
} from '@/lib/collections';
import { fileSize } from '@/lib/format';
import { core } from '@/lib/rpc';

const kindIcons = {
  unknown: Bookmark,
  text: FileText,
  rich_media: NotebookPen,
  gallery: Image,
  link: Link2,
  file: File,
  video: Film,
  audio: Mic,
  location: MapPin,
} satisfies Record<CollectionKind, typeof Bookmark>;

interface IndicatorState {
  top: number;
  height: number;
  animate: boolean;
}

export default function CollectionsSidebar() {
  const { filter, searchQuery } = useCollectionsState();
  const loginQuery = useQuery(core.login.state.queryOptions());
  const online = loginQuery.data?.kind === 'online';

  const groupsQuery = useQuery({
    ...core.collections.customGroups.queryOptions(),
    enabled: online,
    staleTime: 2 * 60_000,
    retry: false,
  });
  const userInfoQuery = useQuery({
    ...core.collections.userInfo.queryOptions(),
    enabled: online,
    staleTime: 5 * 60_000,
    retry: false,
  });

  const groups = groupsQuery.data?.groups ?? [];
  const activeKey = collectionFilterKey(filter);

  const orderedKeys = useMemo(
    () => [
      'all',
      ...sidebarCollectionKinds.map((type) => `type:${type}`),
      ...groups.map((group) => `group:${group.groupId}`),
    ],
    [groups],
  );

  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [indicator, setIndicator] = useState<IndicatorState>();
  const groupSignature = groups.map((group) => `${group.groupId}:${group.totalCount}`).join(',');

  useLayoutEffect(() => {
    void groupSignature;
    const button = refs.current[activeKey];
    if (!button) {
      setIndicator(undefined);
      return;
    }
    setIndicator((previous) => ({
      top: button.offsetTop,
      height: button.offsetHeight,
      animate: previous !== undefined,
    }));
  }, [activeKey, groupSignature]);

  const choose = (next: CollectionFilter) => {
    const prevIdx = orderedKeys.indexOf(activeKey);
    const nextIdx = orderedKeys.indexOf(collectionFilterKey(next));
    const direction =
      prevIdx >= 0 && nextIdx >= 0 && prevIdx !== nextIdx ? (nextIdx > prevIdx ? 'up' : 'down') : 'view';
    selectCollectionFilter(next, direction);
  };

  const userInfo = userInfoQuery.data;
  const hasQuota = Boolean(userInfo && userInfo.totalSpace > 0);
  const usedRatio =
    hasQuota && userInfo ? Math.min(100, Math.round((userInfo.usedSpace / userInfo.totalSpace) * 100)) : 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1.5 px-3 pt-1 pb-2">
        <SearchField
          aria-label="搜索收藏"
          value={searchQuery}
          onChange={setCollectionSearchQuery}
          className="min-w-0 flex-1"
        >
          <div className="relative flex items-center">
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 size-3.5 text-muted" />
            <Input
              type="search"
              placeholder="搜索收藏"
              className="h-8 w-full rounded-xl bg-default/60 pr-3 pl-8 text-xs"
            />
          </div>
        </SearchField>
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          aria-label="新建收藏"
          isDisabled={!online}
          onPress={() =>
            openCollectionEditor({
              mode: 'create',
              initialGroupId: filter.kind === 'group' ? filter.groupId : 0,
            })
          }
          className="size-8 shrink-0 rounded-xl text-muted hover:text-foreground"
        >
          <Plus className="size-4" aria-hidden="true" />
        </Button>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 pb-3">
        {indicator && (
          <span
            aria-hidden="true"
            style={{ translate: `0 ${indicator.top}px`, height: indicator.height }}
            className={`pointer-events-none absolute inset-x-3 top-0 rounded-xl bg-accent ${
              indicator.animate
                ? 'transition-[translate,height] duration-260 ease-spring-gentle motion-reduce:transition-none'
                : ''
            }`}
          />
        )}

        <button
          ref={(element) => {
            refs.current.all = element;
          }}
          type="button"
          onClick={() => choose({ kind: 'all' })}
          className={`relative z-1 flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar ${
            activeKey === 'all' ? 'font-medium text-accent-foreground' : 'hover:bg-default-hover'
          }`}
        >
          <Bookmark
            className={`size-4 shrink-0 transition-colors ${activeKey === 'all' ? '' : 'text-muted'}`}
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate">全部收藏</span>
        </button>

        {sidebarCollectionKinds.map((kind) => {
          const key = `type:${kind}`;
          const selected = activeKey === key;
          const Icon = kindIcons[kind];
          return (
            <button
              key={key}
              ref={(element) => {
                refs.current[key] = element;
              }}
              type="button"
              onClick={() => choose({ kind: 'type', type: kind })}
              className={`relative z-1 flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar ${
                selected ? 'font-medium text-accent-foreground' : 'hover:bg-default-hover'
              }`}
            >
              <Icon
                className={`size-4 shrink-0 transition-colors ${selected ? '' : 'text-muted'}`}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate">{collectionKindLabels[kind]}</span>
            </button>
          );
        })}

        {groups.length > 0 && (
          <>
            <div className="mt-3 mb-1 px-3 font-medium text-[11px] text-muted">自定义分组</div>
            {groups.map((group) => {
              const key = `group:${group.groupId}`;
              const selected = activeKey === key;
              return (
                <button
                  key={key}
                  ref={(element) => {
                    refs.current[key] = element;
                  }}
                  type="button"
                  onClick={() => choose({ kind: 'group', groupId: group.groupId })}
                  className={`relative z-1 flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar ${
                    selected ? 'font-medium text-accent-foreground' : 'hover:bg-default-hover'
                  }`}
                >
                  <Folder
                    className={`size-4 shrink-0 transition-colors ${selected ? '' : 'text-muted'}`}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 truncate">{group.name}</span>
                  {group.totalCount > 0 && (
                    <span className={`shrink-0 text-xs tabular-nums ${selected ? 'opacity-80' : 'text-muted'}`}>
                      {group.totalCount}
                    </span>
                  )}
                </button>
              );
            })}
          </>
        )}
      </div>

      {hasQuota && userInfo && (
        <div className="shrink-0 border-separator border-t px-4 py-2.5">
          <div className="mb-1.5 flex items-center justify-between text-[11px] text-muted tabular-nums">
            <span>收藏空间</span>
            <span>
              {fileSize(userInfo.usedSpace)} / {fileSize(userInfo.totalSpace)}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-default">
            <div
              className="h-full rounded-full bg-accent transition-[width] duration-300"
              style={{ width: `${usedRatio}%` }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
