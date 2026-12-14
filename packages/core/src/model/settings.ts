/** How the account logs in; kept in the account's database and edited in the interface. */
export interface AccountSettings {
  /** The account to log in as. The sign service needs it before the QR code is scanned. */
  uin: number | null;
  /** A Lagrange V2 sign service. */
  signUrl: string;
  signToken: string;
  /** Which bundled PC AppInfo to present as, such as `Linux_39038`. */
  appInfo: string;
}

/** A bundled AppInfo the account can present as. */
export interface AppInfoOption {
  id: string;
  /** OS and client version, such as `Linux 3.2.19-39038`. */
  label: string;
}

/** What the interface sees of the settings: the token is never sent back, only whether one is set. */
export interface SettingsView {
  uin: number | null;
  signUrl: string;
  hasSignToken: boolean;
  appInfo: string;
  appInfoOptions: AppInfoOption[];
}

/** Settings the account cannot log in without. */
export function isComplete(settings: AccountSettings): boolean {
  return settings.uin !== null && settings.signUrl !== '';
}

/** How a host starts an account context. Everything about logging in is in the account's own settings. */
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
