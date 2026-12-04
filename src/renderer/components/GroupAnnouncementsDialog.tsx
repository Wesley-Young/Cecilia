import { Button, Chip, Modal, Spinner } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { ImageOff, Megaphone, Pin, RefreshCw, X } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { type GroupAnnouncement, isRobotUin, memberName } from '#core/model/contact.ts';
import { type GalleryItem, ImageViewerProvider, useImageViewer } from '@/components/ImageViewer';
import { RobotIcon } from '@/components/MemberBadge';
import PeerAvatar from '@/components/PeerAvatar';
import { messageTime } from '@/lib/format';
import { core, errorMessage } from '@/lib/rpc';

/** Announcement lists stay fresh briefly so reopening does not flash a spinner. */
const listStaleTime = 30_000;

function AnnouncementImage({ id, url }: { id: string; url: string }) {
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
        onLoad={() => setLoaded(url)}
        onError={() => setBroken(url)}
        className={`block max-h-56 max-w-full object-contain ${ready ? '' : 'opacity-0'}`}
      />
    </button>
  );
}

function AnnouncementCard({
  announcement,
  imageId,
  sender,
}: {
  announcement: GroupAnnouncement;
  imageId: string;
  sender: string;
}) {
  return (
    <article className="rounded-2xl border border-separator bg-surface px-4 py-3.5">
      <div className="flex min-w-0 items-center gap-2.5">
        {announcement.senderUin > 0 && (
          <PeerAvatar peer={{ scene: 'friend', uin: announcement.senderUin }} name={sender} size="sm" />
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-w-0 items-center gap-1.5">
            {sender && (
              <span className="flex min-w-0 items-center gap-1">
                {isRobotUin(announcement.senderUin) && <RobotIcon />}
                <span className="truncate font-medium text-sm leading-5" title={sender}>
                  {sender}
                </span>
              </span>
            )}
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
        <p className="selectable mt-2.5 whitespace-pre-wrap break-words text-sm leading-relaxed">
          {announcement.content}
        </p>
      )}
      {announcement.imageUrl && <AnnouncementImage id={imageId} url={announcement.imageUrl} />}
    </article>
  );
}

function GroupAnnouncementsContent({ group, onClose }: { group: number; onClose: () => void }) {
  const announcements = useQuery(core.contacts.announcements.queryOptions({ group }, { staleTime: listStaleTime }));
  const members = useQuery(core.contacts.members.queryOptions({ group }));

  const memberNames = useMemo(
    () => new Map((members.data ?? []).map((member) => [member.uin, memberName(member)])),
    [members.data],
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
              return <AnnouncementCard key={key} announcement={item} imageId={key} sender={nameOf(item.senderUin)} />;
            })}
          </div>
        </div>
      </ImageViewerProvider>
    );
  }

  return (
    <>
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
    </>
  );
}

interface Props {
  group: number;
  isOpen: boolean;
  onClose: () => void;
}

/** Modal viewer for a group's published announcements, with pinned items first and zoomable attachment images. */
export default function GroupAnnouncementsDialog({ group, isOpen, onClose }: Props) {
  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog className="h-[min(80vh,600px)] overflow-hidden rounded-2xl bg-background p-0">
          {isOpen && <GroupAnnouncementsContent group={group} onClose={onClose} />}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
