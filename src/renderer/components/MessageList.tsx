import { type MemberRole, memberName } from '@acidify/cecilia-core/model/contact';
import {
  type ChatMessage,
  isForwardableMessage,
  isRepeatableMessage,
  isSingleForwardableMessage,
  noticeSegment,
  nudgeSegment,
  recallNotice,
} from '@acidify/cecilia-core/model/message';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { summarize } from '@acidify/cecilia-core/model/segment';
import { Button, Spinner, toast } from '@heroui/react';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Undo2, X } from 'lucide-react';
import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { VList, type VListHandle } from 'virtua';

import { useChatActions } from '@/components/ChatActions';
import { type ComposerDraft, draftFromSegments } from '@/components/Composer';
import { ForwardViewerProvider } from '@/components/ForwardViewer';
import {
  collectPictures,
  type GalleryBoundaryLoader,
  type GalleryItem,
  ImageViewerProvider,
} from '@/components/ImageViewer';
import MessageBubble, { enterClass, type ResolveMessageRowActions } from '@/components/MessageBubble';
import { useIncreaseCount } from '@/components/useIncreaseCount';
import { historyAroundInput, historyInput } from '@/lib/cache';
import { resolveMessageRowKind, useMessageRowLayoutVersion } from '@/lib/extensions/registry';
import type { MessageRowKind } from '@/lib/extensions/types';
import { messageTime } from '@/lib/format';
import { core, errorMessage, queryClient } from '@/lib/rpc';

/** A time separator appears when this much passes between two messages. */
const separatorGap = 5 * 60;
/** Own messages in friend chats or as an ordinary group member can only be recalled within this window. */
const recallWindow = 2 * 60;
/** Maximum number of other non-notice trailing messages allowed after the candidate when pressing Up to re-edit. */
const upToReeditMaxTailDistance = 10;
/** Load older or newer messages when an edge is this close. */
const loadThreshold = 400;
/** Counts as "at the bottom", where new messages keep the view pinned to the end. */
const bottomThreshold = 80;
/** Minimum distance from the bottom in live mode before the "back to bottom" pill appears. */
const scrollBottomButtonThreshold = 320;
/** Jumps within this many rows scroll smoothly; longer jumps snap directly to avoid virtual-list drift. */
const smoothJumpThreshold = 25;
/** In live mode, a reply within this many seqs above the oldest loaded message fills pages in place instead of detaching. */
const nearGapSeqLimit = 120;
/** Maximum older pages fetched sequentially before falling back to an anchored context jump. */
const maxNearFetchPages = 4;
/** How long the message jumped to flashes, in ms; the length of `animate-flash`. */
const highlightDuration = 1500;
/** How long a new message takes to rise into place, in ms; the length of `animate-message-enter`. */
const enterDuration = 220;
/** Largest delay accepted by `setTimeout` before 32-bit signed overflow. */
const maxTimeout = 2_147_483_647;
/** Minimum unread count before the top-right "jump to oldest unread" pill can appear. */
export const minUnreadJumpCount = 6;
/** Top breathing room in px when aligning the oldest unread message to the start of the viewport. */
const unreadJumpTopOffset = 20;
/** Maximum seq gap accepted when matching a non-exact oldest unread message in a fetched context window. */
const unreadFallbackSeqWindow = 30;
/** Pointer travel in px before a drag inside the chat area activates marquee selection. */
const marqueeDragThreshold = 6;
/** Edge band in px near the top or bottom of the message list where marquee dragging auto-scrolls. */
const marqueeAutoScrollEdge = 56;
/** Interactive elements that never initiate a marquee drag when outside multi-select mode. */
const marqueeIgnoreNormalSelector =
  'button, a, img, video, audio, input, textarea, select, [role="button"], [role="slider"], [role="menu"], [role="dialog"], .selectable, [data-marquee-ignore]';
/** Elements that never initiate a marquee drag even while multi-select mode is active. */
const marqueeIgnoreSelectingSelector = 'input, textarea, select, [role="menu"], [role="dialog"], [data-marquee-ignore]';

interface MarqueeDrag {
  active: boolean;
  startClientX: number;
  startClientY: number;
  startViewportX: number;
  /** Key of the row under the drag start so prepending older pages (`shift`) keeps the anchor locked in place. */
  anchorRowKey: string | undefined;
  anchorOffsetInRow: number;
  fallbackAnchorContentY: number;
  currentClientX: number;
  currentClientY: number;
  rafId: number | undefined;
  lastFrameAt: number;
  cleanup: () => void;
}

function sameNumberSet(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Grey-tip notices do not group with surrounding message bubbles or carry replies. */
const isNotice = (message: ChatMessage) => recallNotice(message) !== undefined || noticeSegment(message) !== undefined;

/** Only a message the server has and that still says something can be replied to. */
const canReply = (message: ChatMessage) => message.seq !== null && message.status === 'sent' && !isNotice(message);

/** Whether the message was sent and recalled by this account (not recalled by another group admin). */
const isSelfRecall = (message: ChatMessage) =>
  message.status === 'recalled' &&
  message.outgoing &&
  (!message.recalledBy || message.recalledBy.self || message.recalledBy.uin === message.sender.uin);

/** Earliest time a currently recallable outgoing message leaves the recall window, in ms. */
function earliestRecallExpiry(messages: ChatMessage[], now: number): number | undefined {
  let earliest: number | undefined;
  for (const message of messages) {
    if (!message.outgoing || !canReply(message)) continue;
    const expiresAt = (message.time + recallWindow) * 1000;
    if (expiresAt > now && (earliest === undefined || expiresAt < earliest)) earliest = expiresAt;
  }
  return earliest;
}

/** Reconstructs the quoted message referenced by a sent message's reply segment so re-editing preserves the reply bar. */
function replyTargetOf(
  message: ChatMessage,
  loadedMessages: readonly ChatMessage[],
  resolveSenderName: (uin: number) => string | undefined,
  selfUin: number | undefined,
): ChatMessage | undefined {
  const reply = message.segments.find((segment) => segment.type === 'reply');
  if (!reply || !Number.isInteger(reply.seq) || reply.seq <= 0) return undefined;
  const loaded = loadedMessages.find((candidate) => candidate.seq === reply.seq);
  if (loaded) {
    if (recallNotice(loaded) !== undefined) return undefined;
    const liveName = resolveSenderName(loaded.sender.uin);
    return liveName && liveName !== loaded.sender.name
      ? { ...loaded, sender: { ...loaded.sender, name: liveName } }
      : loaded;
  }
  if (summarize(reply.segments) === '') return undefined;
  const liveName = resolveSenderName(reply.senderUin);
  return {
    id: -reply.seq,
    peer: message.peer,
    seq: reply.seq,
    anchorSeq: null,
    time: reply.time,
    sender: { uin: reply.senderUin, name: liveName || reply.senderName || '' },
    segments: reply.segments,
    status: 'sent',
    outgoing: reply.senderUin === selfUin,
    recalledBy: null,
    reactions: [],
  };
}

const roleRank = { member: 0, admin: 1, owner: 2 } satisfies Record<MemberRole, number>;

interface MessageRow {
  kind: 'message';
  key: string;
  message: ChatMessage;
  /** Resolved row presentation (`bubble` vs `notice`) accounting for active row renderers. */
  rowKind: MessageRowKind;
  /** The previous message is from the same sender. */
  continued: boolean;
  /** The next message is from the same sender. */
  followed: boolean;
  /** Directly follows a time separator, which already spaces it from what came before. */
  separated: boolean;
}

type Row = { kind: 'time'; key: string; time: number } | MessageRow;
type ListRow = Row | { kind: 'spacer'; key: 'bottom-spacer' };

/** Trailing spacer keeping the newest message clear of the floating composer. */
const bottomSpacerRow: ListRow = { kind: 'spacer', key: 'bottom-spacer' };
/** Breathing room between the newest message (or bottom controls) and the top edge of the floating composer. */
const bottomGap = 12;

interface JumpOrigin {
  /** Server seq of the origin message, or 0 if it was still unsent. */
  seq: number;
  id: number;
}

interface PendingJump {
  seq?: number;
  id?: number;
  smooth: boolean;
  highlight: boolean;
  align?: 'start' | 'center';
  match?: 'exact' | 'first-at-or-after';
}

interface JumpOptions {
  origin?: JumpOrigin;
  originRowIndex?: number;
  align?: 'start' | 'center';
  match?: 'exact' | 'first-at-or-after';
  notFoundMessage?: string;
}

type JumpOutcome = 'jumped' | 'not_found' | 'aborted';

function findRowIndexAtOrAfter(rows: readonly Row[], targetSeq: number): number | undefined {
  for (const [index, row] of rows.entries()) {
    if (row.kind === 'message' && row.message.seq !== null && row.message.seq >= targetSeq) return index;
  }
  return undefined;
}

function toRows(messages: ChatMessage[]): Row[] {
  const rows: Row[] = [];
  let previous: MessageRow | undefined;
  for (const message of messages) {
    const gap = !previous || Math.abs(message.time - previous.message.time) > separatorGap;
    if (gap) rows.push({ kind: 'time', key: `time:${message.id}`, time: message.time });
    const rowKind = resolveMessageRowKind(message);
    const continued =
      !gap &&
      previous?.message.sender.uin === message.sender.uin &&
      previous.rowKind === 'bubble' &&
      rowKind === 'bubble';
    if (continued && previous) previous.followed = true;
    previous = {
      kind: 'message',
      key: `message:${message.id}`,
      message,
      rowKind,
      continued,
      followed: false,
      separated: gap,
    };
    rows.push(previous);
  }
  return rows;
}

export interface MentionTarget {
  kind: 'me' | 'reply' | 'all';
  seq: number;
}

export interface UnreadTarget {
  count: number;
  seq: number;
}

type MentionDirection = 'above' | 'below';

const mentionLabels = {
  me: '有人@我',
  reply: '有人回复我',
  all: '@全体成员',
} satisfies Record<MentionTarget['kind'], string>;

export interface MessageListHandle {
  /** Exits any anchored context window and jumps straight to the newest message. */
  jumpToBottom: () => void;
  /** Jumps to a specific message seq (scrolling in place or opening a context window around it). Returns true if jumped. */
  jumpToSeq: (seq: number) => Promise<boolean>;
  /** Whether the list is currently pinned to the live tail (not scrolled up or in an anchored context window). */
  isAtLiveBottom: () => boolean;
  /**
   * Recalls the latest restorable outgoing message sent by this client near the live tail and restores it into the
   * composer in parallel. Returns true when the key press was handled (including reminding while still sending).
   */
  recallLatestForReedit: () => boolean;
}

interface Props {
  ref?: Ref<MessageListHandle>;
  peer: Peer;
  /** Current display name of the conversation peer, used to keep friend names fresh in live messages. */
  peerName?: string;
  /** Vertical direction from the previously open conversation (`1` moved down, `-1` moved up, `0` initial/other). */
  enterDirection?: -1 | 0 | 1;
  unread?: number;
  /** Height reserved at the bottom of the list for the floating composer overlay, in pixels. */
  bottomInset?: number;
  /** Height cropped off the bottom of the list viewport so messages disappear inside the composer, in pixels. */
  bottomClip?: number;
  mentionTarget?: MentionTarget;
  onDismissMention?: () => void;
  unreadTarget?: UnreadTarget;
  onDismissUnread?: () => void;
  onReachEnd: () => void;
  /** Whether the current user is muted in this group, disabling send-side actions. */
  muted?: boolean;
  /** Starts a reply to a message, on a double click on its row. */
  onReply: (message: ChatMessage) => void;
  onSend?: () => void;
  /** Recently sent outgoing drafts cached in memory for this conversation, keyed by local message id. */
  recentSent?: ReadonlyMap<number, ComposerDraft | null>;
  /** Records a message sent from this list (such as +1) into the conversation's recent-sent cache. */
  onRecordSent?: (messageId: number, draft: ComposerDraft | null) => void;
  /** Restores a cached recalled message into the composer for re-editing. */
  onReedit?: (draft: ComposerDraft) => void;
  /** Whether multi-select mode is active for merged forwarding. */
  selecting?: boolean;
  /** Currently selected local message ids in multi-select mode. */
  selectedIds?: ReadonlySet<number>;
  /** Opens the target picker to forward one message directly. */
  onForwardSingle?: (message: ChatMessage) => void;
  /** Enters multi-select mode with `message` pre-selected. */
  onStartSelect?: (message: ChatMessage) => void;
  /** Toggles `message` selection in multi-select mode (supports Shift+Click range selection). */
  onToggleSelect?: (message: ChatMessage, shiftKey: boolean, orderedMessages: readonly ChatMessage[]) => void;
  /** Commits messages swept by a drag marquee box (entering multi-select or adding to the current selection). */
  onMarqueeSelect?: (messageIds: readonly number[]) => void;
  /** Prunes any selected ids whose messages are no longer forwardable (e.g. recalled while selected). */
  onPruneSelection?: (invalidIds: readonly number[]) => void;
}

export default function MessageList({
  ref,
  peer,
  peerName,
  enterDirection = 0,
  unread = 0,
  bottomInset = 0,
  bottomClip = 0,
  mentionTarget,
  onDismissMention,
  unreadTarget,
  onDismissUnread,
  onReachEnd,
  muted = false,
  onReply,
  onSend,
  recentSent,
  onRecordSent,
  onReedit,
  selecting = false,
  selectedIds,
  onForwardSingle,
  onStartSelect,
  onToggleSelect,
  onMarqueeSelect,
  onPruneSelection,
}: Props) {
  const actions = useChatActions();
  const login = useQuery(core.login.state.queryOptions());
  const members = useQuery({
    ...core.contacts.members.queryOptions({ group: peer.uin }),
    enabled: peer.scene === 'group',
  });
  const recall = useMutation(core.messages.recall.mutationOptions());
  const repeat = useMutation(core.messages.repeat.mutationOptions());
  const retry = useMutation(core.messages.retry.mutationOptions());
  const deleteFailed = useMutation(core.messages.deleteFailed.mutationOptions());
  const selfUin = login.data?.kind === 'online' ? login.data.self.uin : undefined;
  const selfNickname = login.data?.kind === 'online' ? login.data.self.nickname : undefined;
  const online = selfUin !== undefined;
  const membersByUin = useMemo(
    () => new Map((members.data ?? []).map((member) => [member.uin, member] as const)),
    [members.data],
  );
  const resolveMemberName = useCallback(
    (uin: number) => {
      const member = membersByUin.get(uin);
      return member && memberName(member);
    },
    [membersByUin],
  );
  const resolveFriendName = useCallback(
    (uin: number) => {
      if (uin === peer.uin && peerName && peerName !== String(peer.uin)) return peerName;
      if (uin === selfUin && selfNickname) return selfNickname;
      return undefined;
    },
    [peer.uin, peerName, selfUin, selfNickname],
  );
  const resolveSenderName = peer.scene === 'group' ? resolveMemberName : resolveFriendName;
  const [, setRecallTick] = useState(0);
  const now = Date.now();
  const selfRole = selfUin === undefined ? undefined : membersByUin.get(selfUin)?.role;
  const unlimitedRecall = peer.scene === 'group' && (selfRole === 'owner' || selfRole === 'admin');
  const canMentionAll = unlimitedRecall;
  const onMention = online && !muted && peer.scene === 'group' ? actions?.mention : undefined;
  const canRecall = (message: ChatMessage) => {
    if (!canReply(message)) return false;
    if (message.outgoing) return unlimitedRecall || now < (message.time + recallWindow) * 1000;
    if (peer.scene !== 'group' || selfRole === undefined) return false;
    const senderRole = membersByUin.get(message.sender.uin)?.role;
    return senderRole !== undefined && roleRank[selfRole] > roleRank[senderRole];
  };
  const recallingIdsRef = useRef(new Set<number>());
  const [recallingIds, setRecallingIds] = useState<ReadonlySet<number>>(() => new Set());
  const recallMutate = recall.mutate;
  const markRecalling = useCallback((id: number) => {
    if (recallingIdsRef.current.has(id)) return false;
    recallingIdsRef.current.add(id);
    setRecallingIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    return true;
  }, []);
  const clearRecalling = useCallback((id: number) => {
    if (!recallingIdsRef.current.delete(id)) return;
    setRecallingIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);
  const startRecall = useCallback(
    (id: number, targetPeer: Peer, seq: number): boolean => {
      if (!markRecalling(id)) return false;
      recallMutate(
        { peer: targetPeer, seq },
        {
          onError: (error) => {
            clearRecalling(id);
            toast.danger(errorMessage(error));
          },
        },
      );
      return true;
    },
    [clearRecalling, markRecalling, recallMutate],
  );
  const recallMessage = (message: ChatMessage) => {
    if (message.seq === null) return;
    startRecall(message.id, message.peer, message.seq);
  };
  const canPlusOne = (message: ChatMessage) =>
    online && !muted && peer.scene === 'group' && isRepeatableMessage(message);
  const repeatMessage = (message: ChatMessage) => {
    repeat.mutate(
      { peer: message.peer, messageId: message.id },
      {
        onSuccess: (sent) => {
          onRecordSent?.(
            sent.id,
            draftFromSegments(sent.segments, replyTargetOf(sent, messages, resolveSenderName, selfUin)),
          );
          onSend?.();
        },
        onError: (error) => toast.danger(errorMessage(error)),
      },
    );
  };
  const isFailedOutgoing = (message: ChatMessage) =>
    message.outgoing && message.status === 'failed' && message.seq === null;
  const canRetry = (message: ChatMessage) => online && !muted && isFailedOutgoing(message);
  const retryMessage = (message: ChatMessage) => {
    retry.mutate(
      { peer: message.peer, messageId: message.id },
      {
        onSuccess: (sent) => {
          if (!recentSent?.has(sent.id)) {
            const draft = draftFromSegments(sent.segments, replyTargetOf(sent, messages, resolveSenderName, selfUin));
            if (draft) onRecordSent?.(sent.id, draft);
          }
          atBottom.current = true;
          if (listRowsCountRef.current > 0) list.current?.scrollToIndex(listRowsCountRef.current - 1, { align: 'end' });
          onSend?.();
        },
        onError: (error) => toast.danger(errorMessage(error)),
      },
    );
  };
  const deleteFailedMessage = (message: ChatMessage) => {
    deleteFailed.mutate(
      { peer: message.peer, messageId: message.id },
      { onError: (error) => toast.danger(errorMessage(error)) },
    );
  };
  const [anchorSeq, setAnchorSeq] = useState<number>();
  const inContextMode = anchorSeq !== undefined;
  const contextOptions = useCallback(
    (seq: number) =>
      core.messages.historyAround.infiniteQueryOptions(historyAroundInput(peer, seq), {
        getPreviousPageParam: (firstPage) => firstPage.prevCursor,
        getNextPageParam: (lastPage) => lastPage.nextCursor,
      }),
    [peer],
  );
  const history = useInfiniteQuery(
    core.messages.history.infiniteQueryOptions(historyInput(peer), {
      getNextPageParam: (page) => page.nextCursor,
    }),
  );
  const contextHistory = useInfiniteQuery({
    ...contextOptions(anchorSeq ?? 1),
    enabled: inContextMode,
    gcTime: 0,
  });
  const liveMessages = useMemo(
    () => (history.data?.pages ?? []).toReversed().flatMap((page) => page.messages),
    [history.data],
  );
  const contextMessages = useMemo(
    () => (contextHistory.data?.pages ?? []).flatMap((page) => page.messages),
    [contextHistory.data],
  );
  const rowLayoutVersion = useMessageRowLayoutVersion();
  const messages = inContextMode ? contextMessages : liveMessages;
  // Drop selected messages that turn into notices or otherwise become unforwardable while multi-select mode is open.
  useEffect(() => {
    void rowLayoutVersion;
    if (!selecting || !selectedIds || selectedIds.size === 0 || !onPruneSelection) return;
    const invalid: number[] = [];
    for (const message of messages) {
      if (
        selectedIds.has(message.id) &&
        (resolveMessageRowKind(message) !== 'bubble' || !isForwardableMessage(message))
      ) {
        invalid.push(message.id);
      }
    }
    if (invalid.length > 0) onPruneSelection(invalid);
  }, [messages, onPruneSelection, rowLayoutVersion, selectedIds, selecting]);
  // Release recalling markers only after the message turns into a recall grey-tip (or leaves the view) so a successful
  // recall never flashes back to full opacity between the RPC response and the `store/message` push.
  useEffect(() => {
    if (recallingIds.size === 0) return;
    const settled: number[] = [];
    for (const id of recallingIds) {
      const message = messages.find((item) => item.id === id);
      if (!message || message.status === 'recalled') settled.push(id);
    }
    if (settled.length === 0) return;
    for (const id of settled) recallingIdsRef.current.delete(id);
    setRecallingIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of settled) {
        if (next.delete(id)) changed = true;
      }
      return changed ? next : prev;
    });
  }, [messages, recallingIds]);
  const contextHasNewer = inContextMode && (contextHistory.data?.pages.at(-1)?.hasNewer ?? false);
  const activeQuery = inContextMode ? contextHistory : history;
  const listKey = inContextMode ? `around:${anchorSeq}` : 'live';
  const nextRecallExpiry = unlimitedRecall ? undefined : earliestRecallExpiry(messages, now);
  useEffect(() => {
    if (nextRecallExpiry === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const remaining = nextRecallExpiry - Date.now();
      if (remaining <= 0) {
        setRecallTick((tick) => tick + 1);
        return;
      }
      timer = setTimeout(schedule, Math.min(remaining, maxTimeout));
    };
    schedule();
    return () => clearTimeout(timer);
  }, [nextRecallExpiry]);
  const rows = useMemo(() => {
    void rowLayoutVersion;
    return toRows(messages);
  }, [messages, rowLayoutVersion]);
  const listRows = useMemo<readonly ListRow[]>(() => (rows.length > 0 ? [...rows, bottomSpacerRow] : rows), [rows]);
  const { rowIndexBySeq, rowIndexById, oldestSeq, newestSeq } = useMemo(() => {
    const bySeq = new Map<number, number>();
    const byId = new Map<number, number>();
    let oldest: number | undefined;
    let newest: number | undefined;
    for (const [index, row] of rows.entries()) {
      if (row.kind !== 'message') continue;
      byId.set(row.message.id, index);
      if (row.message.seq !== null) {
        bySeq.set(row.message.seq, index);
        if (oldest === undefined) oldest = row.message.seq;
        newest = row.message.seq;
      }
    }
    return { rowIndexBySeq: bySeq, rowIndexById: byId, oldestSeq: oldest, newestSeq: newest };
  }, [rows]);
  const pictures = useMemo(() => {
    void rowLayoutVersion;
    return collectPictures(
      messages.filter((message) => resolveMessageRowKind(message) === 'bubble'),
      (message) => message.id,
      (message) => message.segments,
    );
  }, [messages, rowLayoutVersion]);
  const fetchLiveOlder = history.fetchNextPage;
  const fetchContextOlder = contextHistory.fetchPreviousPage;
  const fetchContextNewer = contextHistory.fetchNextPage;
  const loadOlderPictures = useMemo<GalleryBoundaryLoader>(
    () =>
      inContextMode
        ? {
            hasMore: contextHistory.hasPreviousPage,
            isLoading: contextHistory.isFetchingPreviousPage,
            load: async () => {
              const result = await fetchContextOlder();
              if (result.isError) throw result.error;
            },
          }
        : {
            hasMore: history.hasNextPage,
            isLoading: history.isFetchingNextPage,
            load: async () => {
              const result = await fetchLiveOlder();
              if (result.isError) throw result.error;
            },
          },
    [
      contextHistory.hasPreviousPage,
      contextHistory.isFetchingPreviousPage,
      fetchContextOlder,
      fetchLiveOlder,
      history.hasNextPage,
      history.isFetchingNextPage,
      inContextMode,
    ],
  );
  const loadNewerPictures = useMemo<GalleryBoundaryLoader | undefined>(
    () =>
      inContextMode
        ? {
            hasMore: contextHistory.hasNextPage,
            isLoading: contextHistory.isFetchingNextPage,
            load: async () => {
              const result = await fetchContextNewer();
              if (result.isError) throw result.error;
            },
          }
        : undefined,
    [contextHistory.hasNextPage, contextHistory.isFetchingNextPage, fetchContextNewer, inContextMode],
  );

  const list = useRef<VListHandle>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const marqueeBoxRef = useRef<HTMLDivElement>(null);
  const marqueeDragRef = useRef<MarqueeDrag | null>(null);
  const marqueeHitIdsRef = useRef<ReadonlySet<number>>(new Set());
  const suppressNextClickRef = useRef(false);
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [marqueeActive, setMarqueeActive] = useState(false);
  const [marqueeHitIds, setMarqueeHitIds] = useState<ReadonlySet<number>>(() => new Set());
  const bottomInsetRef = useRef(bottomInset);
  const unreadIncreases = useIncreaseCount(unread);
  bottomInsetRef.current = bottomInset;
  const onMarqueeSelectRef = useRef(onMarqueeSelect);
  onMarqueeSelectRef.current = onMarqueeSelect;
  const atBottom = useRef(true);
  const lastOffset = useRef(0);
  const previous = useRef<{ listKey: string; pages: number; first?: string; last?: string }>({
    listKey,
    pages: 0,
  });
  // An empty conversation counts as loaded too, so its first message rises in.
  const loaded = activeQuery.data !== undefined;
  /** The rows of the last render; undefined until the first page of the current view has loaded. */
  const known = useRef<Set<string>>(undefined);
  /** Reaction count of each message on the previous render, to detect 0 -> 1+ transitions that grow a row. */
  const reactionCounts = useRef<Map<number, number>>(undefined);
  const revealRaf = useRef<number>(undefined);
  const pinBottomRaf = useRef<number>(undefined);
  const [entering, setEntering] = useState<ReadonlySet<string>>(new Set());
  const enterTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [highlighted, setHighlighted] = useState<number>();
  const highlightTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [revealedMention, setRevealedMention] = useState<{ seq: number; direction: MentionDirection }>();
  const checkedMentionSeq = useRef<number | undefined>(undefined);
  const [revealedUnreadSeq, setRevealedUnreadSeq] = useState<number>();
  const [jumpingUnread, setJumpingUnread] = useState(false);
  const [jumpingMention, setJumpingMention] = useState(false);
  const mentionJumpRaf = useRef<number>(undefined);
  const [jumpStack, setJumpStack] = useState<JumpOrigin[]>([]);
  const [scrolledUp, setScrolledUp] = useState(false);
  const jumpToken = useRef(0);
  const pendingJump = useRef<PendingJump | undefined>(undefined);
  const ignoreBottomClearUntil = useRef(0);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const centerOffset = bottomInset > 0 ? Math.round(bottomInset / 2) : 0;
  const rowIndexBySeqRef = useRef(rowIndexBySeq);
  rowIndexBySeqRef.current = rowIndexBySeq;
  const rowIndexByIdRef = useRef(rowIndexById);
  rowIndexByIdRef.current = rowIndexById;

  const flashMessage = useCallback((id: number) => {
    setHighlighted(id);
    clearTimeout(highlightTimer.current);
    highlightTimer.current = setTimeout(() => setHighlighted(undefined), highlightDuration);
  }, []);

  useEffect(
    () => () => {
      clearTimeout(enterTimer.current);
      clearTimeout(highlightTimer.current);
      clearTimeout(suppressClickTimerRef.current);
      if (marqueeDragRef.current) {
        marqueeDragRef.current.cleanup();
        if (marqueeDragRef.current.rafId !== undefined) cancelAnimationFrame(marqueeDragRef.current.rafId);
        marqueeDragRef.current = null;
      }
      if (revealRaf.current !== undefined) cancelAnimationFrame(revealRaf.current);
      if (revealContentRaf.current !== undefined) cancelAnimationFrame(revealContentRaf.current);
      if (pinBottomRaf.current !== undefined) cancelAnimationFrame(pinBottomRaf.current);
      if (mentionJumpRaf.current !== undefined) cancelAnimationFrame(mentionJumpRaf.current);
    },
    [],
  );

  // Older pages are prepended: virtua keeps the visible rows in place when `shift` is set for that render.
  const pageCount = activeQuery.data?.pages.length ?? 0;
  const first = rows[0]?.key;
  const last = rows.at(-1)?.key;
  const viewChanged = previous.current.listKey !== listKey;
  const shift =
    !viewChanged &&
    previous.current.pages > 0 &&
    pageCount > previous.current.pages &&
    first !== previous.current.first;

  const revealContentRaf = useRef<number>(undefined);
  const revealContentTarget = useRef<HTMLElement | null>(null);

  // Pins the tail again on the next rendered frame, once rows that changed height have been laid out.
  const pinBottomNextFrame = useCallback(() => {
    if (!atBottom.current || !atLiveTailRef.current || pinBottomRaf.current !== undefined) return;
    pinBottomRaf.current = requestAnimationFrame(() => {
      pinBottomRaf.current = undefined;
      if (!atBottom.current || !atLiveTailRef.current || listRowsCountRef.current === 0) return;
      list.current?.scrollToIndex(listRowsCountRef.current - 1, { align: 'end' });
    });
  }, []);

  // Keeps newly expanded inline content (such as link previews or voice transcripts) visible above the floating composer.
  const revealContentGrowth = useCallback(
    (element?: HTMLElement | null) => {
      if (!element) {
        pinBottomNextFrame();
        return;
      }
      revealContentTarget.current = element;
      if (revealContentRaf.current !== undefined) return;
      let tries = 0;
      const sync = () => {
        revealContentRaf.current = undefined;
        const target = revealContentTarget.current;
        if (!target?.isConnected) {
          revealContentTarget.current = null;
          return;
        }
        const viewport = viewportRef.current;
        const handle = list.current;
        if (!viewport || !handle) {
          revealContentTarget.current = null;
          return;
        }
        if (atBottom.current && atLiveTailRef.current) {
          if (listRowsCountRef.current > 0) {
            handle.scrollToIndex(listRowsCountRef.current - 1, { align: 'end' });
          }
          const remaining = handle.scrollSize - (handle.scrollOffset + handle.viewportSize);
          if (remaining > 1 && tries < 2) {
            tries += 1;
            revealContentRaf.current = requestAnimationFrame(sync);
            return;
          }
          revealContentTarget.current = null;
          return;
        }
        const visibleBottom = viewport.getBoundingClientRect().bottom - bottomInsetRef.current - bottomGap;
        const overflow = target.getBoundingClientRect().bottom - visibleBottom;
        if (overflow > 1) {
          handle.scrollBy(overflow);
        }
        revealContentTarget.current = null;
      };
      revealContentRaf.current = requestAnimationFrame(sync);
    },
    [pinBottomNextFrame],
  );

  // Rows that arrive after the first page rise into place and, unless the reader scrolled up, keep the view at the end.
  // An incoming message can sort before an unsent outgoing one (whose seq is still null), leaving `last` unchanged
  // while new rows appear above it — so arrival is checked against all known keys rather than `last` alone.
  useLayoutEffect(() => {
    const prev = previous.current;
    const switched = prev.listKey !== listKey;
    previous.current = { listKey, pages: pageCount, first, last };
    if (switched) {
      known.current = undefined;
      reactionCounts.current = undefined;
      lastOffset.current = 0;
      setEntering(new Set());
    }
    if (!loaded) return;
    const before = known.current;
    known.current = new Set(rows.map((row) => row.key));

    // A pending reply/return jump takes priority over initial scroll-to-bottom and arrival animations.
    const jump = pendingJump.current;
    if (jump) {
      const targetIndex =
        jump.seq !== undefined
          ? jump.match === 'first-at-or-after'
            ? (rowIndexBySeq.get(jump.seq) ?? findRowIndexAtOrAfter(rows, jump.seq))
            : rowIndexBySeq.get(jump.seq)
          : jump.id !== undefined
            ? rowIndexById.get(jump.id)
            : undefined;
      if (targetIndex !== undefined) {
        const targetRow = rows[targetIndex];
        pendingJump.current = undefined;
        atBottom.current = false;
        const align = jump.align ?? 'center';
        list.current?.scrollToIndex(targetIndex, {
          align,
          offset: align === 'start' ? -unreadJumpTopOffset : centerOffset,
          smooth: jump.smooth,
        });
        if (jump.highlight && targetRow?.kind === 'message') flashMessage(targetRow.message.id);
        return;
      }
    }

    const prevReactions = reactionCounts.current;
    const nextReactions = new Map<number, number>();
    const grewReactions: Array<{ index: number; beforeSize: number }> = [];
    const handle = list.current;
    const viewportTop = handle?.scrollOffset ?? 0;
    const viewportBottom = viewportTop + Math.max(0, (handle?.viewportSize ?? 0) - bottomInset);
    for (const [index, row] of rows.entries()) {
      if (row.kind !== 'message') continue;
      const count = row.message.reactions.length;
      nextReactions.set(row.message.id, count);
      const prevCount = prevReactions?.get(row.message.id);
      if (prevCount === undefined || !handle) continue;
      // Reveal newly appeared reaction bars (0 -> 1+) for visible rows, and wrapped reaction rows when pinned at bottom.
      const firstReaction = prevCount === 0 && count > 0;
      const moreAtBottom = atBottom.current && count > prevCount;
      if (!firstReaction && !moreAtBottom) continue;
      const beforeSize = handle.getItemSize(index);
      const itemTop = handle.getItemOffset(index);
      const visible = itemTop + beforeSize > viewportTop && itemTop < viewportBottom;
      if (visible || atBottom.current) {
        grewReactions.push({ index, beforeSize });
      }
    }
    reactionCounts.current = nextReactions;
    if (shift) return;

    // Appending a newer historical page in context mode is pagination, not a live message arrival.
    const appendedNewerPage =
      inContextMode && !switched && prev.pages > 0 && pageCount > prev.pages && last !== prev.last;
    if (appendedNewerPage) return;

    const arrived = before ? rows.filter((row) => !before.has(row.key)) : [];
    if (arrived.length > 0 && (!inContextMode || !contextHasNewer)) {
      setEntering(new Set(arrived.map((row) => row.key)));
      clearTimeout(enterTimer.current);
      enterTimer.current = setTimeout(() => setEntering(new Set()), enterDuration);
    }

    if (inContextMode && contextHasNewer) return;

    // A message this window just started sending takes the view to the end wherever the reader was. One that failed at
    // once counts too: it may arrive already failed.
    const justSent = arrived.some(
      (row) =>
        row.kind === 'message' &&
        row.message.outgoing &&
        (row.message.status === 'sending' ||
          row.message.status === 'failed' ||
          nudgeSegment(row.message) !== undefined),
    );
    const tailChanged = last !== prev.last;
    if (rows.length > 0 && (!before || arrived.length > 0 || tailChanged) && (atBottom.current || justSent)) {
      atBottom.current = true;
      setScrolledUp(false);
      list.current?.scrollToIndex(listRows.length - 1, { align: 'end' });
      // virtua follows the new rows' measured heights only until 150ms pass without a measurement. A hidden or
      // covered window renders no frames and measures nothing, so that scroll settles on estimated heights; the
      // frame that comes with the window being shown again takes the view to the real end.
      pinBottomNextFrame();
      return;
    }

    // When a message gains its first reaction row, wait for virtua's ResizeObserver to measure the new height and
    // scroll the list up by that exact height so the reaction pills below reveal smoothly.
    if (grewReactions.length > 0) {
      const wasAtBottom = atBottom.current;
      const tailIndex = listRows.length - 1;
      if (revealRaf.current !== undefined) cancelAnimationFrame(revealRaf.current);
      let tries = 0;
      const reveal = () => {
        revealRaf.current = undefined;
        const current = list.current;
        if (!current) return;
        let delta = 0;
        for (const target of grewReactions) {
          const afterSize = current.getItemSize(target.index);
          if (afterSize > target.beforeSize) delta += afterSize - target.beforeSize;
        }
        if (delta > 0) {
          if (wasAtBottom) {
            atBottom.current = true;
            current.scrollToIndex(tailIndex, { align: 'end' });
          } else {
            current.scrollBy(delta);
          }
          return;
        }
        if (tries < 3) {
          tries += 1;
          revealRaf.current = requestAnimationFrame(reveal);
        }
      };
      revealRaf.current = requestAnimationFrame(reveal);
    }
  }, [
    bottomInset,
    centerOffset,
    contextHasNewer,
    first,
    flashMessage,
    inContextMode,
    last,
    listKey,
    listRows.length,
    loaded,
    pageCount,
    pinBottomNextFrame,
    rowIndexById,
    rowIndexBySeq,
    rows,
    shift,
  ]);

  // Reading the newest message clears the unread count (only when viewing the live tail).
  useEffect(() => {
    if (rows.length > 0 && atBottom.current && (!inContextMode || !contextHasNewer)) onReachEnd();
  }, [contextHasNewer, inContextMode, onReachEnd, rows.length]);

  const listRowsCountRef = useRef(listRows.length);
  listRowsCountRef.current = listRows.length;
  const atLiveTailRef = useRef(!inContextMode || !contextHasNewer);
  atLiveTailRef.current = !inContextMode || !contextHasNewer;
  const prevBottomLayout = useRef({ inset: bottomInset, clip: bottomClip });
  // When the floating composer resizes (mount measurement, window resize, or upload banner), keep the pinned tail clear of it.
  useEffect(() => {
    if (prevBottomLayout.current.inset === bottomInset && prevBottomLayout.current.clip === bottomClip) return;
    prevBottomLayout.current = { inset: bottomInset, clip: bottomClip };
    if (!atBottom.current || !atLiveTailRef.current || listRowsCountRef.current === 0) return;
    let rafId: number | undefined;
    let tries = 0;
    const pin = () => {
      rafId = undefined;
      const handle = list.current;
      if (!handle || !atBottom.current || !atLiveTailRef.current) return;
      const tail = listRowsCountRef.current - 1;
      if (tail < 0) return;
      handle.scrollToIndex(tail, { align: 'end' });
      if (tries < 2) {
        tries += 1;
        rafId = requestAnimationFrame(pin);
      }
    };
    rafId = requestAnimationFrame(pin);
    return () => {
      if (rafId !== undefined) cancelAnimationFrame(rafId);
    };
  }, [bottomClip, bottomInset]);

  const viewportCenterRow = useCallback(() => {
    const handle = list.current;
    if (!handle) return undefined;
    return handle.findItemIndex(handle.scrollOffset + Math.max(0, handle.viewportSize - bottomInset) / 2);
  }, [bottomInset]);

  const isRowVisible = useCallback(
    (index: number) => {
      const handle = list.current;
      if (!handle) return false;
      const top = handle.getItemOffset(index);
      const size = handle.getItemSize(index);
      const visibleBottom = handle.scrollOffset + Math.max(0, handle.viewportSize - bottomInset);
      return top >= handle.scrollOffset && top + size <= visibleBottom;
    },
    [bottomInset],
  );

  const mentionPosition = useCallback(
    (seq: number): 'visible' | MentionDirection => {
      const handle = list.current;
      const index = rowIndexBySeq.get(seq);
      if (index !== undefined && handle) {
        const top = handle.getItemOffset(index);
        const size = handle.getItemSize(index);
        const bottom = top + size;
        const viewportTop = handle.scrollOffset;
        const visibleBottom = viewportTop + Math.max(0, handle.viewportSize - bottomInset);
        if (visibleBottom > viewportTop) {
          if ((top >= viewportTop && bottom <= visibleBottom) || (top <= viewportTop && bottom >= visibleBottom)) {
            return 'visible';
          }
          if (bottom > visibleBottom && top >= viewportTop) return 'below';
          if (top < viewportTop && bottom <= visibleBottom) return 'above';
        }
        return top + size / 2 > (viewportTop + visibleBottom) / 2 ? 'below' : 'above';
      }
      if (newestSeq !== undefined && seq > newestSeq) return 'below';
      if (oldestSeq !== undefined && seq < oldestSeq) return 'above';
      const center = viewportCenterRow();
      if (center !== undefined) {
        for (let offset = 0; offset < rows.length; offset += 1) {
          const candidates = offset === 0 ? [center] : [center + offset, center - offset];
          for (const candidate of candidates) {
            const row = rows[candidate];
            if (row?.kind === 'message' && row.message.seq !== null) {
              return seq > row.message.seq ? 'below' : 'above';
            }
          }
        }
      }
      return 'above';
    },
    [bottomInset, newestSeq, oldestSeq, rowIndexBySeq, rows, viewportCenterRow],
  );

  const syncMention = useCallback(
    (seq: number) => {
      const position = mentionPosition(seq);
      if (position === 'visible') {
        const index = rowIndexBySeq.get(seq);
        const targetRow = index === undefined ? undefined : rows[index];
        if (targetRow?.kind === 'message') flashMessage(targetRow.message.id);
        onDismissMention?.();
        return;
      }
      setRevealedMention((prev) =>
        prev?.seq === seq && prev.direction === position ? prev : { seq, direction: position },
      );
    },
    [flashMessage, mentionPosition, onDismissMention, rowIndexBySeq, rows],
  );

  // If the target @ message is already visible when entering the chat, flash it and skip the jump pill;
  // otherwise reveal the pill at the top or bottom depending on where the message sits relative to the viewport.
  useEffect(() => {
    if (!mentionTarget) {
      checkedMentionSeq.current = undefined;
      setRevealedMention(undefined);
      return;
    }
    if (!loaded || checkedMentionSeq.current === mentionTarget.seq) return;
    let rafId: number | undefined;
    let tries = 0;
    const check = () => {
      rafId = undefined;
      const handle = list.current;
      if ((!handle || handle.viewportSize === 0) && tries < 3) {
        tries += 1;
        rafId = requestAnimationFrame(check);
        return;
      }
      checkedMentionSeq.current = mentionTarget.seq;
      syncMention(mentionTarget.seq);
    };
    rafId = requestAnimationFrame(check);
    return () => {
      if (rafId !== undefined) cancelAnimationFrame(rafId);
    };
  }, [loaded, mentionTarget, syncMention]);

  // Keep a revealed mention pill's direction and visibility in sync when rows load, views switch, or the composer resizes.
  useEffect(() => {
    if (!mentionTarget || !loaded || revealedMention?.seq !== mentionTarget.seq) return;
    const rafId = requestAnimationFrame(() => {
      if (list.current && list.current.viewportSize > 0) syncMention(mentionTarget.seq);
    });
    return () => cancelAnimationFrame(rafId);
  }, [loaded, mentionTarget, revealedMention?.seq, syncMention]);

  const hasOlderPages = inContextMode ? contextHistory.hasPreviousPage : history.hasNextPage;
  const eligibleUnreadTarget =
    unreadTarget && unreadTarget.count >= minUnreadJumpCount && unreadTarget.seq > 0 ? unreadTarget : undefined;

  const unreadPosition = useCallback(
    (seq: number): 'above' | 'visible' | 'below' => {
      if (rows.length === 0) return 'visible';
      const handle = list.current;
      let index = rowIndexBySeq.get(seq);
      if (index === undefined) {
        if (newestSeq !== undefined && seq > newestSeq) return 'below';
        if (oldestSeq !== undefined && seq < oldestSeq) {
          if (hasOlderPages) return 'above';
          index = findRowIndexAtOrAfter(rows, seq);
        } else {
          index = findRowIndexAtOrAfter(rows, seq);
        }
      }
      if (index !== undefined && handle) {
        const top = handle.getItemOffset(index);
        const size = handle.getItemSize(index);
        const bottom = top + size;
        const viewportTop = handle.scrollOffset;
        const visibleBottom = viewportTop + Math.max(0, handle.viewportSize - bottomInset);
        if (bottom <= viewportTop) return 'above';
        if (top >= visibleBottom) return 'below';
        return 'visible';
      }
      return 'above';
    },
    [bottomInset, hasOlderPages, newestSeq, oldestSeq, rowIndexBySeq, rows],
  );

  const syncUnread = useCallback(
    (seq: number, isRevealed: boolean) => {
      const position = unreadPosition(seq);
      if (position === 'above') {
        setRevealedUnreadSeq((prev) => (prev === seq ? prev : seq));
        return;
      }
      // Dismiss once the reader has scrolled to or past the oldest unread message, or on initial entry once local
      // `markRead` has settled (`unread === 0`) so a later window resize cannot resurrect the pill.
      if (isRevealed || unread === 0) {
        setRevealedUnreadSeq(undefined);
        onDismissUnread?.();
      }
    },
    [onDismissUnread, unread, unreadPosition],
  );

  // Reveal the unread jump pill only when the oldest unread message sits strictly above the viewport; otherwise dismiss
  // it once read state has settled so small unread batches stay quiet.
  useEffect(() => {
    if (!eligibleUnreadTarget) {
      setRevealedUnreadSeq(undefined);
      return;
    }
    if (!loaded || jumpingUnread || jumpingMention) return;
    let rafId: number | undefined;
    let tries = 0;
    const check = () => {
      rafId = undefined;
      const handle = list.current;
      if ((!handle || handle.viewportSize === 0) && tries < 3) {
        tries += 1;
        rafId = requestAnimationFrame(check);
        return;
      }
      syncUnread(eligibleUnreadTarget.seq, revealedUnreadSeq === eligibleUnreadTarget.seq);
    };
    rafId = requestAnimationFrame(check);
    return () => {
      if (rafId !== undefined) cancelAnimationFrame(rafId);
    };
  }, [eligibleUnreadTarget, jumpingMention, jumpingUnread, loaded, revealedUnreadSeq, syncUnread]);

  const jumpToBottom = useCallback(() => {
    jumpToken.current += 1;
    pendingJump.current = undefined;
    setJumpStack([]);
    setScrolledUp(false);
    atBottom.current = true;
    if (inContextMode) {
      setAnchorSeq(undefined);
      onReachEnd();
      return;
    }
    const handle = list.current;
    const tail = listRowsCountRef.current - 1;
    if (handle && tail >= 0) {
      const end = handle.findItemIndex(handle.scrollOffset + handle.viewportSize);
      const smooth = tail - end <= smoothJumpThreshold;
      handle.scrollToIndex(tail, { align: 'end', smooth });
    }
    onReachEnd();
  }, [inContextMode, onReachEnd]);

  const resolveReeditDraft = useCallback(
    (draft: ComposerDraft): ComposerDraft => {
      const quoted = draft.replyTo;
      const liveQuoted =
        quoted &&
        messages.find(
          (candidate) => candidate.id === quoted.id || (quoted.seq !== null && candidate.seq === quoted.seq),
        );
      const replyTo = quoted && !(liveQuoted && recallNotice(liveQuoted) !== undefined) ? quoted : undefined;
      return replyTo ? { ...draft, replyTo } : { parts: draft.parts };
    },
    [messages],
  );

  const recallLatestForReedit = useCallback((): boolean => {
    if (!online || muted || inContextMode || !recentSent || !onReedit) return false;
    let trailingOthers = 0;
    let candidate: ChatMessage | undefined;
    for (let index = liveMessages.length - 1; index >= 0; index -= 1) {
      const message = liveMessages[index];
      if (!message || noticeSegment(message) !== undefined) continue;
      if (message.outgoing) {
        candidate = message;
        break;
      }
      trailingOthers += 1;
      if (trailingOthers >= upToReeditMaxTailDistance) break;
    }
    if (!candidate) return false;
    if (candidate.status === 'sending') {
      const cached = recentSent.get(candidate.id);
      if (cached === null) return false;
      if (cached !== undefined || draftFromSegments(candidate.segments) !== null) {
        toast('上一条消息还在发送');
        return true;
      }
      return false;
    }
    if (candidate.status !== 'sent' || candidate.seq === null) return false;
    if (Date.now() >= (candidate.time + recallWindow) * 1000) return false;
    const draft = recentSent.get(candidate.id);
    if (!draft) return false;
    if (!startRecall(candidate.id, candidate.peer, candidate.seq)) return false;
    onReedit(resolveReeditDraft(draft));
    return true;
  }, [inContextMode, liveMessages, muted, onReedit, online, recentSent, resolveReeditDraft, startRecall]);

  const isAtLiveBottom = useCallback(() => atBottom.current && atLiveTailRef.current, []);

  const openContextAt = useCallback(
    async (
      targetSeq: number,
      token: number,
      options?: {
        onBeforeSwitch?: () => void;
        align?: 'start' | 'center';
        match?: 'exact' | 'first-at-or-after';
        notFoundMessage?: string;
      },
    ): Promise<JumpOutcome> => {
      try {
        const data = await queryClient.fetchInfiniteQuery(contextOptions(targetSeq));
        if (jumpToken.current !== token) return 'aborted';
        const allMessages = data.pages.flatMap((page) => page.messages);
        const hasOlder = data.pages[0]?.hasOlder ?? false;
        let resolvedSeq: number | undefined;
        if (options?.match === 'first-at-or-after') {
          const candidate = allMessages.find((message) => message.seq !== null && message.seq >= targetSeq);
          if (candidate?.seq != null) {
            const exact = candidate.seq === targetSeq;
            const bracketed = allMessages.some((message) => message.seq !== null && message.seq < targetSeq);
            const nearOnline = online && (bracketed || candidate.seq - targetSeq <= unreadFallbackSeqWindow);
            const earliestOffline = !hasOlder && !online && bracketed;
            if (exact || nearOnline || earliestOffline) {
              resolvedSeq = candidate.seq;
            }
          }
        } else if (allMessages.some((message) => message.seq === targetSeq)) {
          resolvedSeq = targetSeq;
        }
        if (resolvedSeq === undefined) {
          queryClient.removeQueries({
            queryKey: core.messages.historyAround.infiniteQueryKey(historyAroundInput(peer, targetSeq)),
          });
          toast(online ? (options?.notFoundMessage ?? '未找到原消息') : '离线中，无法加载更早的消息');
          return 'not_found';
        }
        options?.onBeforeSwitch?.();
        ignoreBottomClearUntil.current = Date.now() + 400;
        pendingJump.current = {
          seq: resolvedSeq,
          smooth: false,
          highlight: true,
          align: options?.align ?? 'center',
        };
        setScrolledUp(false);
        setAnchorSeq(targetSeq);
        return 'jumped';
      } catch (error) {
        if (jumpToken.current === token) toast.danger(errorMessage(error));
        return 'aborted';
      }
    },
    [contextOptions, online, peer],
  );

  const jumpToSeq = useCallback(
    async (targetSeq: number, options?: JumpOptions): Promise<JumpOutcome> => {
      const token = ++jumpToken.current;
      const { origin, originRowIndex, align = 'center', match = 'exact', notFoundMessage } = options ?? {};
      const scrollOffsetForAlign = align === 'start' ? -unreadJumpTopOffset : centerOffset;
      const pushOrigin = () => {
        if (!origin) return;
        if (origin.seq === 0 && inContextMode) return;
        setJumpStack((prev) => {
          const top = prev.at(-1);
          if (top && top.id === origin.id) return prev;
          return [...prev, origin];
        });
      };

      // 1. Target is already loaded in the current list.
      const currentRows = rowsRef.current;
      const exactIndex = rowIndexBySeqRef.current.get(targetSeq);
      const existingIndex =
        exactIndex ??
        (match === 'first-at-or-after' &&
        oldestSeq !== undefined &&
        (targetSeq >= oldestSeq || (!hasOlderPages && online))
          ? findRowIndexAtOrAfter(currentRows, targetSeq)
          : undefined);
      if (existingIndex !== undefined) {
        const targetRow = currentRows[existingIndex];
        if (targetRow?.kind === 'message') {
          if (origin && !isRowVisible(existingIndex)) {
            pushOrigin();
            ignoreBottomClearUntil.current = Date.now() + 400;
          }
          const center = originRowIndex ?? viewportCenterRow();
          const smooth = center !== undefined && Math.abs(center - existingIndex) <= smoothJumpThreshold;
          atBottom.current = false;
          list.current?.scrollToIndex(existingIndex, { align, offset: scrollOffsetForAlign, smooth });
          flashMessage(targetRow.message.id);
          return 'jumped';
        }
      }

      // 2. In live mode, seamlessly extend upward when the target is only a few pages above.
      const oldestLoadedSeq = !inContextMode ? liveMessages.find((message) => message.seq !== null)?.seq : undefined;
      if (
        !inContextMode &&
        oldestLoadedSeq != null &&
        targetSeq < oldestLoadedSeq &&
        oldestLoadedSeq - targetSeq <= nearGapSeqLimit &&
        history.hasNextPage
      ) {
        for (let step = 0; step < maxNearFetchPages; step += 1) {
          const result = await history.fetchNextPage();
          if (jumpToken.current !== token) return 'aborted';
          if (result.isError) {
            toast.danger(errorMessage(result.error));
            return 'aborted';
          }
          const allPages = result.data?.pages ?? [];
          const ordered = allPages.toReversed().flatMap((page) => page.messages);
          const oldestFetched = allPages.at(-1)?.messages.find((message) => message.seq !== null)?.seq;
          const exactFound = ordered.some((message) => message.seq === targetSeq);
          const reachedPast = !result.hasNextPage || (oldestFetched != null && oldestFetched <= targetSeq);
          const resolved = exactFound
            ? targetSeq
            : match === 'first-at-or-after' &&
                ((oldestFetched != null && oldestFetched <= targetSeq) || (!result.hasNextPage && online))
              ? (ordered.find((message) => message.seq !== null && message.seq >= targetSeq)?.seq ?? undefined)
              : undefined;
          if (resolved !== undefined) {
            pushOrigin();
            ignoreBottomClearUntil.current = Date.now() + 400;
            const loadedIndex = rowIndexBySeqRef.current.get(resolved);
            if (loadedIndex !== undefined) {
              const targetRow = rowsRef.current[loadedIndex];
              atBottom.current = false;
              list.current?.scrollToIndex(loadedIndex, { align, offset: scrollOffsetForAlign, smooth: false });
              if (targetRow?.kind === 'message') flashMessage(targetRow.message.id);
            } else {
              pendingJump.current = { seq: resolved, smooth: false, highlight: true, align };
            }
            return 'jumped';
          }
          if (reachedPast) {
            toast(online ? (notFoundMessage ?? '未找到原消息') : '离线中，无法加载更早的消息');
            return 'not_found';
          }
        }
      }

      // 2b. In context mode, if the target is already in the cached live history, switch back to live mode directly.
      if (inContextMode) {
        const liveOldest = liveMessages.find((message) => message.seq !== null)?.seq;
        const resolvedLive = liveMessages.some((message) => message.seq === targetSeq)
          ? targetSeq
          : match === 'first-at-or-after' && liveOldest != null && targetSeq >= liveOldest
            ? (liveMessages.find((message) => message.seq !== null && message.seq >= targetSeq)?.seq ?? undefined)
            : undefined;
        if (resolvedLive !== undefined) {
          if (origin) {
            pushOrigin();
            ignoreBottomClearUntil.current = Date.now() + 400;
          }
          pendingJump.current = { seq: resolvedLive, smooth: false, highlight: true, align };
          setScrolledUp(false);
          setAnchorSeq(undefined);
          return 'jumped';
        }
      }

      // 3. Far jump (or outside the current context window): open a bidirectional window around `targetSeq`.
      return openContextAt(targetSeq, token, {
        onBeforeSwitch: origin ? pushOrigin : undefined,
        align,
        match,
        notFoundMessage,
      });
    },
    [
      centerOffset,
      flashMessage,
      hasOlderPages,
      history,
      inContextMode,
      isRowVisible,
      liveMessages,
      oldestSeq,
      online,
      openContextAt,
      viewportCenterRow,
    ],
  );

  const jumpToMessageSeq = useCallback(async (seq: number) => (await jumpToSeq(seq)) === 'jumped', [jumpToSeq]);

  useImperativeHandle(
    ref,
    () => ({ jumpToBottom, jumpToSeq: jumpToMessageSeq, isAtLiveBottom, recallLatestForReedit }),
    [isAtLiveBottom, jumpToBottom, jumpToMessageSeq, recallLatestForReedit],
  );

  const resolveJumpToMessage = useCallback(
    (item: GalleryItem) => {
      if (typeof item.messageKey !== 'number') return undefined;
      const messageId = item.messageKey;
      const targetIndex = rowIndexById.get(messageId);
      if (targetIndex === undefined) return undefined;
      return () => {
        const center = viewportCenterRow();
        const smooth = center !== undefined && Math.abs(center - targetIndex) <= smoothJumpThreshold;
        if (!isRowVisible(targetIndex)) atBottom.current = false;
        list.current?.scrollToIndex(targetIndex, { align: 'center', offset: centerOffset, smooth });
        flashMessage(messageId);
        return true;
      };
    },
    [centerOffset, flashMessage, isRowVisible, rowIndexById, viewportCenterRow],
  );

  const jumpToUnread = useCallback(async () => {
    if (!eligibleUnreadTarget || jumpingUnread) return;
    setJumpingUnread(true);
    try {
      const outcome = await jumpToSeq(eligibleUnreadTarget.seq, {
        align: 'start',
        match: 'first-at-or-after',
        notFoundMessage: '最早的未读消息已无法加载',
      });
      if (outcome === 'jumped' || (outcome === 'not_found' && online)) {
        setRevealedUnreadSeq(undefined);
        onDismissUnread?.();
      }
    } finally {
      setJumpingUnread(false);
    }
  }, [eligibleUnreadTarget, jumpToSeq, jumpingUnread, onDismissUnread, online]);

  const jumpToReply = useCallback(
    async (fromMessage: ChatMessage, targetSeq: number, fromRowIndex: number) => {
      await jumpToSeq(targetSeq, {
        origin: { seq: fromMessage.seq ?? 0, id: fromMessage.id },
        originRowIndex: fromRowIndex,
      });
    },
    [jumpToSeq],
  );

  const returnToOrigin = useCallback(async () => {
    const origin = jumpStack.at(-1);
    if (!origin) return;
    setJumpStack((prev) => prev.slice(0, -1));
    const token = ++jumpToken.current;

    // 1. Origin is already in the current view.
    const existingIndex =
      origin.seq > 0 ? rowIndexBySeqRef.current.get(origin.seq) : rowIndexByIdRef.current.get(origin.id);
    if (existingIndex !== undefined) {
      const targetRow = rowsRef.current[existingIndex];
      if (targetRow?.kind === 'message') {
        const center = viewportCenterRow();
        const smooth = center !== undefined && Math.abs(center - existingIndex) <= smoothJumpThreshold;
        ignoreBottomClearUntil.current = Date.now() + 400;
        list.current?.scrollToIndex(existingIndex, { align: 'center', offset: centerOffset, smooth });
        flashMessage(targetRow.message.id);
        return;
      }
    }

    // 2. Origin is in the cached live history: exit context mode back into the live list.
    const inLive = liveMessages.some((message) =>
      origin.seq > 0 ? message.seq === origin.seq : message.id === origin.id,
    );
    if (inContextMode && inLive) {
      ignoreBottomClearUntil.current = Date.now() + 400;
      pendingJump.current =
        origin.seq > 0
          ? { seq: origin.seq, smooth: false, highlight: true }
          : { id: origin.id, smooth: false, highlight: true };
      setScrolledUp(false);
      setAnchorSeq(undefined);
      return;
    }

    // 3. Unwinding a multi-hop jump to another older context window.
    if (origin.seq > 0) {
      const outcome = await openContextAt(origin.seq, token);
      if (outcome === 'jumped') return;
    }
    jumpToBottom();
  }, [
    centerOffset,
    flashMessage,
    inContextMode,
    jumpStack,
    jumpToBottom,
    liveMessages,
    openContextAt,
    viewportCenterRow,
  ]);

  const loadBoundaryPagesRef = useRef({ loadOlder: () => {}, loadNewer: () => {} });
  loadBoundaryPagesRef.current = {
    loadOlder: () => {
      if (inContextMode) {
        if (contextHistory.hasPreviousPage && !contextHistory.isFetchingPreviousPage) {
          void contextHistory.fetchPreviousPage();
        }
      } else if (history.hasNextPage && !history.isFetchingNextPage) {
        void history.fetchNextPage();
      }
    },
    loadNewer: () => {
      if (inContextMode && contextHistory.hasNextPage && !contextHistory.isFetchingNextPage) {
        void contextHistory.fetchNextPage();
      }
    },
  };

  const syncMarquee = useCallback((currentRows: readonly Row[] = rowsRef.current) => {
    const drag = marqueeDragRef.current;
    const viewport = viewportRef.current;
    const handle = list.current;
    if (!drag?.active || !viewport || !handle) return;

    const rect = viewport.getBoundingClientRect();
    const scrollOffset = handle.scrollOffset;
    let anchorContentY = drag.fallbackAnchorContentY;
    if (drag.anchorRowKey !== undefined) {
      const anchorIndex = currentRows.findIndex((row) => row.key === drag.anchorRowKey);
      if (anchorIndex !== -1) anchorContentY = handle.getItemOffset(anchorIndex) + drag.anchorOffsetInRow;
    }

    const currentViewportX = clamp(drag.currentClientX - rect.left, 0, rect.width);
    const currentViewportY = clamp(drag.currentClientY - rect.top, 0, rect.height);
    const currentContentY = scrollOffset + currentViewportY;
    const minContentY = Math.min(anchorContentY, currentContentY);
    const maxContentY = Math.max(anchorContentY, currentContentY);

    const box = marqueeBoxRef.current;
    if (box) {
      const anchorViewportY = anchorContentY - scrollOffset;
      const top = clamp(Math.min(anchorViewportY, currentViewportY), 0, rect.height);
      const bottom = clamp(Math.max(anchorViewportY, currentViewportY), 0, rect.height);
      const left = Math.min(drag.startViewportX, currentViewportX);
      const right = Math.max(drag.startViewportX, currentViewportX);
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
      box.style.width = `${Math.max(2, right - left)}px`;
      box.style.height = `${Math.max(2, bottom - top)}px`;
    }

    const hits = new Set<number>();
    for (let index = 0; index < currentRows.length; index += 1) {
      const row = currentRows[index];
      if (row?.kind !== 'message') continue;
      if (
        recallingIdsRef.current.has(row.message.id) ||
        row.rowKind !== 'bubble' ||
        !isForwardableMessage(row.message)
      ) {
        continue;
      }
      const itemTop = handle.getItemOffset(index);
      const itemSize = handle.getItemSize(index);
      const contentInset = row.separated ? 0 : row.continued ? 4 : 16;
      const visualTop = itemTop + Math.min(contentInset, itemSize * 0.5);
      const visualBottom = itemTop + itemSize;
      if (visualBottom > minContentY && visualTop < maxContentY) {
        hits.add(row.message.id);
      }
    }

    if (!sameNumberSet(hits, marqueeHitIdsRef.current)) {
      marqueeHitIdsRef.current = hits;
      setMarqueeHitIds(hits);
    }
  }, []);

  // Position the marquee box on mount and recompute hits whenever older/newer pages prepend or append mid-drag.
  useLayoutEffect(() => {
    if (marqueeActive && marqueeDragRef.current?.active) syncMarquee(rows);
  }, [marqueeActive, rows, syncMarquee]);

  const finishMarquee = useCallback((commit: boolean) => {
    const drag = marqueeDragRef.current;
    if (!drag) return;
    marqueeDragRef.current = null;
    drag.cleanup();
    if (drag.rafId !== undefined) cancelAnimationFrame(drag.rafId);
    const wasActive = drag.active;
    const hitIds = wasActive ? [...marqueeHitIdsRef.current] : [];
    marqueeHitIdsRef.current = new Set();
    if (wasActive) {
      setMarqueeActive(false);
      setMarqueeHitIds(new Set());
      suppressNextClickRef.current = true;
      clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 0);
      if (commit && hitIds.length > 0) {
        onMarqueeSelectRef.current?.(hitIds);
      }
    }
  }, []);

  useEffect(() => {
    if (!online) finishMarquee(false);
  }, [finishMarquee, online]);

  const prevMarqueeListKeyRef = useRef(listKey);
  useEffect(() => {
    if (prevMarqueeListKeyRef.current !== listKey) {
      prevMarqueeListKeyRef.current = listKey;
      finishMarquee(false);
    }
  }, [finishMarquee, listKey]);

  const onViewportMouseDown = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey) return;
      if (!online || !onMarqueeSelectRef.current) return;
      const viewport = viewportRef.current;
      const handle = list.current;
      const currentRows = rowsRef.current;
      if (!viewport || !handle || currentRows.length === 0) return;

      const target =
        event.target instanceof Element
          ? event.target
          : event.target instanceof Node
            ? event.target.parentElement
            : null;
      if (target) {
        const ignoreSelector = selecting ? marqueeIgnoreSelectingSelector : marqueeIgnoreNormalSelector;
        if (target.closest(ignoreSelector)) return;
      }

      const scrollEl = viewport.firstElementChild as HTMLElement | null;
      if (scrollEl) {
        const scrollRect = scrollEl.getBoundingClientRect();
        // Ignore clicks on a classic vertical scrollbar track.
        if (event.clientX >= scrollRect.left + scrollEl.clientWidth) return;
      }

      const rect = viewport.getBoundingClientRect();
      const startViewportX = clamp(event.clientX - rect.left, 0, rect.width);
      const startViewportY = clamp(event.clientY - rect.top, 0, rect.height);
      const startContentY = handle.scrollOffset + startViewportY;
      let anchorRowKey: string | undefined;
      let anchorOffsetInRow = 0;
      for (let index = 0; index < currentRows.length; index += 1) {
        const top = handle.getItemOffset(index);
        const size = handle.getItemSize(index);
        if (startContentY <= top + size || index === currentRows.length - 1) {
          anchorRowKey = currentRows[index]?.key;
          anchorOffsetInRow = startContentY - top;
          break;
        }
      }

      const drag: MarqueeDrag = {
        active: false,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startViewportX,
        anchorRowKey,
        anchorOffsetInRow,
        fallbackAnchorContentY: startContentY,
        currentClientX: event.clientX,
        currentClientY: event.clientY,
        rafId: undefined,
        lastFrameAt: performance.now(),
        cleanup: () => {},
      };
      marqueeDragRef.current = drag;

      const stepAutoScroll = (now: number) => {
        if (marqueeDragRef.current !== drag || !drag.active) return;
        const dt = Math.min(48, Math.max(4, now - drag.lastFrameAt));
        drag.lastFrameAt = now;
        const currentViewport = viewportRef.current;
        const currentHandle = list.current;
        if (currentViewport && currentHandle) {
          const vpRect = currentViewport.getBoundingClientRect();
          const relY = drag.currentClientY - vpRect.top;
          const effectiveBottom = Math.max(marqueeAutoScrollEdge * 2, vpRect.height - bottomInsetRef.current);
          let delta = 0;
          if (relY < marqueeAutoScrollEdge) {
            const intensity = Math.min(2, (marqueeAutoScrollEdge - relY) / marqueeAutoScrollEdge);
            delta = -(4 + 14 * intensity * intensity) * (dt / 16.67);
          } else if (relY > effectiveBottom - marqueeAutoScrollEdge) {
            const intensity = Math.min(2, (relY - (effectiveBottom - marqueeAutoScrollEdge)) / marqueeAutoScrollEdge);
            delta = (4 + 14 * intensity * intensity) * (dt / 16.67);
          }
          if (delta !== 0) {
            currentHandle.scrollBy(delta);
            if (delta < 0 && currentHandle.scrollOffset < loadThreshold) {
              loadBoundaryPagesRef.current.loadOlder();
            } else if (
              delta > 0 &&
              currentHandle.scrollSize - (currentHandle.scrollOffset + currentHandle.viewportSize) < loadThreshold
            ) {
              loadBoundaryPagesRef.current.loadNewer();
            }
          }
          syncMarquee();
        }
        drag.rafId = requestAnimationFrame(stepAutoScroll);
      };

      const cleanupListeners = () => {
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
        window.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('blur', onBlur);
      };
      drag.cleanup = cleanupListeners;

      const onMouseMove = (moveEvent: MouseEvent) => {
        if (marqueeDragRef.current !== drag) {
          cleanupListeners();
          return;
        }
        drag.currentClientX = moveEvent.clientX;
        drag.currentClientY = moveEvent.clientY;
        if (!drag.active) {
          const distance = Math.hypot(moveEvent.clientX - drag.startClientX, moveEvent.clientY - drag.startClientY);
          if (distance < marqueeDragThreshold) return;
          drag.active = true;
          drag.lastFrameAt = performance.now();
          window.getSelection()?.removeAllRanges();
          setMarqueeActive(true);
          drag.rafId = requestAnimationFrame(stepAutoScroll);
        }
        moveEvent.preventDefault();
        syncMarquee();
      };

      const onMouseUp = () => {
        cleanupListeners();
        finishMarquee(true);
      };

      const onKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key !== 'Escape') return;
        if (!drag.active) return;
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        cleanupListeners();
        finishMarquee(false);
      };

      const onBlur = () => {
        cleanupListeners();
        finishMarquee(true);
      };

      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', onMouseUp);
      window.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('blur', onBlur);
    },
    [finishMarquee, online, selecting, syncMarquee],
  );

  const onScroll = (offset: number) => {
    const handle = list.current;
    if (!handle) return;
    if (marqueeDragRef.current?.active) syncMarquee();
    const scrollingUp = offset < lastOffset.current;
    lastOffset.current = offset;
    const distanceFromBottom = handle.scrollSize - (offset + handle.viewportSize);
    const bottom = distanceFromBottom <= bottomThreshold;
    const atLiveBottom = bottom && (!inContextMode || !contextHasNewer);
    if (atLiveBottom) {
      if (!atBottom.current) onReachEnd();
      atBottom.current = true;
      setScrolledUp(false);
      if (Date.now() > ignoreBottomClearUntil.current) setJumpStack((prev) => (prev.length > 0 ? [] : prev));
    } else {
      if (scrollingUp || inContextMode) {
        // Only leave "at bottom" when the viewport actually moved up (or while browsing an anchored window);
        // otherwise a lagging scroll event after new items grow `scrollSize` would falsely unpin the list.
        atBottom.current = false;
      }
      const farThreshold = Math.max(handle.viewportSize * 0.6, scrollBottomButtonThreshold);
      if (distanceFromBottom > farThreshold) setScrolledUp(true);
      else if (bottom) setScrolledUp(false);
    }
    if (mentionTarget && revealedMention?.seq === mentionTarget.seq) {
      syncMention(mentionTarget.seq);
    }
    if (eligibleUnreadTarget && revealedUnreadSeq === eligibleUnreadTarget.seq && !jumpingUnread && !jumpingMention) {
      syncUnread(eligibleUnreadTarget.seq, true);
    }
    if (offset < loadThreshold) {
      if (inContextMode) {
        if (contextHistory.hasPreviousPage && !contextHistory.isFetchingPreviousPage) {
          void contextHistory.fetchPreviousPage();
        }
      } else if (history.hasNextPage && !history.isFetchingNextPage) {
        void history.fetchNextPage();
      }
    }
    if (
      inContextMode &&
      distanceFromBottom < loadThreshold &&
      contextHistory.hasNextPage &&
      !contextHistory.isFetchingNextPage
    ) {
      void contextHistory.fetchNextPage();
    }
  };

  const lastTopPillRef = useRef<ReactNode>(null);
  const lastBottomMentionRef = useRef<ReactNode>(null);

  if (activeQuery.isPending) {
    return (
      <div
        style={{ marginBottom: bottomClip, paddingBottom: bottomInset }}
        className="flex min-h-0 flex-1 items-center justify-center motion-safe:animate-fade-in"
      >
        <Spinner />
      </div>
    );
  }
  if (activeQuery.isError) {
    return (
      <div
        style={{ marginBottom: bottomClip, paddingBottom: bottomInset }}
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center"
      >
        <p className="text-danger text-sm">{errorMessage(activeQuery.error)}</p>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void activeQuery.refetch()}
          isPending={activeQuery.isFetching}
        >
          重试
        </Button>
      </div>
    );
  }

  const showReturnButton = jumpStack.length > 0;
  const showBottomButton = contextHasNewer || scrolledUp;
  const activeMentionDirection =
    mentionTarget && revealedMention?.seq === mentionTarget.seq ? revealedMention.direction : undefined;
  const mentionPill =
    mentionTarget && activeMentionDirection ? (
      <div className="pointer-events-auto flex items-center overflow-hidden rounded-full border border-separator bg-surface shadow-overlay">
        <button
          type="button"
          onClick={() => {
            const seq = mentionTarget.seq;
            setJumpingMention(true);
            onDismissMention?.();
            void jumpToSeq(seq).finally(() => {
              if (mentionJumpRaf.current !== undefined) cancelAnimationFrame(mentionJumpRaf.current);
              mentionJumpRaf.current = requestAnimationFrame(() => {
                mentionJumpRaf.current = undefined;
                setJumpingMention(false);
              });
            });
          }}
          className="flex cursor-pointer items-center gap-1.5 py-1.5 pr-2.5 pl-3 font-medium text-danger text-xs press-scale hover:bg-default-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          {activeMentionDirection === 'below' ? (
            <ArrowDown className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ArrowUp className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span>{mentionLabels[mentionTarget.kind]}</span>
        </button>
        <button
          type="button"
          aria-label="关闭提醒"
          onClick={() => onDismissMention?.()}
          className="flex cursor-pointer items-center justify-center border-separator border-l px-2 py-1.5 text-muted transition-colors hover:bg-default-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    ) : null;
  const showBottomMention = activeMentionDirection === 'below';
  // At/reply/@all alerts take strict precedence over the unread jump button so they never compete or overlap.
  const showTopUnread =
    !mentionTarget &&
    !jumpingMention &&
    eligibleUnreadTarget !== undefined &&
    revealedUnreadSeq === eligibleUnreadTarget.seq;
  const unreadCountLabel = eligibleUnreadTarget
    ? eligibleUnreadTarget.count > 999
      ? '999+'
      : String(eligibleUnreadTarget.count)
    : '';
  const unreadPill =
    showTopUnread && eligibleUnreadTarget ? (
      <div className="pointer-events-auto flex items-center overflow-hidden rounded-full border border-separator bg-surface shadow-overlay">
        <button
          type="button"
          disabled={jumpingUnread}
          onClick={() => void jumpToUnread()}
          className="flex cursor-pointer items-center gap-1.5 py-1.5 pr-2.5 pl-3 font-medium text-accent-soft-foreground text-xs press-scale hover:bg-default-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-wait disabled:opacity-70"
        >
          {jumpingUnread ? (
            <Spinner size="sm" className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ArrowUp className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span className="tabular-nums">{unreadCountLabel} 条新消息</span>
        </button>
        <button
          type="button"
          aria-label="关闭未读提示"
          disabled={jumpingUnread}
          onClick={() => {
            setRevealedUnreadSeq(undefined);
            onDismissUnread?.();
          }}
          className="flex cursor-pointer items-center justify-center border-separator border-l px-2 py-1.5 text-muted transition-colors hover:bg-default-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    ) : null;
  const topPill = activeMentionDirection === 'above' ? mentionPill : unreadPill;
  const showTopPill = topPill !== null;
  if (topPill !== null) lastTopPillRef.current = topPill;
  if (showBottomMention && mentionPill !== null) lastBottomMentionRef.current = mentionPill;

  const listEnterMotion = inContextMode
    ? 'motion-safe:animate-chat-enter-down'
    : enterDirection < 0
      ? 'motion-safe:animate-chat-enter-down'
      : 'motion-safe:animate-chat-enter-up';

  return (
    <ForwardViewerProvider peer={peer}>
      <ImageViewerProvider
        items={pictures}
        loadPrev={loadOlderPictures}
        loadNext={loadNewerPictures}
        resolveJumpToMessage={resolveJumpToMessage}
      >
        <div
          ref={viewportRef}
          style={{ marginBottom: bottomClip }}
          onMouseDown={onViewportMouseDown}
          onClickCapture={(event) => {
            if (!suppressNextClickRef.current) return;
            suppressNextClickRef.current = false;
            event.preventDefault();
            event.stopPropagation();
          }}
          className={`relative flex min-h-0 flex-1 flex-col ${marqueeActive ? 'select-none' : ''}`}
        >
          <div key={listKey} className={`flex min-h-0 flex-1 flex-col ${listEnterMotion}`}>
            <VList ref={list} data={listRows} shift={shift} onScroll={onScroll} className="flex-1">
              {(row, rowIndex) =>
                row.kind === 'spacer' ? (
                  <div key={row.key} aria-hidden="true" style={{ height: bottomInset + bottomGap }} />
                ) : row.kind === 'time' ? (
                  <p
                    key={row.key}
                    className={`pt-7 pb-3 text-center text-[11px] text-muted ${entering.has(row.key) ? enterClass : ''}`}
                  >
                    {messageTime(row.time)}
                  </p>
                ) : (
                  (() => {
                    const reeditDraft = isSelfRecall(row.message)
                      ? (recentSent?.get(row.message.id) ?? undefined)
                      : undefined;
                    const recalling = recallingIds.has(row.message.id);
                    const selectable = !recalling && row.rowKind === 'bubble' && isForwardableMessage(row.message);
                    const selected = selecting && (selectedIds?.has(row.message.id) ?? false);
                    const resolveActions: ResolveMessageRowActions = (effectiveMessage, { forceBubble }) => {
                      const effectiveRecalling = recallingIds.has(effectiveMessage.id);
                      const isBubbleRow = forceBubble || row.rowKind === 'bubble';
                      const effectiveSelectable =
                        !effectiveRecalling && row.rowKind === 'bubble' && isForwardableMessage(effectiveMessage);
                      const effectiveSingleForwardable =
                        !effectiveRecalling && isBubbleRow && isSingleForwardableMessage(effectiveMessage);
                      const reply = effectiveMessage.segments.find((segment) => segment.type === 'reply');
                      const replySeq =
                        reply && reply.seq > 0 && (effectiveMessage.seq === null || reply.seq < effectiveMessage.seq)
                          ? reply.seq
                          : undefined;
                      return {
                        onJumpToReply:
                          selecting || replySeq === undefined
                            ? undefined
                            : () => void jumpToReply(effectiveMessage, replySeq, rowIndex),
                        onReply:
                          !selecting && !muted && !effectiveRecalling && canReply(effectiveMessage)
                            ? () => {
                                const liveName = resolveSenderName?.(effectiveMessage.sender.uin);
                                onReply(
                                  liveName && liveName !== effectiveMessage.sender.name
                                    ? { ...effectiveMessage, sender: { ...effectiveMessage.sender, name: liveName } }
                                    : effectiveMessage,
                                );
                              }
                            : undefined,
                        onPlusOne:
                          !selecting && !effectiveRecalling && isBubbleRow && canPlusOne(effectiveMessage)
                            ? () => repeatMessage(effectiveMessage)
                            : undefined,
                        onForward:
                          !selecting && online && effectiveSingleForwardable && onForwardSingle
                            ? () => onForwardSingle(effectiveMessage)
                            : undefined,
                        onSelect:
                          !selecting && online && effectiveSelectable && onStartSelect
                            ? () => onStartSelect(effectiveMessage)
                            : undefined,
                        onRecall:
                          !selecting && !effectiveRecalling && canRecall(effectiveMessage)
                            ? () => recallMessage(effectiveMessage)
                            : undefined,
                        onRetry:
                          !selecting && canRetry(effectiveMessage) ? () => retryMessage(effectiveMessage) : undefined,
                        onDelete:
                          !selecting && isFailedOutgoing(effectiveMessage)
                            ? () => deleteFailedMessage(effectiveMessage)
                            : undefined,
                      };
                    };
                    return (
                      <MessageBubble
                        key={row.key}
                        message={row.message}
                        senderMember={peer.scene === 'group' ? membersByUin.get(row.message.sender.uin) : undefined}
                        resolveSenderName={resolveSenderName}
                        canMentionAll={canMentionAll}
                        onMention={selecting ? undefined : onMention}
                        continued={row.continued}
                        followed={row.followed}
                        separated={row.separated}
                        highlighted={row.message.id === highlighted}
                        entering={entering.has(row.key)}
                        recalling={recalling}
                        selecting={selecting}
                        selectable={selectable}
                        selected={selected}
                        marqueeSelected={marqueeActive && marqueeHitIds.has(row.message.id)}
                        resolveActions={resolveActions}
                        onToggleSelect={
                          selecting && selectable && onToggleSelect
                            ? (shiftKey) => onToggleSelect(row.message, shiftKey, messages)
                            : undefined
                        }
                        onReedit={
                          !selecting && !muted && reeditDraft && onReedit
                            ? () => onReedit(resolveReeditDraft(reeditDraft))
                            : undefined
                        }
                        onPreviewResize={revealContentGrowth}
                      />
                    );
                  })()
                )
              }
            </VList>
          </div>
          {marqueeActive && (
            <div
              ref={marqueeBoxRef}
              aria-hidden="true"
              className="pointer-events-none absolute z-20 rounded-sm border border-accent/60 bg-accent/15"
            />
          )}
          <div
            data-marquee-ignore
            inert={!showTopPill}
            data-hidden={!showTopPill}
            data-edge="top"
            className="pill-toggle pointer-events-none absolute top-3 right-4 z-10 flex items-center"
          >
            {topPill ?? lastTopPillRef.current}
          </div>
          <div
            data-marquee-ignore
            style={{ bottom: bottomInset + bottomGap }}
            className="pointer-events-none absolute right-4 z-10 flex items-center gap-2"
          >
            <div
              inert={!showBottomMention}
              data-hidden={!showBottomMention}
              data-edge="bottom"
              className="pill-toggle data-[hidden=true]:absolute data-[hidden=true]:right-0"
            >
              {showBottomMention ? mentionPill : lastBottomMentionRef.current}
            </div>
            <div
              inert={!showReturnButton}
              data-hidden={!showReturnButton}
              className="pop-toggle pointer-events-auto data-[hidden=true]:absolute data-[hidden=true]:right-0"
            >
              <Button
                size="sm"
                variant="secondary"
                isIconOnly
                aria-label="返回原位"
                onPress={() => void returnToOrigin()}
                className="rounded-full border border-separator bg-surface shadow-overlay hover:bg-default-hover"
              >
                <Undo2 className="size-4" aria-hidden="true" />
              </Button>
            </div>
            {/* Always mounted so it can shrink away; while hidden it keeps its spot at the right end without taking
                  room from the pills beside it. */}
            <div
              inert={!showBottomButton}
              data-hidden={!showBottomButton}
              className="pop-toggle pointer-events-auto relative data-[hidden=true]:absolute data-[hidden=true]:right-0"
            >
              <Button
                size="sm"
                variant="secondary"
                isIconOnly
                aria-label={unread > 0 ? `回到底部，${unread} 条新消息` : '回到底部'}
                onPress={jumpToBottom}
                className="rounded-full border border-separator bg-surface shadow-overlay hover:bg-default-hover"
              >
                <ArrowDown className="size-4" aria-hidden="true" />
              </Button>
              {unread > 0 && (
                <span
                  key={unreadIncreases}
                  aria-hidden="true"
                  className={`pointer-events-none absolute -top-1.5 -right-1 min-w-4 rounded-full bg-accent px-1 text-center font-medium text-[10px] text-accent-foreground leading-4 tabular-nums ${
                    unreadIncreases > 0 ? 'motion-safe:animate-pop' : ''
                  }`}
                >
                  {unread > 99 ? '99+' : unread}
                </span>
              )}
            </div>
          </div>
        </div>
      </ImageViewerProvider>
    </ForwardViewerProvider>
  );
}
