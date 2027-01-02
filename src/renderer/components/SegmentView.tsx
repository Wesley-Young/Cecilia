import type { ChatMessage } from '@acidify/cecilia-core/model/message';
import { peerKey } from '@acidify/cecilia-core/model/peer';
import {
  type ImageSubType,
  isMarkdownFallbackSegment,
  localImagePrefix,
  type Segment,
  summarize,
  type VideoSegment,
} from '@acidify/cecilia-core/model/segment';
import type { ContentFileContext, ContentMarkdownSource } from '@acidify/cecilia-plugin-sdk/renderer';
import { Dropdown, Separator, Spinner, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  Copy,
  Download,
  ExternalLink,
  Forward,
  Heart,
  ImageOff,
  Link2,
  ListChecks,
  Play,
  Quote,
  RotateCw,
  Trash2,
  Undo2,
} from 'lucide-react';
import { type ClipboardEvent, type KeyboardEvent, type MouseEvent, useLayoutEffect, useRef, useState } from 'react';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import CoverImage from '@/components/CoverImage';
import { composeRendererChain } from '@/components/ExtensionRendererChain';
import { useExternalLink } from '@/components/ExternalLinkDialog';
import { FaceView, type InlineFaceSize, InlineSummary } from '@/components/FaceView';
import { ImageProgressRing, imageProgressLabel, useDelayedVisible } from '@/components/ImageProgressRing';
import { isPicture, type PictureSegment, pictureItemId, useImageViewer } from '@/components/ImageViewer';
import { LinkedText } from '@/components/LinkedText';
import { useAddCustomFace } from '@/components/useAddCustomFace';
import { useVideoViewer } from '@/components/VideoViewer';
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
import {
  customMessageMenuDisabledKeys,
  customMessageMenuKey,
  runCustomMessageMenuItem,
  useCustomMessageMenuItems,
  useHasMessageMenuHeader,
  useMessageMenuMode,
  useMessageRowContext,
  useRowMessageMenuItems,
} from '@/lib/extensions/message-context';
import {
  useDisplayTextTransform,
  useLinkResolution,
  useMenuItems,
  useSegmentRenderers,
} from '@/lib/extensions/registry';
import type { TextTransform } from '@/lib/extensions/types';
import { customFaceSourceOf } from '@/lib/faces';
import { videoDuration } from '@/lib/format';
import {
  type ChatImageProgress,
  chatImageOptions,
  imageUrlLifetime,
  isChatImagePrepared,
  retryChatImage,
  useChatImageProgress,
} from '@/lib/image-cache';
import { startPictureDrag } from '@/lib/image-drop';
import { core, coreClient, errorMessage, queryClient } from '@/lib/rpc';
import { isAbortError, openVideoExternal, saveVideoFile } from '@/lib/video-cache';

export { isPicture };

/** Images are scaled down to fit this box, keeping their shape. */
const imageBox = 240;
/** Animated stickers (`subType = 1`) are shown 1/4 smaller than regular images. */
const stickerScale = 3 / 4;
/** Very long or wide images are cropped to at most this ratio between their long and short sides. */
const maxAspect = 3;
/** Market faces are square. */
const marketFaceSize = 180;
/** Videos without known dimensions default to a 16:9 preview box. */
const defaultVideoSize = { width: imageBox, height: Math.round((imageBox * 9) / 16) };
/** Minimum short side so the centered play icon and duration badge never clip on tiny videos. */
const minVideoSide = 88;
/** Minimum box side (px) to show the centered loading ring inside a chat picture placeholder. */
const minPictureRingSide = 64;
/** Threshold below which the chat picture loading badge uses its compact size. */
const compactPictureRingSide = 108;

const isCopyShortcut = (event: KeyboardEvent) =>
  event.key.toLowerCase() === 'c' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey;

function copySelection(parts: readonly ClipboardPart[]) {
  if (parts.length === 0) return;
  copyParts(parts).catch(() => toast.danger('复制失败'));
}

const isBlockMedia = (segment: Segment) => isPicture(segment) || segment.type === 'video';

/** Pictures and videos take lines of their own, so the line breaks next to them would only leave blank lines. */
export function trimAroundPictures(segments: readonly Segment[]): Segment[] {
  return segments.map((segment, index) => {
    if (segment.type !== 'text') return segment;
    const before = segments[index - 1];
    const after = segments[index + 1];
    let { text } = segment;
    if (before && isBlockMedia(before)) text = text.replace(/^\r?\n/, '');
    if (after && isBlockMedia(after)) text = text.replace(/\r?\n$/, '');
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

function fitVideo(width: number, height: number) {
  if (width <= 0 || height <= 0) return defaultVideoSize;
  const size = fitImage(width, height);
  const scale = Math.max(1, minVideoSide / Math.min(size.width, size.height));
  const scaledWidth = Math.round(size.width * scale);
  const scaledHeight = Math.round(size.height * scale);
  if (Math.max(scaledWidth, scaledHeight) <= imageBox) {
    return { width: scaledWidth, height: scaledHeight };
  }
  return {
    width: Math.min(imageBox, Math.max(minVideoSide, size.width)),
    height: Math.min(imageBox, Math.max(minVideoSide, size.height)),
  };
}

/**
 * Keeps its size while loading, so the message list does not jump when the picture arrives. Once loaded, a click
 * selects it, Ctrl+C (Cmd+C on macOS) or the right-click menu copies it, and a double click (or Enter) opens it in
 * the viewer.
 */
function Picture(props: {
  segment: PictureSegment;
  fileId?: string;
  src: string | undefined;
  /** Whether `src` is decoded already, so that it shows at once instead of fading in over a placeholder. */
  prepared?: boolean;
  progress?: ChatImageProgress;
  subType: ImageSubType;
  failed: boolean;
  width: number;
  height: number;
  alt: string;
  className: string;
  onOpen?: () => void;
  onReload?: () => void;
  onFavorite?: () => void;
  favoriting?: boolean;
  onReply?: () => void;
  onForward?: () => void;
  onSelect?: () => void;
  onRecall?: () => void;
  onRetry?: () => void;
  onDelete?: () => void;
}) {
  const {
    segment,
    fileId,
    src,
    progress,
    subType,
    width,
    height,
    alt,
    className,
    onOpen,
    onReload,
    onFavorite,
    favoriting = false,
    onReply,
    onForward,
    onSelect,
    onRecall,
    onRetry,
    onDelete,
  } = props;
  const copy = useMutation({ mutationFn: copyImage });
  const hasMenuHeader = useHasMessageMenuHeader();
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const [instant] = useState(props.prepared === true && src !== undefined);
  const [loaded, setLoaded] = useState(instant ? src : undefined);
  const [broken, setBroken] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const failed = props.failed || (src !== undefined && src === broken);
  const ready = src !== undefined && src === loaded && !failed;
  const extMenuItems = useRowMessageMenuItems(true, { image: segment, imageReady: ready });
  const customMenuItems = useCustomMessageMenuItems();
  const customDisabledKeys = customMessageMenuDisabledKeys(customMenuItems);
  const disabledKeys = [...(favoriting ? ['favorite'] : []), ...customDisabledKeys];
  const showLoading = useDelayedVisible(!ready && !failed, 160);
  const minSide = Math.min(width, height);
  const showRing = showLoading && minSide >= minPictureRingSide;
  const compactRing = minSide < compactPictureRingSide;
  const showRetryHint = width >= 96 && height >= 68;
  const box = `relative block max-w-full overflow-hidden ${ready ? '' : 'bg-current/10'} ${className}`;
  const style = { width, aspectRatio: `${width} / ${height}` };
  const imageAttrs = {
    ...(fileId ? { [imageFileIdAttr]: fileId } : {}),
    ...(src ? { [imageSrcAttr]: src } : {}),
    [imageSubTypeAttr]: subType,
    [imageSummaryAttr]: alt,
  };

  const reloadPicture = () => {
    setBroken(undefined);
    setLoaded(undefined);
    setAttempt((count) => count + 1);
    onReload?.();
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
  const hasPrimary = Boolean(ready || onReply || onForward || onSelect || onRetry);
  const hasDanger = Boolean(onRecall || onDelete);
  const hasExt = extMenuItems.length > 0;
  const hasCustom = customMenuItems.length > 0;
  const hasItems = hasPrimary || hasExt || hasCustom || hasDanger;
  const hasMenu = hasItems || hasMenuHeader;
  const menu = hasMenu && (
    <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
      {hasItems && (
        <Dropdown.Menu
          aria-label="图片操作"
          autoFocus="first"
          className="gap-0.5"
          disabledKeys={disabledKeys.length > 0 ? disabledKeys : undefined}
          onAction={(key) => {
            const actionKey = String(key);
            setMenuAt(undefined);
            if (actionKey === 'copy') copyPicture();
            if (actionKey === 'favorite') onFavorite?.();
            if (actionKey === 'reply') onReply?.();
            if (actionKey === 'forward') onForward?.();
            if (actionKey === 'select') onSelect?.();
            if (actionKey === 'retry') onRetry?.();
            if (actionKey === 'recall') onRecall?.();
            if (actionKey === 'delete') onDelete?.();
            extMenuItems.find((item) => item.key === actionKey)?.run();
            runCustomMessageMenuItem(customMenuItems, actionKey);
          }}
        >
          {ready && <ContextMenuItem id="copy" icon={<Copy className="size-3.5" />} label="复制" />}
          {onReply && <ContextMenuItem id="reply" icon={<Quote className="size-3.5" />} label="引用" />}
          {onForward && <ContextMenuItem id="forward" icon={<Forward className="size-3.5" />} label="转发" />}
          {onSelect && <ContextMenuItem id="select" icon={<ListChecks className="size-3.5" />} label="多选" />}
          {onRetry && <ContextMenuItem id="retry" icon={<RotateCw className="size-3.5" />} label="重新发送" />}
          {ready && onFavorite && (
            <ContextMenuItem id="favorite" icon={<Heart className="size-3.5" />} label="存表情" />
          )}
          {hasPrimary && hasExt && <Separator />}
          {extMenuItems.map((item) => (
            <ContextMenuItem
              key={item.key}
              id={item.key}
              variant={item.variant === 'danger' ? 'danger' : 'default'}
              icon={item.icon ?? <span className="size-3.5" />}
              label={item.label}
            />
          ))}
          {(hasPrimary || hasExt) && hasCustom && <Separator />}
          {customMenuItems.map((item, index) =>
            item.type === 'separator' ? (
              <Separator key={item.id ?? `custom-sep-${index}`} />
            ) : (
              <ContextMenuItem
                key={item.id}
                id={customMessageMenuKey(item.id)}
                variant={item.variant === 'danger' ? 'danger' : 'default'}
                icon={item.icon ?? <span className="size-3.5" />}
                label={item.label}
              />
            ),
          )}
          {(hasPrimary || hasExt || hasCustom) && hasDanger && <Separator />}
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
        <button
          type="button"
          {...imageAttrs}
          aria-label="图片加载失败，点击重试"
          onClick={(event) => {
            event.stopPropagation();
            reloadPicture();
          }}
          onContextMenu={hasMenu ? openMenu : undefined}
          className={`${box} flex cursor-pointer items-center justify-center outline-none transition-colors hover:bg-current/15 focus-visible:ring-2 focus-visible:ring-focus ${hasMenu && menuAt ? 'ring-2 ring-focus' : ''}`}
          style={style}
        >
          <span className="flex flex-col items-center gap-1 px-2 text-center">
            <ImageOff className="size-5 opacity-60" aria-hidden="true" />
            {showRetryHint && <span className="text-[11px] leading-none opacity-65">点击重试</span>}
          </span>
        </button>
        {menu}
      </>
    );
  }
  const image = src && (
    <CoverImage
      key={attempt > 0 ? `${src}:${attempt}` : undefined}
      frame={width / height}
      src={src}
      alt={alt}
      // Chromium may otherwise paint the first frame without the picture.
      decoding={instant ? 'sync' : undefined}
      className={ready ? (instant ? '' : 'motion-safe:animate-fade-in') : 'opacity-0'}
      onLoad={() => setLoaded(src)}
      onError={() => setBroken(src)}
      // Native OS file drag lets Explorer/Finder copy the cached file while preserving internal drop metadata.
      onDragStart={(event) => {
        startPictureDrag(event, { src, ...(fileId ? { fileId } : {}), subType });
      }}
    />
  );
  if (!ready) {
    return (
      <>
        <span
          {...imageAttrs}
          onDoubleClick={onOpen}
          onContextMenu={hasMenu ? openMenu : undefined}
          className={`${box} ring-transition ${hasMenu && menuAt ? 'ring-2 ring-focus' : ''}`}
          style={style}
        >
          {image}
          {showLoading && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 overflow-hidden motion-safe:animate-fade-in"
            >
              <span className="block size-full bg-linear-to-r from-transparent via-current/10 to-transparent motion-safe:animate-image-shimmer motion-reduce:hidden" />
            </span>
          )}
          {showRing && (
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center motion-safe:animate-fade-in">
              <span
                role="status"
                aria-label={imageProgressLabel(progress)}
                className={`flex items-center justify-center rounded-full bg-viewer/55 text-viewer-foreground shadow-xs backdrop-blur-xs ${
                  compactRing ? 'size-7' : 'size-9'
                }`}
              >
                <ImageProgressRing
                  progress={progress}
                  complete={Boolean(src?.startsWith('/images/'))}
                  size={compactRing ? 'sm' : 'md'}
                />
              </span>
            </span>
          )}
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
        className={`${box} cursor-default outline-none focus:ring-2 focus:ring-focus ${menuAt ? 'ring-2 ring-focus' : ''}`}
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
  onFavorite,
  favoriting,
  onReply,
  onForward,
  onSelect,
  onRecall,
  onRetry,
  onDelete,
}: {
  segment: Extract<Segment, { type: 'image' }>;
  className: string;
  onOpen?: () => void;
  onFavorite?: () => void;
  favoriting?: boolean;
  onReply?: () => void;
  onForward?: () => void;
  onSelect?: () => void;
  onRecall?: () => void;
  onRetry?: () => void;
  onDelete?: () => void;
}) {
  const url = useQuery(chatImageOptions(segment.fileId));
  const progress = useChatImageProgress(segment.fileId);
  const subType = segment.subType ?? 'normal';
  const isLocal = segment.fileId.startsWith(localImagePrefix);
  // Once sent, the same picture gets the server's `fileId`. What is on screen stays, as loading it again would flash
  // and restart animations; the query above still fetches the server's copy for the next time it is shown.
  const [sentSrc, setSentSrc] = useState<string>();
  if (isLocal && url.data !== undefined && url.data !== sentSrc) setSentSrc(url.data);
  const keptSrc = isLocal ? undefined : sentSrc;
  return (
    <Picture
      segment={segment}
      fileId={segment.fileId}
      src={keptSrc ?? url.data}
      prepared={isChatImagePrepared(segment.fileId)}
      progress={progress}
      subType={subType}
      failed={url.isError && keptSrc === undefined}
      {...fit(segment.width, segment.height, subType === 'sticker')}
      alt={segment.summary}
      className={className}
      onOpen={onOpen}
      onReload={() => {
        setSentSrc(undefined);
        void retryChatImage(segment.fileId);
      }}
      onFavorite={onFavorite}
      favoriting={favoriting}
      onReply={onReply}
      onForward={onForward}
      onSelect={onSelect}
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
  onForward,
  onSelect,
  onRecall,
  onRetry,
  onDelete,
}: {
  segment: PictureSegment;
  /** Stable id in the surrounding gallery, so the viewer can step to adjacent pictures. */
  id?: string;
  className: string;
  onReply?: () => void;
  onForward?: () => void;
  onSelect?: () => void;
  onRecall?: () => void;
  onRetry?: () => void;
  onDelete?: () => void;
}) {
  const openViewer = useImageViewer();
  const loginState = useQuery(core.login.state.queryOptions());
  const favoriteSource = loginState.data?.kind === 'online' ? customFaceSourceOf(segment) : undefined;
  const addCustomFace = useAddCustomFace(favoriteSource);
  const onFavorite = favoriteSource ? () => addCustomFace.mutate(favoriteSource) : undefined;
  const onOpen = openViewer ? () => openViewer({ id: id ?? '', segment }) : undefined;
  if (segment.type === 'image') {
    return (
      <ImageView
        segment={segment}
        className={className}
        onOpen={onOpen}
        onFavorite={onFavorite}
        favoriting={addCustomFace.isPending}
        onReply={onReply}
        onForward={onForward}
        onSelect={onSelect}
        onRecall={onRecall}
        onRetry={onRetry}
        onDelete={onDelete}
      />
    );
  }
  return (
    <Picture
      segment={segment}
      src={segment.url}
      subType="sticker"
      failed={false}
      width={marketFaceSize}
      height={marketFaceSize}
      alt={segment.summary}
      className={className}
      onOpen={onOpen}
      onFavorite={onFavorite}
      favoriting={addCustomFace.isPending}
      onReply={onReply}
      onForward={onForward}
      onSelect={onSelect}
      onRecall={onRecall}
      onRetry={onRetry}
      onDelete={onDelete}
    />
  );
}

/** A video cover preview with a centered play icon; clicking opens the video player modal. */
export function VideoView({
  segment,
  className,
  sending,
  onReply,
  onForward,
  onSelect,
  onRecall,
  onRetry,
  onDelete,
}: {
  segment: VideoSegment;
  className: string;
  sending?: boolean;
  onReply?: () => void;
  onForward?: () => void;
  onSelect?: () => void;
  onRecall?: () => void;
  onRetry?: () => void;
  onDelete?: () => void;
}) {
  const openVideo = useVideoViewer();
  const isLocal = segment.fileId.startsWith('local-video:');
  const videoThumbInput = {
    fileId: segment.fileId,
    ...(segment.thumbFileId ? { thumbFileId: segment.thumbFileId } : {}),
  };
  const url = useQuery(core.media.videoThumbnailUrl.queryOptions(videoThumbInput, { staleTime: imageUrlLifetime }));
  const imageRef = useRef<HTMLImageElement>(null);
  const refreshedUrlRef = useRef<string>(undefined);
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const [loaded, setLoaded] = useState<string>();
  const [broken, setBroken] = useState<string>();
  const src = url.data;
  const failed = url.isError || (src !== undefined && src === broken);
  const ready = src !== undefined && src === loaded && !failed;
  const { width, height } = fitVideo(segment.width, segment.height);
  const duration = videoDuration(segment.duration);

  useLayoutEffect(() => {
    const element = imageRef.current;
    if (src && element?.complete && element.naturalWidth > 0) setLoaded(src);
  }, [src]);

  const extMenuItems = useRowMessageMenuItems(menuAt !== undefined);
  const customMenuItems = useCustomMessageMenuItems();
  const customDisabledKeys = customMessageMenuDisabledKeys(customMenuItems);

  const hasRemoteActions = !isLocal;
  const hasMessageActions = Boolean(onReply || onForward || onSelect || onRetry);
  const hasExt = extMenuItems.length > 0;
  const hasCustom = customMenuItems.length > 0;
  const hasDanger = Boolean(onRecall || onDelete);
  const hasItems = hasRemoteActions || hasMessageActions || hasExt || hasCustom || hasDanger;

  const openMenu = (event: MouseEvent) => {
    if (!hasItems) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.currentTarget instanceof HTMLButtonElement) event.currentTarget.focus();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };

  const handleSaveVideo = () => {
    void saveVideoFile(segment.fileId)
      .then((result) => {
        if (result.saved) toast(result.fileName ? `已保存 ${result.fileName}` : '已保存视频');
      })
      .catch((error: unknown) => {
        if (!isAbortError(error)) toast.danger(errorMessage(error));
      });
  };

  const handleOpenExternal = () => {
    void openVideoExternal(segment.fileId).catch((error: unknown) => {
      if (!isAbortError(error)) toast.danger(errorMessage(error));
    });
  };

  return (
    <>
      <button
        type="button"
        aria-label={duration ? `视频，时长 ${duration}` : '视频'}
        onClick={(event) => {
          event.stopPropagation();
          openVideo?.({ segment, posterSrc: ready ? src : undefined });
        }}
        onContextMenu={openMenu}
        className={`group relative block max-w-full cursor-pointer overflow-hidden ${ready ? '' : 'bg-current/10'} outline-none focus-visible:ring-2 focus-visible:ring-focus ${menuAt ? 'ring-2 ring-focus' : ''} ${className}`}
        style={{ width, aspectRatio: `${width} / ${height}` }}
      >
        {src && !failed && (
          <img
            ref={imageRef}
            src={src}
            alt="视频封面"
            draggable={false}
            onLoad={() => setLoaded(src)}
            onError={() => {
              if (/^https?:\/\//.test(src) && /[?&]rkey=[^&#]+/.test(src) && refreshedUrlRef.current !== src) {
                refreshedUrlRef.current = src;
                void coreClient.media.videoThumbnailUrl
                  .query({ ...videoThumbInput, refresh: true })
                  .then((freshUrl) => {
                    if (freshUrl && freshUrl !== src) {
                      queryClient.setQueryData(core.media.videoThumbnailUrl.queryKey(videoThumbInput), freshUrl);
                    } else {
                      setBroken(src);
                    }
                  })
                  .catch(() => setBroken(src));
                return;
              }
              setBroken(src);
            }}
            className={`size-full object-cover transition-opacity duration-150 ${ready ? 'opacity-100' : 'opacity-0'}`}
          />
        )}
        {ready && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-viewer/15 transition-colors group-hover:bg-viewer/25"
          />
        )}
        <span aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-viewer/65 text-viewer-foreground shadow-sm backdrop-blur-xs transition-transform duration-200 ease-spring group-hover:scale-108 group-active:scale-92">
            {sending ? <Spinner size="sm" color="current" /> : <Play className="size-6 translate-x-0.5 fill-current" />}
          </span>
        </span>
        {duration && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-2 bottom-2 rounded-full bg-viewer/70 px-1.5 py-0.5 font-medium text-[11px] text-viewer-foreground/95 leading-tight tabular-nums backdrop-blur-xs"
          >
            {duration}
          </span>
        )}
      </button>
      <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
        <Dropdown.Menu
          aria-label="视频操作"
          autoFocus="first"
          className="gap-0.5"
          disabledKeys={customDisabledKeys.length > 0 ? customDisabledKeys : undefined}
          onAction={(key) => {
            const actionKey = String(key);
            setMenuAt(undefined);
            if (actionKey === 'save') handleSaveVideo();
            if (actionKey === 'open-external') handleOpenExternal();
            if (actionKey === 'reply') onReply?.();
            if (actionKey === 'forward') onForward?.();
            if (actionKey === 'select') onSelect?.();
            if (actionKey === 'retry') onRetry?.();
            if (actionKey === 'recall') onRecall?.();
            if (actionKey === 'delete') onDelete?.();
            extMenuItems.find((item) => item.key === actionKey)?.run();
            runCustomMessageMenuItem(customMenuItems, actionKey);
          }}
        >
          {hasRemoteActions && <ContextMenuItem id="save" icon={<Download className="size-3.5" />} label="保存视频" />}
          {hasRemoteActions && (
            <ContextMenuItem id="open-external" icon={<ExternalLink className="size-3.5" />} label="用系统播放器打开" />
          )}
          {hasRemoteActions && (hasMessageActions || hasExt || hasCustom || hasDanger) && <Separator />}
          {onReply && <ContextMenuItem id="reply" icon={<Quote className="size-3.5" />} label="引用" />}
          {onForward && <ContextMenuItem id="forward" icon={<Forward className="size-3.5" />} label="转发" />}
          {onSelect && <ContextMenuItem id="select" icon={<ListChecks className="size-3.5" />} label="多选" />}
          {onRetry && <ContextMenuItem id="retry" icon={<RotateCw className="size-3.5" />} label="重新发送" />}
          {hasMessageActions && hasExt && <Separator />}
          {extMenuItems.map((item) => (
            <ContextMenuItem
              key={item.key}
              id={item.key}
              variant={item.variant === 'danger' ? 'danger' : 'default'}
              icon={item.icon ?? <span className="size-3.5" />}
              label={item.label}
            />
          ))}
          {(hasMessageActions || hasExt) && hasCustom && <Separator />}
          {customMenuItems.map((item, index) =>
            item.type === 'separator' ? (
              <Separator key={item.id ?? `custom-sep-${index}`} />
            ) : (
              <ContextMenuItem
                key={item.id}
                id={customMessageMenuKey(item.id)}
                variant={item.variant === 'danger' ? 'danger' : 'default'}
                icon={item.icon ?? <span className="size-3.5" />}
                label={item.label}
              />
            ),
          )}
          {(hasMessageActions || hasExt || hasCustom) && hasDanger && <Separator />}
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

/** Renders an `@` mention inline; clickable in group chats to insert the mention into the composer. */
function MentionView({
  segment,
  peer,
  resolveSenderName,
  canMentionAll,
  onMention,
}: {
  segment: Extract<Segment, { type: 'mention' }>;
  peer?: string;
  resolveSenderName?: (uin: number) => string | undefined;
  canMentionAll?: boolean;
  onMention?: (uin: number | null, name: string) => void;
}) {
  const isAll = segment.uin === null || segment.uin === 0;
  const clickable = Boolean(onMention && (!isAll || canMentionAll));
  const trigger = () => {
    if (!onMention) return;
    if (segment.uin === null || segment.uin === 0) {
      if (!canMentionAll) return;
      onMention(null, segment.name.replace(/^@/, '') || '全体成员');
      return;
    }
    const name = resolveSenderName?.(segment.uin) || segment.name.replace(/^@/, '') || String(segment.uin);
    onMention(segment.uin, name);
  };
  return (
    <span
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      onClick={
        clickable
          ? (event) => {
              // Dragging across a mention to select text still fires click; let the selection win.
              const selection = window.getSelection();
              if (selection && !selection.isCollapsed) return;
              event.stopPropagation();
              trigger();
            }
          : undefined
      }
      onKeyDown={
        clickable
          ? (event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              event.stopPropagation();
              trigger();
            }
          : undefined
      }
      className={
        clickable
          ? 'cursor-pointer rounded-xs font-semibold underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus'
          : 'font-semibold'
      }
      {...{
        [mentionUinAttr]: isAll ? 'all' : String(segment.uin),
        [mentionNameAttr]: segment.name,
        ...(peer ? { [clipboardPeerAttr]: peer } : {}),
      }}
    >
      {segment.name}
    </span>
  );
}

export function SegmentView({
  message,
  segment,
  peer,
  pictureId,
  playbackId,
  outgoing,
  transformText,
  faceSize = 'md',
  fileContext,
  markdownSource,
  pictureClassName = 'my-1 rounded-lg',
  resolveSenderName,
  canMentionAll,
  onMention,
  onReply,
  onForward,
  onSelect,
  onRecall,
  onRetry,
  onDelete,
}: {
  message?: ChatMessage;
  segment: Segment;
  peer?: string;
  pictureId?: string;
  playbackId?: string;
  outgoing?: boolean;
  transformText?: TextTransform;
  faceSize?: InlineFaceSize;
  fileContext?: ContentFileContext;
  markdownSource?: ContentMarkdownSource;
  /** Spacing and corners of an inline image, so the bubble around it can inset it evenly. */
  pictureClassName?: string;
  resolveSenderName?: (uin: number) => string | undefined;
  canMentionAll?: boolean;
  onMention?: (uin: number | null, name: string) => void;
  onReply?: () => void;
  onForward?: () => void;
  onSelect?: () => void;
  onRecall?: () => void;
  onRetry?: () => void;
  onDelete?: () => void;
}) {
  const baseRenderCtx = {
    message,
    segment,
    peer,
    pictureId,
    playbackId,
    outgoing,
    transformText,
    faceSize,
    fileContext,
    markdownSource,
    resolveSenderName,
    canMentionAll,
    onMention,
    actions: {
      onReply,
      onForward,
      onSelect,
      onRecall,
      onRetry,
      onDelete,
    },
  };
  const renderBuiltin = () => {
    switch (segment.type) {
      case 'text':
        return (
          <LinkedText
            text={segment.text}
            transformText={transformText}
            inlineContext={{ message, peer: fileContext?.peer ?? message?.peer, outgoing }}
          />
        );
      case 'mention':
        return (
          <MentionView
            segment={segment}
            peer={peer}
            resolveSenderName={resolveSenderName}
            canMentionAll={canMentionAll}
            onMention={onMention}
          />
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
            onForward={onForward}
            onSelect={onSelect}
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
            onForward={onForward}
            onSelect={onSelect}
            onRecall={onRecall}
            onRetry={onRetry}
            onDelete={onDelete}
          />
        );
      case 'reply':
        // Rendered by the bubble as a quote above the text.
        return null;
      default:
        return <span className="opacity-80">{summarize([segment])}</span>;
    }
  };
  const customRenderers = useSegmentRenderers(segment, { ...baseRenderCtx, renderDefault: renderBuiltin });
  if (customRenderers.length > 0) {
    return composeRendererChain(
      customRenderers,
      (entry, renderDefault) => entry.renderer.render({ ...baseRenderCtx, renderDefault }),
      renderBuiltin,
    );
  }
  return renderBuiltin();
}

type QuoteThumbnailSegment = PictureSegment | VideoSegment;

const isQuoteThumbnail = (segment: Segment): segment is QuoteThumbnailSegment =>
  isPicture(segment) || segment.type === 'video';

/** A small square preview of the first picture or video in a quoted message. */
function QuoteThumbnail({ segment }: { segment: QuoteThumbnailSegment }) {
  const imageUrl = useQuery({
    ...chatImageOptions(segment.type === 'image' ? segment.fileId : ''),
    enabled: segment.type === 'image',
  });
  const videoUrl = useQuery({
    ...core.media.videoThumbnailUrl.queryOptions(
      {
        fileId: segment.type === 'video' ? segment.fileId : '',
        ...(segment.type === 'video' && segment.thumbFileId ? { thumbFileId: segment.thumbFileId } : {}),
      },
      {
        staleTime: imageUrlLifetime,
      },
    ),
    enabled: segment.type === 'video',
  });
  const src = segment.type === 'image' ? imageUrl.data : segment.type === 'video' ? videoUrl.data : segment.url;
  const [loaded, setLoaded] = useState<string>();
  const [broken, setBroken] = useState<string>();
  const failed =
    (segment.type === 'image' && imageUrl.isError) ||
    (segment.type === 'video' && videoUrl.isError) ||
    (src !== undefined && src === broken);
  const ready = src !== undefined && src === loaded && !failed;
  const showShimmer = useDelayedVisible(!ready && !failed, 160);
  return (
    <span className="relative block size-8 shrink-0 overflow-hidden rounded-[3px] bg-current/10">
      {src && src !== broken && (
        <CoverImage
          frame={1}
          src={src}
          alt=""
          draggable={false}
          className={ready ? 'motion-safe:animate-fade-in' : 'opacity-0'}
          onLoad={() => setLoaded(src)}
          onError={() => setBroken(src)}
        />
      )}
      {showShimmer && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden motion-safe:animate-fade-in"
        >
          <span className="block size-full bg-linear-to-r from-transparent via-current/12 to-transparent motion-safe:animate-image-shimmer motion-reduce:hidden" />
        </span>
      )}
      {segment.type === 'video' && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex items-center justify-center bg-viewer/30 text-viewer-foreground"
        >
          <Play className="size-3 translate-x-px fill-current" />
        </span>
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
  overPicture,
  transformText,
  onJump,
}: {
  segment: Extract<Segment, { type: 'reply' }>;
  /** Live sender name when known; overrides the name saved with the reply. */
  senderName?: string | null;
  /** The body starts with an inset picture; the quote takes the picture's edges instead of the text's. */
  overPicture?: boolean;
  transformText?: TextTransform;
  onJump?: () => void;
}) {
  const displayName = senderName || segment.senderName;
  const missing = summarize(segment.segments) === '';
  const thumbnail = segment.segments.find(isQuoteThumbnail);
  // Full class names, so Tailwind finds them in the source.
  const edges = overPicture
    ? 'mx-[calc(var(--bubble-inset)-var(--bubble-pad-x))] mt-[calc(var(--bubble-inset)-var(--bubble-pad-y))] min-w-[calc(100%+2*(var(--bubble-pad-x)-var(--bubble-inset)))] rounded-[calc(var(--bubble-radius)-var(--bubble-inset))]'
    : 'min-w-full rounded-(--bubble-tail-radius)';
  const quote = `relative mb-(--bubble-gap) flex w-0 ${edges} items-center gap-2 overflow-hidden bg-accent-soft py-1 pr-1 pl-2.5 text-left whitespace-normal`;
  // Spans, since a button only holds phrasing content.
  const content = (
    <>
      <span className={`absolute inset-y-0 left-0 w-[3px] bg-accent ${missing ? 'opacity-40' : ''}`} />
      <span className="block min-w-0 flex-1 py-px text-[0.857em] leading-[1.45]">
        {displayName && <span className="block truncate font-item text-accent-soft-foreground">{displayName}</span>}
        <span className={`block truncate ${missing ? 'italic opacity-70' : ''}`}>
          {missing ? '原消息不可用' : <InlineSummary segments={segment.segments} transformText={transformText} />}
        </span>
      </span>
      {thumbnail && <QuoteThumbnail segment={thumbnail} />}
    </>
  );
  if (!onJump) return <div className={quote}>{content}</div>;
  return (
    <button
      type="button"
      onClick={onJump}
      className={`${quote} cursor-pointer outline-none transition-[filter,box-shadow] hover:brightness-95 focus-visible:ring-2 focus-visible:ring-focus dark:hover:brightness-110`}
    >
      {content}
    </button>
  );
}

/** Whether the message body (ignoring any reply quote and blank text) consists solely of normal faces. */
function isFacesOnly(segments: readonly Segment[]) {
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
function insetPictureClass(first: boolean, last: boolean) {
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
  message,
  segments,
  messageKey,
  outgoing,
  fileContext,
  markdownSource,
  resolveSenderName,
  canMentionAll,
  onMention,
  onJumpToReply,
  onReply,
  onForward,
  onSelect,
  onRecall,
  onRetry,
  onDelete,
  className,
}: {
  message?: ChatMessage;
  segments: readonly Segment[];
  /** Stable key of the enclosing message, used to identify pictures and voice segments. */
  messageKey?: string | number;
  outgoing?: boolean;
  fileContext?: ContentFileContext;
  /** Chat and sender context passed down to Markdown interactive links (`inlinecmd` / `show_pslcard`). */
  markdownSource?: ContentMarkdownSource;
  /** Resolves a quoted sender's current display name in group chats. */
  resolveSenderName?: (uin: number) => string | undefined;
  /** Whether the current user may mention everyone (`@全体成员`). */
  canMentionAll?: boolean;
  /** Inserts a mention into the composer when an `@` segment is clicked; absent when offline, in non-group chats, or in forwarded views. */
  onMention?: (uin: number | null, name: string) => void;
  onJumpToReply?: () => void;
  onReply?: () => void;
  onForward?: () => void;
  onSelect?: () => void;
  onRecall?: () => void;
  onRetry?: () => void;
  onDelete?: () => void;
  className: string;
}) {
  const openLink = useExternalLink();
  const transformText = useDisplayTextTransform();
  const row = useMessageRowContext();
  const menuMode = useMessageMenuMode();
  const allowExtensionMenu = menuMode?.includeExtensionMenu !== false;
  const customMenuItems = useCustomMessageMenuItems();
  const customDisabledKeys = customMessageMenuDisabledKeys(customMenuItems);
  const [menu, setMenu] = useState<{
    at: MenuPosition;
    parts: ClipboardPart[];
    selectedText?: string;
    linkHref?: string;
  }>();
  const linkAction = useLinkResolution(menu?.linkHref, { message, peer: fileContext?.peer ?? message?.peer });
  const extMenuItems = useMenuItems(
    'menu.message',
    menu && allowExtensionMenu
      ? {
          message,
          peer: fileContext?.peer ?? message?.peer,
          ...(row?.recalling ? { recalling: true } : {}),
          ...(menu.selectedText ? { selectedText: menu.selectedText } : {}),
          linkHref: menu.linkHref,
        }
      : undefined,
  );
  const contentMenuDisabledKeys = [...(menu?.parts.length ? [] : ['copy']), ...customDisabledKeys];
  const reply = segments.find((segment) => segment.type === 'reply');
  const hasMarkdown = segments.some((segment) => segment.type === 'markdown');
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
  const firstVisibleSegment = shown[visible.indexOf(true)];
  const bodyStartsWithPicture = firstVisibleSegment?.type === 'image' || firstVisibleSegment?.type === 'video';
  const lastVisible = visible.lastIndexOf(true);

  const partsForCopy = (container: HTMLElement) => {
    const selected = selectedPartsIn(container);
    return selected.length > 0 ? selected : copyableParts(segments, peer);
  };

  const onCopy = (event: ClipboardEvent<HTMLDivElement>) => {
    if (!event.clipboardData) return;
    const parts = partsForCopy(event.currentTarget);
    if (parts.some((part) => part.type === 'image')) {
      event.preventDefault();
      copySelection(parts);
      return;
    }
    if (writePartsToDataTransfer(event.clipboardData, parts)) {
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
    const rawSelectedText = selected.length > 0 ? window.getSelection()?.toString().trim() : '';
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    const linkHref = link?.getAttribute('href') ?? undefined;
    // Keep a partial text selection intact; otherwise select the bubble itself.
    if (selected.length === 0) event.currentTarget.focus();
    setMenu({
      at: { x: event.clientX, y: event.clientY },
      parts: selected.length > 0 ? selected : copyableParts(segments, peer),
      ...(rawSelectedText ? { selectedText: rawSelectedText } : {}),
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
            overPicture={bodyStartsWithPicture}
            transformText={transformText}
            onJump={onJumpToReply}
          />
        )}
        {shown.map((segment, index) =>
          isMarkdownFallbackSegment(segment, hasMarkdown) ? null : (
            // Segments never reorder within a message; keeping the original index keeps gallery ids aligned.
            <SegmentView
              // biome-ignore lint/suspicious/noArrayIndexKey: see above
              key={index}
              message={message}
              segment={segment}
              peer={peer}
              pictureId={messageKey !== undefined ? pictureItemId(messageKey, index) : undefined}
              playbackId={messageKey !== undefined ? `voice:${messageKey}:${index}` : undefined}
              outgoing={outgoing}
              transformText={transformText}
              faceSize={faceSize}
              fileContext={fileContext}
              markdownSource={markdownSource}
              pictureClassName={insetPictureClass(index === firstVisible, index === lastVisible)}
              resolveSenderName={resolveSenderName}
              canMentionAll={canMentionAll}
              onMention={onMention}
              onReply={onReply}
              onForward={onForward}
              onSelect={onSelect}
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
          disabledKeys={contentMenuDisabledKeys.length > 0 ? contentMenuDisabledKeys : undefined}
          onAction={(key) => {
            const actionKey = String(key);
            const parts = menu?.parts ?? [];
            const linkHref = menu?.linkHref;
            setMenu(undefined);
            if (actionKey === 'open-link' && linkHref) openLink?.(linkHref);
            if (actionKey === 'copy-link' && linkHref) {
              navigator.clipboard.writeText(linkHref).catch(() => toast.danger('复制失败'));
            }
            if (actionKey === 'copy') copySelection(parts);
            if (actionKey === 'reply') onReply?.();
            if (actionKey === 'forward') onForward?.();
            if (actionKey === 'select') onSelect?.();
            if (actionKey === 'retry') onRetry?.();
            if (actionKey === 'recall') onRecall?.();
            if (actionKey === 'delete') onDelete?.();
            extMenuItems.find((item) => item.key === actionKey)?.run();
            runCustomMessageMenuItem(customMenuItems, actionKey);
          }}
        >
          {menu?.linkHref &&
            (linkAction?.kind === 'handle' ? (
              <ContextMenuItem
                id="open-link"
                icon={linkAction.icon ?? <ExternalLink className="size-3.5" />}
                label={linkAction.label}
              />
            ) : (
              linkAction?.kind !== 'block' && (
                <ContextMenuItem id="open-link" icon={<ExternalLink className="size-3.5" />} label="打开链接" />
              )
            ))}
          {menu?.linkHref && <ContextMenuItem id="copy-link" icon={<Link2 className="size-3.5" />} label="复制链接" />}
          {menu?.linkHref && <Separator />}
          <ContextMenuItem id="copy" icon={<Copy className="size-3.5" />} label="复制" />
          {onReply && <ContextMenuItem id="reply" icon={<Quote className="size-3.5" />} label="引用" />}
          {onForward && <ContextMenuItem id="forward" icon={<Forward className="size-3.5" />} label="转发" />}
          {onSelect && <ContextMenuItem id="select" icon={<ListChecks className="size-3.5" />} label="多选" />}
          {onRetry && <ContextMenuItem id="retry" icon={<RotateCw className="size-3.5" />} label="重新发送" />}
          {extMenuItems.length > 0 && <Separator />}
          {extMenuItems.map((item) => (
            <ContextMenuItem
              key={item.key}
              id={item.key}
              variant={item.variant === 'danger' ? 'danger' : 'default'}
              icon={item.icon ?? <span className="size-3.5" />}
              label={item.label}
            />
          ))}
          {customMenuItems.length > 0 && <Separator />}
          {customMenuItems.map((item, index) =>
            item.type === 'separator' ? (
              <Separator key={item.id ?? `custom-sep-${index}`} />
            ) : (
              <ContextMenuItem
                key={item.id}
                id={customMessageMenuKey(item.id)}
                variant={item.variant === 'danger' ? 'danger' : 'default'}
                icon={item.icon ?? <span className="size-3.5" />}
                label={item.label}
              />
            ),
          )}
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
