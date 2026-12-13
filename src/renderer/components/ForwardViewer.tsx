import { Avatar, Button, Modal, Spinner } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, X } from 'lucide-react';
import { type ReactNode, useCallback, useMemo, useState } from 'react';

import { parseLightApp } from '#core/model/light-app.ts';
import type { ForwardedMessage } from '#core/model/message.ts';
import type { Peer } from '#core/model/peer.ts';
import { isSuperFace, SuperFaceView } from '@/components/FaceView';
import { FileCard } from '@/components/FileCard';
import { ForwardCard, type ForwardTarget, ForwardViewerContext } from '@/components/ForwardCard';
import { collectPictures, ImageViewerProvider, pictureItemId } from '@/components/ImageViewer';
import { LightAppCard } from '@/components/LightAppCard';
import { LinkPreviewList } from '@/components/LinkPreviewList';
import { ContentBubble, isPicture, PictureView, VideoView } from '@/components/SegmentView';
import { VoiceMessage } from '@/components/VoiceMessage';
import { initial, messageTime } from '@/lib/format';
import { core, errorMessage } from '@/lib/rpc';

/** A time separator appears when this much passes between two forwarded messages. */
const separatorGap = 5 * 60;

type Row = { kind: 'time'; key: string; time: number } | { kind: 'message'; key: string; message: ForwardedMessage };

const forwardedMessageKey = (message: ForwardedMessage, index: number) => `message:${index}:${message.seq}`;

function toRows(messages: readonly ForwardedMessage[]): Row[] {
  const rows: Row[] = [];
  let previousTime: number | undefined;
  for (const [index, message] of messages.entries()) {
    if (message.time > 0 && (previousTime === undefined || message.time - previousTime > separatorGap)) {
      rows.push({ kind: 'time', key: `time:${index}:${message.time}`, time: message.time });
    }
    if (message.time > 0) previousTime = message.time;
    rows.push({ kind: 'message', key: forwardedMessageKey(message, index), message });
  }
  return rows;
}

function ForwardedRow({ message, messageKey, peer }: { message: ForwardedMessage; messageKey: string; peer?: Peer }) {
  // A lone picture, video, super face, nested forward card, file card, light-app card, or voice stands with its own layout.
  const [only] = message.segments;
  const picture = message.segments.length === 1 && only && isPicture(only) ? only : undefined;
  const video = message.segments.length === 1 && only?.type === 'video' ? only : undefined;
  const superFace = message.segments.length === 1 && only && isSuperFace(only) ? only : undefined;
  const forward = message.segments.length === 1 && only?.type === 'forward' ? only : undefined;
  const file = message.segments.length === 1 && only?.type === 'file' ? only : undefined;
  const lightApp =
    message.segments.length === 1 && only?.type === 'light-app' ? parseLightApp(only.appName, only.payload) : null;
  const record = message.segments.length === 1 && only?.type === 'record' ? only : undefined;
  const fileContext = peer ? { peer, outgoing: false } : undefined;
  return (
    <div className="flex gap-2.5 pt-3">
      <Avatar size="sm" color="accent" variant="soft" className="shrink-0">
        {message.avatarUrl && <Avatar.Image src={message.avatarUrl} alt="" loading="lazy" />}
        <Avatar.Fallback>{initial(message.senderName)}</Avatar.Fallback>
      </Avatar>
      <div className="flex min-w-0 max-w-[min(80%,32rem)] flex-col items-start">
        <span className="mb-1 max-w-full truncate px-1 text-muted text-xs">{message.senderName}</span>
        {picture ? (
          <PictureView segment={picture} id={pictureItemId(messageKey, 0)} className="rounded-2xl" />
        ) : video ? (
          <VideoView segment={video} className="rounded-2xl" />
        ) : superFace ? (
          <SuperFaceView segment={superFace} standalone />
        ) : forward ? (
          <ForwardCard segment={forward} className="rounded-2xl rounded-tl-md shadow-xs" />
        ) : file ? (
          <FileCard segment={file} context={fileContext} className="rounded-2xl rounded-tl-md shadow-xs" />
        ) : lightApp ? (
          <LightAppCard card={lightApp} className="rounded-2xl rounded-tl-md shadow-xs" />
        ) : record ? (
          <VoiceMessage
            segment={record}
            playbackId={`voice:forward:${messageKey}:0`}
            className="rounded-2xl rounded-tl-md bg-bubble-in text-bubble-in-foreground shadow-xs"
          />
        ) : (
          <>
            <ContentBubble
              segments={message.segments}
              messageKey={messageKey}
              fileContext={fileContext}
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
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
        {rows.map((row) =>
          row.kind === 'time' ? (
            <p key={row.key} className="pt-4 pb-1 text-center text-[11px] text-muted">
              {messageTime(row.time)}
            </p>
          ) : (
            <ForwardedRow key={row.key} messageKey={row.key} message={row.message} peer={peer} />
          ),
        )}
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
