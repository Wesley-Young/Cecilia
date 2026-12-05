// The control channel between the main process and an account process (`process.parentPort`). RPC from windows
// does not go through here: each window gets its own MessagePort, handed over with a `connect` message.

/** How the main process starts an account. Everything about logging in is in the account's own settings. */
export interface AccountConfig {
  /** Holds the database and media cache of this account. */
  profileDir: string;
  /** Shared cache directory for downloaded system face packages. */
  facesDir: string;
  /** Default destination for downloaded chat files (the OS Downloads folder). */
  downloadsDir: string;
  /** Local authenticated bridge URL forwarding Sign API requests through the main process's proxy session. */
  signBridgeUrl?: string;
  /** Use the mock client instead of logging in. */
  mock: boolean;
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

/** Main process → account process. */
export type HostMessage =
  | { type: 'init'; config: AccountConfig }
  /** Carries a MessagePort for a new RPC connection. */
  | { type: 'connect' }
  | { type: 'stop' }
  | { type: 'secret-result'; id: number; value?: string | undefined; error?: string };

/** Account process → main process. */
export type AccountMessage =
  | { type: 'ready' }
  | { type: 'failed'; error: string }
  | { type: 'log'; log: ForwardedLog }
  | { type: 'status'; status: AccountStatus }
  | ({ type: 'secret'; id: number } & SecretOperation)
  | { type: 'stopped' };
