export type RequestState = 'pending' | 'accepted' | 'rejected' | 'ignored' | 'handled' | 'default';

export type GroupRequestType = 'join-request' | 'invited-join-request';

/** Invitation approval progress reported by QQ's `InvitationExt.waitStatus`. */
export type GroupInvitationWaitStatus = 'init' | 'wait-to-approve' | 'joined' | 'refused-by-admin' | 'auto-joined';

/** One friend request notification (incoming or outgoing). */
export interface FriendNotification {
  /** Unix time in seconds; 0 when unknown. */
  time: number;
  initiatorUin: number;
  initiatorUid: string;
  targetUin: number;
  targetUid: string;
  state: RequestState;
  comment: string;
  /** Source text describing where the request came from (e.g. a group or QQ search). */
  via: string;
  isFiltered: boolean;
}

interface GroupNotificationBase {
  groupUin: number;
  /** Group name reported by the server; may be empty when omitted. */
  groupName: string;
  /** 64-bit server notification sequence; stored as a string because it can exceed 2^53. */
  seq: string;
  /** Unix time in seconds; 0 when unknown. */
  time: number;
  isFiltered: boolean;
  /** Server-supplied risk or anti-fraud warning text; empty when none. */
  warningTips: string;
}

export type GroupNotification =
  | (GroupNotificationBase & {
      type: 'join-request';
      initiatorUin: number;
      state: RequestState;
      operatorUin: number | null;
      comment: string;
    })
  | (GroupNotificationBase & {
      type: 'invited-join-request';
      initiatorUin: number;
      targetUin: number;
      state: RequestState;
      operatorUin: number | null;
      comment: string;
      waitStatus: GroupInvitationWaitStatus | null;
    })
  | (GroupNotificationBase & {
      type: 'invitation';
      initiatorUin: number;
      state: RequestState;
      operatorUin: number | null;
      comment: string;
      waitStatus: GroupInvitationWaitStatus | null;
    })
  | (GroupNotificationBase & {
      type: 'joined';
      targetUin: number;
      byAdministrator: boolean;
      invitorUin: number | null;
      operatorUin: number | null;
      comment: string;
      waitStatus: GroupInvitationWaitStatus | null;
    })
  | (GroupNotificationBase & {
      type: 'join-request-refused';
      targetUin: number;
      operatorUin: number | null;
      comment: string;
    })
  | (GroupNotificationBase & {
      type: 'invitation-refused';
      targetUin: number;
      initiatorUin: number | null;
      comment: string;
    })
  | (GroupNotificationBase & {
      type: 'admin-change';
      targetUin: number;
      isSet: boolean;
      operatorUin: number | null;
    })
  | (GroupNotificationBase & {
      type: 'kick';
      targetUin: number;
      operatorUin: number | null;
    })
  | (GroupNotificationBase & {
      type: 'quit';
      targetUin: number;
    })
  | (GroupNotificationBase & {
      type: 'disband';
      operatorUin: number | null;
    })
  | (GroupNotificationBase & {
      type: 'transfer';
      oldOwnerUin: number;
      newOwnerUin: number;
    });

/** Group notifications that can be accepted or rejected by the signed-in user. */
export type ActionableGroupNotification = Extract<GroupNotification, { type: GroupRequestType | 'invitation' }>;

/** One page of group notifications returned by the server. */
export interface GroupNotificationPage {
  notifications: GroupNotification[];
  /** Sequence cursor to pass for the next older page, or null when there are no more pages. */
  nextSequence: string | null;
}

/** Unread counts of newly arrived, actionable pending requests per notification scene. */
export interface NotificationUnreadCounts {
  friend: number;
  group: number;
}

/** Per-account read watermarks persisted in `cecilia_settings` so seen/ignored requests never leave permanent badges. */
export interface NotificationReadCursor {
  /** Unix time in seconds of the newest regular friend notification seen; null until initialized on first sync. */
  friendSeenTime: number | null;
  /** Keys (`${initiatorUid}:${targetUid}`) already seen at `friendSeenTime` so same-second requests are not skipped. */
  friendSeenKeys: string[];
  /** 64-bit decimal sequence of the newest regular group notification seen; null until initialized on first sync. */
  groupSeenSeq: string | null;
}

/** Stable identity key for one friend notification at a given timestamp. */
export function friendRequestIdentity(item: Pick<FriendNotification, 'initiatorUid' | 'targetUid'>): string {
  return `${item.initiatorUid}:${item.targetUid}`;
}

/** Whether a regular friend notification is an incoming pending request the user can act on. */
export function isActionableFriendRequest(item: FriendNotification, selfUin: number | undefined): boolean {
  return (
    !item.isFiltered &&
    item.state === 'pending' &&
    item.initiatorUid.length > 0 &&
    (selfUin === undefined || item.initiatorUin !== selfUin)
  );
}

/** Whether a regular group notification is an incoming pending join request or invitation the user can act on. */
export function isActionableGroupRequest(
  item: GroupNotification,
  selfUin: number | undefined,
): item is ActionableGroupNotification {
  if (item.type === 'join-request') {
    return !item.isFiltered && item.state === 'pending' && (selfUin === undefined || item.initiatorUin !== selfUin);
  }
  if (item.type === 'invited-join-request') {
    return !item.isFiltered && item.state === 'pending' && (selfUin === undefined || item.targetUin !== selfUin);
  }
  if (item.type === 'invitation') {
    return (
      !item.isFiltered &&
      item.state === 'pending' &&
      (item.waitStatus === null || item.waitStatus === 'init') &&
      (selfUin === undefined || item.initiatorUin !== selfUin)
    );
  }
  return false;
}

/** Compares two decimal 64-bit sequence strings numerically; invalid strings sort as 0. */
export function compareDecimalSeq(a: string, b: string): number {
  const va = /^\d+$/.test(a) ? BigInt(a) : 0n;
  const vb = /^\d+$/.test(b) ? BigInt(b) : 0n;
  return va < vb ? -1 : va > vb ? 1 : 0;
}

/**
 * QQ's group notification `seq` is a Unix timestamp in microseconds; dividing by 1e6 yields Unix seconds.
 * Returns 0 when `seq` is not a plausible microsecond timestamp.
 */
export function groupNotificationTime(seq: string): number {
  if (!/^\d+$/.test(seq)) return 0;
  const seconds = Number(BigInt(seq) / 1_000_000n);
  return seconds >= 946_684_800 && seconds <= 4_102_444_800 ? seconds : 0;
}
