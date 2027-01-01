import { type GroupAnnouncement, isRobotUin } from '@acidify/cecilia-core/model/contact';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { Button, Chip, Dropdown, Modal, Separator, Spinner, toast } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { Copy, ExternalLink, ImageOff, Link2, Megaphone, Pin, RefreshCw, X } from 'lucide-react';
import { type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { type ChatActions, ChatActionsContext, useChatActions } from '@/components/ChatActions';
import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { useExternalLink } from '@/components/ExternalLinkDialog';
import { type GalleryItem, ImageViewerProvider, useImageViewer } from '@/components/ImageViewer';
import { LinkedText } from '@/components/LinkedText';
import { RobotIcon } from '@/components/MemberBadge';
import PeerAvatar from '@/components/PeerAvatar';
import PersonButton from '@/components/PersonButton';
import { useLinkResolution } from '@/lib/extensions/registry';
import { messageTime } from '@/lib/format';
import { getReducedMotion } from '@/lib/media';
import { displayMemberName, useGroupFriendRemarks } from '@/lib/members';
import { core, errorMessage } from '@/lib/rpc';

/** Announcement lists stay fresh briefly so reopening does not flash a spinner. */
const listStaleTime = 30_000;

export function AnnouncementImage({ id, url }: { id: string; url: string }) {
  const openViewer = useImageViewer();
  const imageRef = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState<string>();
  const [broken, setBroken] = useState<string>();
  const failed = broken === url;
  const ready = loaded === url && !failed;

  useLayoutEffect(() => {
    const element = imageRef.current;
    if (element?.complete && element.naturalWidth > 0) setLoaded(url);
  }, [url]);

  if (failed) {
    return (
      <div className="mt-3 flex h-24 w-48 items-center justify-center gap-1.5 rounded-xl bg-default text-muted text-xs">
        <ImageOff className="size-4 shrink-0 opacity-70" aria-hidden="true" />
        图片加载失败
      </div>
    );
  }

  return (
    <button
      type="button"
      aria-label="查看公告图片"
      onClick={() => openViewer?.({ id, segment: { type: 'url', url, summary: '公告图片' } })}
      className={`mt-3 block max-w-full cursor-zoom-in overflow-hidden rounded-xl border border-separator/60 bg-default outline-none transition hover:opacity-95 focus-visible:ring-2 focus-visible:ring-focus ${
        ready ? '' : 'min-h-32 min-w-44'
      }`}
    >
      <img
        ref={imageRef}
        src={url}
        alt="公告图片"
        draggable={false}
        referrerPolicy="no-referrer"
        onLoad={() => setLoaded(url)}
        onError={() => setBroken(url)}
        className={`block max-h-56 max-w-full object-contain transition-opacity duration-200 ease-out ${ready ? 'opacity-100' : 'opacity-0'}`}
      />
    </button>
  );
}

function selectedTextIn(container: HTMLElement) {
  const selection = window.getSelection();
  if (
    !selection ||
    selection.isCollapsed ||
    selection.rangeCount === 0 ||
    !selection.anchorNode ||
    !selection.focusNode
  ) {
    return '';
  }
  if (!container.contains(selection.anchorNode) || !container.contains(selection.focusNode)) return '';
  return selection.toString();
}

function AnnouncementCard({
  peer,
  announcement,
  imageId,
  sender,
  highlighted = false,
}: {
  peer: Peer;
  announcement: GroupAnnouncement;
  imageId: string;
  sender: string;
  highlighted?: boolean;
}) {
  const openLink = useExternalLink();
  const articleRef = useRef<HTMLElement>(null);
  const [menu, setMenu] = useState<{ at: MenuPosition; text: string; linkHref?: string }>();
  const linkAction = useLinkResolution(menu?.linkHref);

  useEffect(() => {
    if (!highlighted) return;
    articleRef.current?.scrollIntoView({ block: 'center', behavior: getReducedMotion() ? 'instant' : 'smooth' });
  }, [highlighted]);

  const onContextMenu = (event: MouseEvent<HTMLParagraphElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const selected = selectedTextIn(event.currentTarget);
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    const linkHref = link?.getAttribute('href') ?? undefined;
    setMenu({
      at: { x: event.clientX, y: event.clientY },
      text: selected || announcement.content,
      ...(linkHref ? { linkHref } : {}),
    });
  };

  return (
    <article
      ref={articleRef}
      className={`rounded-2xl border bg-surface px-4 py-3.5 transition-shadow ${
        highlighted ? 'border-focus/60 ring-2 ring-focus/30' : 'border-separator'
      }`}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {announcement.senderUin > 0 && (
          <PersonButton
            chat={peer}
            uin={announcement.senderUin}
            name={sender}
            placement="right top"
            className="flex shrink-0 rounded-full"
          >
            <PeerAvatar peer={{ scene: 'friend', uin: announcement.senderUin }} name={sender} size="sm" />
          </PersonButton>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-w-0 items-center gap-1.5">
            {sender &&
              (announcement.senderUin > 0 ? (
                <PersonButton
                  chat={peer}
                  uin={announcement.senderUin}
                  name={sender}
                  title={sender}
                  placement="bottom"
                  className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-sm font-medium text-foreground text-sm leading-5 transition-colors hover:text-accent"
                >
                  {isRobotUin(announcement.senderUin) && <RobotIcon />}
                  <span className="truncate">{sender}</span>
                </PersonButton>
              ) : (
                <span className="flex min-w-0 items-center gap-1">
                  <span className="truncate font-medium text-sm leading-5" title={sender}>
                    {sender}
                  </span>
                </span>
              ))}
            {announcement.isPinned && (
              <Chip size="sm" variant="soft" color="accent" className="shrink-0 gap-0.5 px-1.5 text-[11px]">
                <Pin className="size-3" aria-hidden="true" />
                置顶
              </Chip>
            )}
          </div>
          {announcement.time > 0 && (
            <time
              dateTime={new Date(announcement.time * 1000).toISOString()}
              className="text-muted text-xs leading-4 tabular-nums"
            >
              {messageTime(announcement.time)}
            </time>
          )}
        </div>
      </div>
      {announcement.content && (
        <>
          <p
            onContextMenu={onContextMenu}
            className="selectable mt-2.5 whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed"
          >
            <LinkedText text={announcement.content} />
          </p>
          <ContextMenu at={menu?.at} onClose={() => setMenu(undefined)}>
            <Dropdown.Menu
              aria-label="公告操作"
              autoFocus="first"
              className="gap-0.5"
              onAction={(key) => {
                const text = menu?.text ?? '';
                const linkHref = menu?.linkHref;
                setMenu(undefined);
                if (key === 'open-link' && linkHref) openLink?.(linkHref);
                if (key === 'copy-link' && linkHref) {
                  navigator.clipboard.writeText(linkHref).catch(() => toast.danger('复制失败'));
                }
                if (key === 'copy' && text) {
                  navigator.clipboard.writeText(text).catch(() => toast.danger('复制失败'));
                }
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
            </Dropdown.Menu>
          </ContextMenu>
        </>
      )}
      {announcement.imageUrl && <AnnouncementImage id={imageId} url={announcement.imageUrl} />}
    </article>
  );
}

function GroupAnnouncementsContent({
  group,
  highlightId,
  onClose,
}: {
  group: number;
  highlightId?: string;
  onClose: () => void;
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
  const announcements = useQuery(core.contacts.announcements.queryOptions({ group }, { staleTime: listStaleTime }));
  const members = useQuery(core.contacts.members.queryOptions({ group }));
  const friendRemarks = useGroupFriendRemarks();

  const memberNames = useMemo(
    () => new Map((members.data ?? []).map((member) => [member.uin, displayMemberName(member, friendRemarks)])),
    [members.data, friendRemarks],
  );
  const nameOf = (uin: number) => (uin > 0 ? (memberNames.get(uin) ?? String(uin)) : '');

  const items = announcements.data ?? [];
  const pictures = useMemo<GalleryItem[]>(
    () =>
      items.flatMap((item, index) =>
        item.imageUrl
          ? [
              {
                id: item.id || `announcement:${index}`,
                segment: { type: 'url', url: item.imageUrl, summary: '公告图片' },
              },
            ]
          : [],
      ),
    [items],
  );

  let body: ReactNode;
  if (announcements.isPending) {
    body = (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  } else if (announcements.isError) {
    body = (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-danger text-sm">{errorMessage(announcements.error)}</p>
        <Button
          variant="secondary"
          size="sm"
          onPress={() => void announcements.refetch()}
          isPending={announcements.isFetching}
        >
          重试
        </Button>
      </div>
    );
  } else if (items.length === 0) {
    body = (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-muted">
        <Megaphone className="size-8 opacity-40" />
        <p className="text-sm">暂无群公告</p>
      </div>
    );
  } else {
    body = (
      <ImageViewerProvider items={pictures}>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <div className="flex flex-col gap-3">
            {items.map((item, index) => {
              const key = item.id || `announcement:${index}`;
              return (
                <AnnouncementCard
                  key={key}
                  peer={peer}
                  announcement={item}
                  imageId={key}
                  sender={nameOf(item.senderUin)}
                  highlighted={Boolean(highlightId && item.id === highlightId)}
                />
              );
            })}
          </div>
        </div>
      </ImageViewerProvider>
    );
  }

  return (
    <ChatActionsContext value={dialogActions}>
      <header className="grid h-12 shrink-0 grid-cols-[4.5rem_1fr_4.5rem] items-center gap-2 border-separator border-b bg-surface px-3.5">
        <div />
        <Modal.Heading className="truncate text-center font-medium text-foreground text-sm">群公告</Modal.Heading>
        <div className="flex items-center justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label="刷新"
            isDisabled={announcements.isFetching}
            onPress={() => void announcements.refetch()}
          >
            <RefreshCw
              className={`size-4 ${announcements.isFetching && !announcements.isPending ? 'animate-spin' : ''}`}
            />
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
  highlightId?: string;
  isOpen: boolean;
  onClose: () => void;
}

/** Modal viewer for a group's published announcements, with pinned items first and zoomable attachment images. */
export default function GroupAnnouncementsDialog({ group, highlightId, isOpen, onClose }: Props) {
  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog className="h-[min(80vh,600px)] overflow-hidden rounded-2xl bg-background p-0">
          {isOpen && <GroupAnnouncementsContent group={group} highlightId={highlightId} onClose={onClose} />}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
