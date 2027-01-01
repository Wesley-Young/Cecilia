import { groupName, isRobotUin } from '@acidify/cecilia-core/model/contact';
import type { LightAppGroupAnnouncementData } from '@acidify/cecilia-core/model/light-app';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { Button, Chip, Dropdown, Modal, Separator, toast } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { Copy, ExternalLink, Link2, Megaphone, Users, X } from 'lucide-react';
import { type MouseEvent, useMemo, useState } from 'react';

import { type ChatActions, ChatActionsContext, useChatActions } from '@/components/ChatActions';
import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { useExternalLink } from '@/components/ExternalLinkDialog';
import { AnnouncementImage } from '@/components/GroupAnnouncementsDialog';
import { type GalleryItem, ImageViewerProvider } from '@/components/ImageViewer';
import { LinkedText } from '@/components/LinkedText';
import { RobotIcon } from '@/components/MemberBadge';
import PeerAvatar from '@/components/PeerAvatar';
import PersonButton from '@/components/PersonButton';
import { useActiveChatSession } from '@/lib/extensions/chat-session';
import { useLinkResolution } from '@/lib/extensions/registry';
import { messageTime } from '@/lib/format';
import { displayMemberName, useGroupFriendRemarks } from '@/lib/members';
import { core } from '@/lib/rpc';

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

function GroupAnnouncementContent({
  announcement,
  fallbackSenderName,
  fallbackTime,
  onClose,
  onOpenAll,
}: {
  announcement: LightAppGroupAnnouncementData;
  fallbackSenderName?: string;
  fallbackTime?: number;
  onClose: () => void;
  onOpenAll?: (groupCode: number, highlightId?: string) => void;
}) {
  const openLink = useExternalLink();
  const activeChat = useActiveChatSession();
  const parentActions = useChatActions();
  const [menu, setMenu] = useState<{ at: MenuPosition; text: string; linkHref?: string }>();
  const linkAction = useLinkResolution(menu?.linkHref);

  const joinedGroup = useQuery({
    ...core.contacts.groups.queryOptions(),
    enabled: announcement.groupCode !== undefined,
    select: (list) => list.find((group) => group.uin === announcement.groupCode),
  }).data;

  const members = useQuery({
    ...core.contacts.members.queryOptions({ group: announcement.groupCode ?? 0 }),
    enabled: joinedGroup !== undefined,
  }).data;
  const friendRemarks = useGroupFriendRemarks(joinedGroup !== undefined);

  const senderUin = announcement.senderUin;
  const senderMember = senderUin !== undefined ? members?.find((member) => member.uin === senderUin) : undefined;
  const sender =
    (senderMember ? displayMemberName(senderMember, friendRemarks) : undefined) ||
    fallbackSenderName ||
    (senderUin !== undefined ? String(senderUin) : '');
  const displayTime = announcement.time ?? fallbackTime;

  const isActiveSameGroup =
    activeChat?.peer.scene === 'group' &&
    announcement.groupCode !== undefined &&
    activeChat.peer.uin === announcement.groupCode;

  const personPeer = useMemo<Peer | undefined>(() => {
    if (joinedGroup) return { scene: 'group', uin: joinedGroup.uin };
    if (senderUin !== undefined) return { scene: 'friend', uin: senderUin };
    return undefined;
  }, [joinedGroup, senderUin]);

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

  const imageId = announcement.announcementId || announcement.image?.url || 'announcement-image';
  const pictures = useMemo<GalleryItem[]>(
    () =>
      announcement.image
        ? [{ id: imageId, segment: { type: 'url', url: announcement.image.url, summary: '公告图片' } }]
        : [],
    [announcement.image, imageId],
  );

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

  const canOpenAll = joinedGroup !== undefined && onOpenAll !== undefined;
  const sourceGroupLabel = !isActiveSameGroup
    ? joinedGroup
      ? groupName(joinedGroup)
      : announcement.groupCode !== undefined
        ? `群 ${announcement.groupCode}`
        : undefined
    : undefined;

  return (
    <ChatActionsContext value={dialogActions}>
      <header className="grid h-12 shrink-0 grid-cols-[2.5rem_1fr_2.5rem] items-center gap-2 border-separator border-b bg-surface px-3.5">
        <div />
        <Modal.Heading className="truncate text-center font-medium text-foreground text-sm">
          {announcement.title}
        </Modal.Heading>
        <div className="flex items-center justify-end">
          <Button variant="ghost" size="sm" isIconOnly aria-label="关闭" onPress={onClose}>
            <X className="size-4" />
          </Button>
        </div>
      </header>
      <ImageViewerProvider items={pictures}>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <article className="rounded-2xl border border-separator bg-surface px-4 py-3.5">
            {(senderUin !== undefined || sender || displayTime !== undefined || announcement.confirmRequired) && (
              <div className="flex min-w-0 items-center gap-2.5">
                {senderUin !== undefined && personPeer && (
                  <PersonButton
                    chat={personPeer}
                    uin={senderUin}
                    name={sender}
                    placement="right top"
                    className="flex shrink-0 rounded-full"
                  >
                    <PeerAvatar peer={{ scene: 'friend', uin: senderUin }} name={sender} size="sm" />
                  </PersonButton>
                )}
                <div className="flex min-w-0 flex-1 flex-col">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {sender &&
                      (senderUin !== undefined && personPeer ? (
                        <PersonButton
                          chat={personPeer}
                          uin={senderUin}
                          name={sender}
                          title={sender}
                          placement="bottom"
                          className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-sm font-medium text-foreground text-sm leading-5 transition-colors hover:underline"
                        >
                          {isRobotUin(senderUin) && <RobotIcon />}
                          <span className="truncate">{sender}</span>
                        </PersonButton>
                      ) : (
                        <span className="truncate font-medium text-sm leading-5" title={sender}>
                          {sender}
                        </span>
                      ))}
                    {announcement.confirmRequired && (
                      <Chip size="sm" variant="soft" color="accent" className="shrink-0 px-1.5 text-[11px]">
                        需确认
                      </Chip>
                    )}
                  </div>
                  {displayTime !== undefined && displayTime > 0 && (
                    <time
                      dateTime={new Date(displayTime * 1000).toISOString()}
                      className="text-muted text-xs leading-4 tabular-nums"
                    >
                      {messageTime(displayTime)}
                    </time>
                  )}
                </div>
              </div>
            )}
            {sourceGroupLabel && (
              <div className="mt-2.5 flex items-center gap-1.5 text-muted text-xs">
                <Users aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="truncate">{sourceGroupLabel}</span>
              </div>
            )}
            {announcement.content && (
              <>
                <p
                  onContextMenu={onContextMenu}
                  className="selectable mt-3 whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed"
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
                          <ContextMenuItem
                            id="open-link"
                            icon={<ExternalLink className="size-3.5" />}
                            label="打开链接"
                          />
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
            {announcement.image && <AnnouncementImage id={imageId} url={announcement.image.url} />}
          </article>
        </div>
      </ImageViewerProvider>
      {canOpenAll && (
        <footer className="flex shrink-0 items-center justify-end gap-2 border-separator border-t bg-surface px-4 py-3">
          <Button
            variant="primary"
            size="sm"
            onPress={() => {
              onClose();
              onOpenAll(joinedGroup.uin, announcement.announcementId);
            }}
          >
            <Megaphone className="size-3.5" aria-hidden="true" />
            <span>全部群公告</span>
          </Button>
        </footer>
      )}
    </ChatActionsContext>
  );
}

/** Modal viewer for a single `com.tencent.mannounce` group announcement message snapshot. */
export function GroupAnnouncementDialog({
  announcement,
  fallbackSenderName,
  fallbackTime,
  isOpen,
  onClose,
  onOpenAll,
}: {
  announcement: LightAppGroupAnnouncementData;
  fallbackSenderName?: string;
  fallbackTime?: number;
  isOpen: boolean;
  onClose: () => void;
  onOpenAll?: (groupCode: number, highlightId?: string) => void;
}) {
  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog className="max-h-[min(80vh,600px)] overflow-hidden rounded-2xl bg-background p-0">
          {isOpen && (
            <GroupAnnouncementContent
              announcement={announcement}
              fallbackSenderName={fallbackSenderName}
              fallbackTime={fallbackTime}
              onClose={onClose}
              onOpenAll={onOpenAll}
            />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
