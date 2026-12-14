import type { SelfInfo } from './contact.ts';

export type QrCodeState = 'waiting' | 'scanned' | 'expired' | 'canceled';

/** Structured reason when the server kicks this client offline. */
export type KickReason = 'multi-instance' | 'mobile' | 'password-change' | 'low-version' | 'unknown';

/** Details of a non-reconnectable disconnect (e.g. kicked by another client), shown once on the login screen. */
export interface DisconnectNotice {
  /** Monotonic timestamp in epoch milliseconds identifying this disconnect occurrence so the UI shows its dialog once. */
  at: number;
  /** Short dialog heading from the server (`KickNT.title`) or a localized fallback. */
  title: string;
  /** Detailed disconnect reason from the server (`KickNT.tip`) or a localized fallback. */
  message: string;
  /** Structured kick category when reported by the protocol. */
  kickReason?: KickReason;
}

/** Details when a QR login was scanned or confirmed with a different QQ account than configured. */
export interface UinMismatch {
  expectedUin: number;
  actualUin: number;
}

/** Where the account is in logging in; drives the login screen and the online status. */
export type LoginState =
  /** Nothing is happening; logging in needs the user to start it. `withSession` is whether saved credentials exist. */
  | { kind: 'idle'; withSession: boolean; disconnect?: DisconnectNotice }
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

/** Server-issued credentials required to serve desktop web quick-login (`localhost.ptlogin2.qq.com`). */
export interface QuickLoginCredentials {
  uin: number;
  nickname: string;
  clientKey: string;
  keyIndex: number;
  clientKeyExpireSeconds: number;
  /** 16-byte AES-128-CBC key from `OidbSvcTrpcTcp.0x773_0`. */
  aesKey: Uint8Array;
  /** Opaque encryption context ticket from `OidbSvcTrpcTcp.0x773_0`. */
  cipherTicket: Uint8Array;
}
