import { Dropdown, Separator, Spinner } from '@heroui/react';
import { Check, CircleAlert, RotateCw, Trash2 } from 'lucide-react';
import { type MouseEvent, useMemo, useRef, useState } from 'react';

import { type GroupMember, isRobotUin, memberName } from '#core/model/contact.ts';
import { parseLightApp } from '#core/model/light-app.ts';
import { type ChatMessage, noticeSegment, recallNoticeParts } from '#core/model/message.ts';
import type { Peer } from '#core/model/peer.ts';
import { reactionKey } from '#core/model/reaction.ts';
import {
  groupEssenceParts,
  groupMemberIncreaseParts,
  groupMuteParts,
  groupWholeMuteParts,
  type NoticeSegment,
  nudgeParts,
} from '#core/model/segment.ts';
import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { isSuperFace, SuperFaceView } from '@/components/FaceView';
import { FileCard } from '@/components/FileCard';
import Flash from '@/components/Flash';
import { ForwardCard } from '@/components/ForwardCard';
import GreyTip from '@/components/GreyTip';
import { pictureItemId } from '@/components/ImageViewer';
import { LightAppCard } from '@/components/LightAppCard';
import { LinkPreviewList } from '@/components/LinkPreviewList';
import MemberBadge, { RobotIcon } from '@/components/MemberBadge';
import PeerAvatar from '@/components/PeerAvatar';
import PersonButton from '@/components/PersonButton';
import ReactionBar, { type MessageReactionMenu, MessageReactionMenuContext } from '@/components/ReactionBar';
import ReactionPicker from '@/components/ReactionPicker';
import { ContentBubble, isPicture, PictureView, VideoView } from '@/components/SegmentView';
import { VoiceMessage } from '@/components/VoiceMessage';
import { recordRecentReaction } from '@/lib/emoji-reactions';

interface Props {
  message: ChatMessage;
  /** Group member record of the sender, when known; absent in friend chats or before the member list loads. */
  senderMember: GroupMember | undefined;
  /** Resolves a member's current display name in group chats, for reply quotes and recall tips. */
  resolveSenderName: ((uin: number) => string | undefined) | undefined;
  /** Whether the current user may mention everyone (`@全体成员`) in this group. */
  canMentionAll: boolean;
  /** Inserts a mention into the composer when an `@` segment is clicked; absent when offline or outside group chats. */
  onMention: ((uin: number | null, name: string) => void) | undefined;
  /** The previous message is from the same sender, so the name and avatar are not repeated. */
  continued: boolean;
  /** The next message is from the same sender, so this bubble joins it. */
  followed: boolean;
  /** Directly follows a time separator, which already spaces it from what came before. */
  separated: boolean;
  /** Just jumped to from a reply. */
  highlighted: boolean;
  /** Just arrived: it rises into place. */
  entering: boolean;
  /** Recall request is currently in flight for this message. */
  recalling: boolean;
  /** Scrolls to the quoted message; absent when it is not loaded or too far back. */
  onJumpToReply: (() => void) | undefined;
  /** Scrolls to the message referenced by an essence grey-tip; absent for other rows. */
  onJumpToEssence: (() => void) | undefined;
  /** Replies to this message; absent when it cannot be replied to. */
  onReply: (() => void) | undefined;
  /** Sends the same message again in a group chat (+1); absent when not allowed. */
  onPlusOne: (() => void) | undefined;
  /** Toggles an emoji reaction on a group message; absent when offline, non-group, or not sent. */
  onToggleReaction: ((code: string, type: number, isAdd: boolean) => void) | undefined;
  /** Recalls this message; absent when the current user is not allowed to recall it. */
  onRecall: (() => void) | undefined;
  /** Resends this failed outgoing message; absent when offline or not failed. */
  onRetry: (() => void) | undefined;
  /** Deletes this failed outgoing message locally; absent when not failed. */
  onDelete: (() => void) | undefined;
  /** Restores this recalled outgoing message into the composer; absent when not cached or not self-recalled. */
  onReedit: (() => void) | undefined;
  /** Whether multi-select mode is active in the message list. */
  selecting?: boolean;
  /** Whether this message can be included in a merged forward. */
  selectable?: boolean;
  /** Whether this message is currently selected in multi-select mode. */
  selected?: boolean;
  /** Whether this message is currently swept by an active drag marquee box. */
  marqueeSelected?: boolean;
  /** Opens the target picker to forward this single message; absent when not forwardable. */
  onForward?: (() => void) | undefined;
  /** Enters multi-select mode with this message selected. */
  onSelect?: (() => void) | undefined;
  /** Toggles selection of this message while multi-select mode is active. */
  onToggleSelect?: ((shiftKey: boolean) => void) | undefined;
  /** Called when an inline link preview card grows so the list can stay pinned to the bottom. */
  onPreviewResize?: () => void;
}

// A run from one sender reads as one column: the corner toward the avatar is the tail, and the corners between
// bubbles of the run are tightened.
const corners = {
  in: {
    end: 'rounded-tl-(--bubble-tail-radius)',
    joined: 'rounded-tl-(--bubble-tail-radius) rounded-bl-(--bubble-tail-radius)',
  },
  out: {
    end: 'rounded-tr-(--bubble-tail-radius)',
    joined: 'rounded-tr-(--bubble-tail-radius) rounded-br-(--bubble-tail-radius)',
  },
};

const greyTipPersonClass =
  'min-w-0 max-w-40 truncate rounded-sm font-medium text-foreground/75 no-underline transition-colors hover:text-foreground';

/** Renders a participant inside a grey-tip notice: clickable when `uin` is known, plain text for '你' / '自己' / '有人'. */
function GreyTipPerson({ chat, uin, name }: { chat: Peer; uin: number | null; name: string }) {
  if (uin === null) return <span className="shrink-0">{name}</span>;
  return (
    <PersonButton chat={chat} uin={uin} name={name} title={name} placement="bottom" className={greyTipPersonClass}>
      {name}
    </PersonButton>
  );
}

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

/** Renders the inline content of any notice segment inside a `GreyTip`. */
function NoticeContent({
  chat,
  segment,
  resolveSenderName,
  onJumpToEssence,
}: {
  chat: Peer;
  segment: NoticeSegment;
  resolveSenderName: ((uin: number) => string | undefined) | undefined;
  onJumpToEssence: (() => void) | undefined;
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

const interactiveTargetSelector = 'button, a, [role="button"], [role="slider"]';

function targetElement(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target;
  if (target instanceof Node) return target.parentElement;
  return null;
}

/** Whether the element sits inside selectable message text (and not a non-selectable island nested in it). */
function isSelectableElement(element: Element | null): boolean {
  if (!element) return false;
  const selectable = element.closest('.selectable');
  if (!selectable) return false;
  const nonSelectable = element.closest('.select-none');
  return !nonSelectable || !selectable.contains(nonSelectable);
}

/** Whether a double click on this target belongs to text selection or a control rather than replying to the row. */
function ignoresRowReply(target: EventTarget | null): boolean {
  const element = targetElement(target);
  return element !== null && (Boolean(element.closest(interactiveTargetSelector)) || isSelectableElement(element));
}

/** Rises into place; also used for the time separators above new messages. */
export const enterClass = 'animate-message-enter motion-reduce:animate-none';

export default function MessageBubble(props: Props) {
  const {
    message,
    senderMember,
    resolveSenderName,
    canMentionAll,
    onMention,
    continued,
    followed,
    separated,
    highlighted,
    entering,
    recalling,
    onJumpToReply,
    onJumpToEssence,
    onReply,
    onPlusOne,
    onToggleReaction,
    onRecall,
    onRetry,
    onDelete,
    onReedit,
    selecting = false,
    selectable = false,
    selected = false,
    marqueeSelected = false,
    onForward,
    onSelect,
    onToggleSelect,
    onPreviewResize,
  } = props;
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const [failedMenuAt, setFailedMenuAt] = useState<MenuPosition>();
  const [pickerTarget, setPickerTarget] = useState<{ kind: 'button' } | { kind: 'point'; at: MenuPosition } | null>(
    null,
  );
  const hasReactions = message.peer.scene === 'group' && message.reactions.length > 0;
  const addedReactionKeys = useMemo(
    () => new Set(message.reactions.filter((item) => item.isAdded).map((item) => reactionKey(item.code, item.type))),
    [message.reactions],
  );
  const enter = entering ? enterClass : '';
  const recall = recallNoticeParts(message, resolveSenderName);
  if (recall !== undefined) {
    return (
      <GreyTip highlighted={highlighted} className={enter}>
        <span className="inline-flex max-w-[min(100%,34rem)] items-center align-middle whitespace-nowrap">
          <GreyTipPerson chat={message.peer} uin={recall.actor.uin} name={recall.actor.name} />
          {recall.kind === 'other' ? (
            <>
              <span className="shrink-0">撤回了</span>
              <GreyTipPerson chat={message.peer} uin={recall.target.uin} name={recall.target.name} />
              <span className="shrink-0">的消息</span>
            </>
          ) : (
            <span className="shrink-0">撤回了一条消息</span>
          )}
          {onReedit && (
            <button
              type="button"
              onClick={onReedit}
              className="ml-1.5 shrink-0 cursor-pointer rounded-sm text-accent underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
            >
              重新编辑
            </button>
          )}
        </span>
      </GreyTip>
    );
  }
  const notice = noticeSegment(message);
  if (notice !== undefined) {
    return (
      <GreyTip highlighted={highlighted} className={enter}>
        <span className="inline-flex max-w-[min(100%,34rem)] items-center align-middle whitespace-nowrap">
          <NoticeContent
            chat={message.peer}
            segment={notice}
            resolveSenderName={resolveSenderName}
            onJumpToEssence={notice.type === 'group-essence' ? onJumpToEssence : undefined}
          />
        </span>
      </GreyTip>
    );
  }

  const { outgoing } = message;
  const senderName = senderMember ? memberName(senderMember) : message.sender.name;
  // A lone picture, video, super face, forward card, file card, light-app card, or voice stands with its own layout.
  const [only] = message.segments;
  const picture = message.segments.length === 1 && only && isPicture(only) ? only : undefined;
  const video = message.segments.length === 1 && only?.type === 'video' ? only : undefined;
  const superFace = message.segments.length === 1 && only && isSuperFace(only) ? only : undefined;
  const forward = message.segments.length === 1 && only?.type === 'forward' ? only : undefined;
  const file = message.segments.length === 1 && only?.type === 'file' ? only : undefined;
  const lightApp =
    message.segments.length === 1 && only?.type === 'light-app' ? parseLightApp(only.appName, only.payload) : null;
  const record = message.segments.length === 1 && only?.type === 'record' ? only : undefined;
  const standalone = Boolean(picture || video || superFace || forward || file || lightApp || record);
  const fileContext = { peer: message.peer, outgoing };
  const bubbleDim = recalling
    ? 'opacity-50 transition-opacity'
    : message.status === 'sending'
      ? 'opacity-70 transition-opacity'
      : 'transition-opacity';
  const showName = !continued && message.peer.scene === 'group';
  const onMouseDown = (event: MouseEvent) => {
    if (event.button === 0 && event.detail > 1 && !ignoresRowReply(event.target)) {
      event.preventDefault();
    }
  };
  // A double click on the row replies, except on selectable text (which selects a word) and interactive controls.
  const onDoubleClick = (event: MouseEvent) => {
    if (ignoresRowReply(event.target)) return;
    onReply?.();
  };
  const pickReaction = (code: string, type: number) => {
    if (!onToggleReaction) return;
    const isAdded = addedReactionKeys.has(reactionKey(code, type));
    if (!isAdded) recordRecentReaction(code, type);
    onToggleReaction(code, type, !isAdded);
  };
  const reactionMenu: MessageReactionMenu | undefined = onToggleReaction
    ? {
        addedKeys: addedReactionKeys,
        onReact: pickReaction,
        onOpenMore: (at) => setPickerTarget({ kind: 'point', at }),
      }
    : undefined;
  const hasFileSegment = message.segments.some((segment) => segment.type === 'file');
  const unselectableReason = hasFileSegment ? '文件消息暂不支持合并转发' : '该消息暂不支持合并转发';
  const isRowSelected = selected || marqueeSelected;
  const highlightBounds = `${separated ? '-top-1.5' : continued ? 'top-0.75' : 'top-3.5'} ${
    followed ? '-bottom-0.75' : '-bottom-1.5'
  }`;
  const rowSelect = selecting
    ? (event: MouseEvent) => {
        if (!selectable) return;
        event.preventDefault();
        event.stopPropagation();
        onToggleSelect?.(event.shiftKey);
      }
    : undefined;
  const bubbleForward = selecting ? undefined : onForward;
  const bubbleSelect = selecting ? undefined : onSelect;

  return (
    <div
      role={selecting && selectable ? 'checkbox' : undefined}
      aria-checked={selecting && selectable ? isRowSelected : undefined}
      tabIndex={selecting && selectable ? 0 : undefined}
      title={selecting && !selectable ? unselectableReason : undefined}
      onClick={rowSelect}
      onKeyDown={
        selecting && selectable
          ? (event) => {
              if (event.key === ' ' || event.key === 'Enter') {
                event.preventDefault();
                onToggleSelect?.(event.shiftKey);
              }
            }
          : undefined
      }
      onMouseDown={!selecting && onReply ? onMouseDown : undefined}
      onDoubleClick={!selecting && onReply ? onDoubleClick : undefined}
      className={`group/row relative isolate flex gap-3 px-5 outline-none ${
        separated ? 'pt-0' : continued ? 'pt-1.5' : 'pt-5'
      } ${selecting ? `select-none ${selectable ? 'cursor-pointer' : 'cursor-not-allowed opacity-55'}` : ''} ${enter}`}
    >
      {/* 2px past the bubble on each side. */}
      {highlighted && <Flash className={`-bottom-0.5 ${separated ? '-top-0.5' : continued ? 'top-1' : 'top-4.5'}`} />}
      {(isRowSelected || (selecting && selectable)) && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-0 -z-10 transition-colors ${highlightBounds} ${
            isRowSelected ? 'bg-accent-soft/45' : 'group-hover/row:bg-default-hover/45'
          } group-focus-visible/row:ring-2 group-focus-visible/row:ring-focus group-focus-visible/row:ring-inset`}
        />
      )}
      <span
        aria-hidden="true"
        className={`pointer-events-none mt-1.5 flex h-5 shrink-0 items-center justify-center overflow-hidden rounded-full border transition-[width,margin,opacity,scale,background-color,border-color] duration-220 ease-spring-gentle motion-reduce:transition-none ${
          selecting
            ? isRowSelected
              ? 'mr-0 w-5 scale-100 border-accent bg-accent text-accent-foreground opacity-100'
              : selectable
                ? 'mr-0 w-5 scale-100 border-separator bg-surface opacity-100'
                : 'mr-0 w-5 scale-100 border-separator/60 bg-default/40 opacity-100'
            : '-mr-3 w-0 scale-50 border-transparent opacity-0'
        }`}
      >
        {isRowSelected && <Check className="size-3 motion-safe:animate-pop" strokeWidth={2.5} />}
      </span>
      <div
        className={`flex min-w-0 flex-1 gap-2.5 ${outgoing ? 'flex-row-reverse' : ''} ${
          selecting ? 'pointer-events-none' : ''
        }`}
      >
        <div className="w-8 shrink-0">
          {!continued && (
            <PersonButton
              chat={message.peer}
              uin={message.sender.uin}
              name={senderName}
              placement={outgoing ? 'left top' : 'right top'}
              nudgeOnDoubleClick
              className="flex rounded-full"
            >
              <PeerAvatar peer={{ scene: 'friend', uin: message.sender.uin }} name={senderName} size="sm" />
            </PersonButton>
          )}
        </div>
        {/* At most 70% of the row, and no wider than reads comfortably at the message font size. */}
        <div className={`flex min-w-0 max-w-(--bubble-max-w) flex-col ${outgoing ? 'items-end' : 'items-start'}`}>
          {showName && (
            <div className="mb-1 flex max-w-full items-center gap-1">
              {senderMember && <MemberBadge member={senderMember} className="max-w-36" />}
              {isRobotUin(message.sender.uin) && <RobotIcon />}
              <span className="min-w-0 truncate text-muted text-xs">{senderName}</span>
            </div>
          )}
          <MessageReactionMenuContext.Provider value={selecting ? undefined : reactionMenu}>
            <div className="relative flex max-w-full">
              {/* Beside the bubble rather than in the row, so the bubble keeps its width while it sends or recalls. */}
              {outgoing && message.status === 'sending' && (
                <Spinner size="sm" className="absolute right-full bottom-2 mr-1.5" />
              )}
              {recalling && (
                <span
                  role="status"
                  title="正在撤回"
                  aria-label="正在撤回"
                  className={`absolute bottom-2 flex items-center ${outgoing ? 'right-full mr-1.5' : 'left-full ml-1.5'}`}
                >
                  <Spinner size="sm" />
                </span>
              )}
              {outgoing && message.status === 'failed' && (
                <>
                  <button
                    type="button"
                    aria-label="发送失败"
                    title="发送失败"
                    onClick={(event) => {
                      event.stopPropagation();
                      const rect = event.currentTarget.getBoundingClientRect();
                      setFailedMenuAt({ x: rect.left, y: rect.bottom + 4 });
                    }}
                    className={`absolute right-full bottom-1 mr-0.5 flex size-6 cursor-pointer items-center justify-center rounded-full text-danger outline-none press-scale hover:bg-danger/10 focus-visible:ring-2 focus-visible:ring-focus ${
                      failedMenuAt ? 'bg-danger/10' : ''
                    }`}
                  >
                    <CircleAlert className="size-4" />
                  </button>
                  <ContextMenu at={failedMenuAt} onClose={() => setFailedMenuAt(undefined)}>
                    <Dropdown.Menu
                      aria-label="发送失败操作"
                      autoFocus="first"
                      className="gap-0.5"
                      disabledKeys={onRetry ? undefined : ['retry']}
                      onAction={(key) => {
                        setFailedMenuAt(undefined);
                        if (key === 'retry') onRetry?.();
                        if (key === 'delete') onDelete?.();
                      }}
                    >
                      <ContextMenuItem id="retry" icon={<RotateCw className="size-3.5" />} label="重新发送" />
                      {onDelete && <Separator />}
                      {onDelete && (
                        <ContextMenuItem
                          id="delete"
                          variant="danger"
                          icon={<Trash2 className="size-3.5" />}
                          label="删除"
                        />
                      )}
                    </Dropdown.Menu>
                  </ContextMenu>
                </>
              )}
              {picture ? (
                <PictureView
                  segment={picture}
                  id={pictureItemId(message.id, 0)}
                  className={`rounded-(--bubble-radius) ${corners[outgoing ? 'out' : 'in'][followed ? 'joined' : 'end']} ${bubbleDim}`}
                  onReply={onReply}
                  onPlusOne={onPlusOne}
                  onForward={bubbleForward}
                  onSelect={bubbleSelect}
                  onRecall={onRecall}
                  onRetry={onRetry}
                  onDelete={onDelete}
                />
              ) : video ? (
                <VideoView
                  segment={video}
                  className={`rounded-(--bubble-radius) ${corners[outgoing ? 'out' : 'in'][followed ? 'joined' : 'end']} ${bubbleDim}`}
                  onReply={onReply}
                  onForward={bubbleForward}
                  onSelect={bubbleSelect}
                  onRecall={onRecall}
                />
              ) : superFace ? (
                <SuperFaceView
                  segment={superFace}
                  standalone
                  className={bubbleDim}
                  onReply={onReply}
                  onPlusOne={onPlusOne}
                  onForward={bubbleForward}
                  onSelect={bubbleSelect}
                  onRecall={onRecall}
                  onRetry={onRetry}
                  onDelete={onDelete}
                />
              ) : forward ? (
                <ForwardCard
                  segment={forward}
                  onReply={onReply}
                  onForward={bubbleForward}
                  onSelect={bubbleSelect}
                  onRetry={onRetry}
                  onRecall={onRecall}
                  onDelete={onDelete}
                  className={`rounded-(--bubble-radius) shadow-xs ${corners[outgoing ? 'out' : 'in'][followed ? 'joined' : 'end']} ${bubbleDim}`}
                />
              ) : file ? (
                <FileCard
                  segment={file}
                  context={fileContext}
                  onReply={onReply}
                  onRecall={onRecall}
                  className={`rounded-(--bubble-radius) shadow-xs ${corners[outgoing ? 'out' : 'in'][followed ? 'joined' : 'end']} ${bubbleDim}`}
                />
              ) : lightApp ? (
                <LightAppCard
                  card={lightApp}
                  onReply={onReply}
                  onForward={bubbleForward}
                  onSelect={bubbleSelect}
                  onRecall={onRecall}
                  className={`rounded-(--bubble-radius) shadow-xs ${corners[outgoing ? 'out' : 'in'][followed ? 'joined' : 'end']} ${bubbleDim}`}
                />
              ) : record ? (
                <VoiceMessage
                  segment={record}
                  playbackId={`voice:${message.id}:0`}
                  outgoing={outgoing}
                  onReply={onReply}
                  onForward={bubbleForward}
                  onSelect={bubbleSelect}
                  onRecall={onRecall}
                  className={`rounded-(--bubble-radius) shadow-xs ${corners[outgoing ? 'out' : 'in'][followed ? 'joined' : 'end']} ${
                    outgoing ? 'bg-bubble-out text-bubble-out-foreground' : 'bg-bubble-in text-bubble-in-foreground'
                  } ${bubbleDim}`}
                />
              ) : (
                <ContentBubble
                  message={message}
                  segments={message.segments}
                  messageKey={message.id}
                  outgoing={outgoing}
                  fileContext={fileContext}
                  markdownSource={{
                    chat: message.peer,
                    message,
                    bot: outgoing
                      ? undefined
                      : { uin: message.sender.uin, name: senderName || String(message.sender.uin) },
                  }}
                  resolveSenderName={resolveSenderName}
                  canMentionAll={canMentionAll}
                  onMention={onMention}
                  onJumpToReply={onJumpToReply}
                  onReply={onReply}
                  onPlusOne={onPlusOne}
                  onForward={bubbleForward}
                  onSelect={bubbleSelect}
                  onRecall={onRecall}
                  onRetry={onRetry}
                  onDelete={onDelete}
                  className={`${corners[outgoing ? 'out' : 'in'][followed ? 'joined' : 'end']} ${
                    outgoing ? 'bg-bubble-out text-bubble-out-foreground' : 'bg-bubble-in text-bubble-in-foreground'
                  } ${bubbleDim}`}
                />
              )}
            </div>
          </MessageReactionMenuContext.Provider>
          {!standalone && (
            <LinkPreviewList
              segments={message.segments}
              outgoing={outgoing}
              onResize={onPreviewResize}
              className={recalling ? 'opacity-50 transition-opacity' : 'transition-opacity'}
            />
          )}
          {hasReactions && (
            <ReactionBar
              peer={message.peer}
              seq={message.seq}
              reactions={message.reactions}
              outgoing={outgoing}
              canReact={!selecting && onToggleReaction !== undefined}
              addButtonRef={addButtonRef}
              resolveSenderName={resolveSenderName}
              onToggle={(code, type, isAdd) => {
                if (isAdd) recordRecentReaction(code, type);
                onToggleReaction?.(code, type, isAdd);
              }}
              onOpenPicker={() => setPickerTarget({ kind: 'button' })}
              className={recalling ? 'opacity-50 transition-opacity' : 'transition-opacity'}
            />
          )}
          {!selecting && pickerTarget && onToggleReaction && (
            <ReactionPicker
              open
              onOpenChange={(open) => {
                if (!open) setPickerTarget(null);
              }}
              {...(pickerTarget.kind === 'point'
                ? { at: pickerTarget.at }
                : { triggerRef: addButtonRef, placement: outgoing ? 'top end' : 'top start' })}
              addedKeys={addedReactionKeys}
              onSelect={pickReaction}
            />
          )}
        </div>
      </div>
    </div>
  );
}
