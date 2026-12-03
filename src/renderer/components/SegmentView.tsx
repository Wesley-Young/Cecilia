import { Dropdown, Separator, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Copy, ImageOff, Undo2, Video } from 'lucide-react';
import { type KeyboardEvent, type MouseEvent, type ReactNode, useState } from 'react';

import { copyableText, type Segment, summarize } from '#core/model/segment.ts';
import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { FaceView, type InlineFaceSize, InlineSummary } from '@/components/FaceView';
import { FileCard, type FileContext } from '@/components/FileCard';
import { ForwardCard } from '@/components/ForwardCard';
import {
  imageUrlLifetime,
  isPicture,
  type PictureSegment,
  pictureItemId,
  useImageViewer,
} from '@/components/ImageViewer';
import { VoiceMessage } from '@/components/VoiceMessage';
import { core, errorMessage, shell } from '@/lib/rpc';

export { isPicture, type PictureSegment };

/** Images are scaled down to fit this box, keeping their shape. */
const imageBox = 240;
/** Animated stickers (`subType = 1`) are shown 1/4 smaller than regular images. */
const stickerScale = 3 / 4;
/** Very long or wide images are cropped to at most this ratio between their long and short sides. */
const maxAspect = 3;
/** Market faces are square. */
const marketFaceSize = 120;
/** Carries the address of a picture dragged out of a message, so the composer can insert the picture itself. */
export const imageDragType = 'application/x-cecilia-image';

const isCopyShortcut = (event: KeyboardEvent) =>
  event.key.toLowerCase() === 'c' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey;

function copyText(text: string) {
  if (!text) return;
  navigator.clipboard.writeText(text).catch(() => toast.danger('复制失败'));
}

/** Selected text when the browser selection lies entirely inside `container`; empty otherwise. */
function selectedTextIn(container: HTMLElement): string {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.anchorNode || !selection.focusNode) return '';
  if (!container.contains(selection.anchorNode) || !container.contains(selection.focusNode)) return '';
  return selection.toString();
}

/** Pictures take lines of their own, so the line breaks next to them would only leave blank lines. */
export function trimAroundPictures(segments: readonly Segment[]): Segment[] {
  return segments.map((segment, index) => {
    if (segment.type !== 'text') return segment;
    const before = segments[index - 1];
    const after = segments[index + 1];
    let { text } = segment;
    if (before && isPicture(before)) text = text.replace(/^\r?\n/, '');
    if (after && isPicture(after)) text = text.replace(/\r?\n$/, '');
    return { ...segment, text };
  });
}

/**
 * A mention reads as a word of its own: the text after it starts with one space. Most senders type that space
 * already, so it is added only where it is missing.
 */
export function spaceAfterMentions(segments: readonly Segment[]): Segment[] {
  return segments.map((segment, index) => {
    if (segment.type !== 'text' || segments[index - 1]?.type !== 'mention' || /^\s/.test(segment.text)) return segment;
    return { ...segment, text: ` ${segment.text}` };
  });
}

function fitImage(width: number, height: number) {
  // Some images come without a size.
  if (width <= 0 || height <= 0) return { width: imageBox / 2, height: imageBox / 2 };
  // The long side shrinks to the box; the short side follows the clamped ratio, and the picture is cropped to it.
  const ratio = Math.min(Math.max(width / height, 1 / maxAspect), maxAspect);
  const long = Math.min(imageBox, Math.max(width, height));
  return ratio >= 1
    ? { width: long, height: Math.round(long / ratio) }
    : { width: Math.round(long * ratio), height: long };
}

function fit(width: number, height: number, sticker: boolean) {
  const size = fitImage(width, height);
  if (!sticker) return size;
  return {
    width: Math.max(1, Math.round(size.width * stickerScale)),
    height: Math.max(1, Math.round(size.height * stickerScale)),
  };
}

/**
 * Keeps its size while loading, so the message list does not jump when the picture arrives. Once loaded, a click
 * selects it, Ctrl+C (Cmd+C on macOS) or the right-click menu copies it, and a double click (or Enter) opens it in
 * the viewer.
 */
function Picture(props: {
  src: string | undefined;
  failed: boolean;
  width: number;
  height: number;
  alt: string;
  className: string;
  onOpen?: () => void;
  onRecall?: () => void;
}) {
  const { src, width, height, alt, className, onOpen, onRecall } = props;
  const copy = useMutation(shell.clipboard.copyImage.mutationOptions());
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const [loaded, setLoaded] = useState<string>();
  const [broken, setBroken] = useState<string>();
  const failed = props.failed || (src !== undefined && src === broken);
  const ready = src !== undefined && src === loaded && !failed;
  const box = `block max-w-full overflow-hidden ${ready ? '' : 'bg-current/10'} ${className}`;
  const style = { width, aspectRatio: `${width} / ${height}` };

  const copyPicture = () => {
    if (!src) return;
    copy.mutate({ src }, { onError: (error) => toast.danger(errorMessage(error)) });
  };
  const openMenu = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.currentTarget instanceof HTMLButtonElement) event.currentTarget.focus();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };
  const menu = (ready || onRecall) && (
    <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
      <Dropdown.Menu
        aria-label="图片操作"
        autoFocus="first"
        className="gap-0.5"
        onAction={(key) => {
          setMenuAt(undefined);
          if (key === 'copy') copyPicture();
          if (key === 'recall') onRecall?.();
        }}
      >
        {ready && <ContextMenuItem id="copy" icon={<Copy className="size-3.5" />} label="复制" />}
        {ready && onRecall && <Separator />}
        {onRecall && (
          <ContextMenuItem id="recall" variant="danger" icon={<Undo2 className="size-3.5" />} label="撤回" />
        )}
      </Dropdown.Menu>
    </ContextMenu>
  );

  if (failed) {
    return (
      <>
        <span
          onContextMenu={onRecall ? openMenu : undefined}
          className={`${box} flex items-center justify-center ${menuAt ? 'ring-2 ring-focus' : ''}`}
          style={style}
        >
          <ImageOff className="size-5 opacity-60" aria-label="图片加载失败" />
        </span>
        {menu}
      </>
    );
  }
  const image = src && (
    <img
      src={src}
      alt={alt}
      onLoad={() => setLoaded(src)}
      onError={() => setBroken(src)}
      // Other apps still get the image as the browser offers it; the composer reads this instead.
      onDragStart={(event) => {
        event.dataTransfer.setData(imageDragType, src);
        event.dataTransfer.effectAllowed = 'copy';
      }}
      className="size-full object-cover"
    />
  );
  if (!ready) {
    return (
      <>
        <span
          onContextMenu={onRecall ? openMenu : undefined}
          className={`${box} ${menuAt ? 'ring-2 ring-focus' : ''}`}
          style={style}
        >
          {image}
        </span>
        {menu}
      </>
    );
  }

  const open = () => onOpen?.();
  const onKeyDown = (event: KeyboardEvent) => {
    if (!isCopyShortcut(event)) return;
    event.preventDefault();
    event.stopPropagation();
    copyPicture();
  };
  return (
    <>
      <button
        type="button"
        // Focus is the selection: a click selects, a click anywhere else clears it.
        onClick={(event) => {
          event.stopPropagation();
          event.currentTarget.focus();
          // Enter and Space, which report no clicks, stand in for the double click.
          if (event.detail === 0) open();
        }}
        onDoubleClick={open}
        onKeyDown={onKeyDown}
        onContextMenu={openMenu}
        className={`${box} relative cursor-default outline-none focus:ring-2 focus:ring-focus ${menuAt ? 'ring-2 ring-focus' : ''}`}
        style={style}
      >
        {image}
      </button>
      {menu}
    </>
  );
}

function ImageView({
  segment,
  className,
  onOpen,
  onRecall,
}: {
  segment: Extract<Segment, { type: 'image' }>;
  className: string;
  onOpen?: () => void;
  onRecall?: () => void;
}) {
  const url = useQuery(core.media.imageUrl.queryOptions({ fileId: segment.fileId }, { staleTime: imageUrlLifetime }));
  return (
    <Picture
      src={url.data}
      failed={url.isError}
      {...fit(segment.width, segment.height, segment.subType === 'sticker')}
      alt={segment.summary}
      className={className}
      onOpen={onOpen}
      onRecall={onRecall}
    />
  );
}

/** An image or a market face, on a line of its own. */
export function PictureView({
  segment,
  id,
  className,
  onRecall,
}: {
  segment: PictureSegment;
  /** Stable id in the surrounding gallery, so the viewer can step to adjacent pictures. */
  id?: string;
  className: string;
  onRecall?: () => void;
}) {
  const openViewer = useImageViewer();
  const onOpen = openViewer ? () => openViewer({ id: id ?? '', segment }) : undefined;
  if (segment.type === 'image') {
    return <ImageView segment={segment} className={className} onOpen={onOpen} onRecall={onRecall} />;
  }
  return (
    <Picture
      src={segment.url}
      failed={false}
      width={marketFaceSize}
      height={marketFaceSize}
      alt={segment.summary}
      className={className}
      onOpen={onOpen}
      onRecall={onRecall}
    />
  );
}

/** A placeholder for media the skeleton does not load yet. */
function Placeholder({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-current/10 px-1.5 py-0.5 align-middle text-[13px]">
      {icon}
      {children}
    </span>
  );
}

export function SegmentView({
  segment,
  pictureId,
  playbackId,
  outgoing,
  faceSize = 'md',
  fileContext,
  onRecall,
}: {
  segment: Segment;
  pictureId?: string;
  playbackId?: string;
  outgoing?: boolean;
  faceSize?: InlineFaceSize;
  fileContext?: FileContext;
  onRecall?: () => void;
}) {
  switch (segment.type) {
    case 'text':
      return <>{segment.text}</>;
    case 'mention':
      return <span className="font-medium">{segment.name}</span>;
    case 'face':
      return <FaceView faceId={segment.faceId} summary={segment.summary} isLarge={segment.isLarge} size={faceSize} />;
    case 'image':
    case 'market-face':
      return <PictureView segment={segment} id={pictureId} className="my-1 rounded-lg" onRecall={onRecall} />;
    case 'record':
      return <VoiceMessage segment={segment} playbackId={playbackId ?? segment.fileId} outgoing={outgoing} embedded />;
    case 'video':
      return <Placeholder icon={<Video className="size-3.5" />}>视频</Placeholder>;
    case 'file':
      return <FileCard segment={segment} context={fileContext} className="my-1 rounded-xl border border-separator" />;
    case 'forward':
      return <ForwardCard segment={segment} className="my-1 rounded-xl border border-separator" />;
    case 'reply':
      // Rendered by the bubble as a quote above the text.
      return null;
    default:
      return <span className="opacity-80">{summarize([segment])}</span>;
  }
}

/** The quoted message above a reply; with `onJump`, it scrolls to that message. */
export function ReplyQuote({
  segment,
  senderName,
  onJump,
}: {
  segment: Extract<Segment, { type: 'reply' }>;
  /** Live sender name when known; overrides the name saved with the reply. */
  senderName?: string | null;
  onJump?: () => void;
}) {
  const quote = 'mb-1.5 block border-current/40 border-l-2 pl-2 text-xs opacity-75';
  const displayName = senderName || segment.senderName;
  // Spans, since a button only holds phrasing content.
  const content = (
    <>
      {displayName && <span className="block truncate font-medium">{displayName}</span>}
      <span className="line-clamp-2">
        <InlineSummary segments={segment.segments} />
      </span>
    </>
  );
  if (!onJump) return <div className={quote}>{content}</div>;
  return (
    <button
      type="button"
      onClick={onJump}
      className={`${quote} w-full cursor-pointer text-left outline-none transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-current/60`}
    >
      {content}
    </button>
  );
}

/** Whether the message body (ignoring any reply quote and blank text) consists solely of normal faces. */
function isFacesOnly(segments: readonly Segment[]): boolean {
  let hasFace = false;
  for (const segment of segments) {
    if (segment.type === 'reply') continue;
    if (segment.type === 'text' && segment.text.trim() === '') continue;
    if (segment.type === 'face' && !segment.isLarge) {
      hasFace = true;
      continue;
    }
    return false;
  }
  return hasFace;
}

/**
 * A selectable message bubble: clicking focuses it so Ctrl+C (Cmd+C on macOS) copies its full text (or the selected
 * text when a range is highlighted inside it), and right-clicking opens a context menu.
 */
export function ContentBubble({
  segments,
  messageKey,
  outgoing,
  fileContext,
  resolveSenderName,
  onJumpToReply,
  onRecall,
  className,
}: {
  segments: readonly Segment[];
  /** Stable key of the enclosing message, used to identify pictures and voice segments. */
  messageKey?: string | number;
  outgoing?: boolean;
  fileContext?: FileContext;
  /** Resolves a quoted sender's current display name in group chats. */
  resolveSenderName?: (uin: number) => string | undefined;
  onJumpToReply?: () => void;
  onRecall?: () => void;
  className: string;
}) {
  const [menu, setMenu] = useState<{ at: MenuPosition; text: string }>();
  const reply = segments.find((segment) => segment.type === 'reply');
  const faceSize = isFacesOnly(segments) ? 'lg' : 'md';

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || !isCopyShortcut(event)) return;
    const text = selectedTextIn(event.currentTarget) || copyableText(segments);
    if (!text) return;
    event.preventDefault();
    copyText(text);
  };

  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const selected = selectedTextIn(event.currentTarget);
    // Keep a partial text selection intact; otherwise select the bubble itself.
    if (!selected) event.currentTarget.focus();
    setMenu({ at: { x: event.clientX, y: event.clientY }, text: selected || copyableText(segments) });
  };

  return (
    <>
      <div
        tabIndex={0}
        onKeyDown={onKeyDown}
        onContextMenu={onContextMenu}
        // Long links and other unbroken runs wrap anywhere instead of widening the bubble.
        className={`selectable min-w-0 whitespace-pre-wrap wrap-anywhere rounded-2xl px-3.5 py-2 text-[14px] leading-relaxed shadow-xs outline-none focus:ring-2 focus:ring-focus focus:ring-offset-1 focus:ring-offset-background ${
          menu ? 'ring-2 ring-focus ring-offset-1 ring-offset-background' : ''
        } ${className}`}
      >
        {reply && (
          <ReplyQuote segment={reply} senderName={resolveSenderName?.(reply.senderUin)} onJump={onJumpToReply} />
        )}
        {spaceAfterMentions(trimAroundPictures(segments)).map((segment, index) => (
          // Segments never reorder within a message.
          <SegmentView
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            key={index}
            segment={segment}
            pictureId={messageKey !== undefined ? pictureItemId(messageKey, index) : undefined}
            playbackId={messageKey !== undefined ? `voice:${messageKey}:${index}` : undefined}
            outgoing={outgoing}
            faceSize={faceSize}
            fileContext={fileContext}
            onRecall={onRecall}
          />
        ))}
      </div>
      <ContextMenu at={menu?.at} onClose={() => setMenu(undefined)}>
        <Dropdown.Menu
          aria-label="消息操作"
          autoFocus="first"
          className="gap-0.5"
          disabledKeys={menu?.text ? undefined : ['copy']}
          onAction={(key) => {
            const text = menu?.text ?? '';
            setMenu(undefined);
            if (key === 'copy') copyText(text);
            if (key === 'recall') onRecall?.();
          }}
        >
          <ContextMenuItem id="copy" icon={<Copy className="size-3.5" />} label="复制" />
          {onRecall && <Separator />}
          {onRecall && (
            <ContextMenuItem id="recall" variant="danger" icon={<Undo2 className="size-3.5" />} label="撤回" />
          )}
        </Dropdown.Menu>
      </ContextMenu>
    </>
  );
}
