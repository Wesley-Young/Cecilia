import type { InlineConfig, Plugin, UserConfig } from 'vite';

import { type ExternalPluginManifest, pluginIconFilename } from './index.ts';
import {
  type CeciliaPluginZipOptions,
  type CeciliaPluginZipPath,
  ceciliaRendererBridge,
  type PackagePluginZipResult,
  packagePluginZip,
  resolveZipTarget,
  validatePluginManifest,
  verifyDeclaredEntries,
} from './vite-core.ts';

import { existsSync, type FSWatcher, readFileSync, watch } from 'node:fs';
import { copyFile, cp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { builtinModules, createRequire } from 'node:module';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';

export interface CeciliaPluginConfigEnv {
  command: 'build' | 'dev';
  mode: string;
}

export interface CeciliaPluginMainConfig extends UserConfig {
  /**
   * Main-process source entrypoint(s):
   * - `string`: compiled to the output path declared in `manifest.json`'s `main` (defaults to `main.mjs`).
   * - `Record<string, string>`: multiple independent single-file Node bundles. Key `'main'` maps to `manifest.main`;
   *   any other key `<name>` emits `<name>.mjs` (or uses `<name>` directly when it already ends in `.mjs`/`.js`/`.cjs`).
   */
  entry: string | Readonly<Record<string, string>>;
  /** Additional module specifiers or patterns kept external in main bundles (Node builtins are always external). */
  external?: readonly (string | RegExp)[];
}

export interface CeciliaPluginRendererConfig extends UserConfig {
  /** Renderer-process source entrypoint (e.g. `'src/renderer.tsx'`). */
  entry: string;
}

export interface CeciliaPluginBuildConfig {
  /** Project root directory (defaults to the directory containing `cecilia.config.ts`, or `process.cwd()`). */
  root?: string;
  /** Path to `manifest.json` relative to `root` (default: `'manifest.json'`). */
  manifest?: string;
  /** Output directory relative to `root` (default: `'dist'`). */
  outDir?: string;
  /**
   * Emit a distributable `.zip` archive in `build` mode (default: `true` in `build`, `false` in `dev`).
   * Accepts `boolean`, a custom output path/function, or `{ includeVersion?: boolean; fileName?: ... }`.
   */
  zip?: boolean | CeciliaPluginZipPath | CeciliaPluginZipOptions;
  /** Main-process build configuration. Omit when the plugin has no `main` or ships a prebuilt static JS `main` file. */
  main?: string | CeciliaPluginMainConfig;
  /** Renderer-process build configuration. Omit for main-only or static plugins. */
  renderer?: string | CeciliaPluginRendererConfig;
  /**
   * Extra static files or directories (relative to `root`) copied into `outDir` verbatim.
   * Prebuilt files declared in `manifest.json` (`main`, `renderer`, `styles`) without a corresponding build config
   * are copied automatically when present under `root`.
   */
  copy?: readonly string[];
}

export type CeciliaPluginBuildConfigExport =
  | CeciliaPluginBuildConfig
  | ((env: CeciliaPluginConfigEnv) => CeciliaPluginBuildConfig | Promise<CeciliaPluginBuildConfig>);

/** Identity helper providing type checking and autocompletion for `cecilia.config.ts`. */
export function defineCeciliaPluginBuild(config: CeciliaPluginBuildConfigExport): CeciliaPluginBuildConfigExport {
  return config;
}

export interface CeciliaPluginBuildOptions {
  /** Working directory used to locate `cecilia.config.*` and `manifest.json` (default: `process.cwd()`). */
  cwd?: string;
  /** Explicit path to a `cecilia.config.*` file. */
  configFile?: string;
  /** Vite mode string (default: `'production'` for `build`, `'development'` for `dev`). */
  mode?: string;
  /** Explicit inline config (bypasses loading `cecilia.config.*` from disk). */
  config?: CeciliaPluginBuildConfigExport;
  /** Override `zip` output in `build` mode (pass `false` to skip `.zip` packaging). */
  zip?: boolean | CeciliaPluginZipPath | CeciliaPluginZipOptions;
}

export interface CeciliaPluginBuildResult {
  manifest: ExternalPluginManifest;
  outDir: string;
  zip?: PackagePluginZipResult;
}

export interface CeciliaPluginDevHandle {
  outDir: string;
  close(): Promise<void>;
}

interface MainBuildTarget {
  id: string;
  entryPath: string;
  outFile: string;
  format: 'es' | 'cjs';
}

interface NormalizedBuildPlan {
  root: string;
  outDir: string;
  manifestPath: string;
  mode: string;
  mainTargets: readonly MainBuildTarget[];
  mainExternal: readonly (string | RegExp)[];
  mainVite?: UserConfig;
  rendererEntry?: string;
  rendererVite?: UserConfig;
  copy: readonly string[];
  zip: false | Exclude<NonNullable<CeciliaPluginBuildConfig['zip']>, false>;
}

const defaultConfigFiles = [
  'cecilia.config.ts',
  'cecilia.config.mts',
  'cecilia.config.mjs',
  'cecilia.config.js',
  'cecilia.config.cjs',
] as const;

const jsOutputExts = new Set(['.mjs', '.js', '.cjs']);

const nodeBuiltinSet = new Set<string>([
  ...builtinModules,
  ...builtinModules.map((mod) => (mod.startsWith('node:') ? mod : `node:${mod}`)),
]);

function detectPackageType(root: string): 'module' | 'commonjs' {
  const pkgPath = join(root, 'package.json');
  try {
    const raw = JSON.parse(readFileSync(pkgPath, 'utf8')) as { type?: unknown };
    return raw.type === 'commonjs' ? 'commonjs' : 'module';
  } catch {
    return 'module';
  }
}

function inferNodeFormat(outFile: string, pkgType: 'module' | 'commonjs'): 'es' | 'cjs' {
  const ext = extname(outFile).toLowerCase();
  if (ext === '.cjs') return 'cjs';
  if (ext === '.mjs') return 'es';
  return pkgType === 'commonjs' ? 'cjs' : 'es';
}

function normalizeMainConfig(main: CeciliaPluginBuildConfig['main']): CeciliaPluginMainConfig | undefined {
  if (!main) return undefined;
  return typeof main === 'string' ? { entry: main } : main;
}

function normalizeRendererConfig(
  renderer: CeciliaPluginBuildConfig['renderer'],
): CeciliaPluginRendererConfig | undefined {
  if (!renderer) return undefined;
  return typeof renderer === 'string' ? { entry: renderer } : renderer;
}

function extractMainViteConfig(main: CeciliaPluginMainConfig | undefined): UserConfig | undefined {
  if (!main) return undefined;
  const { entry: _entry, external: _external, ...viteConfig } = main;
  return Object.keys(viteConfig).length > 0 ? viteConfig : undefined;
}

function extractRendererViteConfig(renderer: CeciliaPluginRendererConfig | undefined): UserConfig | undefined {
  if (!renderer) return undefined;
  const { entry: _entry, ...viteConfig } = renderer;
  return Object.keys(viteConfig).length > 0 ? viteConfig : undefined;
}

function resolveMainTargets(
  root: string,
  mainConfig: CeciliaPluginMainConfig | undefined,
  manifest: ExternalPluginManifest,
): MainBuildTarget[] {
  if (!mainConfig) return [];
  const pkgType = detectPackageType(root);
  const manifestMainFile = manifest.main ?? 'main.mjs';

  if (typeof mainConfig.entry === 'string') {
    return [
      {
        id: 'main',
        entryPath: resolve(root, mainConfig.entry),
        outFile: manifestMainFile,
        format: inferNodeFormat(manifestMainFile, pkgType),
      },
    ];
  }

  const targets: MainBuildTarget[] = [];
  for (const [key, entry] of Object.entries(mainConfig.entry)) {
    const outFile =
      key === 'main' ? manifestMainFile : jsOutputExts.has(extname(key).toLowerCase()) ? key : `${key}.mjs`;
    targets.push({
      id: key === 'main' ? 'main' : `main:${key}`,
      entryPath: resolve(root, entry),
      outFile,
      format: inferNodeFormat(outFile, pkgType),
    });
  }
  return targets;
}

function matchesExternalEntry(id: string, rule: string | RegExp): boolean {
  if (typeof rule === 'string') {
    return id === rule || id.startsWith(`${rule}/`);
  }
  rule.lastIndex = 0;
  return rule.test(id);
}

function isUserExternalMatch(
  id: string,
  importer: string | undefined,
  isResolved: boolean,
  external: unknown,
): boolean {
  if (!external) return false;
  if (typeof external === 'function') {
    return Boolean(
      (external as (s: string, imp: string | undefined, res: boolean) => boolean)(id, importer, isResolved),
    );
  }
  if (Array.isArray(external)) {
    return external.some((entry) => matchesExternalEntry(id, entry as string | RegExp));
  }
  if (typeof external === 'string' || external instanceof RegExp) {
    return matchesExternalEntry(id, external);
  }
  return false;
}

function createMainExternalFn(
  extraExternal: readonly (string | RegExp)[],
  userVite?: UserConfig,
): (id: string, importer: string | undefined, isResolved: boolean) => boolean {
  const userRollupExternal = userVite?.build?.rollupOptions?.external;
  const userRolldownExternal = (userVite?.build as { rolldownOptions?: { external?: unknown } } | undefined)
    ?.rolldownOptions?.external;

  return (id, importer, isResolved) => {
    if (id.startsWith('node:') || nodeBuiltinSet.has(id)) return true;
    for (const rule of extraExternal) {
      if (matchesExternalEntry(id, rule)) return true;
    }
    if (isUserExternalMatch(id, importer, isResolved, userRollupExternal)) return true;
    if (isUserExternalMatch(id, importer, isResolved, userRolldownExternal)) return true;
    return false;
  };
}

function findConfigFile(cwd: string, explicit?: string): string | undefined {
  if (explicit) {
    const resolved = isAbsolute(explicit) ? explicit : resolve(cwd, explicit);
    if (!existsSync(resolved)) {
      throw new Error(`Cecilia plugin config file not found: ${resolved}`);
    }
    return resolved;
  }
  for (const name of defaultConfigFiles) {
    const candidate = join(cwd, name);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

async function loadViteModule(): Promise<typeof import('vite')> {
  try {
    return await import('vite');
  } catch (error) {
    const require = createRequire(join(process.cwd(), 'package.json'));
    try {
      return require('vite') as typeof import('vite');
    } catch {
      throw new Error(
        `Failed to load "vite". Install vite (>=6) as a devDependency in your plugin project. (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }
}

async function loadBuildConfig(
  getVite: () => Promise<typeof import('vite')>,
  env: CeciliaPluginConfigEnv,
  options: CeciliaPluginBuildOptions,
): Promise<{ config: CeciliaPluginBuildConfig; configDir: string }> {
  const cwd = resolve(options.cwd ?? process.cwd());

  if (options.config !== undefined) {
    const resolved = typeof options.config === 'function' ? await options.config(env) : options.config;
    return { config: resolved, configDir: cwd };
  }

  const configPath = findConfigFile(cwd, options.configFile);
  if (!configPath) {
    return { config: {}, configDir: cwd };
  }

  const vite = await getVite();
  const loaded = await vite.loadConfigFromFile(
    { command: env.command === 'dev' ? 'serve' : 'build', mode: env.mode },
    configPath,
    cwd,
  );
  if (!loaded) {
    throw new Error(`Failed to load Cecilia plugin config from ${configPath}`);
  }
  const exported = loaded.config as unknown as CeciliaPluginBuildConfigExport;
  const resolved = typeof exported === 'function' ? await exported(env) : exported;
  return { config: resolved ?? {}, configDir: dirname(configPath) };
}

async function readManifestFile(manifestPath: string): Promise<ExternalPluginManifest> {
  const raw = await readFile(manifestPath, 'utf8');
  return validatePluginManifest(JSON.parse(raw));
}

function buildPlan(
  config: CeciliaPluginBuildConfig,
  configDir: string,
  env: CeciliaPluginConfigEnv,
  manifest: ExternalPluginManifest,
  zipOverride?: CeciliaPluginBuildOptions['zip'],
): NormalizedBuildPlan {
  const root = resolve(configDir, config.root ?? '.');
  const outDir = resolve(root, config.outDir ?? 'dist');
  const manifestPath = resolve(root, config.manifest ?? 'manifest.json');
  const mainConfig = normalizeMainConfig(config.main);
  const rendererConfig = normalizeRendererConfig(config.renderer);

  const effectiveZip =
    zipOverride !== undefined ? zipOverride : config.zip !== undefined ? config.zip : env.command === 'build';

  return {
    root,
    outDir,
    manifestPath,
    mode: env.mode,
    mainTargets: resolveMainTargets(root, mainConfig, manifest),
    mainExternal: mainConfig?.external ?? [],
    mainVite: extractMainViteConfig(mainConfig),
    rendererEntry: rendererConfig ? resolve(root, rendererConfig.entry) : undefined,
    rendererVite: extractRendererViteConfig(rendererConfig),
    copy: config.copy ?? [],
    zip: effectiveZip === false ? false : effectiveZip,
  };
}

function isVite8OrNewer(viteVersion: string): boolean {
  const major = Number.parseInt(viteVersion.split('.')[0] ?? '', 10);
  return Number.isFinite(major) && major >= 8;
}

function createMainInlineConfig(
  vite: typeof import('vite'),
  plan: NormalizedBuildPlan,
  target: MainBuildTarget,
  options: { watch: boolean; onBundleDone?: () => void },
): InlineConfig {
  const useRolldownOptions = isVite8OrNewer(vite.version);
  const externalFn = createMainExternalFn(plan.mainExternal, plan.mainVite);
  const isProd = plan.mode !== 'development';

  const watchNotifyPlugin: Plugin | undefined = options.onBundleDone
    ? {
        name: `cecilia-main-watch-notify:${target.id}`,
        closeBundle() {
          options.onBundleDone?.();
        },
      }
    : undefined;

  const baseConfig: InlineConfig = {
    configFile: false,
    root: plan.root,
    mode: plan.mode,
    ssr: {
      noExternal: true,
      target: 'node',
    },
    build: {
      outDir: plan.outDir,
      emptyOutDir: false,
      target: 'node24',
      ssr: target.entryPath,
      minify: isProd,
      ...(options.watch ? { watch: {} } : {}),
      ...(useRolldownOptions
        ? {
            rolldownOptions: {
              output: {
                format: target.format,
                entryFileNames: target.outFile,
                codeSplitting: false,
              },
            },
          }
        : {
            rollupOptions: {
              output: {
                format: target.format,
                entryFileNames: target.outFile,
                inlineDynamicImports: true,
              },
            },
          }),
    },
    ...(watchNotifyPlugin ? { plugins: [watchNotifyPlugin] } : {}),
  };

  const merged = plan.mainVite ? vite.mergeConfig(baseConfig, plan.mainVite) : baseConfig;
  merged.configFile = false;
  merged.build ??= {};
  merged.build.emptyOutDir = false;

  if (useRolldownOptions) {
    const rolldownOpts = ((merged.build as Record<string, unknown>).rolldownOptions ?? {}) as Record<string, unknown>;
    rolldownOpts.external = externalFn;
    (merged.build as Record<string, unknown>).rolldownOptions = rolldownOpts;
    if (merged.build.rollupOptions && 'external' in merged.build.rollupOptions) {
      const { external: _ignored, ...rest } = merged.build.rollupOptions;
      merged.build.rollupOptions = rest;
    }
  } else {
    merged.build.rollupOptions = {
      ...merged.build.rollupOptions,
      external: externalFn,
    };
  }

  return merged as InlineConfig;
}

function createRendererInlineConfig(
  vite: typeof import('vite'),
  plan: NormalizedBuildPlan,
  manifest: ExternalPluginManifest,
  options: { watch: boolean; onBundleDone?: () => void },
): InlineConfig {
  if (!plan.rendererEntry) {
    throw new Error('createRendererInlineConfig called without a renderer entry');
  }
  const rendererFile = manifest.renderer ?? 'renderer.mjs';
  const cssFileName = manifest.styles ? manifest.styles.replace(/\.css$/i, '') : undefined;

  const watchNotifyPlugin: Plugin | undefined = options.onBundleDone
    ? {
        name: 'cecilia-renderer-watch-notify',
        closeBundle() {
          options.onBundleDone?.();
        },
      }
    : undefined;

  const baseConfig: InlineConfig = {
    configFile: false,
    root: plan.root,
    mode: plan.mode,
    define: {
      'process.env.NODE_ENV': JSON.stringify(plan.mode === 'development' ? 'development' : 'production'),
    },
    plugins: [ceciliaRendererBridge(), ...(watchNotifyPlugin ? [watchNotifyPlugin] : [])],
    build: {
      outDir: plan.outDir,
      emptyOutDir: false,
      ...(options.watch ? { watch: {} } : {}),
      lib: {
        entry: plan.rendererEntry,
        formats: ['es'],
        fileName: () => rendererFile,
        ...(cssFileName ? { cssFileName } : {}),
      },
    },
  };

  const merged = plan.rendererVite ? vite.mergeConfig(baseConfig, plan.rendererVite) : baseConfig;
  merged.configFile = false;
  merged.build ??= {};
  merged.build.emptyOutDir = false;
  return merged as InlineConfig;
}

async function copyStaticIfPresent(src: string, dest: string) {
  if (resolve(src) === resolve(dest) || !existsSync(src)) return;
  const info = await stat(src);
  await mkdir(dirname(dest), { recursive: true });
  if (info.isDirectory()) {
    await cp(src, dest, { recursive: true });
  } else {
    await copyFile(src, dest);
  }
}

async function syncStaticAssets(plan: NormalizedBuildPlan, manifest: ExternalPluginManifest) {
  await mkdir(plan.outDir, { recursive: true });

  // Copy declared entries that are shipped as prebuilt static files rather than built from source.
  const staticCandidates: readonly (readonly [string | undefined, boolean])[] = [
    [manifest.main, plan.mainTargets.length > 0],
    [manifest.renderer, plan.rendererEntry !== undefined],
    [manifest.styles, false],
  ];

  for (const [relPath, wasBuilt] of staticCandidates) {
    if (!relPath || wasBuilt) continue;
    const src = resolve(plan.root, relPath);
    const dest = resolve(plan.outDir, relPath);
    if (!existsSync(dest) && existsSync(src)) {
      await copyStaticIfPresent(src, dest);
    }
  }

  for (const relPath of plan.copy) {
    const src = resolve(plan.root, relPath);
    if (!existsSync(src)) {
      throw new Error(`cecilia build: copy source not found: ${relPath}`);
    }
    await copyStaticIfPresent(src, resolve(plan.outDir, relPath));
  }

  const iconSrc = resolve(plan.root, pluginIconFilename);
  const iconDest = join(plan.outDir, pluginIconFilename);
  if (existsSync(iconSrc)) {
    await copyStaticIfPresent(iconSrc, iconDest);
  }

  const manifestDest = join(plan.outDir, 'manifest.json');
  await copyStaticIfPresent(plan.manifestPath, manifestDest);
}

/**
 * Orchestrates a full Cecilia plugin build (`main` + `renderer` + static assets + manifest validation + optional `.zip`).
 */
export async function buildCeciliaPlugin(options: CeciliaPluginBuildOptions = {}): Promise<CeciliaPluginBuildResult> {
  let vitePromise: Promise<typeof import('vite')> | undefined;
  const getVite = () => {
    vitePromise ??= loadViteModule();
    return vitePromise;
  };
  const mode = options.mode ?? 'production';
  const env: CeciliaPluginConfigEnv = { command: 'build', mode };
  const { config, configDir } = await loadBuildConfig(getVite, env, options);

  const root = resolve(configDir, config.root ?? '.');
  const manifestPath = resolve(root, config.manifest ?? 'manifest.json');
  const manifest = await readManifestFile(manifestPath);
  const plan = buildPlan(config, configDir, env, manifest, options.zip);

  if (resolve(plan.outDir) !== resolve(plan.root)) {
    await rm(plan.outDir, { recursive: true, force: true });
  }
  await mkdir(plan.outDir, { recursive: true });

  if (plan.mainTargets.length > 0 || plan.rendererEntry) {
    const vite = await getVite();
    for (const target of plan.mainTargets) {
      await vite.build(createMainInlineConfig(vite, plan, target, { watch: false }));
    }
    if (plan.rendererEntry) {
      await vite.build(createRendererInlineConfig(vite, plan, manifest, { watch: false }));
    }
  }

  await syncStaticAssets(plan, manifest);
  await verifyDeclaredEntries(plan.outDir, manifest);

  let zipResult: PackagePluginZipResult | undefined;
  if (plan.zip !== false) {
    const zipTarget = resolveZipTarget(plan.root, manifest, plan.zip);
    zipResult = await packagePluginZip(plan.outDir, zipTarget);
  }

  return {
    manifest,
    outDir: plan.outDir,
    ...(zipResult ? { zip: zipResult } : {}),
  };
}

interface RollupWatcherLike {
  close(): Promise<void> | void;
}

function isWatcherLike(value: unknown): value is RollupWatcherLike {
  return typeof value === 'object' && value !== null && typeof (value as RollupWatcherLike).close === 'function';
}

/**
 * Starts coordinated watch builds for both `main` and `renderer` entrypoints, waiting until all initial bundles are
 * written before syncing `manifest.json` so Cecilia's developer-mode watcher never reloads a half-built `dist/`.
 */
export async function devCeciliaPlugin(options: CeciliaPluginBuildOptions = {}): Promise<CeciliaPluginDevHandle> {
  let vitePromise: Promise<typeof import('vite')> | undefined;
  const getVite = () => {
    vitePromise ??= loadViteModule();
    return vitePromise;
  };
  const mode = options.mode ?? 'development';
  const env: CeciliaPluginConfigEnv = { command: 'dev', mode };
  const { config, configDir } = await loadBuildConfig(getVite, env, options);

  const root = resolve(configDir, config.root ?? '.');
  const manifestPath = resolve(root, config.manifest ?? 'manifest.json');
  let manifest = await readManifestFile(manifestPath);
  const plan = buildPlan(config, configDir, env, manifest, false);

  if (resolve(plan.outDir) !== resolve(plan.root)) {
    await rm(plan.outDir, { recursive: true, force: true });
  }
  await mkdir(plan.outDir, { recursive: true });

  const watchers: RollupWatcherLike[] = [];
  const fsWatchers: FSWatcher[] = [];
  const pendingInitial = new Set<string>([
    ...plan.mainTargets.map((target) => target.id),
    ...(plan.rendererEntry ? ['renderer'] : []),
  ]);
  let initialFinalized = false;
  let finalizeQueue = Promise.resolve();

  const runFinalize = (reason: string) => {
    finalizeQueue = finalizeQueue
      .then(async () => {
        manifest = await readManifestFile(plan.manifestPath);
        await syncStaticAssets(plan, manifest);
        await verifyDeclaredEntries(plan.outDir, manifest);
        console.log(`[cecilia-plugin] ready (${reason}) -> ${plan.outDir}`);
      })
      .catch((error: unknown) => {
        console.error(
          `[cecilia-plugin] finalize failed (${reason}): ${error instanceof Error ? error.message : String(error)}`,
        );
      });
  };

  const markTargetDone = (id: string) => {
    if (!initialFinalized) {
      pendingInitial.delete(id);
      if (pendingInitial.size === 0) {
        initialFinalized = true;
        runFinalize('initial build');
      }
      return;
    }
    console.log(`[cecilia-plugin] rebuilt ${id}`);
  };

  if (plan.mainTargets.length > 0 || plan.rendererEntry) {
    const vite = await getVite();
    for (const target of plan.mainTargets) {
      const result = await vite.build(
        createMainInlineConfig(vite, plan, target, {
          watch: true,
          onBundleDone: () => markTargetDone(target.id),
        }),
      );
      if (isWatcherLike(result)) watchers.push(result);
    }

    if (plan.rendererEntry) {
      const result = await vite.build(
        createRendererInlineConfig(vite, plan, manifest, {
          watch: true,
          onBundleDone: () => markTargetDone('renderer'),
        }),
      );
      if (isWatcherLike(result)) watchers.push(result);
    }
  }

  if (pendingInitial.size === 0) {
    initialFinalized = true;
    runFinalize('static');
    await finalizeQueue;
  }

  let staticDebounce: ReturnType<typeof setTimeout> | undefined;
  const scheduleStaticSync = (label: string) => {
    if (staticDebounce) clearTimeout(staticDebounce);
    staticDebounce = setTimeout(() => {
      staticDebounce = undefined;
      if (initialFinalized) runFinalize(label);
    }, 150);
  };

  const watchStaticFile = (filePath: string, label: string) => {
    if (!existsSync(filePath)) return;
    try {
      const watcher = watch(filePath, () => scheduleStaticSync(label));
      fsWatchers.push(watcher);
    } catch {
      // Ignore platforms/filesystems where file watching is unavailable.
    }
  };

  watchStaticFile(plan.manifestPath, 'manifest.json');
  watchStaticFile(resolve(plan.root, pluginIconFilename), pluginIconFilename);
  for (const relPath of plan.copy) {
    watchStaticFile(resolve(plan.root, relPath), relPath);
  }

  return {
    outDir: plan.outDir,
    async close() {
      if (staticDebounce) {
        clearTimeout(staticDebounce);
        staticDebounce = undefined;
      }
      for (const fw of fsWatchers) {
        try {
          fw.close();
        } catch {
          // Ignore watcher close errors.
        }
      }
      await Promise.all(watchers.map((watcher) => Promise.resolve(watcher.close())));
      await finalizeQueue;
    },
  };
}
