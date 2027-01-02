import type { AlertDismiss, MailAlert, MessageAlert, RequestAlert, RequestAlertDismiss } from './alert.ts';
import type {
  Conversation,
  Friend,
  FriendCategory,
  Group,
  GroupCategoriesState,
  GroupMember,
  GroupMemberLevelInfo,
  GroupMsgMask,
  MemberRole,
} from './contact.ts';
import type { LoginState } from './login.ts';
import type { IncomingMail } from './mail.ts';
import type {
  ChatMessage,
  GroupEssenceEvent,
  GroupMemberIncreaseEvent,
  GroupMuteEvent,
  GroupWholeMuteEvent,
  NudgeEvent,
  RemoteDatalineMessage,
  RemoteMessage,
} from './message.ts';
import type { NotificationUnreadCounts } from './notification.ts';
import type { Peer } from './peer.ts';
import type { GroupReactionEvent, MessageReaction } from './reaction.ts';
import type { MessageSearchIndexState } from './search.ts';

export type GroupNotificationPushKind = 'join-request' | 'invited-join-request' | 'invitation' | 'disband';

/**
 * Every event on a ChatContext. `client/*` come from the ChatClient, as the server reports them; `contacts/*` and
 * `store/*` come from the plugins once they have taken the change in, and are what the interface follows.
 */
export type ChatEvents = {
  'client/login': LoginState;
  'client/mail': IncomingMail;
  'client/message': RemoteMessage;
  'client/dataline-message': RemoteDatalineMessage;
  'client/recall': { peer: Peer; seq: number; operatorUin: number | undefined };
  /** Cross-device read receipt pushed by the server; `readTime` is Unix seconds (0 when omitted or for groups). */
  'client/read': { peer: Peer; readSeq: number; readTime: number };
  'client/nudge': NudgeEvent;
  'client/pin': { peer: Peer; pinned: boolean };
  'client/friend-dnd': { uin: number; doNotDisturb: boolean };
  'client/friend-special-care': { uin: number; specialCare: boolean };
  'client/friend-categories-changed': undefined;
  'client/friend-deleted': { uin: number };
  'client/friend-request': undefined;
  'client/group-notification': { kind: GroupNotificationPushKind };
  'client/group-admin': { group: number; uin: number; role: Extract<MemberRole, 'admin' | 'member'> };
  'client/group-title': { group: number; uin: number; title: string };
  'client/group-member-increase': GroupMemberIncreaseEvent;
  'client/group-member-decrease': { group: number; uin: number };
  'client/group-mute': GroupMuteEvent;
  'client/group-whole-mute': GroupWholeMuteEvent;
  'client/group-name': { group: number; name: string };
  'client/group-msg-mask': { group: number; msgMask: GroupMsgMask };
  'client/group-reaction': GroupReactionEvent;
  'client/group-essence': GroupEssenceEvent;
  'client/group-files': { group: number };
  'contacts/updated': { friends: Friend[]; groups: Group[]; scope?: 'friends' | 'groups' };
  /** The ordered server friend category list changed or was refreshed. */
  'contacts/categories': FriendCategory[];
  /** The local group categories or group-to-category assignments changed. */
  'contacts/group-categories': GroupCategoriesState;
  /** One friend's metadata changed (e.g. do-not-disturb, special care, remark, or category). */
  'contacts/friend': Friend;
  /** One friend was deleted from the account's friend list. */
  'contacts/friend-removed': { uin: number };
  /** One non-friend peer's fallback display name was resolved from their profile. */
  'contacts/peer-name': { peer: Peer; name: string };
  /** One group's metadata changed (name, member count, or message mask). */
  'contacts/group': Group;
  /** A group's announcement list changed; cached announcements for this group are out of date. */
  'contacts/announcements': { group: number };
  /** A group's member list was fetched again. */
  'contacts/members': { group: number };
  /** A group's member level/title display settings were refreshed. */
  'contacts/member-level-info': GroupMemberLevelInfo;
  /** One member's metadata in a loaded group changed. */
  'contacts/member': { group: number; member: GroupMember };
  /** One member left or was removed from a loaded group. */
  'contacts/member-removed': { group: number; uin: number };
  /** Friend request notifications changed on the server. */
  'contacts/friend-notifications': undefined;
  /** Group notifications changed on the server. */
  'contacts/group-notifications': undefined;
  /** Unread counts of unseen actionable friend/group requests changed. */
  'contacts/notification-unread': NotificationUnreadCounts;
  /** A live incoming friend or group request qualified for a desktop OS notification. */
  'contacts/alert': RequestAlert;
  /** Delivered desktop notifications for a request scene should be dismissed. */
  'contacts/alert-dismiss': RequestAlertDismiss;
  'store/message': ChatMessage;
  /** Non-live messages landed in SQLite via RegisterProxy info sync or gap-fill; cached histories for these peers are stale. */
  'store/messages-synced': { peers: Peer[] };
  /** Background FTS5 search index backfill status changed. */
  'store/search-index': MessageSearchIndexState;
  /** Whether post-online RegisterProxy info sync (including gap-fill) is currently running. */
  'sync/state': { syncing: boolean };
  /** A locally unsent (failed or duplicate pending) message was removed; `latest` is the peer's newest remaining message. */
  'store/message-deleted': { peer: Peer; id: number; latest: ChatMessage | undefined };
  /** Reconciled reaction summaries for one group message; `invalidateUsers` tells caches which user lists went stale. */
  'store/reactions': {
    peer: Peer;
    seq: number;
    reactions: MessageReaction[];
    invalidateUsers?: 'all' | { code: string; type: number };
  };
  /** The newest server message in a loaded history page, to keep the conversation preview current. */
  'store/history-latest': ChatMessage;
  'store/conversation': Conversation;
  /** An empty unpinned conversation row was removed after its only failed message was deleted. */
  'store/conversation-deleted': { peer: Peer };
  /** A live incoming message qualified for a desktop OS notification (forwarded to the main process, not renderers). */
  'store/alert': MessageAlert;
  /** Delivered desktop notifications for a peer or specific recalled message seq should be dismissed. */
  'store/alert-dismiss': AlertDismiss;
  /** Stored mail summary or history changed (new mail, read state, or deletion). */
  'store/mail-changed': undefined;
  /** A live incoming mail qualified for a desktop OS notification (forwarded to the main process, not renderers). */
  'store/mail-alert': MailAlert;
  /** Delivered desktop mail notifications should be dismissed. */
  'store/mail-alert-dismiss': undefined;
  /** A group's essence list changed on the server; cached pages for this group are out of date. */
  'store/group-essence': { group: number };
  /** A group's shared files changed on the server; cached folder pages for this group are out of date. */
  'store/group-files': { group: number };
  /** The system face catalog was refreshed from the server. */
  'faces/updated': undefined;
  /** The account's favorited custom face list changed or was refreshed. */
  'faces/custom-updated': undefined;
  /** The account's owned market face packages were refreshed from the server. */
  'faces/market-packages-updated': undefined;
};
