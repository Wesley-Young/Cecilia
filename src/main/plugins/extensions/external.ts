import type { Logger } from '@fraqjs/kernel';
import { z } from 'zod';

import { AppError } from '#core/errors.ts';
import { type ExtensionManifest, extensionIdPattern } from '#core/model/extension.ts';
import type { MainExtensionContext } from './types.ts';

import type { Dirent } from 'node:fs';
import { cp, lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const mainEntryExts = new Set(['.mjs', '.js', '.cjs']);
const rendererEntryExts = new Set(['.mjs', '.js']);

const externalManifestSchema = z.object({
  id: z.string().trim().regex(extensionIdPattern, '插件 ID 格式无效（仅允许小写字母、数字和 . _ -）'),
  name: z.string().trim().min(1, '插件名称不能为空').max(64, '插件名称过长'),
  description: z.string().trim().max(200, '插件简介过长').default(''),
  version: z.string().trim().min(1, '版本号不能为空').max(32, '版本号过长'),
  author: z.string().trim().min(1).max(64).optional(),
  permissions: z.array(z.enum(['network', 'secrets', 'storage', 'cache'])).default([]),
  main: z.string().trim().min(1).max(200).optional(),
  renderer: z.string().trim().min(1).max(200).optional(),
  defaultConfig: z.record(z.string(), z.unknown()).optional(),
});

export interface DiscoveredExternalExtension {
  manifest: ExtensionManifest;
  dir: string;
  mainPath?: string;
  defaultConfig?: Record<string, unknown>;
}

export interface LoadedMainModule {
  activate?: (ctx: MainExtensionContext) => void | Promise<void>;
  deactivate?: () => void | Promise<void>;
}

function normalizeEntryRelPath(raw: string, allowedExts: ReadonlySet<string>, field: string): string {
  const normalized = raw.replace(/^\.\//, '');
  if (!normalized || normalized.startsWith('/') || normalized.includes('\\') || normalized.includes('\0')) {
    throw new AppError('bad_request', `manifest.json 中的 ${field} 路径无效`);
  }
  const parts = normalized.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.startsWith('.')) {
      throw new AppError('bad_request', `manifest.json 中的 ${field} 路径不能越出插件目录`);
    }
  }
  const ext = extname(parts.at(-1) ?? '').toLowerCase();
  if (!allowedExts.has(ext)) {
    throw new AppError('bad_request', `manifest.json 中的 ${field} 仅支持 ${[...allowedExts].join(' / ')} 文件`);
  }
  return parts.join('/');
}

async function resolveVerifiedFile(rootDir: string, relPath: string, field: string): Promise<string> {
  const realRoot = await realpath(rootDir);
  const candidate = resolve(realRoot, relPath);
  if (!candidate.startsWith(realRoot + sep)) {
    throw new AppError('bad_request', `manifest.json 中的 ${field} 路径越界`);
  }
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(candidate);
  } catch {
    throw new AppError('bad_request', `找不到 ${field} 入口文件：${relPath}`);
  }
  if (!info.isFile()) {
    throw new AppError('bad_request', `${field} 入口必须指向文件：${relPath}`);
  }
  const realTarget = await realpath(candidate);
  if (!realTarget.startsWith(realRoot + sep)) {
    throw new AppError('bad_request', `${field} 符号链接不能指向插件目录外`);
  }
  return realTarget;
}

/** Parses and validates `<dir>/manifest.json` along with its declared main/renderer entrypoints. */
export async function loadExternalExtensionManifest(
  dir: string,
  reservedIds: ReadonlySet<string>,
  revision: number,
): Promise<DiscoveredExternalExtension> {
  const manifestPath = join(dir, 'manifest.json');
  let raw: string;
  try {
    raw = await readFile(manifestPath, 'utf8');
  } catch {
    throw new AppError('bad_request', '所选目录中缺少 manifest.json');
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new AppError('bad_request', 'manifest.json 不是有效的 JSON');
  }

  const parsed = externalManifestSchema.safeParse(json);
  if (!parsed.success) {
    throw new AppError('bad_request', parsed.error.issues[0]?.message ?? 'manifest.json 校验失败');
  }
  const data = parsed.data;
  if (reservedIds.has(data.id)) {
    throw new AppError('conflict', `插件 ID「${data.id}」与内置插件冲突`);
  }

  let mainPath: string | undefined;
  if (data.main) {
    const rel = normalizeEntryRelPath(data.main, mainEntryExts, 'main');
    mainPath = await resolveVerifiedFile(dir, rel, 'main');
  }

  let rendererEntry: string | undefined;
  if (data.renderer) {
    const rel = normalizeEntryRelPath(data.renderer, rendererEntryExts, 'renderer');
    await resolveVerifiedFile(dir, rel, 'renderer');
    rendererEntry = rel;
  }

  const manifest: ExtensionManifest = {
    id: data.id,
    name: data.name,
    description: data.description,
    version: data.version,
    ...(data.author ? { author: data.author } : {}),
    source: 'external',
    essential: false,
    toggleable: true,
    defaultEnabled: false,
    permissions: [...new Set(data.permissions)],
    ...(rendererEntry ? { rendererEntry } : {}),
    revision,
  };

  return {
    manifest,
    dir: await realpath(dir),
    ...(mainPath ? { mainPath } : {}),
    ...(data.defaultConfig ? { defaultConfig: data.defaultConfig } : {}),
  };
}

/** Scans `<pluginsDir>/*` for valid external plugin directories, skipping invalid or duplicate entries safely. */
export async function discoverExternalExtensions(
  pluginsDir: string,
  reservedIds: ReadonlySet<string>,
  revision: number,
  logger: Logger,
): Promise<DiscoveredExternalExtension[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(pluginsDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn(`Failed to scan external plugins directory ${pluginsDir}`, error);
    }
    return [];
  }

  const seenIds = new Set<string>();
  const discovered: DiscoveredExternalExtension[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = join(pluginsDir, entry.name);
    let isDir = entry.isDirectory();
    if (!isDir && entry.isSymbolicLink()) {
      try {
        isDir = (await stat(fullPath)).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) continue;

    try {
      const ext = await loadExternalExtensionManifest(fullPath, reservedIds, revision);
      if (seenIds.has(ext.manifest.id)) {
        logger.warn(`Duplicate external plugin ID "${ext.manifest.id}" in ${fullPath}; skipping`);
        continue;
      }
      seenIds.add(ext.manifest.id);
      discovered.push(ext);
    } catch (error) {
      logger.warn(`Skipping invalid external plugin in ${fullPath}`, error);
    }
  }

  discovered.sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
  return discovered;
}

/** Dynamically imports an external plugin's main-process ESM/CJS entry with cache-busting revision query. */
export async function loadExternalMainModule(mainPath: string, revision: number): Promise<LoadedMainModule> {
  const url = `${pathToFileURL(mainPath).href}?v=${revision}`;
  const mod = (await import(url)) as Record<string, unknown>;
  const target = mod.default && typeof mod.default === 'object' ? (mod.default as Record<string, unknown>) : mod;
  const activate =
    typeof target.activate === 'function' ? (target.activate as LoadedMainModule['activate']) : undefined;
  const deactivate =
    typeof target.deactivate === 'function' ? (target.deactivate as LoadedMainModule['deactivate']) : undefined;
  return {
    ...(activate ? { activate } : {}),
    ...(deactivate ? { deactivate } : {}),
  };
}

/** Copies a validated plugin directory into `<pluginsDir>/<id>`, omitting VCS metadata and escaping symlinks. */
export async function copyExternalPluginDir(sourceDir: string, targetDir: string): Promise<void> {
  const realSource = await realpath(sourceDir);
  await cp(realSource, targetDir, {
    recursive: true,
    force: true,
    dereference: false,
    filter: async (src) => {
      const base = src.slice(realSource.length);
      if (base.includes(`${sep}.git`) || base.endsWith(`${sep}.DS_Store`)) return false;
      try {
        const info = await lstat(src);
        if (info.isSymbolicLink()) {
          const linked = await realpath(src);
          return linked.startsWith(realSource + sep) || linked === realSource;
        }
      } catch {
        return false;
      }
      return true;
    },
  });
}
