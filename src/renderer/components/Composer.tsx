import { chordLabel, chordOf } from '@acidify/cecilia-core/model/keybinding';
import type { ChatMessage } from '@acidify/cecilia-core/model/message';
import { type Peer, peerKey } from '@acidify/cecilia-core/model/peer';
import {
  type ImageSubType,
  isDatalineSupportedFaceId,
  maxImageSize,
  type Segment,
} from '@acidify/cecilia-core/model/segment';
import { Button, Dropdown, Separator, Spinner, toast } from '@heroui/react';
import { HistoryExtension } from '@lexical/history';
import { PlainTextExtension } from '@lexical/plain-text';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { ContentEditable } from '@lexical/react/LexicalContentEditable';
import { LexicalExtensionComposer } from '@lexical/react/LexicalExtensionComposer';
import { useMutation, useQuery } from '@tanstack/react-query';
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
  $isLineBreakNode,
  $isRangeSelection,
  $isTextNode,
  $nodesOfType,
  $setSelection,
  type BaseSelection,
  CLEAR_HISTORY_COMMAND,
  COMMAND_PRIORITY_HIGH,
  COMMAND_PRIORITY_LOW,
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
import {
  ArrowUp,
  ClipboardPaste,
  Copy,
  MicOff,
  MonitorSmartphone,
  Quote,
  RefreshCw,
  Scissors,
  UserX,
  X,
} from 'lucide-react';
import {
  type MouseEvent,
  type Ref,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { ExtensionErrorBoundary } from '@/components/ExtensionErrorBoundary';
import { ExtensionSlot } from '@/components/ExtensionSlot';
import ExtensionTriggerMenu from '@/components/ExtensionTriggerMenu';
import { $createFaceNode, $isFaceNode, FaceExtension } from '@/components/FaceNode';
import { InlineSummary } from '@/components/FaceView';
import { $createImageNode, $isImageNode, ImageNode, imagesOf, readComposerGalleryItems } from '@/components/ImageNode';
import { type GalleryItem, ImageViewerProvider } from '@/components/ImageViewer';
import MentionMenu from '@/components/MentionMenu';
import { $createMentionNode, $isMentionNode, MentionExtension } from '@/components/MentionNode';
import SendFilesDialog, { type PendingDropFile } from '@/components/SendFilesDialog';
import SendVideoDialog, { type ConfirmedVideoItem, type PendingDropVideo } from '@/components/SendVideoDialog';
import { UploadProgressBanner } from '@/components/UploadProgressBanner';
import { type ClipboardPart, clipboardPeerAttr, copyParts, parseClipboardHtml } from '@/lib/clipboard';
import type { ComposerImages, ImageLoadProgress, PastedImage } from '@/lib/composer-images';
import { getActiveChatSession } from '@/lib/extensions/chat-session';
import { setActiveComposerController, setActiveComposerDraft } from '@/lib/extensions/composer-controller';
import {
  hasComposerDropHandlers,
  hasComposerPasteHandlers,
  runAfterSend,
  runBeforeSend,
  runComposerDrop,
  runComposerKeyDown,
  runComposerPaste,
  useComposerToolbarButtons,
  useDisplayTextTransform,
  useMenuItems,
} from '@/lib/extensions/registry';
import type { ComposerDraftSnapshot, ComposerInlineItem, ComposerSendOptions } from '@/lib/extensions/types';
import { chatImageOptions, imageUrlLifetime, markChatImageRefresh } from '@/lib/image-cache';
import {
  carriesDraggedImage,
  type DroppedPayload,
  imageFormatOf,
  readDraggedImage,
  type SortedFiles,
  sortFiles,
} from '@/lib/image-drop';
import { useKeybindings } from '@/lib/keybindings';
import { displayMemberName, useGroupFriendRemarks } from '@/lib/members';
import {
  type ComposerToolButton,
  type ComposerToolbarSide,
  isMac,
  resolveComposerToolbarLayout,
  useComposerToolbarLayout,
  useFocusComposerOnOpen,
  useTypeToFocusComposer,
  useUpToReeditEnabled,
} from '@/lib/preferences';
import { type CoreInputs, core, errorMessage, queryClient, shellClient } from '@/lib/rpc';
import {
  hasPeerUpload,
  startUploadBatch,
  type UploadBatchItem,
  type UploadProgress,
  uploadDroppedFile,
  uploadDroppedVideo,
  usePeerUpload,
  VideoDeliveryError,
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
function $rememberCopiedImages(store: ComposerImages): boolean {
  const selection = $getSelection();
  // No other selection puts anything on the clipboard.
  if (!$isRangeSelection(selection) || selection.isCollapsed()) return false;
  const copied = new Map<string, PastedImage>();
  for (const node of selection.getNodes()) {
    const image = $isImageNode(node) ? store.get(node.getId()) : undefined;
    if (image?.status === 'ready') copied.set(image.url, image.image);
  }
  copiedImages = copied;
  return false;
}

/**
 * Extracts selected composer parts when the selection contains at least one inline image so copy/cut can stage the
 * image files via the main-process clipboard pipeline instead of Lexical's text-only `<span>[图片]</span>` HTML.
 */
function $extractSelectedClipboardParts(store: ComposerImages, peer: string): ClipboardPart[] | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || selection.isCollapsed()) return null;
  const nodes = selection.getNodes();
  if (!nodes.some((node) => $isImageNode(node))) return null;

  const isBackward = selection.isBackward();
  const startPoint = isBackward ? selection.focus : selection.anchor;
  const endPoint = isBackward ? selection.anchor : selection.focus;
  const parts: ClipboardPart[] = [];
  const appendText = (text: string) => {
    if (!text) return;
    const last = parts.at(-1);
    if (last?.type === 'text') last.text += text;
    else parts.push({ type: 'text', text });
  };

  let lastBlockKey: NodeKey | undefined;
  for (const node of nodes) {
    if ($isElementNode(node)) continue;
    const blockKey = node.getTopLevelElement()?.getKey();
    if (lastBlockKey !== undefined && blockKey !== lastBlockKey) appendText('\n');
    lastBlockKey = blockKey;

    if ($isImageNode(node)) {
      const image = store.get(node.getId());
      if (image?.status === 'ready') {
        const subType = image.image.subType;
        parts.push({
          type: 'image',
          src: image.url,
          file: image.image.file,
          summary: subType === 'sticker' ? '[动画表情]' : '[图片]',
          ...(subType ? { subType } : {}),
        });
      } else if (image) {
        const { pending } = image;
        const summary = pending.summary ?? (pending.subType === 'sticker' ? '[动画表情]' : '[图片]');
        if (pending.fileId || pending.previewUrl) {
          parts.push({
            type: 'image',
            ...(pending.fileId ? { fileId: pending.fileId } : {}),
            ...(pending.previewUrl ? { src: pending.previewUrl } : {}),
            summary,
            ...(pending.subType ? { subType: pending.subType } : {}),
          });
        } else {
          appendText(summary);
        }
      }
    } else if ($isFaceNode(node)) {
      parts.push({ type: 'face', faceId: node.getFaceId(), summary: node.getSummary() });
    } else if ($isMentionNode(node)) {
      parts.push({ type: 'mention', uin: node.getUin(), name: node.getTextContent(), peer });
    } else if ($isLineBreakNode(node)) {
      appendText('\n');
    } else if ($isTextNode(node)) {
      const text = node.getTextContent();
      const start = startPoint.type === 'text' && node.getKey() === startPoint.key ? startPoint.offset : 0;
      const end = endPoint.type === 'text' && node.getKey() === endPoint.key ? endPoint.offset : text.length;
      appendText(text.slice(start, end));
    } else {
      appendText(node.getTextContent());
    }
  }
  return parts.length > 0 ? parts : null;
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
  const isGroup = message.peer.scene === 'group';
  const members = useQuery({
    ...core.contacts.members.queryOptions({ group: isGroup ? message.peer.uin : 0 }),
    enabled: isGroup,
  });
  const friendRemarks = useGroupFriendRemarks(isGroup);
  const senderMember =
    isGroup && message.sender.uin > 0 ? members.data?.find((member) => member.uin === message.sender.uin) : undefined;
  const senderName = senderMember
    ? displayMemberName(senderMember, friendRemarks)
    : message.sender.name || message.sender.uin;
  return (
    <div className="mx-2 mt-2 flex shrink-0 items-center gap-2 rounded-xl bg-default py-1.5 pr-1.5 pl-3 text-xs motion-safe:animate-bar-enter">
      <Quote className="size-3.5 shrink-0 text-muted" aria-label="引用" />
      <p className="min-w-0 flex-1 truncate">
        <span className="font-item">{senderName}</span>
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

/** Ensures a pasted/dropped file sent as an attachment has a non-empty display name (e.g. unnamed clipboard images). */
function ensureNamedFile(file: File) {
  if (file.name.trim()) return file;
  const format = imageFormatOf(file.type);
  const ext = format === 'jpeg' ? 'jpg' : (format ?? 'bin');
  return new File([file], `image.${ext}`, { type: file.type, lastModified: file.lastModified });
}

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
  return { file, format, width, height, ...(subType ? { subType } : {}) };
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

function draftPartText(part: ComposerDraftPart) {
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
function syncDraftTextParts(parts: LocalPart[], content: Content) {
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
  const store = imagesOf(editor);
  editor.getEditorState().read(() => {
    for (const [index, block] of $getRoot().getChildren().entries()) {
      if (index > 0) append('\n');
      if (!$isElementNode(block)) continue;
      for (const node of block.getChildren()) {
        if ($isImageNode(node)) {
          const image = store.get(node.getId());
          if (image?.status === 'ready') parts.push({ type: 'image', image: image.image });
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
  const store = imagesOf(editor);
  editor.getEditorState().read(() => {
    for (const [index, block] of $getRoot().getChildren().entries()) {
      if (index > 0) append('\n');
      if (!$isElementNode(block)) continue;
      for (const node of block.getChildren()) {
        if ($isImageNode(node)) {
          const image = store.get(node.getId());
          if (image?.status === 'ready') {
            hasVisibleContent = true;
            parts.push({ type: 'image', image: image.image });
          } else if (image) {
            const { pending } = image;
            const src = pending.previewUrl;
            if (pending.fileId || src) {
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
  /** Inserts plain text at the caret (splitting newlines into line breaks) and focuses the composer. */
  insertText: (text: string) => void;
  /** Inserts a QQ bot inline command (optionally prefixed with a bot mention in group chats) and focuses the composer. */
  insertCommand: (command: string, bot?: { uin: number; name: string }) => void;
  /** Opens the native image picker and inserts selected images into the composer. */
  pickImages: () => void;
  /** Replaces the composer content with a cached sent draft and focuses it for editing. */
  restore: (draft: ComposerDraft) => void;
  /** Handles OS files dropped anywhere in the chat area: inline images insert at `at` (or end), other files prompt. */
  dropFiles: (dataTransfer: DataTransfer, at?: { x: number; y: number }) => void;
  /**
   * Inserts a dropped payload (in-chat image or external files) at the end of the composer: images go inline, other
   * files prompt. Returns whether the composer expects focus.
   */
  insertDroppedFiles: (payload: DroppedPayload) => boolean;
  /** Focuses the composer editor when editable and mounted. */
  focus: () => void;
}

interface Props {
  peer: Peer;
  peerName: string;
  /** Account connection state for extension slots; defaults to `!disabled`. */
  online?: boolean;
  disabled: boolean;
  /** Reason shown when disabled while online (e.g. muted in a group or deleted friend). */
  disabledNotice?: string;
  /** Visual category of `disabledNotice`; defaults to `'muted'`. */
  disabledReasonKind?: 'muted' | 'readonly' | 'dataline';
  /** Hover tooltip paired with `disabledNotice` (e.g. exact unmute time). */
  disabledTooltip?: string;
  /** Re-checks friend status for a read-only conversation (e.g. after re-adding on another device). */
  onRefreshReadOnly?: () => void;
  /** Whether `onRefreshReadOnly` is currently in flight. */
  refreshingReadOnly?: boolean;
  /** Hides the floating composer (e.g. during message multi-select) while preserving its draft state. */
  hidden?: boolean;
  /**
   * Renders an inline, self-contained composer for secondary surfaces (such as the message preview modal): skips
   * global active-composer registration, global type-to-focus, and chat-pane extension slots, and lets `Esc` close the
   * enclosing dialog instead of cancelling the reply bar (Backspace / × still cancel reply).
   */
  isolated?: boolean;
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
function isTypingKey(event: globalThis.KeyboardEvent) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return false;
  return event.key.length === 1 || event.key === 'Process' || event.isComposing;
}

/**
 * Whether a keystroke may be taken from what has focus: not while a dialog, menu or popover is open, not from anything
 * editable, and not a Space that would press a focused control.
 */
function canTakeKeystrokeFrom(active: Element | null, key: string) {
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

/** Downloads one image URL (data, the app's own, or remote) into a File, streaming byte progress and supporting abort. */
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
  if (src.startsWith('/')) {
    // Served by the app itself, as a cached chat image is: there is nothing to download or stage.
    return fetch(src, { signal }).then(async (response) => {
      if (!response.ok) throw new Error('图片已不存在');
      const blob = await response.blob();
      return new File([blob], 'image', { type: blob.type });
    });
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
function fetchImageUrl(fileId: string, options: { signal: AbortSignal; staleTime: number }) {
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
    queryClient.fetchQuery({ ...chatImageOptions(fileId), staleTime }).then(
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
        markChatImageRefresh(source.fileId);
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
  online,
  disabled,
  disabledNotice,
  disabledReasonKind = 'muted',
  disabledTooltip,
  onRefreshReadOnly,
  refreshingReadOnly = false,
  hidden = false,
  isolated = false,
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
  const isDataline = peer.scene === 'dataline';
  const send = useMutation(core.messages.send.mutationOptions());
  const bindings = useKeybindings();
  const focusOnOpen = useFocusComposerOnOpen();
  const typeToFocus = useTypeToFocusComposer();
  const toolbar = useComposerToolbarLayout();
  const upToReedit = useUpToReeditEnabled();
  const [hasContent, setHasContent] = useState(false);
  const [isEmpty, setIsEmpty] = useState(true);
  const [draftText, setDraftText] = useState('');
  const [plainTextOnly, setPlainTextOnly] = useState(true);
  const [composing, setComposing] = useState(false);
  const [editorFocused, setEditorFocused] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [triggerOpen, setTriggerOpen] = useState(false);
  const store = imagesOf(editor);
  const hasPendingImages = useSyncExternalStore(store.subscribe, store.hasLoading);
  const [pasteError, setPasteError] = useState<string>();
  const [dropping, setDropping] = useState(false);
  const [pendingDropFiles, setPendingDropFiles] = useState<PendingDropFile[]>();
  const [pendingDropVideos, setPendingDropVideos] = useState<PendingDropVideo[]>();
  const nextDropFileId = useRef(0);
  const uploadingFile = usePeerUpload(peer, 'chat');
  const containerRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const imagePickerRef = useRef<HTMLInputElement>(null);
  const onHeightChangeRef = useRef(onHeightChange);
  onHeightChangeRef.current = onHeightChange;
  const uploadingFileRef = useRef(uploadingFile);
  uploadingFileRef.current = uploadingFile;
  const unmounted = useRef(false);
  const mentioning = useRef(false);
  const pickingTrigger = useRef(false);
  const [composerMenu, setComposerMenu] = useState<{
    at: MenuPosition;
    selectedText?: string;
    draftText: string;
    canCut: boolean;
    canCopy: boolean;
    canPaste: boolean;
    selection: BaseSelection | null;
    domRange: Range | null;
  }>();
  const composerMenuItems = useMenuItems(
    'menu.composer',
    composerMenu && !disabled
      ? {
          peer,
          ...(composerMenu.selectedText ? { selectedText: composerMenu.selectedText } : {}),
          draftText: composerMenu.draftText,
        }
      : undefined,
  );
  const composerMenuDisabledKeys: string[] = [];
  if (composerMenu && !composerMenu.canCut) composerMenuDisabledKeys.push('cut');
  if (composerMenu && !composerMenu.canCopy) composerMenuDisabledKeys.push('copy');
  if (composerMenu && !composerMenu.canPaste) composerMenuDisabledKeys.push('paste');
  const draftRef = useRef(initialDraft);
  const replyToRef = useRef(replyTo);
  replyToRef.current = replyTo;
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;

  /** Downloads a placeholder's picture; a failure leaves its summary, or nothing, where the placeholder was. */
  const loadPendingImage = useCallback(
    async (
      id: string,
      source: { src?: string; fileId?: string; subType?: ImageSubType },
      options?: { fallbackText?: string },
    ) => {
      const signal = store.signal(id);
      if (!signal) return;
      const result = await resolveRemoteImage(source, {
        signal,
        onProgress: (progress) => store.progress(id, progress),
      });
      if (signal.aborted) return;
      if (typeof result !== 'string') {
        store.resolve(id, result);
        return;
      }
      if (result) setPasteError(result);
      store.discard(id);
      editor.update(
        () => {
          for (const node of $nodesOfType(ImageNode)) {
            if (node.getId() !== id) continue;
            if (options?.fallbackText) node.replace($createTextNode(options.fallbackText));
            else node.remove();
          }
        },
        { tag: HISTORY_MERGE_TAG },
      );
    },
    [editor, store],
  );

  /** Replaces the editor content with a draft's parts, restarting remote image loads. */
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
              nodes.push($createImageNode(store.add(part.image)));
            } else {
              const id = store.addPending({
                ...(part.src ? { previewUrl: part.src } : {}),
                ...(part.fileId ? { fileId: part.fileId } : {}),
                ...(part.subType ? { subType: part.subType } : {}),
                summary: part.summary,
              });
              nodes.push($createImageNode(id));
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
    [editor, loadPendingImage, store],
  );

  /** Inserts pasted or dropped files at the caret; files that are not images say so instead. */
  const insertImages = useCallback(
    async (files: File[], subType?: ImageSubType) => {
      const results = await Promise.all(files.map((file) => toPastedImage(file, subType)));
      if (unmounted.current) return;
      setPasteError(results.find((result) => typeof result === 'string'));
      const images = results.filter((result) => typeof result !== 'string');
      if (images.length === 0) return;
      editor.update(() => {
        // The selection is gone when the editor lost focus while the files were read.
        const selection = $getSelection() ?? $getRoot().selectEnd();
        selection.insertNodes(images.map((image) => $createImageNode(store.add(image))));
      });
    },
    [editor, store],
  );

  /**
   * Takes what a paste or drop carried: in friend/group chats, pictures go into the text (at the caret unless
   * `$placeCaret` moves it), pure video drops open `SendVideoDialog`, and other (or mixed) files wait in
   * `SendFilesDialog`; in dataline chats, all files (including images and videos) are sent as file attachments.
   */
  const takeFiles = useCallback(
    ({ images, videos, files, skippedDirectories }: SortedFiles, $placeCaret?: () => void): boolean => {
      if (skippedDirectories > 0) toast.danger('不支持发送文件夹');
      const inlineImages = isDataline ? [] : images;
      const candidateVideos = isDataline ? [] : videos;
      const candidateFiles = isDataline ? [...images.map(ensureNamedFile), ...videos, ...files] : files;
      const nonEmpty = (file: File) => {
        if (file.size > 0) return true;
        toast.danger(`${file.name} 是空文件`);
        return false;
      };
      const sendableVideos = candidateVideos.filter(nonEmpty);
      const sendableFiles = candidateFiles.filter(nonEmpty);
      const hasPendingDialog = sendableVideos.length > 0 || sendableFiles.length > 0;
      const busy = hasPeerUpload(peer, 'chat');
      const focusEditor = inlineImages.length > 0 && (!hasPendingDialog || busy);
      if (inlineImages.length > 0) {
        if ($placeCaret) editor.update($placeCaret);
        // The dialog about to open takes the focus instead.
        if (focusEditor) editor.focus();
        void insertImages(inlineImages);
      }
      if (!hasPendingDialog) return focusEditor;
      if (busy) {
        toast('正在发送文件');
      } else if (sendableVideos.length > 0 && sendableFiles.length === 0) {
        setPendingDropFiles(undefined);
        setPendingDropVideos(sendableVideos.map((file) => ({ id: ++nextDropFileId.current, file })));
      } else {
        setPendingDropVideos(undefined);
        setPendingDropFiles(
          [...sendableVideos, ...sendableFiles].map((file) => ({ id: ++nextDropFileId.current, file })),
        );
      }
      return focusEditor;
    },
    [editor, insertImages, isDataline, peer],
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
          pendingId = store.addPending({
            previewUrl: src,
            ...(fileId ? { fileId } : {}),
            ...(subType ? { subType } : {}),
          });
          selection.insertNodes([$createImageNode(pendingId)]);
        },
        {
          onUpdate: () => {
            if (pendingId) void loadPendingImage(pendingId, { src, fileId, subType });
          },
        },
      );
      editor.focus();
    },
    [editor, loadPendingImage, store],
  );

  const focusEditorLater = useCallback(() => {
    requestAnimationFrame(() => {
      if (editor.isEditable() && editor.getRootElement()?.isConnected) editor.focus();
    });
  }, [editor]);

  /** Converts typed inline items (text, faces, mentions, images) into Lexical nodes. */
  const buildInlineNodes = useCallback(
    (items: readonly ComposerInlineItem[]) => {
      const nodes: LexicalNode[] = [];
      for (const item of items) {
        if (item.type === 'text') {
          const lines = item.text.split('\n');
          for (const [index, line] of lines.entries()) {
            if (index > 0) nodes.push($createLineBreakNode());
            if (line) nodes.push($createTextNode(line));
          }
        } else if (item.type === 'face') {
          if (isDataline && !isDatalineSupportedFaceId(item.faceId)) {
            nodes.push($createTextNode(item.summary || '[表情]'));
          } else {
            nodes.push($createFaceNode(item.faceId, item.summary));
          }
        } else if (item.type === 'mention') {
          const name = item.name.startsWith('@') ? item.name : `@${item.name}`;
          nodes.push(isDataline ? $createTextNode(name) : $createMentionNode(item.uin, name));
        } else if (item.type === 'image' && !isDataline) {
          nodes.push(
            $createImageNode(
              store.add({
                file: item.file,
                format: item.format,
                width: item.width,
                height: item.height,
                ...(item.subType ? { subType: item.subType } : {}),
              }),
            ),
          );
        }
      }
      return nodes;
    },
    [isDataline, store],
  );

  /** Inserts typed inline items (text, faces, mentions, images) at the caret without exposing Lexical internals. */
  const insertInlineItems = useCallback(
    (items: readonly ComposerInlineItem[], options?: { focus?: boolean }) => {
      if (disabled || items.length === 0) return;
      editor.update(() => {
        const selection = $getSelection() ?? $getRoot().selectEnd();
        const nodes = buildInlineNodes(items);
        if (nodes.length > 0) selection.insertNodes(nodes);
      });
      if (options?.focus !== false) focusEditorLater();
    },
    [buildInlineNodes, disabled, editor, focusEditorLater],
  );

  /** Clears the active composer draft and its undo history. */
  const clearDraft = useCallback(() => {
    if (disabled) return;
    editor.update(
      () => {
        const root = $getRoot();
        const selection = $getSelection();
        const paragraph = $createParagraphNode();
        root.clear().append(paragraph);
        if (selection !== null) paragraph.select();
      },
      {
        discrete: true,
        onUpdate: () => editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined),
      },
    );
    onDraftChangeRef.current?.(undefined);
  }, [disabled, editor]);

  /** Replaces the entire composer draft with the given inline items. */
  const replaceDraft = useCallback(
    (items: readonly ComposerInlineItem[], options?: { focus?: boolean }) => {
      if (disabled) return;
      if (items.length === 0) {
        clearDraft();
        if (options?.focus !== false) focusEditorLater();
        return;
      }
      editor.update(
        () => {
          const root = $getRoot();
          const paragraph = $createParagraphNode();
          const nodes = buildInlineNodes(items);
          if (nodes.length > 0) paragraph.append(...nodes);
          root.clear().append(paragraph);
          paragraph.selectEnd();
        },
        { discrete: true },
      );
      if (options?.focus !== false) focusEditorLater();
    },
    [buildInlineNodes, clearDraft, disabled, editor, focusEditorLater],
  );

  /** Runs extension drop hooks before falling back to inline image insertion and file upload confirmation. */
  const handleDroppedFiles = useCallback(
    (sorted: SortedFiles, text: string, $placeCaret: () => void): boolean => {
      if (hasComposerDropHandlers()) {
        const files = [...sorted.images, ...sorted.videos, ...sorted.files];
        void runComposerDrop({ peer, files, text }).then((intercepted) => {
          if (unmounted.current) return;
          if (intercepted?.action === 'handled') return;
          if (intercepted?.action === 'insert') {
            editor.update($placeCaret);
            insertInlineItems(intercepted.items, { focus: true });
            return;
          }
          takeFiles(sorted, $placeCaret);
        });
        return false;
      }
      return takeFiles(sorted, $placeCaret);
    },
    [editor, insertInlineItems, peer, takeFiles],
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
        // When invoked from a closing context menu, `#root` may still be `inert` until unmount commits.
        if (document.activeElement !== editor.getRootElement()) focusEditorLater();
      },
      insertText(text) {
        if (disabled || !text) return;
        editor.update(() => {
          const selection = $getSelection() ?? $getRoot().selectEnd();
          const nodes: LexicalNode[] = [];
          const lines = text.split('\n');
          for (const [index, line] of lines.entries()) {
            if (index > 0) nodes.push($createLineBreakNode());
            if (line) nodes.push($createTextNode(line));
          }
          if (nodes.length > 0) selection.insertNodes(nodes);
        });
        editor.focus();
      },
      insertCommand(command, bot) {
        if (disabled) return;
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
      pickImages() {
        if (disabled) return;
        imagePickerRef.current?.click();
      },
      restore(draft) {
        if (disabled) return;
        populateEditor(draft, { focus: true });
      },
      dropFiles(dataTransfer, at) {
        if (disabled) return;
        const sorted = sortFiles(dataTransfer);
        handleDroppedFiles(sorted, dataTransfer.getData('text/plain'), () => {
          if (at) $selectAtPoint(editor, at.x, at.y);
          else $getRoot().selectEnd();
        });
      },
      insertDroppedFiles(payload) {
        if (disabled) return false;
        if (payload.kind === 'shown-image') {
          if (isDataline) return false;
          insertShownImage(payload.src, payload.fileId, payload.subType);
          return true;
        }
        return handleDroppedFiles(payload, payload.text, () => {
          $getRoot().selectEnd();
        });
      },
      focus() {
        if (!disabled && editor.isEditable() && editor.getRootElement()?.isConnected) {
          editor.focus();
        }
      },
    }),
    [disabled, editor, focusEditorLater, handleDroppedFiles, insertShownImage, isDataline, populateEditor],
  );

  useEffect(() => {
    editor.setEditable(!disabled);
    if (disabled) {
      setComposerMenu(undefined);
      const root = editor.getRootElement();
      if (root && document.activeElement === root) root.blur();
    }
  }, [editor, disabled]);
  // Images count as content: they read as their summary.
  useEffect(
    () =>
      editor.registerUpdateListener(({ editorState }) => {
        editorState.read(() => {
          const root = $getRoot();
          const text = root.getTextContent();
          setHasContent(text.trim().length > 0);
          setIsEmpty($isEditorEmpty());
          setDraftText(text);
          const children = root.getChildren();
          const paragraph = children.length === 1 ? children[0] : undefined;
          const isPlain =
            paragraph !== undefined &&
            $isElementNode(paragraph) &&
            paragraph.getChildren().every((child) => $isTextNode(child)) &&
            !text.includes('\n');
          setPlainTextOnly(isPlain);
        });
      }),
    [editor],
  );
  // Track IME composition and focus across the editor root and floating extension overlays.
  useEffect(() => {
    const syncFocus = () => {
      const active = document.activeElement;
      const root = editor.getRootElement();
      const inEditor = root !== null && (active === root || root.contains(active));
      const inOverlay = overlayRef.current?.contains(active) ?? false;
      setEditorFocused(inEditor || inOverlay);
    };
    const onCompositionStart = () => setComposing(true);
    const onCompositionEnd = () => {
      setComposing(false);
      editor.getEditorState().read(() => {
        const root = $getRoot();
        const text = root.getTextContent();
        setDraftText(text);
        const children = root.getChildren();
        const paragraph = children.length === 1 ? children[0] : undefined;
        const isPlain =
          paragraph !== undefined &&
          $isElementNode(paragraph) &&
          paragraph.getChildren().every((child) => $isTextNode(child)) &&
          !text.includes('\n');
        setPlainTextOnly(isPlain);
      });
    };
    const onFocusIn = () => setEditorFocused(true);
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget;
      const root = editor.getRootElement();
      if (next instanceof Node) {
        if ((root !== null && (next === root || root.contains(next))) || overlayRef.current?.contains(next)) {
          return;
        }
      }
      requestAnimationFrame(syncFocus);
    };
    const unregisterRoot = editor.registerRootListener((rootElement, prevRootElement) => {
      if (prevRootElement) {
        prevRootElement.removeEventListener('compositionstart', onCompositionStart);
        prevRootElement.removeEventListener('compositionend', onCompositionEnd);
        prevRootElement.removeEventListener('focusin', onFocusIn);
        prevRootElement.removeEventListener('focusout', onFocusOut);
      }
      if (rootElement) {
        rootElement.addEventListener('compositionstart', onCompositionStart);
        rootElement.addEventListener('compositionend', onCompositionEnd);
        rootElement.addEventListener('focusin', onFocusIn);
        rootElement.addEventListener('focusout', onFocusOut);
        syncFocus();
      } else {
        setEditorFocused(false);
      }
    });
    const overlayElement = overlayRef.current;
    overlayElement?.addEventListener('focusin', onFocusIn);
    overlayElement?.addEventListener('focusout', onFocusOut);
    return () => {
      unregisterRoot();
      overlayElement?.removeEventListener('focusin', onFocusIn);
      overlayElement?.removeEventListener('focusout', onFocusOut);
    };
  }, [editor]);
  // Deleting a loading placeholder cancels its download, and undo cannot bring back one whose picture is gone.
  useEffect(
    () =>
      editor.registerMutationListener(ImageNode, (mutations, { prevEditorState }) => {
        const gone: NodeKey[] = [];
        for (const [nodeKey, mutation] of mutations) {
          if (mutation === 'destroyed') {
            const id = prevEditorState.read(() => {
              const node = $getNodeByKey(nodeKey);
              return $isImageNode(node) ? node.getId() : undefined;
            });
            if (id !== undefined) store.discard(id);
          } else if (mutation === 'created') {
            const known = editor.getEditorState().read(() => {
              const node = $getNodeByKey(nodeKey);
              return !$isImageNode(node) || store.get(node.getId()) !== undefined;
            });
            if (!known) gone.push(nodeKey);
          }
        }
        if (gone.length === 0) return;
        editor.update(
          () => {
            for (const nodeKey of gone) $getNodeByKey(nodeKey)?.remove();
          },
          { tag: HISTORY_MERGE_TAG },
        );
      }),
    [editor, store],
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
  // The pictures are kept for as long as this conversation stays open.
  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      store.clear();
    };
  }, [store]);
  // Opening a conversation goes straight on to typing in it. Read once on mount: each conversation mounts its own.
  const focusOnOpenRef = useRef(focusOnOpen);
  useEffect(() => {
    if (isolated) {
      if (disabled) return;
      const frame = requestAnimationFrame(() => {
        if (editor.isEditable() && editor.getRootElement()?.isConnected) {
          editor.focus(undefined, { defaultSelection: 'rootEnd' });
        }
      });
      return () => cancelAnimationFrame(frame);
    }
    if (focusOnOpenRef.current && editor.isEditable()) editor.focus(undefined, { defaultSelection: 'rootEnd' });
  }, [disabled, editor, isolated]);
  // Typing while nothing editable has focus sends the keystroke into the composer.
  useEffect(() => {
    if (!typeToFocus || hidden || isolated) return;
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
  }, [editor, hidden, isolated, typeToFocus]);
  // Measure the floating composer overlay via ResizeObserver (without a synchronous mount-time reflow) so the message
  // list beneath it stays clear when the window resizes or the upload banner appears.
  useEffect(() => {
    if (isolated) return;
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
  }, [isolated]);

  // Choosing a message to reply to goes straight on to typing the reply.
  useEffect(() => {
    if (replyTo && !disabled && editor.isEditable()) editor.focus();
  }, [disabled, editor, replyTo]);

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
    if (store.hasLoading()) {
      setPasteError(pendingSendMessage);
      return;
    }
    const parts = readContent(editor);
    const quoted = replyTo;
    const reply = quoted?.seq;
    // Undo does not bring a sent message back. Move any active selection into the new paragraph so clearing the root
    // does not leave it anchored on the root node (where `insertNodes` would wrap pasted/inserted content in a second
    // paragraph before this empty one).
    editor.update(
      () => {
        const root = $getRoot();
        const selection = $getSelection();
        const paragraph = $createParagraphNode();
        root.clear().append(paragraph);
        if (selection !== null) paragraph.select();
      },
      {
        discrete: true,
        onUpdate: () => editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined),
      },
    );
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
        onSuccess: (message) => {
          onRecordSent?.(message.id, draft);
          runAfterSend({ peer, source: 'composer', content, reply, message });
        },
      },
    );
    onSend?.();
  };

  /** Sends segments immediately from a toolbar button or extension without touching the current draft text. */
  const sendExternalContent = useCallback(
    async (rawContent: Content, options?: ComposerSendOptions) => {
      if (disabled) return;
      const consumeReply = options?.consumeReply !== false;
      const quoted = consumeReply ? replyTo : undefined;
      const reply = quoted?.seq;
      setPasteError(undefined);
      if (options?.focus !== false) focusEditorLater();

      const pipeline = await runBeforeSend({
        peer,
        source: options?.source ?? 'extension',
        content: rawContent,
        reply,
      });
      if (pipeline.cancelled) {
        if (pipeline.reason) toast.danger(pipeline.reason);
        return;
      }

      let draft: ComposerDraft | null = null;
      const single = pipeline.content.length === 1 ? pipeline.content[0] : undefined;
      if (single?.type === 'image') {
        const mime = `image/${single.format === 'jpeg' ? 'jpeg' : single.format}`;
        const copy = new Uint8Array(single.data.byteLength);
        copy.set(single.data);
        const blob = new Blob([copy], { type: mime });
        const image: PastedImage = {
          file: blob,
          format: single.format,
          width: single.width,
          height: single.height,
          ...(single.subType ? { subType: single.subType } : {}),
        };
        draft = { parts: [{ type: 'image', image }], ...(quoted ? { replyTo: quoted } : {}) };
      }

      if (consumeReply) onCancelReply();
      send.mutate(
        { peer, content: pipeline.content, reply },
        {
          onSuccess: (message) => {
            onRecordSent?.(message.id, draft);
            runAfterSend({ peer, source: options?.source ?? 'extension', content: pipeline.content, reply, message });
          },
        },
      );
      onSend?.();
    },
    [disabled, focusEditorLater, onCancelReply, onRecordSent, onSend, peer, replyTo, send],
  );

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
    const activePeer = getActiveChatSession()?.peer;
    if (activePeer && peerKey(activePeer) === peerKey(peer)) return;
    if (result.succeeded === 1) {
      toast(`已发送 ${result.lastSuccessName}`);
    } else if (result.succeeded > 1) {
      toast(`已发送 ${result.succeeded} 个文件`);
    }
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

  const confirmSendDroppedVideos = (items: ConfirmedVideoItem[]) => {
    setPendingDropVideos(undefined);
    if (disabled || hasPeerUpload(peer, 'chat') || items.length === 0) return;
    const targetPeer = { scene: peer.scene, uin: peer.uin };
    const targetKey = peerKey(targetPeer);
    void startUploadBatch({
      peer: targetPeer,
      scope: 'chat',
      initialPhase: 'staging',
      items: items.map(({ file, meta }) => ({
        name: file.name,
        size: file.size,
        upload: (onProgress, signal) =>
          uploadDroppedVideo(
            {
              peer: targetPeer,
              file,
              width: meta.width,
              height: meta.height,
              duration: meta.duration,
              thumb: meta.thumb,
              thumbFormat: meta.thumbFormat,
            },
            onProgress,
            signal,
          ),
      })),
      onFileSuccess: () => {
        if (!unmounted.current) onSend?.();
      },
      onFileError: (fileName, error) => {
        const activePeer = getActiveChatSession()?.peer;
        const inTargetChat = activePeer !== undefined && peerKey(activePeer) === targetKey;
        // Delivery errors already leave a failed message bubble with inline retry in the active conversation.
        if (error instanceof VideoDeliveryError && inTargetChat) return;
        const cause = error instanceof VideoDeliveryError ? error.cause : error;
        toast.danger(`${fileName} 发送失败：${errorMessage(cause)}`);
      },
    }).then((result) => {
      if (!result.started || result.aborted) return;
      const activePeer = getActiveChatSession()?.peer;
      if (activePeer && peerKey(activePeer) === targetKey) return;
      if (result.succeeded === 1) {
        toast(`已发送 ${result.lastSuccessName}`);
      } else if (result.succeeded > 1) {
        toast(`已发送 ${result.succeeded} 个视频`);
      }
    });
  };

  const sendDroppedVideosAsFiles = (files: File[]) => {
    setPendingDropVideos(undefined);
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

  const cancelSendDroppedVideos = () => {
    setPendingDropVideos(undefined);
    requestAnimationFrame(() => {
      if (editor.getRootElement()?.isConnected) editor.focus();
    });
  };

  const removePendingDropVideo = (id: number) => {
    setPendingDropVideos((current) => {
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
            if (isDataline && !isDatalineSupportedFaceId(part.faceId)) {
              appendText(part.summary || '[表情]');
            } else {
              nodes.push($createFaceNode(part.faceId, part.summary));
            }
          } else if (part.type === 'mention') {
            if (!isDataline && part.peer && part.peer === currentPeer) {
              nodes.push($createMentionNode(part.uin, part.name));
            } else {
              appendText(part.name);
            }
          } else if (part.type === 'image' && isDataline) {
            appendText(part.summary || '[图片]');
          } else if (part.type === 'image' && part.src?.startsWith('blob:')) {
            const copied = copiedImages.get(part.src);
            if (copied) nodes.push($createImageNode(store.add(copied)));
            else appendText(part.summary);
          } else if (part.type === 'image') {
            const id = store.addPending({
              ...(part.src ? { previewUrl: part.src } : {}),
              ...(part.fileId ? { fileId: part.fileId } : {}),
              ...(part.subType ? { subType: part.subType } : {}),
              summary: part.summary,
            });
            nodes.push($createImageNode(id));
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
    if (disabled || event.isComposing || event.key === 'Process' || mentioning.current || pickingTrigger.current) {
      return false;
    }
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
    if (!isolated && replyTo && bindings['composer.cancelReply'].includes(chord)) {
      event.preventDefault();
      onCancelReply();
      return true;
    }
    if (bindings['composer.reedit'].includes(chord)) {
      if (!upToReedit || !onUpToReedit || disabled || event.repeat) return false;
      if (replyTo || store.hasLoading() || !$isEditorEmpty()) return false;
      if (!onUpToReedit()) return false;
      event.preventDefault();
      return true;
    }
    return false;
  });
  const onBackspace = useEffectEvent((event: KeyboardEvent) => {
    // The reply sits before the text, so Backspace at the very start deletes it like a character.
    if (disabled || !replyTo || !$caretAtStart()) return false;
    event.preventDefault();
    onCancelReply();
    return true;
  });
  const takePastedFiles = (carried: SortedFiles) => {
    if (
      carried.videos.length > 0 ||
      carried.files.length > 0 ||
      carried.skippedDirectories > 0 ||
      carried.images.length === 0
    ) {
      takeFiles(carried);
      return;
    }
    // Single images copied from Cecilia are written as OS file references (`text/uri-list`) plus a PNG bitmap
    // fallback; resolve Cecilia metadata so pasting back preserves `fileId`/`subType` and avoids duplicating items.
    void shellClient.clipboard.readCopiedImage
      .query()
      .then((meta) => {
        if (unmounted.current) return;
        if (!meta) {
          takeFiles(carried);
          return;
        }
        if (isDataline) {
          const matched = carried.images.find((file) => file.name === meta.fileName) ?? carried.images[0];
          takeFiles({ images: matched ? [matched] : [], videos: [], files: [], skippedDirectories: 0 });
          return;
        }
        if (meta.fileId || (meta.src && (!meta.src.startsWith('blob:') || copiedImages.has(meta.src)))) {
          insertClipboardParts([
            {
              type: 'image',
              ...(meta.fileId ? { fileId: meta.fileId } : {}),
              ...(meta.src ? { src: meta.src } : {}),
              summary: meta.summary,
              ...(meta.subType ? { subType: meta.subType } : {}),
            },
          ]);
          return;
        }
        const matched = carried.images.find((file) => file.name === meta.fileName) ?? carried.images[0];
        if (matched) void insertImages([matched], meta.subType);
      })
      .catch(() => {
        if (!unmounted.current) takeFiles(carried);
      });
  };
  const onCopyOrCut = useEffectEvent((event: ClipboardEvent | KeyboardEvent | null, cut: boolean) => {
    $rememberCopiedImages(store);
    const parts = $extractSelectedClipboardParts(store, peerKey(peer));
    if (!parts) return false;
    if (event instanceof ClipboardEvent) event.preventDefault();
    if (cut && editor.isEditable()) {
      const selection = $getSelection();
      if ($isRangeSelection(selection) && !selection.isCollapsed()) selection.removeText();
    }
    void copyParts(parts).catch(() => toast.danger('复制失败'));
    return true;
  });
  const onPaste = useEffectEvent((event: ClipboardEvent | InputEvent | KeyboardEvent) => {
    if (disabled || !(event instanceof ClipboardEvent) || !event.clipboardData) return false;
    const html = event.clipboardData.getData('text/html');
    const plain = event.clipboardData.getData('text/plain');
    if (hasComposerPasteHandlers()) {
      const carried = sortFiles(event.clipboardData);
      const files = [...carried.images, ...carried.files];
      const pastedParts = html ? parseClipboardHtml(html) : null;
      event.preventDefault();
      void runComposerPaste({ peer, text: plain, html, files }).then((intercepted) => {
        if (unmounted.current) return;
        if (intercepted?.action === 'handled') return;
        if (intercepted?.action === 'insert') {
          insertInlineItems(intercepted.items, { focus: true });
          return;
        }
        if (pastedParts) {
          insertClipboardParts(pastedParts);
          return;
        }
        if (plain) {
          insertInlineItems([{ type: 'text', text: plain }], { focus: true });
          return;
        }
        if (carried.images.length + carried.files.length + carried.skippedDirectories > 0) {
          takePastedFiles(carried);
        }
      });
      return true;
    }
    // Restore inline faces, mentions, and images when pasting messages copied from bubbles or the composer itself.
    const pastedParts = html ? parseClipboardHtml(html) : null;
    if (pastedParts) {
      event.preventDefault();
      insertClipboardParts(pastedParts);
      return true;
    }
    // Office apps put a picture of what was copied next to the text; the text is what was meant.
    if (plain) return false;
    const carried = sortFiles(event.clipboardData);
    if (carried.images.length + carried.files.length + carried.skippedDirectories === 0) return false;
    event.preventDefault();
    takePastedFiles(carried);
    return true;
  });
  const onExtensionKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (disabled || event.isComposing || event.key === 'Process' || mentioning.current || pickingTrigger.current) {
      return false;
    }
    return runComposerKeyDown(event);
  });
  useEffect(() => {
    const unregister = [
      editor.registerCommand(KEY_DOWN_COMMAND, (event) => onKeyDown(event), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(KEY_DOWN_COMMAND, (event) => onExtensionKeyDown(event), COMMAND_PRIORITY_LOW),
      editor.registerCommand(KEY_BACKSPACE_COMMAND, (event) => onBackspace(event), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(PASTE_COMMAND, (event) => onPaste(event), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(COPY_COMMAND, (event) => onCopyOrCut(event, false), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(CUT_COMMAND, (event) => onCopyOrCut(event, true), COMMAND_PRIORITY_HIGH),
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
  const disabledReason = disabled ? (disabledNotice ?? '离线中') : undefined;
  const placeholder = disabledReason ?? (keyHints.length > 0 ? keyHints.join('，') : '输入消息');
  const registeredToolButtons = useComposerToolbarButtons();
  const toolButtonMap = useMemo(
    () => new Map(registeredToolButtons.map((entry) => [entry.button.id, entry])),
    [registeredToolButtons],
  );
  const resolvedToolbar = useMemo(
    () =>
      resolveComposerToolbarLayout(
        toolbar,
        registeredToolButtons.map((entry) => ({ id: entry.button.id, defaultSide: entry.button.defaultSide })),
      ),
    [registeredToolButtons, toolbar],
  );
  const insertText = useCallback(
    (text: string, options?: { focus?: boolean }) => {
      if (!text) return;
      insertInlineItems([{ type: 'text', text }], options);
    },
    [insertInlineItems],
  );
  useEffect(() => {
    if (isolated) return;
    const controller = {
      getDraftText: () => editor.getEditorState().read(() => $getRoot().getTextContent()),
      clearDraft,
      replaceDraft,
      insert: insertInlineItems,
      insertText,
      setReply: (message: ChatMessage | undefined) => {
        getActiveChatSession()?.setReply(message);
      },
      focus: focusEditorLater,
    };
    setActiveComposerController(controller);
    return () => {
      setActiveComposerController(null);
    };
  }, [clearDraft, editor, focusEditorLater, insertInlineItems, insertText, isolated, replaceDraft]);
  const draftSnapshot = useMemo<ComposerDraftSnapshot>(
    () => ({
      peer,
      text: draftText,
      plainTextOnly,
      composing,
      focused: editorFocused,
      disabled,
      hasReply: Boolean(replyTo),
      typeaheadOpen: mentionOpen || triggerOpen,
    }),
    [composing, disabled, draftText, editorFocused, mentionOpen, peer, plainTextOnly, replyTo, triggerOpen],
  );
  useEffect(() => {
    if (isolated) return;
    setActiveComposerDraft(draftSnapshot);
  }, [draftSnapshot, isolated]);
  useEffect(
    () => () => {
      if (!isolated) setActiveComposerDraft(null);
    },
    [isolated],
  );
  const notifySent = useCallback(() => {
    if (!unmounted.current) onSend?.();
  }, [onSend]);
  const hasRightTools = resolvedToolbar.right.length > 0;
  const showRefreshReadOnly = disabled && disabledReasonKind === 'readonly' && onRefreshReadOnly !== undefined;
  const hasToolbar =
    resolvedToolbar.left.length > 0 || hasRightTools || resolvedToolbar.showSend || showRefreshReadOnly;
  const renderToolButton = (button: ComposerToolButton, side: ComposerToolbarSide) => {
    const entry = toolButtonMap.get(button);
    if (!entry) return null;
    const placement = side === 'left' ? 'top start' : 'top end';
    return (
      <ExtensionErrorBoundary key={`${entry.extensionId}:${entry.button.id}`} extensionId={entry.extensionId}>
        {entry.button.render({
          peer,
          disabled,
          placement,
          insert: insertInlineItems,
          insertText,
          sendContent: sendExternalContent,
          setError: setPasteError,
          notifySent,
          focus: focusEditorLater,
        })}
      </ExtensionErrorBoundary>
    );
  };
  const focusEditor = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && editor.isEditable()) {
      event.preventDefault();
      editor.focus();
    }
  };
  const lastReplyRef = useRef<ChatMessage>(undefined);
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
      className={
        isolated
          ? 'relative shrink-0 bg-background px-3.5 pt-1.5 pb-3.5'
          : 'dock-bar pointer-events-none absolute inset-x-0 bottom-0 z-10 px-4 pb-3.5'
      }
    >
      {!isolated && (
        <div className="pointer-events-auto empty:hidden">
          <ExtensionSlot name="composer.above" props={{ peer, online: online ?? !disabled }} />
        </div>
      )}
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
          const imageDropDisabled = disabled || isDataline;
          event.dataTransfer.dropEffect = imageDropDisabled ? 'none' : 'copy';
          if (!imageDropDisabled) setDropping(true);
        }}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
            setDropping(false);
        }}
        onDrop={(event) => {
          if (!carriesDraggedImage(event.dataTransfer)) return;
          event.preventDefault();
          setDropping(false);
          if (disabled || isDataline) return;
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
          <input
            ref={imagePickerRef}
            type="file"
            accept="image/*"
            multiple
            tabIndex={-1}
            aria-hidden="true"
            className="hidden"
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              if (files.length === 0 || disabled) return;
              takeFiles({ images: files, videos: [], files: [], skippedDirectories: 0 });
            }}
          />
          <div inert={!replyTo} data-open={Boolean(replyTo)} className="collapsible-row">
            <div className="collapsible-row__inner">
              {shownReply && <ReplyBar key={shownReply.id} message={shownReply} onCancel={onCancelReply} />}
            </div>
          </div>
          {/* Keep the minimum height on the editor+toolbar body so toggling the reply bar expands upward without shifting the input. */}
          <div className={`flex flex-col ${isolated ? 'min-h-14' : 'min-h-[calc(clamp(4.5rem,11.25vh,8rem)-2px)]'}`}>
            {/* The text spans the full width and fills the height above the tools, so a click anywhere there lands in it. */}
            <div
              className={`flex min-h-0 flex-1 flex-col overflow-y-auto ${isolated ? 'max-h-[min(24vh,9rem)]' : 'max-h-[min(40vh,16rem)]'}`}
            >
              <div
                title={disabled ? disabledTooltip : undefined}
                className="relative flex flex-1 flex-col motion-safe:animate-fade-in"
                onContextMenu={(event) => {
                  const rootElement = editor.getRootElement();
                  const domSelection = window.getSelection();
                  const rawRange = domSelection && domSelection.rangeCount > 0 ? domSelection.getRangeAt(0) : null;
                  const domRange =
                    rawRange &&
                    rootElement?.contains(rawRange.startContainer) &&
                    rootElement.contains(rawRange.endContainer)
                      ? rawRange.cloneRange()
                      : null;
                  const { selection, hasLexicalSelection, draftText } = editor.getEditorState().read(() => {
                    const current = $getSelection();
                    const hasRange = $isRangeSelection(current) && !current.isCollapsed();
                    return {
                      selection: current?.clone() ?? null,
                      hasLexicalSelection: hasRange,
                      draftText: $getRoot().getTextContent(),
                    };
                  });
                  const hasSelection = hasLexicalSelection || Boolean(domRange && !domRange.collapsed);
                  const canCut = !disabled && hasSelection;
                  const canCopy = hasSelection;
                  const canPaste = !disabled;
                  if (!canCut && !canCopy && !canPaste) return;

                  event.preventDefault();
                  event.stopPropagation();
                  const selectedText = domSelection?.toString().trim() || undefined;
                  setComposerMenu({
                    at: { x: event.clientX, y: event.clientY },
                    ...(selectedText ? { selectedText } : {}),
                    draftText,
                    canCut,
                    canCopy,
                    canPaste,
                    selection,
                    domRange,
                  });
                }}
              >
                <ContentEditable
                  aria-label="消息"
                  aria-placeholder={placeholder}
                  {...{ [clipboardPeerAttr]: peerKey(peer) }}
                  placeholder={
                    <p className="pointer-events-none absolute inset-x-4 top-2.5 flex items-center gap-1.5 text-muted text-sm leading-5.5 tabular-nums">
                      {disabled &&
                        disabledNotice &&
                        (disabledReasonKind === 'readonly' ? (
                          <UserX className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
                        ) : disabledReasonKind === 'dataline' ? (
                          <MonitorSmartphone className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
                        ) : (
                          <MicOff className="size-3.5 shrink-0 text-warning-soft-foreground" aria-hidden="true" />
                        ))}
                      <span className="truncate">{placeholder}</span>
                    </p>
                  }
                  className={`selectable flex-1 whitespace-pre-wrap wrap-anywhere px-4 pt-2.5 pb-1 text-sm leading-5.5 outline-none ${
                    disabled ? 'cursor-not-allowed' : ''
                  }`}
                />
              </div>
            </div>
            {disabled && disabledNotice && !isEmpty && (
              <p
                title={disabledTooltip}
                className={`flex shrink-0 items-center gap-1.5 px-4 pb-1 text-xs tabular-nums ${
                  disabledReasonKind === 'readonly' || disabledReasonKind === 'dataline'
                    ? 'text-muted'
                    : 'text-warning-soft-foreground'
                }`}
              >
                {disabledReasonKind === 'readonly' ? (
                  <UserX className="size-3.5 shrink-0" aria-hidden="true" />
                ) : disabledReasonKind === 'dataline' ? (
                  <MonitorSmartphone className="size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <MicOff className="size-3.5 shrink-0" aria-hidden="true" />
                )}
                <span className="truncate">{disabledNotice}</span>
              </p>
            )}
            {error && <p className="shrink-0 px-4 pb-1 text-danger text-xs">{error}</p>}
            {hasToolbar && (
              <div onMouseDown={focusEditor} className="flex shrink-0 items-center justify-between gap-2 px-2 pb-2">
                <div className="flex items-center gap-0.5">
                  {resolvedToolbar.left.map((button) => renderToolButton(button, 'left'))}
                </div>
                <div className="flex items-center gap-0.5">
                  {showRefreshReadOnly && (
                    <Button
                      variant="ghost"
                      size="sm"
                      isDisabled={refreshingReadOnly}
                      onPress={onRefreshReadOnly}
                      className="h-8 gap-1.5 rounded-full px-2.5 text-muted text-xs hover:text-foreground"
                    >
                      <RefreshCw
                        className={`size-3.5 ${refreshingReadOnly ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      刷新状态
                    </Button>
                  )}
                  {resolvedToolbar.right.map((button) => renderToolButton(button, 'right'))}
                  {resolvedToolbar.showSend && (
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
                      className={`${hasRightTools ? 'ml-1 ' : ''}size-8 rounded-full transition-[opacity,scale,background-color] duration-220 ease-spring data-[disabled=true]:scale-85 data-[disabled=true]:duration-140 data-[disabled=true]:ease-exit`}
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
        {!disabled && peer.scene === 'group' && (
          <MentionMenu group={peer.uin} active={mentioning} onActiveChange={setMentionOpen} />
        )}
        {!disabled && <ExtensionTriggerMenu peer={peer} active={pickingTrigger} onActiveChange={setTriggerOpen} />}
        {!isolated && (
          <div ref={overlayRef} className="empty:hidden">
            {!disabled && (
              <ExtensionSlot
                name="composer.overlay"
                props={{
                  peer,
                  online: online ?? !disabled,
                  disabled,
                  draft: draftSnapshot,
                  clearDraft,
                  replaceDraft,
                  sendContent: sendExternalContent,
                  setError: setPasteError,
                  focus: focusEditorLater,
                }}
              />
            )}
          </div>
        )}
      </div>
      <ContextMenu at={composerMenu?.at} onClose={() => setComposerMenu(undefined)} reactions={false}>
        <Dropdown.Menu
          aria-label="输入框操作"
          autoFocus="first"
          disabledKeys={composerMenuDisabledKeys.length > 0 ? composerMenuDisabledKeys : undefined}
          className="gap-0.5"
          onAction={(action) => {
            const current = composerMenu;
            setComposerMenu(undefined);
            if (action === 'cut' || action === 'copy' || action === 'paste') {
              if (!current) return;
              // Wait for React Aria's dropdown unmount to finish before restoring selection and invoking Chromium edit.
              requestAnimationFrame(() => {
                if (unmounted.current) return;
                if (disabled) {
                  if (action !== 'copy' || !current.domRange) return;
                  const domSelection = window.getSelection();
                  if (domSelection) {
                    domSelection.removeAllRanges();
                    domSelection.addRange(current.domRange);
                  }
                  void shellClient.window.edit.mutate({ action });
                  return;
                }
                editor.focus(() => {
                  if (current.selection) {
                    editor.update(
                      () => {
                        $setSelection(current.selection?.clone() ?? null);
                      },
                      { discrete: true },
                    );
                  }
                  void shellClient.window.edit.mutate({ action });
                });
              });
              return;
            }
            composerMenuItems.find((item) => item.key === action)?.run();
          }}
        >
          <ContextMenuItem id="cut" icon={<Scissors className="size-3.5" aria-hidden="true" />} label="剪切" />
          <ContextMenuItem id="copy" icon={<Copy className="size-3.5" aria-hidden="true" />} label="复制" />
          <ContextMenuItem id="paste" icon={<ClipboardPaste className="size-3.5" aria-hidden="true" />} label="粘贴" />
          {composerMenuItems.length > 0 && <Separator />}
          {composerMenuItems.map((item) => (
            <ContextMenuItem
              key={item.key}
              id={item.key}
              variant={item.variant === 'danger' ? 'danger' : 'default'}
              icon={item.icon ?? <span className="size-3.5" />}
              label={item.label}
            />
          ))}
        </Dropdown.Menu>
      </ContextMenu>
      <SendFilesDialog
        peer={peer}
        peerName={peerName}
        files={pendingDropFiles}
        disabled={disabled}
        disabledReason={disabledReason}
        onRemove={removePendingDropFile}
        onCancel={cancelSendDroppedFiles}
        onConfirm={confirmSendDroppedFiles}
      />
      <SendVideoDialog
        peer={peer}
        peerName={peerName}
        videos={pendingDropVideos}
        disabled={disabled}
        disabledReason={disabledReason}
        onRemove={removePendingDropVideo}
        onCancel={cancelSendDroppedVideos}
        onConfirm={confirmSendDroppedVideos}
        onSendAsFiles={sendDroppedVideosAsFiles}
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

function sameViewerImage(a: GalleryItem['segment'], b: GalleryItem['segment']) {
  if (a.type !== b.type || a.summary !== b.summary) return false;
  if (a.type === 'url' && b.type === 'url') return a.url === b.url;
  if (a.type === 'image' && b.type === 'image') return a.fileId === b.fileId && a.subType === b.subType;
  if (a.type === 'market-face' && b.type === 'market-face') return a.url === b.url && a.emojiId === b.emojiId;
  return false;
}

function sameGalleryItems(a: readonly GalleryItem[], b: readonly GalleryItem[]) {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    const left = a[index];
    const right = b[index];
    if (!left || !right || left.id !== right.id || !sameViewerImage(left.segment, right.segment)) return false;
  }
  return true;
}

/** Keeps the enclosing composer `ImageViewerProvider` synced with inline images in document order. */
function ComposerImageGallerySync({ onChange }: { onChange: (items: readonly GalleryItem[]) => void }) {
  const [editor] = useLexicalComposerContext();
  const store = imagesOf(editor);
  const lastRef = useRef<readonly GalleryItem[]>([]);

  useEffect(() => {
    const sync = () => {
      const next = readComposerGalleryItems(editor, store);
      if (sameGalleryItems(lastRef.current, next)) return;
      lastRef.current = next;
      onChange(next);
    };
    sync();
    const unregisterEditor = editor.registerUpdateListener(sync);
    const unregisterStore = store.subscribe(sync);
    return () => {
      unregisterEditor();
      unregisterStore();
    };
  }, [editor, onChange, store]);

  return null;
}

/** Text with mentions, faces, and images among it: sends per the send shortcut preference, Backspace at the start or Esc drops the reply. */
export default function Composer(props: Props) {
  const [galleryItems, setGalleryItems] = useState<readonly GalleryItem[]>([]);
  // `ImageViewerProvider` wraps `LexicalExtensionComposer` so `ImageNode` decorator portals inherit it, and the editor
  // is placed by `Editor`, below the reply, rather than first in the composer.
  return (
    <ImageViewerProvider items={galleryItems} registerGlobal={false}>
      <LexicalExtensionComposer extension={composerExtension} contentEditable={null}>
        <ComposerImageGallerySync onChange={setGalleryItems} />
        <Editor {...props} />
      </LexicalExtensionComposer>
    </ImageViewerProvider>
  );
}
