import { AppError } from '@acidify/cecilia-core/errors';
import type { Logger } from '@fraqjs/kernel';

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const maxStorageKeyLength = 128;
export const maxStorageKeys = 500;
export const maxStorageBytes = 4 * 1024 * 1024;
export const maxCacheKeys = 1_000;
export const maxCacheBytes = 8 * 1024 * 1024;

export interface CacheEntryRecord {
  value: unknown;
  expiresAt?: number;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function assertValidKvKey(key: string) {
  if (typeof key !== 'string' || key.length === 0 || key.length > maxStorageKeyLength) {
    throw new AppError('bad_request', `键名长度须在 1 到 ${maxStorageKeyLength} 个字符之间`);
  }
}

export async function readKvMap(file: string, logger: Logger): Promise<Record<string, unknown>> {
  try {
    const raw = await readFile(file, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return isPlainRecord(parsed) ? parsed : {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn(`Failed to read extension storage file ${file}`, error);
    }
    return {};
  }
}

export async function writeKvMap(file: string, data: Record<string, unknown>, maxBytes: number): Promise<void> {
  const keys = Object.keys(data);
  if (keys.length === 0) {
    await rm(file, { force: true }).catch(() => undefined);
    return;
  }
  const serialized = `${JSON.stringify(data)}\n`;
  if (Buffer.byteLength(serialized, 'utf8') > maxBytes) {
    throw new AppError('bad_request', `插件存储空间超出上限（${Math.round(maxBytes / (1024 * 1024))} MB）`);
  }
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, serialized, 'utf8');
}

export async function readCacheMap(file: string, logger: Logger): Promise<Record<string, CacheEntryRecord>> {
  const raw = await readKvMap(file, logger);
  const now = Date.now();
  const result: Record<string, CacheEntryRecord> = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (!isPlainRecord(entry) || !Object.hasOwn(entry, 'value')) continue;
    const expiresAt =
      typeof entry.expiresAt === 'number' && Number.isFinite(entry.expiresAt) ? entry.expiresAt : undefined;
    if (expiresAt !== undefined && expiresAt <= now) continue;
    result[key] = expiresAt !== undefined ? { value: entry.value, expiresAt } : { value: entry.value };
  }
  return result;
}

export async function writeCacheMap(file: string, data: Record<string, CacheEntryRecord>): Promise<void> {
  const now = Date.now();
  const entries = Object.entries(data).filter(([, item]) => item.expiresAt === undefined || item.expiresAt > now);
  if (entries.length === 0) {
    await rm(file, { force: true }).catch(() => undefined);
    return;
  }
  const trimmed = entries.length > maxCacheKeys ? entries.slice(entries.length - maxCacheKeys) : entries;
  const serialized = `${JSON.stringify(Object.fromEntries(trimmed))}\n`;
  if (Buffer.byteLength(serialized, 'utf8') > maxCacheBytes) {
    throw new AppError('bad_request', `插件缓存超出上限（${Math.round(maxCacheBytes / (1024 * 1024))} MB）`);
  }
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, serialized, 'utf8');
}
