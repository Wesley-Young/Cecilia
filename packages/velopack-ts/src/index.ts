export { VelopackApp } from './app.ts';
export {
  autoLocateApp,
  createLocatorFromConfig,
  findLatestFullPackage,
  findLocalFullPackages,
  getOrCreateStagedUserId,
  type LocalPackage,
  localPackagePath,
  localPackageToAsset,
  readPackageManifest,
  safeAssetFileName,
} from './locator.ts';
export { spawnApplyUpdate, UpdateManager } from './manager.ts';
export { parseManifestXml } from './manifest.ts';
export { type ApplyDeltaOptions, applyDeltaPackages } from './patch.ts';
export { compareSemVer, parseSemVer, requireSemVer, type SemVer } from './semver.ts';
export {
  FileSource,
  GitHubReleasesSource,
  type GitHubReleasesSourceOptions,
  HttpSource,
  type HttpSourceOptions,
  parseAssetFeed,
} from './sources.ts';
export {
  type ApplyUpdateOptions,
  abortError,
  type CheckForUpdatesOptions,
  type DownloadProgressCallback,
  type DownloadStage,
  type DownloadUpdateOptions,
  type FetchLike,
  isAbortError,
  type PackageManifest,
  throwIfAborted,
  type UpdateInfo,
  type UpdateOptions,
  type UpdateSource,
  type VelopackAsset,
  type VelopackAssetFeed,
  type VelopackLocator,
  type VelopackLocatorConfig,
  type VelopackLogger,
} from './types.ts';
export { METHOD_DEFLATE, METHOD_STORE, type ZipEntry, ZipReader, ZipWriter } from './zip.ts';
