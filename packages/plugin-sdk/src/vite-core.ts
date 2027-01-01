import type { Plugin, ResolvedConfig } from 'vite';

import {
  type ExtensionPermission,
  type ExternalPluginManifest,
  type ExternalPluginUpdateConfig,
  extensionIdPattern,
  extensionPermissions,
  githubRepoPattern,
  maxPluginIconBytes,
  type PluginConfigField,
  type PluginConfigSchema,
  pluginApiVersion,
  pluginIconFilename,
} from './index.ts';
import { maxProtocolCommandsPerPlugin, protocolCommandPattern } from './protocol.ts';

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, posix, resolve, sep } from 'node:path';
import { deflateRawSync } from 'node:zlib';

const virtualPrefix = '\0cecilia-sdk:';
const bridgeTargets: Readonly<Record<string, string>> = {
  react: `${virtualPrefix}react`,
  'react-dom': `${virtualPrefix}react-dom`,
  'react/jsx-runtime': `${virtualPrefix}jsx-runtime`,
  'react/jsx-dev-runtime': `${virtualPrefix}jsx-dev-runtime`,
  '@tanstack/react-query': `${virtualPrefix}react-query`,
};

const sdkGuardSnippet = [
  'const sdk = globalThis.__CECILIA_SDK__;',
  'if (!sdk) throw new Error("Cecilia renderer SDK runtime bridge (`globalThis.__CECILIA_SDK__`) is not available.");',
].join('\n');

const virtualModules: Readonly<Record<string, string>> = {
  [`${virtualPrefix}react`]: [
    sdkGuardSnippet,
    'const React = sdk.React;',
    'export default React;',
    'export const {',
    '  Children, Component, Fragment, Profiler, PureComponent, StrictMode, Suspense,',
    '  act, cache, cloneElement, createContext, createElement, createRef, forwardRef,',
    '  isValidElement, lazy, memo, startTransition, use, useActionState, useCallback,',
    '  useContext, useDebugValue, useDeferredValue, useEffect, useId, useImperativeHandle,',
    '  useInsertionEffect, useLayoutEffect, useMemo, useOptimistic, useReducer, useRef,',
    '  useState, useSyncExternalStore, useTransition, version,',
    '} = React;',
  ].join('\n'),
  [`${virtualPrefix}react-dom`]: [
    sdkGuardSnippet,
    'const ReactDOM = sdk.ReactDOM;',
    'if (!ReactDOM) throw new Error("Cecilia renderer SDK runtime bridge does not expose `ReactDOM`. Please upgrade Cecilia.");',
    'export default ReactDOM;',
    'export const {',
    '  browser, createPortal, flushSync, preconnect, prefetchDNS, preinit, preinitModule,',
    '  preload, preloadModule, requestFormReset, unstable_batchedUpdates,',
    '  useFormState, useFormStatus, version,',
    '} = ReactDOM;',
  ].join('\n'),
  [`${virtualPrefix}jsx-runtime`]: [sdkGuardSnippet, 'export const { jsx, jsxs, Fragment } = sdk.jsxRuntime;'].join(
    '\n',
  ),
  [`${virtualPrefix}jsx-dev-runtime`]: [
    sdkGuardSnippet,
    'export const { jsx, jsxs, Fragment } = sdk.jsxRuntime;',
    'export const jsxDEV = jsx;',
  ].join('\n'),
  [`${virtualPrefix}react-query`]: [
    sdkGuardSnippet,
    'export const { useQuery, useMutation, useInfiniteQuery, useQueryClient } = sdk.query;',
  ].join('\n'),
};

const permissionSet = new Set<string>(extensionPermissions);
const mainEntryExts = new Set(['.mjs', '.js', '.cjs']);
const rendererEntryExts = new Set(['.mjs', '.js']);
const styleEntryExts = new Set(['.css']);
const semverPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function validateUpdateConfig(raw: unknown): ExternalPluginUpdateConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('manifest.json: "update" must be an object');
  }
  const rec = raw as Record<string, unknown>;
  if (rec.provider === 'github-release') {
    if (typeof rec.repo !== 'string' || !githubRepoPattern.test(rec.repo.trim()) || rec.repo.trim().length > 128) {
      throw new Error('manifest.json: update.repo must be in "owner/name" format');
    }
    let assetPattern: string | undefined;
    if (rec.assetPattern !== undefined) {
      if (
        typeof rec.assetPattern !== 'string' ||
        !rec.assetPattern.trim() ||
        rec.assetPattern.trim().length > 128 ||
        rec.assetPattern.includes('/') ||
        rec.assetPattern.includes('\\')
      ) {
        throw new Error('manifest.json: update.assetPattern must be a filename glob without path separators');
      }
      assetPattern = rec.assetPattern.trim();
    }
    if (rec.includePrerelease !== undefined && typeof rec.includePrerelease !== 'boolean') {
      throw new Error('manifest.json: update.includePrerelease must be a boolean');
    }
    return {
      provider: 'github-release',
      repo: rec.repo.trim(),
      ...(assetPattern ? { assetPattern } : {}),
      ...(rec.includePrerelease !== undefined ? { includePrerelease: rec.includePrerelease } : {}),
    };
  }
  if (rec.provider === 'json') {
    if (typeof rec.url !== 'string' || !rec.url.trim() || rec.url.trim().length > 512) {
      throw new Error('manifest.json: update.url must be a valid https:// URL');
    }
    let parsed: URL;
    try {
      parsed = new URL(rec.url.trim());
    } catch {
      throw new Error('manifest.json: update.url must be a valid https:// URL');
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      throw new Error('manifest.json: update.url must use https:// without embedded credentials');
    }
    return {
      provider: 'json',
      url: parsed.href,
    };
  }
  throw new Error(`manifest.json: unsupported update.provider "${String(rec.provider)}"`);
}

function assertRelativeEntry(value: unknown, allowedExts: ReadonlySet<string>, field: string) {
  if (typeof value !== 'string') {
    throw new Error(`manifest.json: "${field}" must be a non-empty string`);
  }
  const trimmed = value.trim().replace(/^\.\//, '');
  if (!trimmed || trimmed.length > 200 || trimmed.startsWith('/') || trimmed.includes('\\') || trimmed.includes('\0')) {
    throw new Error(`manifest.json: "${field}" has an invalid relative path`);
  }
  const parts = trimmed.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.startsWith('.')) {
      throw new Error(`manifest.json: "${field}" must stay inside the plugin directory without hidden segments`);
    }
  }
  const ext = extname(parts.at(-1) ?? '').toLowerCase();
  if (!allowedExts.has(ext)) {
    throw new Error(`manifest.json: "${field}" must end with ${[...allowedExts].join(' / ')}`);
  }
  return parts.join('/');
}

function validateConfigSchema(raw: unknown): PluginConfigSchema {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('manifest.json: "configSchema" must be a plain object');
  }
  const result: Record<string, PluginConfigField> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || key.length > 64) {
      throw new Error(`manifest.json: invalid configSchema key "${key}"`);
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`manifest.json: configSchema["${key}"] must be an object`);
    }
    const field = value as Record<string, unknown>;
    if (typeof field.title !== 'string' || !field.title.trim() || field.title.trim().length > 64) {
      throw new Error(`manifest.json: configSchema["${key}"].title must be 1-64 characters`);
    }
    const description =
      typeof field.description === 'string' && field.description.trim().length > 0
        ? field.description.trim().slice(0, 200)
        : undefined;
    const base = { title: field.title.trim(), ...(description ? { description } : {}) };
    switch (field.type) {
      case 'boolean':
        result[key] = {
          ...base,
          type: 'boolean',
          ...(typeof field.default === 'boolean' ? { default: field.default } : {}),
        };
        break;
      case 'string':
        result[key] = {
          ...base,
          type: 'string',
          ...(typeof field.default === 'string' ? { default: field.default } : {}),
          ...(typeof field.placeholder === 'string' ? { placeholder: field.placeholder } : {}),
          ...(typeof field.minLength === 'number' ? { minLength: field.minLength } : {}),
          ...(typeof field.maxLength === 'number' ? { maxLength: field.maxLength } : {}),
          ...(typeof field.monospace === 'boolean' ? { monospace: field.monospace } : {}),
          ...(typeof field.multiline === 'boolean' ? { multiline: field.multiline } : {}),
        };
        break;
      case 'number':
        result[key] = {
          ...base,
          type: 'number',
          ...(typeof field.default === 'number' && Number.isFinite(field.default) ? { default: field.default } : {}),
          ...(typeof field.min === 'number' && Number.isFinite(field.min) ? { min: field.min } : {}),
          ...(typeof field.max === 'number' && Number.isFinite(field.max) ? { max: field.max } : {}),
          ...(typeof field.step === 'number' && field.step > 0 ? { step: field.step } : {}),
        };
        break;
      case 'enum': {
        if (!Array.isArray(field.options) || field.options.length === 0) {
          throw new Error(`manifest.json: configSchema["${key}"].options must be a non-empty array`);
        }
        const options = field.options.map((opt) => {
          if (!opt || typeof opt !== 'object' || Array.isArray(opt)) {
            throw new Error(`manifest.json: invalid option in configSchema["${key}"]`);
          }
          const rec = opt as Record<string, unknown>;
          if (typeof rec.value !== 'string' || !rec.value || typeof rec.label !== 'string' || !rec.label.trim()) {
            throw new Error(`manifest.json: option in configSchema["${key}"] needs value and label`);
          }
          return { value: rec.value, label: rec.label.trim() };
        });
        result[key] = {
          ...base,
          type: 'enum',
          options,
          ...(typeof field.default === 'string' ? { default: field.default } : {}),
        };
        break;
      }
      case 'secret':
        result[key] = {
          ...base,
          type: 'secret',
          ...(typeof field.placeholder === 'string' ? { placeholder: field.placeholder } : {}),
        };
        break;
      case 'string-list':
        result[key] = {
          ...base,
          type: 'string-list',
          ...(Array.isArray(field.default) && field.default.every((item) => typeof item === 'string')
            ? { default: field.default as string[] }
            : {}),
          ...(typeof field.placeholder === 'string' ? { placeholder: field.placeholder } : {}),
          ...(typeof field.maxItems === 'number' && field.maxItems > 0 ? { maxItems: Math.floor(field.maxItems) } : {}),
        };
        break;
      default:
        throw new Error(`manifest.json: unsupported configSchema["${key}"].type "${String(field.type)}"`);
    }
  }
  return result;
}

/** Validates a parsed `manifest.json` object against Cecilia's Plugin SDK v1 rules. */
export function validatePluginManifest(raw: unknown): ExternalPluginManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('manifest.json must be a JSON object');
  }
  const record = raw as Record<string, unknown>;
  if (record.apiVersion !== pluginApiVersion) {
    throw new Error(`manifest.json: "apiVersion" must be ${pluginApiVersion}`);
  }
  if (typeof record.id !== 'string' || !extensionIdPattern.test(record.id.trim())) {
    throw new Error('manifest.json: "id" must match /^[a-z0-9][a-z0-9._-]{0,63}$/');
  }
  if (typeof record.name !== 'string' || record.name.trim().length === 0 || record.name.trim().length > 64) {
    throw new Error('manifest.json: "name" must be 1-64 characters');
  }
  if (
    record.description !== undefined &&
    (typeof record.description !== 'string' || record.description.trim().length > 200)
  ) {
    throw new Error('manifest.json: "description" must be at most 200 characters');
  }
  if (typeof record.version !== 'string' || record.version.trim().length === 0 || record.version.trim().length > 32) {
    throw new Error('manifest.json: "version" must be 1-32 characters');
  }
  if (
    record.author !== undefined &&
    (typeof record.author !== 'string' || record.author.trim().length === 0 || record.author.trim().length > 64)
  ) {
    throw new Error('manifest.json: "author" must be 1-64 characters');
  }
  let minCeciliaVersion: string | undefined;
  if (record.minCeciliaVersion !== undefined) {
    if (
      typeof record.minCeciliaVersion !== 'string' ||
      record.minCeciliaVersion.trim().length > 32 ||
      !semverPattern.test(record.minCeciliaVersion.trim())
    ) {
      throw new Error('manifest.json: "minCeciliaVersion" must be a valid SemVer string (e.g. 0.26.0)');
    }
    minCeciliaVersion = record.minCeciliaVersion.trim();
  }

  let permissions: ExtensionPermission[] | undefined;
  if (record.permissions !== undefined) {
    if (!Array.isArray(record.permissions)) {
      throw new Error('manifest.json: "permissions" must be an array');
    }
    permissions = [];
    for (const item of record.permissions) {
      if (typeof item !== 'string' || !permissionSet.has(item)) {
        throw new Error(`manifest.json: unsupported permission "${String(item)}"`);
      }
      if (!permissions.includes(item as ExtensionPermission)) {
        permissions.push(item as ExtensionPermission);
      }
    }
  }

  const main = record.main !== undefined ? assertRelativeEntry(record.main, mainEntryExts, 'main') : undefined;
  const renderer =
    record.renderer !== undefined ? assertRelativeEntry(record.renderer, rendererEntryExts, 'renderer') : undefined;
  const styles = record.styles !== undefined ? assertRelativeEntry(record.styles, styleEntryExts, 'styles') : undefined;

  const parseCommandList = (rawList: unknown, field: string) => {
    if (rawList === undefined) return undefined;
    if (!Array.isArray(rawList)) {
      throw new Error(`manifest.json: "${field}" must be an array of exact SSO command strings`);
    }
    const out: string[] = [];
    for (const item of rawList) {
      if (typeof item !== 'string' || !protocolCommandPattern.test(item.trim())) {
        throw new Error(`manifest.json: invalid command "${String(item)}" in "${field}"`);
      }
      const cmd = item.trim();
      if (!out.includes(cmd)) out.push(cmd);
    }
    if (out.length > maxProtocolCommandsPerPlugin) {
      throw new Error(`manifest.json: "${field}" cannot exceed ${maxProtocolCommandsPerPlugin} commands`);
    }
    return out;
  };

  const protocolCommands = parseCommandList(record.protocolCommands, 'protocolCommands');
  const protocolPushCommands = parseCommandList(record.protocolPushCommands, 'protocolPushCommands');
  const hasSendPerm = permissions?.includes('protocol:send') ?? false;
  const hasReceivePerm = permissions?.includes('protocol:receive') ?? false;
  if (hasSendPerm && (!protocolCommands || protocolCommands.length === 0)) {
    throw new Error('manifest.json: "protocol:send" requires a non-empty "protocolCommands" array');
  }
  if (!hasSendPerm && protocolCommands && protocolCommands.length > 0) {
    throw new Error('manifest.json: "protocolCommands" requires the "protocol:send" permission');
  }
  if (hasReceivePerm && (!protocolPushCommands || protocolPushCommands.length === 0)) {
    throw new Error('manifest.json: "protocol:receive" requires a non-empty "protocolPushCommands" array');
  }
  if (!hasReceivePerm && protocolPushCommands && protocolPushCommands.length > 0) {
    throw new Error('manifest.json: "protocolPushCommands" requires the "protocol:receive" permission');
  }
  if ((hasSendPerm || hasReceivePerm) && !main) {
    throw new Error('manifest.json: protocol permissions require a "main" entrypoint');
  }

  if (
    record.defaultConfig !== undefined &&
    (record.defaultConfig === null || typeof record.defaultConfig !== 'object' || Array.isArray(record.defaultConfig))
  ) {
    throw new Error('manifest.json: "defaultConfig" must be a plain object');
  }

  const configSchema = record.configSchema !== undefined ? validateConfigSchema(record.configSchema) : undefined;
  const update = record.update !== undefined ? validateUpdateConfig(record.update) : undefined;

  return {
    apiVersion: pluginApiVersion,
    id: record.id.trim(),
    name: record.name.trim(),
    ...(record.description !== undefined ? { description: record.description.trim() } : {}),
    version: record.version.trim(),
    ...(record.author !== undefined ? { author: record.author.trim() } : {}),
    ...(minCeciliaVersion ? { minCeciliaVersion } : {}),
    ...(permissions ? { permissions } : {}),
    ...(protocolCommands && protocolCommands.length > 0 ? { protocolCommands } : {}),
    ...(protocolPushCommands && protocolPushCommands.length > 0 ? { protocolPushCommands } : {}),
    ...(main ? { main } : {}),
    ...(renderer ? { renderer } : {}),
    ...(styles ? { styles } : {}),
    ...(record.defaultConfig ? { defaultConfig: record.defaultConfig as Record<string, unknown> } : {}),
    ...(configSchema ? { configSchema } : {}),
    ...(update ? { update } : {}),
  };
}

const svgUtf8Decoder = new TextDecoder('utf-8', { fatal: true });
const disallowedSvgPattern =
  /<!(?:doctype|entity)\b|<(?:script|foreignobject|iframe|object|embed)\b|\bon[a-z]+\s*=|\bjavascript\s*:/i;

function validatePluginIconSvg(bytes: Uint8Array) {
  if (bytes.byteLength === 0) {
    throw new Error(`${pluginIconFilename}: icon file cannot be empty`);
  }
  if (bytes.byteLength > maxPluginIconBytes) {
    throw new Error(`${pluginIconFilename}: icon file exceeds ${Math.floor(maxPluginIconBytes / 1024)} KiB limit`);
  }
  let text: string;
  try {
    text = svgUtf8Decoder.decode(bytes);
  } catch {
    throw new Error(`${pluginIconFilename}: icon must be valid UTF-8 SVG text`);
  }
  const cleaned = text
    .replace(/^\uFEFF/, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .trim();
  const rootMatch = /^<svg(?:\s[^>]*)?>/i.exec(cleaned);
  if (!rootMatch || !/<\/svg>\s*$/i.test(cleaned)) {
    throw new Error(`${pluginIconFilename}: icon must be a valid <svg> document`);
  }
  if (!/\bviewBox\s*=/i.test(rootMatch[0])) {
    throw new Error(`${pluginIconFilename}: <svg> root element must declare a viewBox attribute`);
  }
  if (disallowedSvgPattern.test(cleaned)) {
    throw new Error(`${pluginIconFilename}: icon contains disallowed active or unsafe SVG constructs`);
  }
}

/** @internal */
export async function verifyDeclaredEntries(dir: string, manifest: ExternalPluginManifest): Promise<void> {
  const realRoot = await realpath(dir);
  const entries: readonly (readonly [string, string | undefined])[] = [
    ['main', manifest.main],
    ['renderer', manifest.renderer],
    ['styles', manifest.styles],
  ];
  for (const [field, relPath] of entries) {
    if (!relPath) continue;
    const candidate = resolve(realRoot, relPath);
    if (!candidate.startsWith(realRoot + sep)) {
      throw new Error(`manifest.json: "${field}" escapes plugin directory: ${relPath}`);
    }
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(candidate);
    } catch {
      throw new Error(`manifest.json: missing "${field}" file "${relPath}" in ${dir}`);
    }
    if (!info.isFile()) {
      throw new Error(`manifest.json: "${field}" must point to a file: ${relPath}`);
    }
    const realTarget = await realpath(candidate);
    if (!realTarget.startsWith(realRoot + sep)) {
      throw new Error(`manifest.json: "${field}" symlink escapes plugin directory: ${relPath}`);
    }
  }

  const iconCandidate = resolve(realRoot, pluginIconFilename);
  let iconInfo: Awaited<ReturnType<typeof stat>> | undefined;
  try {
    iconInfo = await stat(iconCandidate);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
  if (iconInfo) {
    if (!iconInfo.isFile()) {
      throw new Error(`${pluginIconFilename}: must be a regular file`);
    }
    const realIcon = await realpath(iconCandidate);
    if (!realIcon.startsWith(realRoot + sep)) {
      throw new Error(`${pluginIconFilename}: symlink escapes plugin directory`);
    }
    validatePluginIconSvg(await readFile(realIcon));
  }
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array) {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    const byte = data[i] ?? 0;
    crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipArchive(files: readonly { path: string; data: Uint8Array }[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = Buffer.from(file.path, 'utf8');
    const raw = Buffer.from(file.data.buffer, file.data.byteOffset, file.data.byteLength);
    const deflated = deflateRawSync(raw);
    const useDeflate = deflated.byteLength < raw.byteLength;
    const payload = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.byteLength, 18);
    localHeader.writeUInt32LE(raw.byteLength, 22);
    localHeader.writeUInt16LE(nameBytes.byteLength, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBytes, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.byteLength, 20);
    centralHeader.writeUInt32LE(raw.byteLength, 24);
    centralHeader.writeUInt16LE(nameBytes.byteLength, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.byteLength + nameBytes.byteLength + payload.byteLength;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.byteLength, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

async function collectPluginFiles(
  rootDir: string,
  realRoot: string,
  relPrefix = '',
): Promise<{ path: string; data: Uint8Array }[]> {
  const entries = await readdir(rootDir, { withFileTypes: true });
  const results: { path: string; data: Uint8Array }[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const fullPath = join(rootDir, entry.name);
    const relPath = relPrefix ? posix.join(relPrefix, entry.name) : entry.name;

    const info = await lstat(fullPath);
    if (info.isSymbolicLink()) {
      const linked = await realpath(fullPath);
      if (!linked.startsWith(realRoot + sep)) continue;
      const targetInfo = await stat(linked);
      if (targetInfo.isDirectory()) {
        results.push(...(await collectPluginFiles(linked, realRoot, relPath)));
      } else if (targetInfo.isFile()) {
        results.push({ path: relPath, data: await readFile(linked) });
      }
      continue;
    }

    if (info.isDirectory()) {
      results.push(...(await collectPluginFiles(fullPath, realRoot, relPath)));
    } else if (info.isFile()) {
      results.push({ path: relPath, data: await readFile(fullPath) });
    }
  }

  results.sort((a, b) => a.path.localeCompare(b.path));
  return results;
}

export interface PackagePluginZipResult {
  manifest: ExternalPluginManifest;
  zipPath: string;
  fileCount: number;
  bytes: number;
  /** Lowercase hex SHA-256 digest of the generated `.zip` file. */
  sha256: string;
}

/**
 * Validates `<sourceDir>/manifest.json` and declared entrypoints, then bundles `sourceDir` into a Cecilia-compatible
 * `.zip` archive ready for drag-and-drop installation.
 */
export async function packagePluginZip(sourceDir: string, outZipPath: string): Promise<PackagePluginZipResult> {
  const realRoot = await realpath(sourceDir);
  const rawManifest = await readFile(join(realRoot, 'manifest.json'), 'utf8');
  const manifest = validatePluginManifest(JSON.parse(rawManifest));
  await verifyDeclaredEntries(realRoot, manifest);

  const files = await collectPluginFiles(realRoot, realRoot);
  const zipBytes = buildZipArchive(files);
  const sha256 = createHash('sha256').update(zipBytes).digest('hex');
  const resolvedOut = resolve(outZipPath);
  await mkdir(dirname(resolvedOut), { recursive: true });
  await writeFile(resolvedOut, zipBytes);

  return {
    manifest,
    zipPath: resolvedOut,
    fileCount: files.length,
    bytes: zipBytes.byteLength,
    sha256,
  };
}

/**
 * Vite plugin that rewrites `react`, `react-dom`, `react/jsx-runtime`, `react/jsx-dev-runtime`, and
 * `@tanstack/react-query` imports to Cecilia's shared runtime bridge (`globalThis.__CECILIA_SDK__`), preventing
 * duplicate React instances.
 */
export function ceciliaRendererBridge(): Plugin {
  return {
    name: 'cecilia-renderer-bridge',
    enforce: 'pre',
    resolveId(source) {
      return bridgeTargets[source] ?? null;
    },
    load(id) {
      return virtualModules[id] ?? null;
    },
  };
}

export type CeciliaPluginZipPath = string | ((manifest: ExternalPluginManifest) => string);

export interface CeciliaPluginZipOptions {
  /** Include `-<version>` in the default filename (`<id>-<version>.zip` vs `<id>.zip`, default: `true`). */
  includeVersion?: boolean;
  /** Custom output path relative to Vite `root` (overrides `includeVersion`). */
  fileName?: CeciliaPluginZipPath;
}

export interface CeciliaPluginViteOptions {
  /** Renderer source entrypoint (e.g. `'src/renderer.tsx'`). When set, auto-configures `build.lib` from `manifest.json`. */
  entry?: string;
  /** Path to `manifest.json` relative to Vite `root` (default: `'manifest.json'`). */
  manifest?: string;
  /** Copy `manifest.json` into `build.outDir` after build (default: `true`). */
  copyManifest?: boolean;
  /** Validate declared entry files (`main`, `renderer`, `styles`) exist inside `build.outDir` (default: `true`). */
  verifyEntries?: boolean;
  /**
   * Package `build.outDir` into a `.zip` archive after build.
   * - `true`: writes `<id>-<version>.zip` in Vite `root`
   * - `string` / `(manifest) => string`: writes to a custom path relative to Vite `root`
   * - `{ includeVersion?: boolean; fileName?: string | ((manifest) => string) }`: configures filename behavior
   */
  zip?: boolean | CeciliaPluginZipPath | CeciliaPluginZipOptions;
}

/** @internal */
export function resolveZipTarget(
  root: string,
  manifest: ExternalPluginManifest,
  option: Exclude<NonNullable<CeciliaPluginViteOptions['zip']>, false>,
): string {
  const resolveCustom = (target: CeciliaPluginZipPath) => {
    const raw = (typeof target === 'function' ? target(manifest) : target).trim();
    if (!raw) {
      throw new Error('ceciliaPlugin: zip output path must be a non-empty string');
    }
    return resolve(root, raw);
  };

  if (option === true) {
    return resolve(root, `${manifest.id}-${manifest.version}.zip`);
  }
  if (typeof option === 'string' || typeof option === 'function') {
    return resolveCustom(option);
  }
  if (option.fileName !== undefined) {
    return resolveCustom(option.fileName);
  }
  const filename = option.includeVersion === false ? `${manifest.id}.zip` : `${manifest.id}-${manifest.version}.zip`;
  return resolve(root, filename);
}

/**
 * Vite plugin preset for building Cecilia external renderer plugins:
 * 1. Maps `react`, `react-dom`, `react/jsx-runtime`, and `@tanstack/react-query` onto Cecilia's host runtime bridge.
 * 2. Auto-configures library output filenames from `manifest.json` when `entry` is provided.
 * 3. Copies and validates `manifest.json` in `build.outDir`.
 * 4. Optionally emits a distributable `.zip` package ready to drag-and-drop into Cecilia.
 */
export function ceciliaPlugin(options: CeciliaPluginViteOptions = {}): Plugin[] {
  let resolvedConfig: ResolvedConfig | undefined;

  const packagingPlugin: Plugin = {
    name: 'cecilia-plugin-package',
    apply: 'build',
    config(userConfig) {
      const root = resolve(userConfig.root ?? process.cwd());
      const manifestSource = resolve(root, options.manifest ?? 'manifest.json');
      let manifest: ExternalPluginManifest | undefined;
      try {
        manifest = validatePluginManifest(JSON.parse(readFileSync(manifestSource, 'utf8')));
      } catch {
        // Defer error reporting to `writeBundle` if manifest is generated during build.
      }
      if (!options.entry && !manifest?.styles) return undefined;

      const existingLib = typeof userConfig.build?.lib === 'object' ? userConfig.build.lib : undefined;
      const cssFileName =
        existingLib?.cssFileName ?? (manifest?.styles ? manifest.styles.replace(/\.css$/i, '') : undefined);

      if (options.entry) {
        const rendererFile = manifest?.renderer ?? 'renderer.mjs';
        return {
          define: {
            'process.env.NODE_ENV': JSON.stringify('production'),
          },
          build: {
            lib: {
              entry: resolve(root, options.entry),
              formats: ['es'],
              fileName: () => rendererFile,
              ...(cssFileName ? { cssFileName } : {}),
            },
          },
        };
      }

      if (existingLib && cssFileName && !existingLib.cssFileName) {
        return {
          build: {
            lib: {
              ...existingLib,
              cssFileName,
            },
          },
        };
      }

      return undefined;
    },
    configResolved(config) {
      resolvedConfig = config;
    },
    async writeBundle() {
      if (!resolvedConfig) return;
      const root = resolvedConfig.root;
      const outDir = resolve(root, resolvedConfig.build.outDir);
      const manifestSource = resolve(root, options.manifest ?? 'manifest.json');
      const manifestDest = join(outDir, 'manifest.json');

      const rawManifest = await readFile(manifestSource, 'utf8');
      const manifest = validatePluginManifest(JSON.parse(rawManifest));

      if (options.copyManifest !== false && manifestSource !== manifestDest) {
        await mkdir(outDir, { recursive: true });
        await copyFile(manifestSource, manifestDest);
      }

      const iconSource = resolve(root, pluginIconFilename);
      const iconDest = join(outDir, pluginIconFilename);
      if (options.copyManifest !== false && iconSource !== iconDest && existsSync(iconSource)) {
        await mkdir(outDir, { recursive: true });
        await copyFile(iconSource, iconDest);
      }

      if (options.copyManifest !== false) {
        const staticCandidates: readonly (string | undefined)[] = [manifest.main, manifest.renderer, manifest.styles];
        for (const relPath of staticCandidates) {
          if (!relPath) continue;
          const src = resolve(root, relPath);
          const dest = resolve(outDir, relPath);
          if (src !== dest && !existsSync(dest) && existsSync(src)) {
            await mkdir(dirname(dest), { recursive: true });
            await copyFile(src, dest);
          }
        }
      }

      if (options.verifyEntries !== false) {
        await verifyDeclaredEntries(outDir, manifest);
      }

      if (options.zip) {
        const zipTarget = resolveZipTarget(root, manifest, options.zip);
        await packagePluginZip(outDir, zipTarget);
      }
    },
  };

  return [ceciliaRendererBridge(), packagingPlugin];
}
