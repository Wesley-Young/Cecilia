import type { GroupMsgMask } from './contact.ts';
import type { RemoteDatalineMessage, RemoteMessage } from './message.ts';

/** Incremental RegisterProxy sync cursor persisted per profile. */
export interface SyncCursor {
  c2cCookie: string | null;
  lastC2cCookie: string | null;
  /** Unix time in seconds; 0 when no friend message has been synced yet. */
  c2cLastMsgTime: number;
  /** Unix time in seconds; 0 when no group message has been synced yet. */
  groupLastMsgTime: number;
}

export interface SyncPinnedChats {
  friends: number[];
  groups: number[];
}

export interface SyncGroupNode {
  groupUin: number;
  groupName: string;
  lastMsgSeq: number;
  totalSeq: number;
  lastMsgTime: number;
  readSeq: number;
  msgMask: GroupMsgMask;
  allMsgExpired: boolean;
  noFurtherMsgs: boolean;
  serviceMaxEventSeq: number;
  needCheckSeqOnOpen: boolean;
}

export interface SyncGroupMessages {
  groupUin: number;
  beginSeq: number;
  endSeq: number;
  messages: RemoteMessage[];
}

export interface SyncFriendSession {
  peerUin: number;
  peerUid: string;
  lastMsgSeq: number;
  lastMsgTime: number;
  lastReadSeq: number;
  lastReadTime: number;
  isComplete: boolean;
  c2cType: number;
  serviceType: number;
  messages: RemoteMessage[];
}

export interface SyncFriendMessages {
  peerUin: number;
  peerUid: string;
  messages: RemoteMessage[];
}

export interface OnlineDevice {
  instanceId: number;
  clientType: number;
  newClientType: number;
  platformId: number;
  state: number;
  lockStatus: number;
  deviceName: string;
  subInfo: string;
}

export interface InfoSyncSnapshot {
  cursor: SyncCursor;
  groupNodes: SyncGroupNode[];
  groupMessages: SyncGroupMessages[];
  friendSessions: SyncFriendSession[];
  datalineMessages: RemoteDatalineMessage[];
  pinnedChats: SyncPinnedChats | null;
  onlineDevices: OnlineDevice[];
  suggestSyncInterval: number;
  groupReplenishLimit: number;
  friendListSmallSeq: number;
  friendListBigSeq: number;
  groupMsgStorageTime: number;
}

export interface GroupSyncRange {
  groupUin: number;
  beginSeq: number;
  endSeq: number;
}

export interface FriendSyncRange {
  friendUin: number;
  beginSeq: number;
  endSeq: number;
}
