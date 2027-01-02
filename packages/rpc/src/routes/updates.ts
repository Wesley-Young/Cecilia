import type { ChatContext } from '@acidify/cecilia-core/context';
import type {
  Conversation,
  Friend,
  FriendCategory,
  Group,
  GroupCategoriesState,
  GroupMember,
  GroupMemberLevelInfo,
} from '@acidify/cecilia-core/model/contact';
import type { LoginState } from '@acidify/cecilia-core/model/login';
import type { ChatMessage } from '@acidify/cecilia-core/model/message';
import type { NotificationUnreadCounts } from '@acidify/cecilia-core/model/notification';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import type { MessageReaction } from '@acidify/cecilia-core/model/reaction';
import type { MessageSearchIndexState } from '@acidify/cecilia-core/model/search';

import { publicProcedure } from '../procedures.ts';

/** What the interface follows to stay current without polling. */
export type ChatUpdate =
  | { type: 'login'; state: LoginState }
  /** Whether post-online RegisterProxy info sync is currently running. */
  | { type: 'sync'; syncing: boolean }
  | { type: 'message'; message: ChatMessage }
  /** Non-live messages were synced into SQLite for these peers; cached history queries should refresh. */
  | { type: 'messages-synced'; peers: Peer[] }
  /** Background FTS5 search index backfill progress changed. */
  | { type: 'search-index'; state: MessageSearchIndexState }
  | { type: 'message-deleted'; peer: Peer; id: number }
  | {
      type: 'reactions';
      peer: Peer;
      seq: number;
      reactions: MessageReaction[];
      invalidateUsers?: 'all' | { code: string; type: number };
    }
  | { type: 'conversation'; conversation: Conversation }
  | { type: 'conversation-deleted'; peer: Peer }
  /** A group's essence list changed; cached pages for this group should refresh. */
  | { type: 'group-essence'; group: number }
  /** A group's shared file list changed; cached folder pages for this group should refresh. */
  | { type: 'group-files'; group: number }
  /** The friend and/or group lists were fetched again; contact queries are out of date. */
  | { type: 'contacts'; scope?: 'friends' | 'groups' }
  /** The ordered server friend category list changed or was refreshed. */
  | { type: 'friend-categories'; categories: FriendCategory[] }
  /** The local group categories or group-to-category assignments changed. */
  | { type: 'group-categories'; state: GroupCategoriesState }
  /** One friend's metadata changed (e.g. do-not-disturb, special care, remark, or category). */
  | { type: 'friend'; friend: Friend }
  /** One group's metadata changed (name, member count, or message mask). */
  | { type: 'group'; group: Group }
  /** A group's announcement list changed; cached announcements for this group should refresh. */
  | { type: 'group-announcements'; group: number }
  /** A group's member list was fetched again. */
  | { type: 'members'; group: number }
  /** A group's member level/title display settings were refreshed. */
  | { type: 'member-level-info'; info: GroupMemberLevelInfo }
  /** One member's metadata in a group changed. */
  | { type: 'member'; group: number; member: GroupMember }
  /** One member left or was removed from a group. */
  | { type: 'member-removed'; group: number; uin: number }
  /** Friend request notifications changed; cached notification lists should refresh. */
  | { type: 'friend-notifications' }
  /** Group notifications changed; cached notification pages should refresh. */
  | { type: 'group-notifications' }
  /** Unread counts of unseen actionable friend/group requests changed. */
  | { type: 'notification-unread'; unread: NotificationUnreadCounts }
  /** The system face catalog was refreshed; face asset queries should re-resolve. */
  | { type: 'faces' }
  /** The account's favorited custom face list was refreshed or cleared. */
  | { type: 'custom-faces' }
  /** Stored mail summary or history changed. */
  | { type: 'mail-changed' }
  /** The account's owned market face package list was refreshed. */
  | { type: 'market-faces' };

/** Subscribes a listener to every UI-facing update emitted on `ctx`; returns an unsubscribe function. */
export function subscribeChatUpdates(ctx: ChatContext, push: (update: ChatUpdate) => void): () => void {
  const unsubscribe = [
    ctx.on('client/login', (state) => push({ type: 'login', state })),
    ctx.on('sync/state', ({ syncing }) => push({ type: 'sync', syncing })),
    ctx.on('store/message', (message) => push({ type: 'message', message })),
    ctx.on('store/messages-synced', ({ peers }) => push({ type: 'messages-synced', peers })),
    ctx.on('store/search-index', (state) => push({ type: 'search-index', state })),
    ctx.on('store/message-deleted', ({ peer, id }) => push({ type: 'message-deleted', peer, id })),
    ctx.on('store/reactions', (payload) => push({ type: 'reactions', ...payload })),
    ctx.on('store/conversation', (conversation) => push({ type: 'conversation', conversation })),
    ctx.on('store/conversation-deleted', ({ peer }) => push({ type: 'conversation-deleted', peer })),
    ctx.on('store/group-essence', ({ group }) => push({ type: 'group-essence', group })),
    ctx.on('store/group-files', ({ group }) => push({ type: 'group-files', group })),
    ctx.on('contacts/updated', ({ scope }) => push(scope ? { type: 'contacts', scope } : { type: 'contacts' })),
    ctx.on('contacts/categories', (categories) => push({ type: 'friend-categories', categories })),
    ctx.on('contacts/group-categories', (state) => push({ type: 'group-categories', state })),
    ctx.on('contacts/friend', (friend) => push({ type: 'friend', friend })),
    ctx.on('contacts/group', (group) => push({ type: 'group', group })),
    ctx.on('contacts/announcements', ({ group }) => push({ type: 'group-announcements', group })),
    ctx.on('contacts/members', ({ group }) => push({ type: 'members', group })),
    ctx.on('contacts/member-level-info', (info) => push({ type: 'member-level-info', info })),
    ctx.on('contacts/member', ({ group, member }) => push({ type: 'member', group, member })),
    ctx.on('contacts/member-removed', ({ group, uin }) => push({ type: 'member-removed', group, uin })),
    ctx.on('contacts/friend-notifications', () => push({ type: 'friend-notifications' })),
    ctx.on('contacts/group-notifications', () => push({ type: 'group-notifications' })),
    ctx.on('contacts/notification-unread', (unread) => push({ type: 'notification-unread', unread })),
    ctx.on('faces/updated', () => push({ type: 'faces' })),
    ctx.on('faces/custom-updated', () => push({ type: 'custom-faces' })),
    ctx.on('store/mail-changed', () => push({ type: 'mail-changed' })),
    ctx.on('faces/market-packages-updated', () => push({ type: 'market-faces' })),
  ];
  return () => {
    for (const off of unsubscribe) off();
  };
}

/** Buffers context events into an async iterable until `signal` aborts. */
async function* listen(ctx: ChatContext, signal: AbortSignal | undefined) {
  const queue: ChatUpdate[] = [];
  let wake: (() => void) | undefined;
  const off = subscribeChatUpdates(ctx, (update) => {
    queue.push(update);
    wake?.();
  });
  const stopped = new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
  try {
    while (!signal?.aborted) {
      const update = queue.shift();
      if (update) {
        yield update;
        continue;
      }
      await Promise.race([new Promise<void>((resolve) => (wake = resolve)), stopped]);
      wake = undefined;
    }
  } finally {
    off();
  }
}

export function updateRoutes(ctx: ChatContext) {
  return {
    updates: publicProcedure.subscription(({ signal }) => listen(ctx, signal)),
  };
}
