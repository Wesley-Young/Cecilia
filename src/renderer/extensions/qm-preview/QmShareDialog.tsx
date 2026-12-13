import { Avatar, Button, Chip, Modal, toast } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert, Copy, Link2, RotateCw, User, Users } from 'lucide-react';
import { useState } from 'react';

import { friendName } from '#core/model/contact.ts';
import { builtinExtensionIds } from '#core/model/extension.ts';
import type { Peer } from '#core/model/peer.ts';
import QrCode from '@/components/QrCode';
import { initial } from '@/lib/format';
import { core, type QmPreviewResult, shell } from '@/lib/rpc';
import type { ParsedQmLink } from './links';

const previewStaleTime = 30 * 60 * 1000;

function copyText(value: string, successMessage: string) {
  navigator.clipboard
    .writeText(value)
    .then(() => toast(successMessage))
    .catch(() => toast.danger('复制失败'));
}

function QmAvatar({ src, fallback, kind }: { src: string | null; fallback: string; kind: 'group' | 'user' }) {
  const [brokenSrc, setBrokenSrc] = useState<string>();
  const showImage = src !== null && brokenSrc !== src;
  const Icon = kind === 'group' ? Users : User;
  return (
    <Avatar size="sm" color="accent" variant="soft" className="shrink-0">
      {showImage && (
        <Avatar.Image src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBrokenSrc(src)} />
      )}
      <Avatar.Fallback>{fallback ? initial(fallback) : <Icon className="size-4" aria-hidden="true" />}</Avatar.Fallback>
    </Avatar>
  );
}

/**
 * Modal shown when the user clicks a `qm.qq.com` share link. Immediately renders a scannable local QR code for Mobile
 * QQ while resolving group/user details in the main process, and offers direct navigation when already joined/added.
 */
export function QmShareDialog({
  link,
  onClose,
  onOpenPeer,
}: {
  link: ParsedQmLink | undefined;
  onClose: () => void;
  onOpenPeer?: (peer: Peer) => void;
}) {
  const query = useQuery({
    ...shell.extensions.query.queryOptions(
      {
        id: builtinExtensionIds.qmPreview,
        method: 'preview',
        payload: link?.target ?? { kind: 'short', code: 'placeholder' },
      },
      {
        staleTime: previewStaleTime,
        retry: false,
      },
    ),
    enabled: link !== undefined,
  });

  const result = query.data as QmPreviewResult | undefined;
  const data = result?.status === 'ok' ? result.data : undefined;
  const notFound = !query.isPending && !query.isError && result?.status === 'not-found';

  const joinedGroup = useQuery({
    ...core.contacts.groups.queryOptions(),
    enabled: data?.kind === 'group',
    select: (list) => (data?.kind === 'group' ? list.find((group) => group.uin === data.groupCode) : undefined),
  }).data;

  const existingFriend = useQuery({
    ...core.contacts.friends.queryOptions(),
    enabled: data?.kind === 'user' && data.uin !== null,
    select: (list) =>
      data?.kind === 'user' && data.uin !== null ? list.find((friend) => friend.uin === data.uin) : undefined,
  }).data;

  const isGroup = data?.kind === 'group';
  const joinedLabel = isGroup ? (joinedGroup ? '已加入' : undefined) : existingFriend ? '已是好友' : undefined;
  const title = isGroup ? (joinedGroup ? 'QQ 群名片' : '扫码加入群聊') : 'QQ 分享名片';
  const caption = notFound ? '该分享链接已失效或不存在' : isGroup ? '使用手机 QQ 扫码加群' : '使用手机 QQ 扫码查看';

  const displayName =
    data?.kind === 'group'
      ? joinedGroup?.name || data.name || `QQ 群 ${data.groupCode}`
      : data?.kind === 'user'
        ? existingFriend
          ? friendName(existingFriend)
          : data.nickname || (data.uin !== null ? String(data.uin) : 'QQ 名片')
        : '';

  const idText =
    data?.kind === 'group'
      ? String(data.groupCode)
      : data?.kind === 'user' && data.uin !== null
        ? String(data.uin)
        : '';
  const idLabel = isGroup ? '复制群号' : '复制 QQ 号';
  const idToast = isGroup ? '已复制群号' : '已复制 QQ 号';

  const targetPeer: Peer | undefined =
    data?.kind === 'group' && joinedGroup
      ? { scene: 'group', uin: data.groupCode }
      : data?.kind === 'user' && existingFriend
        ? { scene: 'friend', uin: existingFriend.uin }
        : undefined;
  const openChatLabel = isGroup ? '前往群聊' : '发消息';

  return (
    <Modal.Backdrop
      isOpen={link !== undefined}
      onOpenChange={(open) => !open && onClose()}
      isDismissable
      className="app-no-drag"
    >
      <Modal.Container>
        <Modal.Dialog className="w-88 max-w-[calc(100vw-2rem)]">
          <Modal.Header>
            <Modal.Heading>{title}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col items-center gap-4">
            <div className="flex min-h-14 w-full items-center gap-3 rounded-xl bg-default/50 px-3 py-2.5">
              {query.isPending ? (
                <>
                  <div className="size-8 shrink-0 animate-pulse rounded-full bg-current/10" />
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <div className="h-3.5 w-28 animate-pulse rounded-md bg-current/10" />
                    <span className="truncate font-mono text-muted text-xs">{link?.label}</span>
                  </div>
                </>
              ) : data ? (
                <>
                  <QmAvatar src={data.avatarUrl} fallback={displayName} kind={data.kind} />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-foreground text-sm">{displayName}</span>
                      {joinedLabel && (
                        <Chip size="sm" variant="soft" color="accent" className="shrink-0">
                          {joinedLabel}
                        </Chip>
                      )}
                    </div>
                    <div className="flex items-center gap-3 text-muted text-xs">
                      {idText && <span className="font-mono">{idText}</span>}
                      {data.kind === 'group' && data.memberCount !== null && (
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <Users className="size-3 shrink-0" aria-hidden="true" />
                          <span>{data.memberCount}</span>
                        </span>
                      )}
                    </div>
                  </div>
                </>
              ) : notFound ? (
                <div className="flex min-w-0 flex-1 items-center gap-2 text-muted text-xs">
                  <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">链接已失效或不存在</span>
                </div>
              ) : (
                <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                  <span className="truncate text-danger text-xs">无法获取名片详情</span>
                  <Button
                    variant="secondary"
                    size="sm"
                    onPress={() => void query.refetch()}
                    isPending={query.isFetching}
                  >
                    <RotateCw className="size-3.5" aria-hidden="true" />
                    <span>重试</span>
                  </Button>
                </div>
              )}
            </div>
            {data?.kind === 'group' && data.intro && (
              <p className="w-full line-clamp-2 wrap-anywhere text-muted text-xs leading-relaxed">{data.intro}</p>
            )}
            <div className="rounded-2xl bg-white p-3.5 shadow-sm">
              {link && (
                <QrCode
                  value={link.url}
                  label={title}
                  className={`size-48 transition-opacity ${notFound ? 'opacity-25' : ''}`}
                />
              )}
            </div>
            <p className="text-muted text-xs">{caption}</p>
          </Modal.Body>
          <Modal.Footer className="flex items-center justify-end gap-2">
            {targetPeer && onOpenPeer ? (
              <>
                {idText && (
                  <Button variant="secondary" size="sm" onPress={() => copyText(idText, idToast)}>
                    {idLabel}
                  </Button>
                )}
                <Button
                  variant="primary"
                  size="sm"
                  onPress={() => {
                    onClose();
                    onOpenPeer(targetPeer);
                  }}
                >
                  {openChatLabel}
                </Button>
              </>
            ) : idText ? (
              <>
                {link && (
                  <Button variant="secondary" size="sm" onPress={() => copyText(link.url, '已复制链接')}>
                    复制链接
                  </Button>
                )}
                <Button variant="primary" size="sm" onPress={() => copyText(idText, idToast)}>
                  <Copy className="size-3.5" aria-hidden="true" />
                  <span>{idLabel}</span>
                </Button>
              </>
            ) : (
              link && (
                <Button variant="primary" size="sm" onPress={() => copyText(link.url, '已复制链接')}>
                  <Link2 className="size-3.5" aria-hidden="true" />
                  <span>复制链接</span>
                </Button>
              )
            )}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
