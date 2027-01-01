import { isRobotUin } from '@acidify/cecilia-core/model/contact';
import { parseLightApp } from '@acidify/cecilia-core/model/light-app';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import {
  buildSearchSnippet,
  type MessageSearchHit,
  maxSearchQueryLength,
  maxSearchSenderFilters,
  type SearchDateWindow,
  type SearchMessageType,
  searchMessageTypes,
} from '@acidify/cecilia-core/model/search';
import { defaultImageSummary, summarize } from '@acidify/cecilia-core/model/segment';
import { Button, Calendar, Modal, Popover, SearchField, Spinner, Tabs, toast } from '@heroui/react';
import {
  CalendarDate,
  type DateValue,
  endOfMonth,
  fromDate,
  getLocalTimeZone,
  startOfMonth,
  toCalendarDate,
  today,
} from '@internationalized/date';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  CalendarDays,
  Check,
  Image as ImageIcon,
  Link2,
  MessagesSquare,
  Mic,
  Play,
  User,
  Video,
  X,
} from 'lucide-react';
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { I18nProvider } from 'react-aria-components';
import { VList, type VListHandle } from 'virtua';

import { FileIcon } from '@/components/FileIcon';
import { RobotIcon } from '@/components/MemberBadge';
import PeerAvatar from '@/components/PeerAvatar';
import { fileSize, listTime, videoDuration, voiceDuration } from '@/lib/format';
import { chatImageOptions, imageUrlLifetime } from '@/lib/image-cache';
import { displayMemberName, useGroupFriendRemarks } from '@/lib/members';
import { core, errorMessage } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

/** Debounce interval before issuing an FTS5 search RPC while typing. */
const searchDebounceMs = 180;
/** Load the next page when the virtual list comes within this many pixels of the bottom. */
const loadMoreThresholdPx = 240;
/** Number of media tiles per row in the image/video gallery view. */
const galleryColumns = 4;

const searchTypeLabels = {
  all: '全部',
  image: '图片',
  video: '视频',
  file: '文件',
  record: '语音',
  forward: '聊天记录',
  link: '链接',
} satisfies Record<SearchMessageType, string>;

function toUnixSeconds(date: CalendarDate, timeZone: string) {
  return Math.floor(date.toDate(timeZone).getTime() / 1000);
}

function unixSecondsToCalendarDate(seconds: number, timeZone: string) {
  return toCalendarDate(fromDate(new Date(seconds * 1000), timeZone));
}

function formatSelectedDate(date: CalendarDate, currentYear: number) {
  return date.year === currentYear ? `${date.month}月${date.day}日` : `${date.year}年${date.month}月${date.day}日`;
}

function buildCalendarGridWindows(year: number, month: number, timeZone: string) {
  const monthStart = new CalendarDate(year, month, 1);
  // Cover the 6-week month grid including adjacent-month leading/trailing cells (49 days <= 62 RPC cap).
  const gridStart = monthStart.subtract({ days: 7 });
  const windows: SearchDateWindow[] = [];
  for (let offset = 0; offset < 49; offset += 1) {
    const day = gridStart.add({ days: offset });
    windows.push({
      date: day.toString(),
      startTime: toUnixSeconds(day, timeZone),
      endTime: toUnixSeconds(day.add({ days: 1 }), timeZone),
    });
  }
  return windows;
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const snippet = useMemo(() => buildSearchSnippet(text, query), [text, query]);
  return (
    <>
      {snippet.leadingEllipsis && '…'}
      {snippet.pieces.map((piece) =>
        piece.matched ? (
          <mark key={piece.offset} className="rounded-xs bg-accent-soft px-0.5 text-accent-soft-foreground">
            {piece.text}
          </mark>
        ) : (
          <span key={piece.offset}>{piece.text}</span>
        ),
      )}
      {snippet.trailingEllipsis && '…'}
    </>
  );
}

function SearchImageThumb({ fileId }: { fileId: string }) {
  const image = useQuery(chatImageOptions(fileId));
  const [failedSrc, setFailedSrc] = useState<string>();
  const src = image.data && image.data !== failedSrc ? image.data : undefined;

  return (
    <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-default/60">
      {src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailedSrc(src)}
          className="size-full object-cover"
        />
      ) : (
        <ImageIcon className="size-4 text-muted" aria-hidden="true" />
      )}
    </div>
  );
}

function SearchVideoThumb({ fileId, thumbFileId }: { fileId: string; thumbFileId?: string }) {
  const thumbInput = useMemo(() => ({ fileId, ...(thumbFileId ? { thumbFileId } : {}) }), [fileId, thumbFileId]);
  const url = useQuery(core.media.videoThumbnailUrl.queryOptions(thumbInput, { staleTime: imageUrlLifetime }));
  const [failedSrc, setFailedSrc] = useState<string>();
  const src = url.data && url.data !== failedSrc ? url.data : undefined;

  return (
    <div className="relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-default/60">
      {src ? (
        <>
          <img
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => setFailedSrc(src)}
            className="size-full object-cover"
          />
          <span className="absolute inset-0 flex items-center justify-center bg-black/25">
            <Play className="size-3.5 fill-white text-white" aria-hidden="true" />
          </span>
        </>
      ) : (
        <Video className="size-4 text-muted" aria-hidden="true" />
      )}
    </div>
  );
}

function SearchHitPreview({
  hit,
  query,
  filterType,
}: {
  hit: MessageSearchHit;
  query: string;
  filterType: SearchMessageType;
}) {
  const imageSegment = hit.segments.find((segment) => segment.type === 'image');
  const videoSegment = hit.segments.find((segment) => segment.type === 'video');
  const fileSegment = hit.segments.find((segment) => segment.type === 'file');
  const recordSegment = hit.segments.find((segment) => segment.type === 'record');
  const forwardSegment = hit.segments.find((segment) => segment.type === 'forward');
  const lightAppSegment = hit.segments.find((segment) => segment.type === 'light-app');

  if (fileSegment && (filterType === 'file' || !hit.text || hit.text === fileSegment.name)) {
    const sizeText = fileSize(fileSegment.size);
    return (
      <div className="flex items-center gap-2.5">
        <FileIcon name={fileSegment.name} size="md" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="truncate font-medium text-foreground text-xs">
            <HighlightedText text={fileSegment.name} query={query} />
          </p>
          {sizeText && <span className="text-[11px] text-muted tabular-nums">{sizeText}</span>}
        </div>
      </div>
    );
  }

  if (imageSegment && (filterType === 'image' || !hit.text)) {
    const imageCount = hit.segments.filter((segment) => segment.type === 'image').length;
    const caption = hit.text || imageSegment.summary || defaultImageSummary(imageSegment.subType);
    return (
      <div className="flex items-center gap-2.5">
        <SearchImageThumb fileId={imageSegment.fileId} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="line-clamp-2 break-words text-muted text-xs leading-relaxed">
            <HighlightedText text={caption} query={query} />
          </p>
          <span className="text-[11px] text-muted/80 tabular-nums">
            {imageSegment.width > 0 && imageSegment.height > 0
              ? `${imageSegment.width}×${imageSegment.height}`
              : '图片'}
            {imageCount > 1 ? `（共 ${imageCount} 张）` : ''}
          </span>
        </div>
      </div>
    );
  }

  if (videoSegment && (filterType === 'video' || !hit.text)) {
    const durationText = videoDuration(videoSegment.duration);
    return (
      <div className="flex items-center gap-2.5">
        <SearchVideoThumb fileId={videoSegment.fileId} thumbFileId={videoSegment.thumbFileId} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="line-clamp-2 break-words text-muted text-xs leading-relaxed">
            {hit.text ? <HighlightedText text={hit.text} query={query} /> : '视频'}
          </p>
          {durationText && <span className="text-[11px] text-muted tabular-nums">{durationText}</span>}
        </div>
      </div>
    );
  }

  if (recordSegment && (filterType === 'record' || !hit.text)) {
    return (
      <div className="flex items-center gap-2 text-muted text-xs">
        <Mic className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="tabular-nums">语音 {voiceDuration(recordSegment.duration)}</span>
        {hit.text && (
          <span className="min-w-0 flex-1 truncate">
            <HighlightedText text={hit.text} query={query} />
          </span>
        )}
      </div>
    );
  }

  if (forwardSegment && (filterType === 'forward' || !hit.text)) {
    const title = forwardSegment.title || '聊天记录';
    const previewBody = hit.text && hit.text !== title ? hit.text : forwardSegment.summary || '查看转发消息';
    return (
      <div className="flex items-start gap-2">
        <MessagesSquare className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden="true" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="truncate font-medium text-foreground text-xs">
            <HighlightedText text={title} query={query} />
          </p>
          <p className="line-clamp-1 break-words text-muted text-xs">
            <HighlightedText text={previewBody} query={query} />
          </p>
        </div>
      </div>
    );
  }

  if (lightAppSegment && (filterType === 'link' || !hit.text)) {
    const parsed = parseLightApp(lightAppSegment.appName, lightAppSegment.payload);
    if (parsed?.kind === 'card') {
      const subtitle = parsed.sourceName || parsed.description || parsed.url || '';
      return (
        <div className="flex items-start gap-2">
          <Link2 className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden="true" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <p className="line-clamp-1 break-words font-medium text-foreground text-xs">
              <HighlightedText text={parsed.title} query={query} />
            </p>
            {subtitle && (
              <p className="truncate text-[11px] text-muted">
                <HighlightedText text={subtitle} query={query} />
              </p>
            )}
          </div>
        </div>
      );
    }
  }

  const displayText = hit.text || summarize(hit.segments) || '消息';
  if (filterType === 'link') {
    return (
      <div className="flex items-start gap-2">
        <Link2 className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden="true" />
        <p className="line-clamp-2 min-w-0 flex-1 break-words text-muted text-xs leading-relaxed">
          <HighlightedText text={displayText} query={query} />
        </p>
      </div>
    );
  }

  return (
    <p className="line-clamp-2 break-words text-muted text-xs leading-relaxed">
      <HighlightedText text={displayText} query={query} />
    </p>
  );
}

interface SearchHitRowProps {
  hit: MessageSearchHit;
  query: string;
  filterType: SearchMessageType;
  jumping: boolean;
  onSelect: (hit: MessageSearchHit) => void;
}

function senderAvatarPeer(hit: MessageSearchHit): Peer {
  return hit.peer.scene === 'dataline' && !hit.outgoing ? hit.peer : { scene: 'friend', uin: hit.sender.uin };
}

type GalleryTile =
  | { key: string; kind: 'image'; hit: MessageSearchHit; fileId: string }
  | { key: string; kind: 'video'; hit: MessageSearchHit; fileId: string; thumbFileId?: string; duration: number };

function GalleryTileImage({ fileId }: { fileId: string }) {
  const image = useQuery(chatImageOptions(fileId));
  const [failedSrc, setFailedSrc] = useState<string>();
  const src = image.data && image.data !== failedSrc ? image.data : undefined;

  if (!src) {
    return (
      <div className="flex size-full items-center justify-center text-muted/60">
        <ImageIcon className="size-5" aria-hidden="true" />
      </div>
    );
  }
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailedSrc(src)}
      className="size-full object-cover transition-transform duration-200 ease-out group-hover:scale-[1.03]"
    />
  );
}

function GalleryTileVideo({
  fileId,
  thumbFileId,
  duration,
}: {
  fileId: string;
  thumbFileId?: string;
  duration: number;
}) {
  const thumbInput = useMemo(() => ({ fileId, ...(thumbFileId ? { thumbFileId } : {}) }), [fileId, thumbFileId]);
  const url = useQuery(core.media.videoThumbnailUrl.queryOptions(thumbInput, { staleTime: imageUrlLifetime }));
  const [failedSrc, setFailedSrc] = useState<string>();
  const src = url.data && url.data !== failedSrc ? url.data : undefined;
  const durationLabel = videoDuration(duration);

  return (
    <>
      {src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailedSrc(src)}
          className="size-full object-cover transition-transform duration-200 ease-out group-hover:scale-[1.03]"
        />
      ) : (
        <div className="flex size-full items-center justify-center text-muted/60">
          <Video className="size-5" aria-hidden="true" />
        </div>
      )}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/15 transition-opacity duration-150 group-hover:opacity-0 group-focus-visible:opacity-0"
      >
        <span className="flex size-8 items-center justify-center rounded-full bg-black/55 text-white shadow-xs backdrop-blur-xs">
          <Play className="ml-0.5 size-3.5 fill-current" />
        </span>
      </span>
      {durationLabel && (
        <span className="pointer-events-none absolute right-1.5 bottom-1.5 rounded-full bg-black/65 px-1.5 py-0.5 font-medium text-[10px] text-white leading-none tabular-nums transition-opacity duration-150 group-hover:opacity-0 group-focus-visible:opacity-0">
          {durationLabel}
        </span>
      )}
    </>
  );
}

const SearchGalleryTile = memo(function SearchGalleryTile({
  tile,
  jumping,
  onSelect,
}: {
  tile: GalleryTile;
  jumping: boolean;
  onSelect: (hit: MessageSearchHit) => void;
}) {
  const { hit } = tile;
  const timeText = listTime(hit.time);
  const label = `${hit.sender.name} (${timeText})`;

  return (
    <button
      type="button"
      disabled={jumping}
      title={label}
      aria-label={label}
      onClick={() => onSelect(hit)}
      className="group relative aspect-square w-full cursor-pointer overflow-hidden rounded-xl bg-default text-left outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-60"
    >
      {tile.kind === 'image' ? (
        <GalleryTileImage fileId={tile.fileId} />
      ) : (
        <GalleryTileVideo fileId={tile.fileId} thumbFileId={tile.thumbFileId} duration={tile.duration} />
      )}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col gap-0.5 bg-gradient-to-t from-black/80 via-black/45 to-transparent px-2 pt-5 pb-1.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100">
        <div className="flex items-center gap-1.5">
          <PeerAvatar peer={senderAvatarPeer(hit)} name={hit.sender.name} size="2xs" />
          <span className="min-w-0 flex-1 truncate font-medium text-[11px] text-white leading-tight">
            {hit.sender.name}
          </span>
        </div>
        <span className="text-[10px] text-white/75 leading-none tabular-nums">{timeText}</span>
      </div>
    </button>
  );
});

const SearchHitRow = memo(function SearchHitRow({ hit, query, filterType, jumping, onSelect }: SearchHitRowProps) {
  return (
    <div role="listitem" className="px-3 pb-1">
      <button
        type="button"
        disabled={jumping}
        onClick={() => onSelect(hit)}
        className="flex w-full cursor-pointer flex-col gap-1.5 rounded-xl px-3 py-2.5 text-left outline-none transition-colors hover:bg-default-hover press-scale focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-60"
      >
        <div className="flex items-center gap-2">
          <PeerAvatar peer={senderAvatarPeer(hit)} name={hit.sender.name} size="xs" />
          <span className="min-w-0 flex-1 truncate font-medium text-foreground text-xs">{hit.sender.name}</span>
          <span className="shrink-0 text-[11px] text-muted tabular-nums">{listTime(hit.time)}</span>
        </div>
        <SearchHitPreview hit={hit} query={query} filterType={filterType} />
      </button>
    </div>
  );
});

interface Props {
  peer: Peer;
  isOpen: boolean;
  onClose: () => void;
  onJumpToMessage: (seq: number) => Promise<boolean>;
}

function ChatSearchContent({
  peer,
  jumping,
  onClose,
  onJumpToMessage,
}: {
  peer: Peer;
  jumping: boolean;
  onClose: () => void;
  onJumpToMessage: (seq: number) => Promise<boolean>;
}) {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [messageType, setMessageType] = useState<SearchMessageType>('all');
  const [selectedSenderUins, setSelectedSenderUins] = useState<number[]>([]);
  const [senderPopoverOpen, setSenderPopoverOpen] = useState(false);
  const [senderQuery, setSenderQuery] = useState('');
  const [selectedDate, setSelectedDate] = useState<CalendarDate | null>(null);
  const [datePopoverOpen, setDatePopoverOpen] = useState(false);
  const listRef = useRef<VListHandle>(null);

  const timeZone = useMemo(() => getLocalTimeZone(), []);
  const initialDate = useMemo(() => today(timeZone), [timeZone]);
  const [focusedDate, setFocusedDate] = useState(initialDate);
  const userNavigatedCalendarRef = useRef(false);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setDebouncedQuery('');
      return;
    }
    const timer = setTimeout(() => setDebouncedQuery(trimmed), searchDebounceMs);
    return () => clearTimeout(timer);
  }, [query]);

  const trimmedQuery = debouncedQuery.trim();
  const hasQuery = trimmedQuery.length > 0;
  const peerInput = useMemo(() => ({ scene: peer.scene, uin: peer.uin }), [peer.scene, peer.uin]);
  const selectedRange = useMemo(
    () =>
      selectedDate
        ? {
            startTime: toUnixSeconds(selectedDate, timeZone),
            endTime: toUnixSeconds(selectedDate.add({ days: 1 }), timeZone),
          }
        : undefined,
    [selectedDate, timeZone],
  );

  const search = useInfiniteQuery({
    ...core.messages.search.infiniteQueryOptions(
      {
        peer: peerInput,
        query: trimmedQuery,
        type: messageType,
        ...(selectedRange ?? {}),
        ...(selectedSenderUins.length > 0 ? { senderUins: selectedSenderUins } : {}),
      },
      {
        getNextPageParam: (page) => page.nextCursor,
      },
    ),
    placeholderData: keepPreviousData,
  });

  const sendersQuery = useQuery(core.messages.searchSenders.queryOptions({ peer: peerInput }));
  const isGroup = peer.scene === 'group';
  const groupMembers = useQuery({
    ...core.contacts.members.queryOptions({ group: isGroup ? peer.uin : 0 }),
    enabled: isGroup,
  });
  const friendRemarks = useGroupFriendRemarks(isGroup);
  const membersByUin = useMemo(
    () => (isGroup ? new Map((groupMembers.data ?? []).map((member) => [member.uin, member] as const)) : undefined),
    [isGroup, groupMembers.data],
  );
  const resolveGroupSenderName = useCallback(
    (uin: number, fallback: string) => {
      if (!isGroup || !membersByUin) return fallback;
      const member = membersByUin.get(uin);
      return member ? displayMemberName(member, friendRemarks) : fallback;
    },
    [isGroup, membersByUin, friendRemarks],
  );
  const senders = useMemo(() => {
    const raw = sendersQuery.data ?? [];
    if (!isGroup || !membersByUin || membersByUin.size === 0) return raw;
    return raw.map((sender) => {
      const name = resolveGroupSenderName(sender.uin, sender.name);
      return name === sender.name ? sender : { ...sender, name };
    });
  }, [sendersQuery.data, isGroup, membersByUin, resolveGroupSenderName]);
  const selectedSenderSet = useMemo(() => new Set(selectedSenderUins), [selectedSenderUins]);
  const senderByUin = useMemo(() => new Map(senders.map((sender) => [sender.uin, sender] as const)), [senders]);

  const trimmedSenderQuery = senderQuery.trim();
  const senderSearchIndex = useMemo(
    () =>
      trimmedSenderQuery && senders.length > 0
        ? new SearchIndex(senders, (sender) => ({ names: sender.searchNames, number: sender.uin }))
        : undefined,
    [senders, trimmedSenderQuery],
  );
  const filteredSenders = useMemo(
    () => (senderSearchIndex ? senderSearchIndex.search(trimmedSenderQuery) : senders),
    [senderSearchIndex, senders, trimmedSenderQuery],
  );

  const focusedYear = focusedDate.year;
  const focusedMonth = focusedDate.month;
  const calendarWindows = useMemo(
    () => buildCalendarGridWindows(focusedYear, focusedMonth, timeZone),
    [focusedYear, focusedMonth, timeZone],
  );
  const activeDatesQuery = useQuery({
    ...core.messages.searchActiveDates.queryOptions({
      peer: peerInput,
      type: messageType,
      ...(selectedSenderUins.length > 0 ? { senderUins: selectedSenderUins } : {}),
      windows: calendarWindows,
    }),
    placeholderData: keepPreviousData,
  });

  useEffect(() => {
    if (selectedDate || userNavigatedCalendarRef.current) return;
    const maxTime = activeDatesQuery.data?.maxTime;
    if (maxTime == null) return;
    const latestDate = unixSecondsToCalendarDate(maxTime, timeZone);
    setFocusedDate((prev) => (prev.year === latestDate.year && prev.month === latestDate.month ? prev : latestDate));
  }, [activeDatesQuery.data?.maxTime, selectedDate, timeZone]);

  const minCalendarDate = useMemo(
    () =>
      activeDatesQuery.data?.minTime != null
        ? startOfMonth(unixSecondsToCalendarDate(activeDatesQuery.data.minTime, timeZone))
        : undefined,
    [activeDatesQuery.data?.minTime, timeZone],
  );
  const maxCalendarDate = useMemo(
    () =>
      activeDatesQuery.data?.maxTime != null
        ? endOfMonth(unixSecondsToCalendarDate(activeDatesQuery.data.maxTime, timeZone))
        : undefined,
    [activeDatesQuery.data?.maxTime, timeZone],
  );
  const activeDateSet = useMemo(
    () => new Set(activeDatesQuery.data?.activeDates ?? []),
    [activeDatesQuery.data?.activeDates],
  );

  const items = useMemo(() => {
    if (!search.data) return [];
    const seen = new Set<number>();
    const list: MessageSearchHit[] = [];
    for (const page of search.data.pages) {
      for (const hit of page.items) {
        if (seen.has(hit.id)) continue;
        seen.add(hit.id);
        const name = resolveGroupSenderName(hit.sender.uin, hit.sender.name);
        list.push(name === hit.sender.name ? hit : { ...hit, sender: { ...hit.sender, name } });
      }
    }
    return list;
  }, [search.data, resolveGroupSenderName]);

  const indexState = useQuery(core.messages.searchIndexState.queryOptions());
  const isIndexing = indexState.data?.indexing === true || search.data?.pages.some((page) => page.indexing) === true;
  const remainingCount = indexState.data?.remaining ?? 0;

  const handleJump = useCallback(
    async (seq: number) => {
      try {
        const ok = await onJumpToMessage(seq);
        if (!ok) toast.danger('无法定位到该消息');
      } catch (error) {
        toast.danger(errorMessage(error));
      }
    },
    [onJumpToMessage],
  );

  const toggleSender = useCallback((uin: number) => {
    let hitLimit = false;
    setSelectedSenderUins((prev) => {
      if (prev.includes(uin)) return prev.filter((item) => item !== uin);
      if (prev.length >= maxSearchSenderFilters) {
        hitLimit = true;
        return prev;
      }
      return [...prev, uin];
    });
    if (hitLimit) {
      toast(`最多同时选择 ${maxSearchSenderFilters} 位发言人`);
      return;
    }
    userNavigatedCalendarRef.current = false;
    listRef.current?.scrollTo(0);
  }, []);

  const clearSelectedSenders = useCallback(() => {
    setSelectedSenderUins([]);
    userNavigatedCalendarRef.current = false;
    listRef.current?.scrollTo(0);
  }, []);

  const handleSenderPopoverOpenChange = useCallback((nextOpen: boolean) => {
    setSenderPopoverOpen(nextOpen);
    if (!nextOpen) setSenderQuery('');
  }, []);

  const handleSelectDate = useCallback((dateValue: DateValue) => {
    const picked = toCalendarDate(dateValue);
    setSelectedDate((prev) => (prev && picked.compare(prev) === 0 ? null : picked));
    setFocusedDate(picked);
    setDatePopoverOpen(false);
    listRef.current?.scrollTo(0);
  }, []);

  const clearSelectedDate = useCallback(() => {
    setSelectedDate(null);
    userNavigatedCalendarRef.current = false;
    setDatePopoverOpen(false);
    listRef.current?.scrollTo(0);
  }, []);

  const handleDatePopoverOpenChange = useCallback(
    (nextOpen: boolean) => {
      setDatePopoverOpen(nextOpen);
      if (!nextOpen) return;
      if (selectedDate) {
        setFocusedDate(selectedDate);
      } else if (maxCalendarDate && !userNavigatedCalendarRef.current) {
        setFocusedDate(startOfMonth(maxCalendarDate));
      }
    },
    [maxCalendarDate, selectedDate],
  );

  const handleScroll = useCallback(() => {
    const list = listRef.current;
    if (!list || !search.hasNextPage || search.isFetchingNextPage) return;
    const distanceToBottom = list.scrollSize - (list.scrollOffset + list.viewportSize);
    if (distanceToBottom <= loadMoreThresholdPx) {
      void search.fetchNextPage();
    }
  }, [search]);

  const isGalleryView = messageType === 'image' || messageType === 'video';
  const galleryRows = useMemo(() => {
    if (!isGalleryView) return [];
    const tiles: GalleryTile[] = [];
    for (const hit of items) {
      hit.segments.forEach((segment, index) => {
        if (messageType === 'image' && segment.type === 'image') {
          tiles.push({ key: `${hit.id}:img:${index}`, kind: 'image', hit, fileId: segment.fileId });
        } else if (messageType === 'video' && segment.type === 'video') {
          tiles.push({
            key: `${hit.id}:vid:${index}`,
            kind: 'video',
            hit,
            fileId: segment.fileId,
            ...(segment.thumbFileId ? { thumbFileId: segment.thumbFileId } : {}),
            duration: segment.duration,
          });
        }
      });
    }
    const rows: GalleryTile[][] = [];
    for (let i = 0; i < tiles.length; i += galleryColumns) {
      rows.push(tiles.slice(i, i + galleryColumns));
    }
    return rows;
  }, [isGalleryView, items, messageType]);

  const emptyMessage = hasQuery
    ? '没有找到相关消息'
    : selectedDate !== null || selectedSenderUins.length > 0
      ? messageType === 'all'
        ? '没有符合筛选条件的消息'
        : `暂无符合筛选条件的${searchTypeLabels[messageType]}记录`
      : messageType === 'all'
        ? '暂无本地聊天记录'
        : `暂无${searchTypeLabels[messageType]}记录`;

  const singleSelectedSender =
    selectedSenderUins.length === 1 && selectedSenderUins[0] !== undefined
      ? senderByUin.get(selectedSenderUins[0])
      : undefined;
  const senderFilterLabel =
    selectedSenderUins.length === 0
      ? '发言人'
      : selectedSenderUins.length === 1
        ? singleSelectedSender?.name || String(selectedSenderUins[0])
        : `${selectedSenderUins.length}人`;

  let body: ReactNode;
  if (search.isPending) {
    body = (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  } else if (search.isError) {
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-danger text-sm">{errorMessage(search.error)}</p>
        <Button size="sm" variant="secondary" onPress={() => void search.refetch()} isPending={search.isFetching}>
          重试
        </Button>
      </div>
    );
  } else if (items.length === 0 || (isGalleryView && galleryRows.length === 0)) {
    body = (
      <div className="flex flex-1 items-center justify-center px-6 text-center text-muted text-sm">{emptyMessage}</div>
    );
  } else if (isGalleryView) {
    body = (
      <>
        <VList
          key="gallery"
          ref={listRef}
          data={galleryRows}
          role="list"
          onScroll={handleScroll}
          className={`min-h-0 flex-1 py-2.5 transition-opacity ${search.isPlaceholderData ? 'opacity-65' : ''}`}
        >
          {(row) => (
            <div key={row[0]?.key} role="listitem" className="grid grid-cols-4 gap-1.5 px-3.5 pb-1.5">
              {row.map((tile) => (
                <SearchGalleryTile
                  key={tile.key}
                  tile={tile}
                  jumping={jumping}
                  onSelect={(selected) => void handleJump(selected.seq)}
                />
              ))}
            </div>
          )}
        </VList>
        {search.isFetchingNextPage && (
          <div className="flex shrink-0 items-center justify-center py-2">
            <Spinner size="sm" />
          </div>
        )}
      </>
    );
  } else {
    body = (
      <>
        <VList
          key="list"
          ref={listRef}
          data={items}
          role="list"
          onScroll={handleScroll}
          className={`min-h-0 flex-1 py-2 transition-opacity ${search.isPlaceholderData ? 'opacity-65' : ''}`}
        >
          {(hit) => (
            <SearchHitRow
              key={hit.id}
              hit={hit}
              query={trimmedQuery}
              filterType={messageType}
              jumping={jumping}
              onSelect={(selected) => void handleJump(selected.seq)}
            />
          )}
        </VList>
        {search.isFetchingNextPage && (
          <div className="flex shrink-0 items-center justify-center py-2">
            <Spinner size="sm" />
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <header className="grid h-12 shrink-0 grid-cols-[2.5rem_1fr_2.5rem] items-center gap-2 border-separator border-b bg-surface px-3.5">
        <div />
        <Modal.Heading className="truncate text-center font-medium text-foreground text-sm">搜索聊天记录</Modal.Heading>
        <div className="flex items-center justify-end">
          <Button variant="ghost" size="sm" isIconOnly aria-label="关闭" onPress={onClose}>
            <X className="size-4" />
          </Button>
        </div>
      </header>
      <div className="flex shrink-0 flex-col gap-2.5 border-separator border-b bg-surface/50 px-3.5 py-2.5">
        <div className="flex items-center gap-1.5">
          <SearchField
            variant="secondary"
            aria-label="搜索聊天记录"
            value={query}
            onChange={(next) => setQuery(next.slice(0, maxSearchQueryLength))}
            onSubmit={() => {
              const first = items[0];
              if (first) void handleJump(first.seq);
            }}
            className="min-w-0 flex-1"
          >
            <SearchField.Group>
              <SearchField.SearchIcon />
              <SearchField.Input placeholder="搜索消息内容" autoFocus />
              <SearchField.ClearButton />
            </SearchField.Group>
          </SearchField>
          <div
            className={`flex h-9 shrink-0 items-center overflow-hidden rounded-full ${
              selectedSenderUins.length > 0 ? 'bg-accent-soft text-accent-soft-foreground' : ''
            }`}
          >
            <Popover isOpen={senderPopoverOpen} onOpenChange={handleSenderPopoverOpenChange}>
              <Button
                variant={selectedSenderUins.length > 0 ? 'ghost' : 'secondary'}
                size="sm"
                isDisabled={jumping}
                aria-label={selectedSenderUins.length > 0 ? `筛选发言人：${senderFilterLabel}` : '按发言人筛选'}
                className={`h-9 shrink-0 gap-1.5 text-xs ${
                  selectedSenderUins.length > 0
                    ? 'rounded-none pr-2 pl-2.5 text-accent-soft-foreground hover:bg-accent-soft-hover'
                    : 'px-2.5'
                }`}
              >
                <User className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="max-w-20 truncate tabular-nums">{senderFilterLabel}</span>
              </Button>
              <Popover.Content placement="bottom end" offset={6} className="app-no-drag w-72">
                <Popover.Dialog aria-label="按发言人筛选" className="flex flex-col overflow-hidden p-0 text-sm">
                  <div className="shrink-0 border-separator border-b p-2.5">
                    <SearchField
                      variant="secondary"
                      aria-label="搜索发言人"
                      value={senderQuery}
                      onChange={setSenderQuery}
                    >
                      <SearchField.Group>
                        <SearchField.SearchIcon />
                        <SearchField.Input placeholder="搜索发言人或 QQ 号" autoFocus />
                        <SearchField.ClearButton />
                      </SearchField.Group>
                    </SearchField>
                  </div>
                  {sendersQuery.isPending ? (
                    <div className="flex h-56 items-center justify-center">
                      <Spinner />
                    </div>
                  ) : sendersQuery.isError ? (
                    <div className="flex h-44 flex-col items-center justify-center gap-2.5 px-4 text-center">
                      <p className="text-danger text-xs">{errorMessage(sendersQuery.error)}</p>
                      <Button
                        size="sm"
                        variant="secondary"
                        onPress={() => void sendersQuery.refetch()}
                        isPending={sendersQuery.isFetching}
                      >
                        重试
                      </Button>
                    </div>
                  ) : filteredSenders.length === 0 ? (
                    <div className="flex h-40 items-center justify-center px-4 text-center text-muted text-xs">
                      {trimmedSenderQuery ? '没有匹配的发言人' : '暂无本地聊天记录'}
                    </div>
                  ) : (
                    <div
                      style={{ height: Math.min(256, Math.max(48, filteredSenders.length * 40 + 12)) }}
                      className="w-full shrink-0"
                    >
                      <VList data={filteredSenders} role="listbox" aria-multiselectable="true" className="py-1.5">
                        {(sender) => {
                          const checked = selectedSenderSet.has(sender.uin);
                          const avatarPeer: Peer =
                            peer.scene === 'dataline' && !sender.isSelf ? peer : { scene: 'friend', uin: sender.uin };
                          return (
                            <div key={sender.uin} className="px-1.5 pb-0.5">
                              <button
                                type="button"
                                role="option"
                                aria-selected={checked}
                                onClick={() => toggleSender(sender.uin)}
                                className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
                              >
                                <PeerAvatar peer={avatarPeer} name={sender.name} size="xs" />
                                <span className="flex min-w-0 flex-1 items-center gap-1">
                                  {isRobotUin(sender.uin) && <RobotIcon />}
                                  <span className="min-w-0 truncate font-medium text-foreground text-xs">
                                    {sender.name}
                                  </span>
                                  {sender.isSelf && <span className="shrink-0 text-[11px] text-muted">我</span>}
                                </span>
                                <span
                                  aria-hidden="true"
                                  className={`flex size-4 shrink-0 items-center justify-center rounded-full transition-colors ${
                                    checked ? 'bg-accent text-accent-foreground' : 'border border-separator'
                                  }`}
                                >
                                  {checked && <Check className="size-2.5" strokeWidth={2.5} />}
                                </span>
                              </button>
                            </div>
                          );
                        }}
                      </VList>
                    </div>
                  )}
                  {selectedSenderUins.length > 0 && (
                    <div className="flex shrink-0 items-center justify-between border-separator border-t px-3 py-2 text-xs">
                      <span className="text-muted tabular-nums">已选 {selectedSenderUins.length} 人</span>
                      <Button size="sm" variant="ghost" onPress={clearSelectedSenders} className="h-7 px-2.5 text-xs">
                        清除
                      </Button>
                    </div>
                  )}
                </Popover.Dialog>
              </Popover.Content>
            </Popover>
            {selectedSenderUins.length > 0 && (
              <button
                type="button"
                disabled={jumping}
                aria-label="清除发言人筛选"
                onClick={clearSelectedSenders}
                className="flex h-9 cursor-pointer items-center border-accent-soft-foreground/15 border-l px-2 text-accent-soft-foreground outline-none transition-colors hover:bg-accent-soft-hover focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-60"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
          <div
            className={`flex h-9 shrink-0 items-center overflow-hidden rounded-full ${
              selectedDate ? 'bg-accent-soft text-accent-soft-foreground' : ''
            }`}
          >
            <Popover isOpen={datePopoverOpen} onOpenChange={handleDatePopoverOpenChange}>
              <Button
                variant={selectedDate ? 'ghost' : 'secondary'}
                size="sm"
                isDisabled={jumping}
                aria-label={selectedDate ? `筛选日期 ${selectedDate.toString()}` : '按日期筛选'}
                className={`h-9 shrink-0 gap-1.5 text-xs tabular-nums ${
                  selectedDate
                    ? 'rounded-none pr-2 pl-2.5 text-accent-soft-foreground hover:bg-accent-soft-hover'
                    : 'px-2.5'
                }`}
              >
                <CalendarDays className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{selectedDate ? formatSelectedDate(selectedDate, initialDate.year) : '日期'}</span>
              </Button>
              <Popover.Content placement="bottom end" offset={6} className="app-no-drag w-auto">
                <Popover.Dialog aria-label="按日期筛选" className="p-3 text-sm">
                  {activeDatesQuery.isPending ? (
                    <div className="flex h-60 w-63 items-center justify-center">
                      <Spinner />
                    </div>
                  ) : activeDatesQuery.isError ? (
                    <div className="flex h-44 w-63 flex-col items-center justify-center gap-2.5 px-4 text-center">
                      <p className="text-danger text-xs">{errorMessage(activeDatesQuery.error)}</p>
                      <Button
                        size="sm"
                        variant="secondary"
                        onPress={() => void activeDatesQuery.refetch()}
                        isPending={activeDatesQuery.isFetching}
                      >
                        重试
                      </Button>
                    </div>
                  ) : activeDatesQuery.data.minTime === null ? (
                    <div className="flex h-40 w-63 items-center justify-center text-muted text-xs">
                      {selectedSenderUins.length > 0
                        ? messageType === 'all'
                          ? '所选发言人暂无本地聊天记录'
                          : `所选发言人暂无${searchTypeLabels[messageType]}记录`
                        : messageType === 'all'
                          ? '暂无本地聊天记录'
                          : `暂无${searchTypeLabels[messageType]}记录`}
                    </div>
                  ) : (
                    <>
                      <I18nProvider locale="zh-CN">
                        <Calendar
                          aria-label="选择筛选日期"
                          focusedValue={focusedDate}
                          onFocusChange={(next) => {
                            userNavigatedCalendarRef.current = true;
                            setFocusedDate(toCalendarDate(next));
                          }}
                          value={selectedDate}
                          onChange={handleSelectDate}
                          minValue={minCalendarDate}
                          maxValue={maxCalendarDate}
                          isDisabled={jumping}
                          isDateUnavailable={(date) => !activeDateSet.has(date.toString())}
                        >
                          <Calendar.Header>
                            <Calendar.YearPickerTrigger>
                              <Calendar.YearPickerTriggerHeading />
                              <Calendar.YearPickerTriggerIndicator />
                            </Calendar.YearPickerTrigger>
                            <Calendar.NavButton slot="previous" />
                            <Calendar.NavButton slot="next" />
                          </Calendar.Header>
                          <Calendar.Grid>
                            <Calendar.GridHeader>
                              {(day) => <Calendar.HeaderCell>{day}</Calendar.HeaderCell>}
                            </Calendar.GridHeader>
                            <Calendar.GridBody>{(date) => <Calendar.Cell date={date} />}</Calendar.GridBody>
                          </Calendar.Grid>
                          <Calendar.YearPickerGrid>
                            <Calendar.YearPickerGridBody>
                              {({ year }) => <Calendar.YearPickerCell year={year} />}
                            </Calendar.YearPickerGridBody>
                          </Calendar.YearPickerGrid>
                        </Calendar>
                      </I18nProvider>
                      {selectedDate && (
                        <div className="mt-2 flex justify-end border-separator border-t pt-2">
                          <Button size="sm" variant="ghost" onPress={clearSelectedDate} className="h-7 px-2.5 text-xs">
                            清除日期
                          </Button>
                        </div>
                      )}
                    </>
                  )}
                </Popover.Dialog>
              </Popover.Content>
            </Popover>
            {selectedDate && (
              <button
                type="button"
                disabled={jumping}
                aria-label="清除日期筛选"
                onClick={clearSelectedDate}
                className="flex h-9 cursor-pointer items-center border-accent-soft-foreground/15 border-l px-2 text-accent-soft-foreground outline-none transition-colors hover:bg-accent-soft-hover focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-60"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        <Tabs
          selectedKey={messageType}
          onSelectionChange={(key) => {
            setMessageType(key as SearchMessageType);
            userNavigatedCalendarRef.current = false;
            listRef.current?.scrollTo(0);
          }}
          className="w-full gap-0"
        >
          <Tabs.ListContainer className="max-w-full overflow-x-auto">
            <Tabs.List aria-label="消息类型筛选">
              {searchMessageTypes.map((type) => (
                <Tabs.Tab key={type} id={type} className="h-7 w-auto shrink-0 whitespace-nowrap px-2.5 text-xs">
                  {searchTypeLabels[type]}
                  <Tabs.Indicator />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
        {isIndexing && (
          <div className="flex items-center gap-1.5 px-1 text-muted text-xs tabular-nums">
            <Spinner size="sm" className="size-3 shrink-0" />
            <span>
              {remainingCount > 0 ? `正在建立索引，剩余 ${remainingCount.toLocaleString('zh-CN')} 条` : '正在建立索引…'}
            </span>
          </div>
        )}
      </div>
      {body}
      {items.length > 0 && (
        <footer className="flex shrink-0 items-center justify-between border-separator border-t bg-surface/50 px-4 py-2 text-muted text-xs tabular-nums">
          <span>{search.hasNextPage ? `已加载 ${items.length} 条` : `共 ${items.length} 条`}</span>
          {search.isFetching && !search.isFetchingNextPage && <Spinner size="sm" className="size-3" />}
        </footer>
      )}
    </>
  );
}

/** Modal full-text message search dialog scoped to the active conversation, leaving side panels undisturbed. */
export default function ChatSearchDialog({ peer, isOpen, onClose, onJumpToMessage }: Props) {
  const [jumping, setJumping] = useState(false);
  const jumpingRef = useRef(false);
  const mountedRef = useRef(true);
  const jumpSessionRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      jumpSessionRef.current += 1;
      jumpingRef.current = false;
      setJumping(false);
    }
  }, [isOpen]);

  const handleJump = useCallback(
    async (seq: number) => {
      if (jumpingRef.current) return false;
      const session = jumpSessionRef.current;
      jumpingRef.current = true;
      setJumping(true);
      try {
        const jumped = await onJumpToMessage(seq);
        if (jumped && mountedRef.current && jumpSessionRef.current === session) onClose();
        return jumped;
      } finally {
        if (jumpSessionRef.current === session) {
          jumpingRef.current = false;
          if (mountedRef.current) setJumping(false);
        }
      }
    },
    [onClose, onJumpToMessage],
  );

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      isDismissable
      className={`app-no-drag ${jumping ? 'cursor-wait **:cursor-wait!' : ''}`}
    >
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog className="h-[min(80vh,580px)] overflow-hidden rounded-2xl bg-background p-0">
          {isOpen && <ChatSearchContent peer={peer} jumping={jumping} onClose={onClose} onJumpToMessage={handleJump} />}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
