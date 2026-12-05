import type { Logger } from '@fraqjs/kernel';

import type { AccountSettings } from '#core/model/settings.ts';

import { randomBytes } from 'node:crypto';
import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const indexFileName = 'index.json';
const legacyProfileName = 'default';

/** One saved real account profile stored under `data/profiles/<id>/`. */
export interface AccountProfile {
  /** Directory name under `data/profiles/`, e.g. `uin-123456789`. */
  id: string;
  /** QQ number bound to this profile. */
  uin: number;
  /** Last known nickname, updated whenever this account comes online. */
  nickname: string;
  /** Epoch ms when this profile was last activated. */
  lastUsedAt: number;
}

/** Snapshot of saved real accounts and which one is active. */
export interface AccountsState {
  /** Active profile id (`uin-<qq>`, `'mock'` in mock mode, or `null` when no real account exists yet). */
  activeId: string | null;
  /** Saved real accounts ordered by most recently used first. Empty in mock mode. */
  profiles: AccountProfile[];
}

export interface ProfileRegistry {
  activeId: string | null;
  profiles: AccountProfile[];
}

export function isValidUin(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 10_000 && value <= 99_999_999_999;
}

export function profileIdOf(uin: number): string {
  return `uin-${uin}`;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function sortProfiles(profiles: AccountProfile[]): AccountProfile[] {
  return [...profiles].sort((a, b) => b.lastUsedAt - a.lastUsedAt || a.uin - b.uin);
}

/**
 * Reads `cecilia_settings` directly from a profile's SQLite database. Used for one-time migration of the legacy
 * `profiles/default` directory and for copying an existing account's sign token on request without exposing it.
 */
export function readProfileSettings(profileDir: string, logger?: Logger): Partial<AccountSettings> | null {
  const dbPath = join(profileDir, 'cecilia.db');
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath);
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cecilia_settings'").get();
    if (!table) return null;
    const rows = db.prepare('SELECT key, value FROM cecilia_settings').all() as Array<{
      key: unknown;
      value: unknown;
    }>;
    const parsed: Record<string, unknown> = {};
    for (const row of rows) {
      if (typeof row.key !== 'string' || typeof row.value !== 'string') continue;
      try {
        parsed[row.key] = JSON.parse(row.value);
      } catch {
        // Ignore malformed setting rows.
      }
    }
    const result: Partial<AccountSettings> = {};
    if (isValidUin(parsed.uin)) result.uin = parsed.uin;
    if (typeof parsed.signUrl === 'string') result.signUrl = parsed.signUrl;
    if (typeof parsed.signToken === 'string') result.signToken = parsed.signToken;
    if (typeof parsed.appInfo === 'string') result.appInfo = parsed.appInfo;
    return result;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ERR_SQLITE_ERROR') {
      logger?.warn(`Cannot read settings from ${dbPath}`, error);
    }
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close errors.
    }
  }
}

function parseRegistry(raw: unknown): ProfileRegistry {
  if (!raw || typeof raw !== 'object') return { activeId: null, profiles: [] };
  const record = raw as Record<string, unknown>;
  const seen = new Set<string>();
  const profiles: AccountProfile[] = [];
  if (Array.isArray(record.profiles)) {
    for (const item of record.profiles) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      if (!isValidUin(entry.uin)) continue;
      const id = profileIdOf(entry.uin);
      if (seen.has(id)) continue;
      seen.add(id);
      profiles.push({
        id,
        uin: entry.uin,
        nickname: typeof entry.nickname === 'string' ? entry.nickname : '',
        lastUsedAt: typeof entry.lastUsedAt === 'number' && Number.isFinite(entry.lastUsedAt) ? entry.lastUsedAt : 0,
      });
    }
  }
  const sorted = sortProfiles(profiles);
  const rawActive = typeof record.activeId === 'string' ? record.activeId : null;
  const activeId = rawActive && seen.has(rawActive) ? rawActive : (sorted[0]?.id ?? null);
  return { activeId, profiles: sorted };
}

/** Persists the profile registry atomically under `profilesDir/index.json`. */
export async function saveRegistry(profilesDir: string, registry: ProfileRegistry): Promise<void> {
  await mkdir(profilesDir, { recursive: true });
  const finalPath = join(profilesDir, indexFileName);
  const tmpPath = join(profilesDir, `.${indexFileName}.${randomBytes(6).toString('hex')}.tmp`);
  const payload: ProfileRegistry = {
    activeId: registry.activeId,
    profiles: sortProfiles(registry.profiles),
  };
  await writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await rename(tmpPath, finalPath);
}

/**
 * Loads `profiles/index.json`, migrating a pre-isolation `profiles/default/` directory to `profiles/uin-<qq>/` on
 * first run if a configured QQ number exists there.
 */
export async function loadOrMigrateRegistry(profilesDir: string, logger: Logger): Promise<ProfileRegistry> {
  const indexPath = join(profilesDir, indexFileName);
  try {
    const raw = await readFile(indexPath, 'utf8');
    return parseRegistry(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('Failed to read profile index; starting fresh', error);
      return { activeId: null, profiles: [] };
    }
  }

  const legacyDir = join(profilesDir, legacyProfileName);
  const legacyDb = join(legacyDir, 'cecilia.db');
  if (await pathExists(legacyDb)) {
    const settings = readProfileSettings(legacyDir, logger);
    if (settings?.uin && isValidUin(settings.uin)) {
      const id = profileIdOf(settings.uin);
      const targetDir = join(profilesDir, id);
      try {
        if (!(await pathExists(targetDir))) {
          await rename(legacyDir, targetDir);
          logger.info(`Migrated legacy profile to ${id}`);
        }
        const migrated: ProfileRegistry = {
          activeId: id,
          profiles: [{ id, uin: settings.uin, nickname: '', lastUsedAt: Date.now() }],
        };
        await saveRegistry(profilesDir, migrated);
        return migrated;
      } catch (error) {
        logger.warn(`Failed to migrate legacy profile to ${id}`, error);
      }
    }
  }

  return { activeId: null, profiles: [] };
}
