import type { FaceAdvAsset, FaceBaseAsset } from '@acidify/cecilia-core/model/face';
import type { Logger } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';

import { extractZip, type ZipEntry } from './zip.ts';

import { createHash, randomBytes } from 'node:crypto';
import { access, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';

const manifestFile = 'manifest.json';
const facesUrlPrefix = '/faces';
const fetchTimeoutMs = 20_000;
const maxZipBytes = 16 * 1024 * 1024;
/** Limits simultaneous CDN zip fetches when the face picker loads many uncached previews at once. */
const maxConcurrentDownloads = 6;
/** Default upper bound on cached system face packages (`base-*` / `adv-*`) before LRU eviction kicks in. */
export const defaultMaxCachedFacePackages = 1000;
/** Avoids touching disk mtime on every cache hit while keeping LRU order roughly accurate. */
const touchIntervalMs = 60_000;
const packageDirPattern = /^(base|adv)-[0-9a-f]{12}$/;

interface BaseManifest {
  png: string | null;
  largePng: string | null;
}

interface AdvManifest {
  apng: string | null;
  lottie: string | null;
  lottieVariants: Record<string, string>;
}

type AssetTier = 'base' | 'adv';

function safeDirSegment(qSid: string): string {
  if (/^[a-zA-Z0-9_-]{1,64}$/.test(qSid)) return qSid;
  return `u_${Buffer.from(qSid, 'utf8').toString('hex')}`;
}

function urlHash(url: string): string {
  return createHash('sha256').update(url).digest('hex').slice(0, 12);
}

function validateRemoteUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的表情资源地址' });
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的表情资源地址' });
  }
  return parsed.href;
}

function toPublicUrl(safeId: string, dirName: string, relPath: string): string {
  const encoded = relPath.split('/').map(encodeURIComponent).join('/');
  return `${facesUrlPrefix}/${encodeURIComponent(safeId)}/${encodeURIComponent(dirName)}/${encoded}`;
}

function stripLeadingFaceDir(entryPath: string, qSid: string): string {
  const prefix = `${qSid}/`;
  return entryPath.startsWith(prefix) ? entryPath.slice(prefix.length) : entryPath;
}

function filterPackageEntries(entries: readonly ZipEntry[], qSid: string): ZipEntry[] {
  const kept: ZipEntry[] = [];
  for (const entry of entries) {
    const rel = stripLeadingFaceDir(entry.path, qSid);
    if (!rel) continue;
    const ext = extname(rel).toLowerCase();
    if (ext !== '.png' && ext !== '.json') continue;
    if (basename(rel).toLowerCase() === manifestFile) continue;
    kept.push({ path: rel, data: entry.data });
  }
  return kept;
}

function indexBaseManifest(entries: readonly ZipEntry[], qSid: string): BaseManifest {
  const pngs = entries.filter((entry) => extname(entry.path).toLowerCase() === '.png');
  const inPngDir = pngs.filter((entry) => entry.path.startsWith('png/'));
  const candidates = inPngDir.length > 0 ? inPngDir : pngs;

  const exactPng = `${qSid}.png`;
  const exactLargePng = `${qSid}_0.png`;
  let png: string | null = null;
  let largePng: string | null = null;

  for (const entry of candidates) {
    const file = basename(entry.path);
    if (file === exactPng) png = entry.path;
    else if (file === exactLargePng) largePng = entry.path;
  }
  if (!png) {
    png = candidates.find((entry) => !basename(entry.path).endsWith('_0.png'))?.path ?? candidates[0]?.path ?? null;
  }
  return { png, largePng };
}

function indexAdvManifest(entries: readonly ZipEntry[], qSid: string): AdvManifest {
  const apngEntries = entries.filter(
    (entry) => entry.path.startsWith('apng/') && extname(entry.path).toLowerCase() === '.png',
  );
  const exactApng = `${qSid}.png`;
  const apng = apngEntries.find((entry) => basename(entry.path) === exactApng)?.path ?? apngEntries[0]?.path ?? null;

  const lottieEntries = entries.filter(
    (entry) => entry.path.startsWith('lottie/') && extname(entry.path).toLowerCase() === '.json',
  );
  const exactLottie = `${qSid}.json`;
  const variantPrefix = `${qSid}_`;
  let lottie: string | null = null;
  const lottieVariants: Record<string, string> = {};

  for (const entry of lottieEntries) {
    const file = basename(entry.path);
    if (file === exactLottie) {
      lottie = entry.path;
    } else if (file.startsWith(variantPrefix) && file.endsWith('.json')) {
      const variant = file.slice(variantPrefix.length, -'.json'.length);
      if (variant) lottieVariants[variant] = entry.path;
    }
  }
  if (!lottie && lottieEntries.length > 0) {
    lottie =
      lottieEntries.find((entry) => !basename(entry.path).startsWith(variantPrefix))?.path ??
      lottieEntries[0]?.path ??
      null;
  }

  return { apng, lottie, lottieVariants };
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export interface FaceBaseRequest {
  qSid: string;
  url: string;
  width: number;
  height: number;
}

export interface FaceAdvRequest {
  qSid: string;
  url: string;
}

/**
 * Local disk cache for extracted system face packages (`baseUrl` and `advUrl`). Downloads directly from QQ CDN
 * without going through the proxy session, and serves extracted files under `/faces/`.
 */
export class FaceAssetCache {
  private readonly facesDir: string;
  private readonly logger: Logger;
  private readonly controller = new AbortController();

  private readonly baseCache = new Map<string, FaceBaseAsset>();
  private readonly advCache = new Map<string, FaceAdvAsset>();
  private readonly lastTouched = new Map<string, number>();
  private readonly inFlightBase = new Map<string, Promise<FaceBaseAsset>>();
  private readonly inFlightAdv = new Map<string, Promise<FaceAdvAsset>>();
  private maxCachedPackages: number;
  private generation = 0;
  private activeDownloads = 0;
  private readonly downloadWaiters: Array<() => void> = [];
  private pruning: Promise<void> | undefined;

  constructor(facesDir: string, logger: Logger, maxCachedPackages = defaultMaxCachedFacePackages) {
    this.facesDir = facesDir;
    this.logger = logger;
    this.maxCachedPackages = Math.max(1, Math.floor(maxCachedPackages));
  }

  /** Updates the LRU cap on cached system face packages and schedules pruning if lowered. */
  setMaxCachedPackages(limit: number) {
    const normalized = Math.max(1, Math.floor(limit));
    const lowered = normalized < this.maxCachedPackages;
    this.maxCachedPackages = normalized;
    if (lowered) this.schedulePrune();
  }

  /** Waits for any in-flight LRU pruning task to finish. */
  async waitForPruning(): Promise<void> {
    await this.pruning?.catch(() => undefined);
  }

  /** Ensures the static PNG preview package (`baseUrl`) is cached on disk and returns its `/faces/` URLs. */
  getBase(request: FaceBaseRequest): Promise<FaceBaseAsset> {
    const safeId = safeDirSegment(request.qSid);
    const dirName = `base-${urlHash(request.url)}`;
    const cacheKey = `${safeId}/${dirName}`;
    const cached = this.baseCache.get(cacheKey);
    if (cached) {
      this.touchPackage(join(this.facesDir, safeId, dirName));
      return Promise.resolve({ ...cached, width: request.width, height: request.height });
    }

    let pending = this.inFlightBase.get(cacheKey);
    if (!pending) {
      pending = this.loadOrFetchBase(request.qSid, safeId, dirName, request.url, request.width, request.height).finally(
        () => {
          if (this.inFlightBase.get(cacheKey) === pending) this.inFlightBase.delete(cacheKey);
        },
      );
      this.inFlightBase.set(cacheKey, pending);
    }
    return pending;
  }

  /** Ensures the animated package (`advUrl`, containing APNG and Lottie) is cached and returns its `/faces/` URLs. */
  getAdv(request: FaceAdvRequest): Promise<FaceAdvAsset> {
    const safeId = safeDirSegment(request.qSid);
    const dirName = `adv-${urlHash(request.url)}`;
    const cacheKey = `${safeId}/${dirName}`;
    const cached = this.advCache.get(cacheKey);
    if (cached) {
      this.touchPackage(join(this.facesDir, safeId, dirName));
      return Promise.resolve(cached);
    }

    let pending = this.inFlightAdv.get(cacheKey);
    if (!pending) {
      pending = this.loadOrFetchAdv(request.qSid, safeId, dirName, request.url).finally(() => {
        if (this.inFlightAdv.get(cacheKey) === pending) this.inFlightAdv.delete(cacheKey);
      });
      this.inFlightAdv.set(cacheKey, pending);
    }
    return pending;
  }

  /** Clears all cached system face packages from memory and disk. */
  async clear(): Promise<void> {
    this.generation += 1;
    this.baseCache.clear();
    this.advCache.clear();
    this.lastTouched.clear();
    this.inFlightBase.clear();
    this.inFlightAdv.clear();
    await this.pruning?.catch(() => undefined);

    let entries: string[];
    try {
      entries = await readdir(this.facesDir);
    } catch {
      return;
    }
    await Promise.all(
      entries
        .filter((name) => !name.startsWith('.'))
        .map((name) => rm(join(this.facesDir, name), { recursive: true, force: true }).catch(() => undefined)),
    );
  }

  dispose() {
    this.controller.abort();
    this.inFlightBase.clear();
    this.inFlightAdv.clear();
  }

  private touchPackage(packageDir: string) {
    const manifestPath = join(packageDir, manifestFile);
    const now = Date.now();
    const previous = this.lastTouched.get(manifestPath);
    if (previous !== undefined && now - previous < touchIntervalMs) return;
    this.lastTouched.set(manifestPath, now);
    const date = new Date(now);
    void utimes(manifestPath, date, date).catch(() => undefined);
  }

  private async loadOrFetchBase(
    qSid: string,
    safeId: string,
    dirName: string,
    remoteUrl: string,
    width: number,
    height: number,
  ): Promise<FaceBaseAsset> {
    const gen = this.generation;
    const packageDir = join(this.facesDir, safeId, dirName);
    const diskManifest = await this.readDiskManifest<BaseManifest>(packageDir, (manifest) =>
      [manifest.png, manifest.largePng].filter((value): value is string => value !== null),
    );
    if (diskManifest) this.touchPackage(packageDir);
    const manifest =
      diskManifest ?? (await this.downloadAndExtract(qSid, safeId, 'base', dirName, remoteUrl, indexBaseManifest));
    const asset: FaceBaseAsset = {
      png: manifest.png ? toPublicUrl(safeId, dirName, manifest.png) : null,
      largePng: manifest.largePng ? toPublicUrl(safeId, dirName, manifest.largePng) : null,
      width,
      height,
    };
    if (gen === this.generation) {
      this.baseCache.set(`${safeId}/${dirName}`, asset);
    }
    return asset;
  }

  private async loadOrFetchAdv(
    qSid: string,
    safeId: string,
    dirName: string,
    remoteUrl: string,
  ): Promise<FaceAdvAsset> {
    const gen = this.generation;
    const packageDir = join(this.facesDir, safeId, dirName);
    const diskManifest = await this.readDiskManifest<AdvManifest>(packageDir, (manifest) =>
      [manifest.apng, manifest.lottie].filter((value): value is string => value !== null),
    );
    if (diskManifest) this.touchPackage(packageDir);
    const manifest =
      diskManifest ?? (await this.downloadAndExtract(qSid, safeId, 'adv', dirName, remoteUrl, indexAdvManifest));
    const lottieVariants: Record<string, string> = {};
    for (const [variant, relPath] of Object.entries(manifest.lottieVariants)) {
      lottieVariants[variant] = toPublicUrl(safeId, dirName, relPath);
    }
    const asset: FaceAdvAsset = {
      apng: manifest.apng ? toPublicUrl(safeId, dirName, manifest.apng) : null,
      lottie: manifest.lottie ? toPublicUrl(safeId, dirName, manifest.lottie) : null,
      lottieVariants,
    };
    if (gen === this.generation) {
      this.advCache.set(`${safeId}/${dirName}`, asset);
    }
    return asset;
  }

  private async readDiskManifest<T>(packageDir: string, requiredFiles: (manifest: T) => string[]): Promise<T | null> {
    let raw: string;
    try {
      raw = await readFile(join(packageDir, manifestFile), 'utf8');
    } catch {
      return null;
    }
    let parsed: T;
    try {
      parsed = JSON.parse(raw) as T;
    } catch {
      return null;
    }
    const files = requiredFiles(parsed);
    for (const rel of files) {
      if (!(await fileExists(join(packageDir, rel)))) return null;
    }
    return parsed;
  }

  private async withDownloadSlot<T>(task: () => Promise<T>): Promise<T> {
    if (this.controller.signal.aborted) throw new TRPCError({ code: 'BAD_GATEWAY', message: '表情资源下载失败' });
    if (this.activeDownloads >= maxConcurrentDownloads) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const index = this.downloadWaiters.indexOf(wake);
          if (index !== -1) this.downloadWaiters.splice(index, 1);
          reject(new TRPCError({ code: 'BAD_GATEWAY', message: '表情资源下载失败' }));
        };
        const wake = () => {
          this.controller.signal.removeEventListener('abort', onAbort);
          resolve();
        };
        this.controller.signal.addEventListener('abort', onAbort, { once: true });
        this.downloadWaiters.push(wake);
      });
    }
    this.activeDownloads += 1;
    try {
      return await task();
    } finally {
      this.activeDownloads -= 1;
      const next = this.downloadWaiters.shift();
      next?.();
    }
  }

  private async downloadAndExtract<T>(
    qSid: string,
    safeId: string,
    tier: AssetTier,
    dirName: string,
    remoteUrl: string,
    buildManifest: (entries: readonly ZipEntry[], qSid: string) => T,
  ): Promise<T> {
    return this.withDownloadSlot(async () => {
      const href = validateRemoteUrl(remoteUrl);
      const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(fetchTimeoutMs)]);

      let response: Response;
      try {
        response = await fetch(href, { signal });
      } catch (error) {
        this.logger.warn(`Cannot download face ${qSid} (${tier})`, error);
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '表情资源下载失败' });
      }
      if (!response.ok) {
        this.logger.warn(`Face ${qSid} (${tier}) returned HTTP ${response.status}`);
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '表情资源下载失败' });
      }

      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > maxZipBytes) {
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '表情资源大小异常' });
      }

      let entries: ZipEntry[];
      try {
        entries = filterPackageEntries(await extractZip(bytes), qSid);
      } catch (error) {
        this.logger.warn(`Cannot extract face ${qSid} (${tier})`, error);
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '表情资源解压失败' });
      }

      const manifest = buildManifest(entries, qSid);
      const faceRoot = join(this.facesDir, safeId);
      const finalDir = join(faceRoot, dirName);
      const tmpDir = join(faceRoot, `.tmp-${dirName}-${randomBytes(6).toString('hex')}`);

      try {
        await mkdir(tmpDir, { recursive: true });
        for (const entry of entries) {
          const destination = join(tmpDir, entry.path);
          await mkdir(dirname(destination), { recursive: true });
          await writeFile(destination, entry.data);
        }
        await writeFile(join(tmpDir, manifestFile), JSON.stringify(manifest));
        await rm(finalDir, { recursive: true, force: true });
        await rename(tmpDir, finalDir);
      } catch (error) {
        await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
        this.logger.warn(`Cannot cache face ${qSid} (${tier}) to disk`, error);
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '无法保存表情缓存' });
      }

      this.lastTouched.set(join(finalDir, manifestFile), Date.now());
      void this.pruneOldVersions(faceRoot, tier, dirName);
      this.schedulePrune();
      return manifest;
    });
  }

  private async pruneOldVersions(faceRoot: string, tier: AssetTier, keepDirName: string) {
    let siblings: string[];
    try {
      siblings = await readdir(faceRoot);
    } catch {
      return;
    }
    const prefix = `${tier}-`;
    await Promise.all(
      siblings
        .filter((name) => name.startsWith(prefix) && name !== keepDirName)
        .map((name) => rm(join(faceRoot, name), { recursive: true, force: true }).catch(() => undefined)),
    );
  }

  private schedulePrune() {
    if (this.pruning) return;
    const task = this.pruneLru()
      .catch((error: unknown) => this.logger.warn('Cannot prune system face cache', error))
      .finally(() => {
        if (this.pruning === task) this.pruning = undefined;
      });
    this.pruning = task;
  }

  private async pruneLru() {
    let faceIds: string[];
    try {
      faceIds = await readdir(this.facesDir);
    } catch {
      return;
    }
    const packages: { safeId: string; dirName: string; path: string; manifestPath: string; mtimeMs: number }[] = [];
    for (const safeId of faceIds) {
      if (safeId.startsWith('.')) continue;
      const faceRoot = join(this.facesDir, safeId);
      let children: string[];
      try {
        children = await readdir(faceRoot);
      } catch {
        continue;
      }
      for (const dirName of children) {
        if (!packageDirPattern.test(dirName)) continue;
        const pkgPath = join(faceRoot, dirName);
        const manifestPath = join(pkgPath, manifestFile);
        try {
          const info = await stat(manifestPath).catch(() => stat(pkgPath));
          packages.push({ safeId, dirName, path: pkgPath, manifestPath, mtimeMs: info.mtimeMs });
        } catch {
          // Skip entries removed concurrently.
        }
      }
    }
    if (packages.length <= this.maxCachedPackages) return;
    packages.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const excess = packages.length - this.maxCachedPackages;
    const touchedParents = new Set<string>();
    for (const entry of packages.slice(0, excess)) {
      const cacheKey = `${entry.safeId}/${entry.dirName}`;
      this.baseCache.delete(cacheKey);
      this.advCache.delete(cacheKey);
      this.lastTouched.delete(entry.manifestPath);
      touchedParents.add(entry.safeId);
      await rm(entry.path, { recursive: true, force: true }).catch(() => undefined);
    }
    for (const safeId of touchedParents) {
      const faceRoot = join(this.facesDir, safeId);
      const remaining = await readdir(faceRoot).catch(() => null);
      if (remaining && remaining.length === 0) {
        await rm(faceRoot, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }
}
