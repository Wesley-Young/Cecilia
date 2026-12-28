/** Parsed Semantic Version (SemVer 2.0.0) with standard precedence ordering. */
export interface SemVer {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly (number | string)[];
  readonly build: string;
  readonly raw: string;
}

const semverPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const numericIdPattern = /^(0|[1-9]\d*)$/;

/** Parses a strict SemVer 2.0.0 string, or returns `null` if invalid. */
export function parseSemVer(input: string): SemVer | null {
  const trimmed = input.trim();
  const match = semverPattern.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prereleaseRaw = match[4];
  const prerelease: (number | string)[] = prereleaseRaw
    ? prereleaseRaw.split('.').map((part) => (numericIdPattern.test(part) ? Number(part) : part))
    : [];
  const build = match[5] ?? '';
  return { major, minor, patch, prerelease, build, raw: trimmed };
}

/** Strips a single optional leading `v` / `V` prefix (common in GitHub tags) before parsing as SemVer. */
export function parseVersionTag(input: string): SemVer | null {
  const trimmed = input.trim();
  const stripped = trimmed.startsWith('v') || trimmed.startsWith('V') ? trimmed.slice(1) : trimmed;
  return parseSemVer(stripped);
}

/** Compares two parsed SemVer values: returns `< 0` if `a < b`, `0` if equal, `> 0` if `a > b`. */
export function compareSemVer(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;

  const aPre = a.prerelease;
  const bPre = b.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.min(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const left = aPre[i];
    const right = bPre[i];
    if (left === right) continue;
    const leftNum = typeof left === 'number';
    const rightNum = typeof right === 'number';
    if (leftNum && rightNum) return left - right;
    if (leftNum) return -1;
    if (rightNum) return 1;
    return left < right ? -1 : 1;
  }
  return aPre.length - bPre.length;
}

/** Returns true when `currentVersion` meets or exceeds `minVersion` (both SemVer 2.0.0). */
export function satisfiesMinVersion(currentVersion: string, minVersion: string): boolean {
  const current = parseVersionTag(currentVersion);
  const minimum = parseVersionTag(minVersion);
  if (!current || !minimum) return false;
  return compareSemVer(current, minimum) >= 0;
}
