import { type ImageFormat, type ImageSubType, imageFormats, maxImageSize } from '@acidify/cecilia-core/model/segment';
import type { DragEvent as ReactDragEvent } from 'react';

import { shellClient } from '@/lib/rpc';
import { isVideoFile } from '@/lib/video-probe';

/** Carries the address of a picture dragged out of a message, so the composer or a conversation row can insert it. */
export const imageDragType = 'application/x-cecilia-image';
/** Carries the `fileId` of a picture dragged out of a message so an expired URL can be refreshed on drop. */
export const imageFileIdDragType = 'application/x-cecilia-image-file-id';
/** Carries the `ImageSubType` of a picture dragged out of a message so stickers stay stickers when re-sent. */
export const imageSubTypeDragType = 'application/x-cecilia-image-subtype';

const nativeDragSrcPattern = /^(\/avatars\/|\/images\/|\/qzone-media\?|\/collection-media\?|https:|data:image\/)/;
const maxDragThumbnailSide = 96;

interface ActiveDraggedImage {
  src: string;
  fileId?: string;
  subType?: ImageSubType;
}

/**
 * Tracks an in-progress native OS file drag initiated from a Cecilia message picture.
 * Native `webContents.startDrag` replaces HTML5 `dataTransfer` types with `Files`, so keeping the source metadata here
 * lets internal drop targets (composer caret, conversation rows) recognize our own drag without triggering the
 * external-file overlay.
 */
let activeDraggedImage: ActiveDraggedImage | undefined;
let activeDragToken = 0;
let stopActiveDragListeners: (() => void) | undefined;

function clearActiveDraggedImage(token: number) {
  if (activeDragToken !== token) return;
  activeDraggedImage = undefined;
  stopActiveDragListeners?.();
  stopActiveDragListeners = undefined;
}

function armActiveDragCleanup(token: number) {
  stopActiveDragListeners?.();
  const onDrop = () => {
    // Run after React's drop handlers finish reading `activeDraggedImage`.
    setTimeout(() => clearActiveDraggedImage(token), 0);
  };
  const onDragEnd = () => clearActiveDraggedImage(token);
  const onPointerUp = () => clearActiveDraggedImage(token);
  const onPointerDown = () => clearActiveDraggedImage(token);
  const onPointerMove = (event: PointerEvent) => {
    if (event.buttons === 0) clearActiveDraggedImage(token);
  };
  window.addEventListener('drop', onDrop);
  window.addEventListener('dragend', onDragEnd);
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('pointermove', onPointerMove, true);
  stopActiveDragListeners = () => {
    window.removeEventListener('drop', onDrop);
    window.removeEventListener('dragend', onDragEnd);
    window.removeEventListener('pointerup', onPointerUp, true);
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('pointermove', onPointerMove, true);
  };
}

function renderDragThumbnail(image: HTMLImageElement) {
  const { naturalWidth, naturalHeight } = image;
  if (naturalWidth <= 0 || naturalHeight <= 0) return undefined;
  const scale = Math.min(1, maxDragThumbnailSide / Math.max(naturalWidth, naturalHeight));
  const width = Math.max(1, Math.round(naturalWidth * scale));
  const height = Math.max(1, Math.round(naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const context = canvas.getContext('2d');
    if (!context) return undefined;
    context.drawImage(image, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/png');
    return dataUrl.startsWith('data:image/png') ? dataUrl : undefined;
  } catch {
    return undefined;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Starts a native OS file drag (`webContents.startDrag`) for a displayed chat picture so dropping it onto Windows
 * Explorer, macOS Finder, or other apps copies the actual cached image file, while preserving in-window drop metadata.
 */
export function startPictureDrag(
  event: ReactDragEvent<HTMLImageElement>,
  input: { src: string; fileId?: string; subType?: ImageSubType },
) {
  const { src, fileId, subType } = input;
  if (!nativeDragSrcPattern.test(src)) {
    event.dataTransfer.setData(imageDragType, src);
    if (fileId) event.dataTransfer.setData(imageFileIdDragType, fileId);
    if (subType) event.dataTransfer.setData(imageSubTypeDragType, subType);
    event.dataTransfer.effectAllowed = 'copy';
    return;
  }

  event.preventDefault();
  const token = ++activeDragToken;
  activeDraggedImage = {
    src,
    ...(fileId ? { fileId } : {}),
    ...(subType ? { subType } : {}),
  };
  armActiveDragCleanup(token);

  const iconDataUrl = renderDragThumbnail(event.currentTarget);
  void shellClient.clipboard.startImageDrag
    .mutate({
      src,
      ...(iconDataUrl ? { iconDataUrl } : {}),
    })
    .catch(() => {
      clearActiveDraggedImage(token);
    });
}

/** The files of a paste or drop, by how they are sent. */
export interface SortedFiles {
  /** Pictures that go into the text. */
  images: File[];
  /** Videos that open the dedicated video-send dialog (in friend/group chats). */
  videos: File[];
  /** Everything else, sent as files. */
  files: File[];
  skippedDirectories: number;
}

/** A payload extracted synchronously from a `drop` event so it survives conversation switches. */
export type DroppedPayload =
  | { kind: 'shown-image'; src: string; fileId?: string; subType?: ImageSubType }
  | ({ kind: 'files'; text: string } & SortedFiles);

export const imageFormatOf = (type: string): ImageFormat | undefined =>
  imageFormats.find((format) => type === `image/${format}`);

/** Whether a pasted or dropped file goes into the text as a picture; any other file is sent as a file. */
export const isInlineImage = (file: File): boolean =>
  imageFormatOf(file.type) !== undefined && file.size <= maxImageSize;

/** A picture dragged out of a message bubble. */
export const carriesDraggedImage = (dataTransfer: DataTransfer): boolean =>
  dataTransfer.types.includes(imageDragType) ||
  (activeDraggedImage !== undefined && dataTransfer.types.includes('Files'));

/** External OS files dragged from outside the app. */
export const carriesExternalFiles = (dataTransfer: DataTransfer): boolean =>
  dataTransfer.types.includes('Files') && !carriesDraggedImage(dataTransfer);

/** Whether a drag payload carries either an in-chat message image or external file(s) droppable on a conversation. */
export function carriesDroppableFiles(dataTransfer: DataTransfer): boolean {
  return carriesDraggedImage(dataTransfer) || dataTransfer.types.includes('Files');
}

/** The regular files a paste or drop carries; folders are counted, not read. */
function carriedFiles(dataTransfer: DataTransfer) {
  const items = [...dataTransfer.items];
  if (items.length > 0) {
    const files: File[] = [];
    let skippedDirectories = 0;
    for (const item of items) {
      if (item.kind !== 'file') continue;
      const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
      if (entry?.isDirectory) {
        skippedDirectories += 1;
        continue;
      }
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    if (files.length > 0 || skippedDirectories > 0) return { files, skippedDirectories };
  }
  return { files: [...dataTransfer.files], skippedDirectories: 0 };
}

/** Sorts what a paste or drop carries, the same way wherever it lands. */
export function sortFiles(dataTransfer: DataTransfer): SortedFiles {
  const { files: carried, skippedDirectories } = carriedFiles(dataTransfer);
  const images: File[] = [];
  const videos: File[] = [];
  const files: File[] = [];
  for (const file of carried) {
    if (isInlineImage(file)) images.push(file);
    else if (isVideoFile(file)) videos.push(file);
    else files.push(file);
  }
  return { images, videos, files, skippedDirectories };
}

/** Reads an in-chat dragged image payload from a `drop` event, if present. */
export function readDraggedImage(
  dataTransfer: DataTransfer,
): Extract<DroppedPayload, { kind: 'shown-image' }> | undefined {
  const src = dataTransfer.getData(imageDragType);
  if (src) {
    const fileId = dataTransfer.getData(imageFileIdDragType) || undefined;
    const rawSubType = dataTransfer.getData(imageSubTypeDragType);
    const subType = rawSubType === 'normal' || rawSubType === 'sticker' ? rawSubType : undefined;
    return {
      kind: 'shown-image',
      src,
      ...(fileId ? { fileId } : {}),
      ...(subType ? { subType } : {}),
    };
  }
  if (activeDraggedImage && dataTransfer.types.includes('Files')) {
    const dragged = activeDraggedImage;
    return {
      kind: 'shown-image',
      src: dragged.src,
      ...(dragged.fileId ? { fileId: dragged.fileId } : {}),
      ...(dragged.subType ? { subType: dragged.subType } : {}),
    };
  }
  return undefined;
}

/**
 * Extracts a droppable payload (an in-chat image or external files) synchronously from a `drop` event,
 * so it survives the conversation switch.
 */
export function readDroppedFiles(dataTransfer: DataTransfer): DroppedPayload | undefined {
  if (carriesDraggedImage(dataTransfer)) {
    return readDraggedImage(dataTransfer);
  }
  if (!dataTransfer.types.includes('Files')) return undefined;
  const sorted = sortFiles(dataTransfer);
  if (
    sorted.images.length === 0 &&
    sorted.videos.length === 0 &&
    sorted.files.length === 0 &&
    sorted.skippedDirectories === 0
  ) {
    return undefined;
  }
  return { kind: 'files', text: dataTransfer.getData('text/plain'), ...sorted };
}
