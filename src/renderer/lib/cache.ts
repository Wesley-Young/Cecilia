import type { Conversation } from '@acidify/cecilia-core/model/contact';
import { type ChatMessage, compareMessages, noticeSegment } from '@acidify/cecilia-core/model/message';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { peerKey, samePeer } from '@acidify/cecilia-core/model/peer';
import type { MessageReaction } from '@acidify/cecilia-core/model/reaction';
import { type FileDownloadState, localImagePrefix } from '@acidify/cecilia-core/model/segment';
import type { InfiniteData } from '@tanstack/react-query';

import { resetKnownFriendCategories } from './contacts.ts';
import { clearPendingDownloads } from './download.ts';
import { emitDomainEvent, patchExtensionAccountSnapshot } from './extensions/domain-events.ts';
import { chatImageKey, clearImageCacheProgress, clearPreparedChatImages, prepareChatImage } from './image-cache.ts';
import { type ChatUpdate, type CoreOutputs, core, queryClient, shell } from './rpc.ts';
import { clearActiveUploads } from './upload.ts';
import { clearVideoCache } from './video-cache.ts';
import { clearVoiceCache } from './voice-player.ts';
import { cancelVoiceRecording } from './voice-recorder.ts';

// Every change pushed by the account process lands in the query cache here, so screens only read queries.

export const historyInput = (peer: Peer) => ({ peer: { scene: peer.scene, uin: peer.uin } });
export const historyAroundInput = (peer: Peer, seq: number) => ({ peer: { scene: peer.scene, uin: peer.uin }, seq });

type HistoryAroundData = InfiniteData<CoreOutputs['messages']['historyAround'], number | null | undefined>;

const isPeerAroundQuery = (peer: Peer) => (query: { queryKey: readonly unknown[] }) => {
  const meta = query.queryKey[1] as { input?: { peer?: Peer } } | undefined;
  return meta?.input?.peer !== undefined && samePeer(meta.input.peer, peer);
};

/** Coalesces bursts of conversation updates (active groups, login sync) into one cache write. */
const conversationBatchMs = 150;

const pendingConversations = new Map<string, Conversation>();
/** Peers this window just started sending to, so their conversation row updates without waiting for the batch. */
const urgentPeers = new Set<string>();
/** Outgoing merged-forward messages initiated by this window, keyed by local message id -> target display name. */
const watchedForwards = new Map<number, { peer: Peer; targetName: string }>();
/** Longest a message being sent is held back for its images to decode, in ms. */
const maxImageHoldMs = 300;
/** Messages being sent that wait for their images, by id, each in its latest version. */
const heldMessages = new Map<number, { message: ChatMessage; timer?: ReturnType<typeof setTimeout> }>();
const forwardFailureListeners = new Set<(event: { peer: Peer; targetName: string }) => void>();
let conversationTimer: ReturnType<typeof setTimeout> | undefined;
let lastConversationFlush = 0;

/** Tracks a newly initiated merged-forward message so background failures can be surfaced even when viewing another chat. */
export function watchOutgoingForward(messageId: number, peer: Peer, targetName: string) {
  watchedForwards.set(messageId, { peer, targetName });
}

/** Subscribes to background failure notifications for merged-forward messages started by this window. */
export function subscribeForwardFailure(listener: (event: { peer: Peer; targetName: string }) => void): () => void {
  forwardFailureListeners.add(listener);
  return () => {
    forwardFailureListeners.delete(listener);
  };
}

/** Pinned first, then newest first; the same order the account process lists them in. */
function byListOrder(a: Conversation, b: Conversation) {
  return Number(b.pinned) - Number(a.pinned) || b.time - a.time;
}

function clearPendingConversations() {
  clearTimeout(conversationTimer);
  conversationTimer = undefined;
  pendingConversations.clear();
  urgentPeers.clear();
}

function clearHeldMessages() {
  for (const entry of heldMessages.values()) clearTimeout(entry.timer);
  heldMessages.clear();
}

/**
 * Drops all per-account cached queries and transient buffers when the MessagePort reconnects (account switch or
 * process restart), so data from a previous account can never bleed into the next one.
 */
export function resetAccountCache() {
  clearPendingConversations();
  clearHeldMessages();
  watchedForwards.clear();
  clearPendingDownloads();
  clearActiveUploads();
  clearImageCacheProgress();
  clearPreparedChatImages();
  clearVoiceCache();
  cancelVoiceRecording();
  clearVideoCache();
  resetKnownFriendCategories();
  patchExtensionAccountSnapshot({ online: false, self: null, loginState: 'idle' });
  queryClient.removeQueries({ queryKey: core.contacts.pathKey() });
  queryClient.removeQueries({ queryKey: core.messages.pathKey() });
  queryClient.removeQueries({ queryKey: core.media.pathKey() });
  queryClient.removeQueries({ queryKey: chatImageKey });
  queryClient.removeQueries({ queryKey: core.faces.pathKey() });
  queryClient.removeQueries({ queryKey: core.collections.pathKey() });
  queryClient.removeQueries({ queryKey: core.mail.pathKey() });
  void queryClient.resetQueries({ queryKey: core.login.pathKey() });
  void queryClient.resetQueries({ queryKey: core.sync.pathKey() });
  void queryClient.resetQueries({ queryKey: core.conversations.pathKey() });
  void queryClient.resetQueries({ queryKey: core.settings.pathKey() });
  void queryClient.invalidateQueries({ queryKey: shell.accounts.state.queryKey() });
  void queryClient.invalidateQueries({ queryKey: shell.downloads.list.pathKey() });
  void queryClient.invalidateQueries({ queryKey: shell.downloads.entries.pathKey() });
  void queryClient.invalidateQueries({ queryKey: shell.storage.stats.queryKey() });
  void queryClient.invalidateQueries({ queryKey: shell.window.restoredChat.queryKey() });
}

function flushConversations() {
  clearTimeout(conversationTimer);
  conversationTimer = undefined;
  if (pendingConversations.size === 0) return;
  const updates = new Map(pendingConversations);
  pendingConversations.clear();
  lastConversationFlush = Date.now();
  queryClient.setQueryData(core.conversations.list.queryKey(), (list) => {
    if (!list) return list;
    const remaining = new Map(updates);
    const next = list.map((item) => {
      const key = peerKey(item.peer);
      const updated = remaining.get(key);
      if (!updated) return item;
      remaining.delete(key);
      return updated;
    });
    if (remaining.size > 0) next.push(...remaining.values());
    return next.sort(byListOrder);
  });
}

function applyConversation(conversation: Conversation) {
  const key = peerKey(conversation.peer);
  pendingConversations.set(key, conversation);
  const wasUrgent = urgentPeers.delete(key);
  const cached = queryClient.getQueryData(core.conversations.list.queryKey());
  const existing = cached?.find((item) => samePeer(item.peer, conversation.peer));
  // Marking a conversation read, pin/mute/mask/rename changes, and sending a message bypass the batch window so changes feel immediate.
  const markedRead =
    existing !== undefined &&
    (conversation.unread < existing.unread ||
      (existing.atMeSeq > 0 && conversation.atMeSeq === 0) ||
      (existing.replyMeSeq > 0 && conversation.replyMeSeq === 0) ||
      (existing.atAllSeq > 0 && conversation.atAllSeq === 0));
  const metaChanged =
    existing !== undefined &&
    (existing.pinned !== conversation.pinned ||
      existing.name !== conversation.name ||
      existing.muted !== conversation.muted ||
      existing.assistant !== conversation.assistant ||
      existing.shielded !== conversation.shielded);
  const urgentAttention =
    ((conversation.peer.scene === 'friend' || conversation.peer.scene === 'dataline') &&
      (existing === undefined
        ? conversation.time > 0
        : conversation.time > existing.time ||
          conversation.unread > existing.unread ||
          conversation.summary !== existing.summary)) ||
    conversation.atMeSeq > (existing?.atMeSeq ?? 0) ||
    conversation.replyMeSeq > (existing?.replyMeSeq ?? 0) ||
    conversation.atAllSeq > (existing?.atAllSeq ?? 0);
  const remaining = conversationBatchMs - (Date.now() - lastConversationFlush);
  if (
    wasUrgent ||
    markedRead ||
    metaChanged ||
    urgentAttention ||
    (conversationTimer === undefined && remaining <= 0)
  ) {
    flushConversations();
    return;
  }
  if (conversationTimer === undefined) {
    conversationTimer = setTimeout(flushConversations, remaining);
  }
}

function applyConversationDeleted(peer: Peer) {
  const key = peerKey(peer);
  pendingConversations.delete(key);
  urgentPeers.delete(key);
  queryClient.setQueryData(core.conversations.list.queryKey(), (list) => {
    if (!list) return list;
    const next = list.filter((item) => !samePeer(item.peer, peer));
    return next.length === list.length ? list : next;
  });
}

/** The images of a message that is about to appear as being sent; they are at hand, but not decoded yet. */
function imagesToPrepare(message: ChatMessage) {
  if (!message.outgoing || message.status !== 'sending') return [];
  const fileIds = message.segments.flatMap((segment) =>
    segment.type === 'image' && segment.fileId.startsWith(localImagePrefix) ? [segment.fileId] : [],
  );
  if (fileIds.length === 0) return [];
  const history = queryClient.getQueryData(core.messages.history.infiniteQueryKey(historyInput(message.peer)));
  // Nothing is on screen before the conversation is opened, and a retried message is there already.
  if (!history || history.pages.some((page) => page.messages.some((item) => item.id === message.id))) return [];
  return fileIds;
}

/** Applies a message, a new one with images only once they can be painted, instead of flashing a placeholder. */
function receiveMessage(message: ChatMessage) {
  if (message.outgoing && (message.status === 'sending' || noticeSegment(message) !== undefined)) {
    urgentPeers.add(peerKey(message.peer));
  }
  const held = heldMessages.get(message.id);
  if (held) {
    held.message = message;
    return;
  }
  const fileIds = imagesToPrepare(message);
  if (fileIds.length === 0) {
    applyMessage(message);
    return;
  }
  const entry: { message: ChatMessage; timer?: ReturnType<typeof setTimeout> } = { message };
  heldMessages.set(message.id, entry);
  const release = () => {
    // Already released, deleted, or from an account that is no longer active.
    if (heldMessages.get(message.id) !== entry) return;
    clearTimeout(entry.timer);
    heldMessages.delete(message.id);
    applyMessage(entry.message);
  };
  entry.timer = setTimeout(release, maxImageHoldMs);
  void Promise.allSettled(fileIds.map(prepareChatImage)).then(release);
}

function applyMessage(message: ChatMessage) {
  const watchedForward = watchedForwards.get(message.id);
  if (watchedForward && message.status !== 'sending') {
    watchedForwards.delete(message.id);
    if (message.status === 'failed') {
      for (const listener of forwardFailureListeners) listener(watchedForward);
    }
  }
  queryClient.setQueryData(core.messages.history.infiniteQueryKey(historyInput(message.peer)), (data) => {
    // Nothing to update until the conversation is opened; it loads from the store then.
    if (!data) return data;
    const [newest, ...older] = data.pages;
    if (!newest) return data;
    const foundIndex = data.pages.findIndex((page) => page.messages.some((item) => item.id === message.id));
    if (foundIndex === -1) {
      return {
        ...data,
        pages: [{ ...newest, messages: [...newest.messages, message].sort(compareMessages) }, ...older],
      };
    }
    // A retried failed message from an older page moves to the newest page once its anchor or seq catches up.
    const oldestInNewest = newest.messages[0];
    if (foundIndex > 0 && (!oldestInNewest || compareMessages(message, oldestInNewest) >= 0)) {
      const pages = data.pages.map((page, index) => {
        if (index === 0) return { ...page, messages: [...page.messages, message].sort(compareMessages) };
        if (index === foundIndex) return { ...page, messages: page.messages.filter((item) => item.id !== message.id) };
        return page;
      });
      return { ...data, pages };
    }
    const pages = data.pages.map((page, index) =>
      index === foundIndex
        ? {
            ...page,
            messages: page.messages.map((item) => (item.id === message.id ? message : item)).sort(compareMessages),
          }
        : page,
    );
    return { ...data, pages };
  });

  queryClient.setQueriesData<HistoryAroundData>(
    { queryKey: core.messages.historyAround.pathKey(), predicate: isPeerAroundQuery(message.peer) },
    (data) => {
      if (!data || data.pages.length === 0) return data;
      const foundIndex = data.pages.findIndex((page) => page.messages.some((item) => item.id === message.id));
      if (foundIndex !== -1) {
        const pages = data.pages.map((page, index) =>
          index === foundIndex
            ? {
                ...page,
                messages: page.messages.map((item) => (item.id === message.id ? message : item)).sort(compareMessages),
              }
            : page,
        );
        return { ...data, pages };
      }
      const lastIndex = data.pages.length - 1;
      const lastPage = data.pages[lastIndex];
      // Only append live messages once the anchored window has caught up to the live tail.
      if (!lastPage || lastPage.hasNewer) return data;
      const pages = data.pages.map((page, index) =>
        index === lastIndex ? { ...page, messages: [...page.messages, message].sort(compareMessages) } : page,
      );
      return { ...data, pages };
    },
  );
  if (message.seq !== null && (message.status === 'sent' || message.status === 'recalled')) {
    const matchesSearchPeer = (query: { queryKey: readonly unknown[] }) => {
      const meta = query.queryKey[1] as { input?: { peer?: Peer } } | undefined;
      return !meta?.input?.peer || samePeer(meta.input.peer, message.peer);
    };
    void queryClient.invalidateQueries({ queryKey: core.messages.search.pathKey(), predicate: matchesSearchPeer });
    void queryClient.invalidateQueries({
      queryKey: core.messages.searchActiveDates.pathKey(),
      predicate: matchesSearchPeer,
    });
    void queryClient.invalidateQueries({
      queryKey: core.messages.searchSenders.pathKey(),
      predicate: matchesSearchPeer,
    });
  }
}

function applyMessageDeleted(peer: Peer, id: number) {
  const held = heldMessages.get(id);
  if (held) {
    clearTimeout(held.timer);
    heldMessages.delete(id);
  }
  watchedForwards.delete(id);
  queryClient.setQueryData(core.messages.history.infiniteQueryKey(historyInput(peer)), (data) => {
    if (!data) return data;
    let changed = false;
    const pages = data.pages.map((page) => {
      if (!page.messages.some((item) => item.id === id)) return page;
      changed = true;
      return { ...page, messages: page.messages.filter((item) => item.id !== id) };
    });
    return changed ? { ...data, pages } : data;
  });
  queryClient.setQueriesData<HistoryAroundData>(
    { queryKey: core.messages.historyAround.pathKey(), predicate: isPeerAroundQuery(peer) },
    (data) => {
      if (!data) return data;
      let changed = false;
      const pages = data.pages.map((page) => {
        if (!page.messages.some((item) => item.id === id)) return page;
        changed = true;
        return { ...page, messages: page.messages.filter((item) => item.id !== id) };
      });
      return changed ? { ...data, pages } : data;
    },
  );
}

function applyReactions(
  peer: Peer,
  seq: number,
  reactions: MessageReaction[],
  invalidateUsers: 'all' | { code: string; type: number } | undefined,
) {
  queryClient.setQueryData(core.messages.history.infiniteQueryKey(historyInput(peer)), (data) => {
    if (!data) return data;
    let changed = false;
    const pages = data.pages.map((page) => {
      if (!page.messages.some((item) => item.seq === seq)) return page;
      changed = true;
      return {
        ...page,
        messages: page.messages.map((item) => (item.seq === seq ? { ...item, reactions } : item)),
      };
    });
    return changed ? { ...data, pages } : data;
  });
  queryClient.setQueriesData<HistoryAroundData>(
    { queryKey: core.messages.historyAround.pathKey(), predicate: isPeerAroundQuery(peer) },
    (data) => {
      if (!data) return data;
      let changed = false;
      const pages = data.pages.map((page) => {
        if (!page.messages.some((item) => item.seq === seq)) return page;
        changed = true;
        return {
          ...page,
          messages: page.messages.map((item) => (item.seq === seq ? { ...item, reactions } : item)),
        };
      });
      return changed ? { ...data, pages } : data;
    },
  );

  if (invalidateUsers === 'all') {
    void queryClient.invalidateQueries({
      queryKey: core.messages.reactionUsers.pathKey(),
      predicate: (query) => {
        const meta = query.queryKey[1] as { input?: { peer?: Peer; seq?: number } } | undefined;
        return meta?.input?.seq === seq && meta.input.peer !== undefined && samePeer(meta.input.peer, peer);
      },
    });
  } else if (invalidateUsers) {
    void queryClient.invalidateQueries({
      queryKey: core.messages.reactionUsers.queryKey({
        peer: { scene: peer.scene, uin: peer.uin },
        seq,
        code: invalidateUsers.code,
        type: invalidateUsers.type,
      }),
    });
  }
}

/** Applies a local file download update pushed by the main process to the active account's download query cache. */
export function applyDownloadUpdate(update: { accountId: string; key: string; state: FileDownloadState | null }) {
  queryClient.setQueryData(shell.downloads.list.queryKey({ accountId: update.accountId }), (current) => {
    if (!current) return current;
    if (update.state === null) {
      if (!(update.key in current)) return current;
      const { [update.key]: _, ...rest } = current;
      return rest;
    }
    return { ...current, [update.key]: update.state };
  });
  if (update.state === null || update.state.status === 'downloaded') {
    void queryClient.invalidateQueries({ queryKey: shell.downloads.entries.queryKey({ accountId: update.accountId }) });
  }
}

export function applyUpdate(update: ChatUpdate) {
  switch (update.type) {
    case 'login':
      queryClient.setQueryData(core.login.state.queryKey(), update.state);
      patchExtensionAccountSnapshot(
        update.state.kind === 'online'
          ? { online: true, self: update.state.self, loginState: update.state.kind }
          : { online: false, self: null, loginState: update.state.kind },
      );
      if (update.state.kind !== 'offline') clearPendingConversations();
      // Coming online may bring conversations and history the store did not have.
      if (update.state.kind === 'online') {
        void queryClient.invalidateQueries({ queryKey: core.conversations.list.queryKey() });
        void queryClient.invalidateQueries({ queryKey: core.contacts.friends.pathKey() });
        void queryClient.invalidateQueries({ queryKey: core.contacts.friend.pathKey() });
        void queryClient.invalidateQueries({ queryKey: core.contacts.notificationUnread.queryKey() });
        void queryClient.invalidateQueries({ queryKey: core.messages.history.pathKey() });
        void queryClient.invalidateQueries({ queryKey: core.messages.historyAround.pathKey() });
        void queryClient.invalidateQueries({ queryKey: core.messages.reactionUsers.pathKey() });
        void queryClient.invalidateQueries({ queryKey: core.messages.essence.pathKey() });
        void queryClient.invalidateQueries({ queryKey: core.media.groupFiles.pathKey() });
        void queryClient.invalidateQueries({ queryKey: core.faces.detail.pathKey() });
      } else {
        queryClient.setQueryData(core.sync.state.queryKey(), { syncing: false });
      }
      break;
    case 'sync':
      queryClient.setQueryData(core.sync.state.queryKey(), { syncing: update.syncing });
      break;
    case 'conversation':
      applyConversation(update.conversation);
      emitDomainEvent('conversation:updated', { conversation: update.conversation });
      break;
    case 'conversation-deleted':
      applyConversationDeleted(update.peer);
      emitDomainEvent('conversation:deleted', { peer: update.peer });
      break;
    case 'message':
      receiveMessage(update.message);
      if (update.message.status === 'recalled') {
        emitDomainEvent('message:recalled', { peer: update.message.peer, message: update.message });
      } else if (update.message.outgoing && update.message.status === 'sent') {
        emitDomainEvent('message:sent', { peer: update.message.peer, message: update.message });
      } else if (!update.message.outgoing && update.message.status === 'sent') {
        emitDomainEvent('message:received', { peer: update.message.peer, message: update.message });
      }
      break;
    case 'messages-synced': {
      const peerKeys = new Set(update.peers.map(peerKey));
      if (peerKeys.size === 0) break;
      const matchesPeer = (query: { queryKey: readonly unknown[] }) => {
        const meta = query.queryKey[1] as { input?: { peer?: Peer } } | undefined;
        return meta?.input?.peer !== undefined && peerKeys.has(peerKey(meta.input.peer));
      };
      void queryClient.invalidateQueries({ queryKey: core.messages.history.pathKey(), predicate: matchesPeer });
      void queryClient.invalidateQueries({ queryKey: core.messages.historyAround.pathKey(), predicate: matchesPeer });
      const matchesSearchPeer = (query: { queryKey: readonly unknown[] }) => {
        const meta = query.queryKey[1] as { input?: { peer?: Peer } } | undefined;
        return !meta?.input?.peer || peerKeys.has(peerKey(meta.input.peer));
      };
      void queryClient.invalidateQueries({ queryKey: core.messages.search.pathKey(), predicate: matchesSearchPeer });
      void queryClient.invalidateQueries({
        queryKey: core.messages.searchActiveDates.pathKey(),
        predicate: matchesSearchPeer,
      });
      void queryClient.invalidateQueries({
        queryKey: core.messages.searchSenders.pathKey(),
        predicate: matchesSearchPeer,
      });
      break;
    }
    case 'search-index':
      queryClient.setQueryData(core.messages.searchIndexState.queryKey(), update.state);
      if (!update.state.indexing) {
        void queryClient.invalidateQueries({ queryKey: core.messages.search.pathKey() });
        void queryClient.invalidateQueries({ queryKey: core.messages.searchActiveDates.pathKey() });
        void queryClient.invalidateQueries({ queryKey: core.messages.searchSenders.pathKey() });
      }
      break;
    case 'message-deleted':
      applyMessageDeleted(update.peer, update.id);
      break;
    case 'reactions':
      applyReactions(update.peer, update.seq, update.reactions, update.invalidateUsers);
      emitDomainEvent('message:reaction', {
        peer: update.peer,
        seq: update.seq,
        reactions: update.reactions,
      });
      break;
    case 'group-essence':
      void queryClient.invalidateQueries({
        queryKey: core.messages.essence.pathKey(),
        predicate: (query) => {
          const meta = query.queryKey[1] as { input?: { group?: number } } | undefined;
          return meta?.input?.group === update.group;
        },
      });
      break;
    case 'group-files':
      void queryClient.invalidateQueries({
        queryKey: core.media.groupFiles.pathKey(),
        predicate: (query) => {
          const meta = query.queryKey[1] as { input?: { group?: number } } | undefined;
          return meta?.input?.group === update.group;
        },
      });
      break;
    case 'contacts':
      if (update.scope === 'friends') {
        resetKnownFriendCategories();
        void queryClient.invalidateQueries({ queryKey: core.contacts.friends.pathKey() });
        void queryClient.invalidateQueries({ queryKey: core.contacts.friend.pathKey() });
        void queryClient.invalidateQueries({ queryKey: core.contacts.categories.pathKey() });
      } else if (update.scope === 'groups') {
        void queryClient.invalidateQueries({ queryKey: core.contacts.groups.pathKey() });
        void queryClient.invalidateQueries({ queryKey: core.contacts.group.pathKey() });
      } else {
        resetKnownFriendCategories();
        void queryClient.invalidateQueries({ queryKey: core.contacts.pathKey() });
      }
      break;
    case 'friend-categories':
      queryClient.setQueryData(core.contacts.categories.queryKey(), update.categories);
      break;
    case 'group-categories':
      queryClient.setQueryData(core.contacts.groupCategories.queryKey(), update.state);
      break;
    case 'friend':
      queryClient.setQueryData(core.contacts.friend.queryKey({ uin: update.friend.uin }), (current) =>
        current === undefined ? current : update.friend,
      );
      queryClient.setQueryData(core.contacts.friends.queryKey(), (list) => {
        if (!list) return list;
        const exists = list.some((friend) => friend.uin === update.friend.uin);
        return exists
          ? list.map((friend) => (friend.uin === update.friend.uin ? update.friend : friend))
          : [...list, update.friend];
      });
      break;
    case 'group':
      queryClient.setQueryData(core.contacts.group.queryKey({ uin: update.group.uin }), (current) =>
        current === undefined ? current : update.group,
      );
      queryClient.setQueryData(core.contacts.groups.queryKey(), (list) => {
        if (!list) return list;
        const exists = list.some((group) => group.uin === update.group.uin);
        return exists
          ? list.map((group) => (group.uin === update.group.uin ? update.group : group))
          : [...list, update.group];
      });
      break;
    case 'group-announcements':
      void queryClient.invalidateQueries({ queryKey: core.contacts.announcements.queryKey({ group: update.group }) });
      break;
    case 'members':
      void queryClient.invalidateQueries({ queryKey: core.contacts.members.queryKey({ group: update.group }) });
      break;
    case 'member-level-info':
      queryClient.setQueryData(core.contacts.memberLevelInfo.queryKey({ group: update.info.groupUin }), update.info);
      break;
    case 'member':
      queryClient.setQueryData(core.contacts.members.queryKey({ group: update.group }), (list) => {
        if (!list) return list;
        const index = list.findIndex((member) => member.uin === update.member.uin);
        if (index === -1) return [...list, update.member];
        return list.with(index, update.member);
      });
      break;
    case 'member-removed':
      queryClient.setQueryData(core.contacts.members.queryKey({ group: update.group }), (list) => {
        if (!list) return list;
        const next = list.filter((member) => member.uin !== update.uin);
        return next.length === list.length ? list : next;
      });
      break;
    case 'friend-notifications':
      void queryClient.invalidateQueries({ queryKey: core.contacts.friendNotifications.pathKey() });
      break;
    case 'group-notifications':
      void queryClient.invalidateQueries({ queryKey: core.contacts.groupNotifications.pathKey() });
      break;
    case 'notification-unread':
      queryClient.setQueryData(core.contacts.notificationUnread.queryKey(), update.unread);
      break;
    case 'faces':
      void queryClient.invalidateQueries({ queryKey: core.faces.catalog.queryKey() });
      void queryClient.invalidateQueries({ queryKey: core.faces.detail.pathKey() });
      break;
    case 'custom-faces':
      void queryClient.invalidateQueries({ queryKey: core.faces.customList.queryKey() });
      break;
    case 'mail-changed':
      void queryClient.invalidateQueries({ queryKey: core.mail.summary.pathKey() });
      void queryClient.invalidateQueries({ queryKey: core.mail.history.pathKey() });
      break;
    case 'market-faces':
      void queryClient.invalidateQueries({ queryKey: core.faces.marketPackages.queryKey() });
      void queryClient.invalidateQueries({ queryKey: core.faces.marketCatalog.queryKey() });
      void queryClient.invalidateQueries({ queryKey: core.faces.marketFaces.pathKey() });
      break;
  }
}
