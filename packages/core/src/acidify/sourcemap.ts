import { readFileSync, realpathSync } from 'node:fs';
import { SourceMap, type SourceMapPayload } from 'node:module';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';

interface LoadedSourceMap {
  readonly entryFileName: string;
  readonly targetLocations: ReadonlySet<string>;
  readonly sourceMap: SourceMap;
}

const isWindows = process.platform === 'win32';

/** Matches V8 stack frames with a parenthesized location: `at fn (location:line:col)`. */
const parenthesizedFramePattern = /^(\s*at\s+.+?\s+\()(.+):(\d+):(\d+)(\))$/;
/** Matches V8 stack frames with a bare location: `at [async ]location:line:col`. */
const bareFramePattern = /^(\s*at\s+(?:async\s+)?)(.+):(\d+):(\d+)$/;

/** Normalizes a file path or `file://` URL for matching against resolved `@acidify/core` entry paths. */
function normalizeTarget(location: string): string {
  let path = location;
  if (location.startsWith('file://')) {
    try {
      path = fileURLToPath(location);
    } catch {
      // Fall back to raw URL comparison if the frame location is not a valid file URL.
    }
  }
  const normalized = path.replaceAll('\\', '/');
  return isWindows ? normalized.toLowerCase() : normalized;
}

/** Strips Kotlin/JS build-directory and CI agent prefixes so mapped `.kt` paths stay concise in logs. */
function formatSourcePath(raw: string): string {
  return raw
    .replaceAll('\\', '/')
    .replace(/^(?:\.\.\/)+/, '')
    .replace(/^build\/dist\/js\/productionLibrary\//, '')
    .replace(/^[A-Za-z]:\/BuildAgent\/work\/[^/]+\//, '')
    .replace(/^(?:opt\/buildAgent|mnt\/agent)\/work\/[^/]+\//, '')
    .replace(/^Users\/runner\/work\/[^/]+\//, '')
    .replace(/^Volumes\/Runner\/builds\/[^/]+\/\d+\/[^/]+\//, '');
}

let cached: LoadedSourceMap | null | undefined;

/**
 * Lazily loads `@acidify/core`'s sibling `.map` via `fs.readFileSync` so it works both unpacked and inside Electron's
 * `app.asar` (where Node's built-in `--enable-source-maps` cannot read source maps).
 */
function loadAcidifySourceMap(): LoadedSourceMap | null {
  if (cached !== undefined) return cached;
  try {
    const resolvedUrl = import.meta.resolve('@acidify/core');
    const entryPath = fileURLToPath(resolvedUrl);
    const payload = JSON.parse(readFileSync(`${entryPath}.map`, 'utf8')) as SourceMapPayload;
    const sourceMap = new SourceMap(payload);
    const targetLocations = new Set<string>([normalizeTarget(entryPath)]);
    try {
      targetLocations.add(normalizeTarget(realpathSync(entryPath)));
    } catch {
      // `realpathSync` is best-effort (e.g. virtual archives); the resolved entry path already covers ASAR.
    }
    cached = {
      entryFileName: basename(entryPath),
      targetLocations,
      sourceMap,
    };
  } catch {
    cached = null;
  }
  return cached;
}

function formatMappedLocation(
  location: string,
  lineText: string,
  columnText: string,
  loaded: LoadedSourceMap,
): string | undefined {
  if (!loaded.targetLocations.has(normalizeTarget(location))) return undefined;
  const origin = loaded.sourceMap.findOrigin(Number(lineText), Number(columnText));
  if (!('fileName' in origin) || !origin.fileName) return undefined;
  return `${formatSourcePath(origin.fileName)}:${origin.lineNumber}:${origin.columnNumber}`;
}

function remapFrameLine(line: string, loaded: LoadedSourceMap): string {
  const parenthesized = parenthesizedFramePattern.exec(line);
  if (parenthesized) {
    const [, prefix, location, lineText, columnText, suffix] = parenthesized;
    if (!location || !lineText || !columnText) return line;
    const mapped = formatMappedLocation(location, lineText, columnText, loaded);
    return mapped ? `${prefix}${mapped}${suffix}` : line;
  }

  const bare = bareFramePattern.exec(line);
  if (bare) {
    const [, prefix, location, lineText, columnText] = bare;
    if (!location || !lineText || !columnText) return line;
    const mapped = formatMappedLocation(location, lineText, columnText, loaded);
    return mapped ? `${prefix}${mapped}` : line;
  }

  return line;
}

/**
 * Rewrites `@acidify/core` stack frames in `text` to their original Kotlin source file and line/column using the
 * package's bundled source map. Leaves all other lines and unmapped frames untouched.
 */
export function remapAcidifyStack(text: string): string {
  // Avoid parsing the multi-megabyte source map until a stack actually references `@acidify/core`.
  if (!text.includes('acidify')) return text;
  const loaded = loadAcidifySourceMap();
  if (!loaded || !text.includes(loaded.entryFileName)) return text;
  const lines = text.split(/\r?\n/);
  let changed = false;
  for (let i = 0; i < lines.length; i += 1) {
    const current = lines[i];
    if (current === undefined || !current.includes(loaded.entryFileName)) continue;
    const remapped = remapFrameLine(current, loaded);
    if (remapped !== current) {
      lines[i] = remapped;
      changed = true;
    }
  }
  return changed ? lines.join('\n') : text;
}

const maxCauseDepth = 8;

function formatErrorValue(value: unknown, seen: Set<unknown>, depth: number): string {
  if (value instanceof Error) {
    if (seen.has(value)) return `[Circular: ${value.name}: ${value.message}]`;
    seen.add(value);
    const primary = remapAcidifyStack(value.stack ?? `${value.name}: ${value.message}`);
    const parts = [primary];
    if (value instanceof AggregateError && value.errors.length > 0 && depth < maxCauseDepth) {
      for (const nested of value.errors) {
        parts.push(`AggregateError item: ${formatErrorValue(nested, seen, depth + 1)}`);
      }
    }
    if (value.cause !== undefined && depth < maxCauseDepth) {
      parts.push(`Caused by: ${formatErrorValue(value.cause, seen, depth + 1)}`);
    }
    return parts.join('\n');
  }
  if (typeof value === 'string') {
    return remapAcidifyStack(value.trimEnd());
  }
  return inspect(value, { depth: 4, breakLength: Infinity });
}

/**
 * Formats an error or pre-formatted throwable string for account/server logs, remapping `@acidify/core` stack frames
 * through its Kotlin source map and preserving `Error.cause` chains.
 */
export function formatAccountError(value: unknown): string {
  return formatErrorValue(value, new Set<unknown>(), 0);
}
