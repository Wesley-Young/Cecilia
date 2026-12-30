/** Supported PC platforms for custom AppInfo profiles. */
export const appInfoPlatforms = ['Linux', 'Mac', 'Windows'] as const;

export type AppInfoPlatform = (typeof appInfoPlatforms)[number];

/** Sentinel `appInfo` value indicating that `customAppInfo` should be used instead of a bundled preset. */
export const customAppInfoId = 'custom';

/** User-supplied PC AppInfo fields merged over the chosen platform's latest bundled template. */
export interface CustomAppInfo {
  platform: AppInfoPlatform;
  /** Full client version including build suffix, such as `3.2.35-54395`. */
  version: string;
  /** Positive 32-bit integer SubAppId, such as `537403759`. */
  subAppId: number;
}

const maxInt32 = 2_147_483_647;
const customVersionPattern = /^\d+(?:\.\d+)+-(\d+)$/;
const httpSignUrlPattern = /^https?:\/\//i;
const fileSignUrlPattern = /^file:\/\//i;
const fileSignExtensionPattern = /\.(?:mjs|node)$/i;

/** Reports whether `value` is a `file://` local sign module URL. */
export function isFileSignUrl(value: string): boolean {
  return fileSignUrlPattern.test(value.trim());
}

/**
 * Validates a sign service URL. Accepts `http://` / `https://` Lagrange V2 sign servers, or `file://` URLs pointing
 * to a local `.mjs` ES module or `.node` native addon. Returns a validation error message, or `null` when valid.
 */
export function validateSignUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return '请填写签名服务地址';
  if (httpSignUrlPattern.test(trimmed)) {
    return URL.canParse(trimmed) ? null : '签名服务地址应以 http://、https:// 或 file:// 开头';
  }
  if (fileSignUrlPattern.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return '本地签名模块地址应为指向 .mjs 或 .node 文件的 file:// URL';
    }
    if (parsed.protocol !== 'file:' || !fileSignExtensionPattern.test(parsed.pathname)) {
      return '本地签名模块地址须指向 .mjs 或 .node 文件';
    }
    return null;
  }
  return '签名服务地址应以 http://、https:// 或 file:// 开头';
}

export function isAppInfoPlatform(value: unknown): value is AppInfoPlatform {
  return value === 'Linux' || value === 'Mac' || value === 'Windows';
}

/** Extracts the positive 32-bit integer build number (`AppClientVersion`) from a version like `3.2.35-54395`. */
export function parseAppInfoBuild(version: string): number | null {
  const match = customVersionPattern.exec(version.trim());
  if (!match) return null;
  const build = Number(match[1]);
  return Number.isSafeInteger(build) && build >= 1 && build <= maxInt32 ? build : null;
}

export function isValidSubAppId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maxInt32;
}

/** Validates and normalizes an untrusted custom AppInfo object, returning `undefined` if any field is invalid. */
export function parseCustomAppInfo(value: unknown): CustomAppInfo | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (!isAppInfoPlatform(record.platform)) return undefined;
  if (typeof record.version !== 'string') return undefined;
  const version = record.version.trim();
  if (parseAppInfoBuild(version) === null) return undefined;
  if (!isValidSubAppId(record.subAppId)) return undefined;
  return { platform: record.platform, version, subAppId: record.subAppId };
}

/** How the account logs in; kept in the account's database and edited in the interface. */
export interface AccountSettings {
  /** The account to log in as. The sign service needs it before the QR code is scanned. */
  uin: number | null;
  /** A Lagrange V2 HTTP(S) sign service URL, or a `file://` URL pointing to a local `.mjs` or `.node` module. */
  signUrl: string;
  signToken: string;
  /** Bundled PC AppInfo id (such as `Linux_39038`), or `'custom'` when using `customAppInfo`. */
  appInfo: string;
  /** User-supplied PC AppInfo fields; active when `appInfo === 'custom'`, preserved across preset switches. */
  customAppInfo?: CustomAppInfo | undefined;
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
  customAppInfo?: CustomAppInfo | undefined;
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
  /** Whether plugins are permitted to send/receive raw protocol packets on this account backend. */
  allowPluginProtocolPackets?: boolean | undefined;
}
