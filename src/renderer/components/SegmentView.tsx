import { Dropdown, Separator, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  Copy,
  ExternalLink,
  ImageOff,
  Link2,
  MessageCirclePlus,
  QrCode,
  Reply,
  RotateCw,
  Trash2,
  Undo2,
  Video,
} from 'lucide-react';
import { type ClipboardEvent, type KeyboardEvent, type MouseEvent, type ReactNode, useState } from 'react';

import { parseLightApp } from '#core/model/light-app.ts';
import { peerKey } from '#core/model/peer.ts';
import { type ImageSubType, isMarkdownFallbackSegment, type Segment, summarize } from '#core/model/segment.ts';
import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { useExternalLink } from '@/components/ExternalLinkDialog';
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
import { LightAppCard } from '@/components/LightAppCard';
import { LinkedText } from '@/components/LinkedText';
import { type MarkdownSource, MarkdownView } from '@/components/MarkdownView';
import { useMessageReactionMenu } from '@/components/ReactionBar';
import { VoiceMessage } from '@/components/VoiceMessage';
import {
  type ClipboardPart,
  clipboardPeerAttr,
  copyableParts,
  copyImage,
  copyParts,
  imageFileIdAttr,
  imageSrcAttr,
  imageSubTypeAttr,
  imageSummaryAttr,
  mentionNameAttr,
  mentionUinAttr,
  selectedPartsIn,
  writePartsToDataTransfer,
} from '@/lib/clipboard';
import { isQmShareUrl, parseQmUrl } from '@/lib/qm';
import { core, errorMessage } from '@/lib/rpc';
import { usePanguIncoming } from '@/lib/toolbox';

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
/** Carries the `fileId` of a picture dragged out of a message so an expired URL can be refreshed on drop. */
export const imageFileIdDragType = 'application/x-cecilia-image-file-id';
/** Carries the `ImageSubType` of a picture dragged out of a message so stickers stay stickers when re-sent. */
export const imageSubTypeDragType = 'application/x-cecilia-image-subtype';

const isCopyShortcut = (event: KeyboardEvent) =>
  event.key.toLowerCase() === 'c' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey;

function copySelection(parts: readonly ClipboardPart[]) {
  if (parts.length === 0) return;
  copyParts(parts).catch(() => toast.danger('复制失败'));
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
  fileId?: string;
  src: string | undefined;
  subType: ImageSubType;
  failed: boolean;
  width: number;
  height: number;
  alt: string;
  className: string;
  onOpen?: () => void;
  onReply?: () => void;
  onPlusOne?: () => void;
  onRecall?: () => void;
  onRetry?: () => void;
  onDelete?: () => void;
}) {
  const {
    fileId,
    src,
    subType,
    width,
    height,
    alt,
    className,
    onOpen,
    onReply,
    onPlusOne,
    onRecall,
    onRetry,
    onDelete,
  } = props;
  const copy = useMutation({ mutationFn: copyImage });
  const reactionMenu = useMessageReactionMenu();
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const [loaded, setLoaded] = useState<string>();
  const [broken, setBroken] = useState<string>();
  const failed = props.failed || (src !== undefined && src === broken);
  const ready = src !== undefined && src === loaded && !failed;
  // Regular images need a readable image URL to `+1`, whereas market faces resend from stored protocol metadata.
  const showPlusOne = Boolean(onPlusOne) && (!failed || !fileId);
  const box = `block max-w-full overflow-hidden ${ready ? '' : 'bg-current/10'} ${className}`;
  const style = { width, aspectRatio: `${width} / ${height}` };
  const imageAttrs = {
    ...(fileId ? { [imageFileIdAttr]: fileId } : {}),
    ...(src ? { [imageSrcAttr]: src } : {}),
    [imageSubTypeAttr]: subType,
    [imageSummaryAttr]: alt,
  };

  const copyPicture = () => {
    if (!src) return;
    copy.mutate(
      { src, ...(fileId ? { fileId } : {}), summary: alt, subType },
      { onError: (error) => toast.danger(errorMessage(error)) },
    );
  };
  const openMenu = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.currentTarget instanceof HTMLButtonElement) event.currentTarget.focus();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };
  const hasPrimary = Boolean(ready || onReply || showPlusOne || onRetry);
  const hasDanger = Boolean(onRecall || onDelete);
  const hasItems = hasPrimary || hasDanger;
  const hasMenu = hasItems || Boolean(reactionMenu);
  const menu = hasMenu && (
    <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
      {hasItems && (
        <Dropdown.Menu
          aria-label="图片操作"
          autoFocus="first"
          className="gap-0.5"
          onAction={(key) => {
            setMenuAt(undefined);
            if (key === 'copy') copyPicture();
            if (key === 'reply') onReply?.();
            if (key === 'plus-one') onPlusOne?.();
            if (key === 'retry') onRetry?.();
            if (key === 'recall') onRecall?.();
            if (key === 'delete') onDelete?.();
          }}
        >
          {ready && <ContextMenuItem id="copy" icon={<Copy className="size-3.5" />} label="复制" />}
          {onReply && <ContextMenuItem id="reply" icon={<Reply className="size-3.5" />} label="引用" />}
          {showPlusOne && (
            <ContextMenuItem id="plus-one" icon={<MessageCirclePlus className="size-3.5" />} label="+1" />
          )}
          {onRetry && <ContextMenuItem id="retry" icon={<RotateCw className="size-3.5" />} label="重新发送" />}
          {hasPrimary && hasDanger && <Separator />}
          {onRecall && (
            <ContextMenuItem id="recall" variant="danger" icon={<Undo2 className="size-3.5" />} label="撤回" />
          )}
          {onDelete && (
            <ContextMenuItem id="delete" variant="danger" icon={<Trash2 className="size-3.5" />} label="删除" />
          )}
        </Dropdown.Menu>
      )}
    </ContextMenu>
  );

  if (failed) {
    return (
      <>
        <span
          {...imageAttrs}
          onContextMenu={hasMenu ? openMenu : undefined}
          className={`${box} flex items-center justify-center ${hasMenu && menuAt ? 'ring-2 ring-focus' : ''}`}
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
        if (fileId) event.dataTransfer.setData(imageFileIdDragType, fileId);
        event.dataTransfer.setData(imageSubTypeDragType, subType);
        event.dataTransfer.effectAllowed = 'copy';
      }}
      className="size-full object-cover"
    />
  );
  if (!ready) {
    return (
      <>
        <span
          {...imageAttrs}
          onContextMenu={hasMenu ? openMenu : undefined}
          className={`${box} ${hasMenu && menuAt ? 'ring-2 ring-focus' : ''}`}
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
        {...imageAttrs}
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
  onReply,
  onPlusOne,
  onRecall,
  onRetry,
  onDelete,
}: {
  segment: Extract<Segment, { type: 'image' }>;
  className: string;
  onOpen?: () => void;
  onReply?: () => void;
  onPlusOne?: () => void;
  onRecall?: () => void;
  onRetry?: () => void;
  onDelete?: () => void;
}) {
  const url = useQuery(core.media.imageUrl.queryOptions({ fileId: segment.fileId }, { staleTime: imageUrlLifetime }));
  const subType = segment.subType ?? 'normal';
  return (
    <Picture
      fileId={segment.fileId}
      src={url.data}
      subType={subType}
      failed={url.isError}
      {...fit(segment.width, segment.height, subType === 'sticker')}
      alt={segment.summary}
      className={className}
      onOpen={onOpen}
      onReply={onReply}
      onPlusOne={onPlusOne}
      onRecall={onRecall}
      onRetry={onRetry}
      onDelete={onDelete}
    />
  );
}

/** An image or a market face, on a line of its own. */
export function PictureView({
  segment,
  id,
  className,
  onReply,
  onPlusOne,
  onRecall,
  onRetry,
  onDelete,
}: {
  segment: PictureSegment;
  /** Stable id in the surrounding gallery, so the viewer can step to adjacent pictures. */
  id?: string;
  className: string;
  onReply?: () => void;
  onPlusOne?: () => void;
  onRecall?: () => void;
  onRetry?: () => void;
  onDelete?: () => void;
}) {
  const openViewer = useImageViewer();
  const onOpen = openViewer ? () => openViewer({ id: id ?? '', segment }) : undefined;
  if (segment.type === 'image') {
    return (
      <ImageView
        segment={segment}
        className={className}
        onOpen={onOpen}
        onReply={onReply}
        onPlusOne={onPlusOne}
        onRecall={onRecall}
        onRetry={onRetry}
        onDelete={onDelete}
      />
    );
  }
  return (
    <Picture
      src={segment.url}
      subType="sticker"
      failed={false}
      width={marketFaceSize}
      height={marketFaceSize}
      alt={segment.summary}
      className={className}
      onOpen={onOpen}
      onReply={onReply}
      onPlusOne={onPlusOne}
      onRecall={onRecall}
      onRetry={onRetry}
      onDelete={onDelete}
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
  peer,
  pictureId,
  playbackId,
  outgoing,
  pangu,
  faceSize = 'md',
  fileContext,
  markdownSource,
  pictureClassName = 'my-1 rounded-lg',
  onReply,
  onPlusOne,
  onRecall,
  onRetry,
  onDelete,
}: {
  segment: Segment;
  peer?: string;
  pictureId?: string;
  playbackId?: string;
  outgoing?: boolean;
  pangu?: boolean;
  faceSize?: InlineFaceSize;
  fileContext?: FileContext;
  markdownSource?: MarkdownSource;
  /** Spacing and corners of an inline image, so the bubble around it can inset it evenly. */
  pictureClassName?: string;
  onReply?: () => void;
  onPlusOne?: () => void;
  onRecall?: () => void;
  onRetry?: () => void;
  onDelete?: () => void;
}) {
  switch (segment.type) {
    case 'text':
      return <LinkedText text={segment.text} outgoing={outgoing} pangu={pangu} />;
    case 'mention':
      return (
        <span
          className="font-medium"
          {...{
            [mentionUinAttr]: segment.uin === null ? 'all' : String(segment.uin),
            [mentionNameAttr]: segment.name,
            ...(peer ? { [clipboardPeerAttr]: peer } : {}),
          }}
        >
          {segment.name}
        </span>
      );
    case 'face':
      return <FaceView faceId={segment.faceId} summary={segment.summary} isLarge={segment.isLarge} size={faceSize} />;
    case 'image':
      return (
        <PictureView
          segment={segment}
          id={pictureId}
          className={pictureClassName}
          onReply={onReply}
          onPlusOne={onPlusOne}
          onRecall={onRecall}
          onRetry={onRetry}
          onDelete={onDelete}
        />
      );
    case 'market-face':
      return (
        <PictureView
          segment={segment}
          id={pictureId}
          className="my-1 rounded-lg"
          onReply={onReply}
          onPlusOne={onPlusOne}
          onRecall={onRecall}
          onRetry={onRetry}
          onDelete={onDelete}
        />
      );
    case 'record':
      return <VoiceMessage segment={segment} playbackId={playbackId ?? segment.fileId} outgoing={outgoing} embedded />;
    case 'video':
      return <Placeholder icon={<Video className="size-3.5" />}>视频</Placeholder>;
    case 'file':
      return (
        <FileCard
          segment={segment}
          context={fileContext}
          onReply={onReply}
          onRecall={onRecall}
          className="my-(--bubble-gap) rounded-xl border border-separator"
        />
      );
    case 'forward':
      return (
        <ForwardCard
          segment={segment}
          onReply={onReply}
          onRecall={onRecall}
          className="my-(--bubble-gap) rounded-xl border border-separator"
        />
      );
    case 'light-app': {
      const card = parseLightApp(segment.appName, segment.payload);
      if (card) {
        return (
          <LightAppCard
            card={card}
            onReply={onReply}
            onRecall={onRecall}
            className="my-(--bubble-gap) rounded-xl border border-separator"
          />
        );
      }
      return <span className="opacity-80">{summarize([segment])}</span>;
    }
    case 'markdown':
      return (
        <MarkdownView
          content={segment.content}
          outgoing={outgoing}
          pangu={pangu}
          imageIdPrefix={pictureId}
          source={markdownSource}
        />
      );
    case 'reply':
      // Rendered by the bubble as a quote above the text.
      return null;
    default:
      return <span className="opacity-80">{summarize([segment])}</span>;
  }
}

/** A small square preview of the first picture in a quoted message. */
function QuoteThumbnail({ segment }: { segment: PictureSegment }) {
  const url = useQuery({
    ...core.media.imageUrl.queryOptions(
      { fileId: segment.type === 'image' ? segment.fileId : '' },
      {
        staleTime: imageUrlLifetime,
      },
    ),
    enabled: segment.type === 'image',
  });
  const src = segment.type === 'image' ? url.data : segment.url;
  const [broken, setBroken] = useState<string>();
  return (
    <span className="block size-8 shrink-0 overflow-hidden rounded-[3px] bg-current/10">
      {src && src !== broken && (
        <img src={src} alt="" draggable={false} onError={() => setBroken(src)} className="size-full object-cover" />
      )}
    </span>
  );
}

/**
 * The quoted message above a reply, lined up with the text like Telegram's. It never widens the bubble: its own width
 * is zero and it stretches to the text's, so a long quote truncates instead. With `onJump`, it scrolls to that message.
 */
export function ReplyQuote({
  segment,
  senderName,
  outgoing,
  overPicture,
  pangu,
  onJump,
}: {
  segment: Extract<Segment, { type: 'reply' }>;
  /** Live sender name when known; overrides the name saved with the reply. */
  senderName?: string | null;
  outgoing?: boolean;
  /** The body starts with an inset picture; the quote takes the picture's edges instead of the text's. */
  overPicture?: boolean;
  pangu?: boolean;
  onJump?: () => void;
}) {
  const displayName = senderName || segment.senderName;
  const missing = summarize(segment.segments) === '';
  const thumbnail = segment.segments.find(isPicture);
  // Full class names, so Tailwind finds them in the source.
  const edges = overPicture
    ? 'mx-[calc(var(--bubble-inset)-var(--bubble-pad-x))] mt-[calc(var(--bubble-inset)-var(--bubble-pad-y))] min-w-[calc(100%+2*(var(--bubble-pad-x)-var(--bubble-inset)))] rounded-[calc(var(--bubble-radius)-var(--bubble-inset))]'
    : 'min-w-full rounded-(--bubble-tail-radius)';
  const quote = `relative mb-(--bubble-gap) flex w-0 ${edges} items-center gap-2 overflow-hidden py-1 pr-1 pl-2.5 text-left whitespace-normal ${
    outgoing ? 'bg-current/12' : 'bg-accent-soft'
  }`;
  // Spans, since a button only holds phrasing content.
  const content = (
    <>
      <span
        className={`absolute inset-y-0 left-0 w-[3px] ${outgoing ? 'bg-current' : 'bg-accent'} ${missing ? 'opacity-40' : ''}`}
      />
      <span className="block min-w-0 flex-1 py-px text-[0.857em] leading-[1.45]">
        {displayName && (
          <span className={`block truncate font-medium ${outgoing ? '' : 'text-accent-soft-foreground'}`}>
            {displayName}
          </span>
        )}
        <span className={`block truncate ${missing ? 'italic opacity-70' : ''}`}>
          {missing ? '原消息不可用' : <InlineSummary segments={segment.segments} pangu={pangu} />}
        </span>
      </span>
      {thumbnail && <QuoteThumbnail segment={thumbnail} />}
    </>
  );
  if (!onJump || missing) return <div className={quote}>{content}</div>;
  return (
    <button
      type="button"
      onClick={onJump}
      className={`${quote} cursor-pointer outline-none transition-[filter] hover:brightness-95 focus-visible:ring-2 focus-visible:ring-focus dark:hover:brightness-110`}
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
 * An image among text sits `--bubble-inset` inside the bubble's edge, with corners concentric to the bubble's, instead
 * of floating in the text padding. The negative margins cancel the bubble's padding down to that inset.
 */
function insetPictureClass(first: boolean, last: boolean): string {
  // Full class names, so Tailwind finds them in the source.
  const top = first ? 'mt-[calc(var(--bubble-inset)-var(--bubble-pad-y))]' : 'mt-(--bubble-gap)';
  const bottom = last ? 'mb-[calc(var(--bubble-inset)-var(--bubble-pad-y))]' : 'mb-(--bubble-gap)';
  return `mx-[calc(var(--bubble-inset)-var(--bubble-pad-x))] max-w-[calc(100%+2*(var(--bubble-pad-x)-var(--bubble-inset)))]! rounded-[calc(var(--bubble-radius)-var(--bubble-inset))] ${top} ${bottom}`;
}

/**
 * A selectable message bubble: clicking focuses it so Ctrl+C (Cmd+C on macOS) copies its full text (or the selected
 * text when a range is highlighted inside it), and right-clicking opens a context menu.
 */
export function ContentBubble({
  segments,
  messageKey,
  outgoing,
  selfUin,
  fileContext,
  markdownSource,
  resolveSenderName,
  onJumpToReply,
  onReply,
  onPlusOne,
  onRecall,
  onRetry,
  onDelete,
  className,
}: {
  segments: readonly Segment[];
  /** Stable key of the enclosing message, used to identify pictures and voice segments. */
  messageKey?: string | number;
  outgoing?: boolean;
  /** Signed-in account uin, used to tell whether a quoted reply came from someone else. */
  selfUin?: number;
  fileContext?: FileContext;
  /** Chat and sender context passed down to Markdown interactive links (`inlinecmd` / `show_pslcard`). */
  markdownSource?: MarkdownSource;
  /** Resolves a quoted sender's current display name in group chats. */
  resolveSenderName?: (uin: number) => string | undefined;
  onJumpToReply?: () => void;
  onReply?: () => void;
  onPlusOne?: () => void;
  onRecall?: () => void;
  onRetry?: () => void;
  onDelete?: () => void;
  className: string;
}) {
  const openLink = useExternalLink();
  const panguIncoming = usePanguIncoming();
  const [menu, setMenu] = useState<{ at: MenuPosition; parts: ClipboardPart[]; linkHref?: string }>();
  const reply = segments.find((segment) => segment.type === 'reply');
  const hasMarkdown = segments.some((segment) => segment.type === 'markdown');
  const applyPangu = !outgoing && panguIncoming;
  const applyReplyPangu =
    panguIncoming && reply !== undefined && (selfUin === undefined || reply.senderUin !== selfUin);
  const faceSize = isFacesOnly(segments) ? 'lg' : 'md';
  const peer = fileContext ? peerKey(fileContext.peer) : undefined;
  const shown = spaceAfterMentions(trimAroundPictures(segments));
  const visible = shown.map(
    (segment) =>
      segment.type !== 'reply' &&
      !isMarkdownFallbackSegment(segment, hasMarkdown) &&
      !(segment.type === 'text' && segment.text === ''),
  );
  const firstVisible = reply ? -1 : visible.indexOf(true);
  const bodyStartsWithPicture = shown[visible.indexOf(true)]?.type === 'image';
  const lastVisible = visible.lastIndexOf(true);

  const partsForCopy = (container: HTMLElement) => {
    const selected = selectedPartsIn(container);
    return selected.length > 0 ? selected : copyableParts(segments, peer);
  };

  const onCopy = (event: ClipboardEvent<HTMLDivElement>) => {
    if (!event.clipboardData) return;
    if (writePartsToDataTransfer(event.clipboardData, partsForCopy(event.currentTarget))) {
      event.preventDefault();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || !isCopyShortcut(event)) return;
    const parts = partsForCopy(event.currentTarget);
    if (parts.length === 0) return;
    event.preventDefault();
    copySelection(parts);
  };

  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const selected = selectedPartsIn(event.currentTarget);
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    const linkHref = link?.getAttribute('href') ?? undefined;
    // Keep a partial text selection intact; otherwise select the bubble itself.
    if (selected.length === 0) event.currentTarget.focus();
    setMenu({
      at: { x: event.clientX, y: event.clientY },
      parts: selected.length > 0 ? selected : copyableParts(segments, peer),
      ...(linkHref ? { linkHref } : {}),
    });
  };

  return (
    <>
      <div
        tabIndex={0}
        onCopy={onCopy}
        onKeyDown={onKeyDown}
        onContextMenu={onContextMenu}
        // Long links and other unbroken runs wrap anywhere instead of widening the bubble.
        className={`selectable whitespace-pre-wrap wrap-anywhere ${reply ? 'min-w-[10em]' : 'min-w-(--bubble-min-w)'} rounded-(--bubble-radius) px-(--bubble-pad-x) py-(--bubble-pad-y) text-message leading-(--bubble-line) shadow-xs outline-none focus:ring-2 focus:ring-focus focus:ring-offset-1 focus:ring-offset-background ${
          menu ? 'ring-2 ring-focus ring-offset-1 ring-offset-background' : ''
        } ${className}`}
      >
        {reply && (
          <ReplyQuote
            segment={reply}
            senderName={resolveSenderName?.(reply.senderUin)}
            outgoing={outgoing}
            overPicture={bodyStartsWithPicture}
            pangu={applyReplyPangu}
            onJump={onJumpToReply}
          />
        )}
        {shown.map((segment, index) =>
          isMarkdownFallbackSegment(segment, hasMarkdown) ? null : (
            // Segments never reorder within a message; keeping the original index keeps gallery ids aligned.
            <SegmentView
              // biome-ignore lint/suspicious/noArrayIndexKey: see above
              key={index}
              segment={segment}
              peer={peer}
              pictureId={messageKey !== undefined ? pictureItemId(messageKey, index) : undefined}
              playbackId={messageKey !== undefined ? `voice:${messageKey}:${index}` : undefined}
              outgoing={outgoing}
              pangu={applyPangu}
              faceSize={faceSize}
              fileContext={fileContext}
              markdownSource={markdownSource}
              pictureClassName={insetPictureClass(index === firstVisible, index === lastVisible)}
              onReply={onReply}
              onPlusOne={onPlusOne}
              onRecall={onRecall}
              onRetry={onRetry}
              onDelete={onDelete}
            />
          ),
        )}
      </div>
      <ContextMenu at={menu?.at} onClose={() => setMenu(undefined)}>
        <Dropdown.Menu
          aria-label="消息操作"
          autoFocus="first"
          className="gap-0.5"
          disabledKeys={menu?.parts.length ? undefined : ['copy']}
          onAction={(key) => {
            const parts = menu?.parts ?? [];
            const linkHref = menu?.linkHref;
            setMenu(undefined);
            if (key === 'open-link' && linkHref) openLink?.(linkHref);
            if (key === 'copy-link' && linkHref) {
              navigator.clipboard.writeText(linkHref).catch(() => toast.danger('复制失败'));
            }
            if (key === 'copy') copySelection(parts);
            if (key === 'reply') onReply?.();
            if (key === 'plus-one') onPlusOne?.();
            if (key === 'retry') onRetry?.();
            if (key === 'recall') onRecall?.();
            if (key === 'delete') onDelete?.();
          }}
        >
          {menu?.linkHref &&
            (parseQmUrl(menu.linkHref) ? (
              <ContextMenuItem id="open-link" icon={<QrCode className="size-3.5" />} label="查看二维码" />
            ) : (
              !isQmShareUrl(menu.linkHref) && (
                <ContextMenuItem id="open-link" icon={<ExternalLink className="size-3.5" />} label="打开链接" />
              )
            ))}
          {menu?.linkHref && <ContextMenuItem id="copy-link" icon={<Link2 className="size-3.5" />} label="复制链接" />}
          {menu?.linkHref && <Separator />}
          <ContextMenuItem id="copy" icon={<Copy className="size-3.5" />} label="复制" />
          {onReply && <ContextMenuItem id="reply" icon={<Reply className="size-3.5" />} label="引用" />}
          {onPlusOne && <ContextMenuItem id="plus-one" icon={<MessageCirclePlus className="size-3.5" />} label="+1" />}
          {onRetry && <ContextMenuItem id="retry" icon={<RotateCw className="size-3.5" />} label="重新发送" />}
          {(onRecall || onDelete) && <Separator />}
          {onRecall && (
            <ContextMenuItem id="recall" variant="danger" icon={<Undo2 className="size-3.5" />} label="撤回" />
          )}
          {onDelete && (
            <ContextMenuItem id="delete" variant="danger" icon={<Trash2 className="size-3.5" />} label="删除" />
          )}
        </Dropdown.Menu>
      </ContextMenu>
    </>
  );
}
