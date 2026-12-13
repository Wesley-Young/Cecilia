import { Avatar, Button, Modal, Spinner } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, Undo2, X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { ForwardedMessage } from '#core/model/message.ts';
import type { Peer } from '#core/model/peer.ts';
import { ExtensionErrorBoundary } from '@/components/ExtensionErrorBoundary';
import Flash from '@/components/Flash';
import { type ForwardTarget, ForwardViewerContext } from '@/components/ForwardCard';
import { collectPictures, ImageViewerProvider } from '@/components/ImageViewer';
import { LinkPreviewList } from '@/components/LinkPreviewList';
import { ContentBubble } from '@/components/SegmentView';
import { useStandaloneRenderer } from '@/lib/extensions/registry';
import type { StandaloneRenderContext } from '@/lib/extensions/types';
import { initial, messageTime } from '@/lib/format';
import { core, errorMessage } from '@/lib/rpc';

/** A time separator appears when this much passes between two forwarded messages. */
const separatorGap = 5 * 60;
/** Matches `--animate-flash` duration in `styles.css`. */
const highlightDuration = 1500;

type Row =
  | { kind: 'time'; key: string; time: number }
  | { kind: 'message'; key: string; message: ForwardedMessage; replyTargetKey?: string };

const forwardedMessageKey = (message: ForwardedMessage, index: number) => `message:${index}:${message.seq}`;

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
  let previousTime: number | undefined;
  for (const [index, message] of messages.entries()) {
    const key = keys[index] ?? forwardedMessageKey(message, index);
    if (message.time > 0 && (previousTime === undefined || message.time - previousTime > separatorGap)) {
      rows.push({ kind: 'time', key: `time:${index}:${message.time}`, time: message.time });
    }
    if (message.time > 0) previousTime = message.time;
    const reply = message.segments.find((segment) => segment.type === 'reply');
    let replyTargetKey: string | undefined;
    if (reply && Number.isInteger(reply.seq) && reply.seq > 0) {
      // Prefer the nearest preceding message with the quoted seq; fall back to any other match in the bundle.
      const target = seenKeyBySeq.get(reply.seq) ?? anyKeyBySeq.get(reply.seq);
      if (target && target !== key) replyTargetKey = target;
    }
    rows.push({ kind: 'message', key, message, replyTargetKey });
    if (message.seq > 0) seenKeyBySeq.set(message.seq, key);
  }
  return rows;
}

function ForwardedRow({
  message,
  messageKey,
  peer,
  highlighted,
  highlightSeq,
  rowRef,
  onJumpToReply,
}: {
  message: ForwardedMessage;
  messageKey: string;
  peer?: Peer;
  highlighted: boolean;
  highlightSeq: number;
  rowRef: (element: HTMLDivElement | null) => void;
  onJumpToReply?: () => void;
}) {
  const fileContext = peer ? { peer, outgoing: false } : undefined;
  const [only] = message.segments;
  const standaloneCtx: StandaloneRenderContext | undefined =
    message.segments.length === 1 && only
      ? {
          messageKey,
          segment: only,
          outgoing: false,
          cornerClassName: 'rounded-tl-md',
          dimClassName: '',
          mediaClassName: 'rounded-2xl',
          cardClassName: 'rounded-2xl rounded-tl-md shadow-xs',
          inForward: true,
          fileContext,
          actions: {},
        }
      : undefined;
  const standalone = useStandaloneRenderer(standaloneCtx?.segment, standaloneCtx);

  return (
    <div ref={rowRef} className="relative isolate flex gap-2.5 px-5 pt-3">
      {highlighted && <Flash key={highlightSeq} className="top-2.5 -bottom-0.5" />}
      <Avatar size="sm" color="accent" variant="soft" className="shrink-0">
        {message.avatarUrl && <Avatar.Image src={message.avatarUrl} alt="" loading="lazy" />}
        <Avatar.Fallback>{initial(message.senderName)}</Avatar.Fallback>
      </Avatar>
      <div className="flex min-w-0 max-w-[min(80%,32rem)] flex-col items-start">
        <span className="mb-1 max-w-full truncate px-1 text-muted text-xs">{message.senderName}</span>
        {standalone && standaloneCtx ? (
          <ExtensionErrorBoundary extensionId={standalone.extensionId}>
            {standalone.renderer.render(standaloneCtx)}
          </ExtensionErrorBoundary>
        ) : (
          <>
            <ContentBubble
              segments={message.segments}
              messageKey={messageKey}
              fileContext={fileContext}
              onJumpToReply={onJumpToReply}
              className="rounded-tl-md bg-bubble-in text-bubble-in-foreground"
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
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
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
                <p key={row.key} className="px-5 pt-4 pb-1 text-center text-[11px] text-muted">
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
