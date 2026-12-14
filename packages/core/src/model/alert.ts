import type { AlertMentionKind, MessageAlert, Peer } from '@acidify/cecilia-plugin-sdk/model';

export type { AlertMentionKind, MessageAlert };

/** Signals the desktop shell to dismiss delivered notifications for a peer (or one specific recalled seq). */
export interface AlertDismiss {
  peer: Peer;
  /** When set, only dismiss the notification for this specific message seq; otherwise dismiss the whole peer. */
  seq?: number | undefined;
}
