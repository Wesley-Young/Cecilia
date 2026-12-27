import type { Logger } from '@fraqjs/kernel';

import { AppError } from '#core/errors.ts';
import {
  type GroupCategoriesState,
  type GroupCategory,
  maxGroupCategories,
  maxGroupCategoryNameLength,
  sortGroupCategories,
} from '#core/model/contact.ts';

import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const storeFileName = 'group-categories.json';
const currentSchemaVersion = 1;
const decimalUinPattern = /^[1-9]\d*$/;
const maxCategoryIdLength = 64;

interface PersistedGroupCategory extends GroupCategory {
  /** Epoch ms when this category was created or last modified (reserved for future sync). */
  updatedAt: number;
}

interface PersistedGroupCategoriesFile {
  version: typeof currentSchemaVersion;
  /** Epoch ms of the latest mutation to this file (reserved for future sync). */
  updatedAt: number;
  categories: PersistedGroupCategory[];
  /** Sorted decimal group UIN -> `category.id` map for deterministic diffs and future sync. */
  assignments: Record<string, string>;
}

function isPositiveSafeUin(uin: number): boolean {
  return Number.isSafeInteger(uin) && uin > 0;
}

function normalizeAssignments(
  raw: Readonly<Record<string, string>>,
  validCategoryIds: ReadonlySet<string>,
): Record<string, string> {
  const entries: [number, string][] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (!decimalUinPattern.test(key)) continue;
    const uin = Number(key);
    if (!isPositiveSafeUin(uin)) continue;
    if (typeof value !== 'string' || !validCategoryIds.has(value)) continue;
    entries.push([uin, value]);
  }
  entries.sort(([a], [b]) => a - b);
  const sorted: Record<string, string> = {};
  for (const [uin, categoryId] of entries) {
    sorted[String(uin)] = categoryId;
  }
  return sorted;
}

function emptyFile(): PersistedGroupCategoriesFile {
  return {
    version: currentSchemaVersion,
    updatedAt: 0,
    categories: [],
    assignments: {},
  };
}

function parsePersistedFile(raw: unknown, logger: Logger): PersistedGroupCategoriesFile {
  if (!raw || typeof raw !== 'object') return emptyFile();
  const record = raw as Record<string, unknown>;
  if (record.version !== undefined && record.version !== currentSchemaVersion) {
    logger.warn(`Unsupported group categories schema version (${String(record.version)}); ignoring file`);
    return emptyFile();
  }

  const parsedCategories: PersistedGroupCategory[] = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  if (Array.isArray(record.categories)) {
    for (const item of record.categories) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      const id = typeof entry.id === 'string' ? entry.id.trim() : '';
      const name = typeof entry.name === 'string' ? entry.name.trim() : '';
      if (!id || id.length > maxCategoryIdLength || seenIds.has(id)) continue;
      if (!name || name.length > maxGroupCategoryNameLength || seenNames.has(name)) continue;
      const sortId =
        typeof entry.sortId === 'number' && Number.isFinite(entry.sortId) ? entry.sortId : parsedCategories.length;
      const updatedAt = typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0;
      seenIds.add(id);
      seenNames.add(name);
      parsedCategories.push({ id, name, sortId, updatedAt });
      if (parsedCategories.length >= maxGroupCategories) break;
    }
  }

  const sortedCategories = sortGroupCategories(parsedCategories).map((category, index) => ({
    ...category,
    sortId: index,
  })) as PersistedGroupCategory[];
  const validIds = new Set(sortedCategories.map((category) => category.id));

  const rawAssignments: Record<string, string> = {};
  if (record.assignments && typeof record.assignments === 'object' && !Array.isArray(record.assignments)) {
    for (const [key, value] of Object.entries(record.assignments as Record<string, unknown>)) {
      if (typeof value === 'string') rawAssignments[key] = value;
    }
  }

  const updatedAt = typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) ? record.updatedAt : 0;
  return {
    version: currentSchemaVersion,
    updatedAt,
    categories: sortedCategories,
    assignments: normalizeAssignments(rawAssignments, validIds),
  };
}

function validateName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new AppError('bad_request', '分组名称不能为空');
  if (trimmed.length > maxGroupCategoryNameLength) {
    throw new AppError('bad_request', `分组名称不能超过 ${maxGroupCategoryNameLength} 个字符`);
  }
  return trimmed;
}

function sameAssignments(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/**
 * Per-profile JSON store for local group chat categories (`<profileDir>/group-categories.json`).
 * Keeps a versioned, timestamped, deterministically sorted JSON structure on disk for future cross-device syncing.
 */
export class GroupCategoryStore {
  private readonly profileDir: string | null;
  private readonly logger: Logger;
  private data: PersistedGroupCategoriesFile = emptyFile();
  private queue: Promise<void> = Promise.resolve();

  constructor(profileDir: string | null, logger: Logger) {
    this.profileDir = profileDir;
    this.logger = logger;
  }

  /** Loads `group-categories.json` from the profile directory before the account starts serving requests. */
  async load(): Promise<void> {
    if (!this.profileDir) return;
    const filePath = join(this.profileDir, storeFileName);
    let raw: string;
    try {
      raw = await readFile(filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.logger.warn(`Cannot read ${filePath}; starting with empty group categories`, error);
      }
      return;
    }
    try {
      this.data = parsePersistedFile(JSON.parse(raw), this.logger);
    } catch (error) {
      this.logger.warn(`Cannot parse ${filePath}; starting with empty group categories`, error);
    }
  }

  /** Returns a detached snapshot suitable for RPC responses and event emissions. */
  snapshot(): GroupCategoriesState {
    return {
      categories: this.data.categories.map(({ id, name, sortId }) => ({ id, name, sortId })),
      assignments: { ...this.data.assignments },
    };
  }

  create(name: string): Promise<GroupCategoriesState> {
    return this.mutate((current, now) => {
      const trimmed = validateName(name);
      if (current.categories.length >= maxGroupCategories) {
        throw new AppError('bad_request', `最多创建 ${maxGroupCategories} 个群聊分组`);
      }
      if (current.categories.some((category) => category.name === trimmed)) {
        throw new AppError('bad_request', '已存在同名分组');
      }
      const nextCategory: PersistedGroupCategory = {
        id: randomUUID(),
        name: trimmed,
        sortId: current.categories.length,
        updatedAt: now,
      };
      return {
        version: currentSchemaVersion,
        updatedAt: now,
        categories: [...current.categories, nextCategory],
        assignments: { ...current.assignments },
      };
    });
  }

  rename(categoryId: string, name: string): Promise<GroupCategoriesState> {
    return this.mutate((current, now) => {
      const existing = current.categories.find((category) => category.id === categoryId);
      if (!existing) throw new AppError('not_found', '分组不存在');
      const trimmed = validateName(name);
      if (current.categories.some((category) => category.id !== categoryId && category.name === trimmed)) {
        throw new AppError('bad_request', '已存在同名分组');
      }
      if (existing.name === trimmed) return null;
      return {
        version: currentSchemaVersion,
        updatedAt: now,
        categories: current.categories.map((category) =>
          category.id === categoryId ? { ...category, name: trimmed, updatedAt: now } : category,
        ),
        assignments: { ...current.assignments },
      };
    });
  }

  delete(categoryId: string): Promise<GroupCategoriesState> {
    return this.mutate((current, now) => {
      if (!current.categories.some((category) => category.id === categoryId)) {
        throw new AppError('not_found', '分组不存在');
      }
      const remaining = current.categories
        .filter((category) => category.id !== categoryId)
        .map((category, index) => ({ ...category, sortId: index }));
      const validIds = new Set(remaining.map((category) => category.id));
      return {
        version: currentSchemaVersion,
        updatedAt: now,
        categories: remaining,
        assignments: normalizeAssignments(current.assignments, validIds),
      };
    });
  }

  reorder(categoryIds: readonly string[]): Promise<GroupCategoriesState> {
    return this.mutate((current, now) => {
      if (categoryIds.length === 0) throw new AppError('bad_request', '分组顺序不能为空');
      const byId = new Map(current.categories.map((category) => [category.id, category]));
      const seen = new Set<string>();
      const ordered: PersistedGroupCategory[] = [];
      for (const id of categoryIds) {
        if (seen.has(id)) throw new AppError('bad_request', '无效的分组顺序');
        const match = byId.get(id);
        if (!match) throw new AppError('bad_request', '无效的分组顺序');
        seen.add(id);
        ordered.push(match);
        byId.delete(id);
      }
      for (const remaining of current.categories) {
        if (byId.has(remaining.id)) ordered.push(remaining);
      }
      const changed = ordered.some((category, index) => current.categories[index]?.id !== category.id);
      if (!changed) return null;
      return {
        version: currentSchemaVersion,
        updatedAt: now,
        categories: ordered.map((category, index) => ({ ...category, sortId: index })),
        assignments: { ...current.assignments },
      };
    });
  }

  setGroupCategory(groupUin: number, categoryId: string | null): Promise<GroupCategoriesState> {
    return this.mutate((current, now) => {
      if (!isPositiveSafeUin(groupUin)) throw new AppError('bad_request', '无效的群号');
      if (categoryId !== null && !current.categories.some((category) => category.id === categoryId)) {
        throw new AppError('not_found', '分组不存在');
      }
      const key = String(groupUin);
      const currentCategoryId = current.assignments[key] ?? null;
      if (currentCategoryId === categoryId) return null;
      const nextRaw = { ...current.assignments };
      if (categoryId === null) delete nextRaw[key];
      else nextRaw[key] = categoryId;
      const validIds = new Set(current.categories.map((category) => category.id));
      return {
        version: currentSchemaVersion,
        updatedAt: now,
        categories: current.categories,
        assignments: normalizeAssignments(nextRaw, validIds),
      };
    });
  }

  setCategoryMembers(categoryId: string, groupUins: readonly number[]): Promise<GroupCategoriesState> {
    return this.mutate((current, now) => {
      if (!current.categories.some((category) => category.id === categoryId)) {
        throw new AppError('not_found', '分组不存在');
      }
      const targetKeys = new Set<string>();
      for (const uin of groupUins) {
        if (!isPositiveSafeUin(uin)) throw new AppError('bad_request', '无效的群号');
        targetKeys.add(String(uin));
      }
      const nextRaw: Record<string, string> = {};
      for (const [key, assignedCategoryId] of Object.entries(current.assignments)) {
        if (assignedCategoryId !== categoryId) nextRaw[key] = assignedCategoryId;
      }
      for (const key of targetKeys) {
        nextRaw[key] = categoryId;
      }
      const validIds = new Set(current.categories.map((category) => category.id));
      const normalized = normalizeAssignments(nextRaw, validIds);
      if (sameAssignments(current.assignments, normalized)) return null;
      return {
        version: currentSchemaVersion,
        updatedAt: now,
        categories: current.categories,
        assignments: normalized,
      };
    });
  }

  /** Waits for any in-flight disk writes to settle during shutdown. */
  flush(): Promise<void> {
    return this.queue.catch(() => undefined);
  }

  private mutate(
    transform: (current: PersistedGroupCategoriesFile, now: number) => PersistedGroupCategoriesFile | null,
  ): Promise<GroupCategoriesState> {
    const run = this.queue.then(async () => {
      const next = transform(this.data, Date.now());
      if (!next) return this.snapshot();
      await this.writeToDisk(next);
      this.data = next;
      return this.snapshot();
    });
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async writeToDisk(payload: PersistedGroupCategoriesFile): Promise<void> {
    if (!this.profileDir) return;
    const finalPath = join(this.profileDir, storeFileName);
    const tmpPath = join(this.profileDir, `.${storeFileName}.${randomBytes(6).toString('hex')}.tmp`);
    try {
      await mkdir(this.profileDir, { recursive: true });
      await writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
      await rename(tmpPath, finalPath);
    } catch (error) {
      await unlink(tmpPath).catch(() => undefined);
      this.logger.warn(`Cannot persist group categories to ${finalPath}`, error);
      throw new AppError('bad_gateway', '保存群聊分组失败', { cause: error });
    }
  }
}
