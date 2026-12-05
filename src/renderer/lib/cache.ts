import type { Conversation } from '#core/model/contact.ts';
import type { ChatMessage } from '#core/model/message.ts';
import { type Peer, peerKey, samePeer } from '#core/model/peer.ts';
import type { MessageReaction } from '#core/model/reaction.ts';
import { type ChatUpdate, core, queryClient } from './rpc.ts';

// Every change pushed by the account process lands in the query cache here, so screens only read queries.

export const historyInput = (peer: Peer) => ({ peer: { scene: peer.scene, uin: peer.uin } });

/** Coalesces bursts of conversation updates (active groups, login sync) into one cache write. */
const conversationBatchMs = 150;

const pendingConversations = new Map<string, Conversation>();
/** Peers this window just started sending to, so their conversation row updates without waiting for the batch. */
const urgentPeers = new Set<string>();
let conversationTimer: ReturnType<typeof setTimeout> | undefined;
let lastConversationFlush = 0;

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

function flushConversations() {
  clearTimeout(conversationTimer);
  conversationTimer = undefined;
  if (pendingConversations.size === 0) return;
  const updates = new Map(pendingConversations);
  pendingConversations.clear();
  lastConversationFlush = Date.now();
  queryClient.setQueryData(core.conversations.list.queryKey(), (list) => {
    if (!list) return list;
    const rest = list.filter((item) => !updates.has(peerKey(item.peer)));
    return [...rest, ...updates.values()].sort(byListOrder);
  });
}

function applyConversation(conversation: Conversation) {
  const key = peerKey(conversation.peer);
  pendingConversations.set(key, conversation);
  const wasUrgent = urgentPeers.delete(key);
  const cached = queryClient.getQueryData(core.conversations.list.queryKey());
  const existing = cached?.find((item) => samePeer(item.peer, conversation.peer));
  // Marking a conversation read, pin/mute/rename changes, and sending a message bypass the batch window so changes feel immediate.
  const markedRead = existing !== undefined && existing.unread > 0 && conversation.unread === 0;
  const metaChanged =
    existing !== undefined &&
    (existing.pinned !== conversation.pinned ||
      existing.name !== conversation.name ||
      existing.muted !== conversation.muted);
  const remaining = conversationBatchMs - (Date.now() - lastConversationFlush);
  if (wasUrgent || markedRead || metaChanged || (conversationTimer === undefined && remaining <= 0)) {
    flushConversations();
    return;
  }
  if (conversationTimer === undefined) {
    conversationTimer = setTimeout(flushConversations, remaining);
  }
}

/** Sent messages without a seq sort after every other, as the store orders them. */
function byConversationOrder(a: ChatMessage, b: ChatMessage) {
  const seq = (message: ChatMessage) => message.seq ?? Number.MAX_SAFE_INTEGER;
  return seq(a) - seq(b) || a.id - b.id;
}

function applyMessage(message: ChatMessage) {
  if (message.outgoing && message.status === 'sending') urgentPeers.add(peerKey(message.peer));
  queryClient.setQueryData(core.messages.history.infiniteQueryKey(historyInput(message.peer)), (data) => {
    // Nothing to update until the conversation is opened; it loads from the store then.
    if (!data) return data;
    let found = false;
    const pages = data.pages.map((page) => {
      if (!page.messages.some((item) => item.id === message.id)) return page;
      found = true;
      return {
        ...page,
        // A sent message moves out of the unsent tail once the server assigns its seq.
        messages: page.messages.map((item) => (item.id === message.id ? message : item)).sort(byConversationOrder),
      };
    });
    const [newest, ...older] = pages;
    if (found || !newest) return { ...data, pages };
    return {
      ...data,
      pages: [{ ...newest, messages: [...newest.messages, message].sort(byConversationOrder) }, ...older],
    };
  });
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

export function applyUpdate(update: ChatUpdate) {
  switch (update.type) {
    case 'login':
      queryClient.setQueryData(core.login.state.queryKey(), update.state);
      if (update.state.kind !== 'offline') clearPendingConversations();
      // Coming online may bring conversations and history the store did not have.
      if (update.state.kind === 'online') {
        void queryClient.invalidateQueries({ queryKey: core.conversations.list.queryKey() });
        void queryClient.invalidateQueries({ queryKey: core.messages.history.pathKey() });
        void queryClient.invalidateQueries({ queryKey: core.messages.reactionUsers.pathKey() });
        void queryClient.invalidateQueries({ queryKey: core.media.downloads.queryKey() });
      }
      break;
    case 'conversation':
      applyConversation(update.conversation);
      break;
    case 'message':
      applyMessage(update.message);
      break;
    case 'reactions':
      applyReactions(update.peer, update.seq, update.reactions, update.invalidateUsers);
      break;
    case 'download':
      queryClient.setQueryData(core.media.downloads.queryKey(), (current) => {
        if (!current) return current;
        if (update.state === null) {
          if (!(update.key in current)) return current;
          const { [update.key]: _, ...rest } = current;
          return rest;
        }
        return { ...current, [update.key]: update.state };
      });
      break;
    case 'contacts':
      void queryClient.invalidateQueries({ queryKey: core.contacts.pathKey() });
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
    case 'members':
      void queryClient.invalidateQueries({ queryKey: core.contacts.members.queryKey({ group: update.group }) });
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
    case 'faces':
      void queryClient.invalidateQueries({ queryKey: core.faces.catalog.queryKey() });
      void queryClient.invalidateQueries({ queryKey: core.faces.base.pathKey() });
      void queryClient.invalidateQueries({ queryKey: core.faces.adv.pathKey() });
      break;
    case 'custom-faces':
      void queryClient.invalidateQueries({ queryKey: core.faces.customList.queryKey() });
      void queryClient.invalidateQueries({ queryKey: core.faces.customAsset.pathKey() });
      break;
  }
}
