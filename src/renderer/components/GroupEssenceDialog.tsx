import { isRobotUin } from '@acidify/cecilia-core/model/contact';
import type { EssenceSegment, GroupEssenceMessage } from '@acidify/cecilia-core/model/essence';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { Button, Dropdown, Modal, Separator, Spinner, toast } from '@heroui/react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Copy, ExternalLink, ImageOff, Link2, LocateFixed, Play, RefreshCw, Sparkles, Video, X } from 'lucide-react';
import {
  Fragment,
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
import { FaceView } from '@/components/FaceView';
import {
  type GalleryBoundaryLoader,
  type GalleryItem,
  ImageViewerProvider,
  useImageViewer,
} from '@/components/ImageViewer';
import { LinkedText } from '@/components/LinkedText';
import { RobotIcon } from '@/components/MemberBadge';
import PeerAvatar from '@/components/PeerAvatar';
import PersonButton from '@/components/PersonButton';
import { type ClipboardPart, copyParts, selectedPartsIn } from '@/lib/clipboard';
import { useDisplayTextTransform, useLinkResolution } from '@/lib/extensions/registry';
import { messageTime } from '@/lib/format';
import { displayMemberName, useGroupFriendRemarks } from '@/lib/members';
import { core, errorMessage } from '@/lib/rpc';

/** Pages stay fresh briefly so reopening does not flash a spinner. */
const listStaleTime = 30_000;
/** Number of essence messages requested per page. */
const pageSize = 20;
/** Start loading the next page when the bottom is within this many pixels. */
const loadThreshold = 320;
const operatorPersonClass =
  'mx-0.5 min-w-0 max-w-44 truncate rounded-sm font-medium text-foreground/75 no-underline transition-colors hover:text-foreground';

type InlineSegment = Extract<EssenceSegment, { type: 'text' | 'face' }>;
type MediaSegment = Extract<EssenceSegment, { type: 'image' | 'video' }>;

type ContentBlock =
  | { kind: 'inline'; key: string; segments: InlineSegment[] }
  | { kind: 'media'; key: string; items: { segment: MediaSegment; index: number }[] };

function isMedia(segment: EssenceSegment): segment is MediaSegment {
  return segment.type === 'image' || segment.type === 'video';
}

/**
 * Groups contiguous text/face runs into paragraphs and consecutive images/videos into media strips, trimming single
 * line breaks that only separated text from a block media item.
 */
function toContentBlocks(segments: readonly EssenceSegment[]) {
  const blocks: ContentBlock[] = [];
  let inlineRun: InlineSegment[] = [];
  let inlineStart = 0;
  let mediaRun: { segment: MediaSegment; index: number }[] = [];
  let mediaStart = 0;

  const flushInline = (followedByMedia: boolean) => {
    if (inlineRun.length === 0) return;
    const precededByMedia = blocks.at(-1)?.kind === 'media';
    const trimmed = inlineRun.map((segment, idx) => {
      if (segment.type !== 'text') return segment;
      let { text } = segment;
      if (precededByMedia && idx === 0) text = text.replace(/^\r?\n/, '');
      if (followedByMedia && idx === inlineRun.length - 1) text = text.replace(/\r?\n$/, '');
      return { ...segment, text };
    });
    const hasContent = trimmed.some((segment) => segment.type === 'face' || segment.text.length > 0);
    if (hasContent) {
      blocks.push({ kind: 'inline', key: `inline:${inlineStart}`, segments: trimmed });
    }
    inlineRun = [];
  };

  const flushMedia = () => {
    if (mediaRun.length === 0) return;
    blocks.push({ kind: 'media', key: `media:${mediaStart}`, items: mediaRun });
    mediaRun = [];
  };

  for (const [index, segment] of segments.entries()) {
    if (isMedia(segment)) {
      flushInline(true);
      if (mediaRun.length === 0) mediaStart = index;
      mediaRun.push({ segment, index });
    } else {
      flushMedia();
      if (inlineRun.length === 0) inlineStart = index;
      const previous = inlineRun.at(-1);
      if (segment.type === 'text' && previous?.type === 'text') {
        previous.text += segment.text;
      } else {
        inlineRun.push(segment.type === 'text' ? { type: 'text', text: segment.text } : segment);
      }
    }
  }
  flushInline(false);
  flushMedia();
  return blocks;
}

function essenceClipboardParts(segments: readonly EssenceSegment[]) {
  const parts: ClipboardPart[] = [];
  const pushText = (text: string) => {
    if (!text) return;
    const last = parts.at(-1);
    if (last?.type === 'text') last.text += text;
    else parts.push({ type: 'text', text });
  };
  for (const segment of segments) {
    switch (segment.type) {
      case 'text':
        pushText(segment.text);
        break;
      case 'face':
        parts.push({ type: 'face', faceId: segment.faceId, summary: segment.summary });
        break;
      case 'image':
        parts.push({
          type: 'image',
          ...(segment.url ? { src: segment.url } : {}),
          summary: '[图片]',
          subType: 'normal',
        });
        break;
      case 'video':
        pushText('[视频]');
        break;
    }
  }
  return parts;
}

const essenceMessageKey = (message: GroupEssenceMessage, index: number) =>
  message.seq > 0 ? `essence:${message.seq}` : `essence:idx:${index}`;
const essenceImageId = (messageKey: string, segmentIndex: number) => `${messageKey}:${segmentIndex}`;

function EssenceImage({ id, url, grouped }: { id: string; url: string; grouped: boolean }) {
  const openViewer = useImageViewer();
  const imageRef = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState<string>();
  const [broken, setBroken] = useState<string>();
  const failed = !url || broken === url;
  const ready = !failed && loaded === url;

  useLayoutEffect(() => {
    const element = imageRef.current;
    if (url && element?.complete && element.naturalWidth > 0) setLoaded(url);
  }, [url]);

  if (failed) {
    return (
      <div className="flex h-24 w-44 items-center justify-center gap-1.5 rounded-xl bg-default text-muted text-xs">
        <ImageOff className="size-4 shrink-0 opacity-70" aria-hidden="true" />
        图片加载失败
      </div>
    );
  }

  return (
    <button
      type="button"
      aria-label="查看精华图片"
      onClick={() => openViewer?.({ id, segment: { type: 'url', url, summary: '[图片]' } })}
      className={`block max-w-full cursor-zoom-in overflow-hidden rounded-xl border border-separator/60 bg-default outline-none transition hover:opacity-95 focus-visible:ring-2 focus-visible:ring-focus ${
        ready ? '' : 'min-h-28 min-w-40'
      }`}
    >
      <img
        ref={imageRef}
        src={url}
        alt="精华图片"
        draggable={false}
        onLoad={() => setLoaded(url)}
        onError={() => setBroken(url)}
        className={`block max-w-full object-contain ${grouped ? 'max-h-44' : 'max-h-56'} ${ready ? '' : 'opacity-0'}`}
      />
    </button>
  );
}

function EssenceVideoThumbnail({ url, grouped }: { url: string; grouped: boolean }) {
  const imageRef = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState<string>();
  const [broken, setBroken] = useState<string>();
  const failed = !url || broken === url;
  const ready = !failed && loaded === url;

  useLayoutEffect(() => {
    const element = imageRef.current;
    if (url && element?.complete && element.naturalWidth > 0) setLoaded(url);
  }, [url]);

  if (failed) {
    return (
      <button
        type="button"
        onClick={() => toast('暂不支持播放视频')}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-separator/60 bg-default px-3 py-2 text-muted text-xs outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
      >
        <Video className="size-4 shrink-0 opacity-75" aria-hidden="true" />
        视频
      </button>
    );
  }

  return (
    <button
      type="button"
      aria-label="视频"
      onClick={() => toast('暂不支持播放视频')}
      className={`group relative inline-block max-w-full cursor-pointer overflow-hidden rounded-xl border border-separator/60 bg-default outline-none focus-visible:ring-2 focus-visible:ring-focus ${
        ready ? '' : 'min-h-28 min-w-40'
      }`}
    >
      <img
        ref={imageRef}
        src={url}
        alt="视频封面"
        draggable={false}
        onLoad={() => setLoaded(url)}
        onError={() => setBroken(url)}
        className={`block max-w-full object-contain ${grouped ? 'max-h-44' : 'max-h-56'} ${ready ? '' : 'opacity-0'}`}
      />
      {ready && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-viewer/15 transition-colors group-hover:bg-viewer/25"
        />
      )}
      <span aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <span className="flex size-12 items-center justify-center rounded-full bg-viewer/65 text-viewer-foreground shadow-sm backdrop-blur-xs transition-transform duration-150 group-hover:scale-105 group-active:scale-95">
          <Play className="size-6 translate-x-0.5 fill-current" />
        </span>
      </span>
    </button>
  );
}

function EssenceCard({
  peer,
  message,
  messageKey,
  sender,
  operator,
  jumping,
  onJump,
}: {
  peer: Peer;
  message: GroupEssenceMessage;
  messageKey: string;
  sender: string;
  operator: string;
  jumping: boolean;
  onJump?: () => void;
}) {
  const openLink = useExternalLink();
  const transformText = useDisplayTextTransform();
  const [menu, setMenu] = useState<{ at: MenuPosition; parts: ClipboardPart[]; linkHref?: string }>();
  const linkAction = useLinkResolution(menu?.linkHref);
  const blocks = useMemo(() => toContentBlocks(message.segments), [message.segments]);

  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const selected = selectedPartsIn(event.currentTarget);
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    const linkHref = link?.getAttribute('href') ?? undefined;
    const parts = selected.length > 0 ? selected : essenceClipboardParts(message.segments);
    setMenu({
      at: { x: event.clientX, y: event.clientY },
      parts,
      ...(linkHref ? { linkHref } : {}),
    });
  };

  return (
    <article className="group/card rounded-2xl border border-separator bg-surface px-4 py-3.5">
      <div className="flex min-w-0 items-center gap-2.5">
        {message.senderUin > 0 && (
          <PersonButton
            chat={peer}
            uin={message.senderUin}
            name={sender}
            placement="right top"
            className="flex shrink-0 rounded-full"
          >
            <PeerAvatar peer={{ scene: 'friend', uin: message.senderUin }} name={sender} size="sm" />
          </PersonButton>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          {sender &&
            (message.senderUin > 0 ? (
              <div className="flex min-w-0 items-center">
                <PersonButton
                  chat={peer}
                  uin={message.senderUin}
                  name={sender}
                  title={sender}
                  placement="bottom"
                  className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-sm font-medium text-foreground text-sm leading-5 transition-colors hover:text-accent"
                >
                  {isRobotUin(message.senderUin) && <RobotIcon />}
                  <span className="truncate">{sender}</span>
                </PersonButton>
              </div>
            ) : (
              <span className="flex min-w-0 items-center gap-1">
                <span className="truncate font-medium text-sm leading-5" title={sender}>
                  {sender}
                </span>
              </span>
            ))}
          {message.messageTime > 0 && (
            <time
              dateTime={new Date(message.messageTime * 1000).toISOString()}
              className="text-muted text-xs leading-4 tabular-nums"
            >
              {messageTime(message.messageTime)}
            </time>
          )}
        </div>
        {onJump && (
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            isDisabled={jumping}
            aria-label="跳转到原消息"
            onPress={onJump}
            className="shrink-0 text-muted opacity-40 transition-opacity hover:bg-default-hover hover:text-foreground focus-visible:opacity-100 group-hover/card:opacity-100"
          >
            <LocateFixed className="size-3.5" aria-hidden="true" />
          </Button>
        )}
      </div>

      {blocks.length > 0 && (
        <>
          <div onContextMenu={onContextMenu} className="mt-2.5 flex flex-col gap-2">
            {blocks.map((block) =>
              block.kind === 'inline' ? (
                <p key={block.key} className="selectable whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed">
                  {block.segments.map((segment, idx) =>
                    segment.type === 'text' ? (
                      // biome-ignore lint/suspicious/noArrayIndexKey: segments do not reorder within a message
                      <Fragment key={idx}>
                        <LinkedText text={segment.text} transformText={transformText} />
                      </Fragment>
                    ) : (
                      <FaceView
                        // biome-ignore lint/suspicious/noArrayIndexKey: segments do not reorder within a message
                        key={idx}
                        faceId={segment.faceId}
                        summary={segment.summary}
                        size="md"
                      />
                    ),
                  )}
                </p>
              ) : (
                <div key={block.key} className="flex flex-wrap items-start gap-2">
                  {block.items.map(({ segment, index }) =>
                    segment.type === 'image' ? (
                      <EssenceImage
                        key={essenceImageId(messageKey, index)}
                        id={essenceImageId(messageKey, index)}
                        url={segment.url}
                        grouped={block.items.length > 1}
                      />
                    ) : (
                      <EssenceVideoThumbnail
                        key={`${messageKey}:video:${index}`}
                        url={segment.thumbnailUrl}
                        grouped={block.items.length > 1}
                      />
                    ),
                  )}
                </div>
              ),
            )}
          </div>
          <ContextMenu at={menu?.at} onClose={() => setMenu(undefined)}>
            <Dropdown.Menu
              aria-label="精华消息操作"
              autoFocus="first"
              className="gap-0.5"
              disabledKeys={[...(menu?.parts.length ? [] : ['copy']), ...(jumping ? ['jump'] : [])]}
              onAction={(key) => {
                const parts = menu?.parts ?? [];
                const linkHref = menu?.linkHref;
                setMenu(undefined);
                if (key === 'open-link' && linkHref) openLink?.(linkHref);
                if (key === 'copy-link' && linkHref) {
                  navigator.clipboard.writeText(linkHref).catch(() => toast.danger('复制失败'));
                }
                if (key === 'copy' && parts.length > 0) {
                  copyParts(parts).catch(() => toast.danger('复制失败'));
                }
                if (key === 'jump') onJump?.();
              }}
            >
              {menu?.linkHref &&
                (linkAction?.kind === 'handle' ? (
                  <ContextMenuItem
                    id="open-link"
                    icon={linkAction.icon ?? <ExternalLink className="size-3.5" />}
                    label={linkAction.label}
                  />
                ) : (
                  linkAction?.kind !== 'block' && (
                    <ContextMenuItem id="open-link" icon={<ExternalLink className="size-3.5" />} label="打开链接" />
                  )
                ))}
              {menu?.linkHref && (
                <ContextMenuItem id="copy-link" icon={<Link2 className="size-3.5" />} label="复制链接" />
              )}
              {menu?.linkHref && <Separator />}
              <ContextMenuItem id="copy" icon={<Copy className="size-3.5" />} label="复制" />
              {onJump && <ContextMenuItem id="jump" icon={<LocateFixed className="size-3.5" />} label="跳转到原消息" />}
            </Dropdown.Menu>
          </ContextMenu>
        </>
      )}

      {(operator || message.operationTime > 0) && (
        <footer className="mt-2.5 flex items-center justify-between gap-2 border-separator/60 border-t pt-2 text-muted text-xs">
          <span className="flex min-w-0 items-center gap-1 whitespace-nowrap">
            <Sparkles className="size-3 shrink-0 text-accent" aria-hidden="true" />
            {operator ? (
              <span className="flex min-w-0 items-center">
                <span className="shrink-0">由</span>
                {message.operatorUin > 0 ? (
                  <PersonButton
                    chat={peer}
                    uin={message.operatorUin}
                    name={operator}
                    title={operator}
                    placement="bottom"
                    className={operatorPersonClass}
                  >
                    {operator}
                  </PersonButton>
                ) : (
                  <span className="mx-0.5 min-w-0 truncate font-medium text-foreground/75" title={operator}>
                    {operator}
                  </span>
                )}
                <span className="shrink-0">设置</span>
              </span>
            ) : (
              <span className="truncate">已设为精华</span>
            )}
          </span>
          {message.operationTime > 0 && (
            <time dateTime={new Date(message.operationTime * 1000).toISOString()} className="shrink-0 tabular-nums">
              {messageTime(message.operationTime)}
            </time>
          )}
        </footer>
      )}
    </article>
  );
}

function GroupEssenceContent({
  group,
  jumping,
  onClose,
  onJumpToMessage,
}: {
  group: number;
  jumping: boolean;
  onClose: () => void;
  onJumpToMessage?: (seq: number) => Promise<boolean>;
}) {
  const peer = useMemo<Peer>(() => ({ scene: 'group', uin: group }), [group]);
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
  const scrollerRef = useRef<HTMLDivElement>(null);

  const essence = useInfiniteQuery(
    core.messages.essence.infiniteQueryOptions(
      { group, pageSize },
      {
        staleTime: listStaleTime,
        getNextPageParam: (page) => page.nextCursor,
      },
    ),
  );
  const members = useQuery(core.contacts.members.queryOptions({ group }));
  const friendRemarks = useGroupFriendRemarks();

  const memberNames = useMemo(
    () => new Map((members.data ?? []).map((member) => [member.uin, displayMemberName(member, friendRemarks)])),
    [members.data, friendRemarks],
  );
  const nameOf = (uin: number, fallback: string) =>
    uin > 0 ? (memberNames.get(uin) ?? (fallback || String(uin))) : fallback;

  const items = useMemo(() => {
    const pages = essence.data?.pages ?? [];
    const seen = new Set<number>();
    const result: GroupEssenceMessage[] = [];
    for (const page of pages) {
      for (const message of page.messages) {
        if (message.seq > 0) {
          if (seen.has(message.seq)) continue;
          seen.add(message.seq);
        }
        result.push(message);
      }
    }
    return result;
  }, [essence.data]);

  const pictures = useMemo<GalleryItem[]>(
    () =>
      items.flatMap((message, messageIndex) => {
        const key = essenceMessageKey(message, messageIndex);
        return message.segments.flatMap((segment, segmentIndex) =>
          segment.type === 'image' && segment.url
            ? [
                {
                  id: essenceImageId(key, segmentIndex),
                  segment: { type: 'url', url: segment.url, summary: '[图片]' },
                  messageKey: message.seq > 0 ? message.seq : undefined,
                },
              ]
            : [],
        );
      }),
    [items],
  );
  const resolveJumpToMessage = useCallback(
    (item: GalleryItem) => {
      if (!onJumpToMessage || typeof item.messageKey !== 'number') return undefined;
      const seq = item.messageKey;
      return () => onJumpToMessage(seq);
    },
    [onJumpToMessage],
  );

  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = essence;
  const loadMorePictures = useMemo<GalleryBoundaryLoader>(
    () => ({
      hasMore: hasNextPage,
      isLoading: isFetchingNextPage,
      load: async () => {
        const result = await fetchNextPage();
        if (result.isError) throw result.error;
      },
    }),
    [fetchNextPage, hasNextPage, isFetchingNextPage],
  );
  const maybeLoadMore = useCallback(() => {
    const element = scrollerRef.current;
    if (!element || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight <= loadThreshold) {
      void fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  // Also load the next page if the current items do not yet fill the viewport past the threshold.
  useEffect(() => {
    if (items.length > 0) maybeLoadMore();
  }, [items.length, maybeLoadMore]);

  const loadedPages = essence.data?.pages.length ?? 0;
  const refreshing = essence.isFetching && !essence.isPending && !isFetchingNextPage;

  let body: ReactNode;
  if (essence.isPending) {
    body = (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  } else if (essence.isError && items.length === 0) {
    body = (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-danger text-sm">{errorMessage(essence.error)}</p>
        <Button variant="secondary" size="sm" onPress={() => void essence.refetch()} isPending={essence.isFetching}>
          重试
        </Button>
      </div>
    );
  } else if (items.length === 0) {
    body = (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-muted">
        <Sparkles className="size-8 opacity-40" />
        <p className="text-sm">暂无群精华</p>
      </div>
    );
  } else {
    body = (
      <ImageViewerProvider items={pictures} loadNext={loadMorePictures} resolveJumpToMessage={resolveJumpToMessage}>
        <div ref={scrollerRef} onScroll={maybeLoadMore} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <div className="flex flex-col gap-3">
            {items.map((message, index) => {
              const key = essenceMessageKey(message, index);
              return (
                <EssenceCard
                  key={key}
                  peer={peer}
                  message={message}
                  messageKey={key}
                  sender={nameOf(message.senderUin, message.senderName)}
                  operator={nameOf(message.operatorUin, message.operatorName)}
                  jumping={jumping}
                  onJump={onJumpToMessage && message.seq > 0 ? () => void onJumpToMessage(message.seq) : undefined}
                />
              );
            })}
          </div>
          {isFetchingNextPage ? (
            <div className="flex justify-center py-4">
              <Spinner size="sm" />
            </div>
          ) : isFetchNextPageError ? (
            <div className="flex flex-col items-center gap-2 py-4 text-center">
              <p className="text-danger text-xs">{errorMessage(essence.error)}</p>
              <Button variant="secondary" size="sm" onPress={() => void fetchNextPage()}>
                重试
              </Button>
            </div>
          ) : (
            !hasNextPage &&
            loadedPages > 1 && <p className="pt-4 pb-1 text-center text-muted text-xs">已显示全部群精华</p>
          )}
        </div>
      </ImageViewerProvider>
    );
  }

  return (
    <ChatActionsContext value={dialogActions}>
      <header className="grid h-12 shrink-0 grid-cols-[4.5rem_1fr_4.5rem] items-center gap-2 border-separator border-b bg-surface px-3.5">
        <div />
        <Modal.Heading className="truncate text-center font-medium text-foreground text-sm">群精华</Modal.Heading>
        <div className="flex items-center justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label="刷新"
            isDisabled={essence.isFetching}
            onPress={() => void essence.refetch()}
          >
            <RefreshCw className={`size-4 ${refreshing ? 'animate-spin' : ''}`} />
          </Button>
          <Button variant="ghost" size="sm" isIconOnly aria-label="关闭" onPress={onClose}>
            <X className="size-4" />
          </Button>
        </div>
      </header>
      {body}
    </ChatActionsContext>
  );
}

interface Props {
  group: number;
  isOpen: boolean;
  onClose: () => void;
  onJumpToMessage?: (seq: number) => Promise<boolean>;
}

/** Modal lazy-paginated viewer for a group's essence messages, with inline faces, links, and zoomable images. */
export default function GroupEssenceDialog({ group, isOpen, onClose, onJumpToMessage }: Props) {
  const [jumping, setJumping] = useState(false);
  const jumpingRef = useRef(false);
  const jumpSessionRef = useRef(0);
  const mountedRef = useRef(true);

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
      if (!onJumpToMessage || jumpingRef.current) return false;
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
        <Modal.Dialog className="h-[min(80vh,600px)] overflow-hidden rounded-2xl bg-background p-0">
          {isOpen && (
            <GroupEssenceContent
              group={group}
              jumping={jumping}
              onClose={onClose}
              onJumpToMessage={onJumpToMessage ? handleJump : undefined}
            />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
