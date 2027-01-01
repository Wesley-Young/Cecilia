import {
  type GroupMember,
  type GroupMemberLevelInfo,
  isRobotUin,
  type MemberRole,
  memberName,
} from '@acidify/cecilia-core/model/contact';
import { type ChatMessage, noticeSegment, recallNoticeParts } from '@acidify/cecilia-core/model/message';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { summarize } from '@acidify/cecilia-core/model/segment';
import type { PluginContextMenuItem, PluginMessageBubbleAlign } from '@acidify/cecilia-plugin-sdk/ui';
import { Dropdown, Avatar as HeroAvatar, Separator, Spinner } from '@heroui/react';
import { Check, CircleAlert, RotateCw, Trash2 } from 'lucide-react';
import { type MouseEvent, type ReactNode, useMemo, useState } from 'react';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { composeRendererChain } from '@/components/ExtensionRendererChain';
import { ExtensionSlot } from '@/components/ExtensionSlot';
import Flash from '@/components/Flash';
import GreyTip, { GreyTipPerson, GreyTipStaticContext } from '@/components/GreyTip';
import { InlineKeyboardView } from '@/components/InlineKeyboardView';
import { LinkPreviewList } from '@/components/LinkPreviewList';
import MemberBadge, { RobotIcon } from '@/components/MemberBadge';
import PeerAvatar from '@/components/PeerAvatar';
import PersonButton from '@/components/PersonButton';
import { ContentBubble } from '@/components/SegmentView';
import { standaloneVisualClasses } from '@/components/standalone-style';
import {
  MessageMenuModeContext,
  type MessageMenuModeValue,
  MessageRowContext,
  type MessageRowContextValue,
} from '@/lib/extensions/message-context';
import { useMessageRowRenderers, useNoticeRenderers, useStandaloneRenderers } from '@/lib/extensions/registry';
import type {
  MessageActionHandlers,
  MessageRowBubbleActionOverrides,
  MessageRowBubbleOptions,
  StandaloneRenderContext,
} from '@/lib/extensions/types';
import { initial } from '@/lib/format';

export interface ResolvedMessageRowActions extends MessageActionHandlers {
  onJumpToReply?: () => void;
}

export type ResolveMessageRowActions = (
  message: ChatMessage,
  options: { forceBubble: boolean },
) => ResolvedMessageRowActions;

interface Props {
  message: ChatMessage;
  /** Group member record of the sender, when known; absent in friend chats or before the member list loads. */
  senderMember: GroupMember | undefined;
  /** Group member level/title visibility settings for message bubble badges, when known. */
  memberLevelInfo?: GroupMemberLevelInfo | undefined;
  /** Resolves a member's current display name in group chats, for reply quotes and recall tips. */
  resolveSenderName: ((uin: number) => string | undefined) | undefined;
  /** Whether the current user may mention everyone (`@全体成员`) in this group. */
  canMentionAll: boolean;
  /** Whether the account is currently online (used for interactive controls such as inline keyboard callbacks). */
  online?: boolean;
  /** Signed-in account UIN (used to evaluate inline keyboard user-permission restrictions). */
  selfUin?: number;
  /** Signed-in account role in the current group (used to evaluate manager-only inline keyboard buttons). */
  selfRole?: MemberRole;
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
  /** Resolves built-in bubble actions against the effective rendered message (supports row renderer overrides). */
  resolveActions: ResolveMessageRowActions;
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
  /** Toggles selection of this message while multi-select mode is active. */
  onToggleSelect?: ((shiftKey: boolean) => void) | undefined;
  /** Called when dynamic content in this row (link preview or voice transcript) grows so the list stays scrolled cleanly. */
  onPreviewResize?: (element?: HTMLElement | null) => void;
}

const interactiveTargetSelector = 'button, a, [role="button"], [role="slider"]';

function targetElement(target: EventTarget | null) {
  if (target instanceof Element) return target;
  if (target instanceof Node) return target.parentElement;
  return null;
}

/** Whether the element sits inside selectable message text (and not a non-selectable island nested in it). */
function isSelectableElement(element: Element | null) {
  if (!element) return false;
  const selectable = element.closest('.selectable');
  if (!selectable) return false;
  const nonSelectable = element.closest('.select-none');
  return !nonSelectable || !selectable.contains(nonSelectable);
}

/** Whether a double click on this target belongs to text selection or a control rather than replying to the row. */
function ignoresRowReply(target: EventTarget | null) {
  const element = targetElement(target);
  return element !== null && (Boolean(element.closest(interactiveTargetSelector)) || isSelectableElement(element));
}

/** Rises into place; also used for the time separators above new messages. */
export const enterClass = 'animate-message-enter motion-reduce:animate-none';

function StaticMessageAvatar({
  message,
  senderName,
  avatarUrl,
  avatarFallback,
  avatar,
}: {
  message: ChatMessage;
  senderName: string;
  avatarUrl?: string | null;
  avatarFallback?: ReactNode;
  avatar?: ReactNode;
}) {
  const [brokenSrc, setBrokenSrc] = useState<string>();
  if (avatar !== undefined) return avatar;
  const trimmedUrl = avatarUrl?.trim() || undefined;
  const showCustomImage = Boolean(trimmedUrl) && brokenSrc !== trimmedUrl;
  if (trimmedUrl) {
    return (
      <HeroAvatar size="sm" color="accent" variant="soft" className="shrink-0">
        {showCustomImage ? (
          <HeroAvatar.Image
            src={trimmedUrl}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setBrokenSrc(trimmedUrl)}
          />
        ) : null}
        <HeroAvatar.Fallback>{avatarFallback ?? initial(senderName)}</HeroAvatar.Fallback>
      </HeroAvatar>
    );
  }
  if (message.peer.scene === 'dataline' && !message.outgoing) {
    return <PeerAvatar peer={message.peer} name={senderName} size="sm" />;
  }
  if (message.sender.uin > 0) {
    return <PeerAvatar peer={{ scene: 'friend', uin: message.sender.uin }} name={senderName} size="sm" />;
  }
  return (
    <HeroAvatar size="sm" color="accent" variant="soft" className="shrink-0">
      <HeroAvatar.Fallback>{avatarFallback ?? initial(senderName)}</HeroAvatar.Fallback>
    </HeroAvatar>
  );
}

export interface MessageBubbleRowProps extends Props {
  /** Stable key used for media gallery and voice playback ids (defaults to `message.id`). */
  messageKey?: string | number;
  /** Whether `message.peer` is a real conversation peer suitable for file downloads and markdown command context. */
  hasFilePeer?: boolean;
  /** Optional fallback peer used only for file download / nested-forward context when `hasFilePeer` is false. */
  filePeer?: Peer;
  /** Optional key passed to `Flash` so repeated highlights on the same row restart the animation cleanly. */
  highlightKey?: string | number;
  /** Renders in non-chat preview mode: static avatars, no host `menu.message` / reactions, and explicit custom slots. */
  staticMode?: boolean;
  /** `'chat'` aligns outgoing messages right; `'left'` aligns all messages left (like the forward viewer). */
  align?: PluginMessageBubbleAlign;
  /** Whether to show the avatar column (defaults to `true`). */
  showAvatar?: boolean;
  /** Optional explicit override for showing the sender header above the bubble. */
  showSenderName?: boolean;
  /** Optional explicit display name override. */
  senderNameOverride?: string;
  /** Optional custom avatar URL override for static mode. */
  avatarUrl?: string | null;
  /** Optional custom avatar fallback content for static mode. */
  avatarFallback?: ReactNode;
  /** Optional custom avatar element for static mode. */
  avatar?: ReactNode;
  /** Optional custom badges rendered inline in the sender header in static mode. */
  headerBadges?: ReactNode;
  /** Optional custom content anchored beside the bubble in static mode. */
  beside?: ReactNode;
  /** Whether to render below-bubble preview slots in static mode (defaults to `true`). */
  showLinkPreviews?: boolean;
  /** Whether to render read-only reaction pills below the bubble in static mode (defaults to `false`). */
  showReactions?: boolean;
  /** Optional custom context menu items appended in static mode. */
  menuItems?: readonly PluginContextMenuItem[];
  /** Optional top spacing override; when omitted, derives from `separated` and `continued`. */
  topSpacing?: 'none' | 'continued' | 'group';
  /** Horizontal padding class applied to the row root (defaults to `'px-5'`). */
  rowPaddingClassName?: string;
  /** Extra classes appended to the row root. */
  className?: string;
  forceBubble?: boolean;
  dimmed?: boolean;
  actionOverrides?: MessageRowBubbleActionOverrides;
}

export function MessageBubbleRow(props: MessageBubbleRowProps) {
  const {
    message,
    messageKey = message.id,
    hasFilePeer = true,
    filePeer,
    highlightKey,
    staticMode = false,
    align = 'chat',
    showAvatar = true,
    showSenderName,
    senderNameOverride,
    avatarUrl,
    avatarFallback,
    avatar,
    headerBadges,
    beside,
    showLinkPreviews = true,
    showReactions = false,
    menuItems,
    topSpacing,
    rowPaddingClassName = 'px-5',
    className = '',
    senderMember,
    memberLevelInfo,
    resolveSenderName,
    canMentionAll,
    online = true,
    selfUin,
    selfRole,
    onMention,
    continued,
    followed,
    separated,
    highlighted,
    entering,
    recalling,
    resolveActions,
    onReedit,
    selecting = false,
    selectable = false,
    selected = false,
    marqueeSelected = false,
    onToggleSelect,
    onPreviewResize,
    forceBubble = false,
    dimmed = false,
    actionOverrides,
  } = props;
  const [failedMenuAt, setFailedMenuAt] = useState<MenuPosition>();
  const { outgoing } = message;
  const visualOutgoing = align === 'left' ? false : outgoing;
  const enter = entering ? enterClass : '';
  const recall = forceBubble ? undefined : recallNoticeParts(message, resolveSenderName);
  const notice = forceBubble || recall !== undefined ? undefined : noticeSegment(message);
  const resolvedActions = resolveActions(message, { forceBubble });
  const resolveAction = (key: keyof MessageActionHandlers) => {
    const override = actionOverrides?.[key];
    if (override === false) return undefined;
    return override ?? resolvedActions[key];
  };
  const onJumpToReply = resolvedActions.onJumpToReply;
  const onReply = resolveAction('onReply');
  const onForward = resolveAction('onForward');
  const onSelect = resolveAction('onSelect');
  const onRecall = resolveAction('onRecall');
  const onRetry = resolveAction('onRetry');
  const onDelete = resolveAction('onDelete');
  const effectiveSenderMember =
    senderMember && (message.sender.uin <= 0 || senderMember.uin === message.sender.uin) ? senderMember : undefined;
  const noticeRenderers = useNoticeRenderers(notice);
  const { cornerClassName, dimClassName: bubbleDim } = standaloneVisualClasses({
    outgoing: visualOutgoing,
    grouped: followed,
    status: message.status,
    recalling,
  });
  const effectiveFilePeer = hasFilePeer ? message.peer : filePeer && filePeer.uin > 0 ? filePeer : undefined;
  const fileContext = effectiveFilePeer ? { peer: effectiveFilePeer, outgoing } : undefined;
  const bubbleForward = selecting ? undefined : onForward;
  const bubbleSelect = selecting ? undefined : onSelect;
  const [only] = message.segments;
  const standaloneCtx: StandaloneRenderContext | undefined =
    recall === undefined && notice === undefined && message.segments.length === 1 && only
      ? {
          message,
          messageKey,
          segment: only,
          outgoing: visualOutgoing,
          grouped: followed,
          status: message.status,
          recalling,
          fileContext,
          actions: {
            onReply,
            onForward: bubbleForward,
            onSelect: bubbleSelect,
            onRecall,
            onRetry,
            onDelete,
          },
          renderDefault: () => null,
        }
      : undefined;
  const standaloneRenderers = useStandaloneRenderers(standaloneCtx?.segment, standaloneCtx);
  const rowContext = useMemo<MessageRowContextValue | undefined>(
    () => (staticMode || selecting ? undefined : { message, recalling, onContentResize: onPreviewResize }),
    [staticMode, selecting, message, recalling, onPreviewResize],
  );
  const menuMode = useMemo<MessageMenuModeValue | undefined>(
    () =>
      staticMode
        ? {
            includeExtensionMenu: false,
            ...(menuItems && menuItems.length > 0 ? { customMenuItems: menuItems } : {}),
          }
        : undefined,
    [staticMode, menuItems],
  );

  if (recall !== undefined) {
    const recallTip = (
      <GreyTip highlighted={highlighted} className={`${enter} ${className}`}>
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
    return staticMode ? <GreyTipStaticContext value={true}>{recallTip}</GreyTipStaticContext> : recallTip;
  }
  if (notice !== undefined) {
    const fallbackNotice = () => <span className="truncate">{summarize([notice])}</span>;
    const noticeTip = (
      <GreyTip highlighted={highlighted} className={`${enter} ${className}`}>
        <span className="inline-flex max-w-[min(100%,34rem)] items-center align-middle whitespace-nowrap">
          {noticeRenderers.length > 0
            ? composeRendererChain(
                noticeRenderers,
                (entry, renderDefault) =>
                  entry.renderer.render({
                    chat: message.peer,
                    segment: notice,
                    resolveSenderName,
                    renderDefault,
                  }),
                fallbackNotice,
              )
            : fallbackNotice()}
        </span>
      </GreyTip>
    );
    return staticMode ? <GreyTipStaticContext value={true}>{noticeTip}</GreyTipStaticContext> : noticeTip;
  }

  const senderName =
    senderNameOverride ??
    (message.peer.scene === 'group' ? resolveSenderName?.(message.sender.uin) : undefined) ??
    (effectiveSenderMember ? memberName(effectiveSenderMember) : message.sender.name);
  const standalone = standaloneRenderers.length > 0 && standaloneCtx !== undefined;
  const resolvedShowName =
    showSenderName !== undefined
      ? showSenderName
      : align === 'left'
        ? Boolean(senderName)
        : message.peer.scene === 'group';
  const showName = !continued && resolvedShowName;
  const effectiveTopSpacing = topSpacing ?? (separated ? 'none' : continued ? 'continued' : 'group');
  const rowTopClass = effectiveTopSpacing === 'none' ? 'pt-0' : effectiveTopSpacing === 'continued' ? 'pt-1.5' : 'pt-5';
  const flashTopClass =
    effectiveTopSpacing === 'none' ? '-top-0.5' : effectiveTopSpacing === 'continued' ? 'top-1' : 'top-4.5';
  const hasFailedMenu = Boolean(onRetry || onDelete);
  const statusSideClass = visualOutgoing ? 'right-full mr-1.5' : 'left-full ml-1.5';
  const failedSideClass = visualOutgoing ? 'right-full mr-0.5' : 'left-full ml-0.5';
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
  const bubbleMaxWidthClass =
    align === 'left' ? 'max-w-[min(80%,calc(var(--message-font-size)*41))]' : 'max-w-(--bubble-max-w)';
  const inlineKeyboard =
    message.inlineKeyboard && message.inlineKeyboard.rows.length > 0 ? message.inlineKeyboard : undefined;
  const hasVisibleBubble =
    standalone ||
    !inlineKeyboard ||
    message.segments.some((segment) => segment.type !== 'text' || segment.text.length > 0);
  const inlineKeyboardBot =
    !outgoing && message.sender.uin > 0
      ? { uin: message.sender.uin, name: senderName || String(message.sender.uin) }
      : undefined;

  const bubbleBody = (
    <div className="relative flex max-w-full">
      {/* Beside the bubble rather than in the row, so the bubble keeps its width while it sends or recalls. */}
      {outgoing && message.status === 'sending' && (
        <Spinner size="sm" className={`absolute bottom-2 ${statusSideClass}`} />
      )}
      {recalling && (
        <span
          role="status"
          title="正在撤回"
          aria-label="正在撤回"
          className={`absolute bottom-2 flex items-center ${statusSideClass}`}
        >
          <Spinner size="sm" />
        </span>
      )}
      {outgoing &&
        message.status === 'failed' &&
        (hasFailedMenu ? (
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
              className={`absolute bottom-1 flex size-6 cursor-pointer items-center justify-center rounded-full text-danger outline-none press-scale hover:bg-danger/10 focus-visible:ring-2 focus-visible:ring-focus ${failedSideClass} ${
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
                  <ContextMenuItem id="delete" variant="danger" icon={<Trash2 className="size-3.5" />} label="删除" />
                )}
              </Dropdown.Menu>
            </ContextMenu>
          </>
        ) : (
          <span
            role="img"
            aria-label="发送失败"
            title="发送失败"
            className={`absolute bottom-1 flex size-6 items-center justify-center text-danger ${failedSideClass}`}
          >
            <CircleAlert className="size-4" />
          </span>
        ))}
      <div
        className={`absolute bottom-1.5 flex items-center gap-1.5 whitespace-nowrap empty:hidden ${
          visualOutgoing ? 'right-full mr-2 flex-row-reverse' : 'left-full ml-2'
        }`}
      >
        {staticMode ? (
          beside
        ) : (
          <ExtensionSlot
            name="message.beside"
            props={{
              message,
              outgoing,
              selecting,
              recalling,
              resolveSenderName,
            }}
          />
        )}
      </div>
      <div className={`flex min-w-0 max-w-full transition-opacity ${dimmed && !recalling ? 'opacity-50' : ''}`}>
        {standalone && standaloneCtx ? (
          composeRendererChain(
            standaloneRenderers,
            (entry, renderDefault) => entry.renderer.render({ ...standaloneCtx, renderDefault }),
            () => null,
          )
        ) : (
          <ContentBubble
            message={message}
            segments={message.segments}
            messageKey={messageKey}
            outgoing={visualOutgoing}
            fileContext={fileContext}
            markdownSource={
              hasFilePeer
                ? {
                    chat: message.peer,
                    message,
                    bot: outgoing
                      ? undefined
                      : { uin: message.sender.uin, name: senderName || String(message.sender.uin) },
                  }
                : undefined
            }
            resolveSenderName={resolveSenderName}
            canMentionAll={canMentionAll}
            onMention={onMention}
            onJumpToReply={onJumpToReply}
            onReply={onReply}
            onForward={bubbleForward}
            onSelect={bubbleSelect}
            onRecall={onRecall}
            onRetry={onRetry}
            onDelete={onDelete}
            className={`${cornerClassName} ${
              visualOutgoing ? 'bg-bubble-out text-bubble-out-foreground' : 'bg-bubble-in text-bubble-in-foreground'
            } ${bubbleDim}`}
          />
        )}
      </div>
    </div>
  );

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
      className={`group/row relative isolate flex gap-3 outline-none ${rowPaddingClassName} ${rowTopClass} ${
        selecting ? `select-none ${selectable ? 'cursor-pointer' : 'cursor-not-allowed opacity-55'}` : ''
      } ${enter} ${className}`}
    >
      {/* 2px past the bubble on each side. */}
      {highlighted && <Flash key={highlightKey} className={`-bottom-0.5 ${flashTopClass}`} />}
      {!staticMode && (isRowSelected || (selecting && selectable)) && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-0 -z-10 transition-colors ${highlightBounds} ${
            isRowSelected ? 'bg-accent-soft/45' : 'group-hover/row:bg-default-hover/45'
          } group-focus-visible/row:ring-2 group-focus-visible/row:ring-focus group-focus-visible/row:ring-inset`}
        />
      )}
      {!staticMode && (
        <span
          aria-hidden="true"
          className={`pointer-events-none mt-1.5 flex h-5 shrink-0 items-center justify-center overflow-hidden rounded-full border transition-[width,margin,opacity,scale,background-color,border-color] motion-reduce:transition-none ${
            selecting
              ? `mr-0 w-5 scale-100 opacity-100 duration-220 ease-spring-gentle ${
                  isRowSelected
                    ? 'border-accent bg-accent text-accent-foreground'
                    : selectable
                      ? 'border-separator bg-surface'
                      : 'border-separator/60 bg-default/40'
                }`
              : '-mr-3 w-0 scale-50 border-transparent opacity-0 duration-160 ease-exit'
          }`}
        >
          {isRowSelected && <Check className="size-3 motion-safe:animate-pop" strokeWidth={2.5} />}
        </span>
      )}
      <div
        className={`flex min-w-0 flex-1 gap-2.5 ${visualOutgoing ? 'flex-row-reverse' : ''} ${
          selecting ? 'pointer-events-none' : ''
        }`}
      >
        {showAvatar && (
          <div className={`w-8 shrink-0 transition-opacity ${dimmed ? 'opacity-50' : ''}`}>
            {!continued &&
              (staticMode ? (
                <StaticMessageAvatar
                  message={message}
                  senderName={senderName}
                  avatarUrl={avatarUrl}
                  avatarFallback={avatarFallback}
                  avatar={avatar}
                />
              ) : message.peer.scene === 'dataline' && !outgoing ? (
                <PeerAvatar peer={message.peer} name={senderName} size="sm" />
              ) : (
                <PersonButton
                  chat={message.peer}
                  uin={message.sender.uin}
                  name={senderName}
                  placement={outgoing ? 'left top' : 'right top'}
                  nudgeOnDoubleClick={message.peer.scene !== 'dataline'}
                  className="flex rounded-full"
                >
                  <PeerAvatar peer={{ scene: 'friend', uin: message.sender.uin }} name={senderName} size="sm" />
                </PersonButton>
              ))}
          </div>
        )}
        {/* At most 70% of the row, and no wider than reads comfortably at the message font size. */}
        <div className={`flex min-w-0 ${bubbleMaxWidthClass} flex-col ${visualOutgoing ? 'items-end' : 'items-start'}`}>
          {showName && (
            <div
              className={`mb-1 flex max-w-full items-center gap-1 empty:hidden transition-opacity ${dimmed ? 'opacity-50' : ''}`}
            >
              {effectiveSenderMember && (
                <MemberBadge
                  member={effectiveSenderMember}
                  levelInfo={memberLevelInfo}
                  interactive={!selecting}
                  popoverPlacement={visualOutgoing ? 'bottom end' : 'bottom start'}
                  className="max-w-36"
                />
              )}
              {message.sender.uin > 0 && isRobotUin(message.sender.uin) && <RobotIcon />}
              {senderName && <span className="min-w-0 truncate text-muted text-xs">{senderName}</span>}
              {staticMode ? headerBadges : <ExtensionSlot name="message.header.badges" props={{ message, outgoing }} />}
            </div>
          )}
          <MessageRowContext.Provider value={rowContext}>
            <div className={`flex max-w-full flex-col ${visualOutgoing ? 'items-end' : 'items-start'}`}>
              {hasVisibleBubble &&
                (menuMode ? (
                  <MessageMenuModeContext.Provider value={menuMode}>{bubbleBody}</MessageMenuModeContext.Provider>
                ) : (
                  bubbleBody
                ))}
              {inlineKeyboard && (
                <InlineKeyboardView
                  keyboard={inlineKeyboard}
                  message={message}
                  bot={inlineKeyboardBot}
                  interactive={!staticMode && !selecting && !recalling && hasFilePeer}
                  online={online}
                  selfUin={selfUin}
                  selfRole={selfRole}
                  className={`${hasVisibleBubble ? 'mt-1.5' : ''} w-full ${
                    recalling || dimmed ? 'opacity-50 transition-opacity' : 'transition-opacity'
                  }`}
                />
              )}
            </div>
          </MessageRowContext.Provider>
          {(staticMode ? showLinkPreviews || showReactions : showLinkPreviews) && (
            <LinkPreviewList
              message={message}
              segments={message.segments}
              outgoing={visualOutgoing}
              standalone={standalone}
              selecting={selecting || staticMode}
              recalling={recalling}
              resolveSenderName={resolveSenderName}
              includeLinkPreviews={staticMode ? showLinkPreviews : true}
              includeReactions={staticMode ? showReactions : true}
              onResize={onPreviewResize}
              className={recalling || dimmed ? 'opacity-50 transition-opacity' : 'transition-opacity'}
            />
          )}
        </div>
      </div>
    </div>
  );
}

export default function MessageBubble(props: Props) {
  const rowRenderers = useMessageRowRenderers(props.message);
  if (rowRenderers.length === 0) {
    return <MessageBubbleRow {...props} />;
  }
  const renderDefaultRow = () => <MessageBubbleRow {...props} />;
  const renderBubble = (options?: MessageRowBubbleOptions) => (
    <MessageBubbleRow
      {...props}
      message={options?.message ?? props.message}
      continued={options?.continued ?? props.continued}
      followed={options?.followed ?? props.followed}
      forceBubble
      dimmed={options?.dimmed}
      actionOverrides={options?.actions}
    />
  );
  return composeRendererChain(
    rowRenderers,
    (entry, renderDefault) =>
      entry.renderer.render({
        message: props.message,
        outgoing: props.message.outgoing,
        continued: props.continued,
        followed: props.followed,
        separated: props.separated,
        selecting: props.selecting ?? false,
        recalling: props.recalling,
        highlighted: props.highlighted,
        resolveSenderName: props.resolveSenderName,
        renderDefault,
        renderBubble,
      }),
    renderDefaultRow,
  );
}
