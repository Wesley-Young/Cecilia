import type { Peer } from './peer.ts';
import type { Segment } from './segment.ts';

/** Signed-in account metadata used by the host to locate and verify local NTQQ databases. */
export interface ImportAccountContext {
  uin: number;
  uid: string;
  nickname: string;
}

/** One `(uin, uid)` identity pair learned from local NTQQ databases. */
export interface ImportedIdentity {
  uin: number;
  uid: string;
}

/** One group message emoji reaction summary extracted from NTQQ `[40062]`. */
export interface ImportedReaction {
  code: string;
  type: number;
  count: number;
  isAdded: boolean;
}

/** One normalized historical message ready to be inserted into `cecilia_messages`. */
export interface ImportedMessage {
  peer: Peer;
  seq: number;
  time: number;
  senderUin: number;
  senderName: string;
  segments: Segment[];
  status: 'sent' | 'recalled';
  outgoing: boolean;
  clientSeq: number | null;
  random: number | null;
  recallOperatorUin: number | null;
  recallOperatorName: string | null;
  recallBySelf: boolean | null;
  reactions?: ImportedReaction[] | undefined;
}

/** Display metadata for a historical conversation when no live contact entry exists. */
export interface ImportedConversationMeta {
  peer: Peer;
  name: string;
}

/** One chunk of normalized NTQQ records ingested in a single SQLite transaction. */
export interface ImportBatchInput {
  identities?: ImportedIdentity[] | undefined;
  conversations?: ImportedConversationMeta[] | undefined;
  messages: ImportedMessage[];
}

/** Counts reported after committing one ingested batch. */
export interface ImportBatchResult {
  inserted: number;
  skipped: number;
  reactionsInserted: number;
}

/** Summary reported after finalizing an import session (conversation backfill + FTS rebuild). */
export interface ImportFinalizeResult {
  affectedPeers: number;
  conversationsCreated: number;
  ftsScheduled: boolean;
}
