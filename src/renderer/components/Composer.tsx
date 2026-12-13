import { Button, Spinner, toast } from '@heroui/react';
import { HistoryExtension } from '@lexical/history';
import { PlainTextExtension } from '@lexical/plain-text';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { ContentEditable } from '@lexical/react/LexicalContentEditable';
import { LexicalExtensionComposer } from '@lexical/react/LexicalExtensionComposer';
import { useMutation } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import {
  $createLineBreakNode,
  $createParagraphNode,
  $createRangeSelectionFromDom,
  $createTextNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  $setSelection,
  CLEAR_HISTORY_COMMAND,
  COMMAND_PRIORITY_HIGH,
  COPY_COMMAND,
  CUT_COMMAND,
  defineExtension,
  HISTORY_MERGE_TAG,
  INSERT_LINE_BREAK_COMMAND,
  KEY_BACKSPACE_COMMAND,
  KEY_DOWN_COMMAND,
  type LexicalEditor,
  type LexicalNode,
  type NodeKey,
  PASTE_COMMAND,
  PASTE_TAG,
} from 'lexical';
import { ArrowUp, Paperclip, Quote, X } from 'lucide-react';
import {
  type MouseEvent,
  type Ref,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';

import { type MarketFace, marketFaceSummary } from '#core/model/face.ts';
import { chordLabel, chordOf } from '#core/model/keybinding.ts';
import type { ChatMessage } from '#core/model/message.ts';
import { type Peer, peerKey } from '#core/model/peer.ts';
import { type ImageSubType, maxImageSize, type Segment } from '#core/model/segment.ts';
import CustomFacePicker, { type PickedCustomFace } from '@/components/CustomFacePicker';
import FaceMenu from '@/components/FaceMenu';
import { $createFaceNode, $isFaceNode, FaceExtension } from '@/components/FaceNode';
import FacePicker, { type PickedFace, SuperFacePicker } from '@/components/FacePicker';
import { InlineSummary } from '@/components/FaceView';
import {
  $createImageNode,
  $createPendingImageNode,
  $isImageNode,
  clearImageLoadProgress,
  type ImageLoadProgress,
  ImageNode,
  type PastedImage,
  setImageLoadProgress,
} from '@/components/ImageNode';
import { imageUrlLifetime } from '@/components/ImageViewer';
import MentionMenu from '@/components/MentionMenu';
import { $createMentionNode, $isMentionNode, MentionExtension } from '@/components/MentionNode';
import SendFilesDialog, { type PendingDropFile } from '@/components/SendFilesDialog';
import { UploadProgressBanner } from '@/components/UploadProgressBanner';
import { type ClipboardPart, clipboardPeerAttr, parseClipboardHtml } from '@/lib/clipboard';
import { runBeforeSend, useDisplayTextTransform } from '@/lib/extensions/registry';
import {
  carriesDraggedImage,
  type DroppedImage,
  extractDroppedFiles,
  imageFormatOf,
  readDraggedImage,
} from '@/lib/image-drop';
import { useKeybindings } from '@/lib/keybindings';
import {
  type ComposerToolButton,
  type ComposerToolbarSide,
  isMac,
  useComposerToolbarLayout,
  useFocusComposerOnOpen,
  useSlashFaceMenuEnabled,
  useTypeToFocusComposer,
  useUpToReeditEnabled,
} from '@/lib/preferences';
import { type CoreInputs, core, errorMessage, queryClient, shell, shellClient } from '@/lib/rpc';
import {
  hasPeerUpload,
  startUploadBatch,
  type UploadBatchItem,
  type UploadProgress,
  uploadDroppedFile,
  uploadPickedFile,
  usePeerUpload,
} from '@/lib/upload';

type Content = CoreInputs['messages']['send']['content'];

const pendingSendMessage = '图片加载中';
const imageUrlTimeoutMs = 15_000;

/** Last observed idle composer overlay height, reused across conversation switches to avoid an initial layout jump. */
let lastMeasuredComposerHeight: number | undefined;

/** The selection bar's height: a 36px line, 8px padding and a 1px border on each side, and 14px below. */
export const selectionBarHeight = 36 + 2 * 8 + 2 + 14;

/**
 * The pictures last copied or cut out of a composer, by the object URL the clipboard names them with. Pasting takes
 * the file from here instead of fetching that URL: the production CSP forbids the fetch, and the URL is revoked once
 * its conversation closes.
 */
let copiedImages: ReadonlyMap<string, PastedImage> = new Map();

/** Remembers the pictures in a selection about to be copied or cut, and leaves the command to its handler. */
function $rememberCopiedImages(): boolean {
  const selection = $getSelection();
  // No other selection puts anything on the clipboard.
  if (!$isRangeSelection(selection) || selection.isCollapsed()) return false;
  const images = new Map<string, PastedImage>();
  for (const node of selection.getNodes()) {
    const image = $isImageNode(node) ? node.getImage() : undefined;
    if (image) images.set(image.url, image);
  }
  copiedImages = images;
  return false;
}

/** Estimates the floating composer overlay's idle height (`clamp(4.5rem, 11.25vh, 8rem)` + 14px bottom padding) without reading layout. */
export function estimateComposerHeight(): number {
  if (lastMeasuredComposerHeight !== undefined) return lastMeasuredComposerHeight;
  const viewport = typeof window === 'undefined' ? 720 : window.innerHeight;
  return Math.ceil(Math.min(128, Math.max(72, viewport * 0.1125)) + 14);
}

/** The message being replied to, above the text. */
function ReplyBar({ message, onCancel }: { message: ChatMessage; onCancel: () => void }) {
  const transformText = useDisplayTextTransform();
  return (
    <div className="mx-2 mt-2 flex shrink-0 items-center gap-2 rounded-xl bg-default py-1.5 pr-1.5 pl-3 text-xs motion-safe:animate-bar-enter">
      <Quote className="size-3.5 shrink-0 text-muted" aria-label="引用" />
      <p className="min-w-0 flex-1 truncate">
        <span className="font-medium">{message.sender.name || message.sender.uin}</span>
        <span className="text-muted">
          ：<InlineSummary segments={message.segments} transformText={transformText} />
        </span>
      </p>
      <Button
        variant="ghost"
        size="sm"
        isIconOnly
        aria-label="取消回复"
        onPress={onCancel}
        className="size-6 shrink-0 rounded-full"
      >
        <X className="size-3.5" />
      </Button>
    </div>
  );
}

/** Whether a dropped file can be inserted inline as an image segment rather than sent as a file attachment. */
const isDroppableImage = (file: File): boolean => imageFormatOf(file.type) !== undefined && file.size <= maxImageSize;

/** Reads a pasted file as an image, or says why it cannot be sent. */
async function toPastedImage(file: File, subType?: ImageSubType): Promise<PastedImage | string> {
  if (!file.type.startsWith('image/')) return '只能插入图片';
  const format = imageFormatOf(file.type);
  if (!format) return '不支持这种图片格式';
  if (file.size > maxImageSize) return '图片不能超过 30 MB';
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return '无法读取这张图片';
  }
  const { width, height } = bitmap;
  bitmap.close();
  return { file, url: URL.createObjectURL(file), format, width, height, ...(subType ? { subType } : {}) };
}

type LocalPart =
  | { type: 'text'; text: string }
  | { type: 'mention'; uin: number | null; name: string }
  | { type: 'face'; faceId: number; summary: string }
  | { type: 'image'; image: PastedImage };

/** One editable piece of a composer draft that can be restored back into the editor. */
export type ComposerDraftPart =
  | LocalPart
  | { type: 'remote-image'; fileId?: string; src?: string; summary: string; subType?: ImageSubType };

/** Snapshot of an unsent or recently sent message kept in memory so it can be restored into the composer. */
export interface ComposerDraft {
  parts: ComposerDraftPart[];
  replyTo?: ChatMessage;
}

function draftPartText(part: ComposerDraftPart): string {
  switch (part.type) {
    case 'text':
      return part.text;
    case 'mention':
      return `@${part.name}`;
    case 'face':
      return part.summary || '[表情]';
    case 'image':
      return part.image.subType === 'sticker' ? '[动画表情]' : '[图片]';
    case 'remote-image':
      return part.summary || (part.subType === 'sticker' ? '[动画表情]' : '[图片]');
  }
}

/** One-line preview of an unsent draft for the conversation list, matching how sent messages summarize. */
export function draftSummary(draft: ComposerDraft): string {
  const text = draft.parts.map(draftPartText).join('').replace(/\s+/g, ' ').trim();
  if (text) return text;
  if (draft.replyTo) return `回复 ${draft.replyTo.sender.name || draft.replyTo.sender.uin}`;
  return '';
}

/** Converts repeatable message segments (such as a +1 message) into a restorable composer draft, or null if unsupported. */
export function draftFromSegments(segments: readonly Segment[], replyTo?: ChatMessage): ComposerDraft | null {
  const parts: ComposerDraftPart[] = [];
  const pushText = (text: string) => {
    if (!text) return;
    const last = parts.at(-1);
    if (last?.type === 'text') last.text += text;
    else parts.push({ type: 'text', text });
  };
  for (const [index, segment] of segments.entries()) {
    switch (segment.type) {
      case 'reply':
        break;
      case 'text':
        if (segments[index - 1]?.type === 'mention' && segment.text && !/^\s/.test(segment.text)) {
          pushText(` ${segment.text}`);
        } else {
          pushText(segment.text);
        }
        break;
      case 'mention':
        parts.push({
          type: 'mention',
          uin: segment.uin,
          name: segment.name.replace(/^@/, '') || (segment.uin === null ? '全体成员' : String(segment.uin)),
        });
        break;
      case 'face':
        if (segment.isLarge) return null;
        parts.push({ type: 'face', faceId: segment.faceId, summary: segment.summary });
        break;
      case 'image':
        parts.push({
          type: 'remote-image',
          fileId: segment.fileId,
          summary: segment.summary || '[图片]',
          ...(segment.subType ? { subType: segment.subType } : {}),
        });
        break;
      default:
        return null;
    }
  }
  if (parts.length === 0) return null;
  return replyTo ? { parts, replyTo } : { parts };
}

/** Applies text changes from the `beforeSend` pipeline back onto local draft parts for accurate recall re-editing. */
function syncDraftTextParts(parts: LocalPart[], content: Content): LocalPart[] {
  if (parts.length !== content.length) return parts;
  return parts.map((part, index) => {
    const outgoing = content[index];
    if (part.type === 'text' && outgoing?.type === 'text') {
      return { type: 'text' as const, text: outgoing.text };
    }
    return part;
  });
}

/**
 * The editor's text, mentions, faces, and images in order, with the outer whitespace trimmed. The images are read
 * later: reading a file is asynchronous, and the editor is cleared as soon as the message is on its way.
 */
function readContent(editor: LexicalEditor) {
  const parts: LocalPart[] = [];
  const append = (text: string) => {
    const last = parts.at(-1);
    if (last?.type === 'text') last.text += text;
    else parts.push({ type: 'text', text });
  };
  editor.getEditorState().read(() => {
    for (const [index, block] of $getRoot().getChildren().entries()) {
      if (index > 0) append('\n');
      if (!$isElementNode(block)) continue;
      for (const node of block.getChildren()) {
        if ($isImageNode(node)) {
          const image = node.getImage();
          if (image) parts.push({ type: 'image', image });
        } else if ($isMentionNode(node)) parts.push({ type: 'mention', uin: node.getUin(), name: node.getName() });
        else if ($isFaceNode(node)) {
          parts.push({ type: 'face', faceId: node.getFaceId(), summary: node.getSummary() });
        } else append(node.getTextContent());
      }
    }
  });
  const first = parts[0];
  if (first?.type === 'text') first.text = first.text.trimStart();
  const last = parts.at(-1);
  if (last?.type === 'text') last.text = last.text.trimEnd();
  return parts.filter((part) => part.type !== 'text' || part.text);
}

/** Reads the editor's unsent draft (preserving whitespace and pending images) plus any active reply; undefined when empty. */
function readDraft(editor: LexicalEditor, replyTo: ChatMessage | undefined): ComposerDraft | undefined {
  const parts: ComposerDraftPart[] = [];
  let hasVisibleContent = false;
  const append = (text: string) => {
    if (!text) return;
    if (text.trim()) hasVisibleContent = true;
    const last = parts.at(-1);
    if (last?.type === 'text') last.text += text;
    else parts.push({ type: 'text', text });
  };
  editor.getEditorState().read(() => {
    for (const [index, block] of $getRoot().getChildren().entries()) {
      if (index > 0) append('\n');
      if (!$isElementNode(block)) continue;
      for (const node of block.getChildren()) {
        if ($isImageNode(node)) {
          const image = node.getImage();
          if (image) {
            hasVisibleContent = true;
            parts.push({ type: 'image', image });
          } else {
            const pending = node.getPending();
            const src = pending?.previewUrl;
            if (pending && (pending.fileId || src)) {
              hasVisibleContent = true;
              parts.push({
                type: 'remote-image',
                ...(pending.fileId ? { fileId: pending.fileId } : {}),
                ...(src ? { src } : {}),
                summary: pending.summary ?? '[图片]',
                ...(pending.subType ? { subType: pending.subType } : {}),
              });
            }
          }
        } else if ($isMentionNode(node)) {
          hasVisibleContent = true;
          parts.push({ type: 'mention', uin: node.getUin(), name: node.getName() });
        } else if ($isFaceNode(node)) {
          hasVisibleContent = true;
          parts.push({ type: 'face', faceId: node.getFaceId(), summary: node.getSummary() });
        } else {
          append(node.getTextContent());
        }
      }
    }
  });
  if (!hasVisibleContent && !replyTo) return undefined;
  const normalized = hasVisibleContent ? parts : [];
  return replyTo ? { parts: normalized, replyTo } : { parts: normalized };
}

/** Puts the caret where something was dropped, or at the end when that is not in the text. */
function $selectAtPoint(editor: LexicalEditor, x: number, y: number) {
  const root = editor.getRootElement();
  const range = document.caretRangeFromPoint(x, y);
  const dom = window.getSelection();
  if (root && range && dom && root.contains(range.startContainer)) {
    dom.removeAllRanges();
    dom.addRange(range);
    const selection = $createRangeSelectionFromDom(dom, editor);
    if (selection) {
      $setSelection(selection);
      return;
    }
  }
  $getRoot().selectEnd();
}

/** Whether the caret is before everything, where Backspace removes the reply instead. */
function $caretAtStart(): boolean {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed() || selection.anchor.offset !== 0) return false;
  const node = selection.anchor.getNode();
  const first = $getRoot().getFirstChild();
  return node === first || ($isElementNode(first) && node === first.getFirstDescendant());
}

/** Whether the editor contains no text, line breaks, or inline media/mention/face nodes. */
function $isEditorEmpty(): boolean {
  const root = $getRoot();
  if (root.getChildrenSize() > 1) return false;
  for (const block of root.getChildren()) {
    if (!$isElementNode(block)) {
      if (block.getTextContent().length > 0) return false;
      continue;
    }
    for (const node of block.getChildren()) {
      if ($isImageNode(node) || $isMentionNode(node) || $isFaceNode(node)) return false;
      if (node.getTextContent().length > 0) return false;
    }
  }
  return true;
}

/** What the rest of the chat can do to the composer. */
export interface ComposerHandle {
  /** Puts a mention at the caret and focuses the composer; `uin` is `null` for @全体成员 and `name` is without the '@'. */
  mention: (uin: number | null, name: string) => void;
  /** Inserts a QQ bot inline command (optionally prefixed with a bot mention in group chats) and focuses the composer. */
  insertCommand: (command: string, bot?: { uin: number; name: string }) => void;
  /** Replaces the composer content with a cached sent draft and focuses it for editing. */
  restore: (draft: ComposerDraft) => void;
  /** Handles OS files dropped anywhere in the chat area: inline images insert at `at` (or end), other files prompt. */
  dropFiles: (dataTransfer: DataTransfer, at?: { x: number; y: number }) => void;
  /** Inserts an image payload dropped onto a conversation item at the end of the composer and focuses it. */
  insertDroppedImage: (image: DroppedImage) => void;
  /** Focuses the composer editor when editable and mounted. */
  focus: () => void;
}

interface Props {
  peer: Peer;
  peerName: string;
  disabled: boolean;
  /** Hides the floating composer (e.g. during message multi-select) while preserving its draft state. */
  hidden?: boolean;
  replyTo: ChatMessage | undefined;
  /** Unsent draft restored when returning to this conversation. */
  initialDraft?: ComposerDraft;
  /** Persists the current draft in memory when leaving the conversation or clears it on send. */
  onDraftChange?: (draft: ComposerDraft | undefined) => void;
  onCancelReply: () => void;
  onSend?: () => void;
  /** Records a sent message (or null when non-editable, like a super face) into the conversation's recent-sent cache. */
  onRecordSent?: (messageId: number, draft: ComposerDraft | null) => void;
  /** Called when ArrowUp is pressed in an empty composer with the Up-to-reedit Toolbox feature enabled. */
  onUpToReedit?: () => boolean;
  /** Reports the floating overlay's total height so the message list can keep its tail clear of it. */
  onHeightChange?: (height: number) => void;
  ref?: Ref<ComposerHandle>;
}

/** A keystroke that types text: a printable character or the start of an IME composition, without shortcuts. */
function isTypingKey(event: globalThis.KeyboardEvent): boolean {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return false;
  return event.key.length === 1 || event.key === 'Process' || event.isComposing;
}

/**
 * Whether a keystroke may be taken from what has focus: not while a dialog, menu or popover is open, not from anything
 * editable, and not a Space that would press a focused control.
 */
function canTakeKeystrokeFrom(active: Element | null, key: string): boolean {
  // An open dialog or popover owns the keyboard even when focus has fallen back to the page.
  if (document.querySelector('[aria-modal="true"], [role="dialog"], [role="alertdialog"], [role="menu"]')) return false;
  if (!(active instanceof HTMLElement) || active === document.body) return true;
  if (active.isContentEditable || active.closest('input, textarea, select, [contenteditable]')) return false;
  if (active.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-slot="popover"]')) {
    return false;
  }
  if (
    key === ' ' &&
    active.matches(
      'button, a[href], summary, [role="button"], [role="radio"], [role="checkbox"], [role="switch"], [role="option"], [role="tab"], [role="slider"], [tabindex]',
    )
  ) {
    return false;
  }
  return true;
}

/** Downloads one image URL (data or remote) into a File, streaming byte progress and supporting abort. */
function downloadImageFile(
  src: string,
  options: { signal: AbortSignal; onProgress: (progress: ImageLoadProgress) => void },
): Promise<File> {
  const { signal, onProgress } = options;
  if (src.startsWith('data:')) {
    return (async () => {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const match = /^data:([^;,]*);base64,([A-Za-z0-9+/=]*)$/.exec(src);
      if (!match) throw new Error('无效的图片地址');
      const binary = atob(match[2] ?? '');
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
      return new File([bytes], 'image', { type: match[1] || 'application/octet-stream' });
    })();
  }
  return new Promise<File>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    let settled = false;
    let subscription: { unsubscribe: () => void } | undefined;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      subscription?.unsubscribe();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    subscription = shellClient.media.downloadImage.subscribe(
      { src },
      {
        onData(event) {
          if (settled) return;
          if (event.type === 'progress') {
            onProgress({ received: event.received, total: event.total });
            return;
          }
          settled = true;
          signal.removeEventListener('abort', onAbort);
          subscription?.unsubscribe();
          fetch(event.src, { signal })
            .then(async (response) => {
              if (!response.ok) throw new Error('图片下载失败');
              const blob = await response.blob();
              resolve(new File([blob], 'image', { type: event.mimeType }));
            })
            .catch(reject);
        },
        onError(error) {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
        onComplete() {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          reject(new Error('图片下载失败'));
        },
      },
    );
  });
}

/** Fetches a remote image URL with abort and timeout bounds so pending placeholders never hang on `imageUrl`. */
function fetchImageUrl(fileId: string, options: { signal: AbortSignal; staleTime: number }): Promise<string> {
  const { signal, staleTime } = options;
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      cb();
    };
    const onAbort = () => finish(() => reject(new DOMException('Aborted', 'AbortError')));
    const timer = setTimeout(() => finish(() => reject(new Error('获取图片超时'))), imageUrlTimeoutMs);
    signal.addEventListener('abort', onAbort, { once: true });
    queryClient.fetchQuery({ ...core.media.imageUrl.queryOptions({ fileId }), staleTime }).then(
      (url) => finish(() => resolve(url)),
      (error) => finish(() => reject(error)),
    );
  });
}

/** Resolves a remote or cached image (by src and/or fileId) into a `PastedImage`, refreshing an expired URL once. */
async function resolveRemoteImage(
  source: { src?: string; fileId?: string; subType?: ImageSubType },
  options: { signal: AbortSignal; onProgress: (progress: ImageLoadProgress) => void },
): Promise<PastedImage | string> {
  const { signal, onProgress } = options;
  const loadFromSrc = async (src: string) =>
    toPastedImage(await downloadImageFile(src, { signal, onProgress }), source.subType);
  if (source.src) {
    try {
      return await loadFromSrc(source.src);
    } catch (error) {
      if (signal.aborted) return '';
      if (!source.fileId) return errorMessage(error);
      if (error instanceof TRPCClientError && error.data?.code === 'BAD_REQUEST') return errorMessage(error);
      // Temporary CDN URLs can expire; retry once with a fresh URL for the same fileId.
      try {
        onProgress({ received: 0, total: 0 });
        const fresh = await fetchImageUrl(source.fileId, { signal, staleTime: 0 });
        if (signal.aborted) return '';
        if (fresh === source.src) return errorMessage(error);
        return await loadFromSrc(fresh);
      } catch (retryError) {
        if (signal.aborted) return '';
        return errorMessage(retryError);
      }
    }
  }
  if (!source.fileId) return '无法读取这张图片';
  try {
    const src = await fetchImageUrl(source.fileId, { signal, staleTime: imageUrlLifetime });
    if (signal.aborted) return '';
    return await loadFromSrc(src);
  } catch (error) {
    if (signal.aborted) return '';
    return errorMessage(error);
  }
}

function Editor({
  peer,
  peerName,
  disabled,
  hidden = false,
  replyTo,
  initialDraft,
  onDraftChange,
  onCancelReply,
  onSend,
  onRecordSent,
  onUpToReedit,
  onHeightChange,
  ref,
}: Props) {
  const [editor] = useLexicalComposerContext();
  const send = useMutation(core.messages.send.mutationOptions());
  const bindings = useKeybindings();
  const slashFaceMenu = useSlashFaceMenuEnabled();
  const focusOnOpen = useFocusComposerOnOpen();
  const typeToFocus = useTypeToFocusComposer();
  const toolbar = useComposerToolbarLayout();
  const upToReedit = useUpToReeditEnabled();
  const [hasContent, setHasContent] = useState(false);
  const [hasPendingImages, setHasPendingImages] = useState(false);
  const [pasteError, setPasteError] = useState<string>();
  const [dropping, setDropping] = useState(false);
  const [pendingDropFiles, setPendingDropFiles] = useState<PendingDropFile[]>();
  const nextDropFileId = useRef(0);
  const uploadingFile = usePeerUpload(peer, 'chat');
  const containerRef = useRef<HTMLDivElement>(null);
  const onHeightChangeRef = useRef(onHeightChange);
  onHeightChangeRef.current = onHeightChange;
  const uploadingFileRef = useRef(uploadingFile);
  uploadingFileRef.current = uploadingFile;
  const unmounted = useRef(false);
  const urls = useRef(new Set<string>());
  const activeLoads = useRef(new Map<string, { nodeKey?: NodeKey; controller: AbortController }>());
  const resolvedPending = useRef(new Map<string, PastedImage>());
  const nextPendingId = useRef(0);
  const mentioning = useRef(false);
  const pickingFace = useRef(false);
  const draftRef = useRef<ComposerDraft | undefined>(initialDraft);
  const replyToRef = useRef<ChatMessage | undefined>(replyTo);
  replyToRef.current = replyTo;
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;

  /** Streams a pending placeholder node to completion, replacing it in place or cleaning it up on failure. */
  const loadPendingImage = useCallback(
    async (
      id: string,
      source: { src?: string; fileId?: string; subType?: ImageSubType },
      options?: { fallbackText?: string },
    ) => {
      const entry = activeLoads.current.get(id);
      if (!entry) return;
      const { controller } = entry;
      const result = await resolveRemoteImage(source, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (!controller.signal.aborted) setImageLoadProgress(id, progress);
        },
      });
      const latest = activeLoads.current.get(id);
      activeLoads.current.delete(id);
      clearImageLoadProgress(id);

      if (controller.signal.aborted || !latest?.nodeKey || !editor.getRootElement()?.isConnected) {
        if (typeof result !== 'string') URL.revokeObjectURL(result.url);
        return;
      }

      const { nodeKey } = latest;
      if (typeof result === 'string') {
        if (result) setPasteError(result);
        editor.update(
          () => {
            const node = $getNodeByKey(nodeKey);
            if (!$isImageNode(node)) return;
            if (options?.fallbackText) node.replace($createTextNode(options.fallbackText));
            else node.remove();
          },
          { tag: HISTORY_MERGE_TAG },
        );
        return;
      }

      urls.current.add(result.url);
      resolvedPending.current.set(id, result);
      editor.update(
        () => {
          const node = $getNodeByKey(nodeKey);
          if ($isImageNode(node)) node.setReady(result);
        },
        { tag: HISTORY_MERGE_TAG },
      );
    },
    [editor],
  );

  /** Replaces the editor content with a draft's parts, creating fresh object URLs and restarting remote image loads. */
  const populateEditor = useCallback(
    (draft: ComposerDraft, options?: { focus?: boolean; clearHistory?: boolean }) => {
      const pendingJobs: Array<{ id: string; part: Extract<ComposerDraftPart, { type: 'remote-image' }> }> = [];
      setPasteError(undefined);
      editor.update(
        () => {
          const root = $getRoot();
          root.clear();
          const paragraph = $createParagraphNode();
          const nodes: LexicalNode[] = [];
          const appendText = (text: string) => {
            const lines = text.split('\n');
            for (const [index, line] of lines.entries()) {
              if (index > 0) nodes.push($createLineBreakNode());
              if (line) nodes.push($createTextNode(line));
            }
          };
          for (const part of draft.parts) {
            if (part.type === 'text') {
              appendText(part.text);
            } else if (part.type === 'mention') {
              nodes.push($createMentionNode(part.uin, `@${part.name}`));
            } else if (part.type === 'face') {
              nodes.push($createFaceNode(part.faceId, part.summary));
            } else if (part.type === 'image') {
              const url = URL.createObjectURL(part.image.file);
              urls.current.add(url);
              nodes.push($createImageNode({ ...part.image, url }));
            } else {
              const id = `pending-${++nextPendingId.current}`;
              const entry: { nodeKey?: NodeKey; controller: AbortController } = { controller: new AbortController() };
              activeLoads.current.set(id, entry);
              const node = $createPendingImageNode({
                id,
                ...(part.src ? { previewUrl: part.src } : {}),
                ...(part.fileId ? { fileId: part.fileId } : {}),
                ...(part.subType ? { subType: part.subType } : {}),
                summary: part.summary,
              });
              entry.nodeKey = node.getKey();
              nodes.push(node);
              pendingJobs.push({ id, part });
            }
          }
          paragraph.append(...nodes);
          root.append(paragraph);
          paragraph.selectEnd();
        },
        {
          discrete: true,
          onUpdate: () => {
            if (options?.clearHistory) editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined);
            for (const { id, part } of pendingJobs) {
              void loadPendingImage(id, part, { fallbackText: part.summary });
            }
          },
        },
      );
      if (options?.focus && editor.isEditable()) editor.focus();
    },
    [editor, loadPendingImage],
  );

  /** Inserts pasted or dropped files at the caret; files that are not images say so instead. */
  const insertImages = useCallback(
    async (files: File[], subType?: ImageSubType) => {
      const results = await Promise.all(files.map((file) => toPastedImage(file, subType)));
      const images = results.filter((result) => typeof result !== 'string');
      if (unmounted.current) {
        for (const image of images) URL.revokeObjectURL(image.url);
        return;
      }
      setPasteError(results.find((result) => typeof result === 'string'));
      if (images.length === 0) return;
      for (const image of images) urls.current.add(image.url);
      editor.update(() => {
        // The selection is gone when the editor lost focus while the files were read.
        const selection = $getSelection() ?? $getRoot().selectEnd();
        selection.insertNodes(images.map($createImageNode));
      });
    },
    [editor],
  );

  /** Inserts a picture dragged out of a message right away as a loading placeholder, then streams its bytes. */
  const insertShownImage = useCallback(
    (src: string, fileId?: string, subType?: ImageSubType, at?: { x: number; y: number }) => {
      let pendingId: string | undefined;
      setPasteError(undefined);
      editor.update(
        () => {
          if (at) $selectAtPoint(editor, at.x, at.y);
          else $getRoot().selectEnd();
          const selection = $getSelection() ?? $getRoot().selectEnd();
          const id = `pending-${++nextPendingId.current}`;
          const entry: { nodeKey?: NodeKey; controller: AbortController } = { controller: new AbortController() };
          activeLoads.current.set(id, entry);
          const node = $createPendingImageNode({
            id,
            previewUrl: src,
            ...(fileId ? { fileId } : {}),
            ...(subType ? { subType } : {}),
          });
          entry.nodeKey = node.getKey();
          pendingId = id;
          selection.insertNodes([node]);
        },
        {
          onUpdate: () => {
            if (pendingId) void loadPendingImage(pendingId, { src, fileId, subType });
          },
        },
      );
      editor.focus();
    },
    [editor, loadPendingImage],
  );

  useImperativeHandle(
    ref,
    () => ({
      mention(uin, name) {
        if (disabled) return;
        editor.update(() => {
          // Where the caret was last, or at the end when the composer has not been used yet.
          const selection = $getSelection() ?? $getRoot().selectEnd();
          // Followed by a space, as one picked from the @ menu is.
          selection.insertNodes([$createMentionNode(uin, `@${name}`), $createTextNode(' ')]);
        });
        editor.focus();
      },
      insertCommand(command, bot) {
        editor.update(() => {
          const selection = $getSelection() ?? $getRoot().selectEnd();
          const nodes: LexicalNode[] = [];
          if (bot) {
            const cleanName = bot.name.replace(/^@/, '') || String(bot.uin);
            nodes.push($createMentionNode(bot.uin, `@${cleanName}`));
          }
          const text = bot && !/^\s/.test(command) ? ` ${command}` : command;
          const lines = text.split('\n');
          for (const [index, line] of lines.entries()) {
            if (index > 0) nodes.push($createLineBreakNode());
            if (line) nodes.push($createTextNode(line));
          }
          if (nodes.length > 0) selection.insertNodes(nodes);
        });
        editor.focus();
      },
      restore(draft) {
        populateEditor(draft, { focus: true });
      },
      dropFiles(dataTransfer, at) {
        if (disabled) return;
        const { files, skippedDirectories } = extractDroppedFiles(dataTransfer);
        if (skippedDirectories > 0) {
          toast.danger('不支持发送文件夹');
        }
        const imageFiles: File[] = [];
        const otherFiles: File[] = [];
        for (const file of files) {
          if (isDroppableImage(file)) imageFiles.push(file);
          else otherFiles.push(file);
        }
        const validOtherFiles = otherFiles.filter((file) => {
          if (file.size <= 0) {
            toast.danger(`${file.name} 是空文件`);
            return false;
          }
          return true;
        });
        const busy = hasPeerUpload(peer, 'chat');
        const willOpenDialog = validOtherFiles.length > 0 && !busy;
        if (imageFiles.length > 0) {
          editor.update(() => {
            if (at) $selectAtPoint(editor, at.x, at.y);
            else $getRoot().selectEnd();
          });
          if (!willOpenDialog) editor.focus();
          void insertImages(imageFiles);
        }
        if (validOtherFiles.length > 0) {
          if (busy) {
            toast('正在发送文件');
          } else {
            setPendingDropFiles(validOtherFiles.map((file) => ({ id: ++nextDropFileId.current, file })));
          }
        }
      },
      insertDroppedImage(image) {
        if (disabled) return;
        if (image.kind === 'shown-image') {
          insertShownImage(image.src, image.fileId, image.subType);
          return;
        }
        editor.update(() => {
          $getRoot().selectEnd();
        });
        editor.focus();
        void insertImages(image.files);
      },
      focus() {
        if (!disabled && editor.isEditable() && editor.getRootElement()?.isConnected) {
          editor.focus();
        }
      },
    }),
    [disabled, editor, insertImages, insertShownImage, peer, populateEditor],
  );

  useEffect(() => editor.setEditable(!disabled), [editor, disabled]);
  // Images count as content: they read as their summary.
  useEffect(
    () =>
      editor.registerUpdateListener(({ editorState }) => {
        editorState.read(() => {
          setHasContent($getRoot().getTextContent().trim().length > 0);
          let pending = false;
          for (const block of $getRoot().getChildren()) {
            if (!$isElementNode(block)) continue;
            for (const node of block.getChildren()) {
              if ($isImageNode(node) && node.isLoading()) {
                pending = true;
                break;
              }
            }
            if (pending) break;
          }
          setHasPendingImages(pending);
        });
      }),
    [editor],
  );
  // Deleting a loading placeholder cancels its download; Undo/Redo of an old placeholder never leaves a dead spinner.
  useEffect(
    () =>
      editor.registerMutationListener(ImageNode, (mutations) => {
        const toResolve: Array<[NodeKey, PastedImage]> = [];
        const toRemove: NodeKey[] = [];
        for (const [nodeKey, mutation] of mutations) {
          if (mutation === 'destroyed') {
            for (const [id, load] of activeLoads.current) {
              if (load.nodeKey !== nodeKey) continue;
              activeLoads.current.delete(id);
              load.controller.abort();
              clearImageLoadProgress(id);
              break;
            }
          } else if (mutation === 'created') {
            editor.getEditorState().read(() => {
              const node = $getNodeByKey(nodeKey);
              if (!$isImageNode(node)) return;
              const pending = node.getPending();
              if (!pending || activeLoads.current.has(pending.id)) return;
              const resolved = resolvedPending.current.get(pending.id);
              if (resolved) toResolve.push([nodeKey, resolved]);
              else toRemove.push(nodeKey);
            });
          }
        }
        if (toResolve.length > 0 || toRemove.length > 0) {
          editor.update(
            () => {
              for (const [nodeKey, image] of toResolve) {
                const node = $getNodeByKey(nodeKey);
                if ($isImageNode(node)) node.setReady(image);
              }
              for (const nodeKey of toRemove) {
                $getNodeByKey(nodeKey)?.remove();
              }
            },
            { tag: HISTORY_MERGE_TAG },
          );
        }
      }),
    [editor],
  );
  // Clear the "still loading" send hint as soon as every pending image finishes or is removed.
  useEffect(() => {
    if (!hasPendingImages) {
      setPasteError((current) => (current === pendingSendMessage ? undefined : current));
    }
  }, [hasPendingImages]);
  // Restore any saved draft on mount, and snapshot the latest draft when leaving this conversation.
  useEffect(() => {
    const draftToRestore = draftRef.current;
    if (draftToRestore && draftToRestore.parts.length > 0) {
      populateEditor(draftToRestore, { clearHistory: true });
    }
    return () => {
      const current = readDraft(editor, replyToRef.current);
      draftRef.current = current;
      onDraftChangeRef.current?.(current);
    };
  }, [editor, populateEditor]);
  // Sent images stay readable for re-edit as long as this conversation stays open.
  useEffect(() => {
    const created = urls.current;
    const loads = activeLoads.current;
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      for (const [id, load] of loads) {
        load.controller.abort();
        clearImageLoadProgress(id);
      }
      loads.clear();
      for (const url of created) URL.revokeObjectURL(url);
      created.clear();
    };
  }, []);
  // Opening a conversation goes straight on to typing in it. Read once on mount: each conversation mounts its own.
  const focusOnOpenRef = useRef(focusOnOpen);
  useEffect(() => {
    if (focusOnOpenRef.current && editor.isEditable()) editor.focus(undefined, { defaultSelection: 'rootEnd' });
  }, [editor]);
  // Typing while nothing editable has focus sends the keystroke into the composer.
  useEffect(() => {
    if (!typeToFocus || hidden) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const root = editor.getRootElement();
      if (!root?.isConnected || !editor.isEditable() || !isTypingKey(event)) return;
      if (!canTakeKeystrokeFrom(document.activeElement, event.key)) return;
      // Focus synchronously with the caret at the end, so this very keystroke (or IME composition) lands in the editor.
      root.focus({ preventScroll: true });
      const range = document.createRange();
      range.selectNodeContents(root);
      range.collapse(false);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editor, hidden, typeToFocus]);
  // Measure the floating composer overlay via ResizeObserver (without a synchronous mount-time reflow) so the message
  // list beneath it stays clear when the window resizes or the upload banner appears.
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    let last = -1;
    const observer = new ResizeObserver((entries) => {
      const entry = entries.at(-1);
      const raw = entry?.borderBoxSize?.[0]?.blockSize ?? element.getBoundingClientRect().height;
      const next = Math.ceil(raw);
      if (next <= 0 || next === last) return;
      last = next;
      if (uploadingFileRef.current === undefined) lastMeasuredComposerHeight = next;
      onHeightChangeRef.current?.(next);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Choosing a message to reply to goes straight on to typing the reply.
  useEffect(() => {
    if (replyTo) editor.focus();
  }, [editor, replyTo]);

  // Return focus to the composer when an upload batch completes while this conversation is active.
  const wasUploadingRef = useRef(false);
  useEffect(() => {
    const active = uploadingFile !== undefined;
    if (wasUploadingRef.current && !active) {
      requestAnimationFrame(() => {
        const activeElement = document.activeElement;
        const focusSafe =
          activeElement === null || activeElement === document.body || containerRef.current?.contains(activeElement);
        if (focusSafe && editor.isEditable() && editor.getRootElement()?.isConnected) editor.focus();
      });
    }
    wasUploadingRef.current = active;
  }, [editor, uploadingFile]);

  const submit = async () => {
    if (disabled || !hasContent) return;
    if (hasPendingImages || activeLoads.current.size > 0) {
      setPasteError(pendingSendMessage);
      return;
    }
    const parts = readContent(editor);
    const quoted = replyTo;
    const reply = quoted?.seq;
    // Undo does not bring a sent message back.
    editor.update(() => $getRoot().clear().append($createParagraphNode()), {
      discrete: true,
      onUpdate: () => editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined),
    });
    replyToRef.current = undefined;
    onCancelReply();
    onDraftChangeRef.current?.(undefined);
    setPasteError(undefined);
    const rawContent: Content = await Promise.all(
      parts.map(async (part) => {
        if (part.type === 'face') return { type: 'face' as const, faceId: part.faceId };
        if (part.type !== 'image') return part;
        const { image } = part;
        const data = new Uint8Array(await image.file.arrayBuffer());
        return {
          type: 'image' as const,
          data,
          format: image.format,
          width: image.width,
          height: image.height,
          ...(image.subType ? { subType: image.subType } : {}),
        };
      }),
    );
    const pipeline = await runBeforeSend({ peer, source: 'composer', content: rawContent, reply });
    if (pipeline.cancelled) {
      if (pipeline.reason) toast.danger(pipeline.reason);
      return;
    }
    const content = pipeline.content;
    const syncedParts = syncDraftTextParts(parts, content);
    const draft: ComposerDraft = quoted ? { parts: syncedParts, replyTo: quoted } : { parts: syncedParts };
    send.mutate(
      { peer, content, reply },
      {
        onSuccess: (message) => onRecordSent?.(message.id, draft),
      },
    );
    onSend?.();
  };

  /** Inserts a picked system face at the caret, returning focus to the editor unless kept open for multi-pick. */
  const insertFace = ({ faceId, summary }: PickedFace, { keepOpen }: { keepOpen: boolean }) => {
    editor.update(() => {
      const selection = $getSelection() ?? $getRoot().selectEnd();
      selection.insertNodes([$createFaceNode(faceId, summary)]);
    });
    // Wait for the popover's focus restoration to settle before moving focus back to the editor.
    if (!keepOpen) {
      requestAnimationFrame(() => {
        if (editor.getRootElement()?.isConnected) editor.focus();
      });
    }
  };

  /** Sends a Lottie super face right away without touching any draft text in the editor. */
  const sendSuperFace = (faceId: number) => {
    if (disabled) return;
    const reply = replyTo?.seq;
    onCancelReply();
    setPasteError(undefined);
    send.mutate(
      { peer, content: [{ type: 'face', faceId, isLarge: true }], reply },
      {
        // Super faces cannot be edited in the composer, but still count toward the 10-message window.
        onSuccess: (message) => onRecordSent?.(message.id, null),
      },
    );
    onSend?.();
    requestAnimationFrame(() => {
      if (editor.getRootElement()?.isConnected) editor.focus();
    });
  };

  /** Sends a market face right away without touching any draft text in the editor. */
  const sendMarketFace = (face: MarketFace) => {
    if (disabled) return;
    if (!face.key) {
      setPasteError('该表情暂时无法发送');
      return;
    }
    const reply = replyTo?.seq;
    onCancelReply();
    setPasteError(undefined);
    send.mutate(
      {
        peer,
        content: [
          {
            type: 'market-face',
            emojiId: face.emojiId,
            emojiPackageId: face.emojiPackageId,
            key: face.key,
            summary: marketFaceSummary(face),
          },
        ],
        reply,
      },
      {
        // Market faces cannot be edited in the composer, but still count toward the 10-message window.
        onSuccess: (message) => onRecordSent?.(message.id, null),
      },
    );
    onSend?.();
    requestAnimationFrame(() => {
      if (editor.getRootElement()?.isConnected) editor.focus();
    });
  };

  /** Sends a favorited custom face right away as a sticker image (`subType = 1`). */
  const sendCustomFace = async ({ url, asset: preloaded }: PickedCustomFace) => {
    if (disabled) return;
    const quoted = replyTo;
    const reply = quoted?.seq;
    setPasteError(undefined);
    requestAnimationFrame(() => {
      if (editor.getRootElement()?.isConnected) editor.focus();
    });
    try {
      const accountId =
        queryClient.getQueryData(shell.accounts.state.queryKey())?.activeId ??
        (await queryClient.fetchQuery(shell.accounts.state.queryOptions())).activeId;
      if (!accountId) throw new Error('尚未选择账号');
      let asset = preloaded ?? (await queryClient.fetchQuery(shell.media.customFace.queryOptions({ accountId, url })));
      let response = await fetch(asset.src);
      if (!response.ok) {
        asset = await shellClient.media.reloadCustomFace.mutate({ accountId, url });
        queryClient.setQueryData(shell.media.customFace.queryKey({ accountId, url }), asset);
        response = await fetch(`${asset.src}?r=${Date.now()}`);
      }
      if (!response.ok) throw new Error('无法读取表情包缓存');
      const blob = await response.blob();
      if (blob.size > maxImageSize) {
        setPasteError('图片不能超过 30 MB');
        return;
      }
      const bitmap = await createImageBitmap(blob);
      const { width, height } = bitmap;
      bitmap.close();
      const data = new Uint8Array(await blob.arrayBuffer());
      const image: PastedImage | undefined = unmounted.current
        ? undefined
        : {
            file: blob,
            url: URL.createObjectURL(blob),
            format: asset.format,
            width,
            height,
            subType: 'sticker',
          };
      if (image) urls.current.add(image.url);
      const draft: ComposerDraft | null = image
        ? { parts: [{ type: 'image', image }], ...(quoted ? { replyTo: quoted } : {}) }
        : null;
      const rawContent: Content = [
        {
          type: 'image',
          data,
          format: asset.format,
          width,
          height,
          subType: 'sticker',
        },
      ];
      const pipeline = await runBeforeSend({ peer, source: 'custom-face', content: rawContent, reply });
      if (pipeline.cancelled) {
        if (pipeline.reason) toast.danger(pipeline.reason);
        return;
      }
      onCancelReply();
      send.mutate(
        {
          peer,
          content: pipeline.content,
          reply,
        },
        {
          onSuccess: (message) => onRecordSent?.(message.id, draft),
        },
      );
      onSend?.();
    } catch (error) {
      setPasteError(errorMessage(error));
    }
  };

  /** Sequentially uploads a batch of files in the shared upload store so progress survives conversation switches. */
  const runFileUploads = async (items: readonly UploadBatchItem[], initialPhase: UploadProgress['phase']) => {
    const result = await startUploadBatch({
      peer: { scene: peer.scene, uin: peer.uin },
      scope: 'chat',
      initialPhase,
      items,
      onFileSuccess: () => {
        if (!unmounted.current) onSend?.();
      },
      onFileError: (fileName, error) => {
        toast.danger(`${fileName} 上传失败：${errorMessage(error)}`);
      },
    });
    if (!result.started || result.aborted) return;
    if (result.succeeded === 1) {
      toast(`已发送 ${result.lastSuccessName}`);
    } else if (result.succeeded > 1) {
      toast(`已发送 ${result.succeeded} 个文件`);
    }
  };

  /** Picks one or more local files via the main process and streams them to the account process without exposing paths. */
  const pickAndUploadFiles = async () => {
    if (disabled || hasPeerUpload(peer, 'chat')) return;
    let picked: Awaited<ReturnType<typeof shellClient.uploads.pickFiles.mutate>>;
    try {
      picked = await shellClient.uploads.pickFiles.mutate({ title: '选择要发送的文件' });
    } catch (error) {
      toast.danger(errorMessage(error));
      return;
    }
    if (picked.length === 0) return;

    const skippedTokens: string[] = [];
    const valid = picked.filter((file) => {
      if (file.size <= 0) {
        skippedTokens.push(file.token);
        toast.danger(`${file.name} 是空文件`);
        return false;
      }
      return true;
    });
    if (skippedTokens.length > 0) {
      void shellClient.uploads.release.mutate({ tokens: skippedTokens }).catch(() => undefined);
    }
    if (valid.length === 0) return;

    const targetPeer = { scene: peer.scene, uin: peer.uin };
    await runFileUploads(
      valid.map((file) => ({
        name: file.name,
        size: file.size,
        upload: (onProgress, signal) =>
          uploadPickedFile({ peer: targetPeer, token: file.token, fileName: file.name }, onProgress, signal),
        onSkip: () => {
          void shellClient.uploads.release.mutate({ tokens: [file.token] }).catch(() => undefined);
        },
      })),
      'uploading',
    );
  };

  const confirmSendDroppedFiles = (files: File[]) => {
    setPendingDropFiles(undefined);
    if (disabled || hasPeerUpload(peer, 'chat') || files.length === 0) return;
    const targetPeer = { scene: peer.scene, uin: peer.uin };
    void runFileUploads(
      files.map((file) => ({
        name: file.name,
        size: file.size,
        upload: (onProgress, signal) => uploadDroppedFile({ peer: targetPeer, file }, onProgress, signal),
      })),
      'staging',
    );
  };

  const cancelSendDroppedFiles = () => {
    setPendingDropFiles(undefined);
    requestAnimationFrame(() => {
      if (editor.getRootElement()?.isConnected) editor.focus();
    });
  };

  const removePendingDropFile = (id: number) => {
    setPendingDropFiles((current) => {
      if (!current) return undefined;
      const next = current.filter((item) => item.id !== id);
      return next.length > 0 ? next : undefined;
    });
  };

  /** Inserts structured clipboard parts right away; inline images appear as loading placeholders and resolve in place. */
  const insertClipboardParts = (parts: ClipboardPart[]) => {
    const currentPeer = peerKey(peer);
    const pendingJobs: Array<{ id: string; part: Extract<ClipboardPart, { type: 'image' }> }> = [];
    // A picture copied out of a composer is named by an object URL, and only the last copy's files are kept.
    const expired = parts.some(
      (part) => part.type === 'image' && part.src?.startsWith('blob:') && !copiedImages.has(part.src),
    );
    setPasteError(expired ? '图片已失效' : undefined);

    // `PASTE_COMMAND` already runs inside a Lexical update, so nested `editor.update` callbacks are queued; kick off
    // downloads in `onUpdate` once the placeholder nodes and their keys have actually been created and committed.
    editor.update(
      () => {
        const selection = $getSelection() ?? $getRoot().selectEnd();
        const nodes: LexicalNode[] = [];
        const appendText = (text: string) => {
          const lines = text.split('\n');
          for (const [index, line] of lines.entries()) {
            if (index > 0) nodes.push($createLineBreakNode());
            if (line) nodes.push($createTextNode(line));
          }
        };
        for (const part of parts) {
          if (part.type === 'face') {
            nodes.push($createFaceNode(part.faceId, part.summary));
          } else if (part.type === 'mention') {
            if (part.peer && part.peer === currentPeer) {
              nodes.push($createMentionNode(part.uin, part.name));
            } else {
              appendText(part.name);
            }
          } else if (part.type === 'image' && part.src?.startsWith('blob:')) {
            const copied = copiedImages.get(part.src);
            if (copied) {
              // This composer revokes the URLs it made, so the picture gets one of its own.
              const url = URL.createObjectURL(copied.file);
              urls.current.add(url);
              nodes.push($createImageNode({ ...copied, url }));
            } else {
              appendText(part.summary);
            }
          } else if (part.type === 'image') {
            const id = `pending-${++nextPendingId.current}`;
            const entry: { nodeKey?: NodeKey; controller: AbortController } = { controller: new AbortController() };
            activeLoads.current.set(id, entry);
            const node = $createPendingImageNode({
              id,
              ...(part.src ? { previewUrl: part.src } : {}),
              ...(part.fileId ? { fileId: part.fileId } : {}),
              ...(part.subType ? { subType: part.subType } : {}),
              summary: part.summary,
            });
            entry.nodeKey = node.getKey();
            nodes.push(node);
            pendingJobs.push({ id, part });
          } else {
            appendText(part.text);
          }
        }
        if (nodes.length > 0) selection.insertNodes(nodes);
      },
      {
        tag: PASTE_TAG,
        onUpdate: () => {
          for (const { id, part } of pendingJobs) {
            void loadPendingImage(id, part, { fallbackText: part.summary });
          }
        },
      },
    );
  };

  // The composer's own actions, on the keys the settings give them. An open typeahead list keeps Enter, Esc and the
  // arrows for itself, and Enter while an IME is composing picks a candidate.
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.isComposing || event.key === 'Process' || mentioning.current || pickingFace.current) return false;
    const chord = chordOf(event);
    if (!chord) return false;
    if (bindings['composer.send'].includes(chord)) {
      event.preventDefault();
      void submit();
      return true;
    }
    // Only a bare or shifted Enter breaks the line natively, so any other key has to do it explicitly.
    if (bindings['composer.newline'].includes(chord)) {
      event.preventDefault();
      return editor.dispatchCommand(INSERT_LINE_BREAK_COMMAND, false);
    }
    if (replyTo && bindings['composer.cancelReply'].includes(chord)) {
      event.preventDefault();
      onCancelReply();
      return true;
    }
    if (bindings['composer.reedit'].includes(chord)) {
      if (!upToReedit || !onUpToReedit || disabled || event.repeat) return false;
      if (replyTo || activeLoads.current.size > 0 || !$isEditorEmpty()) return false;
      if (!onUpToReedit()) return false;
      event.preventDefault();
      return true;
    }
    return false;
  });
  const onBackspace = useEffectEvent((event: KeyboardEvent) => {
    // The reply sits before the text, so Backspace at the very start deletes it like a character.
    if (!replyTo || !$caretAtStart()) return false;
    event.preventDefault();
    onCancelReply();
    return true;
  });
  const onPaste = useEffectEvent((event: ClipboardEvent | InputEvent | KeyboardEvent) => {
    if (!(event instanceof ClipboardEvent) || !event.clipboardData) return false;
    // Restore inline faces, mentions, and images when pasting messages copied from bubbles or the composer itself.
    const html = event.clipboardData.getData('text/html');
    const pastedParts = html ? parseClipboardHtml(html) : null;
    if (pastedParts) {
      event.preventDefault();
      insertClipboardParts(pastedParts);
      return true;
    }
    // Office apps put a picture of what was copied next to the text; the text is what was meant.
    if (event.clipboardData.getData('text/plain')) return false;
    const files = [...event.clipboardData.files].filter((file) => file.type.startsWith('image/'));
    if (files.length === 0) return false;
    event.preventDefault();
    void insertImages(files);
    return true;
  });
  useEffect(() => {
    const unregister = [
      editor.registerCommand(KEY_DOWN_COMMAND, (event) => onKeyDown(event), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(KEY_BACKSPACE_COMMAND, (event) => onBackspace(event), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(PASTE_COMMAND, (event) => onPaste(event), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(COPY_COMMAND, $rememberCopiedImages, COMMAND_PRIORITY_HIGH),
      editor.registerCommand(CUT_COMMAND, $rememberCopiedImages, COMMAND_PRIORITY_HIGH),
    ];
    return () => {
      for (const done of unregister) done();
    };
  }, [editor]);

  const error = pasteError ?? (send.error ? errorMessage(send.error) : undefined);
  const [sendKey] = bindings['composer.send'];
  const [newlineKey] = bindings['composer.newline'];
  const keyHints = [
    ...(sendKey ? [`${chordLabel(sendKey, isMac)} 发送`] : []),
    ...(newlineKey ? [`${chordLabel(newlineKey, isMac)} 换行`] : []),
  ];
  const placeholder = disabled ? '离线中' : keyHints.length > 0 ? keyHints.join('，') : '输入消息';
  const hasRightTools = toolbar.right.length > 0;
  const hasToolbar = toolbar.left.length > 0 || hasRightTools || toolbar.showSend;
  const renderToolButton = (button: ComposerToolButton, side: ComposerToolbarSide) => {
    const placement = side === 'left' ? 'top start' : 'top end';
    switch (button) {
      case 'file':
        return (
          <Button
            key="file"
            variant="ghost"
            size="sm"
            isIconOnly
            isDisabled={disabled || uploadingFile !== undefined}
            isPending={uploadingFile !== undefined}
            aria-label="发送文件"
            onPress={() => void pickAndUploadFiles()}
            className="size-8 rounded-full text-muted hover:text-foreground"
          >
            {uploadingFile ? (
              <Spinner size="sm" color="current" className="size-3.5" />
            ) : (
              <Paperclip className="size-4" aria-hidden="true" />
            )}
          </Button>
        );
      case 'face':
        return <FacePicker key="face" disabled={disabled} placement={placement} onSelect={insertFace} />;
      case 'superFace':
        return <SuperFacePicker key="superFace" disabled={disabled} placement={placement} onSelect={sendSuperFace} />;
      case 'customFace':
        return (
          <CustomFacePicker
            key="customFace"
            disabled={disabled}
            placement={placement}
            onSelectCustom={(picked) => void sendCustomFace(picked)}
            onSelectMarket={sendMarketFace}
          />
        );
    }
  };
  const focusEditor = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && editor.isEditable()) {
      event.preventDefault();
      editor.focus();
    }
  };
  const lastReplyRef = useRef<ChatMessage | undefined>(undefined);
  if (replyTo) lastReplyRef.current = replyTo;
  const shownReply = replyTo ?? lastReplyRef.current;

  const lastUploadRef = useRef<typeof uploadingFile>(undefined);
  if (uploadingFile) lastUploadRef.current = uploadingFile;
  const shownUpload = uploadingFile ?? lastUploadRef.current;

  // A floating card anchored over the message list that grows with the text up to a cap, with the tools along its bottom
  // edge. Outer margins stay transparent to pointer events so
  // the message list remains interactive behind them.
  return (
    <div
      ref={containerRef}
      inert={hidden}
      data-hidden={hidden}
      className="dock-bar pointer-events-none absolute inset-x-0 bottom-0 z-10 px-4 pb-3.5"
    >
      <div inert={!uploadingFile} data-open={Boolean(uploadingFile)} className="collapsible-row pointer-events-auto">
        <div className="collapsible-row__inner">
          {shownUpload && (
            <div className="mb-2 overflow-hidden rounded-2xl border border-separator bg-surface shadow-overlay">
              <UploadProgressBanner
                verb="正在发送"
                fileName={shownUpload.fileName}
                index={shownUpload.index}
                totalFiles={shownUpload.total}
                progress={shownUpload.progress}
                className="border-b-0"
              />
            </div>
          )}
        </div>
      </div>
      {/* Pictures dragged out of a message bubble can be dropped anywhere on the floating bar. */}
      <div
        onDragOver={(event) => {
          if (!carriesDraggedImage(event.dataTransfer)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
          if (!disabled) setDropping(true);
        }}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
            setDropping(false);
        }}
        onDrop={(event) => {
          if (!carriesDraggedImage(event.dataTransfer)) return;
          event.preventDefault();
          setDropping(false);
          if (disabled) return;
          const dragged = readDraggedImage(event.dataTransfer);
          if (!dragged) return;
          insertShownImage(dragged.src, dragged.fileId, dragged.subType, { x: event.clientX, y: event.clientY });
        }}
        className="pointer-events-auto relative"
      >
        <div
          className={`flex flex-col overflow-hidden rounded-2xl border bg-surface text-surface-foreground shadow-overlay transition-[border-color,box-shadow] duration-150 ${
            dropping && !disabled ? 'border-accent ring-2 ring-accent' : 'border-separator focus-within:border-border'
          }`}
        >
          <div inert={!replyTo} data-open={Boolean(replyTo)} className="collapsible-row">
            <div className="collapsible-row__inner">
              {shownReply && <ReplyBar key={shownReply.id} message={shownReply} onCancel={onCancelReply} />}
            </div>
          </div>
          {/* Keep the minimum height on the editor+toolbar body so toggling the reply bar expands upward without shifting the input. */}
          <div className="flex min-h-[calc(clamp(4.5rem,11.25vh,8rem)-2px)] flex-col">
            {/* The text spans the full width and fills the height above the tools, so a click anywhere there lands in it. */}
            <div className="flex max-h-[min(40vh,16rem)] min-h-0 flex-1 flex-col overflow-y-auto">
              <div className="relative flex flex-1 flex-col motion-safe:animate-fade-in">
                <ContentEditable
                  aria-label="消息"
                  aria-placeholder={placeholder}
                  {...{ [clipboardPeerAttr]: peerKey(peer) }}
                  placeholder={
                    <p className="pointer-events-none absolute inset-x-4 top-2.5 truncate text-muted text-sm leading-5.5">
                      {placeholder}
                    </p>
                  }
                  className={`selectable flex-1 whitespace-pre-wrap wrap-anywhere px-4 pt-2.5 pb-1 text-sm leading-5.5 outline-none ${
                    disabled ? 'cursor-not-allowed' : ''
                  }`}
                />
              </div>
            </div>
            {error && <p className="shrink-0 px-4 pb-1 text-danger text-xs">{error}</p>}
            {hasToolbar && (
              <div onMouseDown={focusEditor} className="flex shrink-0 items-center justify-between gap-2 px-2 pb-2">
                <div className="flex items-center gap-0.5">
                  {toolbar.left.map((button) => renderToolButton(button, 'left'))}
                </div>
                <div className="flex items-center gap-0.5">
                  {toolbar.right.map((button) => renderToolButton(button, 'right'))}
                  {toolbar.showSend && (
                    <Button
                      variant="primary"
                      size="sm"
                      isIconOnly
                      isDisabled={disabled || !hasContent}
                      isPending={hasPendingImages}
                      aria-label={hasPendingImages ? pendingSendMessage : '发送'}
                      onPress={() => {
                        void submit();
                        requestAnimationFrame(() => {
                          if (editor.getRootElement()?.isConnected) editor.focus();
                        });
                      }}
                      className={`${hasRightTools ? 'ml-1 ' : ''}size-8 rounded-full transition-[opacity,scale,background-color] duration-220 ease-spring data-[disabled=true]:scale-85`}
                    >
                      {hasPendingImages ? (
                        <Spinner size="sm" color="current" className="size-3.5" />
                      ) : (
                        <ArrowUp className="size-4" strokeWidth={2.25} aria-hidden="true" />
                      )}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
        {peer.scene === 'group' && <MentionMenu group={peer.uin} active={mentioning} />}
        {slashFaceMenu && <FaceMenu active={pickingFace} />}
      </div>
      <SendFilesDialog
        peer={peer}
        peerName={peerName}
        files={pendingDropFiles}
        disabled={disabled}
        onRemove={removePendingDropFile}
        onCancel={cancelSendDroppedFiles}
        onConfirm={confirmSendDroppedFiles}
      />
    </div>
  );
}

/** Plain text, which takes mentions, faces, and images among it, and undo. */
const composerExtension = defineExtension({
  name: '@cecilia/composer',
  namespace: 'composer',
  nodes: [ImageNode],
  dependencies: [PlainTextExtension, HistoryExtension, MentionExtension, FaceExtension],
  onError: (error) => {
    throw error;
  },
});

/** Text with mentions, faces, and images among it: sends per the send shortcut preference, Backspace at the start or Esc drops the reply. */
export default function Composer(props: Props) {
  // The editor is placed by `Editor`, below the reply, rather than first in the composer.
  return (
    <LexicalExtensionComposer extension={composerExtension} contentEditable={null}>
      <Editor {...props} />
    </LexicalExtensionComposer>
  );
}
