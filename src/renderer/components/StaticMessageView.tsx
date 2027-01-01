import { type ChatMessage, noticeSegment, recallNoticeParts } from '@acidify/cecilia-core/model/message';
import { type Peer, peerKey } from '@acidify/cecilia-core/model/peer';
import type {
  PluginMessageBubbleAlign,
  PluginMessageBubbleMessage,
  PluginMessageBubbleProps,
  PluginMessageListProps,
  PluginMessageTimeSeparatorProps,
} from '@acidify/cecilia-plugin-sdk/ui';
import { Button } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { Undo2 } from 'lucide-react';
import {
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';

import { collectPictures, ImageViewerProvider } from '@/components/ImageViewer';
import { MessageBubbleRow, type ResolveMessageRowActions } from '@/components/MessageBubble';
import { messageTime } from '@/lib/format';
import { getReducedMotion } from '@/lib/media';
import { displayMemberName, useGroupFriendRemarks } from '@/lib/members';
import { core, queryClient } from '@/lib/rpc';

/** A time separator appears when this much passes between two messages (matches main chat). */
const separatorGap = 5 * 60;
/** Matches `--animate-flash` duration in `styles.css`. */
const highlightDuration = 1500;
/** Query parameters commonly used purely for CDN cache-busting rather than user identity. */
const volatileAvatarParams = ['t', '_t', 'ts', 'timestamp'];
const fallbackPeer: Peer = { scene: 'friend', uin: 0 };

function joinClass(...parts: (string | undefined | false)[]) {
  const joined = parts.filter(Boolean).join(' ');
  return joined || undefined;
}

function normalizeAvatarKey(avatarUrl: string | null | undefined) {
  const trimmed = avatarUrl?.trim() ?? '';
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    for (const key of volatileAvatarParams) parsed.searchParams.delete(key);
    parsed.searchParams.sort();
    return parsed.href;
  } catch {
    return trimmed;
  }
}

function isElementVisibleInContainer(container: HTMLElement | null, element: HTMLElement) {
  const elementRect = element.getBoundingClientRect();
  if (container) {
    const containerRect = container.getBoundingClientRect();
    return elementRect.top >= containerRect.top && elementRect.bottom <= containerRect.bottom;
  }
  return elementRect.top >= 0 && elementRect.bottom <= window.innerHeight;
}

function normalizePluginMessage(input: PluginMessageBubbleMessage, fallbackId: number) {
  const hasFilePeer = Boolean(input.peer && input.peer.uin > 0);
  const message: ChatMessage = {
    id: typeof input.id === 'number' ? input.id : fallbackId,
    peer: input.peer ?? fallbackPeer,
    seq: input.seq ?? null,
    anchorSeq: null,
    time: input.time ?? 0,
    sender: {
      uin: input.sender?.uin ?? 0,
      name: input.sender?.name ?? '',
    },
    segments: [...input.segments],
    status: input.status ?? 'sent',
    outgoing: input.outgoing ?? false,
    recalledBy: input.recalledBy ?? null,
    reactions: input.reactions ? [...input.reactions] : [],
    ...(input.inlineKeyboard ? { inlineKeyboard: input.inlineKeyboard } : {}),
  };
  return { message, hasFilePeer };
}

function isGreyTipRow(message: ChatMessage, forceBubble: boolean) {
  if (forceBubble) return false;
  return recallNoticeParts(message) !== undefined || noticeSegment(message) !== undefined;
}

function sameMessageSender(
  previous: { raw: PluginMessageBubbleMessage; message: ChatMessage },
  current: { raw: PluginMessageBubbleMessage; message: ChatMessage },
  align: PluginMessageBubbleAlign,
): boolean {
  if (align === 'chat' && previous.message.outgoing !== current.message.outgoing) return false;
  const prevGroupKey = previous.raw.sender?.groupKey;
  const currGroupKey = current.raw.sender?.groupKey;
  if (prevGroupKey === null || currGroupKey === null) return false;
  if (prevGroupKey !== undefined || currGroupKey !== undefined) {
    return Boolean(prevGroupKey && currGroupKey && prevGroupKey === currGroupKey);
  }
  const prevUin = previous.message.sender.uin;
  const currUin = current.message.sender.uin;
  if (prevUin > 0 && currUin > 0) return prevUin === currUin;
  if (prevUin > 0 || currUin > 0) return false;
  const prevName = previous.message.sender.name.trim();
  const currName = current.message.sender.name.trim();
  if (!prevName || prevName !== currName) return false;
  const prevAvatar = normalizeAvatarKey(previous.raw.sender?.avatarUrl);
  const currAvatar = normalizeAvatarKey(current.raw.sender?.avatarUrl);
  if (prevAvatar && currAvatar) return prevAvatar === currAvatar;
  return !prevAvatar && !currAvatar;
}

function replyPeerScope(peer: Peer | undefined) {
  return peer && peer.uin > 0 ? peerKey(peer) : '';
}

function replySeqKey(scope: string, seq: number) {
  return `${scope}:${seq}`;
}

/** Cecilia's standard centered message timestamp divider for read-only message lists. */
export function MessageTimeSeparator({ time, className }: PluginMessageTimeSeparatorProps) {
  return (
    <p className={joinClass('px-5 pt-5 pb-3 text-center text-[11px] text-muted', className)}>{messageTime(time)}</p>
  );
}

/**
 * Shared read-only message row component used both by host non-chat surfaces and bridged to
 * `@acidify/cecilia-plugin-sdk/ui` as `MessageBubble`.
 */
export function StaticMessageBubble({
  message: input,
  messageKey,
  filePeer,
  senderMember,
  senderName,
  avatarUrl,
  avatarFallback,
  avatar,
  showAvatar = true,
  showSenderName,
  resolveSenderName,
  continued,
  followed,
  separated,
  highlighted = false,
  dimmed = false,
  forceBubble = false,
  align = 'chat',
  showLinkPreviews = true,
  showReactions = false,
  onJumpToReply,
  headerBadges,
  beside,
  menuItems,
  className,
}: PluginMessageBubbleProps) {
  const reactId = useId();
  const { message, hasFilePeer } = useMemo(() => normalizePluginMessage(input, 0), [input]);
  const groupUin = message.peer.scene === 'group' && message.peer.uin > 0 ? message.peer.uin : undefined;
  // Passively subscribe to any already-cached group member list without issuing unsolicited RPCs.
  const cachedMembers = useQuery({
    ...core.contacts.members.queryOptions({ group: groupUin ?? 0 }),
    enabled: false,
  });
  const cachedMemberLevelInfo = useQuery({
    ...core.contacts.memberLevelInfo.queryOptions({ group: groupUin ?? 0 }),
    enabled: false,
  });
  const cachedMemberMap = useMemo(() => {
    if (groupUin === undefined || !cachedMembers.data) return undefined;
    return new Map(cachedMembers.data.map((member) => [member.uin, member] as const));
  }, [groupUin, cachedMembers.data]);
  const friendRemarks = useGroupFriendRemarks(groupUin !== undefined);
  const resolvedSenderMember =
    senderMember ?? (message.sender.uin > 0 ? cachedMemberMap?.get(message.sender.uin) : undefined);
  const resolvedSenderNameFn = useMemo(() => {
    if (resolveSenderName && cachedMemberMap) {
      return (uin: number) => {
        const direct = resolveSenderName(uin);
        if (direct !== undefined) return direct;
        const member = cachedMemberMap.get(uin);
        return member ? displayMemberName(member, friendRemarks) : undefined;
      };
    }
    if (resolveSenderName) return resolveSenderName;
    if (cachedMemberMap) {
      return (uin: number) => {
        const member = cachedMemberMap.get(uin);
        return member ? displayMemberName(member, friendRemarks) : undefined;
      };
    }
    return undefined;
  }, [resolveSenderName, cachedMemberMap, friendRemarks]);

  const effectiveMessageKey = messageKey ?? input.id ?? reactId;
  const effectiveAvatarUrl = avatarUrl !== undefined ? avatarUrl : input.sender?.avatarUrl;
  const effectiveAvatarFallback = avatarFallback !== undefined ? avatarFallback : input.sender?.avatarFallback;
  const topSpacing =
    separated === true
      ? 'none'
      : continued === true
        ? 'continued'
        : continued === false || separated === false
          ? 'group'
          : 'none';

  const resolveActions = useCallback<ResolveMessageRowActions>(
    (effectiveMessage) => {
      if (!onJumpToReply) return {};
      const reply = effectiveMessage.segments.find((segment) => segment.type === 'reply');
      if (!reply || !Number.isInteger(reply.seq) || reply.seq <= 0) return {};
      return { onJumpToReply: () => onJumpToReply(reply.seq) };
    },
    [onJumpToReply],
  );

  return (
    <MessageBubbleRow
      message={message}
      messageKey={effectiveMessageKey}
      hasFilePeer={hasFilePeer}
      filePeer={filePeer}
      staticMode
      align={align}
      showAvatar={showAvatar}
      showSenderName={showSenderName}
      senderNameOverride={senderName}
      avatarUrl={effectiveAvatarUrl}
      avatarFallback={effectiveAvatarFallback}
      avatar={avatar}
      headerBadges={headerBadges}
      beside={beside}
      showLinkPreviews={showLinkPreviews}
      showReactions={showReactions}
      menuItems={menuItems}
      topSpacing={topSpacing}
      rowPaddingClassName=""
      className={className}
      senderMember={resolvedSenderMember}
      memberLevelInfo={groupUin !== undefined ? cachedMemberLevelInfo.data : undefined}
      resolveSenderName={resolvedSenderNameFn}
      canMentionAll={false}
      onMention={undefined}
      continued={continued ?? false}
      followed={followed ?? false}
      separated={separated ?? false}
      highlighted={highlighted}
      entering={false}
      recalling={false}
      resolveActions={resolveActions}
      onReedit={undefined}
      forceBubble={forceBubble}
      dimmed={dimmed}
    />
  );
}

interface ListMessageRow {
  kind: 'message';
  key: string;
  index: number;
  raw: PluginMessageBubbleMessage;
  message: ChatMessage;
  hasFilePeer: boolean;
  isGreyTip: boolean;
  replyTargetKey?: string;
  replySeq?: number;
  continued: boolean;
  followed: boolean;
  separated: boolean;
}

type ListRow = { kind: 'time'; key: string; time: number } | ListMessageRow;

function buildListRows(
  messages: readonly PluginMessageBubbleMessage[],
  options: {
    showTimeSeparators: boolean;
    groupMessages: boolean;
    forceBubble: boolean;
    align: PluginMessageBubbleAlign;
  },
): ListRow[] {
  const normalized = messages.map((raw, index) => ({
    raw,
    index,
    ...normalizePluginMessage(raw, -(index + 1)),
  }));

  const seenKeys = new Set<string>();
  const keys = normalized.map(({ raw, index }) => {
    const base = raw.id !== undefined ? `msg:${String(raw.id)}` : `msg:idx:${index}`;
    const key = seenKeys.has(base) ? `${base}:${index}` : base;
    seenKeys.add(key);
    return key;
  });

  const anyKeyBySeq = new Map<string, string>();
  for (const [index, entry] of normalized.entries()) {
    const seq = entry.message.seq;
    const key = keys[index];
    if (seq !== null && seq > 0 && key) {
      const scoped = replySeqKey(replyPeerScope(entry.raw.peer), seq);
      if (!anyKeyBySeq.has(scoped)) anyKeyBySeq.set(scoped, key);
    }
  }

  const rows: ListRow[] = [];
  const seenKeyBySeq = new Map<string, string>();
  let previous: ListMessageRow | undefined;
  let previousTime: number | undefined;

  for (const [index, entry] of normalized.entries()) {
    const key = keys[index] ?? `msg:idx:${index}`;
    const hasTime = entry.message.time > 0;
    const separated =
      options.showTimeSeparators &&
      hasTime &&
      (previousTime === undefined || Math.abs(entry.message.time - previousTime) > separatorGap);
    if (separated) {
      rows.push({ kind: 'time', key: `time:${key}`, time: entry.message.time });
    }
    if (hasTime) previousTime = entry.message.time;

    const greyTip = isGreyTipRow(entry.message, options.forceBubble);
    const reply = entry.message.segments.find((segment) => segment.type === 'reply');
    let replyTargetKey: string | undefined;
    let replySeq: number | undefined;
    if (reply && Number.isInteger(reply.seq) && reply.seq > 0) {
      replySeq = reply.seq;
      const scoped = replySeqKey(replyPeerScope(entry.raw.peer), reply.seq);
      const target = seenKeyBySeq.get(scoped) ?? anyKeyBySeq.get(scoped);
      if (target && target !== key) replyTargetKey = target;
    }

    const continued =
      options.groupMessages &&
      !separated &&
      !greyTip &&
      previous !== undefined &&
      !previous.isGreyTip &&
      sameMessageSender(previous, entry, options.align);
    if (continued && previous) previous.followed = true;

    previous = {
      kind: 'message',
      key,
      index,
      raw: entry.raw,
      message: entry.message,
      hasFilePeer: entry.hasFilePeer,
      isGreyTip: greyTip,
      replyTargetKey,
      replySeq,
      continued,
      followed: false,
      separated,
    };
    rows.push(previous);
    if (entry.message.seq !== null && entry.message.seq > 0) {
      seenKeyBySeq.set(replySeqKey(replyPeerScope(entry.raw.peer), entry.message.seq), key);
    }
  }

  return rows;
}

/** Host-only extensions to `StaticMessageList` (not exposed on `@acidify/cecilia-plugin-sdk/ui`). */
export interface HostStaticMessageListProps extends PluginMessageListProps {
  /** Optional content rendered above the message rows inside the scroll container (`showReturnToOrigin` mode). */
  topSlot?: ReactNode;
  /** Optional content rendered below the message rows inside the scroll container (`showReturnToOrigin` mode). */
  bottomSlot?: ReactNode;
  /** Optional ref to the internal scroll container when `showReturnToOrigin` is enabled. */
  scrollContainerRef?: Ref<HTMLDivElement>;
  /** Enables double-click and right-click reply actions on eligible message bubbles. */
  onReply?: (message: ChatMessage) => void;
  /** Whether `@全体成员` is allowed for interactive mention segments. */
  canMentionAll?: boolean;
  /** Inserts a mention into an adjacent composer when an `@` segment is clicked. */
  onMention?: (uin: number | null, name: string) => void;
}

/**
 * Shared read-only message list component used both by host non-chat surfaces (such as `ForwardViewer`) and bridged to
 * `@acidify/cecilia-plugin-sdk/ui` as `MessageList`.
 */
export function StaticMessageList({
  ref,
  messages,
  filePeer,
  members,
  resolveSenderName,
  showTimeSeparators = true,
  groupMessages = true,
  align = 'chat',
  showAvatar = true,
  showSenderName,
  showLinkPreviews = true,
  showReactions = false,
  forceBubble = false,
  highlightedId,
  showReturnToOrigin = false,
  onJumpToReply,
  onLocalReplyJump,
  renderHeaderBadges,
  renderBeside,
  renderAvatar,
  getMenuItems,
  empty,
  className,
  topSlot,
  bottomSlot,
  scrollContainerRef,
  onReply,
  canMentionAll = false,
  onMention,
}: HostStaticMessageListProps) {
  const rows = useMemo(
    () => buildListRows(messages, { showTimeSeparators, groupMessages, forceBubble, align }),
    [messages, showTimeSeparators, groupMessages, forceBubble, align],
  );
  const { rowByKey, rowKeyById } = useMemo(() => {
    const byKey = new Map<string, ListMessageRow>();
    const byId = new Map<string | number, string>();
    for (const row of rows) {
      if (row.kind !== 'message') continue;
      byKey.set(row.key, row);
      if (row.raw.id !== undefined && !byId.has(row.raw.id)) {
        byId.set(row.raw.id, row.key);
      }
    }
    return { rowByKey: byKey, rowKeyById: byId };
  }, [rows]);

  const hasGroupMessages = useMemo(
    () => messages.some((item) => item.peer?.scene === 'group' && item.peer.uin > 0),
    [messages],
  );
  const friendRemarks = useGroupFriendRemarks(hasGroupMessages);
  const singleGroupUin = useMemo(() => {
    if (members !== undefined) return undefined;
    let found: number | undefined;
    for (const item of messages) {
      if (item.peer?.scene === 'group' && item.peer.uin > 0) {
        if (found === undefined) found = item.peer.uin;
        else if (found !== item.peer.uin) return undefined;
      }
    }
    return found;
  }, [messages, members]);
  // Passively subscribe to cached group members for single-group lists without issuing unsolicited RPCs.
  const cachedSingleGroupMembers = useQuery({
    ...core.contacts.members.queryOptions({ group: singleGroupUin ?? 0 }),
    enabled: false,
  });
  const cachedSingleGroupLevelInfo = useQuery({
    ...core.contacts.memberLevelInfo.queryOptions({ group: singleGroupUin ?? 0 }),
    enabled: false,
  });
  const explicitMemberMap = useMemo(
    () => (members ? new Map(members.map((member) => [member.uin, member] as const)) : undefined),
    [members],
  );
  const singleGroupMemberMap = useMemo(() => {
    if (members !== undefined || singleGroupUin === undefined || !cachedSingleGroupMembers.data) return undefined;
    return new Map(cachedSingleGroupMembers.data.map((member) => [member.uin, member] as const));
  }, [members, singleGroupUin, cachedSingleGroupMembers.data]);

  const resolveMemberForRow = useCallback(
    (peer: Peer, uin: number) => {
      if (uin <= 0) return undefined;
      if (explicitMemberMap) return explicitMemberMap.get(uin);
      if (peer.scene !== 'group' || peer.uin <= 0) return undefined;
      if (peer.uin === singleGroupUin && singleGroupMemberMap) return singleGroupMemberMap.get(uin);
      const cached = queryClient.getQueryData(core.contacts.members.queryKey({ group: peer.uin }));
      return cached?.find((member) => member.uin === uin);
    },
    [explicitMemberMap, singleGroupMemberMap, singleGroupUin],
  );

  const resolveLevelInfoForRow = useCallback(
    (peer: Peer) => {
      if (peer.scene !== 'group' || peer.uin <= 0) return undefined;
      if (peer.uin === singleGroupUin && cachedSingleGroupLevelInfo.data) return cachedSingleGroupLevelInfo.data;
      return queryClient.getQueryData(core.contacts.memberLevelInfo.queryKey({ group: peer.uin }));
    },
    [singleGroupUin, cachedSingleGroupLevelInfo.data],
  );

  const pictures = useMemo(
    () =>
      collectPictures(
        rows.filter((row): row is ListMessageRow => row.kind === 'message' && !row.isGreyTip),
        (row) => row.key,
        (row) => row.message.segments,
      ),
    [rows],
  );

  const scrollRef = useRef<HTMLDivElement>(null);
  const setScrollContainer = useCallback(
    (element: HTMLDivElement | null) => {
      scrollRef.current = element;
      if (typeof scrollContainerRef === 'function') {
        scrollContainerRef(element);
      } else if (scrollContainerRef && typeof scrollContainerRef === 'object') {
        scrollContainerRef.current = element;
      }
    },
    [scrollContainerRef],
  );
  const rowElementsRef = useRef(new Map<string, HTMLDivElement>());
  const [highlight, setHighlight] = useState<{ key: string; seq: number }>();
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [jumpStack, setJumpStack] = useState<string[]>([]);

  useEffect(
    () => () => {
      clearTimeout(highlightTimerRef.current);
    },
    [],
  );

  const activeJumpStack = useMemo(
    () => (jumpStack.length === 0 ? jumpStack : jumpStack.filter((key) => rowByKey.has(key))),
    [jumpStack, rowByKey],
  );

  const flashRow = useCallback((key: string) => {
    setHighlight((previous) => ({ key, seq: (previous?.seq ?? 0) + 1 }));
    clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => setHighlight(undefined), highlightDuration);
  }, []);

  const scrollToRow = useCallback(
    (targetKey: string, options?: { flash?: boolean; behavior?: 'auto' | 'smooth' }) => {
      const element = rowElementsRef.current.get(targetKey);
      if (!element) return false;
      const behavior = options?.behavior ?? (getReducedMotion() ? 'auto' : 'smooth');
      const container = scrollRef.current;
      if (container) {
        const containerRect = container.getBoundingClientRect();
        const elementRect = element.getBoundingClientRect();
        const offset =
          elementRect.height < container.clientHeight ? (container.clientHeight - elementRect.height) / 2 : 0;
        const top = Math.max(0, container.scrollTop + (elementRect.top - containerRect.top) - offset);
        container.scrollTo({ top, behavior });
      } else {
        element.scrollIntoView({ behavior, block: 'center' });
      }
      if (options?.flash !== false) flashRow(targetKey);
      return true;
    },
    [flashRow],
  );

  useImperativeHandle(
    ref,
    () => ({
      scrollToMessage: (id, options) => {
        const targetKey = rowKeyById.get(id);
        if (!targetKey) return false;
        return scrollToRow(targetKey, options);
      },
    }),
    [rowKeyById, scrollToRow],
  );

  const jumpToLocalRow = useCallback(
    (originRow: ListMessageRow, targetKey: string, targetSeq: number) => {
      const targetRow = rowByKey.get(targetKey);
      const targetElement = rowElementsRef.current.get(targetKey);
      if (!targetRow || !targetElement) return;
      const targetVisible = isElementVisibleInContainer(scrollRef.current, targetElement);
      if (showReturnToOrigin && !targetVisible) {
        setJumpStack((previous) => {
          const valid = previous.filter((key) => rowByKey.has(key));
          return valid.at(-1) === originRow.key ? valid : [...valid, originRow.key];
        });
      }
      scrollToRow(targetKey);
      onLocalReplyJump?.({
        originIndex: originRow.index,
        ...(originRow.raw.id !== undefined ? { originId: originRow.raw.id } : {}),
        targetIndex: targetRow.index,
        ...(targetRow.raw.id !== undefined ? { targetId: targetRow.raw.id } : {}),
        targetSeq,
        targetVisible,
      });
    },
    [onLocalReplyJump, rowByKey, scrollToRow, showReturnToOrigin],
  );

  const returnToOrigin = useCallback(() => {
    const originKey = activeJumpStack.at(-1);
    if (!originKey) return;
    setJumpStack(activeJumpStack.slice(0, -1));
    scrollToRow(originKey);
  }, [activeJumpStack, scrollToRow]);

  if (messages.length === 0) {
    return empty ?? null;
  }

  const rowNodes = rows.map((row) => {
    if (row.kind === 'time') {
      return <MessageTimeSeparator key={row.key} time={row.time} />;
    }
    const senderMember = resolveMemberForRow(row.message.peer, row.message.sender.uin);
    const rowResolveSenderName = (uin: number) => {
      const direct = resolveSenderName?.(uin);
      if (direct !== undefined) return direct;
      const member = resolveMemberForRow(row.message.peer, uin);
      return member ? displayMemberName(member, friendRemarks) : undefined;
    };
    const handleJump =
      row.replyTargetKey !== undefined && row.replySeq !== undefined
        ? () => jumpToLocalRow(row, row.replyTargetKey as string, row.replySeq as number)
        : row.replySeq !== undefined && onJumpToReply
          ? () => onJumpToReply(row.replySeq as number, row.raw)
          : undefined;
    const canReplyRow =
      onReply !== undefined &&
      !row.isGreyTip &&
      row.message.seq !== null &&
      row.message.status === 'sent' &&
      row.message.peer.scene !== 'dataline';
    const resolveActions: ResolveMessageRowActions = () => ({
      ...(handleJump ? { onJumpToReply: handleJump } : {}),
      ...(canReplyRow ? { onReply: () => onReply(row.message) } : {}),
    });
    const isFlashTarget = highlight?.key === row.key;
    const highlighted = (highlightedId !== undefined && row.raw.id === highlightedId) || isFlashTarget;
    return (
      <div
        key={row.key}
        ref={(element) => {
          if (element) rowElementsRef.current.set(row.key, element);
          else rowElementsRef.current.delete(row.key);
        }}
      >
        <MessageBubbleRow
          message={row.message}
          messageKey={row.key}
          hasFilePeer={row.hasFilePeer}
          filePeer={filePeer}
          highlightKey={isFlashTarget ? highlight.seq : undefined}
          staticMode
          align={align}
          showAvatar={showAvatar}
          showSenderName={showSenderName}
          avatarUrl={row.raw.sender?.avatarUrl}
          avatarFallback={row.raw.sender?.avatarFallback}
          avatar={renderAvatar?.(row.raw, row.index)}
          headerBadges={renderHeaderBadges?.(row.raw, row.index)}
          beside={renderBeside?.(row.raw, row.index)}
          showLinkPreviews={showLinkPreviews}
          showReactions={showReactions}
          menuItems={getMenuItems?.(row.raw, row.index)}
          rowPaddingClassName="px-5"
          senderMember={senderMember}
          memberLevelInfo={resolveLevelInfoForRow(row.message.peer)}
          resolveSenderName={rowResolveSenderName}
          canMentionAll={canMentionAll}
          onMention={onMention}
          continued={row.continued}
          followed={row.followed}
          separated={row.separated}
          highlighted={highlighted}
          entering={false}
          recalling={false}
          resolveActions={resolveActions}
          onReedit={undefined}
          forceBubble={forceBubble}
        />
      </div>
    );
  });

  if (showReturnToOrigin) {
    return (
      <ImageViewerProvider items={pictures}>
        <div className={joinClass('relative flex min-h-0 flex-1 flex-col', className)}>
          <div ref={setScrollContainer} className="min-h-0 flex-1 overflow-y-auto pb-4">
            {topSlot}
            {rowNodes}
            {bottomSlot}
          </div>
          <div
            inert={activeJumpStack.length === 0}
            data-hidden={activeJumpStack.length === 0}
            className="pop-toggle pointer-events-auto absolute right-4 bottom-4 z-10"
          >
            <Button
              size="sm"
              variant="secondary"
              isIconOnly
              aria-label="返回原位"
              onPress={returnToOrigin}
              className="rounded-full border border-separator bg-surface shadow-overlay hover:bg-default-hover"
            >
              <Undo2 className="size-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
      </ImageViewerProvider>
    );
  }

  return (
    <ImageViewerProvider items={pictures}>
      <div className={joinClass('flex flex-col pb-4', className)}>{rowNodes}</div>
    </ImageViewerProvider>
  );
}
