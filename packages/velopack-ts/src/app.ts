import {
  autoLocateApp,
  createLocatorFromConfig,
  findLocalFullPackages,
  type LocalPackage,
  localPackageToAsset,
} from './locator.ts';
import { spawnApplyUpdate } from './manager.ts';
import { compareSemVer, parseSemVer, requireSemVer } from './semver.ts';
import type { VelopackLocator, VelopackLocatorConfig, VelopackLogger } from './types.ts';

import { rmSync } from 'node:fs';

type VelopackHook = (version: string) => void;

const fastCallbackFlags = new Map<string, 'after-install' | 'after-update' | 'before-update' | 'before-uninstall'>([
  ['--veloapp-install', 'after-install'],
  ['--veloapp-updated', 'after-update'],
  ['--veloapp-obsolete', 'before-update'],
  ['--veloapp-uninstall', 'before-uninstall'],
]);

/**
 * Pure-TypeScript equivalent of `VelopackApp` startup handling:
 * - Handles Windows Velopack fast-callback CLI invocations (`--veloapp-*`) and exits immediately.
 * - Optionally auto-applies a downloaded update package waiting in `packages/` on startup.
 * - Cleans up stale `*-full.nupkg` packages (preserving current + pending versions).
 */
export class VelopackApp {
  private readonly hooks = new Map<string, VelopackHook>();
  private customArgs: string[] | null = null;
  private customLocator: VelopackLocatorConfig | null = null;
  private autoApply = true;
  private logger: VelopackLogger | undefined;

  static build(): VelopackApp {
    return new VelopackApp();
  }

  onAfterInstallFastCallback(callback: VelopackHook): this {
    this.hooks.set('after-install', callback);
    return this;
  }

  onBeforeUninstallFastCallback(callback: VelopackHook): this {
    this.hooks.set('before-uninstall', callback);
    return this;
  }

  onBeforeUpdateFastCallback(callback: VelopackHook): this {
    this.hooks.set('before-update', callback);
    return this;
  }

  onAfterUpdateFastCallback(callback: VelopackHook): this {
    this.hooks.set('after-update', callback);
    return this;
  }

  onFirstRun(callback: VelopackHook): this {
    this.hooks.set('first-run', callback);
    return this;
  }

  onRestarted(callback: VelopackHook): this {
    this.hooks.set('restarted', callback);
    return this;
  }

  setArgs(args: string[]): this {
    this.customArgs = args;
    return this;
  }

  setLocator(locator: VelopackLocatorConfig): this {
    this.customLocator = locator;
    return this;
  }

  setAutoApplyOnStartup(autoApply: boolean): this {
    this.autoApply = autoApply;
    return this;
  }

  setLogger(logger: VelopackLogger): this {
    this.logger = logger;
    return this;
  }

  /**
   * Synchronous fast-callback guard that MUST run before Electron acquires single-instance locks or opens user data.
   * Returns `true` if a fast-callback flag was handled (in which case the process exits unless `VELOPACK_DEBUG` is set).
   */
  handleFastCallbacksSync(): boolean {
    const args = this.customArgs ?? process.argv.slice(1);
    if (args.length < 2) return false;
    const flag = args[0]?.toLowerCase() ?? '';
    const hookName = fastCallbackFlags.get(flag);
    if (!hookName) return false;

    const version = args[1] ?? '';
    const hook = this.hooks.get(hookName);
    if (hook && parseSemVer(version)) {
      hook(version);
    }
    if (!process.env.VELOPACK_DEBUG) {
      process.exit(0);
    }
    return true;
  }

  /**
   * Runs the full Velopack startup sequence: fast-callback check, pending update auto-apply, old package cleanup, and
   * first-run / restarted hooks.
   */
  async run(): Promise<void> {
    if (this.handleFastCallbacksSync()) return;

    let locator: VelopackLocator;
    try {
      locator = this.customLocator ? createLocatorFromConfig(this.customLocator) : autoLocateApp();
    } catch (error) {
      this.logger?.debug?.(
        `Velopack installation not detected during startup: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }

    const args = this.customArgs ?? process.argv.slice(1);
    const currentVer = requireSemVer(locator.manifest.version);
    const firstRun = 'VELOPACK_FIRSTRUN' in process.env;
    delete process.env.VELOPACK_FIRSTRUN;
    const restarted = 'VELOPACK_RESTART' in process.env;
    delete process.env.VELOPACK_RESTART;

    const localPackages = await findLocalFullPackages(locator.paths.PackagesDir);
    let latestPending: LocalPackage | null = null;
    let latestPendingVer = currentVer;
    for (const pkg of localPackages) {
      const ver = parseSemVer(pkg.manifest.version);
      if (ver && compareSemVer(ver, latestPendingVer) > 0) {
        latestPending = pkg;
        latestPendingVer = ver;
      }
    }

    if (latestPending && this.autoApply && !restarted) {
      try {
        const asset = localPackageToAsset(latestPending);
        spawnApplyUpdate(locator, latestPending.path, {
          silent: false,
          restart: true,
          restartArgs: args,
          waitPid: process.pid,
        });
        this.logger?.info?.(`Applying pending update v${asset.Version} on startup`);
        process.exit(0);
      } catch (error) {
        this.logger?.error?.('Failed to auto-apply pending update on startup', error);
      }
    }

    // Remove older full packages while keeping current and pending versions.
    const pendingVersion = latestPending ? latestPendingVer : null;
    for (const pkg of localPackages) {
      const ver = parseSemVer(pkg.manifest.version);
      if (!ver) continue;
      if (compareSemVer(ver, currentVer) === 0) continue;
      if (pendingVersion && compareSemVer(ver, pendingVersion) === 0) continue;
      try {
        rmSync(pkg.path, { force: true });
      } catch {
        // Ignore cleanup failures.
      }
    }

    if (firstRun) this.hooks.get('first-run')?.(locator.manifest.version);
    if (restarted) this.hooks.get('restarted')?.(locator.manifest.version);
  }
}
