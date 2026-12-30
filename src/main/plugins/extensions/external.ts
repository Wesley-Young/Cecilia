import { AppError } from '@acidify/cecilia-core/errors';
import {
  type ExtensionManifest,
  type ExternalPluginManifest,
  type ExternalPluginUpdateConfig,
  extensionIdPattern,
  extensionPermissions,
  githubRepoPattern,
  maxPluginIconBytes,
  maxPluginZipFileBytes,
  type PluginConfigField,
  type PluginConfigSchema,
  pluginApiVersion,
  pluginIconFilename,
} from '@acidify/cecilia-core/model/extension';
import {
  checkProtocolCommandAllowed,
  maxProtocolCommandsPerPlugin,
  protocolCommandPattern,
} from '@acidify/cecilia-core/model/protocol';
import { parseSemVer, satisfiesMinVersion } from '@acidify/cecilia-core/model/semver';
import type { Logger } from '@fraqjs/kernel';
import { z } from 'zod';

import { extractZip, type ZipEntry } from '#main/plugins/media/zip.ts';
import type { MainExtensionModule } from './types.ts';

import type { Dirent } from 'node:fs';
import { cp, lstat, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const mainEntryExts = new Set(['.mjs', '.js', '.cjs']);
const rendererEntryExts = new Set(['.mjs', '.js']);
const styleEntryExts = new Set(['.css']);
const maxPluginZipEntries = 512;
const maxPluginZipTotalBytes = 48 * 1024 * 1024;
const maxUpdateUrlLength = 2048;

function isPrivateOrLoopbackIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a = 0, b = 0] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function isUnsafeUpdateHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower) return true;
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local')) return true;
  // Reject raw integer / hex / octal IPv4 encodings (e.g. http://2130706433).
  if (/^(0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(lower)) return true;

  const ipKind = isIP(lower);
  if (ipKind === 4) return isPrivateOrLoopbackIPv4(lower);
  if (ipKind === 6) {
    if (lower === '::' || lower === '::1') return true;
    const mappedV4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(lower);
    if (mappedV4?.[1]) return isPrivateOrLoopbackIPv4(mappedV4[1]);
    // fc00::/7 (unique local), fe80::/10 (link-local), ff00::/8 (multicast).
    const firstHextet = Number.parseInt(lower.split(':')[0] || '0', 16);
    if ((firstHextet & 0xfe00) === 0xfc00) return true;
    if ((firstHextet & 0xffc0) === 0xfe80) return true;
    if ((firstHextet & 0xff00) === 0xff00) return true;
  }
  return false;
}

/** Validates that a plugin update / download URL uses strict HTTPS and does not target loopback or private hosts. */
export function normalizeSafeUpdateUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxUpdateUrlLength) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (isUnsafeUpdateHost(parsed.hostname)) return null;
  return parsed.href;
}

const updateConfigSchema: z.ZodType<ExternalPluginUpdateConfig> = z.discriminatedUnion('provider', [
  z.object({
    provider: z.literal('github-release'),
    repo: z.string().trim().max(128, 'update.repo 过长').regex(githubRepoPattern, 'update.repo 必须为 owner/name 格式'),
    assetPattern: z
      .string()
      .trim()
      .min(1, 'update.assetPattern 不能为空')
      .max(128, 'update.assetPattern 过长')
      .refine((v) => !v.includes('/') && !v.includes('\\'), 'update.assetPattern 不能包含路径分隔符')
      .optional(),
    includePrerelease: z.boolean().optional(),
  }),
  z.object({
    provider: z.literal('json'),
    url: z
      .string()
      .trim()
      .max(512, 'update.url 过长')
      .transform((value, ctx) => {
        const normalized = normalizeSafeUpdateUrl(value);
        if (!normalized) {
          ctx.addIssue({ code: 'custom', message: 'update.url 必须为合法的 https:// 公网地址' });
          return z.NEVER;
        }
        return normalized;
      }),
  }),
]);

const configFieldBaseShape = {
  title: z.string().trim().min(1, '配置项标题不能为空').max(64, '配置项标题过长'),
  description: z.string().trim().max(200, '配置项说明过长').optional(),
};

const configFieldSchema: z.ZodType<PluginConfigField> = z.discriminatedUnion('type', [
  z.object({
    ...configFieldBaseShape,
    type: z.literal('boolean'),
    default: z.boolean().optional(),
  }),
  z.object({
    ...configFieldBaseShape,
    type: z.literal('string'),
    default: z.string().optional(),
    placeholder: z.string().max(120).optional(),
    minLength: z.number().int().min(0).optional(),
    maxLength: z.number().int().min(1).optional(),
    monospace: z.boolean().optional(),
    multiline: z.boolean().optional(),
  }),
  z.object({
    ...configFieldBaseShape,
    type: z.literal('number'),
    default: z.number().finite().optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    step: z.number().positive().optional(),
  }),
  z.object({
    ...configFieldBaseShape,
    type: z.literal('enum'),
    default: z.string().optional(),
    options: z
      .array(
        z.object({
          value: z.string().min(1),
          label: z.string().trim().min(1).max(64),
        }),
      )
      .min(1, '枚举配置项至少需要一个选项'),
  }),
  z.object({
    ...configFieldBaseShape,
    type: z.literal('secret'),
    placeholder: z.string().max(120).optional(),
  }),
  z.object({
    ...configFieldBaseShape,
    type: z.literal('string-list'),
    default: z.array(z.string()).optional(),
    placeholder: z.string().max(120).optional(),
    maxItems: z.number().int().min(1).optional(),
  }),
]);

const protocolCommandListSchema = z
  .array(z.string().trim().regex(protocolCommandPattern, '协议命令格式无效（不允许通配符或空白字符）'))
  .max(maxProtocolCommandsPerPlugin, `单插件最多声明 ${maxProtocolCommandsPerPlugin} 个协议命令`)
  .optional();

const externalManifestSchema = z.object({
  apiVersion: z.number({ error: `manifest.json 缺少有效的 apiVersion（必须为 ${pluginApiVersion}）` }).int(),
  id: z.string().trim().regex(extensionIdPattern, '插件 ID 格式无效（仅允许小写字母、数字和 . _ -）'),
  name: z.string().trim().min(1, '插件名称不能为空').max(64, '插件名称过长'),
  description: z.string().trim().max(200, '插件简介过长').default(''),
  version: z.string().trim().min(1, '版本号不能为空').max(32, '版本号过长'),
  author: z.string().trim().min(1).max(64).optional(),
  minCeciliaVersion: z
    .string()
    .trim()
    .max(32, 'minCeciliaVersion 过长')
    .refine((value) => parseSemVer(value) !== null, 'minCeciliaVersion 必须为有效的 SemVer 版本号')
    .optional(),
  permissions: z.array(z.enum(extensionPermissions)).default([]),
  protocolCommands: protocolCommandListSchema,
  protocolPushCommands: protocolCommandListSchema,
  main: z.string().trim().min(1).max(200).optional(),
  renderer: z.string().trim().min(1).max(200).optional(),
  styles: z.string().trim().min(1).max(200).optional(),
  defaultConfig: z.record(z.string(), z.unknown()).optional(),
  configSchema: z.record(z.string().min(1).max(64), configFieldSchema).optional(),
  update: updateConfigSchema.optional(),
});

// Compile-time check: parsed manifest matches the SDK's `ExternalPluginManifest` once `apiVersion` is verified.
type ParsedExternalManifest = Omit<z.output<typeof externalManifestSchema>, 'apiVersion'> & {
  apiVersion: typeof pluginApiVersion;
};
type AssertManifestCompatible = ParsedExternalManifest extends ExternalPluginManifest ? true : never;
const _assertManifestCompatible: AssertManifestCompatible = true;
void _assertManifestCompatible;

export interface DiscoveredExternalExtension {
  manifest: ExtensionManifest;
  dir: string;
  mainPath?: string;
  defaultConfig?: Record<string, unknown>;
  /** Base64 data URL of a validated root `icon.svg` for pre-install confirmation previews. */
  iconDataUrl?: string;
}

export interface LoadExternalManifestOptions {
  /** When false, invalid `icon.svg` files warn and fall back to the default icon instead of rejecting the plugin. */
  strictIcon?: boolean;
  logger?: Logger;
}

export type LoadedMainModule = MainExtensionModule;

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

const svgUtf8Decoder = new TextDecoder('utf-8', { fatal: true });
const disallowedSvgPattern =
  /<!(?:doctype|entity)\b|<(?:script|foreignobject|iframe|object|embed)\b|\bon[a-z]+\s*=|\bjavascript\s*:/i;

function validatePluginIconSvg(bytes: Uint8Array): void {
  if (bytes.byteLength === 0) {
    throw new AppError('bad_request', `${pluginIconFilename} 不能为空`);
  }
  if (bytes.byteLength > maxPluginIconBytes) {
    throw new AppError(
      'bad_request',
      `${pluginIconFilename} 文件过大（上限 ${Math.floor(maxPluginIconBytes / 1024)} KB）`,
    );
  }
  let text: string;
  try {
    text = svgUtf8Decoder.decode(bytes);
  } catch {
    throw new AppError('bad_request', `${pluginIconFilename} 必须为有效的 UTF-8 SVG 文件`);
  }
  const cleaned = text
    .replace(/^\uFEFF/, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .trim();
  const rootMatch = /^<svg(?:\s[^>]*)?>/i.exec(cleaned);
  if (!rootMatch || !/<\/svg>\s*$/i.test(cleaned)) {
    throw new AppError('bad_request', `${pluginIconFilename} 必须为有效的 <svg> 文档`);
  }
  if (!/\bviewBox\s*=/i.test(rootMatch[0])) {
    throw new AppError('bad_request', `${pluginIconFilename} 的 <svg> 根元素必须声明 viewBox 属性`);
  }
  if (disallowedSvgPattern.test(cleaned)) {
    throw new AppError('bad_request', `${pluginIconFilename} 包含禁止使用的脚本、嵌入对象或事件属性`);
  }
}

async function loadOptionalPluginIcon(
  realRoot: string,
  options?: LoadExternalManifestOptions,
): Promise<{ hasIcon: boolean; iconDataUrl?: string }> {
  const candidate = resolve(realRoot, pluginIconFilename);
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(candidate);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { hasIcon: false };
    }
    if (options?.strictIcon === false) {
      options.logger?.warn(`Failed to stat ${pluginIconFilename} in ${realRoot}`, error);
      return { hasIcon: false };
    }
    throw new AppError('bad_request', `无法读取 ${pluginIconFilename}`);
  }

  try {
    if (!info.isFile()) {
      throw new AppError('bad_request', `${pluginIconFilename} 必须是普通文件`);
    }
    const realTarget = await realpath(candidate);
    if (!realTarget.startsWith(realRoot + sep)) {
      throw new AppError('bad_request', `${pluginIconFilename} 符号链接不能指向插件目录外`);
    }
    const bytes = await readFile(realTarget);
    validatePluginIconSvg(bytes);
    return {
      hasIcon: true,
      iconDataUrl: `data:image/svg+xml;base64,${bytes.toString('base64')}`,
    };
  } catch (error) {
    if (options?.strictIcon === false) {
      options.logger?.warn(`Ignoring invalid ${pluginIconFilename} in ${realRoot}`, error);
      return { hasIcon: false };
    }
    throw error;
  }
}

/** Parses and validates `<dir>/manifest.json` along with its declared main/renderer entrypoints and optional `icon.svg`. */
export async function loadExternalExtensionManifest(
  dir: string,
  reservedIds: ReadonlySet<string>,
  revision: number,
  appVersion?: string,
  options?: LoadExternalManifestOptions,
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
  if (data.apiVersion !== pluginApiVersion) {
    throw new AppError(
      'bad_request',
      `该插件需要插件 API v${data.apiVersion}，当前 Cecilia 仅支持 v${pluginApiVersion}`,
    );
  }
  if (data.minCeciliaVersion && appVersion && !satisfiesMinVersion(appVersion, data.minCeciliaVersion)) {
    throw new AppError(
      'bad_request',
      `该插件需要 Cecilia v${data.minCeciliaVersion} 或更高版本（当前 v${appVersion}）`,
    );
  }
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

  let stylesEntry: string | undefined;
  if (data.styles) {
    const rel = normalizeEntryRelPath(data.styles, styleEntryExts, 'styles');
    await resolveVerifiedFile(dir, rel, 'styles');
    stylesEntry = rel;
  }

  const configSchema: PluginConfigSchema | undefined = data.configSchema;
  const schemaDefaults: Record<string, unknown> = {};
  if (configSchema) {
    for (const [key, field] of Object.entries(configSchema)) {
      if ('default' in field && field.default !== undefined) {
        schemaDefaults[key] = field.default;
      }
    }
  }
  const mergedDefaultConfig =
    Object.keys(schemaDefaults).length > 0 || data.defaultConfig
      ? { ...schemaDefaults, ...(data.defaultConfig ?? {}) }
      : undefined;

  const permissions = [...new Set(data.permissions)];
  const protocolCommands = data.protocolCommands ? [...new Set(data.protocolCommands)] : [];
  const protocolPushCommands = data.protocolPushCommands ? [...new Set(data.protocolPushCommands)] : [];
  const hasProtocolSend = permissions.includes('protocol:send');
  const hasProtocolReceive = permissions.includes('protocol:receive');

  if (hasProtocolSend && protocolCommands.length === 0) {
    throw new AppError('bad_request', '声明 protocol:send 权限时必须在 protocolCommands 中列出具体命令');
  }
  if (!hasProtocolSend && protocolCommands.length > 0) {
    throw new AppError('bad_request', '声明 protocolCommands 时必须同时申请 protocol:send 权限');
  }
  if (hasProtocolReceive && protocolPushCommands.length === 0) {
    throw new AppError('bad_request', '声明 protocol:receive 权限时必须在 protocolPushCommands 中列出具体推送命令');
  }
  if (!hasProtocolReceive && protocolPushCommands.length > 0) {
    throw new AppError('bad_request', '声明 protocolPushCommands 时必须同时申请 protocol:receive 权限');
  }
  if ((hasProtocolSend || hasProtocolReceive) && !mainPath) {
    throw new AppError('bad_request', '使用底层协议收发权限的插件必须提供 main 后台入口');
  }
  for (const cmd of [...protocolCommands, ...protocolPushCommands]) {
    const check = checkProtocolCommandAllowed(cmd);
    if (!check.ok) {
      throw new AppError('bad_request', check.reason ?? `插件声明了禁止访问的协议命令：${cmd}`);
    }
  }

  const realDir = await realpath(dir);
  const icon = await loadOptionalPluginIcon(realDir, options);

  const manifest: ExtensionManifest = {
    id: data.id,
    name: data.name,
    description: data.description,
    version: data.version,
    ...(data.author ? { author: data.author } : {}),
    ...(data.minCeciliaVersion ? { minCeciliaVersion: data.minCeciliaVersion } : {}),
    source: 'external',
    essential: false,
    toggleable: true,
    defaultEnabled: false,
    permissions,
    ...(protocolCommands.length > 0 ? { protocolCommands } : {}),
    ...(protocolPushCommands.length > 0 ? { protocolPushCommands } : {}),
    ...(configSchema ? { configSchema } : {}),
    ...(data.update ? { update: data.update } : {}),
    ...(mainPath ? { hasMainEntry: true } : {}),
    ...(rendererEntry ? { rendererEntry } : {}),
    ...(stylesEntry ? { stylesEntry } : {}),
    ...(icon.hasIcon ? { hasIcon: true } : {}),
    revision,
  };

  return {
    manifest,
    dir: realDir,
    ...(mainPath ? { mainPath } : {}),
    ...(mergedDefaultConfig ? { defaultConfig: mergedDefaultConfig } : {}),
    ...(icon.iconDataUrl ? { iconDataUrl: icon.iconDataUrl } : {}),
  };
}

/** Removes leftover `.staging-*` / `.backup-*` directories from interrupted installs or updates on startup. */
export async function cleanupStalePluginTempDirs(pluginsDir: string, logger: Logger): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await readdir(pluginsDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn(`Failed to scan plugins directory for stale temp folders: ${pluginsDir}`, error);
    }
    return;
  }
  await Promise.all(
    entries
      .filter((entry) => entry.name.startsWith('.staging-') || entry.name.startsWith('.backup-'))
      .map((entry) => rm(join(pluginsDir, entry.name), { recursive: true, force: true }).catch(() => undefined)),
  );
}

/** Scans `<pluginsDir>/*` for valid external plugin directories, skipping invalid or duplicate entries safely. */
export async function discoverExternalExtensions(
  pluginsDir: string,
  reservedIds: ReadonlySet<string>,
  revision: number,
  logger: Logger,
  appVersion?: string,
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
      const ext = await loadExternalExtensionManifest(fullPath, reservedIds, revision, appVersion, {
        strictIcon: false,
        logger,
      });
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

function unwrapZipRoot(entries: readonly ZipEntry[]): ZipEntry[] {
  if (entries.some((entry) => entry.path === 'manifest.json')) {
    return [...entries];
  }
  const firstSlash = entries[0]?.path.indexOf('/') ?? -1;
  if (firstSlash <= 0) {
    throw new AppError('bad_request', '压缩包根目录中缺少 manifest.json');
  }
  const prefix = entries[0].path.slice(0, firstSlash + 1);
  if (!entries.every((entry) => entry.path.startsWith(prefix))) {
    throw new AppError('bad_request', '压缩包根目录中缺少 manifest.json');
  }
  const stripped = entries
    .map((entry) => ({ path: entry.path.slice(prefix.length), data: entry.data }))
    .filter((entry) => entry.path.length > 0);
  if (!stripped.some((entry) => entry.path === 'manifest.json')) {
    throw new AppError('bad_request', '压缩包根目录中缺少 manifest.json');
  }
  return stripped;
}

/**
 * Extracts a plugin ZIP buffer into `stagingDir`, supporting both flat archives and single-root-folder archives
 * (such as Finder or GitHub release zips). Enforces size and path-containment limits.
 */
export async function extractExternalPluginZipBytes(bytes: Uint8Array, stagingDir: string): Promise<void> {
  if (bytes.byteLength === 0) {
    throw new AppError('bad_request', '压缩包为空');
  }
  if (bytes.byteLength > maxPluginZipFileBytes) {
    throw new AppError('bad_request', '插件压缩包过大（上限 32 MB）');
  }

  let entries: ZipEntry[];
  try {
    entries = await extractZip(bytes, {
      maxEntries: maxPluginZipEntries,
      maxTotalBytes: maxPluginZipTotalBytes,
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('bad_request', '插件压缩包无效、已损坏或包含不支持的压缩格式');
  }

  if (entries.length === 0) {
    throw new AppError('bad_request', '压缩包内没有可用文件');
  }

  const normalized = unwrapZipRoot(entries);
  await mkdir(stagingDir, { recursive: true });
  const realStaging = await realpath(stagingDir);

  for (const entry of normalized) {
    const target = resolve(realStaging, entry.path);
    if (!target.startsWith(realStaging + sep)) {
      throw new AppError('bad_request', `压缩包包含非法路径：${entry.path}`);
    }
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, entry.data);
  }
}

/** Reads a ZIP file from disk and extracts it safely into `stagingDir`. */
export async function extractExternalPluginZip(zipFilePath: string, stagingDir: string): Promise<void> {
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(zipFilePath);
  } catch {
    throw new AppError('bad_request', '无法读取所选压缩包');
  }
  if (!info.isFile()) {
    throw new AppError('bad_request', '请选择有效的 ZIP 文件');
  }
  if (info.size > maxPluginZipFileBytes) {
    throw new AppError('bad_request', '插件压缩包过大（上限 32 MB）');
  }
  const bytes = await readFile(zipFilePath);
  await extractExternalPluginZipBytes(bytes, stagingDir);
}
