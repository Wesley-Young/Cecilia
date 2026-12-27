/** Metadata discovered for a local original NTQQ account data directory. */
export interface NtqqSourceInfo {
  /** Normalized root directory (`.../nt_qq_<hash>` or the parent containing `nt_db`). */
  rootDir: string;
  /** Absolute path to `nt_msg.db`. */
  msgDbPath: string;
  /** Size of `nt_msg.db` in bytes. */
  msgDbBytes: number;
  /** HMAC algorithm declared in the `QQ_NT DB` header (e.g. `HMAC_SHA1`), defaulting to `HMAC_SHA512` when omitted. */
  hmacAlgorithm: string;
  /** Whether companion `profile_info.db` is present for UID→UIN and nickname resolution. */
  hasProfileDb: boolean;
  /** Whether companion `group_info.db` is present for group names and member cards. */
  hasGroupDb: boolean;
  /** Whether local `nt_data/` exists for offline media archiving. */
  hasMediaDir: boolean;
  /** Whether the directory matches the active signed-in account (`nt_qq_<hash>` or Windows `<uin>/nt_qq`). */
  matchesActiveAccount: boolean;
}

/** Result of auto-detecting local NTQQ data for the currently signed-in Cecilia account. */
export interface NtqqDetectResult {
  /** Signed-in account UIN, or null when offline. */
  uin: number | null;
  /** Expected directory name (`nt_qq_<hash>`) for the signed-in account, or null when offline. */
  expectedDirName: string | null;
  /** Auto-detected source matching the active account, or null if not found. */
  detected: NtqqSourceInfo | null;
  /** Reason when detection cannot proceed (e.g. not logged in or mock account). */
  unavailableReason?: string | undefined;
}

/** User-chosen options when starting a local NTQQ history import. */
export interface NtqqImportOptions {
  /** Directory or `nt_msg.db` path selected or auto-detected. */
  sourcePath: string;
  /** Import friend private chats (`c2c_msg_table`). */
  includeFriends: boolean;
  /** Import group chats (`group_msg_table`). */
  includeGroups: boolean;
  /** Import dataline chats (`dataline_msg_table`). */
  includeDataline: boolean;
  /** Copy available offline images/voices/videos from `nt_data/` into `imported-media/`. */
  importMedia: boolean;
}

export type NtqqImportPhase =
  | 'idle'
  | 'requesting-key'
  | 'decrypting'
  | 'importing-messages'
  | 'importing-media'
  | 'finalizing'
  | 'done'
  | 'cancelled'
  | 'error';

export interface NtqqImportSummary {
  totalRead: number;
  inserted: number;
  skipped: number;
  reactionsInserted: number;
  conversationsCreated: number;
  mediaImported: number;
  mediaSkipped: number;
  unresolvedSkipped: number;
}

export interface NtqqImportProgress {
  phase: NtqqImportPhase;
  /** Current step count (e.g. decrypted pages, processed messages, or archived media files). */
  current: number;
  /** Total count for the current phase, or 0 when indeterminate. */
  total: number;
  /** Human-readable status detail in Chinese. */
  detail: string;
  /** Cumulative summary counters. */
  summary: NtqqImportSummary;
  /** Error message when `phase === 'error'`. */
  error?: string | undefined;
}
