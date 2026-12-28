import type { DisplayServerKind } from '#main/config.ts';
import type { BackendMode, ColorMode, TelemetryConsent } from '#main/plugins/prefs/service.ts';

export const telemetrySchemaVersion = 1;

export type TelemetryReleaseChannel = 'stable' | 'prerelease' | 'dev';
export type TelemetryPackageType = 'velopack' | 'dmg' | 'appimage' | 'portable' | 'other';
export type TelemetryPlatform = 'darwin' | 'win32' | 'linux' | 'other';
export type TelemetryArch = 'arm64' | 'x64' | 'ia32' | 'arm' | 'other';
export type TelemetryProfileBucket = '0' | '1' | '2-3' | '4+';
export type TelemetryExternalPluginBucket = '0' | '1-2' | '3-5' | '6+';
export type TelemetryErrorProcess = 'main' | 'renderer' | 'account';
export type TelemetryUpdaterStage = 'check' | 'download' | 'apply';
export type TelemetryUpdaterOutcome = 'up-to-date' | 'available' | 'ready' | 'error';

export interface TelemetryHeartbeatPayload {
  schemaVersion: typeof telemetrySchemaVersion;
  installId: string;
  app: {
    version: string;
    channel: TelemetryReleaseChannel;
    packaged: boolean;
    packageType: TelemetryPackageType;
    pluginApiVersion: number;
    h2ProtocolVersion: number;
  };
  env: {
    platform: TelemetryPlatform;
    osRelease: string;
    arch: TelemetryArch;
    electron: string;
    displayServer: DisplayServerKind;
    scaleFactor: number;
  };
  usage: {
    backendMode: BackendMode;
    profileBucket: TelemetryProfileBucket;
    colorMode: ColorMode;
    accent: string;
    enabledBundledExtensions: string[];
    externalPluginBucket: TelemetryExternalPluginBucket;
  };
}

export interface TelemetryErrorEvent {
  kind: 'error';
  ts: number;
  process: TelemetryErrorProcess;
  fingerprint: string;
  name: string;
  code?: string | undefined;
  message: string;
  stack?: string | undefined;
  count: number;
}

export interface TelemetryStartupEvent {
  kind: 'startup_timing';
  ts: number;
  bootToReadyMs: number;
  backendMode: BackendMode;
}

export interface TelemetryUpdaterEvent {
  kind: 'updater_result';
  ts: number;
  stage: TelemetryUpdaterStage;
  outcome: TelemetryUpdaterOutcome;
  targetVersion?: string | undefined;
  errorCategory?: string | undefined;
}

export interface TelemetryProcessGoneEvent {
  kind: 'process_gone';
  ts: number;
  process: 'renderer' | 'account' | 'other';
  reason: string;
  exitCode: number;
}

export type TelemetryEvent =
  | TelemetryErrorEvent
  | TelemetryStartupEvent
  | TelemetryUpdaterEvent
  | TelemetryProcessGoneEvent;

export interface TelemetryEventsBatchPayload {
  schemaVersion: typeof telemetrySchemaVersion;
  installId: string;
  appVersion: string;
  platform: TelemetryPlatform;
  events: TelemetryEvent[];
}

export interface TelemetryState {
  consent: TelemetryConsent;
  enabled: boolean;
  /** Whether actual network transmission is active (disabled in dev/mock unless overridden, or by env). */
  canTransmit: boolean;
  disabledByEnv: boolean;
  mock: boolean;
  endpoint: string;
  installId: string;
  lastSentAt: number | null;
  lastPayload: TelemetryHeartbeatPayload | null;
  previewPayload: TelemetryHeartbeatPayload;
}

export interface TelemetryReportErrorInput {
  name: string;
  message: string;
  stack?: string | undefined;
  code?: string | undefined;
}

export interface TelemetryOptions {
  stateFile: string;
  endpoint: string;
  endpointOverridden: boolean;
  disabledByEnv: boolean;
  appVersion: string;
  bootStartedAt: number;
  packaged: boolean;
  portable: boolean;
  isAppImage: boolean;
  displayServer: DisplayServerKind;
  mock: boolean;
}

export function profileBucketFor(count: number): TelemetryProfileBucket {
  if (count <= 0) return '0';
  if (count === 1) return '1';
  if (count <= 3) return '2-3';
  return '4+';
}

export function externalPluginBucketFor(count: number): TelemetryExternalPluginBucket {
  if (count <= 0) return '0';
  if (count <= 2) return '1-2';
  if (count <= 5) return '3-5';
  return '6+';
}

export function normalizePlatform(raw: NodeJS.Platform): TelemetryPlatform {
  if (raw === 'darwin' || raw === 'win32' || raw === 'linux') return raw;
  return 'other';
}

export function normalizeArch(raw: string): TelemetryArch {
  if (raw === 'arm64' || raw === 'x64' || raw === 'ia32' || raw === 'arm') return raw;
  return 'other';
}
