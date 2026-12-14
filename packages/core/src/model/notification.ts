export type RequestState = 'pending' | 'accepted' | 'rejected' | 'default';

export type GroupRequestType = 'join-request' | 'invited-join-request';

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

export type GroupNotification =
  | {
      type: 'join-request';
      groupUin: number;
      /** 64-bit server notification sequence; stored as a string because it can exceed 2^53. */
      seq: string;
      isFiltered: boolean;
      initiatorUin: number;
      state: RequestState;
      operatorUin: number | null;
      comment: string;
    }
  | {
      type: 'invited-join-request';
      groupUin: number;
      seq: string;
      isFiltered: boolean;
      initiatorUin: number;
      targetUin: number;
      state: RequestState;
      operatorUin: number | null;
    }
  | {
      type: 'admin-change';
      groupUin: number;
      seq: string;
      targetUin: number;
      isSet: boolean;
      operatorUin: number;
    }
  | {
      type: 'kick';
      groupUin: number;
      seq: string;
      targetUin: number;
      operatorUin: number;
    }
  | {
      type: 'quit';
      groupUin: number;
      seq: string;
      targetUin: number;
    };

/** One page of group notifications returned by the server. */
export interface GroupNotificationPage {
  notifications: GroupNotification[];
  /** Sequence cursor to pass for the next older page, or null when there are no more pages. */
  nextSequence: string | null;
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
