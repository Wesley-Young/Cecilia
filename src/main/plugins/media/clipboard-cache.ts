import type { ImageFormat, ImageSubType } from '@acidify/cecilia-core/model/segment';
import type { Logger } from '@fraqjs/kernel';

import { createHash, randomBytes } from 'node:crypto';
import { copyFile, link, mkdir, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join, normalize } from 'node:path';

const maxStagedFiles = 64;
const maxStagedAgeMs = 24 * 60 * 60 * 1000;
const maxMetaEntries = 64;
const stagedFilePattern = /^[0-9a-f]{32}\.(png|jpg|gif|webp|bmp|tiff)$/;

export interface CopiedImageMeta {
  fileId?: string;
  src?: string;
  summary: string;
  subType?: ImageSubType;
}

function extensionOf(format: ImageFormat): string {
  return format === 'jpeg' ? 'jpg' : format;
}

function hashKey(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex').slice(0, 32);
}

function normalizeLookupKey(filePath: string): string {
  const normalized = normalize(filePath);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/**
 * Neutral local staging directory (`data/cache/clipboard/`) for images copied to the OS clipboard.
 * Uses hardlinks for already-cached files (zero copy cost, zero extra disk space, shields clipboard items from
 * `ImageCache` LRU eviction, and avoids exposing `profiles/uin-<qq>/` paths to external apps).
 */
export class ClipboardImageCache {
  private readonly dir: string;
  private readonly logger: Logger;
  private readonly copiedMeta = new Map<string, CopiedImageMeta>();
  private pruning: Promise<void> | undefined;

  constructor(dir: string, logger: Logger) {
    this.dir = dir;
    this.logger = logger;
  }

  start() {
    this.schedulePrune();
  }

  async waitForPruning(): Promise<void> {
    await this.pruning?.catch(() => undefined);
  }

  /** Stages an existing local image file via hardlink (falling back to copy) and returns its neutral path. */
  async stageFromFile(sourcePath: string, format: ImageFormat, keyHint?: string): Promise<string> {
    const ext = extensionOf(format);
    let key: string;
    if (keyHint) {
      key = hashKey(keyHint);
    } else {
      const info = await stat(sourcePath);
      key = hashKey(`${sourcePath}\0${info.size}\0${info.mtimeMs}`);
    }
    const targetPath = join(this.dir, `${key}.${ext}`);
    await mkdir(this.dir, { recursive: true });
    if (await this.touchIfExists(targetPath)) {
      this.schedulePrune();
      return targetPath;
    }

    try {
      await link(sourcePath, targetPath);
      const now = new Date();
      await utimes(targetPath, now, now).catch(() => undefined);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        await this.touchIfExists(targetPath);
      } else {
        const tmpPath = join(this.dir, `.tmp-${key}-${randomBytes(4).toString('hex')}.${ext}`);
        try {
          await copyFile(sourcePath, tmpPath);
          await rename(tmpPath, targetPath);
        } catch (copyError) {
          await rm(tmpPath, { force: true }).catch(() => undefined);
          throw copyError;
        }
      }
    }

    this.schedulePrune();
    return targetPath;
  }

  /** Stages raw image bytes atomically under a content-addressed neutral filename and returns its path. */
  async stageFromBuffer(buffer: Uint8Array, format: ImageFormat): Promise<string> {
    const ext = extensionOf(format);
    const key = hashKey(buffer);
    const targetPath = join(this.dir, `${key}.${ext}`);
    await mkdir(this.dir, { recursive: true });
    if (await this.touchIfExists(targetPath)) {
      this.schedulePrune();
      return targetPath;
    }

    const tmpPath = join(this.dir, `.tmp-${key}-${randomBytes(4).toString('hex')}.${ext}`);
    try {
      await writeFile(tmpPath, buffer);
      await rename(tmpPath, targetPath);
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      throw error;
    }

    this.schedulePrune();
    return targetPath;
  }

  /** Records Cecilia metadata for a staged clipboard image so pasting back preserves `fileId` and `subType`. */
  rememberCopiedImage(filePath: string, meta: CopiedImageMeta) {
    const key = normalizeLookupKey(filePath);
    this.copiedMeta.delete(key);
    this.copiedMeta.set(key, meta);
    while (this.copiedMeta.size > maxMetaEntries) {
      const oldest = this.copiedMeta.keys().next().value;
      if (oldest === undefined) break;
      this.copiedMeta.delete(oldest);
    }
  }

  /** Looks up Cecilia metadata for a clipboard file path if it was staged by this session. */
  lookupCopiedImage(filePath: string): CopiedImageMeta | undefined {
    return this.copiedMeta.get(normalizeLookupKey(filePath));
  }

  private async touchIfExists(targetPath: string): Promise<boolean> {
    try {
      await stat(targetPath);
      const now = new Date();
      await utimes(targetPath, now, now).catch(() => undefined);
      return true;
    } catch {
      return false;
    }
  }

  private schedulePrune() {
    if (this.pruning) return;
    const task = this.prune()
      .catch((error) => {
        this.logger.warn('Failed to prune clipboard image cache', error);
      })
      .finally(() => {
        if (this.pruning === task) this.pruning = undefined;
      });
    this.pruning = task;
  }

  private async prune(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return;
    }
    const now = Date.now();
    const entries: Array<{ path: string; mtimeMs: number }> = [];
    for (const name of names) {
      const filePath = join(this.dir, name);
      if (name.startsWith('.tmp-')) {
        try {
          const info = await stat(filePath);
          if (now - info.mtimeMs > 60_000) await rm(filePath, { force: true }).catch(() => undefined);
        } catch {
          // Removed concurrently.
        }
        continue;
      }
      if (!stagedFilePattern.test(name)) continue;
      try {
        const info = await stat(filePath);
        if (!info.isFile()) continue;
        if (now - info.mtimeMs > maxStagedAgeMs) {
          await rm(filePath, { force: true }).catch(() => undefined);
          this.copiedMeta.delete(normalizeLookupKey(filePath));
          continue;
        }
        entries.push({ path: filePath, mtimeMs: info.mtimeMs });
      } catch {
        // Removed concurrently.
      }
    }
    if (entries.length <= maxStagedFiles) return;
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const stale of entries.slice(maxStagedFiles)) {
      await rm(stale.path, { force: true }).catch(() => undefined);
      this.copiedMeta.delete(normalizeLookupKey(stale.path));
    }
  }
}
