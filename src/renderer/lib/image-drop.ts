import { type ImageFormat, type ImageSubType, imageFormats, maxImageSize } from '@acidify/cecilia-core/model/segment';

/** Carries the address of a picture dragged out of a message, so the composer or a conversation row can insert it. */
export const imageDragType = 'application/x-cecilia-image';
/** Carries the `fileId` of a picture dragged out of a message so an expired URL can be refreshed on drop. */
export const imageFileIdDragType = 'application/x-cecilia-image-file-id';
/** Carries the `ImageSubType` of a picture dragged out of a message so stickers stay stickers when re-sent. */
export const imageSubTypeDragType = 'application/x-cecilia-image-subtype';

/** An image payload extracted synchronously from a `drop` event so it survives conversation switches. */
export type DroppedImage =
  | { kind: 'shown-image'; src: string; fileId?: string; subType?: ImageSubType }
  | { kind: 'files'; files: File[] };

export const imageFormatOf = (type: string): ImageFormat | undefined =>
  imageFormats.find((format) => type === `image/${format}`);

/** Whether a pasted or dropped file goes into the text as a picture; any other file is sent as a file. */
export const isInlineImage = (file: File): boolean =>
  imageFormatOf(file.type) !== undefined && file.size <= maxImageSize;

/** A picture dragged out of a message bubble. */
export const carriesDraggedImage = (dataTransfer: DataTransfer): boolean => dataTransfer.types.includes(imageDragType);

/** External OS files dragged from outside the app. */
export const carriesExternalFiles = (dataTransfer: DataTransfer): boolean =>
  dataTransfer.types.includes('Files') && !dataTransfer.types.includes(imageDragType);

/** Whether a drag payload carries either an in-chat message image or external image file(s) insertable into a composer. */
export function carriesDroppableImage(dataTransfer: DataTransfer): boolean {
  if (carriesDraggedImage(dataTransfer)) return true;
  if (!dataTransfer.types.includes('Files')) return false;
  const fileItems = [...dataTransfer.items].filter((item) => item.kind === 'file');
  if (fileItems.length === 0) return true;
  return fileItems.every((item) => imageFormatOf(item.type) !== undefined);
}

/** The regular files a paste or drop carries; folders are counted, not read. */
function carriedFiles(dataTransfer: DataTransfer): { files: File[]; skippedDirectories: number } {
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

/** The files of a paste or drop, by how they are sent. */
export interface SortedFiles {
  /** Pictures that go into the text. */
  images: File[];
  /** Everything else, sent as files. */
  files: File[];
  skippedDirectories: number;
}

/** Sorts what a paste or drop carries, the same way wherever it lands. */
export function sortFiles(dataTransfer: DataTransfer): SortedFiles {
  const { files: carried, skippedDirectories } = carriedFiles(dataTransfer);
  const images: File[] = [];
  const files: File[] = [];
  for (const file of carried) (isInlineImage(file) ? images : files).push(file);
  return { images, files, skippedDirectories };
}

/** Reads an in-chat dragged image payload from a `drop` event, if present. */
export function readDraggedImage(
  dataTransfer: DataTransfer,
): Extract<DroppedImage, { kind: 'shown-image' }> | undefined {
  const src = dataTransfer.getData(imageDragType);
  if (!src) return undefined;
  const fileId = dataTransfer.getData(imageFileIdDragType) || undefined;
  const rawSubType = dataTransfer.getData(imageSubTypeDragType);
  const subType: ImageSubType | undefined =
    rawSubType === 'normal' || rawSubType === 'sticker' ? rawSubType : undefined;
  return {
    kind: 'shown-image',
    src,
    ...(fileId ? { fileId } : {}),
    ...(subType ? { subType } : {}),
  };
}

/**
 * Extracts a droppable image payload synchronously from a `drop` event.
 * Returns a user-facing error message when external files were dropped without any supported image format.
 */
export function readDroppedImage(dataTransfer: DataTransfer): DroppedImage | string | undefined {
  if (dataTransfer.types.includes(imageDragType)) {
    return readDraggedImage(dataTransfer);
  }
  if (!dataTransfer.types.includes('Files')) return undefined;
  const { images, files, skippedDirectories } = sortFiles(dataTransfer);
  if (images.length > 0) return { kind: 'files', files: images };
  if (files.some((file) => imageFormatOf(file.type) !== undefined)) return '图片不能超过 30 MB';
  if (files.some((file) => file.type.startsWith('image/'))) return '不支持这种图片格式';
  if (files.length > 0 || skippedDirectories > 0) return '只能插入图片';
  return undefined;
}
