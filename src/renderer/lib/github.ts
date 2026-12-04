import type { Segment } from '#core/model/segment.ts';
import { splitTextLinks } from '@/lib/links';
import type { ShellInputs, ShellOutputs } from '@/lib/rpc';

export type GitHubTarget = ShellInputs['github']['preview'];
export type GitHubPreviewResult = ShellOutputs['github']['preview'];
export type GitHubPreviewData = Extract<GitHubPreviewResult, { status: 'ok' }>['data'];

export interface ParsedGitHubLink {
  /** Stable deduplication key for this GitHub resource. */
  key: string;
  /** Original link href to open when clicked. */
  url: string;
  /** Short human-readable identifier shown while loading. */
  label: string;
  target: GitHubTarget;
}

const ownerPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const repoPattern = /^[A-Za-z0-9._-]{1,100}$/;
const shaPattern = /^[0-9a-fA-F]{7,40}$/;
const pullSubpages = new Set(['files', 'commits', 'checks', 'changes']);

/** Top-level github.com paths that belong to GitHub itself rather than a user or organization. */
const reservedTopPaths = new Set([
  'about',
  'account',
  'apps',
  'blog',
  'codespaces',
  'collections',
  'contact',
  'copilot',
  'customer-stories',
  'discussions',
  'enterprise',
  'events',
  'explore',
  'features',
  'gist',
  'gists',
  'issues',
  'join',
  'login',
  'logout',
  'marketplace',
  'mobile',
  'new',
  'notifications',
  'orgs',
  'organizations',
  'password_reset',
  'pricing',
  'pulls',
  'readme',
  'releases',
  'search',
  'security',
  'sessions',
  'settings',
  'signup',
  'site',
  'solutions',
  'sponsors',
  'stars',
  'team',
  'topics',
  'trending',
  'users',
  'watching',
  'why-github',
  'wiki',
]);

function decodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function isSafeRepo(name: string): boolean {
  return repoPattern.test(name) && name !== '.' && name !== '..';
}

function isSafeSegment(value: string): boolean {
  return (
    value.length > 0 && value.length <= 200 && !value.includes('..') && !value.includes('\\') && !/[\r\n\0]/.test(value)
  );
}

function parseLineHash(hash: string): { startLine?: number; endLine?: number } {
  const match = /^#L(\d+)(?:C\d+)?(?:-L(\d+)(?:C\d+)?)?$/i.exec(hash);
  if (!match) return {};
  const first = Number(match[1]);
  if (!Number.isSafeInteger(first) || first <= 0 || first > 1_000_000) return {};
  if (!match[2]) return { startLine: first };
  const second = Number(match[2]);
  if (!Number.isSafeInteger(second) || second <= 0 || second > 1_000_000) return { startLine: first };
  return first <= second ? { startLine: first, endLine: second } : { startLine: second, endLine: first };
}

/** Parses a `github.com` URL into a structured preview target, or returns null if unsupported. */
export function parseGitHubUrl(rawUrl: string): ParsedGitHubLink | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') return null;

  const rawSegments = parsed.pathname.split('/').filter(Boolean);
  if (rawSegments.length === 0) return null;
  const segments: string[] = [];
  for (const part of rawSegments) {
    const decoded = decodeSegment(part);
    if (decoded === null) return null;
    segments.push(decoded);
  }

  const owner = segments[0];
  if (!owner || !ownerPattern.test(owner) || reservedTopPaths.has(owner.toLowerCase())) return null;

  // User or Organization profile: /:login
  if (segments.length === 1) {
    return {
      key: `profile:${owner.toLowerCase()}`,
      url: parsed.href,
      label: `@${owner}`,
      target: { kind: 'profile', login: owner },
    };
  }

  const rawRepo = segments[1];
  if (!rawRepo) return null;
  const repo = segments.length === 2 && rawRepo.endsWith('.git') ? rawRepo.slice(0, -4) : rawRepo;
  if (!isSafeRepo(repo)) return null;

  // Repository root: /:owner/:repo
  if (segments.length === 2) {
    return {
      key: `repo:${owner.toLowerCase()}/${repo.toLowerCase()}`,
      url: parsed.href,
      label: `${owner}/${repo}`,
      target: { kind: 'repo', owner, repo },
    };
  }

  const section = segments[2];

  // Issue: /:owner/:repo/issues/:number
  if (section === 'issues' && segments.length === 4 && segments[3] && /^\d+$/.test(segments[3])) {
    const number = Number(segments[3]);
    if (Number.isSafeInteger(number) && number > 0 && number <= 10_000_000) {
      return {
        key: `issue:${owner.toLowerCase()}/${repo.toLowerCase()}#${number}`,
        url: parsed.href,
        label: `${owner}/${repo}#${number}`,
        target: { kind: 'issue', owner, repo, number },
      };
    }
  }

  // Pull Request: /:owner/:repo/pull/:number (including /files, /commits, /checks)
  if (
    section === 'pull' &&
    segments[3] &&
    /^\d+$/.test(segments[3]) &&
    (segments.length === 4 || (segments.length === 5 && segments[4] !== undefined && pullSubpages.has(segments[4])))
  ) {
    const number = Number(segments[3]);
    if (Number.isSafeInteger(number) && number > 0 && number <= 10_000_000) {
      return {
        key: `pull:${owner.toLowerCase()}/${repo.toLowerCase()}#${number}`,
        url: parsed.href,
        label: `${owner}/${repo}#${number}`,
        target: { kind: 'pull', owner, repo, number },
      };
    }
  }

  // Release: /:owner/:repo/releases/latest or /:owner/:repo/releases/tag/:tag
  if (section === 'releases') {
    if (segments.length === 4 && segments[3] === 'latest') {
      return {
        key: `release:${owner.toLowerCase()}/${repo.toLowerCase()}:@latest`,
        url: parsed.href,
        label: `${owner}/${repo}`,
        target: { kind: 'release', owner, repo },
      };
    }
    if (segments.length >= 5 && segments[3] === 'tag') {
      const tag = segments.slice(4).join('/');
      if (isSafeSegment(tag)) {
        return {
          key: `release:${owner.toLowerCase()}/${repo.toLowerCase()}:${tag}`,
          url: parsed.href,
          label: `${owner}/${repo} ${tag}`,
          target: { kind: 'release', owner, repo, tag },
        };
      }
    }
  }

  // Commit: /:owner/:repo/commit/:sha
  if (section === 'commit' && segments.length === 4 && segments[3] && shaPattern.test(segments[3])) {
    const sha = segments[3];
    return {
      key: `commit:${owner.toLowerCase()}/${repo.toLowerCase()}@${sha.toLowerCase()}`,
      url: parsed.href,
      label: `${owner}/${repo}@${sha.slice(0, 7)}`,
      target: { kind: 'commit', owner, repo, sha },
    };
  }

  // Code file / snippet: /:owner/:repo/blob/:ref/:path...(#L10-L20)
  if (section === 'blob' && segments.length >= 5 && segments[3]) {
    const ref = segments[3];
    const pathParts = segments.slice(4);
    const path = pathParts.join('/');
    const validPath =
      path.length > 0 && path.length <= 500 && !pathParts.some((part) => part === '' || part === '.' || part === '..');
    if (isSafeSegment(ref) && validPath) {
      const { startLine, endLine } = parseLineHash(parsed.hash);
      const lineSuffix =
        startLine !== undefined
          ? endLine !== undefined && endLine !== startLine
            ? ` L${startLine}–L${endLine}`
            : ` L${startLine}`
          : '';
      return {
        key: `blob:${owner.toLowerCase()}/${repo.toLowerCase()}:${ref}:${path}:${startLine ?? ''}:${endLine ?? ''}`,
        url: parsed.href,
        label: `${path}${lineSuffix}`,
        target: {
          kind: 'blob',
          owner,
          repo,
          ref,
          path,
          ...(startLine !== undefined ? { startLine } : {}),
          ...(endLine !== undefined ? { endLine } : {}),
        },
      };
    }
  }

  return null;
}

/** Extracts up to `limit` deduplicated previewable GitHub links from a message's text segments. */
export function extractGitHubLinks(segments: readonly Segment[], limit = 2): ParsedGitHubLink[] {
  const results: ParsedGitHubLink[] = [];
  const seen = new Set<string>();
  for (const segment of segments) {
    if (segment.type !== 'text') continue;
    for (const part of splitTextLinks(segment.text)) {
      if (part.type !== 'link') continue;
      const parsed = parseGitHubUrl(part.href);
      if (!parsed || seen.has(parsed.key)) continue;
      seen.add(parsed.key);
      results.push(parsed);
      if (results.length >= limit) return results;
    }
  }
  return results;
}
