import {
  autoLocateApp,
  createLocatorFromConfig,
  findLatestFullPackage,
  getOrCreateStagedUserId,
  localPackagePath,
  localPackageToAsset,
} from './locator.ts';
import { applyDeltaPackages } from './patch.ts';
import { compareSemVer, parseSemVer, requireSemVer } from './semver.ts';
import {
  type ApplyUpdateOptions,
  type CheckForUpdatesOptions,
  type DownloadUpdateOptions,
  isAbortError,
  throwIfAborted,
  type UpdateInfo,
  type UpdateOptions,
  type UpdateSource,
  type VelopackAsset,
  type VelopackLocator,
  type VelopackLocatorConfig,
  type VelopackLogger,
} from './types.ts';
import { ZipReader } from './zip.ts';

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const defaultChannel = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'osx' : 'linux';

async function verifyPackageChecksum(filePath: string, asset: VelopackAsset, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  const info = await stat(filePath);
  if (asset.Size > 0 && info.size !== asset.Size) {
    throw new Error(`File size mismatch for "${asset.FileName}": expected ${asset.Size}, got ${info.size}`);
  }

  const sha1 = createHash('sha1');
  const sha256 = createHash('sha256');
  const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 });
  try {
    for await (const chunk of stream) {
      throwIfAborted(signal);
      sha1.update(chunk);
      sha256.update(chunk);
    }
  } finally {
    stream.destroy();
  }

  const actualSha1 = sha1.digest('hex');
  const actualSha256 = sha256.digest('hex');

  if (asset.SHA256) {
    if (actualSha256.toLowerCase() !== asset.SHA256.toLowerCase()) {
      throw new Error(
        `SHA256 checksum mismatch for "${asset.FileName}": expected ${asset.SHA256}, got ${actualSha256}`,
      );
    }
  } else if (asset.SHA1) {
    if (actualSha1.toLowerCase() !== asset.SHA1.toLowerCase()) {
      throw new Error(`SHA1 checksum mismatch for "${asset.FileName}": expected ${asset.SHA1}, got ${actualSha1}`);
    }
  }
}

/** Spawns the platform Velopack `Update` binary detached to apply a staged package after the process exits. */
export function spawnApplyUpdate(locator: VelopackLocator, packagePath: string, options?: ApplyUpdateOptions): void {
  const silent = options?.silent ?? false;
  const restart = options?.restart ?? true;
  const restartArgs = options?.restartArgs ?? [];
  const waitPid = options?.waitPid === undefined ? process.pid : options.waitPid;

  const args: string[] = ['apply', '--package', packagePath];
  if (waitPid !== null) {
    args.push('--waitPid', String(waitPid));
  }
  if (silent) args.push('--silent');
  if (!restart) args.push('--norestart');
  args.push('--root', locator.paths.RootAppDir, '--packageDir', locator.paths.PackagesDir);
  if (restartArgs.length > 0) {
    args.push('--', ...restartArgs);
  }

  const child = spawn(locator.paths.UpdateExePath, args, {
    cwd: dirname(locator.paths.UpdateExePath),
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
}

/** Pure-TypeScript Velopack update manager: checks feeds, downloads/patches packages, and invokes `Update apply`. */
export class UpdateManager {
  private readonly source: UpdateSource;
  private readonly locator: VelopackLocator;
  private readonly allowVersionDowngrade: boolean;
  private readonly explicitChannel: string | undefined;
  private readonly maximumDeltasBeforeFallback: number;
  private readonly logger: VelopackLogger | undefined;
  private downloading = false;

  constructor(source: UpdateSource, options?: UpdateOptions, locator?: VelopackLocatorConfig) {
    this.source = source;
    this.locator = locator ? createLocatorFromConfig(locator) : autoLocateApp();
    this.allowVersionDowngrade = options?.allowVersionDowngrade ?? false;
    this.explicitChannel = options?.explicitChannel;
    this.maximumDeltasBeforeFallback =
      options?.maximumDeltasBeforeFallback === undefined || options.maximumDeltasBeforeFallback === 0
        ? 10
        : options.maximumDeltasBeforeFallback;
    this.logger = options?.logger;
  }

  getCurrentVersion(): string {
    return this.locator.manifest.version;
  }

  getAppId(): string {
    return this.locator.manifest.id;
  }

  getCurrentReleaseNotesMarkdown(): string | null {
    return this.locator.manifest.releaseNotes || null;
  }

  getCurrentReleaseNotesHtml(): string | null {
    return this.locator.manifest.releaseNotesHtml || null;
  }

  isPortable(): boolean {
    return this.locator.paths.IsPortable;
  }

  getLocator(): VelopackLocator {
    return this.locator;
  }

  private getPracticalChannel(): string {
    return this.explicitChannel || this.locator.manifest.channel || defaultChannel;
  }

  /** Returns the downloaded full package pending restart if one is newer than the currently running version. */
  async getUpdatePendingRestart(): Promise<VelopackAsset | null> {
    const latest = await findLatestFullPackage(this.locator.paths.PackagesDir);
    if (!latest) return null;
    const latestVer = parseSemVer(latest.manifest.version);
    const currentVer = requireSemVer(this.locator.manifest.version);
    if (!latestVer || compareSemVer(latestVer, currentVer) <= 0) return null;
    return localPackageToAsset(latest);
  }

  /** Checks the configured `UpdateSource` for a newer release and plans a delta strategy when available. */
  async checkForUpdates(options?: CheckForUpdatesOptions): Promise<UpdateInfo | null> {
    const signal = options?.signal;
    throwIfAborted(signal);

    const channel = this.getPracticalChannel();
    const stagedUserId = await getOrCreateStagedUserId(this.locator.paths.PackagesDir);
    const feed = await this.source.getReleaseFeed(channel, this.locator.manifest, stagedUserId, signal);
    throwIfAborted(signal);

    if (feed.Assets.length === 0) return null;

    let latestAsset: VelopackAsset | null = null;
    let latestVer = parseSemVer('0.0.0');
    for (const asset of feed.Assets) {
      if (asset.Type.toLowerCase() !== 'full') continue;
      const ver = parseSemVer(asset.Version);
      if (!ver) continue;
      if (!latestAsset || !latestVer || compareSemVer(ver, latestVer) > 0) {
        latestAsset = asset;
        latestVer = ver;
      }
    }

    if (!latestAsset || !latestVer) return null;

    const appVer = requireSemVer(this.locator.manifest.version);
    const cmp = compareSemVer(latestVer, appVer);
    const isNonDefaultChannel = channel !== this.locator.manifest.channel;

    if (cmp > 0) {
      return this.createDeltaUpdateStrategy(feed.Assets, latestAsset, latestVer);
    }
    if (cmp < 0 && this.allowVersionDowngrade) {
      return {
        TargetFullRelease: latestAsset,
        BaseRelease: null,
        DeltasToTarget: [],
        IsDowngrade: true,
      };
    }
    if (cmp === 0 && this.allowVersionDowngrade && isNonDefaultChannel) {
      return {
        TargetFullRelease: latestAsset,
        BaseRelease: null,
        DeltasToTarget: [],
        IsDowngrade: true,
      };
    }
    return null;
  }

  private async createDeltaUpdateStrategy(
    assets: readonly VelopackAsset[],
    targetFull: VelopackAsset,
    targetVer: ReturnType<typeof requireSemVer>,
  ): Promise<UpdateInfo> {
    const fullOnly: UpdateInfo = {
      TargetFullRelease: targetFull,
      BaseRelease: null,
      DeltasToTarget: [],
      IsDowngrade: false,
    };

    if (this.maximumDeltasBeforeFallback < 0) return fullOnly;

    const latestLocal = await findLatestFullPackage(this.locator.paths.PackagesDir);
    if (!latestLocal) return fullOnly;
    const localVer = parseSemVer(latestLocal.manifest.version);
    if (!localVer) return fullOnly;

    const parsedDeltas: { asset: VelopackAsset; ver: ReturnType<typeof requireSemVer> }[] = [];
    let hasMatchingTargetDelta = false;
    for (const asset of assets) {
      if (asset.Type.toLowerCase() !== 'delta') continue;
      const ver = parseSemVer(asset.Version);
      if (!ver) continue;
      if (compareSemVer(ver, targetVer) === 0) hasMatchingTargetDelta = true;
      if (compareSemVer(ver, localVer) > 0 && compareSemVer(ver, targetVer) <= 0) {
        parsedDeltas.push({ asset, ver });
      }
    }

    if (!hasMatchingTargetDelta || parsedDeltas.length === 0) return fullOnly;
    if (parsedDeltas.length > this.maximumDeltasBeforeFallback) return fullOnly;

    parsedDeltas.sort((a, b) => compareSemVer(a.ver, b.ver));
    const deltas = parsedDeltas.map((item) => item.asset);
    const totalDeltaSize = deltas.reduce((sum, item) => sum + Math.max(0, item.Size), 0);
    if (targetFull.Size > 0 && totalDeltaSize >= targetFull.Size) return fullOnly;

    return {
      TargetFullRelease: targetFull,
      BaseRelease: localPackageToAsset(latestLocal),
      DeltasToTarget: deltas,
      IsDowngrade: false,
    };
  }

  /**
   * Downloads and prepares the update into the local packages directory, applying delta patches when possible and
   * automatically falling back to a full download if delta preparation fails (unless cancelled via `signal`).
   */
  async downloadUpdate(update: UpdateInfo, options?: DownloadUpdateOptions): Promise<void> {
    const signal = options?.signal;
    const onProgress = options?.onProgress;
    throwIfAborted(signal);

    if (this.downloading) {
      throw new Error('Cannot acquire update lock: another download is already in progress');
    }
    this.downloading = true;

    const packagesDir = this.locator.paths.PackagesDir;
    const finalTargetFile = localPackagePath(packagesDir, update.TargetFullRelease);
    const partialFile = `${finalTargetFile.replace(/\.[^.]+$/, '')}.partial`;
    const createdTempFiles: string[] = [partialFile];

    try {
      await mkdir(packagesDir, { recursive: true });

      try {
        await stat(finalTargetFile);
        this.logger?.info?.(`Package already exists on disk, skipping download: ${finalTargetFile}`);
        onProgress?.(100, 'downloading');
        return;
      } catch {
        // Not downloaded yet.
      }

      const existingFiles = await readdir(packagesDir).catch(() => [] as string[]);
      const toDelete = existingFiles
        .filter((name) => name.toLowerCase().endsWith('.nupkg') || name.toLowerCase().endsWith('.partial'))
        .map((name) => join(packagesDir, name));

      const canUseDelta = update.BaseRelease !== null && update.DeltasToTarget.length > 0;
      let preparedViaDelta = false;

      if (canUseDelta && update.BaseRelease) {
        try {
          const basePath = localPackagePath(packagesDir, update.BaseRelease);
          const deltaFiles: string[] = [];
          const count = update.DeltasToTarget.length;

          for (let i = 0; i < count; i++) {
            throwIfAborted(signal);
            const delta = update.DeltasToTarget[i];
            if (!delta) continue;
            const deltaFile = localPackagePath(packagesDir, delta);
            const deltaPartial = `${deltaFile.replace(/\.[^.]+$/, '')}.partial`;
            createdTempFiles.push(deltaPartial, deltaFile);

            const rangeStart = (i / count) * 70;
            const rangeEnd = ((i + 1) / count) * 70;
            await this.source.downloadReleaseEntry(
              delta,
              deltaPartial,
              (p) => onProgress?.(Math.round(rangeStart + ((rangeEnd - rangeStart) * p) / 100), 'downloading'),
              signal,
            );
            await verifyPackageChecksum(deltaPartial, delta, signal);
            await rename(deltaPartial, deltaFile);
            deltaFiles.push(deltaFile);
            toDelete.push(deltaFile);
          }

          throwIfAborted(signal);
          onProgress?.(70, 'patching');
          await applyDeltaPackages(basePath, deltaFiles, partialFile, {
            onProgress: (p) => onProgress?.(Math.round(70 + (30 * p) / 100), 'patching'),
            signal,
            logger: this.logger,
          });
          preparedViaDelta = true;
        } catch (error) {
          if (isAbortError(error, signal)) throw error;
          this.logger?.warn?.('Delta update failed; falling back to full package download', error);
          await rm(partialFile, { force: true }).catch(() => {});
        }
      }

      if (!preparedViaDelta) {
        throwIfAborted(signal);
        await this.source.downloadReleaseEntry(
          update.TargetFullRelease,
          partialFile,
          (p) => onProgress?.(p, 'downloading'),
          signal,
        );
        await verifyPackageChecksum(partialFile, update.TargetFullRelease, signal);
      }

      throwIfAborted(signal);
      await rename(partialFile, finalTargetFile);

      // On Windows, keep Update.exe synced with the Squirrel.exe shipped inside the new package.
      if (process.platform === 'win32') {
        await this.extractWindowsUpdater(finalTargetFile, signal);
      }

      for (const oldPath of new Set(toDelete)) {
        if (oldPath === finalTargetFile) continue;
        await rm(oldPath, { force: true }).catch(() => {});
      }
    } catch (error) {
      for (const tempPath of createdTempFiles) {
        if (tempPath === finalTargetFile) continue;
        await rm(tempPath, { force: true }).catch(() => {});
      }
      throw error;
    } finally {
      this.downloading = false;
    }
  }

  private async extractWindowsUpdater(packagePath: string, signal?: AbortSignal): Promise<void> {
    try {
      const reader = await ZipReader.open(packagePath);
      try {
        const squirrel = reader.findEntry((entry) => entry.name.toLowerCase().endsWith('squirrel.exe'));
        if (!squirrel) return;
        await reader.extractEntryToFile(squirrel, this.locator.paths.UpdateExePath, signal);
      } finally {
        await reader.close().catch(() => {});
      }
    } catch (error) {
      this.logger?.warn?.('Failed to refresh Update.exe from downloaded package', error);
    }
  }

  /**
   * Launches the bundled Velopack `Update` binary to wait for this process to exit, apply the staged package, and
   * optionally restart the app. The caller should quit the app immediately afterward.
   */
  waitExitThenApplyUpdate(update: UpdateInfo | VelopackAsset, options?: ApplyUpdateOptions): void {
    const asset = 'TargetFullRelease' in update ? update.TargetFullRelease : update;
    const pkgPath = localPackagePath(this.locator.paths.PackagesDir, asset);
    spawnApplyUpdate(this.locator, pkgPath, options);
  }
}
