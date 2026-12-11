// The control channel between the main process and an account process (`process.parentPort`). RPC from windows
// does not go through here: each window gets its own MessagePort, handed over with a `connect` message.

import type { AppErrorKind } from '#core/errors.ts';
import type { AlertDismiss, MessageAlert } from '#core/model/alert.ts';
import type { Peer } from '#core/model/peer.ts';
import type { AccountSettings, AppInfoOption } from '#core/model/settings.ts';

/** How the main process starts an account. Everything about logging in is in the account's own settings. */
export interface AccountConfig {
  /** Stable identifier of the active profile (`mock` or `uin-<qq>`), or null before any real account exists. */
  profileId: string | null;
  /** Holds the database and private metadata/outgoing cache of this account, or null for an unconfigured process. */
  profileDir: string | null;
  /** Local authenticated bridge URL forwarding Sign API requests through the main process's proxy session. */
  signBridgeUrl?: string;
  /** Use the mock client instead of logging in. */
  mock: boolean;
  /** Suppress periodic random mock chatter when running in mock mode. */
  mockQuiet?: boolean | undefined;
  /** Seed settings written once when starting a freshly added account profile. */
  initialSettings?: AccountSettings | undefined;
}

export type SecretOperation =
  | { op: 'get'; key: string }
  | { op: 'set'; key: string; value: string }
  | { op: 'delete'; key: string };

export interface ForwardedLog {
  level: 'debug' | 'info' | 'warn' | 'error';
  module: string;
  message: string;
  /** The error's stack, already formatted: errors do not survive the channel as objects. */
  error?: string;
  time: number;
}

/** High-level account status forwarded to the main process for the tray and Dock badge. */
export interface AccountStatus {
  login: 'online' | 'offline' | 'logging-in' | 'logged-out';
  nickname?: string | undefined;
  uin?: number | undefined;
  /** Total unread messages across unmuted conversations. */
  unread: number;
}

/**
 * Local all-in-one fast-path payload sent ONLY by the trusted main process over `parentPort` (never exposed on the
 * renderer-accessible core router). Lets a colocated account process stream a dialog-picked file directly from disk,
 * avoiding IPC chunk copying and a duplicate `.tmp` file in `outgoing-files/`. Remote account deployments do not use
 * this control message and fall back to the chunked `media.beginFileUpload`/`appendFileChunk`/`finishFileUpload` RPC.
 */
export interface LocalFileUploadRequest {
  peer: Peer;
  filePath: string;
  fileName: string;
  folderId?: string | undefined;
}

export interface LocalFileUploadError {
  kind: AppErrorKind | 'internal';
  message: string;
}

/** Main process → account process. */
export type HostMessage =
  | { type: 'init'; config: AccountConfig }
  /** Carries a MessagePort for a new RPC connection. */
  | { type: 'connect' }
  | { type: 'stop' }
  | { type: 'secret-result'; id: number; value?: string | undefined; error?: string }
  | { type: 'upload-local-file'; id: number; request: LocalFileUploadRequest }
  /** Host resumed from system sleep; `sleepMs` is the elapsed sleep duration when known. */
  | { type: 'system-resume'; sleepMs?: number | undefined };

/** Account process → main process. */
export type AccountMessage =
  | { type: 'ready'; appInfoOptions: AppInfoOption[] }
  | { type: 'failed'; error: string }
  | { type: 'log'; log: ForwardedLog }
  | { type: 'status'; status: AccountStatus }
  | { type: 'alert'; alert: MessageAlert }
  | { type: 'alert-dismiss'; dismiss: AlertDismiss }
  | ({ type: 'secret'; id: number } & SecretOperation)
  | { type: 'upload-local-file-progress'; id: number; uploaded: number; total: number }
  | { type: 'upload-local-file-result'; id: number; fileId?: string; error?: LocalFileUploadError }
  | { type: 'stopped' };
