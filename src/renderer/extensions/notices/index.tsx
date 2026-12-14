import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import {
  groupEssenceParts,
  groupMemberIncreaseParts,
  groupMuteParts,
  groupWholeMuteParts,
  type NoticeSegment,
  nudgeParts,
} from '@acidify/cecilia-core/model/segment';
import { useState } from 'react';

import { GreyTipPerson } from '@/components/GreyTip';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';

/** Renders a nudge's action image (when present and loadable) followed by its action text, falling back to '拍了拍'. */
function NudgeAction({ action, imgUrl }: { action: string; imgUrl: string }) {
  const [brokenUrl, setBrokenUrl] = useState<string>();
  const showImage = Boolean(imgUrl) && brokenUrl !== imgUrl;
  const label = action || '拍了拍';
  if (!showImage) return <span className="shrink-0">{label}</span>;
  return (
    <>
      <img
        src={imgUrl}
        alt={action ? '' : label}
        title={label}
        draggable={false}
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setBrokenUrl(imgUrl)}
        className="mx-1 h-4 w-auto max-w-8 shrink-0 object-contain"
      />
      {action && <span className="shrink-0">{action}</span>}
    </>
  );
}

function NoticeContent({
  chat,
  segment,
  resolveSenderName,
  onJumpToEssence,
}: {
  chat: Peer;
  segment: NoticeSegment;
  resolveSenderName?: (uin: number) => string | undefined;
  onJumpToEssence?: () => void;
}) {
  switch (segment.type) {
    case 'nudge': {
      const parts = nudgeParts(segment, resolveSenderName);
      return (
        <>
          <GreyTipPerson chat={chat} uin={segment.senderSelf ? null : segment.senderUin} name={parts.subject} />
          <NudgeAction action={parts.action} imgUrl={parts.actionImgUrl} />
          <GreyTipPerson
            chat={chat}
            uin={segment.receiverSelf || segment.senderUin === segment.receiverUin ? null : segment.receiverUin}
            name={parts.object}
          />
          {parts.suffix && (
            <span title={parts.suffix} className="min-w-0 truncate">
              {parts.suffix}
            </span>
          )}
        </>
      );
    }
    case 'group-member-increase': {
      const parts = groupMemberIncreaseParts(segment, resolveSenderName);
      if (parts.kind === 'invited') {
        return (
          <>
            <GreyTipPerson chat={chat} uin={parts.invitor.uin} name={parts.invitor.name} />
            <span className="shrink-0">邀请</span>
            <GreyTipPerson chat={chat} uin={parts.member.uin} name={parts.member.name} />
            <span className="shrink-0">加入了群聊</span>
          </>
        );
      }
      return (
        <>
          <GreyTipPerson chat={chat} uin={parts.member.uin} name={parts.member.name} />
          <span className="shrink-0">加入了群聊</span>
        </>
      );
    }
    case 'group-mute': {
      const parts = groupMuteParts(segment, resolveSenderName);
      if (parts.durationText) {
        return (
          <>
            <GreyTipPerson chat={chat} uin={parts.target.uin} name={parts.target.name} />
            {parts.operator ? (
              <>
                <span className="shrink-0">被</span>
                <GreyTipPerson chat={chat} uin={parts.operator.uin} name={parts.operator.name} />
                <span className="shrink-0">
                  禁言 <span className="tabular-nums">{parts.durationText}</span>
                </span>
              </>
            ) : (
              <span className="shrink-0">
                被禁言 <span className="tabular-nums">{parts.durationText}</span>
              </span>
            )}
          </>
        );
      }
      return (
        <>
          <GreyTipPerson chat={chat} uin={parts.target.uin} name={parts.target.name} />
          {parts.operator ? (
            <>
              <span className="shrink-0">被</span>
              <GreyTipPerson chat={chat} uin={parts.operator.uin} name={parts.operator.name} />
              <span className="shrink-0">解除禁言</span>
            </>
          ) : (
            <span className="shrink-0">已解除禁言</span>
          )}
        </>
      );
    }
    case 'group-whole-mute': {
      const parts = groupWholeMuteParts(segment, resolveSenderName);
      if (parts.operator) {
        return (
          <>
            <GreyTipPerson chat={chat} uin={parts.operator.uin} name={parts.operator.name} />
            <span className="shrink-0">{parts.isMute ? '开启了全员禁言' : '关闭了全员禁言'}</span>
          </>
        );
      }
      return <span className="shrink-0">{parts.isMute ? '已开启全员禁言' : '已关闭全员禁言'}</span>;
    }
    case 'group-essence': {
      const parts = groupEssenceParts(segment, resolveSenderName);
      const messageNode = onJumpToEssence ? (
        <button
          type="button"
          onClick={onJumpToEssence}
          className="shrink-0 cursor-pointer rounded-sm font-medium text-accent-soft-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
        >
          消息
        </button>
      ) : (
        <span className="shrink-0">消息</span>
      );
      if (parts.operator && parts.sender) {
        return (
          <>
            <GreyTipPerson chat={chat} uin={parts.operator.uin} name={parts.operator.name} />
            <span className="shrink-0">将</span>
            <GreyTipPerson chat={chat} uin={parts.sender.uin} name={parts.sender.name} />
            <span className="shrink-0">的</span>
            {messageNode}
            <span className="shrink-0">{parts.isSet ? '设为精华' : '移出精华'}</span>
          </>
        );
      }
      if (parts.operator) {
        return (
          <>
            <GreyTipPerson chat={chat} uin={parts.operator.uin} name={parts.operator.name} />
            {parts.isSet ? (
              <>
                <span className="shrink-0">将一条</span>
                {messageNode}
                <span className="shrink-0">设为精华</span>
              </>
            ) : (
              <>
                <span className="shrink-0">移出了一条精华</span>
                {messageNode}
              </>
            )}
          </>
        );
      }
      if (parts.sender) {
        return (
          <>
            <GreyTipPerson chat={chat} uin={parts.sender.uin} name={parts.sender.name} />
            <span className="shrink-0">的</span>
            {messageNode}
            <span className="shrink-0">{parts.isSet ? '被设为精华' : '被移出精华'}</span>
          </>
        );
      }
      return (
        <>
          <span className="shrink-0">一条</span>
          {messageNode}
          <span className="shrink-0">{parts.isSet ? '被设为精华' : '被移出精华'}</span>
        </>
      );
    }
  }
}

export const noticesEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.notices,
  activate(ctx) {
    const noticeTypes: readonly NoticeSegment['type'][] = [
      'nudge',
      'group-member-increase',
      'group-mute',
      'group-whole-mute',
      'group-essence',
    ];
    for (const noticeType of noticeTypes) {
      ctx.messages.registerNoticeRenderer({
        id: noticeType,
        noticeType,
        render: ({ chat, segment, resolveSenderName }) => (
          <NoticeContent
            chat={chat}
            segment={segment}
            resolveSenderName={resolveSenderName}
            onJumpToEssence={
              segment.type === 'group-essence' && segment.seq > 0
                ? () => void ctx.workspace.jumpToMessage(chat, segment.seq)
                : undefined
            }
          />
        ),
      });
    }
  },
};
