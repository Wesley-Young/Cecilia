import type { BeginFileUploadInput } from '@acidify/cecilia-core/chat-store/files';
import type {
  AlertDismiss,
  MailAlert,
  MessageAlert,
  RequestAlert,
  RequestAlertDismiss,
} from '@acidify/cecilia-core/model/alert';
import type {
  ImportAccountContext,
  ImportBatchInput,
  ImportBatchResult,
  ImportedConversationMeta,
  ImportFinalizeResult,
} from '@acidify/cecilia-core/model/import';
import type { QuickLoginCredentials } from '@acidify/cecilia-core/model/login';
import type { AccountsState, AddAccountInput } from '@acidify/cecilia-core/profiles';
import type { Http2ConnectionState, Http2ProtocolMismatch } from '@acidify/cecilia-rpc/h2-client';
import { serviceToken } from '@fraqjs/kernel';
import type { WebContents } from 'electron';

import type { AccountStatus, LocalFileUploadRequest } from '#account/control.ts';
import type { AccountsSession, BackendSession } from '#main/shell-rpc.ts';
import type { CoreRpcClient, CoreRpcSubscribeHandlers } from './core-rpc.ts';

export type { CoreRpcClient, CoreRpcSubscribeHandlers };

/** How the desktop shell connects to the active account backend. */
export type AccountBackendMode = 'local' | 'remote';

/** Live transport status of the active account backend (`'local'` when running colocated). */
export type BackendConnectionState = 'local' | Http2ConnectionState;

/** Snapshot of the desktop shell's account backend configuration and live transport state. */
export interface BackendState {
  mode: AccountBackendMode;
  /** Whether `CECILIA_REMOTE_URL` or `CECILIA_REMOTE_DEV` overrides saved settings for this session. */
  overriddenByEnv: boolean;
  /** Whether running in mock mode (backend switching is disabled in mock mode). */
  mock: boolean;
  /** Active or saved remote HTTP/2 daemon URL. */
  url: string;
  /** Whether a bearer token is currently stored for remote mode (the token itself is never returned). */
  hasToken: boolean;
  /** Whether self-signed TLS certificates are accepted for the remote endpoint. */
  insecure: boolean;
  /** Live connection state of the remote HTTP/2 session, or `'local'` in local mode. */
  connection: BackendConnectionState;
  /** Remote daemon application version reported during handshake, when connected in remote mode. */
  serverVersion?: string | undefined;
  /** Whether the connected remote daemon allows plugin raw protocol packet send/receive. */
  allowPluginProtocolPackets?: boolean | undefined;
  /** Protocol incompatibility direction reported by a 426 response, cleared once connected. */
  protocolMismatch?: Http2ProtocolMismatch | undefined;
  /** Most recent connection or authentication failure message, cleared once connected. */
  error?: string | undefined;
}

export interface TestRemoteResult {
  ok: true;
  serverVersion: string;
}

export interface TestRemoteInput {
  url: string;
  token?: string | undefined;
  /** Reuse the saved bearer token when `token` is omitted. */
  useSavedToken?: boolean | undefined;
  insecure?: boolean | undefined;
}

export type ApplyBackendInput =
  | { mode: 'local' }
  | {
      mode: 'remote';
      url: string;
      token?: string | undefined;
      clearToken?: boolean | undefined;
      insecure?: boolean | undefined;
    };

export type FileUploadProgressCallback = (uploaded: number, total: number) => void;

/**
 * Transport-agnostic chunked file upload channel to the active account backend (the slow path used when a colocated
 * direct-path upload is not available).
 */
export interface FileUploadTransport {
  begin(input: BeginFileUploadInput): Promise<{ uploadId: string }>;
  append(uploadId: string, chunk: Uint8Array): Promise<{ received: number }>;
  finish(uploadId: string, onProgress?: FileUploadProgressCallback): Promise<{ fileId: string }>;
  abort(uploadId: string): Promise<void>;
  close(): void;
}

/**
 * Transport-agnostic channel for historical chat import (local MessagePort or remote HTTP/2) to request NTQQ DB
 * decryption keys and stream normalized message batches to the active account backend.
 */
export interface HistoryImportTransport {
  getAccountContext(): Promise<ImportAccountContext>;
  requestDbKey(meta: Uint8Array): Promise<Uint8Array>;
  ingestBatch(input: ImportBatchInput): Promise<ImportBatchResult>;
  finalize(conversations?: ImportedConversationMeta[]): Promise<ImportFinalizeResult>;
  close(): void;
}

/** Desktop alert signal forwarded from the active account backend to the main process. */
export type AccountAlertEvent =
  | { kind: 'show'; profileId: string | null; alert: MessageAlert }
  | { kind: 'dismiss'; profileId: string | null; dismiss: AlertDismiss }
  | { kind: 'show-request'; profileId: string | null; alert: RequestAlert }
  | { kind: 'dismiss-request'; profileId: string | null; dismiss: RequestAlertDismiss }
  | { kind: 'show-mail'; profileId: string | null; alert: MailAlert }
  | { kind: 'dismiss-mail'; profileId: string | null };

/** Concrete local or remote backend runner managed internally by `AccountManager`. */
export interface AccountRunner extends AccountsSession {
  readonly mode: AccountBackendMode;
  start(): void;
  getStatus(): AccountStatus;
  onStatusChange(listener: (status: AccountStatus) => void): () => void;
  onAlert(listener: (event: AccountAlertEvent) => void): () => void;
  connect(window: WebContents): void;
  supportsLocalFileUpload(): boolean;
  uploadLocalFile(
    request: LocalFileUploadRequest,
    onProgress?: FileUploadProgressCallback,
  ): Promise<{ fileId: string }>;
  openFileUploadTransport(): FileUploadTransport | undefined;
  openHistoryImportTransport(): HistoryImportTransport | undefined;
  queryCore<TOutput = unknown>(path: string, input?: unknown, signal?: AbortSignal): Promise<TOutput>;
  mutateCore<TOutput = unknown>(path: string, input?: unknown, signal?: AbortSignal): Promise<TOutput>;
  subscribeCore<TData = unknown>(path: string, input: unknown, handlers: CoreRpcSubscribeHandlers<TData>): () => void;
  fetchQuickLoginCredentials(signal?: AbortSignal): Promise<QuickLoginCredentials>;
  setPluginProtocolPacketsEnabled(enabled: boolean): void;
  onSystemResume(sleepMs?: number): void;
  dispose(): Promise<void>;
}

/**
 * Host-agnostic control plane for account lifecycle, live tray/Dock status, window attachment, file upload transport,
 * and runtime switching between local (`utilityProcess`) and remote (HTTP/2 daemon) backends.
 */
export abstract class AccountBackend implements AccountRunner, BackendSession {
  static readonly token = serviceToken<AccountBackend>('cecilia/AccountBackend');

  abstract get mode(): AccountBackendMode;

  abstract start(): void;
  abstract getStatus(): AccountStatus;
  abstract onStatusChange(listener: (status: AccountStatus) => void): () => void;
  abstract onAlert(listener: (event: AccountAlertEvent) => void): () => void;

  abstract getAccountsState(): AccountsState;
  abstract onAccountsChange(listener: (state: AccountsState | null) => void): () => void;
  abstract addAccount(input: AddAccountInput): Promise<AccountsState>;
  abstract switchAccount(id: string): Promise<AccountsState>;
  abstract removeAccount(id: string): Promise<AccountsState>;

  abstract getBackendState(): BackendState;
  abstract onBackendStateChange(listener: (state: BackendState | null) => void): () => void;
  abstract testRemote(input: TestRemoteInput): Promise<TestRemoteResult>;
  abstract applyBackend(input: ApplyBackendInput): Promise<BackendState>;
  abstract reconnectRemote(): Promise<void>;

  /** Attaches a renderer window to the active account backend (and re-attaches on account or backend switch). */
  abstract connect(window: WebContents): void;

  /** Whether the active account runs colocated on this machine and accepts the zero-copy local file upload fast path. */
  abstract supportsLocalFileUpload(): boolean;

  /** Local all-in-one fast path: hands a dialog-authorized host path directly to a colocated account process. */
  abstract uploadLocalFile(
    request: LocalFileUploadRequest,
    onProgress?: FileUploadProgressCallback,
  ): Promise<{ fileId: string }>;

  /** Opens a dedicated chunked upload transport to the active account backend, or undefined when unavailable. */
  abstract openFileUploadTransport(): FileUploadTransport | undefined;

  /** Opens a dedicated history-import transport to the active account backend, or undefined when unavailable. */
  abstract openHistoryImportTransport(): HistoryImportTransport | undefined;

  /** Calls a query procedure on the active account's core router across local or remote transport. */
  abstract queryCore<TOutput = unknown>(path: string, input?: unknown, signal?: AbortSignal): Promise<TOutput>;

  /** Calls a mutation procedure on the active account's core router across local or remote transport. */
  abstract mutateCore<TOutput = unknown>(path: string, input?: unknown, signal?: AbortSignal): Promise<TOutput>;

  /**
   * Subscribes to a core-router subscription on the active account backend. Re-attaches automatically across account
   * restarts, account switches, and local/remote backend swaps, invoking `handlers.onReset` after each re-attachment.
   */
  abstract subscribeCore<TData = unknown>(
    path: string,
    input: unknown,
    handlers: CoreRpcSubscribeHandlers<TData>,
  ): () => void;

  /** Fetches fresh `0x773_0` channel cipher and `0x102a_1` clientKey from the active account backend. */
  abstract fetchQuickLoginCredentials(signal?: AbortSignal): Promise<QuickLoginCredentials>;

  /** Syncs the desktop opt-in switch for plugin raw protocol packet send/receive to the active backend. */
  abstract setPluginProtocolPacketsEnabled(enabled: boolean): void;

  /** Notifies the active backend that the host machine resumed from system sleep. */
  abstract onSystemResume(sleepMs?: number): void;

  abstract dispose(): Promise<void>;
}
