import { Spinner } from '@heroui/react';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import {
  $createRangeSelection,
  $createTextNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  $setSelection,
  CLICK_COMMAND,
  COMMAND_PRIORITY_LOW,
  DecoratorNode,
  type DOMExportOutput,
  type LexicalEditor,
  type LexicalNode,
  type NodeKey,
} from 'lexical';
import { type MouseEvent, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { type GalleryItem, useImageViewer } from '@/components/ImageViewer';
import { imageFileIdAttr, imageSrcAttr, imageSubTypeAttr, imageSummaryAttr } from '@/lib/clipboard';
import { type ComposerImage, ComposerImages, type ImageLoadProgress, type PendingImage } from '@/lib/composer-images';
import { fileSize } from '@/lib/format';

/** What the composer shows in place of an image, and what one reads as when copied out as text. */
const imageSummary = '[图片]';

const stores = new WeakMap<LexicalEditor, ComposerImages>();

/** The pictures of the composer an editor belongs to; its image nodes name them by id. */
export function imagesOf(editor: LexicalEditor): ComposerImages {
  let store = stores.get(editor);
  if (!store) {
    store = new ComposerImages();
    stores.set(editor, store);
  }
  return store;
}

/** Whether a selection covers this image. */
function $isSelected(nodeKey: NodeKey): boolean {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || selection.isCollapsed()) return false;
  return selection.getNodes().some((node) => node.getKey() === nodeKey);
}

/**
 * Lets a click select this image, and tells whether a selection covers it. The selection is the one text has, around
 * the image, rather than a node selection: the plain-text editor moves, extends, replaces and copies only the former.
 */
function useSelectableImageNode<T extends HTMLElement>(nodeKey: NodeKey) {
  const [editor] = useLexicalComposerContext();
  const [selected, setSelected] = useState(() => editor.getEditorState().read(() => $isSelected(nodeKey)));
  const element = useRef<T>(null);

  useEffect(() => {
    const unregister = [
      editor.registerCommand(
        CLICK_COMMAND,
        (event) => {
          if (!(event.target instanceof Node) || !element.current?.contains(event.target)) return false;
          const node = $getNodeByKey(nodeKey);
          const parent = node?.getParent();
          if (!node || !parent) return false;
          const index = node.getIndexWithinParent();
          const selection = $createRangeSelection();
          selection.anchor.set(parent.getKey(), index, 'element');
          selection.focus.set(parent.getKey(), index + 1, 'element');
          $setSelection(selection);
          return true;
        },
        COMMAND_PRIORITY_LOW,
      ),
      editor.registerUpdateListener(({ editorState }) => setSelected(editorState.read(() => $isSelected(nodeKey)))),
    ];
    return () => {
      for (const done of unregister) done();
    };
  }, [editor, nodeKey]);

  return { element, selected };
}

/** Stable gallery id for an inline image node in the composer. */
export const composerImageItemId = (nodeKey: NodeKey) => `composer-image:${nodeKey}`;

/** Builds a viewer gallery item for a composer image when it has a displayable source. */
export function composerImageGalleryItem(
  nodeKey: NodeKey,
  image: ComposerImage,
  options?: { ignorePreviewUrl?: boolean },
): GalleryItem | undefined {
  if (image.status === 'ready') {
    return {
      id: composerImageItemId(nodeKey),
      segment: {
        type: 'url',
        url: image.url,
        summary: image.image.subType === 'sticker' ? '[动画表情]' : imageSummary,
      },
    };
  }
  const { pending } = image;
  const summary = pending.summary ?? (pending.subType === 'sticker' ? '[动画表情]' : imageSummary);
  if (pending.fileId) {
    return {
      id: composerImageItemId(nodeKey),
      segment: {
        type: 'image',
        fileId: pending.fileId,
        width: 0,
        height: 0,
        summary,
        ...(pending.subType ? { subType: pending.subType } : {}),
      },
    };
  }
  if (pending.previewUrl && !options?.ignorePreviewUrl) {
    return {
      id: composerImageItemId(nodeKey),
      segment: {
        type: 'url',
        url: pending.previewUrl,
        summary,
      },
    };
  }
  return undefined;
}

/** Collects previewable composer images in document order for the image viewer gallery. */
export function readComposerGalleryItems(editor: LexicalEditor, store: ComposerImages): GalleryItem[] {
  if (store.isEmpty()) return [];
  const items: GalleryItem[] = [];
  editor.getEditorState().read(() => {
    for (const block of $getRoot().getChildren()) {
      if (!$isElementNode(block)) continue;
      for (const node of block.getChildren()) {
        if (!$isImageNode(node)) continue;
        const image = store.get(node.getId());
        if (!image) continue;
        const item = composerImageGalleryItem(node.getKey(), image);
        if (item) items.push(item);
      }
    }
  });
  return items;
}

/** Stops `contenteditable`'s native double-click word selection from expanding into neighboring text. */
function preventDoubleClickSelection(event: MouseEvent) {
  if (event.button === 0 && event.detail >= 2) event.preventDefault();
}

function PastedImageView({ nodeKey, url, onOpen }: { nodeKey: NodeKey; url: string; onOpen?: () => void }) {
  const { element, selected } = useSelectableImageNode<HTMLImageElement>(nodeKey);
  return (
    <img
      ref={element}
      src={url}
      alt={imageSummary}
      draggable={false}
      onMouseDown={onOpen ? preventDoubleClickSelection : undefined}
      onDoubleClick={
        onOpen
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
              onOpen();
            }
          : undefined
      }
      className={`block max-h-24 max-w-40 cursor-default rounded-lg ring-transition ${selected ? 'ring-2 ring-focus' : ''}`}
    />
  );
}

function PendingImageView({
  nodeKey,
  pending,
  progress,
  onOpen,
}: {
  nodeKey: NodeKey;
  pending: PendingImage;
  progress: ImageLoadProgress | undefined;
  onOpen?: (options?: { ignorePreviewUrl?: boolean }) => void;
}) {
  const { element, selected } = useSelectableImageNode<HTMLSpanElement>(nodeKey);
  const [previewBroken, setPreviewBroken] = useState(false);

  const percent =
    progress && progress.total > 0 ? Math.min(100, Math.round((progress.received / progress.total) * 100)) : undefined;
  const receivedLabel = progress && progress.received > 0 ? fileSize(progress.received) : undefined;
  const label =
    percent !== undefined
      ? `图片加载中（${percent}%）`
      : receivedLabel
        ? `图片加载中（已接收 ${receivedLabel}）`
        : '图片加载中';
  const showPreview = Boolean(pending.previewUrl) && !previewBroken;
  const canOpen = Boolean(onOpen && (pending.fileId || showPreview));
  const handleDoubleClick = canOpen
    ? (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        onOpen?.({ ignorePreviewUrl: previewBroken });
      }
    : undefined;

  const progressText =
    percent !== undefined ? (
      <span className="font-medium text-[11px] leading-none tabular-nums">{percent}%</span>
    ) : (
      receivedLabel && <span className="font-medium text-[10px] leading-none tabular-nums">{receivedLabel}</span>
    );

  const progressBar = (
    <span
      aria-hidden="true"
      className={`absolute inset-x-0 bottom-0 h-[3px] ${showPreview ? 'bg-viewer/35' : 'bg-separator/60'}`}
    >
      <span
        className={`block h-full bg-accent transition-[width] duration-150 ease-out ${
          percent === undefined ? 'w-1/3 animate-pulse' : ''
        }`}
        style={percent === undefined ? undefined : { width: `${percent}%` }}
      />
    </span>
  );

  if (showPreview) {
    return (
      <span
        ref={element}
        role="status"
        aria-busy="true"
        aria-label={label}
        onMouseDown={canOpen ? preventDoubleClickSelection : undefined}
        onDoubleClick={handleDoubleClick}
        className={`relative flex min-h-12 min-w-12 cursor-default select-none items-center justify-center overflow-hidden rounded-lg bg-default ring-transition ${
          selected ? 'ring-2 ring-focus' : ''
        }`}
      >
        <img
          src={pending.previewUrl}
          alt=""
          draggable={false}
          onError={() => setPreviewBroken(true)}
          className="block max-h-24 max-w-40 opacity-55"
        />
        <span
          aria-hidden="true"
          className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-viewer/45 px-1.5 text-viewer-foreground"
        >
          <Spinner size="sm" color="current" />
          {progressText}
        </span>
        {progressBar}
      </span>
    );
  }

  return (
    <span
      ref={element}
      role="status"
      aria-busy="true"
      aria-label={label}
      onMouseDown={canOpen ? preventDoubleClickSelection : undefined}
      onDoubleClick={handleDoubleClick}
      className={`relative flex h-16 w-20 cursor-default select-none flex-col items-center justify-center gap-1 overflow-hidden rounded-lg bg-default text-muted ring-transition ${
        selected ? 'ring-2 ring-focus' : ''
      }`}
    >
      <Spinner size="sm" />
      {progressText}
      {progressBar}
    </span>
  );
}

/** Shows the picture a node names, as far as it has come; nothing once the picture is gone. */
function ImageView({ nodeKey, id }: { nodeKey: NodeKey; id: string }) {
  const [editor] = useLexicalComposerContext();
  const openViewer = useImageViewer();
  const images = imagesOf(editor);
  const image = useSyncExternalStore(images.subscribe, () => images.get(id));
  if (!image) return null;
  if (image.status === 'ready') {
    const item = composerImageGalleryItem(nodeKey, image);
    return (
      <PastedImageView
        nodeKey={nodeKey}
        url={image.url}
        onOpen={openViewer && item ? () => openViewer(item) : undefined}
      />
    );
  }
  return (
    <PendingImageView
      nodeKey={nodeKey}
      pending={image.pending}
      progress={image.progress}
      onOpen={
        openViewer
          ? (options) => {
              const item = composerImageGalleryItem(nodeKey, image, options);
              if (item) openViewer(item);
            }
          : undefined
      }
    />
  );
}

/**
 * An image in the composer's text, sent as an image segment. It only names a picture of the composer's
 * `ComposerImages`, which knows whether that one is still downloading. As an inline decorator with
 * `isKeyboardSelectable() = false`, the caret passes it like a single character and Backspace/Delete removes it in
 * one step.
 */
export class ImageNode extends DecoratorNode<ReactNode> {
  __id: string;

  static getType(): string {
    return 'pasted-image';
  }

  static clone(node: ImageNode): ImageNode {
    return new ImageNode(node.__id, node.__key);
  }

  // The file stays with its composer, so an image copied out of it comes back as its summary.
  static importJSON(): LexicalNode {
    return $createTextNode(imageSummary);
  }

  constructor(id: string, key?: NodeKey) {
    super(key);
    this.__id = id;
  }

  getId(): string {
    return this.getLatest().__id;
  }

  createDOM(): HTMLElement {
    const element = document.createElement('span');
    element.className = 'composer-image';
    return element;
  }

  updateDOM(): boolean {
    return false;
  }

  isInline(): boolean {
    return true;
  }

  isKeyboardSelectable(): boolean {
    return false;
  }

  getTextContent(): string {
    return imageSummary;
  }

  exportDOM(editor: LexicalEditor): DOMExportOutput {
    const image = imagesOf(editor).get(this.getId());
    const element = document.createElement('span');
    if (image?.status === 'ready') {
      element.setAttribute(imageSrcAttr, image.url);
      element.setAttribute(imageSummaryAttr, imageSummary);
      if (image.image.subType) element.setAttribute(imageSubTypeAttr, image.image.subType);
      element.textContent = imageSummary;
    } else {
      const pending = image?.pending;
      const summary = pending?.summary ?? imageSummary;
      if (pending?.fileId) element.setAttribute(imageFileIdAttr, pending.fileId);
      if (pending?.previewUrl) element.setAttribute(imageSrcAttr, pending.previewUrl);
      if (pending?.subType) element.setAttribute(imageSubTypeAttr, pending.subType);
      element.setAttribute(imageSummaryAttr, summary);
      element.textContent = summary;
    }
    return { element };
  }

  decorate(): ReactNode {
    return <ImageView nodeKey={this.__key} id={this.__id} />;
  }
}

export const $createImageNode = (id: string) => new ImageNode(id);

export const $isImageNode = (node: LexicalNode | null | undefined): node is ImageNode => node instanceof ImageNode;
