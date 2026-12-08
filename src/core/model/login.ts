import type { SelfInfo } from './contact.ts';

export type QrCodeState = 'waiting' | 'scanned' | 'expired' | 'canceled';

/** Details when a QR login was scanned or confirmed with a different QQ account than configured. */
export interface UinMismatch {
  expectedUin: number;
  actualUin: number;
}

/** Where the account is in logging in; drives the login screen and the online status. */
export type LoginState =
  /** Nothing is happening; logging in needs the user to start it. `withSession` is whether saved credentials exist. */
  | { kind: 'idle'; withSession: boolean }
  /** The client cannot log in until it is configured, for example without a sign service. */
  | { kind: 'unconfigured'; message: string }
  /** `withSession` is whether the attempt uses a saved session; without one, a QR code is on the way. */
  | { kind: 'logging-in'; withSession: boolean }
  /** `image` is a fallback data URL; `url` is the raw QR code payload when provided by the client. */
  | { kind: 'qrcode'; image: string; url?: string; state: QrCodeState }
  | { kind: 'online'; self: SelfInfo }
  /** Lost the connection after being online; `retryAt` is when the next attempt starts, in epoch milliseconds. */
  | { kind: 'offline'; reason: string; retryAt: number | null }
  /** `withSession` is whether the attempt used a saved session, which the user can drop to scan a QR code instead. */
  | { kind: 'failed'; message: string; withSession: boolean; mismatch?: UinMismatch };

export type LoginStateKind = LoginState['kind'];
