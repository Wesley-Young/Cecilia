import { groupName } from '@acidify/cecilia-core/model/contact';
import type { LightAppCardData, LightAppGroupCard } from '@acidify/cecilia-core/model/light-app';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { getCeciliaSdk } from '@acidify/cecilia-plugin-sdk/renderer';
import { Avatar, Button, Chip, Dialog, toast } from '@acidify/cecilia-plugin-sdk/ui';
import { useQuery } from '@tanstack/react-query';
import { Copy, Users } from 'lucide-react';

import { usePeerOpener } from '@/components/ExternalLinkDialog';
import QrCode from '@/components/QrCode';
import type { RendererExtensionContext } from '@/lib/extensions/types';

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
 * Modal shown when the user clicks a `com.tencent.contact.lua` group card (`群名片`). Renders a scannable local QR
 * code for Mobile QQ matching `QmShareDialog`, and offers direct navigation when the group is already joined.
 */
export function GroupCardDialog({
  ctx,
  card,
  groupCard,
  onClose,
}: {
  ctx: RendererExtensionContext;
  card: LightAppCardData;
  groupCard: LightAppGroupCard;
  onClose: () => void;
}) {
  const openPeer = usePeerOpener();

  const joinedGroup = useQuery({
    queryKey: ['ext', ctx.id, 'groups'],
    queryFn: () => ctx.contacts.listGroups(),
    select: (list) => list.find((group) => group.uin === groupCard.groupCode),
  }).data;

  const title = joinedGroup ? 'QQ 群名片' : '扫码加入群聊';
  const displayName = joinedGroup ? groupName(joinedGroup) : card.title || `QQ 群 ${groupCard.groupCode}`;
  const groupCodeText = String(groupCard.groupCode);
  const avatarUrl = card.image ?? defaultGroupAvatar(groupCard.groupCode);
  const intro = joinedGroup?.description.trim() || groupCard.intro;
  const shareUrl = groupCard.shareUrl;
  const targetPeer: Peer | undefined = joinedGroup ? { scene: 'group', uin: groupCard.groupCode } : undefined;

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
    ) : (
      <div className="flex w-full items-center justify-end gap-2">
        {shareUrl && (
          <Button variant="secondary" size="sm" onPress={() => copyText(shareUrl, '已复制链接')}>
            复制链接
          </Button>
        )}
        <Button variant="primary" size="sm" onPress={() => copyText(groupCodeText, '已复制群号')}>
          <Copy className="size-3.5" aria-hidden="true" />
          <span>复制群号</span>
        </Button>
      </div>
    );

  return (
    <Dialog isOpen onClose={onClose} title={title} footer={footer} className="w-88">
      <div className="flex flex-col items-center gap-4">
        <div className="flex min-h-14 w-full items-center gap-3 rounded-xl bg-default/50 px-3 py-2.5">
          <Avatar
            src={avatarUrl}
            name={displayName || undefined}
            fallback={displayName ? undefined : <Users className="size-4" aria-hidden="true" />}
          />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-center gap-1.5">
              <span className="truncate font-medium text-foreground text-sm">{displayName}</span>
              {joinedGroup && (
                <Chip size="sm" variant="soft" color="accent" className="shrink-0">
                  已加入
                </Chip>
              )}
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
        <div className="rounded-2xl bg-white p-3.5 shadow-sm">
          <QrCode value={groupCard.qrUrl} label={title} className="size-48" />
        </div>
        <p className="text-muted text-xs">使用手机 QQ 扫码加群</p>
      </div>
    </Dialog>
  );
}
