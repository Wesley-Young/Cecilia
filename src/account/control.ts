// The control channel between the main process and an account process (`process.parentPort`). RPC from windows
// does not go through here: each window gets its own MessagePort, handed over with a `connect` message.

import type { AppErrorKind } from '@acidify/cecilia-core/errors';
import type {
  AlertDismiss,
  MailAlert,
  MessageAlert,
  RequestAlert,
  RequestAlertDismiss,
} from '@acidify/cecilia-core/model/alert';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import type { AccountConfig, AppInfoOption } from '@acidify/cecilia-core/model/settings';
import type { AccountStatus } from '@acidify/cecilia-model';

export type { AccountConfig, AccountStatus };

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
  /** Carries a MessagePort for a new RPC connection (`role` defaults to `'window'` when omitted). */
  | { type: 'connect'; role?: 'host' | 'window' | undefined }
  | { type: 'stop' }
  | { type: 'secret-result'; id: number; value?: string | undefined; error?: string }
  | { type: 'upload-local-file'; id: number; request: LocalFileUploadRequest }
  /** Syncs the desktop opt-in switch for plugin raw protocol packet send/receive at runtime. */
  | { type: 'set-protocol-packets-enabled'; enabled: boolean }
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
  | { type: 'request-alert'; alert: RequestAlert }
  | { type: 'request-alert-dismiss'; dismiss: RequestAlertDismiss }
  | { type: 'mail-alert'; alert: MailAlert }
  | { type: 'mail-alert-dismiss' }
  | ({ type: 'secret'; id: number } & SecretOperation)
  | { type: 'upload-local-file-progress'; id: number; uploaded: number; total: number }
  | { type: 'upload-local-file-result'; id: number; fileId?: string; error?: LocalFileUploadError }
  | { type: 'stopped' };
