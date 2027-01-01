import { isRobotUin } from '@acidify/cecilia-core/model/contact';
import {
  type GroupAlbum,
  type GroupAlbumBatch,
  type GroupAlbumMedia,
  type GroupAlbumUser,
  groupAlbumMediaKey,
  pickGroupAlbumImageFull,
  pickGroupAlbumMediaThumb,
  pickGroupAlbumVideoUrl,
} from '@acidify/cecilia-core/model/group-album';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { Button, Chip, Dropdown, Modal, Spinner, toast } from '@heroui/react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  ChevronLeft,
  Copy,
  ExternalLink,
  ImageOff,
  Images,
  Link2,
  MapPin,
  Pin,
  Play,
  RefreshCw,
  Video,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { type ChatActions, ChatActionsContext, useChatActions } from '@/components/ChatActions';
import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { useExternalLink } from '@/components/ExternalLinkDialog';
import {
  type GalleryBoundaryLoader,
  type GalleryItem,
  ImageViewerProvider,
  useImageViewer,
} from '@/components/ImageViewer';
import { RobotIcon } from '@/components/MemberBadge';
import PeerAvatar from '@/components/PeerAvatar';
import PersonButton from '@/components/PersonButton';
import { useVideoViewer } from '@/components/VideoViewer';
import { copyImage } from '@/lib/clipboard';
import { fullDate, listTime, messageTime, videoDuration } from '@/lib/format';
import { qzoneMediaUrl } from '@/lib/image-cache';
import { displayMemberName, useGroupFriendRemarks } from '@/lib/members';
import { core, errorMessage } from '@/lib/rpc';

/** Album lists and media pages stay fresh briefly so stepping back does not flash a spinner. */
const listStaleTime = 30_000;
/** Start loading the next page when the bottom is within this many pixels. */
const loadThreshold = 320;

interface MediaEntry {
  key: string;
  media: GroupAlbumMedia;
  galleryItem?: GalleryItem | undefined;
}

interface MediaSection {
  key: string;
  batchId: string;
  user: GroupAlbumUser | null;
  timeLabel: string;
  desc: string;
  location: string;
  items: MediaEntry[];
}

function AlbumThumbImage({
  rawUrl,
  alt,
  className,
  fallback,
}: {
  rawUrl: string;
  alt: string;
  className: string;
  fallback: ReactNode;
}) {
  const src = qzoneMediaUrl(rawUrl);
  const imageRef = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState<string>();
  const [broken, setBroken] = useState<string>();
  const failed = !src || broken === src;
  const ready = loaded === src && !failed;

  useLayoutEffect(() => {
    const element = imageRef.current;
    if (src && element?.complete && element.naturalWidth > 0) setLoaded(src);
  }, [src]);

  if (failed) return <>{fallback}</>;

  return (
    <img
      ref={imageRef}
      src={src}
      alt={alt}
      draggable={false}
      loading="lazy"
      decoding="async"
      onLoad={() => setLoaded(src)}
      onError={() => setBroken(src)}
      className={`${className} transition-opacity duration-200 ease-out ${ready ? 'opacity-100' : 'opacity-0'}`}
    />
  );
}

function AlbumCard({ album, onOpen }: { album: GroupAlbum; onOpen: (album: GroupAlbum) => void }) {
  const coverUrl = pickGroupAlbumMediaThumb(album.cover)?.url ?? '';
  const updatedTime = album.lastUploadTime || album.modifyTime || album.createTime;
  const isVideoCover = album.cover?.type === 'video';
  const countLabel = `${Math.max(0, album.uploadNumber)} 项`;
  const timeLabel = updatedTime > 0 ? listTime(updatedTime) : '';

  return (
    <button
      type="button"
      onClick={() => onOpen(album)}
      className="group flex flex-col overflow-hidden rounded-2xl border border-separator bg-surface text-left outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
    >
      <div className="relative aspect-[4/3] w-full overflow-hidden bg-default">
        <AlbumThumbImage
          rawUrl={coverUrl}
          alt={album.name || '群相册封面'}
          className="size-full object-cover transition-transform duration-250 ease-out group-hover:scale-[1.03]"
          fallback={
            <div className="flex size-full items-center justify-center text-muted/45">
              <Images className="size-8" aria-hidden="true" />
            </div>
          }
        />
        {isVideoCover && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-2 bottom-2 flex size-6 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-xs"
          >
            <Video className="size-3.5" />
          </span>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate font-medium text-foreground text-sm leading-snug" title={album.name}>
            {album.name || '未命名相册'}
          </span>
          {album.topFlag > 0 && (
            <Chip size="sm" variant="soft" color="accent" className="shrink-0 gap-0.5 px-1.5 text-[11px]">
              <Pin className="size-3" aria-hidden="true" />
              置顶
            </Chip>
          )}
        </div>
        {album.desc && (
          <span className="truncate text-muted text-xs leading-4" title={album.desc}>
            {album.desc}
          </span>
        )}
        <div className="mt-auto flex items-center justify-between gap-2 pt-0.5 text-muted text-xs leading-4 tabular-nums">
          <span>{countLabel}</span>
          {timeLabel && <span className="truncate">{timeLabel}</span>}
        </div>
      </div>
    </button>
  );
}

function MediaTile({ entry }: { entry: MediaEntry }) {
  const { media, galleryItem } = entry;
  const openViewer = useImageViewer();
  const openVideoViewer = useVideoViewer();
  const openLink = useExternalLink();
  const [menuAt, setMenuAt] = useState<MenuPosition>();

  const isVideo = media.type === 'video';
  const thumbUrl = pickGroupAlbumMediaThumb(media)?.url ?? '';
  const posterSrc = thumbUrl ? qzoneMediaUrl(thumbUrl) : undefined;
  const videoUrl = isVideo ? pickGroupAlbumVideoUrl(media.video) : '';
  const httpVideoUrl = /^https?:\/\//.test(videoUrl) ? videoUrl : '';
  const durationLabel = isVideo && media.video && media.video.duration > 0 ? videoDuration(media.video.duration) : '';

  const playVideo = () => {
    if (!videoUrl) {
      toast('暂无法获取该视频的播放链接');
      return;
    }
    if (openVideoViewer) {
      openVideoViewer({
        segment: {
          type: 'url',
          url: videoUrl,
          width: media.video?.width,
          height: media.video?.height,
          duration: media.video?.duration,
          externalUrl: httpVideoUrl || undefined,
          referer: 'qzone',
        },
        posterSrc,
      });
      return;
    }
    if (httpVideoUrl) openLink?.(httpVideoUrl);
  };

  const openVideoInBrowser = () => {
    if (!httpVideoUrl) return;
    openLink?.(httpVideoUrl);
  };

  const openPrimary = () => {
    if (isVideo) {
      playVideo();
      return;
    }
    if (galleryItem) openViewer?.(galleryItem);
  };

  const copyPhoto = () => {
    if (galleryItem?.segment.type !== 'url') return;
    void copyImage({ src: galleryItem.segment.url, summary: galleryItem.segment.summary }).then(
      () => toast('已复制图片'),
      () => toast.danger('复制图片失败'),
    );
  };

  const copyVideoLink = () => {
    if (!httpVideoUrl) return;
    navigator.clipboard.writeText(httpVideoUrl).then(
      () => toast('已复制视频链接'),
      () => toast.danger('复制失败'),
    );
  };

  const onContextMenu = (event: MouseEvent) => {
    if (!galleryItem && !videoUrl) return;
    event.preventDefault();
    event.stopPropagation();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };

  const badgeLabel = !isVideo ? (media.image?.isGif ? 'GIF' : media.isLivePhoto ? '实况' : '') : '';
  const tooltip = media.desc || media.image?.name || undefined;

  return (
    <>
      <button
        type="button"
        title={tooltip}
        aria-label={isVideo ? '查看视频' : tooltip || '查看图片'}
        onClick={openPrimary}
        onContextMenu={onContextMenu}
        className={`group relative aspect-square w-full overflow-hidden rounded-xl bg-default outline-none focus-visible:ring-2 focus-visible:ring-focus ${
          isVideo ? 'cursor-pointer' : galleryItem ? 'cursor-zoom-in' : 'cursor-default'
        }`}
      >
        <AlbumThumbImage
          rawUrl={thumbUrl}
          alt={tooltip || (isVideo ? '视频封面' : '相册图片')}
          className="size-full object-cover transition-transform duration-200 ease-out group-hover:scale-[1.03]"
          fallback={
            <div className="flex size-full flex-col items-center justify-center gap-1 text-muted/60">
              {isVideo ? (
                <Video className="size-5" aria-hidden="true" />
              ) : (
                <ImageOff className="size-5" aria-hidden="true" />
              )}
            </div>
          }
        />
        {isVideo && (
          <>
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/20 transition-colors group-hover:bg-black/30"
            >
              <span className="flex size-9 items-center justify-center rounded-full bg-black/60 text-white shadow-xs backdrop-blur-xs">
                <Play className="ml-0.5 size-4 fill-current" />
              </span>
            </span>
            <span className="pointer-events-none absolute right-1.5 bottom-1.5 rounded-full bg-black/65 px-2 py-0.5 font-medium text-[11px] text-white leading-none tabular-nums">
              {durationLabel || '视频'}
            </span>
          </>
        )}
        {badgeLabel && (
          <span className="pointer-events-none absolute right-1.5 bottom-1.5 rounded-full bg-black/65 px-1.5 py-0.5 font-medium text-[10px] text-white leading-none">
            {badgeLabel}
          </span>
        )}
      </button>

      <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
        <Dropdown.Menu
          aria-label={isVideo ? '视频操作' : '图片操作'}
          autoFocus="first"
          className="gap-0.5"
          onAction={(key) => {
            setMenuAt(undefined);
            if (key === 'view-image' && galleryItem) openViewer?.(galleryItem);
            if (key === 'copy-image') copyPhoto();
            if (key === 'play-video') playVideo();
            if (key === 'open-video') openVideoInBrowser();
            if (key === 'copy-video-link') copyVideoLink();
          }}
        >
          {isVideo ? (
            <>
              {videoUrl && <ContextMenuItem id="play-video" icon={<Play className="size-3.5" />} label="播放视频" />}
              {httpVideoUrl && (
                <ContextMenuItem id="open-video" icon={<ExternalLink className="size-3.5" />} label="在浏览器打开" />
              )}
              {httpVideoUrl && (
                <ContextMenuItem id="copy-video-link" icon={<Link2 className="size-3.5" />} label="复制视频链接" />
              )}
              {galleryItem && (
                <ContextMenuItem id="view-image" icon={<ZoomIn className="size-3.5" />} label="查看封面" />
              )}
            </>
          ) : (
            <>
              {galleryItem && (
                <ContextMenuItem id="view-image" icon={<ZoomIn className="size-3.5" />} label="查看大图" />
              )}
              {galleryItem && <ContextMenuItem id="copy-image" icon={<Copy className="size-3.5" />} label="复制图片" />}
            </>
          )}
        </Dropdown.Menu>
      </ContextMenu>
    </>
  );
}

function buildMediaSections(
  pages: readonly { batches: readonly GroupAlbumBatch[]; medias: readonly GroupAlbumMedia[] }[],
  albumName: string,
): { sections: MediaSection[]; galleryItems: GalleryItem[]; totalLoaded: number } {
  const sections: MediaSection[] = [];
  const galleryItems: GalleryItem[] = [];
  const seenKeys = new Set<string>();
  const batchSectionMap = new Map<string, MediaSection>();
  let indexCounter = 0;

  const toEntry = (media: GroupAlbumMedia): MediaEntry | null => {
    const key = groupAlbumMediaKey(media, indexCounter);
    if (seenKeys.has(key)) return null;
    seenKeys.add(key);
    indexCounter += 1;

    const fullImage =
      media.type === 'video' ? pickGroupAlbumImageFull(media.video?.cover) : pickGroupAlbumImageFull(media.image);
    const fullUrl = fullImage ? qzoneMediaUrl(fullImage.url) : '';
    const summary = media.desc || media.image?.name || `${albumName || '群相册'} (${galleryItems.length + 1})`;
    const galleryItem: GalleryItem | undefined = fullUrl
      ? {
          id: key,
          segment: {
            type: 'url',
            url: fullUrl,
            summary,
          },
        }
      : undefined;
    if (galleryItem && media.type !== 'video') {
      galleryItems.push(galleryItem);
    }
    return { key, media, galleryItem };
  };

  const looseItems: MediaEntry[] = [];

  for (const [pageIndex, page] of pages.entries()) {
    for (const [batchIndex, batch] of page.batches.entries()) {
      const entries = batch.medias.flatMap((media) => {
        const entry = toEntry(media);
        return entry ? [entry] : [];
      });
      if (entries.length === 0) continue;

      const batchKey = batch.batchId && batch.batchId !== '0' ? batch.batchId : '';
      const existing = batchKey ? batchSectionMap.get(batchKey) : undefined;
      if (existing) {
        existing.items.push(...entries);
        continue;
      }

      const firstMedia = entries[0]?.media;
      const timeLabel =
        batch.showTime ||
        (batch.dayTime > 0
          ? fullDate(batch.dayTime)
          : firstMedia?.uploadTime
            ? messageTime(firstMedia.uploadTime)
            : '');
      const location = batch.lbs?.location || batch.lbs?.address || '';
      const section: MediaSection = {
        key: batchKey ? `batch:${batchKey}` : `batch:${pageIndex}:${batchIndex}`,
        batchId: batchKey,
        user: batch.user ?? firstMedia?.uploadUser ?? null,
        timeLabel,
        desc: batch.desc,
        location,
        items: entries,
      };
      sections.push(section);
      if (batchKey) batchSectionMap.set(batchKey, section);
    }

    for (const media of page.medias) {
      const entry = toEntry(media);
      if (entry) looseItems.push(entry);
    }
  }

  if (looseItems.length > 0) {
    sections.push({
      key: 'loose',
      batchId: '',
      user: null,
      timeLabel: '',
      desc: '',
      location: '',
      items: looseItems,
    });
  }

  return { sections, galleryItems, totalLoaded: indexCounter };
}

function AlbumListView({
  group,
  onSelectAlbum,
  onRefreshStateChange,
}: {
  group: number;
  onSelectAlbum: (album: GroupAlbum) => void;
  onRefreshStateChange: (state: { isFetching: boolean; isRefreshing: boolean; refetch: () => void }) => void;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const albumsQuery = useInfiniteQuery(
    core.media.groupAlbums.infiniteQueryOptions(
      { group },
      {
        getNextPageParam: (page) => page.nextCursor ?? undefined,
        staleTime: listStaleTime,
      },
    ),
  );

  const { hasNextPage, isPending, isFetchingNextPage, isFetchNextPageError, fetchNextPage, isFetching, refetch } =
    albumsQuery;
  const isRefreshing = isFetching && !isPending && !isFetchingNextPage;

  useEffect(() => {
    onRefreshStateChange({
      isFetching,
      isRefreshing,
      refetch: () => void refetch(),
    });
  }, [isFetching, isRefreshing, onRefreshStateChange, refetch]);

  const albums = useMemo(() => {
    const pages = albumsQuery.data?.pages ?? [];
    const seen = new Set<string>();
    const list: GroupAlbum[] = [];
    for (const page of pages) {
      for (const album of page.albums) {
        if (seen.has(album.albumId)) continue;
        seen.add(album.albumId);
        list.push(album);
      }
    }
    return list;
  }, [albumsQuery.data]);

  const maybeLoadMore = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
    if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= loadThreshold) {
      void fetchNextPage();
    }
  }, [fetchNextPage, hasNextPage, isFetchNextPageError, isFetchingNextPage]);

  const loadedPages = albumsQuery.data?.pages.length ?? 0;
  useEffect(() => {
    if (loadedPages > 0) maybeLoadMore();
  }, [loadedPages, maybeLoadMore]);

  if (albumsQuery.isPending) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }

  if (albumsQuery.isError && albums.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-danger text-sm">{errorMessage(albumsQuery.error)}</p>
        <Button variant="secondary" size="sm" onPress={() => void albumsQuery.refetch()}>
          重试
        </Button>
      </div>
    );
  }

  if (albums.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-muted">
        <Images className="size-8 opacity-40" aria-hidden="true" />
        <p className="text-sm">暂无群相册</p>
      </div>
    );
  }

  return (
    <div ref={scrollerRef} onScroll={maybeLoadMore} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {albums.map((album) => (
          <AlbumCard key={album.albumId} album={album} onOpen={onSelectAlbum} />
        ))}
      </div>
      {isFetchingNextPage ? (
        <div className="flex justify-center py-4">
          <Spinner size="sm" />
        </div>
      ) : isFetchNextPageError ? (
        <div className="flex flex-col items-center gap-2 py-4 text-center">
          <p className="text-danger text-xs">{errorMessage(albumsQuery.error)}</p>
          <Button variant="secondary" size="sm" onPress={() => void fetchNextPage()}>
            重试
          </Button>
        </div>
      ) : (
        !hasNextPage && loadedPages > 1 && <p className="pt-4 pb-1 text-center text-muted text-xs">已显示全部相册</p>
      )}
    </div>
  );
}

function AlbumMediaView({
  group,
  album,
  nameOf,
  onRefreshStateChange,
}: {
  group: number;
  album: GroupAlbum;
  nameOf: (uin: number, fallback: string) => string;
  onRefreshStateChange: (state: { isFetching: boolean; isRefreshing: boolean; refetch: () => void }) => void;
}) {
  const peer = useMemo<Peer>(() => ({ scene: 'group', uin: group }), [group]);
  const scrollerRef = useRef<HTMLDivElement>(null);

  const mediaQuery = useInfiniteQuery(
    core.media.groupAlbumMedia.infiniteQueryOptions(
      { group, albumId: album.albumId },
      {
        getNextPageParam: (page) => page.nextCursor ?? undefined,
        staleTime: listStaleTime,
      },
    ),
  );

  const { hasNextPage, isPending, isFetchingNextPage, isFetchNextPageError, fetchNextPage, isFetching, refetch } =
    mediaQuery;
  const isRefreshing = isFetching && !isPending && !isFetchingNextPage;

  useEffect(() => {
    onRefreshStateChange({
      isFetching,
      isRefreshing,
      refetch: () => void refetch(),
    });
  }, [isFetching, isRefreshing, onRefreshStateChange, refetch]);

  const resolvedAlbum = mediaQuery.data?.pages.find((page) => page.album)?.album ?? album;
  const totalCount = useMemo(() => {
    const reported = mediaQuery.data?.pages.find((page) => page.totalCount > 0)?.totalCount ?? 0;
    return Math.max(reported, resolvedAlbum.uploadNumber);
  }, [mediaQuery.data, resolvedAlbum.uploadNumber]);

  const { sections, galleryItems, totalLoaded } = useMemo(
    () => buildMediaSections(mediaQuery.data?.pages ?? [], resolvedAlbum.name),
    [mediaQuery.data, resolvedAlbum.name],
  );

  const maybeLoadMore = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
    if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= loadThreshold) {
      void fetchNextPage();
    }
  }, [fetchNextPage, hasNextPage, isFetchNextPageError, isFetchingNextPage]);

  const loadedPages = mediaQuery.data?.pages.length ?? 0;
  useEffect(() => {
    if (loadedPages > 0) maybeLoadMore();
  }, [loadedPages, maybeLoadMore]);

  const loadMorePictures = useMemo<GalleryBoundaryLoader>(
    () => ({
      hasMore: Boolean(hasNextPage),
      isLoading: isFetchingNextPage,
      load: async () => {
        const result = await fetchNextPage();
        if (result.error) throw result.error;
      },
    }),
    [fetchNextPage, hasNextPage, isFetchingNextPage],
  );

  if (mediaQuery.isPending) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }

  if (mediaQuery.isError && totalLoaded === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-danger text-sm">{errorMessage(mediaQuery.error)}</p>
        <Button variant="secondary" size="sm" onPress={() => void mediaQuery.refetch()}>
          重试
        </Button>
      </div>
    );
  }

  if (totalLoaded === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-muted">
        <Images className="size-8 opacity-40" aria-hidden="true" />
        <p className="text-sm">相册里还没有照片或视频</p>
      </div>
    );
  }

  const albumDesc = resolvedAlbum.desc.trim();

  return (
    <ImageViewerProvider items={galleryItems} loadNext={loadMorePictures}>
      <div ref={scrollerRef} onScroll={maybeLoadMore} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {(albumDesc || totalCount > 0) && (
          <div className="mb-4 flex items-start justify-between gap-4 border-separator/70 border-b pb-3 text-xs">
            {albumDesc && (
              <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-muted leading-relaxed">{albumDesc}</p>
            )}
            {totalCount > 0 && <span className="ml-auto shrink-0 text-muted tabular-nums">共 {totalCount} 项</span>}
          </div>
        )}

        <div className="flex flex-col gap-5">
          {sections.map((section) => {
            const uin = section.user?.uin ?? 0;
            const uploaderName = section.user ? nameOf(uin, section.user.nickname) : '';
            const hasHeader = Boolean(uploaderName || section.timeLabel || section.desc || section.location);
            return (
              <section key={section.key} className="flex flex-col gap-2">
                {hasHeader && (
                  <div className="flex flex-col gap-1">
                    <div className="flex min-w-0 items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2">
                        {uin > 0 && (
                          <PersonButton
                            chat={peer}
                            uin={uin}
                            name={uploaderName}
                            placement="right top"
                            className="flex shrink-0 rounded-full"
                          >
                            <PeerAvatar peer={{ scene: 'friend', uin }} name={uploaderName} size="xs" />
                          </PersonButton>
                        )}
                        {uploaderName &&
                          (uin > 0 ? (
                            <PersonButton
                              chat={peer}
                              uin={uin}
                              name={uploaderName}
                              title={uploaderName}
                              placement="bottom"
                              className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-sm font-medium text-foreground text-sm leading-5 transition-colors hover:text-accent"
                            >
                              {isRobotUin(uin) && <RobotIcon />}
                              <span className="truncate">{uploaderName}</span>
                            </PersonButton>
                          ) : (
                            <span className="truncate font-medium text-foreground text-sm leading-5">
                              {uploaderName}
                            </span>
                          ))}
                      </div>
                      {section.timeLabel && (
                        <span className="shrink-0 text-muted text-xs tabular-nums">{section.timeLabel}</span>
                      )}
                    </div>
                    {section.desc && (
                      <p className="selectable whitespace-pre-wrap break-words text-foreground/90 text-sm leading-relaxed">
                        {section.desc}
                      </p>
                    )}
                    {section.location && (
                      <span className="flex items-center gap-1 text-muted text-xs">
                        <MapPin className="size-3 shrink-0" aria-hidden="true" />
                        <span className="truncate">{section.location}</span>
                      </span>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
                  {section.items.map((entry) => (
                    <MediaTile key={entry.key} entry={entry} />
                  ))}
                </div>
              </section>
            );
          })}
        </div>

        {isFetchingNextPage ? (
          <div className="flex justify-center py-4">
            <Spinner size="sm" />
          </div>
        ) : isFetchNextPageError ? (
          <div className="flex flex-col items-center gap-2 py-4 text-center">
            <p className="text-danger text-xs">{errorMessage(mediaQuery.error)}</p>
            <Button variant="secondary" size="sm" onPress={() => void fetchNextPage()}>
              重试
            </Button>
          </div>
        ) : (
          !hasNextPage && loadedPages > 1 && <p className="pt-4 pb-1 text-center text-muted text-xs">已显示全部内容</p>
        )}
      </div>
    </ImageViewerProvider>
  );
}

function GroupAlbumsContent({ group, onClose }: { group: number; onClose: () => void }) {
  const [activeAlbum, setActiveAlbum] = useState<GroupAlbum | null>(null);
  const [navDirection, setNavDirection] = useState<-1 | 0 | 1>(0);
  const [refreshState, setRefreshState] = useState<{
    isFetching: boolean;
    isRefreshing: boolean;
    refetch: () => void;
  }>({
    isFetching: false,
    isRefreshing: false,
    refetch: () => {},
  });

  const parentActions = useChatActions();
  const dialogActions = useMemo<ChatActions | undefined>(
    () =>
      parentActions && {
        mention: (targetUin, name) => {
          onClose();
          parentActions.mention(targetUin, name);
        },
        openChat: (targetUin) => {
          onClose();
          parentActions.openChat(targetUin);
        },
        nudge: parentActions.nudge,
      },
    [parentActions, onClose],
  );

  const members = useQuery(core.contacts.members.queryOptions({ group }));
  const friendRemarks = useGroupFriendRemarks();
  const memberNames = useMemo(() => {
    const map = new Map<number, string>();
    for (const member of members.data ?? []) map.set(member.uin, displayMemberName(member, friendRemarks));
    return map;
  }, [members.data, friendRemarks]);

  const nameOf = useCallback(
    (uin: number, fallback: string) => {
      if (uin > 0) {
        const current = memberNames.get(uin);
        if (current) return current;
      }
      return fallback.trim() || (uin > 0 ? String(uin) : '');
    },
    [memberNames],
  );

  const openAlbum = useCallback((album: GroupAlbum) => {
    setNavDirection(1);
    setActiveAlbum(album);
  }, []);

  const goBack = useCallback(() => {
    setNavDirection(-1);
    setActiveAlbum(null);
  }, []);

  const handleRefreshState = useCallback(
    (next: { isFetching: boolean; isRefreshing: boolean; refetch: () => void }) => {
      setRefreshState(next);
    },
    [],
  );

  const canGoBack = activeAlbum !== null;
  const viewKey = activeAlbum ? `album:${activeAlbum.albumId}` : 'albums';
  const viewMotion =
    navDirection > 0
      ? 'motion-safe:animate-slide-in-right'
      : navDirection < 0
        ? 'motion-safe:animate-slide-in-left'
        : '';

  return (
    <ChatActionsContext value={dialogActions}>
      <header className="grid h-12 shrink-0 grid-cols-[4.5rem_1fr_4.5rem] items-center gap-2 border-separator border-b bg-surface px-3.5">
        <div className="flex items-center">
          <div inert={!canGoBack} data-hidden={!canGoBack} className="pop-toggle">
            <Button variant="ghost" size="sm" isIconOnly aria-label="返回相册列表" onPress={goBack}>
              <ChevronLeft className="size-4" />
            </Button>
          </div>
        </div>
        <Modal.Heading
          key={viewKey}
          className={`truncate text-center font-medium text-foreground text-sm ${viewMotion}`}
        >
          {activeAlbum ? activeAlbum.name || '未命名相册' : '群相册'}
        </Modal.Heading>
        <div className="flex items-center justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label="刷新"
            isDisabled={refreshState.isFetching}
            onPress={() => refreshState.refetch()}
          >
            <RefreshCw className={`size-4 ${refreshState.isRefreshing ? 'animate-spin' : ''}`} />
          </Button>
          <Button variant="ghost" size="sm" isIconOnly aria-label="关闭" onPress={onClose}>
            <X className="size-4" />
          </Button>
        </div>
      </header>
      <div key={viewKey} className={`flex min-h-0 flex-1 flex-col ${viewMotion}`}>
        {activeAlbum ? (
          <AlbumMediaView group={group} album={activeAlbum} nameOf={nameOf} onRefreshStateChange={handleRefreshState} />
        ) : (
          <AlbumListView group={group} onSelectAlbum={openAlbum} onRefreshStateChange={handleRefreshState} />
        )}
      </div>
    </ChatActionsContext>
  );
}

interface Props {
  group: number;
  isOpen: boolean;
  onClose: () => void;
}

/** Modal browser for a group's photo albums and their media batches, with zoomable image previews. */
export default function GroupAlbumsDialog({ group, isOpen, onClose }: Props) {
  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog className="h-[min(80vh,600px)] overflow-hidden rounded-2xl bg-background p-0">
          {isOpen && <GroupAlbumsContent key={group} group={group} onClose={onClose} />}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
