import type { Peer, Scene } from '@acidify/cecilia-plugin-sdk/model';

export type { Peer, Scene };

/** A stable string key for maps and React lists. */
export function peerKey(peer: Peer): string {
  return `${peer.scene}:${peer.uin}`;
}

export function samePeer(a: Peer, b: Peer): boolean {
  return a.scene === b.scene && a.uin === b.uin;
}
