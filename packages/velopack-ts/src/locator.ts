import { parseManifestXml } from './manifest.ts';
import { compareSemVer, parseSemVer } from './semver.ts';
import type { PackageManifest, VelopackAsset, VelopackLocator, VelopackLocatorConfig } from './types.ts';
import { ZipReader } from './zip.ts';

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

export interface LocalPackage {
  path: string;
  manifest: PackageManifest;
  size: number;
}

/** Sanitizes an asset filename to its safe basename, matching Velopack's `get_safe_filename`. */
export function safeAssetFileName(fileName: string): string {
  return basename(fileName.replace(/\\/g, '/'));
}

/** Resolves where an asset is stored inside `packagesDir`. */
export function localPackagePath(packagesDir: string, asset: Pick<VelopackAsset, 'FileName'>): string {
  return join(packagesDir, safeAssetFileName(asset.FileName));
}

/** Converts a local full package on disk to a `VelopackAsset`. */
export function localPackageToAsset(pkg: LocalPackage): VelopackAsset {
  return {
    PackageId: pkg.manifest.id,
    Version: pkg.manifest.version,
    Type: 'Full',
    FileName: basename(pkg.path),
    SHA1: '',
    SHA256: '',
    Size: pkg.size,
    NotesMarkdown: pkg.manifest.releaseNotes,
    NotesHtml: pkg.manifest.releaseNotesHtml,
  };
}

function readManifestSync(manifestPath: string): PackageManifest {
  if (!existsSync(manifestPath)) {
    throw new Error(`Manifest file does not exist: ${manifestPath}`);
  }
  const xml = readFileSync(manifestPath, 'utf8');
  return parseManifestXml(xml);
}

/** Builds a validated `VelopackLocator` from an explicit `VelopackLocatorConfig`. */
export function createLocatorFromConfig(config: VelopackLocatorConfig): VelopackLocator {
  if (!existsSync(config.UpdateExePath)) {
    throw new Error(`Update binary does not exist at expected path: ${config.UpdateExePath}`);
  }
  if (!existsSync(config.ManifestPath)) {
    throw new Error(`Manifest file does not exist at expected path: ${config.ManifestPath}`);
  }
  const manifest = readManifestSync(config.ManifestPath);
  return { paths: { ...config }, manifest };
}

function createWindowsConfigFromRoot(rootDir: string): VelopackLocatorConfig {
  return {
    RootAppDir: rootDir,
    UpdateExePath: join(rootDir, 'Update.exe'),
    PackagesDir: join(rootDir, 'packages'),
    ManifestPath: join(rootDir, 'current', 'sq.version'),
    CurrentBinaryDir: join(rootDir, 'current'),
    IsPortable: existsSync(join(rootDir, '.portable')),
  };
}

/**
 * Auto-locates the currently installed Velopack application layout from `execPath`, mirroring Velopack's
 * `locator::auto_locate_app_manifest` for macOS, Windows, and Linux AppImage.
 */
export function autoLocateApp(
  execPath = process.execPath,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): VelopackLocator {
  if (platform === 'darwin') {
    const appIdx = execPath.indexOf('.app/');
    if (appIdx === -1) {
      throw new Error(`Could not locate '.app/' in executable path: ${execPath}`);
    }
    const rootAppDir = execPath.slice(0, appIdx + 4);
    const contentsMacOs = join(rootAppDir, 'Contents', 'MacOS');
    const updateExePath = join(contentsMacOs, 'UpdateMac');
    if (!existsSync(updateExePath)) {
      throw new Error(`UpdateMac does not exist at expected path: ${updateExePath}`);
    }
    const primaryManifest = join(contentsMacOs, 'sq.version');
    const resourcesManifest = join(rootAppDir, 'Contents', 'Resources', 'sq.version');
    const manifestPath = existsSync(primaryManifest) ? primaryManifest : resourcesManifest;
    const manifest = readManifestSync(manifestPath);
    const packagesDir = join(homedir(), 'Library', 'Caches', 'velopack', manifest.id, 'packages');
    return {
      paths: {
        RootAppDir: rootAppDir,
        UpdateExePath: updateExePath,
        PackagesDir: packagesDir,
        ManifestPath: manifestPath,
        CurrentBinaryDir: contentsMacOs,
        IsPortable: true,
      },
      manifest,
    };
  }

  if (platform === 'win32') {
    const parentDir = dirname(execPath);
    if (existsSync(join(parentDir, 'Update.exe'))) {
      return createLocatorFromConfig(createWindowsConfigFromRoot(parentDir));
    }
    const lower = execPath.toLowerCase();
    const currentIdx = lower.lastIndexOf('\\current\\');
    if (currentIdx !== -1) {
      const maybeRoot = execPath.slice(0, currentIdx);
      if (existsSync(join(maybeRoot, 'Update.exe'))) {
        return createLocatorFromConfig(createWindowsConfigFromRoot(maybeRoot));
      }
    }
    throw new Error(`Could not auto-locate Velopack installation from executable path: ${execPath}`);
  }

  if (platform === 'linux') {
    const binIdx = execPath.indexOf('/usr/bin/');
    if (binIdx === -1) {
      throw new Error(`Could not locate '/usr/bin/' in executable path: ${execPath}`);
    }
    const mountDir = execPath.slice(0, binIdx);
    const contentsDir = join(mountDir, 'usr', 'bin');
    const updateExePath = join(contentsDir, 'UpdateNix');
    if (!existsSync(updateExePath)) {
      throw new Error(`UpdateNix does not exist at expected path: ${updateExePath}`);
    }
    const appImagePath = env.APPIMAGE;
    if (!appImagePath || !existsSync(appImagePath)) {
      throw new Error('APPIMAGE environment variable is not set or points to a missing file');
    }
    const manifestPath = join(contentsDir, 'sq.version');
    const manifest = readManifestSync(manifestPath);
    const packagesDir = join('/var/tmp/velopack', manifest.id, 'packages');
    return {
      paths: {
        RootAppDir: appImagePath,
        UpdateExePath: updateExePath,
        PackagesDir: packagesDir,
        ManifestPath: manifestPath,
        CurrentBinaryDir: contentsDir,
        IsPortable: true,
      },
      manifest,
    };
  }

  throw new Error(`Unsupported platform for Velopack auto-locate: ${platform}`);
}

/** Reads a `.nupkg` archive's embedded `.nuspec` manifest. */
export async function readPackageManifest(packagePath: string): Promise<PackageManifest> {
  const reader = await ZipReader.open(packagePath);
  try {
    const nuspec = reader.findEntry((entry) => entry.name.toLowerCase().endsWith('.nuspec'));
    if (!nuspec) {
      throw new Error(`No .nuspec manifest found in package: ${packagePath}`);
    }
    const bytes = await reader.readEntryBuffer(nuspec);
    return parseManifestXml(bytes.toString('utf8'));
  } finally {
    await reader.close().catch(() => {});
  }
}

/** Finds all valid `*-full.nupkg` packages inside `packagesDir`. */
export async function findLocalFullPackages(packagesDir: string): Promise<LocalPackage[]> {
  let names: string[];
  try {
    names = await readdir(packagesDir);
  } catch {
    return [];
  }

  const results: LocalPackage[] = [];
  for (const name of names) {
    if (!name.toLowerCase().endsWith('-full.nupkg')) continue;
    const fullPath = join(packagesDir, name);
    try {
      const info = await stat(fullPath);
      if (!info.isFile()) continue;
      const manifest = await readPackageManifest(fullPath);
      results.push({ path: fullPath, manifest, size: info.size });
    } catch {
      // Skip corrupt or partially written packages.
    }
  }
  return results;
}

/** Finds the highest-version valid `*-full.nupkg` inside `packagesDir`. */
export async function findLatestFullPackage(packagesDir: string): Promise<LocalPackage | null> {
  const packages = await findLocalFullPackages(packagesDir);
  let latest: LocalPackage | null = null;
  let latestVer = parseSemVer('0.0.0');
  for (const pkg of packages) {
    const ver = parseSemVer(pkg.manifest.version);
    if (!ver) continue;
    if (!latest || !latestVer || compareSemVer(ver, latestVer) > 0) {
      latest = pkg;
      latestVer = ver;
    }
  }
  return latest;
}

/**
 * Synchronous lookup of `*-full.nupkg` filenames matching a higher semver than `currentVersion` for early startup
 * checks without awaiting the full ZIP parser on every file.
 */
export function listLocalFullPackagePathsSync(packagesDir: string): string[] {
  try {
    return readdirSync(packagesDir)
      .filter((name) => name.toLowerCase().endsWith('-full.nupkg'))
      .map((name) => join(packagesDir, name))
      .filter((fullPath) => {
        try {
          return statSync(fullPath).isFile();
        } catch {
          return false;
        }
      });
  } catch {
    return [];
  }
}

/** Returns (or generates and persists) the per-install staging user ID stored in `<packagesDir>/.betaId`. */
export async function getOrCreateStagedUserId(packagesDir: string): Promise<string> {
  const betaIdPath = join(packagesDir, '.betaId');
  try {
    const existing = (await readFile(betaIdPath, 'utf8')).trim();
    if (existing) return existing;
  } catch {
    // Not created yet.
  }
  const generated = randomUUID();
  try {
    await mkdir(packagesDir, { recursive: true });
    await writeFile(betaIdPath, generated, 'utf8');
  } catch {
    // Non-fatal: still return generated ID for this session.
  }
  return generated;
}

/** Synchronous variant of `getOrCreateStagedUserId`. */
export function getOrCreateStagedUserIdSync(packagesDir: string): string {
  const betaIdPath = join(packagesDir, '.betaId');
  try {
    const existing = readFileSync(betaIdPath, 'utf8').trim();
    if (existing) return existing;
  } catch {
    // Not created yet.
  }
  const generated = randomUUID();
  try {
    mkdirSync(packagesDir, { recursive: true });
    writeFileSync(betaIdPath, generated, 'utf8');
  } catch {
    // Non-fatal.
  }
  return generated;
}
