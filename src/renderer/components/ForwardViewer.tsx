import type { ForwardedMessage } from '@acidify/cecilia-core/model/message';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import type { PluginMessageBubbleMessage } from '@acidify/cecilia-plugin-sdk/ui';
import { Button, Modal, Spinner } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { type ForwardTarget, ForwardViewerContext } from '@/components/ForwardCard';
import { StaticMessageList } from '@/components/StaticMessageView';
import { core, errorMessage } from '@/lib/rpc';

/** Default fallback sender name emitted by `@acidify/core` when forwarded node metadata is absent. */
const fallbackSenderName = 'QQ用户';

function toStaticMessages(forwarded: readonly ForwardedMessage[]): PluginMessageBubbleMessage[] {
  return forwarded.map((item, index) => {
    const trimmedName = item.senderName.trim();
    const hasAvatar = item.avatarUrl.trim().length > 0;
    const isAnonymousFallback = !hasAvatar && trimmedName === fallbackSenderName;
    return {
      id: `forward:${index}:${item.seq}`,
      seq: item.seq > 0 ? item.seq : null,
      time: item.time,
      sender: {
        name: item.senderName,
        avatarUrl: item.avatarUrl || null,
        ...(isAnonymousFallback ? { groupKey: null } : {}),
      },
      segments: item.segments,
      status: 'sent',
      outgoing: false,
    };
  });
}

function ForwardBody({ resId, peer }: { resId: string; peer?: Peer }) {
  const query = useQuery(core.messages.forwarded.queryOptions({ resId }, { staleTime: Number.POSITIVE_INFINITY }));
  const messages = useMemo(() => (query.data ? toStaticMessages(query.data) : []), [query.data]);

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
  return (
    <StaticMessageList
      messages={messages}
      filePeer={peer}
      align="left"
      showReturnToOrigin
      empty={<p className="flex min-h-0 flex-1 items-center justify-center text-muted text-sm">暂无转发消息</p>}
    />
  );
}

/**
 * Hosts the forwarded-message viewer above a message list so scrolling a card out of view does not close it.
 * Nested forwards push onto a stack and can step back to the enclosing bundle.
 */
export function ForwardViewerProvider({
  peer,
  resetKey,
  children,
}: {
  peer?: Peer;
  /** Changing this key (e.g. when switching accounts) closes any open forwarded bundle modal. */
  resetKey?: string;
  children: ReactNode;
}) {
  const [nav, setNav] = useState<{ stack: ForwardTarget[]; direction: -1 | 0 | 1 }>({ stack: [], direction: 0 });
  const prevResetKeyRef = useRef(resetKey);
  useEffect(() => {
    if (prevResetKeyRef.current === resetKey) return;
    prevResetKeyRef.current = resetKey;
    setNav({ stack: [], direction: 0 });
  }, [resetKey]);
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
                  <ForwardBody resId={current.resId} peer={current.peer ?? peer} />
                </div>
              </>
            )}
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </ForwardViewerContext>
  );
}
