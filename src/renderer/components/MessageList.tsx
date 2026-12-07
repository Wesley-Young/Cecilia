import { Button, Spinner, toast } from '@heroui/react';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { VList, type VListHandle } from 'virtua';

import { type MemberRole, memberName } from '#core/model/contact.ts';
import { type ChatMessage, nudgeSegment, recallNotice } from '#core/model/message.ts';
import type { Peer } from '#core/model/peer.ts';
import { isRepeatableSegments } from '#core/model/segment.ts';
import { type ComposerDraft, draftFromSegments } from '@/components/Composer';
import { ForwardViewerProvider } from '@/components/ForwardViewer';
import { collectPictures, ImageViewerProvider } from '@/components/ImageViewer';
import MessageBubble, { enterClass } from '@/components/MessageBubble';
import { historyInput } from '@/lib/cache';
import { messageTime } from '@/lib/format';
import { core, errorMessage } from '@/lib/rpc';

/** A time separator appears when this much passes between two messages. */
const separatorGap = 5 * 60;
/** Own messages in friend chats or as an ordinary group member can only be recalled within this window. */
const recallWindow = 2 * 60;
/** Load older messages when the top is this close. */
const loadThreshold = 400;
/** Counts as "at the bottom", where new messages keep the view pinned to the end. */
const bottomThreshold = 80;
/** A reply jumps to the quoted message only when it is loaded and at most this many messages back. */
const jumpLimit = 50;
/** How long the message jumped to flashes, in ms; the length of `animate-flash`. */
const highlightDuration = 1500;
/** How long a new message takes to rise into place, in ms; the length of `animate-message-enter`. */
const enterDuration = 180;
/** Largest delay accepted by `setTimeout` before 32-bit signed overflow. */
const maxTimeout = 2_147_483_647;

/** Grey-tip notices (recalls and nudges) do not group with surrounding message bubbles or carry replies. */
const isNotice = (message: ChatMessage) => recallNotice(message) !== undefined || nudgeSegment(message) !== undefined;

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

const roleRank = { member: 0, admin: 1, owner: 2 } satisfies Record<MemberRole, number>;

interface MessageRow {
  kind: 'message';
  key: string;
  message: ChatMessage;
  /** The previous message is from the same sender. */
  continued: boolean;
  /** The next message is from the same sender. */
  followed: boolean;
  /** The row of the quoted message, when the reply can jump to it. */
  replyTarget: number | undefined;
}

type Row = { kind: 'time'; key: string; time: number } | MessageRow;

function toRows(messages: ChatMessage[]): Row[] {
  const rows: Row[] = [];
  const bySeq = new Map<number, { row: number; index: number }>();
  let previous: MessageRow | undefined;
  for (const [index, message] of messages.entries()) {
    const gap = !previous || Math.abs(message.time - previous.message.time) > separatorGap;
    if (gap) rows.push({ kind: 'time', key: `time:${message.id}`, time: message.time });
    const continued =
      !gap && previous?.message.sender.uin === message.sender.uin && !isNotice(previous.message) && !isNotice(message);
    if (continued && previous) previous.followed = true;
    const reply = message.segments.find((segment) => segment.type === 'reply');
    const target = reply && bySeq.get(reply.seq);
    const replyTarget = target && index - target.index <= jumpLimit ? target.row : undefined;
    previous = { kind: 'message', key: `message:${message.id}`, message, continued, followed: false, replyTarget };
    if (message.seq !== null) bySeq.set(message.seq, { row: rows.length, index });
    rows.push(previous);
  }
  return rows;
}

interface Props {
  peer: Peer;
  onReachEnd: () => void;
  /** Starts a reply to a message, on a double click on its row. */
  onReply: (message: ChatMessage) => void;
  onSend?: () => void;
  /** Recently sent outgoing drafts cached in memory for this conversation, keyed by local message id. */
  recentSent?: ReadonlyMap<number, ComposerDraft | null>;
  /** Records a message sent from this list (such as +1) into the conversation's recent-sent cache. */
  onRecordSent?: (messageId: number, draft: ComposerDraft | null) => void;
  /** Restores a cached recalled message into the composer for re-editing. */
  onReedit?: (draft: ComposerDraft) => void;
}

export default function MessageList({ peer, onReachEnd, onReply, onSend, recentSent, onRecordSent, onReedit }: Props) {
  const login = useQuery(core.login.state.queryOptions());
  const members = useQuery({
    ...core.contacts.members.queryOptions({ group: peer.uin }),
    enabled: peer.scene === 'group',
  });
  const recall = useMutation(core.messages.recall.mutationOptions());
  const repeat = useMutation(core.messages.repeat.mutationOptions());
  const retry = useMutation(core.messages.retry.mutationOptions());
  const deleteFailed = useMutation(core.messages.deleteFailed.mutationOptions());
  const react = useMutation(core.messages.setReaction.mutationOptions());
  const selfUin = login.data?.kind === 'online' ? login.data.self.uin : undefined;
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
  const resolveSenderName = peer.scene === 'group' ? resolveMemberName : undefined;
  const [, setRecallTick] = useState(0);
  const now = Date.now();
  const selfRole = selfUin === undefined ? undefined : membersByUin.get(selfUin)?.role;
  const unlimitedRecall = peer.scene === 'group' && (selfRole === 'owner' || selfRole === 'admin');
  const canRecall = (message: ChatMessage) => {
    if (!canReply(message)) return false;
    if (message.outgoing) return unlimitedRecall || now < (message.time + recallWindow) * 1000;
    if (peer.scene !== 'group' || selfRole === undefined) return false;
    const senderRole = membersByUin.get(message.sender.uin)?.role;
    return senderRole !== undefined && roleRank[selfRole] > roleRank[senderRole];
  };
  const recallMessage = (message: ChatMessage) => {
    if (message.seq === null) return;
    recall.mutate({ peer: message.peer, seq: message.seq }, { onError: (error) => toast.danger(errorMessage(error)) });
  };
  const canPlusOne = (message: ChatMessage) =>
    online &&
    peer.scene === 'group' &&
    message.status === 'sent' &&
    !isNotice(message) &&
    isRepeatableSegments(message.segments);
  const repeatMessage = (message: ChatMessage) => {
    repeat.mutate(
      { peer: message.peer, messageId: message.id },
      {
        onSuccess: (sent) => {
          onRecordSent?.(sent.id, draftFromSegments(sent.segments));
          onSend?.();
        },
        onError: (error) => toast.danger(errorMessage(error)),
      },
    );
  };
  const isFailedOutgoing = (message: ChatMessage) =>
    message.outgoing && message.status === 'failed' && message.seq === null;
  const canRetry = (message: ChatMessage) => online && isFailedOutgoing(message);
  const retryMessage = (message: ChatMessage) => {
    retry.mutate(
      { peer: message.peer, messageId: message.id },
      {
        onSuccess: (sent) => {
          if (!recentSent?.has(sent.id)) {
            const draft = draftFromSegments(sent.segments);
            if (draft) onRecordSent?.(sent.id, draft);
          }
          atBottom.current = true;
          if (rowsCountRef.current > 0) list.current?.scrollToIndex(rowsCountRef.current - 1, { align: 'end' });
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
  const canReact = (message: ChatMessage) => online && peer.scene === 'group' && canReply(message);
  const toggleReaction = (message: ChatMessage, code: string, type: number, isAdd: boolean) => {
    if (message.seq === null) return;
    react.mutate(
      { peer: message.peer, seq: message.seq, code, type, isAdd },
      { onError: (error) => toast.danger(errorMessage(error)) },
    );
  };
  const history = useInfiniteQuery(
    core.messages.history.infiniteQueryOptions(historyInput(peer), {
      getNextPageParam: (page) => page.nextCursor,
    }),
  );
  const messages = useMemo(
    () => (history.data?.pages ?? []).toReversed().flatMap((page) => page.messages),
    [history.data],
  );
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
  const rows = useMemo(() => toRows(messages), [messages]);
  const pictures = useMemo(
    () =>
      collectPictures(
        messages.filter((message) => !isNotice(message)),
        (message) => message.id,
        (message) => message.segments,
      ),
    [messages],
  );

  const list = useRef<VListHandle>(null);
  const atBottom = useRef(true);
  const lastOffset = useRef(0);
  const previous = useRef<{ pages: number; first?: string; last?: string }>({ pages: 0 });
  // An empty conversation counts as loaded too, so its first message rises in.
  const loaded = history.data !== undefined;
  /** The rows of the last render; undefined until the first page has loaded. */
  const known = useRef<Set<string>>(undefined);
  /** Reaction count of each message on the previous render, to detect 0 -> 1+ transitions that grow a row. */
  const reactionCounts = useRef<Map<number, number>>(undefined);
  const revealRaf = useRef<number>(undefined);
  const pinBottomRaf = useRef<number>(undefined);
  const [entering, setEntering] = useState<ReadonlySet<string>>(new Set());
  const enterTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(enterTimer.current);
      if (revealRaf.current !== undefined) cancelAnimationFrame(revealRaf.current);
      if (pinBottomRaf.current !== undefined) cancelAnimationFrame(pinBottomRaf.current);
    },
    [],
  );
  // Older pages are prepended: virtua keeps the visible rows in place when `shift` is set for that render.
  const pageCount = history.data?.pages.length ?? 0;
  const first = rows[0]?.key;
  const last = rows.at(-1)?.key;
  const shift = previous.current.pages > 0 && pageCount > previous.current.pages && first !== previous.current.first;

  // Rows that arrive after the first page rise into place and, unless the reader scrolled up, keep the view at the end.
  // An incoming message can sort before an unsent outgoing one (whose seq is still null), leaving `last` unchanged
  // while new rows appear above it — so arrival is checked against all known keys rather than `last` alone.
  useLayoutEffect(() => {
    const prev = previous.current;
    previous.current = { pages: pageCount, first, last };
    if (!loaded) return;
    const before = known.current;
    known.current = new Set(rows.map((row) => row.key));
    const prevReactions = reactionCounts.current;
    const nextReactions = new Map<number, number>();
    const grewReactions: Array<{ index: number; beforeSize: number }> = [];
    const handle = list.current;
    const viewportTop = handle?.scrollOffset ?? 0;
    const viewportBottom = viewportTop + (handle?.viewportSize ?? 0);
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

    const arrived = before ? rows.filter((row) => !before.has(row.key)) : [];
    if (arrived.length > 0) {
      setEntering(new Set(arrived.map((row) => row.key)));
      clearTimeout(enterTimer.current);
      enterTimer.current = setTimeout(() => setEntering(new Set()), enterDuration);
    }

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
      list.current?.scrollToIndex(rows.length - 1, { align: 'end' });
      return;
    }

    // When a message gains its first reaction row, wait for virtua's ResizeObserver to measure the new height and
    // scroll the list up by that exact height so the reaction pills below reveal smoothly.
    if (grewReactions.length > 0) {
      const wasAtBottom = atBottom.current;
      const tailIndex = rows.length - 1;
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
  }, [loaded, pageCount, first, last, rows, shift]);

  // Reading the newest message clears the unread count.
  useEffect(() => {
    if (rows.length > 0 && atBottom.current) onReachEnd();
  }, [rows.length, onReachEnd]);

  const rowsCountRef = useRef(rows.length);
  rowsCountRef.current = rows.length;
  const onPreviewResize = useCallback(() => {
    if (!atBottom.current || pinBottomRaf.current !== undefined) return;
    pinBottomRaf.current = requestAnimationFrame(() => {
      pinBottomRaf.current = undefined;
      if (!atBottom.current || rowsCountRef.current === 0) return;
      list.current?.scrollToIndex(rowsCountRef.current - 1, { align: 'end' });
    });
  }, []);

  const [highlighted, setHighlighted] = useState<number>();
  const highlightTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(highlightTimer.current), []);

  const jumpToReply = (from: MessageRow) => {
    const index = from.replyTarget;
    const target = index === undefined ? undefined : rows[index];
    if (index === undefined || target?.kind !== 'message') return;
    list.current?.scrollToIndex(index, { align: 'center', smooth: true });
    setHighlighted(target.message.id);
    clearTimeout(highlightTimer.current);
    highlightTimer.current = setTimeout(() => setHighlighted(undefined), highlightDuration);
  };

  const onScroll = (offset: number) => {
    const handle = list.current;
    if (!handle) return;
    const scrollingUp = offset < lastOffset.current;
    lastOffset.current = offset;
    const bottom = offset + handle.viewportSize >= handle.scrollSize - bottomThreshold;
    if (bottom) {
      if (!atBottom.current) onReachEnd();
      atBottom.current = true;
    } else if (scrollingUp) {
      // Only leave "at bottom" when the viewport actually moved up; otherwise a lagging scroll event after new items
      // grow `scrollSize` would falsely unpin the list.
      atBottom.current = false;
    }
    if (offset < loadThreshold && history.hasNextPage && !history.isFetchingNextPage) void history.fetchNextPage();
  };

  if (history.isPending) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (history.isError) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-danger text-sm">{errorMessage(history.error)}</p>
        <Button size="sm" variant="secondary" onPress={() => void history.refetch()} isPending={history.isFetching}>
          重试
        </Button>
      </div>
    );
  }

  return (
    <ForwardViewerProvider>
      <ImageViewerProvider items={pictures}>
        <VList ref={list} data={rows} shift={shift} onScroll={onScroll} className="flex-1 pb-3">
          {(row) =>
            row.kind === 'time' ? (
              <p
                key={row.key}
                className={`pt-4 pb-1 text-center text-[11px] text-muted ${entering.has(row.key) ? enterClass : ''}`}
              >
                {messageTime(row.time)}
              </p>
            ) : (
              (() => {
                const reeditDraft = isSelfRecall(row.message)
                  ? (recentSent?.get(row.message.id) ?? undefined)
                  : undefined;
                return (
                  <MessageBubble
                    key={row.key}
                    message={row.message}
                    selfUin={selfUin}
                    senderMember={peer.scene === 'group' ? membersByUin.get(row.message.sender.uin) : undefined}
                    resolveSenderName={resolveSenderName}
                    continued={row.continued}
                    followed={row.followed}
                    highlighted={row.message.id === highlighted}
                    entering={entering.has(row.key)}
                    onJumpToReply={row.replyTarget === undefined ? undefined : () => jumpToReply(row)}
                    onReply={
                      canReply(row.message)
                        ? () => {
                            const liveName = resolveSenderName?.(row.message.sender.uin);
                            onReply(
                              liveName && liveName !== row.message.sender.name
                                ? { ...row.message, sender: { ...row.message.sender, name: liveName } }
                                : row.message,
                            );
                          }
                        : undefined
                    }
                    onPlusOne={canPlusOne(row.message) ? () => repeatMessage(row.message) : undefined}
                    onToggleReaction={
                      canReact(row.message)
                        ? (code, type, isAdd) => toggleReaction(row.message, code, type, isAdd)
                        : undefined
                    }
                    onRecall={canRecall(row.message) ? () => recallMessage(row.message) : undefined}
                    onRetry={canRetry(row.message) ? () => retryMessage(row.message) : undefined}
                    onDelete={isFailedOutgoing(row.message) ? () => deleteFailedMessage(row.message) : undefined}
                    onReedit={
                      reeditDraft && onReedit
                        ? () => {
                            const quoted = reeditDraft.replyTo;
                            const liveQuoted =
                              quoted &&
                              messages.find(
                                (candidate) =>
                                  candidate.id === quoted.id || (quoted.seq !== null && candidate.seq === quoted.seq),
                              );
                            const replyTo =
                              quoted && !(liveQuoted && recallNotice(liveQuoted) !== undefined) ? quoted : undefined;
                            onReedit(replyTo ? { ...reeditDraft, replyTo } : { parts: reeditDraft.parts });
                          }
                        : undefined
                    }
                    onPreviewResize={onPreviewResize}
                  />
                );
              })()
            )
          }
        </VList>
      </ImageViewerProvider>
    </ForwardViewerProvider>
  );
}
