import type { Conversation, Friend, Group, GroupMember, MemberRole } from './contact.ts';
import type { LoginState } from './login.ts';
import type { ChatMessage, RemoteMessage } from './message.ts';
import type { Peer } from './peer.ts';
import type { FileDownloadState } from './segment.ts';

/**
 * Every event on a ChatContext. `client/*` come from the ChatClient, as the server reports them; `contacts/*` and
 * `store/*` come from the plugins once they have taken the change in, and are what the interface follows.
 */
export type ChatEvents = {
  'client/login': LoginState;
  'client/message': RemoteMessage;
  'client/recall': { peer: Peer; seq: number; operatorUin: number | undefined };
  'client/pin': { peer: Peer; pinned: boolean };
  'client/group-admin': { group: number; uin: number; role: Extract<MemberRole, 'admin' | 'member'> };
  'client/group-title': { group: number; uin: number; title: string };
  'client/group-member-increase': { group: number; uin: number };
  'client/group-member-decrease': { group: number; uin: number };
  'client/group-name': { group: number; name: string };
  'contacts/updated': { friends: Friend[]; groups: Group[] };
  /** One group's metadata changed (name or member count). */
  'contacts/group': Group;
  /** A group's member list was fetched again. */
  'contacts/members': { group: number };
  /** One member's metadata in a loaded group changed. */
  'contacts/member': { group: number; member: GroupMember };
  /** One member left or was removed from a loaded group. */
  'contacts/member-removed': { group: number; uin: number };
  'store/message': ChatMessage;
  'store/conversation': Conversation;
  /** File download progress, completion, or removal (null when rolled back). */
  'store/download': { key: string; state: FileDownloadState | null };
};
