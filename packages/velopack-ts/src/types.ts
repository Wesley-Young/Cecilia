/** Fetch function compatible with both global `fetch` and Electron's `Session.fetch`. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Optional structured logger sink; callers control verbosity without flooding the event loop. */
export interface VelopackLogger {
  debug?(message: string): void;
  info?(message: string): void;
  warn?(message: string, error?: unknown): void;
  error?(message: string, error?: unknown): void;
}

/** An individual Velopack package asset in a remote feed or local packages directory. */
export interface VelopackAsset {
  PackageId: string;
  Version: string;
  Type: string;
  FileName: string;
  SHA1: string;
  SHA256: string;
  Size: number;
  NotesMarkdown: string;
  NotesHtml: string;
}

/** A remote feed of Velopack release assets (`releases.<channel>.json`). */
export interface VelopackAssetFeed {
  Assets: VelopackAsset[];
}

/** Describes an available update and its optional delta chain from the local base package. */
export interface UpdateInfo {
  TargetFullRelease: VelopackAsset;
  BaseRelease: VelopackAsset | null;
  DeltasToTarget: VelopackAsset[];
  IsDowngrade: boolean;
}

/** Paths resolved for an installed Velopack application. */
export interface VelopackLocatorConfig {
  /** Application root directory (or `.app` bundle on macOS, or `.AppImage` file path on Linux). */
  RootAppDir: string;
  /** Path to the platform `Update` binary (`Update.exe`, `UpdateMac`, or `UpdateNix`). */
  UpdateExePath: string;
  /** Directory storing downloaded `.nupkg` packages. */
  PackagesDir: string;
  /** Path to the current application's `sq.version` manifest. */
  ManifestPath: string;
  /** Directory containing the running executable. */
  CurrentBinaryDir: string;
  /** Whether the installation is portable. */
  IsPortable: boolean;
}

/** Parsed metadata from a Velopack `.nuspec` / `sq.version` manifest. */
export interface PackageManifest {
  id: string;
  version: string;
  title: string;
  authors: string;
  description: string;
  channel: string;
  mainExe: string;
  shortcutAumid: string;
  releaseNotes: string;
  releaseNotesHtml: string;
}

/** Resolved locator combining on-disk paths with the installed manifest. */
export interface VelopackLocator {
  paths: VelopackLocatorConfig;
  manifest: PackageManifest;
}

/** Options controlling `UpdateManager` behavior. */
export interface UpdateOptions {
  /** Allow updating to a lower version or switching channels at the same version. */
  allowVersionDowngrade?: boolean;
  /** Override the manifest's default update channel. */
  explicitChannel?: string;
  /** Maximum number of delta packages to apply before falling back to a full download (default `10`; `< 0` disables deltas). */
  maximumDeltasBeforeFallback?: number;
  /** Optional logger for diagnostic messages. */
  logger?: VelopackLogger;
}

/** Stage of `UpdateManager.downloadUpdate`. */
export type DownloadStage = 'downloading' | 'patching';

/** Progress callback passed to `UpdateManager.downloadUpdate`. */
export type DownloadProgressCallback = (percent: number, stage: DownloadStage) => void;

/** Options for `UpdateManager.checkForUpdates`. */
export interface CheckForUpdatesOptions {
  signal?: AbortSignal;
}

/** Options for `UpdateManager.downloadUpdate`. */
export interface DownloadUpdateOptions {
  onProgress?: DownloadProgressCallback;
  signal?: AbortSignal;
}

/** Options for `UpdateManager.waitExitThenApplyUpdate`. */
export interface ApplyUpdateOptions {
  silent?: boolean;
  restart?: boolean;
  restartArgs?: readonly string[];
  waitPid?: number | null;
}

/** Abstraction for fetching release feeds and downloading package assets. */
export interface UpdateSource {
  getReleaseFeed(
    channel: string,
    manifest: PackageManifest,
    stagedUserId: string,
    signal?: AbortSignal,
  ): Promise<VelopackAssetFeed>;
  downloadReleaseEntry(
    asset: VelopackAsset,
    localFile: string,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal,
  ): Promise<void>;
}

/** Creates a standard `AbortError` when an `AbortSignal` has no custom reason. */
export function abortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  const err = new Error(typeof reason === 'string' && reason ? reason : 'The operation was aborted');
  err.name = 'AbortError';
  return err;
}

/** Throws immediately if `signal` is already aborted. */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError(signal);
}

/** Returns whether an error represents cancellation via `AbortSignal`. */
export function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}
