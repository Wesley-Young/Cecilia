import { friendName, groupName } from '@acidify/cecilia-core/model/contact';
import type { LightAppCardData, LightAppGroupInvite } from '@acidify/cecilia-core/model/light-app';
import { groupNotificationTime } from '@acidify/cecilia-core/model/notification';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { getCeciliaSdk } from '@acidify/cecilia-plugin-sdk/renderer';
import { Avatar, Button, Chip, Dialog, toast } from '@acidify/cecilia-plugin-sdk/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Copy, Users } from 'lucide-react';
import { useState } from 'react';

import { usePeerOpener } from '@/components/ExternalLinkDialog';
import type { RendererExtensionContext } from '@/lib/extensions/types';
import { messageTime } from '@/lib/format';
import { core, errorMessage, queryClient } from '@/lib/rpc';

function copyText(value: string, successMessage: string) {
  getCeciliaSdk()
    .clipboard.writeText(value)
    .then(() => toast(successMessage))
    .catch(() => toast.danger('复制失败'));
}

function defaultGroupAvatar(groupCode: number): string {
  return `https://p.qlogo.cn/gh/${groupCode}/${groupCode}/100`;
}

/**
 * Modal shown when the user clicks a QQ group invitation LightApp card (`mqqapi://group/invite_join`).
 * Displays target group info and invitor details, lets the invited user accept or reject the invitation, and jumps
 * directly to the group chat once joined.
 */
export function GroupInviteDialog({
  ctx,
  card,
  groupInvite,
  onClose,
}: {
  ctx: RendererExtensionContext;
  card: LightAppCardData;
  groupInvite: LightAppGroupInvite;
  onClose: () => void;
}) {
  const openPeer = usePeerOpener();
  const { self, online } = ctx.account.useAccount();
  const [pendingAction, setPendingAction] = useState<'accept' | 'reject'>();
  const [outcome, setOutcome] = useState<'accepted' | 'rejected'>();
  const [errorText, setErrorText] = useState<string>();
  const handleInvitation = useMutation(core.contacts.handleGroupInvitation.mutationOptions());

  const joinedGroup = useQuery({
    ...core.contacts.groups.queryOptions(),
    select: (list) => list.find((group) => group.uin === groupInvite.groupCode),
  }).data;

  const invitorUin = groupInvite.invitorUin;
  const isSelfInvitor = invitorUin !== undefined && self?.uin === invitorUin;
  const invitorFriend = useQuery({
    ...core.contacts.friends.queryOptions(),
    enabled: invitorUin !== undefined && !isSelfInvitor,
    select: (list) => list.find((friend) => friend.uin === invitorUin),
  }).data;
  const invitorProfile = useQuery({
    ...core.contacts.profile.queryOptions({ uin: invitorUin ?? 0 }),
    enabled: invitorUin !== undefined && !isSelfInvitor && invitorFriend === undefined && online,
    staleTime: 10 * 60 * 1000,
    retry: false,
  }).data;

  const invitorName = isSelfInvitor
    ? '我'
    : invitorFriend
      ? friendName(invitorFriend)
      : invitorProfile?.nickname || (invitorUin !== undefined ? String(invitorUin) : undefined);
  const invitorIsRawUin = invitorName !== undefined && invitorName === String(invitorUin);

  const isOutgoing =
    self?.uin !== undefined &&
    (groupInvite.invitorUin === self.uin ||
      (groupInvite.receiverUin !== undefined && groupInvite.receiverUin !== self.uin));
  const canRespond = !joinedGroup && !isOutgoing && outcome === undefined;

  const displayName = joinedGroup ? groupName(joinedGroup) : groupInvite.groupName || `QQ 群 ${groupInvite.groupCode}`;
  const groupCodeText = String(groupInvite.groupCode);
  const avatarUrl = card.image ?? defaultGroupAvatar(groupInvite.groupCode);
  const intro = joinedGroup?.description.trim() || undefined;
  const inviteTime = groupNotificationTime(groupInvite.invitationSeq);
  const targetPeer: Peer | undefined = joinedGroup ? { scene: 'group', uin: groupInvite.groupCode } : undefined;

  const requestClose = () => {
    if (handleInvitation.isPending) return;
    onClose();
  };

  const submit = (accept: boolean) => {
    if (handleInvitation.isPending || !online) return;
    setPendingAction(accept ? 'accept' : 'reject');
    setErrorText(undefined);
    handleInvitation.mutate(
      { group: groupInvite.groupCode, seq: groupInvite.invitationSeq, accept },
      {
        onSuccess: () => {
          setOutcome(accept ? 'accepted' : 'rejected');
          toast(accept ? '已同意群邀请' : '已拒绝群邀请');
          if (accept) {
            void queryClient.invalidateQueries({ queryKey: core.contacts.groups.queryKey() });
          }
        },
        onError: (error) => {
          const message = errorMessage(error);
          setErrorText(message);
          toast.danger(message);
        },
        onSettled: () => {
          setPendingAction(undefined);
        },
      },
    );
  };

  const statusChip = joinedGroup ? (
    <Chip size="sm" variant="soft" color="accent" className="shrink-0">
      已加入
    </Chip>
  ) : outcome === 'accepted' ? (
    <Chip size="sm" variant="soft" color="accent" className="shrink-0">
      已同意
    </Chip>
  ) : outcome === 'rejected' ? (
    <Chip size="sm" variant="soft" color="default" className="shrink-0">
      已拒绝
    </Chip>
  ) : isOutgoing ? (
    <Chip size="sm" variant="soft" color="default" className="shrink-0">
      已发出
    </Chip>
  ) : null;

  const footer =
    targetPeer && openPeer ? (
      <div className="flex w-full items-center justify-end gap-2">
        <Button variant="secondary" size="sm" onPress={() => copyText(groupCodeText, '已复制群号')}>
          复制群号
        </Button>
        <Button
          variant="primary"
          size="sm"
          onPress={() => {
            onClose();
            openPeer(targetPeer);
          }}
        >
          前往群聊
        </Button>
      </div>
    ) : canRespond ? (
      <div className="flex w-full items-center justify-between gap-2">
        <Button
          variant="ghost"
          size="sm"
          isDisabled={handleInvitation.isPending}
          onPress={() => copyText(groupCodeText, '已复制群号')}
        >
          复制群号
        </Button>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            isDisabled={!online || handleInvitation.isPending}
            isPending={pendingAction === 'reject'}
            onPress={() => submit(false)}
          >
            拒绝
          </Button>
          <Button
            variant="primary"
            size="sm"
            isDisabled={!online || handleInvitation.isPending}
            isPending={pendingAction === 'accept'}
            onPress={() => submit(true)}
          >
            同意群邀请
          </Button>
        </div>
      </div>
    ) : (
      <div className="flex w-full items-center justify-end gap-2">
        <Button variant="primary" size="sm" onPress={() => copyText(groupCodeText, '已复制群号')}>
          <Copy className="size-3.5" aria-hidden="true" />
          <span>复制群号</span>
        </Button>
      </div>
    );

  return (
    <Dialog
      isOpen
      onClose={requestClose}
      isDismissable={!handleInvitation.isPending}
      title="群聊邀请"
      footer={footer}
      className="w-88"
    >
      <div className="flex flex-col gap-3">
        <div className="flex min-h-14 w-full items-center gap-3 rounded-xl bg-default/50 px-3 py-2.5">
          <Avatar
            src={avatarUrl}
            name={displayName || undefined}
            fallback={displayName ? undefined : <Users className="size-4" aria-hidden="true" />}
          />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-center gap-1.5">
              <span className="truncate font-medium text-foreground text-sm">{displayName}</span>
              {statusChip}
            </div>
            <div className="flex items-center gap-3 text-muted text-xs">
              <span className="font-mono">{groupCodeText}</span>
              {joinedGroup && (
                <span className="inline-flex items-center gap-1 tabular-nums">
                  <Users className="size-3 shrink-0" aria-hidden="true" />
                  <span>{joinedGroup.memberCount}</span>
                </span>
              )}
            </div>
          </div>
        </div>
        {intro && <p className="w-full line-clamp-2 wrap-anywhere text-muted text-xs leading-relaxed">{intro}</p>}
        {(invitorName || inviteTime > 0) && (
          <div className="flex w-full flex-col gap-1.5 px-1 text-xs">
            {invitorName && (
              <div className="flex items-center justify-between gap-3">
                <span className="shrink-0 text-muted">邀请人</span>
                <span className={`min-w-0 truncate text-foreground ${invitorIsRawUin ? 'font-mono' : ''}`}>
                  {invitorName}
                </span>
              </div>
            )}
            {inviteTime > 0 && (
              <div className="flex items-center justify-between gap-3">
                <span className="shrink-0 text-muted">邀请时间</span>
                <time
                  dateTime={new Date(inviteTime * 1000).toISOString()}
                  className="shrink-0 text-foreground tabular-nums"
                >
                  {messageTime(inviteTime)}
                </time>
              </div>
            )}
          </div>
        )}
        {errorText ? (
          <p className="w-full px-1 text-danger text-xs">{errorText}</p>
        ) : canRespond && !online ? (
          <p className="w-full px-1 text-muted text-xs">当前离线，上线后可处理群邀请</p>
        ) : outcome === 'accepted' && !joinedGroup ? (
          <p className="w-full px-1 text-muted text-xs">已同意群邀请，若该群开启了入群审核请等待管理员处理。</p>
        ) : null}
      </div>
    </Dialog>
  );
}
