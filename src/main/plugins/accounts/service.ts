import { serviceToken } from '@fraqjs/kernel';
import type { WebContents } from 'electron';

import type { AccountStatus, LocalFileUploadRequest } from '#account/control.ts';
import type { AccountsState, AddAccountInput } from '#account/profiles.ts';
import type { BeginFileUploadInput } from '#core/chat-store/files.ts';
import type { AccountsSession } from '#main/shell-rpc.ts';

/** How the desktop shell connects to the active account backend. */
export type AccountBackendMode = 'local' | 'remote';

/**
 * Transport-agnostic chunked file upload channel to the active account backend (the slow path used when a colocated
 * direct-path upload is not available).
 */
export interface FileUploadTransport {
  begin(input: BeginFileUploadInput): Promise<{ uploadId: string }>;
  append(uploadId: string, chunk: Uint8Array): Promise<{ received: number }>;
  finish(uploadId: string): Promise<{ fileId: string }>;
  abort(uploadId: string): Promise<void>;
  close(): void;
}

/**
 * Host-agnostic control plane for account lifecycle, live tray/Dock status, window attachment, and file upload
 * transport. Local all-in-one deployments provide `LocalAccountBackend` (fast path over `utilityProcess` +
 * `MessagePort`); future remote deployments provide a network-backed implementation under the same token.
 */
export abstract class AccountBackend implements AccountsSession {
  static readonly token = serviceToken<AccountBackend>('cecilia/AccountBackend');

  abstract readonly mode: AccountBackendMode;

  abstract start(): void;
  abstract getStatus(): AccountStatus;
  abstract onStatusChange(listener: (status: AccountStatus) => void): () => void;

  abstract getAccountsState(): AccountsState;
  abstract onAccountsChange(listener: (state: AccountsState | null) => void): () => void;
  abstract addAccount(input: AddAccountInput): Promise<AccountsState>;
  abstract switchAccount(id: string): Promise<AccountsState>;
  abstract removeAccount(id: string): Promise<AccountsState>;

  /** Attaches a renderer window to the active account backend (and re-attaches on account switch or reconnect). */
  abstract connect(window: WebContents): void;

  /** Whether the active account runs colocated on this machine and accepts the zero-copy local file upload fast path. */
  abstract supportsLocalFileUpload(): boolean;

  /** Local all-in-one fast path: hands a dialog-authorized host path directly to a colocated account process. */
  abstract uploadLocalFile(request: LocalFileUploadRequest): Promise<{ fileId: string }>;

  /** Opens a dedicated chunked upload transport to the active account backend, or undefined when unavailable. */
  abstract openFileUploadTransport(): FileUploadTransport | undefined;

  abstract dispose(): Promise<void>;
}
