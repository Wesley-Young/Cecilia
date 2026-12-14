import { friendName } from '@acidify/cecilia-core/model/contact';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { getCeciliaSdk } from '@acidify/cecilia-plugin-sdk/renderer';
import { Avatar, Button, Chip, Dialog, Skeleton, toast } from '@acidify/cecilia-plugin-sdk/ui';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert, Copy, Link2, RotateCw, User, Users } from 'lucide-react';

import QrCode from '@/components/QrCode';
import type { RendererExtensionContext } from '@/lib/extensions/types';
import type { ParsedQmLink, QmPreviewResult } from './links';

const previewStaleTime = 30 * 60 * 1000;

function copyText(value: string, successMessage: string) {
  getCeciliaSdk()
    .clipboard.writeText(value)
    .then(() => toast(successMessage))
    .catch(() => toast.danger('复制失败'));
}

/**
 * Modal shown when the user clicks a `qm.qq.com` share link. Immediately renders a scannable local QR code for Mobile
 * QQ while resolving group/user details in the main process, and offers direct navigation when already joined/added.
 */
export function QmShareDialog({
  ctx,
  link,
  onClose,
  onOpenPeer,
}: {
  ctx: RendererExtensionContext;
  link: ParsedQmLink | undefined;
  onClose: () => void;
  onOpenPeer?: (peer: Peer) => void;
}) {
  const payload = link?.target ?? { kind: 'short' as const, code: 'placeholder' };
  const query = useQuery({
    queryKey: ctx.rpc.queryKey('preview', payload),
    queryFn: () => ctx.rpc.query<QmPreviewResult>('preview', payload),
    staleTime: previewStaleTime,
    retry: false,
    enabled: link !== undefined,
  });

  const result = query.data;
  const data = result?.status === 'ok' ? result.data : undefined;
  const notFound = !query.isPending && !query.isError && result?.status === 'not-found';

  const joinedGroup = useQuery({
    queryKey: ['ext', ctx.id, 'groups'],
    queryFn: () => ctx.contacts.listGroups(),
    enabled: data?.kind === 'group',
    select: (list) => (data?.kind === 'group' ? list.find((group) => group.uin === data.groupCode) : undefined),
  }).data;

  const existingFriend = useQuery({
    queryKey: ['ext', ctx.id, 'friends'],
    queryFn: () => ctx.contacts.listFriends(),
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
  const FallbackIcon = data?.kind === 'group' ? Users : User;

  const footer =
    targetPeer && onOpenPeer ? (
      <div className="flex w-full items-center justify-end gap-2">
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
      </div>
    ) : idText ? (
      <div className="flex w-full items-center justify-end gap-2">
        {link && (
          <Button variant="secondary" size="sm" onPress={() => copyText(link.url, '已复制链接')}>
            复制链接
          </Button>
        )}
        <Button variant="primary" size="sm" onPress={() => copyText(idText, idToast)}>
          <Copy className="size-3.5" aria-hidden="true" />
          <span>{idLabel}</span>
        </Button>
      </div>
    ) : link ? (
      <div className="flex w-full items-center justify-end gap-2">
        <Button variant="primary" size="sm" onPress={() => copyText(link.url, '已复制链接')}>
          <Link2 className="size-3.5" aria-hidden="true" />
          <span>复制链接</span>
        </Button>
      </div>
    ) : undefined;

  return (
    <Dialog isOpen={link !== undefined} onClose={onClose} title={title} footer={footer} className="w-88">
      <div className="flex flex-col items-center gap-4">
        <div className="flex min-h-14 w-full items-center gap-3 rounded-xl bg-default/50 px-3 py-2.5">
          {query.isPending ? (
            <>
              <Skeleton className="size-8 shrink-0 rounded-full" />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Skeleton className="h-3.5 w-28 rounded-md" />
                <span className="truncate font-mono text-muted text-xs">{link?.label}</span>
              </div>
            </>
          ) : data ? (
            <>
              <Avatar
                src={data.avatarUrl}
                name={displayName || undefined}
                fallback={displayName ? undefined : <FallbackIcon className="size-4" aria-hidden="true" />}
              />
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
              <Button variant="secondary" size="sm" onPress={() => void query.refetch()} isPending={query.isFetching}>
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
      </div>
    </Dialog>
  );
}
