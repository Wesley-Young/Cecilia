import type { Peer } from './peer.ts';

/** Why a group message triggered a high-priority desktop alert even when the group is muted. */
export type AlertMentionKind = 'at-me' | 'reply-me' | 'at-all';

/** A live incoming message that qualifies for an OS desktop notification. */
export interface MessageAlert {
  peer: Peer;
  seq: number;
  /** Unix time in seconds. */
  time: number;
  /** Display name of the conversation (friend remark/nickname, or group name). */
  conversationName: string;
  /** Display name of the message sender. */
  senderName: string;
  senderUin: number;
  /** Summarized one-line message body without any `"sender: "` prefix. */
  body: string;
  /** Present when a group message mentions or replies to the signed-in user, or mentions @all. */
  mention?: AlertMentionKind | undefined;
}

/** Signals the desktop shell to dismiss delivered notifications for a peer (or one specific recalled seq). */
export interface AlertDismiss {
  peer: Peer;
  /** When set, only dismiss the notification for this specific message seq; otherwise dismiss the whole peer. */
  seq?: number | undefined;
}
