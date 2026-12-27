import type { NtqqSourceInfo } from './schema.ts';
import { readNtDbExtHeader } from './sqlcipher.ts';

import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * Computes NTQQ's per-account directory name (`nt_qq_<hash>`), verified from macOS `wrapper.node` (`GenPathByUid`):
 * `nt_qq_` + `md5(md5(uid) + "nt_kernel")` (both lowercase hex).
 */
export function computeNtQqDirName(uid: string): string {
  const first = createHash('md5').update(uid, 'utf8').digest('hex');
  const second = createHash('md5').update(`${first}nt_kernel`, 'utf8').digest('hex');
  return `nt_qq_${second}`;
}

async function existsFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

async function existsDir(dirPath: string): Promise<boolean> {
  try {
    const info = await stat(dirPath);
    return info.isDirectory();
  } catch {
    return false;
  }
}

function matchesAccountDir(rootDir: string, expectedDirName: string | null, expectedUin: number | null): boolean {
  const dirName = basename(rootDir).toLowerCase();
  if (expectedDirName !== null && dirName === expectedDirName.toLowerCase()) {
    return true;
  }
  if (expectedUin !== null) {
    const uinStr = String(expectedUin);
    if (dirName === uinStr) return true;
    if (dirName === 'nt_qq' && basename(dirname(rootDir)) === uinStr) return true;
  }
  return false;
}

/**
 * Inspects a user-selected or auto-detected path (accepts `nt_qq_<hash>`, `<uin>/nt_qq`, `nt_db`, or `nt_msg.db`
 * directly) and validates the `QQ_NT DB` 1024-byte header.
 */
export async function inspectNtqqSource(
  rawPath: string,
  expectedDirName: string | null,
  expectedUin: number | null = null,
): Promise<NtqqSourceInfo> {
  const abs = resolve(rawPath);
  let rootDir: string;
  let msgDbPath: string;

  const baseName = basename(abs);
  if (baseName === 'nt_msg.db' && (await existsFile(abs))) {
    msgDbPath = abs;
    const parent = dirname(abs);
    rootDir = basename(parent) === 'nt_db' ? dirname(parent) : parent;
  } else if (baseName === 'nt_db' && (await existsFile(join(abs, 'nt_msg.db')))) {
    msgDbPath = join(abs, 'nt_msg.db');
    rootDir = dirname(abs);
  } else if (await existsFile(join(abs, 'nt_db', 'nt_msg.db'))) {
    rootDir = abs;
    msgDbPath = join(abs, 'nt_db', 'nt_msg.db');
  } else if (await existsFile(join(abs, 'nt_qq', 'nt_db', 'nt_msg.db'))) {
    rootDir = join(abs, 'nt_qq');
    msgDbPath = join(abs, 'nt_qq', 'nt_db', 'nt_msg.db');
  } else if (expectedDirName && (await existsFile(join(abs, expectedDirName, 'nt_db', 'nt_msg.db')))) {
    rootDir = join(abs, expectedDirName);
    msgDbPath = join(rootDir, 'nt_db', 'nt_msg.db');
  } else if (
    expectedUin !== null &&
    (await existsFile(join(abs, String(expectedUin), 'nt_qq', 'nt_db', 'nt_msg.db')))
  ) {
    rootDir = join(abs, String(expectedUin), 'nt_qq');
    msgDbPath = join(rootDir, 'nt_db', 'nt_msg.db');
  } else if (
    expectedUin !== null &&
    expectedDirName &&
    (await existsFile(join(abs, String(expectedUin), expectedDirName, 'nt_db', 'nt_msg.db')))
  ) {
    rootDir = join(abs, String(expectedUin), expectedDirName);
    msgDbPath = join(rootDir, 'nt_db', 'nt_msg.db');
  } else {
    throw new Error('所选目录中未找到原版 QQ 聊天记录数据库 (nt_db/nt_msg.db)');
  }

  const dbDir = dirname(msgDbPath);
  const [msgInfo, header, hasProfileDb, hasGroupDb, hasMediaDir] = await Promise.all([
    stat(msgDbPath),
    readNtDbExtHeader(msgDbPath),
    existsFile(join(dbDir, 'profile_info.db')),
    existsFile(join(dbDir, 'group_info.db')),
    existsDir(join(rootDir, 'nt_data')),
  ]);

  const matchesActiveAccount = matchesAccountDir(rootDir, expectedDirName, expectedUin);

  return {
    rootDir,
    msgDbPath,
    msgDbBytes: msgInfo.size,
    hmacAlgorithm: header.hmacAlgorithm,
    hasProfileDb,
    hasGroupDb,
    hasMediaDir,
    matchesActiveAccount,
  };
}

/** Candidate default NTQQ data directories for the active account across macOS, Windows, and Linux. */
export function defaultNtqqCandidatePaths(uin: number, uid: string): string[] {
  const home = homedir();
  const dirName = computeNtQqDirName(uid);
  if (process.platform === 'darwin') {
    return [
      join(home, 'Library', 'Containers', 'com.tencent.qq', 'Data', 'Library', 'Application Support', 'QQ', dirName),
      join(home, 'Library', 'Application Support', 'QQ', dirName),
    ];
  }
  if (process.platform === 'win32') {
    const docs = join(home, 'Documents', 'Tencent Files', String(uin));
    return [join(docs, 'nt_qq'), join(docs, dirName)];
  }
  return [join(home, '.config', 'QQ', dirName)];
}

/** Attempts to auto-detect the local NTQQ data directory for `(uin, uid)`, returning null when absent. */
export async function detectLocalNtqqSource(uin: number, uid: string): Promise<NtqqSourceInfo | null> {
  const expectedDirName = computeNtQqDirName(uid);
  for (const candidate of defaultNtqqCandidatePaths(uin, uid)) {
    try {
      return await inspectNtqqSource(candidate, expectedDirName, uin);
    } catch {
      // Try next candidate path.
    }
  }
  return null;
}
