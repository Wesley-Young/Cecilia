import { Spinner } from '@heroui/react';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import {
  $createRangeSelection,
  $createTextNode,
  $getNodeByKey,
  $getSelection,
  $isRangeSelection,
  $setSelection,
  CLICK_COMMAND,
  COMMAND_PRIORITY_LOW,
  DecoratorNode,
  type DOMExportOutput,
  type LexicalNode,
  type NodeKey,
} from 'lexical';
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import type { ImageFormat, ImageSubType } from '#core/model/segment.ts';
import { imageFileIdAttr, imageSrcAttr, imageSubTypeAttr, imageSummaryAttr } from '@/lib/clipboard';
import { fileSize } from '@/lib/format';

/** What the composer shows in place of an image, and what one reads as when copied out as text. */
const imageSummary = '[图片]';

/** A picture put into the composer, kept as the file it came from until it is sent. */
export interface PastedImage {
  file: Blob;
  /** An object URL of `file`, revoked by the composer. */
  url: string;
  format: ImageFormat;
  width: number;
  height: number;
  subType?: ImageSubType;
}

/** Byte progress reported while a remote image is downloading for the composer. */
export interface ImageLoadProgress {
  received: number;
  total: number;
}

/** A remote image currently downloading into the composer. */
export interface PendingImage {
  /** Stable id linking this placeholder to its in-flight download and live progress. */
  id: string;
  /** Already-loaded address to preview dimmed while downloading, when known. */
  previewUrl?: string;
  fileId?: string;
  subType?: ImageSubType;
  summary?: string;
}

export type ImageNodeContent = { status: 'loading'; pending: PendingImage } | { status: 'ready'; image: PastedImage };

const progressById = new Map<string, ImageLoadProgress>();
const progressListeners = new Map<string, Set<() => void>>();

/** Publishes byte progress for one loading composer image without touching Lexical state or undo history. */
export function setImageLoadProgress(id: string, progress: ImageLoadProgress) {
  progressById.set(id, progress);
  const listeners = progressListeners.get(id);
  if (!listeners) return;
  for (const listener of listeners) listener();
}

/** Releases tracked progress once a loading composer image resolves, fails, or is cancelled. */
export function clearImageLoadProgress(id: string) {
  progressById.delete(id);
  const listeners = progressListeners.get(id);
  if (!listeners) return;
  for (const listener of listeners) listener();
}

function useImageLoadProgress(id: string): ImageLoadProgress | undefined {
  return useSyncExternalStore(
    (onStoreChange) => {
      let listeners = progressListeners.get(id);
      if (!listeners) {
        listeners = new Set();
        progressListeners.set(id, listeners);
      }
      listeners.add(onStoreChange);
      return () => {
        listeners.delete(onStoreChange);
        if (listeners.size === 0) progressListeners.delete(id);
      };
    },
    () => progressById.get(id),
  );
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

function PastedImageView({ nodeKey, image }: { nodeKey: NodeKey; image: PastedImage }) {
  const { element, selected } = useSelectableImageNode<HTMLImageElement>(nodeKey);
  return (
    <img
      ref={element}
      src={image.url}
      alt={imageSummary}
      draggable={false}
      className={`block max-h-24 max-w-40 rounded-lg ${selected ? 'ring-2 ring-focus' : ''}`}
    />
  );
}

function PendingImageView({ nodeKey, pending }: { nodeKey: NodeKey; pending: PendingImage }) {
  const { element, selected } = useSelectableImageNode<HTMLSpanElement>(nodeKey);
  const progress = useImageLoadProgress(pending.id);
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
        className={`relative flex min-h-12 min-w-12 select-none items-center justify-center overflow-hidden rounded-lg bg-default ${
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
      className={`relative flex h-16 w-20 select-none flex-col items-center justify-center gap-1 overflow-hidden rounded-lg bg-default text-muted ${
        selected ? 'ring-2 ring-focus' : ''
      }`}
    >
      <Spinner size="sm" />
      {progressText}
      {progressBar}
    </span>
  );
}

/**
 * An image in the composer's text, either still downloading or ready to send as an image segment. As an inline
 * decorator with `isKeyboardSelectable() = false`, the caret passes it like a single character and Backspace/Delete
 * removes it in one step.
 */
export class ImageNode extends DecoratorNode<ReactNode> {
  __content: ImageNodeContent;

  static getType(): string {
    return 'pasted-image';
  }

  static clone(node: ImageNode): ImageNode {
    return new ImageNode(node.__content, node.__key);
  }

  // The file stays with the node, so an image copied out of the composer comes back as its summary.
  static importJSON(): LexicalNode {
    return $createTextNode(imageSummary);
  }

  constructor(content: ImageNodeContent, key?: NodeKey) {
    super(key);
    this.__content = content;
  }

  isLoading(): boolean {
    return this.getLatest().__content.status === 'loading';
  }

  getPending(): PendingImage | undefined {
    const content = this.getLatest().__content;
    return content.status === 'loading' ? content.pending : undefined;
  }

  getImage(): PastedImage | undefined {
    const content = this.getLatest().__content;
    return content.status === 'ready' ? content.image : undefined;
  }

  setReady(image: PastedImage): this {
    const writable = this.getWritable();
    writable.__content = { status: 'ready', image };
    return writable;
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

  exportDOM(): DOMExportOutput {
    const content = this.getLatest().__content;
    const element = document.createElement('span');
    if (content.status === 'ready') {
      const { image } = content;
      element.setAttribute(imageSrcAttr, image.url);
      element.setAttribute(imageSummaryAttr, imageSummary);
      if (image.subType) element.setAttribute(imageSubTypeAttr, image.subType);
      element.textContent = imageSummary;
    } else {
      const { pending } = content;
      const summary = pending.summary ?? imageSummary;
      if (pending.fileId) element.setAttribute(imageFileIdAttr, pending.fileId);
      if (pending.previewUrl) element.setAttribute(imageSrcAttr, pending.previewUrl);
      if (pending.subType) element.setAttribute(imageSubTypeAttr, pending.subType);
      element.setAttribute(imageSummaryAttr, summary);
      element.textContent = summary;
    }
    return { element };
  }

  decorate(): ReactNode {
    const content = this.__content;
    return content.status === 'ready' ? (
      <PastedImageView nodeKey={this.__key} image={content.image} />
    ) : (
      <PendingImageView nodeKey={this.__key} pending={content.pending} />
    );
  }
}

export const $createImageNode = (image: PastedImage) => new ImageNode({ status: 'ready', image });

export const $createPendingImageNode = (pending: PendingImage) => new ImageNode({ status: 'loading', pending });

export const $isImageNode = (node: LexicalNode | null | undefined): node is ImageNode => node instanceof ImageNode;
