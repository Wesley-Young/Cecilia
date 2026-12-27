import type { ForwardedMessage } from '@acidify/cecilia-core/model/message';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { Avatar, Button, Modal, Spinner } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, Undo2, X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { composeRendererChain } from '@/components/ExtensionRendererChain';
import Flash from '@/components/Flash';
import { type ForwardTarget, ForwardViewerContext } from '@/components/ForwardCard';
import { collectPictures, ImageViewerProvider } from '@/components/ImageViewer';
import { LinkPreviewList } from '@/components/LinkPreviewList';
import { ContentBubble } from '@/components/SegmentView';
import { standaloneVisualClasses } from '@/components/standalone-style';
import { useStandaloneRenderers } from '@/lib/extensions/registry';
import type { StandaloneRenderContext } from '@/lib/extensions/types';
import { initial, messageTime } from '@/lib/format';
import { getReducedMotion } from '@/lib/media';
import { core, errorMessage } from '@/lib/rpc';

/** A time separator appears when this much passes between two forwarded messages. */
const separatorGap = 5 * 60;
/** Matches `--animate-flash` duration in `styles.css`. */
const highlightDuration = 1500;
/** Default fallback sender name emitted by `@acidify/core` when forwarded node metadata is absent. */
const fallbackSenderName = 'QQ用户';
/** Query parameters commonly used purely for CDN cache-busting rather than user identity. */
const volatileAvatarParams = ['t', '_t', 'ts', 'timestamp'];

interface ForwardedMessageRow {
  kind: 'message';
  key: string;
  message: ForwardedMessage;
  replyTargetKey?: string;
  /** The previous message is from the same sender. */
  continued: boolean;
  /** The next message is from the same sender. */
  followed: boolean;
  /** Directly follows a time separator, which already spaces it from what came before. */
  separated: boolean;
}

type Row = { kind: 'time'; key: string; time: number } | ForwardedMessageRow;

const forwardedMessageKey = (message: ForwardedMessage, index: number) => `message:${index}:${message.seq}`;

function normalizeAvatarKey(avatarUrl: string): string {
  const trimmed = avatarUrl.trim();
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

/**
 * Forwarded messages do not carry a stable sender uin, so adjacent messages are grouped when their displayed identity
 * matches: identical non-empty name plus matching normalized avatar URL, or (when both omit an avatar) identical
 * non-fallback name.
 */
function sameForwardedSender(previous: ForwardedMessage, current: ForwardedMessage): boolean {
  const prevName = previous.senderName.trim();
  const currName = current.senderName.trim();
  if (!prevName || prevName !== currName) return false;
  const prevAvatar = normalizeAvatarKey(previous.avatarUrl);
  const currAvatar = normalizeAvatarKey(current.avatarUrl);
  if (prevAvatar && currAvatar) return prevAvatar === currAvatar;
  if (prevAvatar || currAvatar) return false;
  return prevName !== fallbackSenderName;
}

function isElementVisible(container: HTMLElement, element: HTMLElement): boolean {
  const containerRect = container.getBoundingClientRect();
  const elementRect = element.getBoundingClientRect();
  return elementRect.top >= containerRect.top && elementRect.bottom <= containerRect.bottom;
}

function toRows(messages: readonly ForwardedMessage[]): Row[] {
  const keys = messages.map((message, index) => forwardedMessageKey(message, index));
  const anyKeyBySeq = new Map<number, string>();
  for (const [index, message] of messages.entries()) {
    const key = keys[index];
    if (message.seq > 0 && key && !anyKeyBySeq.has(message.seq)) {
      anyKeyBySeq.set(message.seq, key);
    }
  }

  const rows: Row[] = [];
  const seenKeyBySeq = new Map<number, string>();
  let previous: ForwardedMessageRow | undefined;
  let previousTime: number | undefined;
  for (const [index, message] of messages.entries()) {
    const key = keys[index] ?? forwardedMessageKey(message, index);
    const hasTime = message.time > 0;
    const separated = hasTime && (previousTime === undefined || Math.abs(message.time - previousTime) > separatorGap);
    if (separated) {
      rows.push({ kind: 'time', key: `time:${index}:${message.time}`, time: message.time });
    }
    if (hasTime) previousTime = message.time;
    const reply = message.segments.find((segment) => segment.type === 'reply');
    let replyTargetKey: string | undefined;
    if (reply && Number.isInteger(reply.seq) && reply.seq > 0) {
      // Prefer the nearest preceding message with the quoted seq; fall back to any other match in the bundle.
      const target = seenKeyBySeq.get(reply.seq) ?? anyKeyBySeq.get(reply.seq);
      if (target && target !== key) replyTargetKey = target;
    }
    const continued = !separated && previous !== undefined && sameForwardedSender(previous.message, message);
    if (continued && previous) previous.followed = true;
    previous = {
      kind: 'message',
      key,
      message,
      replyTargetKey,
      continued,
      followed: false,
      separated,
    };
    rows.push(previous);
    if (message.seq > 0) seenKeyBySeq.set(message.seq, key);
  }
  return rows;
}

function ForwardedRow({
  message,
  messageKey,
  peer,
  continued,
  followed,
  separated,
  highlighted,
  highlightSeq,
  rowRef,
  onJumpToReply,
}: {
  message: ForwardedMessage;
  messageKey: string;
  peer?: Peer;
  continued: boolean;
  followed: boolean;
  separated: boolean;
  highlighted: boolean;
  highlightSeq: number;
  rowRef: (element: HTMLDivElement | null) => void;
  onJumpToReply?: () => void;
}) {
  const fileContext = peer ? { peer, outgoing: false } : undefined;
  const { cornerClassName } = standaloneVisualClasses({ outgoing: false, grouped: followed, inForward: true });
  const [only] = message.segments;
  const standaloneCtx: StandaloneRenderContext | undefined =
    message.segments.length === 1 && only
      ? {
          messageKey,
          segment: only,
          outgoing: false,
          grouped: followed,
          inForward: true,
          fileContext,
          actions: {},
          renderDefault: () => null,
        }
      : undefined;
  const standaloneRenderers = useStandaloneRenderers(standaloneCtx?.segment, standaloneCtx);

  return (
    <div
      ref={rowRef}
      className={`relative isolate flex gap-2.5 px-5 ${separated ? 'pt-0' : continued ? 'pt-1.5' : 'pt-4'}`}
    >
      {highlighted && (
        <Flash
          key={highlightSeq}
          className={`-bottom-0.5 ${separated ? '-top-0.5' : continued ? 'top-1' : 'top-3.5'}`}
        />
      )}
      <div className="w-8 shrink-0">
        {!continued && (
          <Avatar size="sm" color="accent" variant="soft" className="shrink-0">
            {message.avatarUrl && <Avatar.Image src={message.avatarUrl} alt="" loading="lazy" />}
            <Avatar.Fallback>{initial(message.senderName)}</Avatar.Fallback>
          </Avatar>
        )}
      </div>
      <div className="flex min-w-0 max-w-[min(80%,32rem)] flex-col items-start">
        {!continued && <span className="mb-1 max-w-full truncate px-1 text-muted text-xs">{message.senderName}</span>}
        {standaloneRenderers.length > 0 && standaloneCtx ? (
          composeRendererChain(
            standaloneRenderers,
            (entry, renderDefault) => entry.renderer.render({ ...standaloneCtx, renderDefault }),
            () => null,
          )
        ) : (
          <>
            <ContentBubble
              segments={message.segments}
              messageKey={messageKey}
              fileContext={fileContext}
              onJumpToReply={onJumpToReply}
              className={`${cornerClassName} bg-bubble-in text-bubble-in-foreground`}
            />
            <LinkPreviewList segments={message.segments} />
          </>
        )}
      </div>
    </div>
  );
}

function ForwardBody({ resId, peer }: { resId: string; peer?: Peer }) {
  const query = useQuery(core.messages.forwarded.queryOptions({ resId }, { staleTime: Number.POSITIVE_INFINITY }));
  const rows = useMemo(() => (query.data ? toRows(query.data) : []), [query.data]);
  const pictures = useMemo(
    () => (query.data ? collectPictures(query.data, forwardedMessageKey, (message) => message.segments) : []),
    [query.data],
  );
  const scrollRef = useRef<HTMLDivElement>(null);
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

  const flashRow = useCallback((key: string) => {
    setHighlight((previous) => ({ key, seq: (previous?.seq ?? 0) + 1 }));
    clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => setHighlight(undefined), highlightDuration);
  }, []);

  const scrollToRow = useCallback(
    (targetKey: string) => {
      const container = scrollRef.current;
      const element = rowElementsRef.current.get(targetKey);
      if (!container || !element) return;
      const containerRect = container.getBoundingClientRect();
      const elementRect = element.getBoundingClientRect();
      const offset =
        elementRect.height < container.clientHeight ? (container.clientHeight - elementRect.height) / 2 : 0;
      const top = Math.max(0, container.scrollTop + (elementRect.top - containerRect.top) - offset);
      const reducedMotion = getReducedMotion();
      container.scrollTo({ top, behavior: reducedMotion ? 'auto' : 'smooth' });
      flashRow(targetKey);
    },
    [flashRow],
  );

  const jumpToReply = useCallback(
    (targetKey: string, originKey: string) => {
      const container = scrollRef.current;
      const element = rowElementsRef.current.get(targetKey);
      if (!container || !element) return;
      if (!isElementVisible(container, element)) {
        setJumpStack((previous) => (previous.at(-1) === originKey ? previous : [...previous, originKey]));
      }
      scrollToRow(targetKey);
    },
    [scrollToRow],
  );

  const returnToOrigin = useCallback(() => {
    const originKey = jumpStack.at(-1);
    if (!originKey) return;
    setJumpStack((previous) => previous.slice(0, -1));
    scrollToRow(originKey);
  }, [jumpStack, scrollToRow]);

  if (query.isPending) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (query.isError) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-danger text-sm">{errorMessage(query.error)}</p>
        <Button variant="secondary" size="sm" onPress={() => void query.refetch()} isPending={query.isFetching}>
          重试
        </Button>
      </div>
    );
  }
  if (rows.length === 0) {
    return <p className="flex min-h-0 flex-1 items-center justify-center text-muted text-sm">暂无转发消息</p>;
  }
  return (
    <ImageViewerProvider items={pictures}>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto pb-4">
          {rows.map((row) => {
            if (row.kind === 'time') {
              return (
                <p key={row.key} className="px-5 pt-5 pb-3 text-center text-[11px] text-muted">
                  {messageTime(row.time)}
                </p>
              );
            }
            const { replyTargetKey } = row;
            return (
              <ForwardedRow
                key={row.key}
                messageKey={row.key}
                message={row.message}
                peer={peer}
                continued={row.continued}
                followed={row.followed}
                separated={row.separated}
                highlighted={highlight?.key === row.key}
                highlightSeq={highlight?.seq ?? 0}
                rowRef={(element) => {
                  if (element) rowElementsRef.current.set(row.key, element);
                  else rowElementsRef.current.delete(row.key);
                }}
                onJumpToReply={replyTargetKey ? () => jumpToReply(replyTargetKey, row.key) : undefined}
              />
            );
          })}
        </div>
        <div
          inert={jumpStack.length === 0}
          data-hidden={jumpStack.length === 0}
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

/**
 * Hosts the forwarded-message viewer above a message list so scrolling a card out of view does not close it.
 * Nested forwards push onto a stack and can step back to the enclosing bundle.
 */
export function ForwardViewerProvider({ peer, children }: { peer?: Peer; children: ReactNode }) {
  const [nav, setNav] = useState<{ stack: ForwardTarget[]; direction: -1 | 0 | 1 }>({ stack: [], direction: 0 });
  const open = useCallback((target: ForwardTarget) => {
    setNav((previous) => {
      if (previous.stack.at(-1)?.resId === target.resId) return previous;
      return {
        stack: [...previous.stack, target],
        direction: previous.stack.length > 0 ? 1 : 0,
      };
    });
  }, []);
  const current = nav.stack.at(-1);
  const canGoBack = nav.stack.length > 1;
  const close = () => setNav({ stack: [], direction: 0 });
  const back = () =>
    setNav((previous) => ({
      stack: previous.stack.slice(0, -1),
      direction: -1,
    }));
  const bodyMotion =
    nav.direction > 0
      ? 'motion-safe:animate-slide-in-right'
      : nav.direction < 0
        ? 'motion-safe:animate-slide-in-left'
        : '';

  return (
    <ForwardViewerContext value={open}>
      {children}
      <Modal.Backdrop
        isOpen={current !== undefined}
        onOpenChange={(isOpen) => !isOpen && close()}
        isDismissable
        className="app-no-drag"
      >
        <Modal.Container size="lg" scroll="inside">
          <Modal.Dialog className="h-[min(80vh,600px)] overflow-hidden rounded-2xl bg-background p-0">
            {current && (
              <>
                <header className="grid h-12 shrink-0 grid-cols-[2rem_1fr_2rem] items-center gap-2 border-separator border-b bg-surface px-3.5">
                  <div className="flex items-center">
                    <div inert={!canGoBack} data-hidden={!canGoBack} className="pop-toggle">
                      <Button variant="ghost" size="sm" isIconOnly aria-label="返回" onPress={back}>
                        <ChevronLeft className="size-4" />
                      </Button>
                    </div>
                  </div>
                  <Modal.Heading
                    key={current.resId}
                    className={`truncate text-center font-medium text-foreground text-sm ${bodyMotion}`}
                  >
                    {current.title}
                  </Modal.Heading>
                  <div className="flex items-center justify-end">
                    <Button variant="ghost" size="sm" isIconOnly aria-label="关闭" onPress={close}>
                      <X className="size-4" />
                    </Button>
                  </div>
                </header>
                <div key={current.resId} className={`flex min-h-0 flex-1 flex-col ${bodyMotion}`}>
                  <ForwardBody resId={current.resId} peer={peer} />
                </div>
              </>
            )}
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </ForwardViewerContext>
  );
}
