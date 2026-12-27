import { type Logger, serviceToken } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';
import { session, shell } from 'electron';

import type { AccountBackend } from '#main/plugins/accounts/service.ts';
import type { ExtensionHostService } from '#main/plugins/extensions/service.ts';
import { isCachedAvatarFile } from '#main/plugins/media/avatars.ts';
import { isCachedCustomFaceFile } from '#main/plugins/media/custom-faces.ts';
import type { MediaCacheService } from '#main/plugins/media/service.ts';
import type { NotificationService } from '#main/plugins/notifications/service.ts';
import {
  type CacheCategoryStats,
  type ClearableCacheCategoryId,
  type ClearCacheResult,
  clearableCacheCategoryIds,
  type LocalStorageStats,
  type StorageFolderTarget,
} from './schema.ts';

import type { Dirent } from 'node:fs';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

export interface StorageServiceOptions {
  dataDir: string;
  logsDir: string;
  downloadsDir: string;
  facesDir: string;
  avatarsDir: string;
  profilesDir: string;
  notificationAvatarsDir: string;
  mock: boolean;
}

interface DirUsage {
  bytes: number;
  count: number;
}

const realProfilePattern = /^uin-[1-9]\d{4,10}$/;
const facePackagePattern = /^(base|adv)-[0-9a-f]{12}$/;
const notificationAvatarPattern = /^[fg]-[1-9]\d*\.png$/;

async function scanFlatDir(dir: string, filter?: (name: string) => boolean): Promise<DirUsage> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return { bytes: 0, count: 0 };
  }
  let bytes = 0;
  let count = 0;
  for (const name of names) {
    if (name.startsWith('.')) continue;
    if (filter && !filter(name)) continue;
    try {
      const info = await stat(join(dir, name));
      if (!info.isFile()) continue;
      bytes += info.size;
      count += 1;
    } catch {
      // Ignore files removed concurrently during scan.
    }
  }
  return { bytes, count };
}

async function scanFile(filePath: string): Promise<DirUsage> {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size <= 0) return { bytes: 0, count: 0 };
    return { bytes: info.size, count: 1 };
  } catch {
    return { bytes: 0, count: 0 };
  }
}

async function scanTreeBytes(dir: string): Promise<number> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await scanTreeBytes(fullPath);
    } else if (entry.isFile()) {
      try {
        const info = await stat(fullPath);
        total += info.size;
      } catch {
        // Ignore files removed concurrently during scan.
      }
    }
  }
  return total;
}

async function scanFacesDir(facesDir: string): Promise<DirUsage> {
  let faceIds: Dirent[];
  try {
    faceIds = await readdir(facesDir, { withFileTypes: true });
  } catch {
    return { bytes: 0, count: 0 };
  }
  let bytes = 0;
  let count = 0;
  for (const faceEntry of faceIds) {
    if (!faceEntry.isDirectory() || faceEntry.name.startsWith('.')) continue;
    const faceRoot = join(facesDir, faceEntry.name);
    let children: Dirent[];
    try {
      children = await readdir(faceRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const child of children) {
      if (!child.isDirectory() || child.name.startsWith('.')) continue;
      bytes += await scanTreeBytes(join(faceRoot, child.name));
      if (facePackagePattern.test(child.name)) count += 1;
    }
  }
  return { bytes, count };
}

/**
 * Aggregates disk usage across every local desktop cache owned by the main process and coordinates safe cleanup
 * through the owning services (preserving account databases, indices, credentials, and downloaded user files).
 */
export class StorageService {
  static readonly token = serviceToken<StorageService>('cecilia/StorageService');
  private readonly options: StorageServiceOptions;
  private readonly accounts: AccountBackend;
  private readonly media: MediaCacheService;
  private readonly extensions: ExtensionHostService;
  private readonly notifications: NotificationService;
  private readonly logger: Logger;
  private clearQueue: Promise<unknown> = Promise.resolve();

  constructor(
    options: StorageServiceOptions,
    accounts: AccountBackend,
    media: MediaCacheService,
    extensions: ExtensionHostService,
    notifications: NotificationService,
    logger: Logger,
  ) {
    this.options = options;
    this.accounts = accounts;
    this.media = media;
    this.extensions = extensions;
    this.notifications = notifications;
    this.logger = logger;
  }

  /** Scans all local desktop cache directories and Chromium's HTTP cache. */
  async getStats(): Promise<LocalStorageStats> {
    await this.media.waitForPruning();
    const activeProfileId = this.accounts.getAccountsState().activeId;
    const localProfiles = await this.listLocalProfileIds();
    const otherProfileIds = localProfiles.filter((id) => id !== activeProfileId);

    const previewCachePaths = this.extensions.getCachePaths();
    const [activeMedia, otherMediaList, faces, avatars, notificationAvatars, webBytes, previewCaches] =
      await Promise.all([
        activeProfileId ? this.scanProfileMedia(activeProfileId) : Promise.resolve(null),
        Promise.all(otherProfileIds.map((id) => this.scanProfileMedia(id))),
        scanFacesDir(this.options.facesDir),
        scanFlatDir(this.options.avatarsDir, isCachedAvatarFile),
        scanFlatDir(this.options.notificationAvatarsDir, (name) => notificationAvatarPattern.test(name)),
        this.getWebCacheBytes(),
        Promise.all(previewCachePaths.map((file) => scanFile(file))),
      ]);

    let otherBytes = 0;
    let otherFiles = 0;
    let otherAccountCount = 0;
    for (const usage of otherMediaList) {
      const profileBytes =
        usage.images.bytes +
        usage.video.bytes +
        usage.voice.bytes +
        usage.customFaces.bytes +
        usage.importedMedia.bytes;
      const profileFiles =
        usage.images.count +
        usage.video.count +
        usage.voice.count +
        usage.customFaces.count +
        usage.importedMedia.count;
      if (profileBytes > 0 || profileFiles > 0) {
        otherAccountCount += 1;
        otherBytes += profileBytes;
        otherFiles += profileFiles;
      }
    }

    const avatarsBytes = avatars.bytes + notificationAvatars.bytes;
    const avatarsCount = avatars.count + notificationAvatars.count;
    const previewsBytes = previewCaches.reduce((sum, item) => sum + item.bytes, 0);
    const previewsCount = previewCaches.reduce((sum, item) => sum + item.count, 0);

    const categories: CacheCategoryStats[] = [
      {
        id: 'images',
        bytes: activeMedia?.images.bytes ?? 0,
        count: activeMedia?.images.count ?? 0,
        scope: 'account',
      },
      {
        id: 'video',
        bytes: activeMedia?.video.bytes ?? 0,
        count: activeMedia?.video.count ?? 0,
        scope: 'account',
      },
      {
        id: 'voice',
        bytes: activeMedia?.voice.bytes ?? 0,
        count: activeMedia?.voice.count ?? 0,
        scope: 'account',
      },
      {
        id: 'custom-faces',
        bytes: activeMedia?.customFaces.bytes ?? 0,
        count: activeMedia?.customFaces.count ?? 0,
        scope: 'account',
      },
      {
        id: 'imported-media',
        bytes: activeMedia?.importedMedia.bytes ?? 0,
        count: activeMedia?.importedMedia.count ?? 0,
        scope: 'account',
      },
      {
        id: 'other-accounts',
        bytes: otherBytes,
        count: otherFiles,
        scope: 'other-accounts',
      },
      {
        id: 'faces',
        bytes: faces.bytes,
        count: faces.count,
        scope: 'global',
      },
      {
        id: 'avatars',
        bytes: avatarsBytes,
        count: avatarsCount,
        scope: 'global',
      },
      {
        id: 'web',
        bytes: webBytes,
        count: null,
        scope: 'global',
      },
      {
        id: 'previews',
        bytes: previewsBytes,
        count: previewsCount,
        scope: 'global',
      },
    ];

    const totalBytes = categories.reduce((sum, item) => sum + item.bytes, 0);
    return {
      totalBytes,
      activeProfileId,
      otherAccountCount,
      categories,
      scannedAt: Date.now(),
    };
  }

  /** Opens one of Cecilia's known local folders in the OS file manager. */
  async openFolder(target: StorageFolderTarget): Promise<void> {
    const dir =
      target === 'data' ? this.options.dataDir : target === 'logs' ? this.options.logsDir : this.options.downloadsDir;
    await mkdir(dir, { recursive: true }).catch(() => undefined);
    const errorMessage = await shell.openPath(dir);
    if (errorMessage) {
      this.logger.warn(`Cannot open ${target} folder (${dir}): ${errorMessage}`);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '无法在系统文件管理器中打开目录' });
    }
  }

  /** Clears the requested local cache categories (or all clearable categories when omitted) and returns fresh stats. */
  clear(categories?: readonly ClearableCacheCategoryId[]): Promise<ClearCacheResult> {
    const task = this.clearQueue.catch(() => undefined).then(() => this.runClear(categories));
    this.clearQueue = task;
    return task;
  }

  private async runClear(categories?: readonly ClearableCacheCategoryId[]): Promise<ClearCacheResult> {
    const targets = new Set<ClearableCacheCategoryId>(
      categories && categories.length > 0
        ? categories
        : clearableCacheCategoryIds.filter((id) => id !== 'imported-media'),
    );
    const before = await this.getStats();
    const beforeBytes = before.categories
      .filter((item): item is CacheCategoryStats & { id: ClearableCacheCategoryId } =>
        targets.has(item.id as ClearableCacheCategoryId),
      )
      .reduce((sum, item) => sum + item.bytes, 0);

    const activeProfileId = before.activeProfileId;
    const tasks: Promise<void>[] = [];

    if (targets.has('images') && activeProfileId) {
      tasks.push(this.media.clearImages(activeProfileId));
    }
    if (targets.has('video') && activeProfileId) {
      tasks.push(this.media.clearVideo(activeProfileId));
    }
    if (targets.has('voice') && activeProfileId) {
      tasks.push(this.media.clearVoice(activeProfileId));
    }
    if (targets.has('custom-faces') && activeProfileId) {
      tasks.push(this.media.clearCustomFaces(activeProfileId));
    }
    if (targets.has('imported-media') && activeProfileId) {
      tasks.push(this.media.clearImportedMedia(activeProfileId));
    }
    if (targets.has('faces')) {
      tasks.push(this.media.clearFaces());
    }
    if (targets.has('avatars')) {
      tasks.push(this.media.clearAvatars(), this.notifications.clearAvatarCache());
    }
    if (targets.has('web')) {
      tasks.push(
        session.defaultSession.clearCache().catch((error: unknown) => {
          this.logger.warn('Failed to clear Chromium HTTP cache', error);
        }),
      );
    }
    if (targets.has('previews')) {
      tasks.push(this.extensions.clearCaches());
    }

    await Promise.all(tasks);

    const after = await this.getStats();
    const afterBytes = after.categories
      .filter((item): item is CacheCategoryStats & { id: ClearableCacheCategoryId } =>
        targets.has(item.id as ClearableCacheCategoryId),
      )
      .reduce((sum, item) => sum + item.bytes, 0);

    return {
      freedBytes: Math.max(0, beforeBytes - afterBytes),
      stats: after,
    };
  }

  private async listLocalProfileIds(): Promise<string[]> {
    let entries: Dirent[];
    try {
      entries = await readdir(this.options.profilesDir, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter(
        (entry) =>
          entry.isDirectory() && (this.options.mock ? entry.name === 'mock' : realProfilePattern.test(entry.name)),
      )
      .map((entry) => entry.name);
  }

  private async scanProfileMedia(profileId: string): Promise<{
    images: DirUsage;
    video: DirUsage;
    voice: DirUsage;
    customFaces: DirUsage;
    importedMedia: DirUsage;
  }> {
    const profileDir = join(this.options.profilesDir, profileId);
    const importedRoot = join(profileDir, 'imported-media');
    const [images, video, voice, customFaces, importedImages, importedVoice, importedVideo] = await Promise.all([
      this.media.getImageCacheUsage(profileId),
      scanFlatDir(join(profileDir, 'video-cache')),
      scanFlatDir(join(profileDir, 'voice-cache')),
      scanFlatDir(join(profileDir, 'custom-faces'), isCachedCustomFaceFile),
      scanFlatDir(join(importedRoot, 'images')),
      scanFlatDir(join(importedRoot, 'voice')),
      scanFlatDir(join(importedRoot, 'video')),
    ]);
    return {
      images,
      video,
      voice,
      customFaces,
      importedMedia: {
        bytes: importedImages.bytes + importedVoice.bytes + importedVideo.bytes,
        count: importedImages.count + importedVoice.count + importedVideo.count,
      },
    };
  }

  private async getWebCacheBytes(): Promise<number> {
    try {
      const size = await session.defaultSession.getCacheSize();
      return Number.isFinite(size) && size > 0 ? size : 0;
    } catch (error) {
      this.logger.warn('Cannot read Chromium HTTP cache size', error);
      return 0;
    }
  }
}
