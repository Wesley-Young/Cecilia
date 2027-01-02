import type { AlertMentionKind, MessageAlert, Peer } from '@acidify/cecilia-model';

import type { NotificationScene } from './peer.ts';

export type { AlertMentionKind, MessageAlert };

/** Signals the desktop shell to dismiss delivered notifications for a peer (or one specific recalled seq). */
export interface AlertDismiss {
  peer: Peer;
  /** When set, only dismiss the notification for this specific message seq; otherwise dismiss the whole peer. */
  seq?: number | undefined;
}

export type RequestAlertKind =
  | 'friend-request'
  | 'group-join-request'
  | 'group-invited-join-request'
  | 'group-invitation';

/** A live incoming friend or group request that qualified for a desktop OS notification. */
export interface RequestAlert {
  kind: RequestAlertKind;
  scene: NotificationScene;
  /** Deduplication identifier for the request (friend `${uid}:${time}` or group `${groupUin}:${seq}`). */
  id: string;
  /** Peer whose avatar represents the notification on Windows/Linux (applicant for friend, group for group). */
  avatarPeer: Peer;
  /** Display name of the requester (or inviter for `group-invited-join-request`). */
  initiatorName: string;
  /** Display name of the invited user for `group-invited-join-request`. */
  targetName?: string | undefined;
  /** Display name of the target group for group requests. */
  groupName?: string | undefined;
  /** Verification comment or Q&A text when present. */
  comment?: string | undefined;
  /** Source text describing where a friend request came from. */
  via?: string | undefined;
}

/** Signals the desktop shell to dismiss delivered friend or group request notifications for one scene. */
export interface RequestAlertDismiss {
  scene: NotificationScene;
}

/** A live incoming QQ Mail notification that qualified for a desktop OS notification. */
export interface MailAlert {
  uin: number;
  mailId: string;
  sender: string;
  name: string;
  subject: string;
  preview: string;
}
