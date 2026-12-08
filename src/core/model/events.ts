import type { Conversation, Friend, Group, GroupMember, GroupMsgMask, MemberRole } from './contact.ts';
import type { LoginState } from './login.ts';
import type { ChatMessage, NudgeEvent, RemoteMessage } from './message.ts';
import type { Peer } from './peer.ts';
import type { GroupReactionEvent, MessageReaction } from './reaction.ts';
import type { FileDownloadState } from './segment.ts';

/**
 * Every event on a ChatContext. `client/*` come from the ChatClient, as the server reports them; `contacts/*` and
 * `store/*` come from the plugins once they have taken the change in, and are what the interface follows.
 */
export type ChatEvents = {
  'client/login': LoginState;
  'client/message': RemoteMessage;
  'client/recall': { peer: Peer; seq: number; operatorUin: number | undefined };
  'client/nudge': NudgeEvent;
  'client/pin': { peer: Peer; pinned: boolean };
  'client/friend-dnd': { uin: number; doNotDisturb: boolean };
  'client/friend-request': undefined;
  'client/group-notification': undefined;
  'client/group-admin': { group: number; uin: number; role: Extract<MemberRole, 'admin' | 'member'> };
  'client/group-title': { group: number; uin: number; title: string };
  'client/group-member-increase': { group: number; uin: number };
  'client/group-member-decrease': { group: number; uin: number };
  'client/group-name': { group: number; name: string };
  'client/group-msg-mask': { group: number; msgMask: GroupMsgMask };
  'client/group-reaction': GroupReactionEvent;
  'client/group-essence': { group: number; seq: number; operatorUin: number; isSet: boolean };
  'contacts/updated': { friends: Friend[]; groups: Group[] };
  /** One friend's metadata changed (e.g. do-not-disturb). */
  'contacts/friend': Friend;
  /** One group's metadata changed (name, member count, or message mask). */
  'contacts/group': Group;
  /** A group's member list was fetched again. */
  'contacts/members': { group: number };
  /** One member's metadata in a loaded group changed. */
  'contacts/member': { group: number; member: GroupMember };
  /** One member left or was removed from a loaded group. */
  'contacts/member-removed': { group: number; uin: number };
  /** Friend request notifications changed on the server. */
  'contacts/friend-notifications': undefined;
  /** Group notifications changed on the server. */
  'contacts/group-notifications': undefined;
  'store/message': ChatMessage;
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
  /** File download progress, completion, or removal (null when rolled back). */
  'store/download': { key: string; state: FileDownloadState | null };
  /** A group's essence list changed on the server; cached pages for this group are out of date. */
  'store/group-essence': { group: number };
  /** The system face catalog was refreshed from the server. */
  'faces/updated': undefined;
  /** The account's favorited custom face list changed or was refreshed. */
  'faces/custom-updated': undefined;
  /** The account's owned market face packages were refreshed from the server. */
  'faces/market-packages-updated': undefined;
};
