export const clearableCacheCategoryIds = [
  'images',
  'video',
  'voice',
  'custom-faces',
  'imported-media',
  'faces',
  'avatars',
  'web',
  'previews',
] as const;

export type ClearableCacheCategoryId = (typeof clearableCacheCategoryIds)[number];

export const cacheCategoryIds = [
  'images',
  'video',
  'voice',
  'custom-faces',
  'imported-media',
  'other-accounts',
  'faces',
  'avatars',
  'web',
  'previews',
] as const;

export type CacheCategoryId = (typeof cacheCategoryIds)[number];

export type CacheScope = 'account' | 'other-accounts' | 'global';

export interface CacheCategoryStats {
  id: CacheCategoryId;
  /** Bytes currently occupied on disk. */
  bytes: number;
  /** Number of cached files or packages, or `null` when Chromium does not report an item count. */
  count: number | null;
  scope: CacheScope;
}

export interface LocalStorageStats {
  /** Sum of all clearable local cache categories in bytes. */
  totalBytes: number;
  /** Active account profile id (`uin-<qq>` or `'mock'`), or `null` when no account is active. */
  activeProfileId: string | null;
  /** Number of other local profiles with non-empty media cache under `data/profiles/`. */
  otherAccountCount: number;
  /** Breakdown of each local cache category in display order. */
  categories: CacheCategoryStats[];
  /** Epoch ms when this snapshot finished scanning. */
  scannedAt: number;
}

export const storageFolderTargets = ['data', 'logs', 'downloads'] as const;

export type StorageFolderTarget = (typeof storageFolderTargets)[number];

export interface ClearCacheResult {
  /** Bytes freed by this cleanup operation. */
  freedBytes: number;
  /** Fresh local storage snapshot taken after cleanup. */
  stats: LocalStorageStats;
}
