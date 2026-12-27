import {
  type CollectionFileInfo,
  type CollectionItem,
  type CollectionKind,
  type CollectionPicInfo,
  collectionTimeSeconds,
} from '@acidify/cecilia-core/model/collection';
import type { ChatMessage } from '@acidify/cecilia-core/model/message';
import { summarize, visibleSegments } from '@acidify/cecilia-core/model/segment';
import { useSyncExternalStore } from 'react';

import { fullDate, messageTime } from '@/lib/format';
import { core, queryClient } from '@/lib/rpc';

export type CollectionFilter =
  | { kind: 'all' }
  | { kind: 'type'; type: CollectionKind }
  | { kind: 'group'; groupId: number };

export type CollectionTransition = 'none' | 'up' | 'down' | 'forward' | 'back' | 'view';

export interface CollectionEditorState {
  mode: 'create' | 'edit';
  cid?: string | undefined;
  itemType?: 'text' | 'rich_media' | undefined;
  initialTitle?: string | undefined;
  initialText?: string | undefined;
  initialGroupId?: number | undefined;
  initialPics?: readonly CollectionPicInfo[] | undefined;
  initialFiles?: readonly CollectionFileInfo[] | undefined;
}

export interface CollectionsState {
  filter: CollectionFilter;
  searchQuery: string;
  selectedItem: CollectionItem | null;
  editor: CollectionEditorState | null;
  navigationSeq: number;
  restoreScrollTop: number;
  transition: CollectionTransition;
}

export const collectionKindLabels = {
  unknown: '其他',
  text: '文本',
  link: '链接',
  gallery: '图片',
  audio: '语音',
  video: '视频',
  file: '文件',
  location: '位置',
  rich_media: '笔记',
} satisfies Record<CollectionKind, string>;

export const sidebarCollectionKinds: readonly CollectionKind[] = [
  'rich_media',
  'text',
  'gallery',
  'link',
  'file',
  'video',
  'audio',
  'location',
];

export function collectionFilterKey(filter: CollectionFilter): string {
  if (filter.kind === 'all') return 'all';
  if (filter.kind === 'type') return `type:${filter.type}`;
  return `group:${filter.groupId}`;
}

export function sameCollectionFilter(a: CollectionFilter, b: CollectionFilter): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'type' && b.kind === 'type') return a.type === b.type;
  if (a.kind === 'group' && b.kind === 'group') return a.groupId === b.groupId;
  return true;
}

export function collectionDownloadKey(cid: string, fileId: string): string {
  return `collection:${cid}:${fileId}`;
}

/** Routes QQ Collection CDN image URLs through the main-process `/collection-media` proxy while preserving `data:` URIs. */
export function collectionMediaUrl(rawUrl: string, cookie?: string): string {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('data:image/')) return rawUrl;
  const params = new URLSearchParams({ url: rawUrl });
  if (cookie) params.set('cookie', cookie);
  return `/collection-media?${params.toString()}`;
}

let currentAccountUin: number | null = null;
let collectionsOpener: (() => void) | undefined;
const scrollPositions = new Map<string, number>();

let state: CollectionsState = {
  filter: { kind: 'all' },
  searchQuery: '',
  selectedItem: null,
  editor: null,
  navigationSeq: 0,
  restoreScrollTop: 0,
  transition: 'none',
};

const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function setState(next: CollectionsState) {
  state = next;
  emit();
}

export function registerCollectionsOpener(opener: () => void): () => void {
  collectionsOpener = opener;
  return () => {
    if (collectionsOpener === opener) collectionsOpener = undefined;
  };
}

export function useCollectionsState(): CollectionsState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => state,
  );
}

export function saveCollectionScrollTop(filter: CollectionFilter, scrollTop: number): void {
  scrollPositions.set(collectionFilterKey(filter), Math.max(0, scrollTop));
}

export function getCollectionScrollTop(filter: CollectionFilter): number {
  return scrollPositions.get(collectionFilterKey(filter)) ?? 0;
}

export function setCollectionsAccount(accountUin: number | null): void {
  if (accountUin === currentAccountUin) return;
  currentAccountUin = accountUin;
  scrollPositions.clear();
  setState({
    filter: { kind: 'all' },
    searchQuery: '',
    selectedItem: null,
    editor: null,
    navigationSeq: state.navigationSeq + 1,
    restoreScrollTop: 0,
    transition: 'none',
  });
}

export function selectCollectionFilter(filter: CollectionFilter, direction: 'up' | 'down' | 'view' = 'view'): void {
  if (sameCollectionFilter(state.filter, filter) && state.selectedItem === null) return;
  const restoreScrollTop = sameCollectionFilter(state.filter, filter) ? 0 : getCollectionScrollTop(filter);
  setState({
    ...state,
    filter,
    selectedItem: null,
    navigationSeq: state.navigationSeq + 1,
    restoreScrollTop,
    transition: direction,
  });
}

export function setCollectionSearchQuery(searchQuery: string): void {
  if (searchQuery === state.searchQuery) return;
  setState({ ...state, searchQuery });
}

export function openCollectionDetail(item: CollectionItem, currentScrollTop?: number): void {
  if (currentScrollTop !== undefined) saveCollectionScrollTop(state.filter, currentScrollTop);
  setState({
    ...state,
    selectedItem: item,
    navigationSeq: state.navigationSeq + 1,
    restoreScrollTop: 0,
    transition: 'forward',
  });
}

export function closeCollectionDetail(): void {
  if (!state.selectedItem) return;
  setState({
    ...state,
    selectedItem: null,
    navigationSeq: state.navigationSeq + 1,
    restoreScrollTop: getCollectionScrollTop(state.filter),
    transition: 'back',
  });
}

export function openCollectionEditor(editor: CollectionEditorState): void {
  setState({ ...state, editor });
}

export function closeCollectionEditor(): void {
  if (!state.editor) return;
  setState({ ...state, editor: null });
}

export function openCollectionsView(options?: { create?: boolean }): void {
  if (options?.create) {
    const groupId = state.filter.kind === 'group' ? state.filter.groupId : 0;
    setState({
      ...state,
      editor: { mode: 'create', initialGroupId: groupId },
    });
  }
  collectionsOpener?.();
}

export function invalidateCollectionsQueries(cid?: string): void {
  void queryClient.invalidateQueries({ queryKey: core.collections.list.pathKey() });
  void queryClient.invalidateQueries({ queryKey: core.collections.customGroups.pathKey() });
  void queryClient.invalidateQueries({ queryKey: core.collections.groupMappings.pathKey() });
  void queryClient.invalidateQueries({ queryKey: core.collections.userInfo.pathKey() });
  if (cid) {
    void queryClient.invalidateQueries({ queryKey: core.collections.detail.queryKey({ cid }) });
  }
}

/** Converts QQ Collection audio duration (milliseconds) to whole seconds for `voiceDuration`. */
export function collectionAudioSeconds(durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return 0;
  return Math.max(1, Math.round(durationMs / 1000));
}

/**
 * Resolves a rich-media collection's heading and body so that QQ's auto-generated title (equal to or a prefix of the
 * body) is never rendered twice, and untitled entries show no placeholder heading.
 */
export function resolveRichMediaHeading(
  rawTitle: string | undefined,
  rawBody: string | undefined,
): { heading: string; body: string } {
  const title = rawTitle?.trim() ?? '';
  const body = rawBody?.trim() ?? '';
  if (!title) return { heading: '', body };
  if (!body) return { heading: '', body: title };
  if (body === title || body.startsWith(title)) return { heading: '', body };
  return { heading: title, body };
}

export function collectionDisplayTime(ms: number): string {
  const seconds = collectionTimeSeconds(ms);
  return seconds > 0 ? fullDate(seconds) : '';
}

/** Whether a chat message has collectable text or media content (excluding recalled messages and grey-tip notices). */
export function canCollectMessage(message: ChatMessage): boolean {
  if (message.status === 'recalled') return false;
  const shown = visibleSegments(message.segments);
  return shown.some((segment) => {
    switch (segment.type) {
      case 'reply':
      case 'nudge':
      case 'group-member-increase':
      case 'group-mute':
      case 'group-whole-mute':
      case 'group-essence':
        return false;
      case 'text':
        return segment.text.trim().length > 0;
      default:
        return true;
    }
  });
}

/** Extracts readable plain text from one chat message for saving into QQ Collections. */
export function extractChatMessageText(message: ChatMessage, selectedText?: string): string {
  const trimmedSelection = selectedText?.trim();
  if (trimmedSelection) return trimmedSelection;
  const parts: string[] = [];
  for (const segment of message.segments) {
    if (segment.type === 'text') {
      parts.push(segment.text);
    } else if (segment.type === 'markdown') {
      parts.push(segment.content);
    } else if (segment.type === 'mention') {
      parts.push(segment.name ? `@${segment.name}` : `@${segment.uin}`);
    } else if (segment.type === 'face') {
      parts.push(segment.summary || '[表情]');
    } else if (segment.type === 'market-face') {
      parts.push(segment.summary || '[表情]');
    } else if (segment.type === 'light-app') {
      parts.push(segment.appName ? `[${segment.appName}]` : '[卡片消息]');
    } else if (segment.type === 'file') {
      parts.push(`[文件] ${segment.name}`);
    } else if (segment.type === 'image') {
      parts.push(segment.summary || '[图片]');
    } else if (segment.type === 'video') {
      parts.push('[视频]');
    } else if (segment.type === 'record') {
      parts.push('[语音]');
    } else if (segment.type === 'forward') {
      parts.push(segment.title || segment.summary || '[聊天记录]');
    }
  }
  const joined = parts.join('').trim();
  return joined || summarize(message.segments).trim();
}

/** Formats multiple selected chat messages into a structured text note for saving into QQ Collections. */
export function formatMessagesForCollection(
  conversationName: string,
  messages: readonly ChatMessage[],
): { title: string; text: string } {
  const title = conversationName ? `来自「${conversationName}」的聊天记录` : '聊天记录收藏';
  const lines = messages.map((msg) => {
    const sender = msg.sender.name || String(msg.sender.uin);
    const time = messageTime(msg.time);
    const body = extractChatMessageText(msg);
    return time ? `${sender} (${time})\n${body}` : `${sender}\n${body}`;
  });
  return { title, text: lines.join('\n\n') };
}
