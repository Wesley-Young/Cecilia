import { type Segment, splitTextLinks } from '@acidify/cecilia-plugin-sdk/model';

export type GitHubTarget =
  | { kind: 'repo'; owner: string; repo: string; speculative?: boolean }
  | { kind: 'issue'; owner: string; repo: string; number: number; speculative?: boolean }
  | { kind: 'pull'; owner: string; repo: string; number: number; speculative?: boolean }
  | { kind: 'release'; owner: string; repo: string; tag?: string; speculative?: boolean }
  | { kind: 'commit'; owner: string; repo: string; sha: string; speculative?: boolean }
  | { kind: 'profile'; login: string; speculative?: boolean };

export interface GitHubRepoPreview {
  kind: 'repo';
  owner: string;
  repo: string;
  ownerAvatarUrl: string | null;
  description: string;
  language: string | null;
  stars: number;
  forks: number;
  archived: boolean;
  htmlUrl: string;
}

export interface GitHubIssuePreview {
  kind: 'issue';
  owner: string;
  repo: string;
  number: number;
  title: string;
  state: 'open' | 'completed' | 'not-planned';
  labels: string[];
  author: string;
  authorAvatarUrl: string | null;
  comments: number;
  createdAt: number;
  htmlUrl: string;
}

export interface GitHubPullPreview {
  kind: 'pull';
  owner: string;
  repo: string;
  number: number;
  title: string;
  state: 'open' | 'draft' | 'merged' | 'closed';
  additions: number;
  deletions: number;
  changedFiles: number;
  author: string;
  authorAvatarUrl: string | null;
  comments: number;
  createdAt: number;
  htmlUrl: string;
}

export interface GitHubReleasePreview {
  kind: 'release';
  owner: string;
  repo: string;
  tag: string;
  name: string;
  summary: string;
  status: 'latest' | 'prerelease' | 'normal';
  author: string;
  authorAvatarUrl: string | null;
  publishedAt: number;
  htmlUrl: string;
}

export interface GitHubCommitPreview {
  kind: 'commit';
  owner: string;
  repo: string;
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  authorAvatarUrl: string | null;
  committedAt: number;
  additions: number;
  deletions: number;
  htmlUrl: string;
}

export interface GitHubProfilePreview {
  kind: 'profile';
  login: string;
  name: string;
  accountType: 'user' | 'org';
  avatarUrl: string | null;
  bio: string;
  publicRepos: number;
  followers: number;
  htmlUrl: string;
}

export type GitHubPreviewData =
  | GitHubRepoPreview
  | GitHubIssuePreview
  | GitHubPullPreview
  | GitHubReleasePreview
  | GitHubCommitPreview
  | GitHubProfilePreview;

export type GitHubPreviewResult =
  | { status: 'ok'; data: GitHubPreviewData }
  | { status: 'not-found' }
  | { status: 'skipped' }
  | { status: 'rate-limited'; resetAt: number }
  | { status: 'error' };

export interface GitHubStatus {
  hasToken: boolean;
  rateLimitedUntil: number | null;
}

export interface ParsedGitHubLink {
  /** Stable deduplication key for this GitHub resource. */
  key: string;
  /** Original link href to open when clicked. */
  url: string;
  /** Short human-readable identifier shown while loading. */
  label: string;
  target: GitHubTarget;
  /** True when inferred from shorthand text or a scheme-less domain rather than an explicit http(s) URL. */
  speculative?: boolean;
}

const ownerPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
/** Stricter GitHub username rule (no trailing or consecutive hyphens) used for shorthand scanning. */
const strictOwnerPattern = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const repoPattern = /^[A-Za-z0-9._-]{1,100}$/;
const shaPattern = /^[0-9a-fA-F]{7,40}$/;
const pullSubpages = new Set(['files', 'commits', 'checks', 'changes']);

const maxEnhancedCandidates = 3;
const bareDomainPattern = /(?<![A-Za-z0-9._~:/\\@-])(?:www\.)?github\.com\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi;
const shorthandPattern =
  /(?<![A-Za-z0-9/\\.:@~_=#-])([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})(?![A-Za-z0-9._-])(?:#(\d{1,8})|@([0-9a-fA-F]{7,40}))?(?![A-Za-z0-9/\\:@#_-])/g;

const trailingUrlPunctuation = /[.,;:!?]$/;
const numericSegmentPattern = /^\d+(?:\.\d+)*$/;
const versionSegmentPattern = /^v\d+(?:\.\d+)*$/i;
const measurementSegmentPattern =
  /^\d+(?:\.\d+)?(?:[kmgt]?b|bits?|bytes?|[kmg]?hz|fps|ms|sec|min|px|dpi|kg|km|cm|mm|[kmg]bps)$/i;

/** Common MIME prefixes and filesystem/project directory names that frequently produce `a/b` false positives. */
const ignoredBareOwners = new Set([
  // MIME types
  'application',
  'audio',
  'example',
  'font',
  'image',
  'message',
  'model',
  'multipart',
  'text',
  'video',
  // Common local paths and project directories
  'app',
  'apps',
  'assets',
  'bin',
  'build',
  'cmd',
  'components',
  'config',
  'configs',
  'core',
  'css',
  'data',
  'dev',
  'dist',
  'doc',
  'docs',
  'etc',
  'examples',
  'files',
  'home',
  'images',
  'img',
  'include',
  'internal',
  'js',
  'lib',
  'libs',
  'local',
  'log',
  'logs',
  'main',
  'media',
  'mnt',
  'modules',
  'node_modules',
  'opt',
  'out',
  'package',
  'packages',
  'page',
  'pages',
  'pkg',
  'proc',
  'public',
  'res',
  'resources',
  'root',
  'routes',
  'sbin',
  'scripts',
  'shared',
  'src',
  'srv',
  'static',
  'styles',
  'sys',
  'temp',
  'templates',
  'test',
  'tests',
  'tmp',
  'types',
  'usr',
  'util',
  'utils',
  'var',
  'vendor',
  'views',
  'web',
  'www',
]);

/** Common placeholder pairs that often exist as empty repositories on GitHub. */
const ignoredBarePairs = new Set([
  'account/repo',
  'admin/admin',
  'author/repo',
  'bar/baz',
  'baz/qux',
  'company/repo',
  'demo/demo',
  'foo/bar',
  'guest/guest',
  'hello/world',
  'name/repo',
  'org/repo',
  'owner/repo',
  'project/repo',
  'repo/name',
  'root/root',
  'test/test',
  'user/repo',
  'username/repo',
  'username/repository',
  'your-name/your-repo',
  'yourname/yourrepo',
]);

/** Common file extensions on the right side of `dir/file.ext` (intentionally excluding `.js`, `.py`, `.go`, `.rs`, `.io`, `.net`). */
const ignoredFileExtensions = [
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.ico',
  '.bmp',
  '.avif',
  '.heic',
  '.mp3',
  '.mp4',
  '.mov',
  '.avi',
  '.mkv',
  '.wav',
  '.flac',
  '.ogg',
  '.webm',
  '.m4a',
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.txt',
  '.rtf',
  '.csv',
  '.md',
  '.mdx',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.bz2',
  '.xz',
  '.7z',
  '.rar',
  '.dmg',
  '.pkg',
  '.deb',
  '.rpm',
  '.msi',
  '.exe',
  '.apk',
  '.ipa',
  '.iso',
  '.bin',
  '.dll',
  '.so',
  '.dylib',
  '.wasm',
  '.ts',
  '.tsx',
  '.jsx',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.html',
  '.htm',
  '.xml',
  '.json',
  '.jsonc',
  '.json5',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.env',
  '.conf',
  '.cfg',
  '.lock',
  '.log',
  '.sql',
  '.db',
  '.sqlite',
  '.bak',
  '.tmp',
  '.swp',
  '.map',
  '.java',
  '.kt',
  '.kts',
  '.swift',
  '.c',
  '.cc',
  '.cpp',
  '.cxx',
  '.h',
  '.hpp',
  '.m',
  '.mm',
  '.cs',
  '.php',
  '.rb',
  '.sh',
  '.bash',
  '.zsh',
  '.fish',
  '.ps1',
  '.bat',
  '.cmd',
  '.vue',
  '.svelte',
  '.astro',
  '.gradle',
  '.cmake',
];

/** Everyday English and tech slash-paired terms (rejected when two distinct words from this set appear as `a/b`). */
const ignoredSlashWords = new Set([
  'http',
  'https',
  'ws',
  'wss',
  'tcp',
  'udp',
  'ip',
  'ipv4',
  'ipv6',
  'dns',
  'tls',
  'ssl',
  'ssh',
  'ftp',
  'sftp',
  'smtp',
  'imap',
  'pop3',
  'grpc',
  'rest',
  'graphql',
  'rpc',
  'json',
  'yaml',
  'xml',
  'html',
  'css',
  'sql',
  'nosql',
  'utf8',
  'utf-8',
  'gbk',
  'ascii',
  'unicode',
  'yes',
  'no',
  'true',
  'false',
  'on',
  'off',
  'and',
  'or',
  'not',
  'in',
  'out',
  'up',
  'down',
  'left',
  'right',
  'top',
  'bottom',
  'start',
  'end',
  'begin',
  'open',
  'close',
  'read',
  'write',
  'get',
  'set',
  'put',
  'post',
  'patch',
  'delete',
  'head',
  'options',
  'add',
  'remove',
  'push',
  'pull',
  'min',
  'max',
  'low',
  'high',
  'fast',
  'slow',
  'old',
  'new',
  'good',
  'bad',
  'big',
  'small',
  'hot',
  'cold',
  'light',
  'dark',
  'day',
  'night',
  'male',
  'female',
  'his',
  'her',
  'he',
  'she',
  'him',
  'they',
  'them',
  'pros',
  'cons',
  'before',
  'after',
  'first',
  'last',
  'prev',
  'next',
  'back',
  'forward',
  'undo',
  'redo',
  'copy',
  'paste',
  'cut',
  'save',
  'load',
  'import',
  'export',
  'encode',
  'decode',
  'encrypt',
  'decrypt',
  'sync',
  'async',
  'pub',
  'sub',
  'req',
  'res',
  'request',
  'response',
  'input',
  'output',
  'client',
  'server',
  'front',
  'frontend',
  'backend',
  'local',
  'remote',
  'online',
  'offline',
  'public',
  'private',
  'static',
  'dynamic',
  'debug',
  'release',
  'dev',
  'prod',
  'staging',
  'alpha',
  'beta',
  'stable',
  'canary',
  'nightly',
  'free',
  'paid',
  'pro',
  'plus',
  'lite',
  'full',
  'basic',
  'advanced',
  'auto',
  'manual',
  'single',
  'multi',
  'all',
  'none',
  'any',
  'some',
  'pass',
  'fail',
  'ok',
  'err',
  'error',
  'warn',
  'info',
  'success',
  'failure',
  'enabled',
  'disabled',
  'active',
  'inactive',
  'valid',
  'invalid',
  'allow',
  'deny',
  'accept',
  'reject',
  'login',
  'logout',
  'signin',
  'signup',
  'sign-in',
  'sign-up',
  'width',
  'height',
  'row',
  'col',
  'rows',
  'cols',
  'key',
  'value',
  'keys',
  'values',
  'name',
  'type',
  'size',
  'date',
  'time',
  'year',
  'month',
  'week',
  'hour',
  'minute',
  'second',
  'win',
  'win32',
  'win64',
  'windows',
  'mac',
  'macos',
  'osx',
  'linux',
  'unix',
  'bsd',
  'ios',
  'ipados',
  'android',
  'harmonyos',
  'x86',
  'x64',
  'x86_64',
  'amd64',
  'arm',
  'arm64',
  'aarch64',
  'intel',
  'apple',
  'silicon',
  'cpu',
  'gpu',
  'ram',
  'rom',
  'ssd',
  'hdd',
  'nvme',
  'usb',
  'hdmi',
  'wifi',
  'bluetooth',
  'lan',
  'wan',
  'vpn',
  'nat',
  'cdn',
  'oss',
  's3',
  'ci',
  'cd',
  'ui',
  'ux',
  'qa',
  'pm',
  'fe',
  'be',
  'rd',
  'op',
  'ops',
  'devops',
  'sre',
  'ai',
  'ml',
  'dl',
  'llm',
  'nlp',
  'cv',
  'vr',
  'ar',
  'xr',
  'pc',
  'mobile',
  'desktop',
  'tablet',
  'web',
  'native',
  'hybrid',
  'pwa',
  'spa',
  'ssr',
  'ssg',
  'isr',
  'csr',
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'pip',
  'uv',
  'poetry',
  'cargo',
  'maven',
  'gradle',
  'apt',
  'brew',
  'winget',
  'choco',
  'docker',
  'podman',
  'k8s',
  'helm',
  'git',
  'svn',
  'hg',
  'vim',
  'neovim',
  'vscode',
  'idea',
  'chrome',
  'firefox',
  'safari',
  'edge',
  'wechat',
  'qq',
  'telegram',
  'discord',
  'slack',
  'github',
  'gitlab',
  'gitee',
  'bitbucket',
  'jira',
  'linear',
  'notion',
  'figma',
]);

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

  return null;
}

function countChar(text: string, target: string): number {
  let count = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === target) count++;
  }
  return count;
}

function trimTrailingUrlDelimiters(raw: string): string {
  let value = raw;
  while (value.length > 0) {
    if (trailingUrlPunctuation.test(value)) {
      value = value.slice(0, -1);
      continue;
    }
    if (value.endsWith(')') && countChar(value, ')') > countChar(value, '(')) {
      value = value.slice(0, -1);
      continue;
    }
    if (value.endsWith(']') && countChar(value, ']') > countChar(value, '[')) {
      value = value.slice(0, -1);
      continue;
    }
    if (value.endsWith("'") && countChar(value, "'") % 2 === 1) {
      value = value.slice(0, -1);
      continue;
    }
    break;
  }
  return value;
}

function isLikelyBareRepo(owner: string, repo: string): boolean {
  if (owner.length < 2 || repo.length < 2 || (owner.length < 3 && repo.length < 3)) return false;
  if (numericSegmentPattern.test(owner) || numericSegmentPattern.test(repo)) return false;
  if (versionSegmentPattern.test(owner) && versionSegmentPattern.test(repo)) return false;
  if (measurementSegmentPattern.test(owner) || measurementSegmentPattern.test(repo)) return false;

  const ownerLower = owner.toLowerCase();
  const repoLower = repo.toLowerCase();
  if (ignoredBareOwners.has(ownerLower)) return false;
  if (ignoredBarePairs.has(`${ownerLower}/${repoLower}`)) return false;
  if (ownerLower !== repoLower && ignoredSlashWords.has(ownerLower) && ignoredSlashWords.has(repoLower)) {
    return false;
  }
  for (const ext of ignoredFileExtensions) {
    if (repoLower.endsWith(ext) && repoLower.length > ext.length) return false;
  }
  return true;
}

interface EnhancedCandidate {
  priority: 1 | 2 | 3;
  link: ParsedGitHubLink;
}

function scanEnhancedText(text: string, out: EnhancedCandidate[]): void {
  const consumedRanges: Array<[number, number]> = [];

  for (const match of text.matchAll(bareDomainPattern)) {
    const start = match.index;
    const trimmed = trimTrailingUrlDelimiters(match[0]);
    const parsed = parseGitHubUrl(`https://${trimmed}`);
    if (!parsed) continue;
    consumedRanges.push([start, start + trimmed.length]);
    out.push({
      priority: 1,
      link: {
        ...parsed,
        speculative: true,
        target: { ...parsed.target, speculative: true },
      },
    });
  }

  for (const match of text.matchAll(shorthandPattern)) {
    const start = match.index;
    const end = start + match[0].length;
    if (consumedRanges.some(([from, to]) => start < to && end > from)) continue;

    const owner = match[1];
    const rawRepo = match[2];
    const issueRaw = match[3];
    const sha = match[4];
    if (!owner || !rawRepo) continue;
    if (!strictOwnerPattern.test(owner) || reservedTopPaths.has(owner.toLowerCase())) continue;

    const strippedRepo = !issueRaw && !sha ? rawRepo.replace(/\.+$/, '') : rawRepo;
    const repo = !issueRaw && !sha && strippedRepo.endsWith('.git') ? strippedRepo.slice(0, -4) : strippedRepo;
    if (!isSafeRepo(repo)) continue;

    if (issueRaw) {
      if (numericSegmentPattern.test(owner)) continue;
      const number = Number(issueRaw);
      if (!Number.isSafeInteger(number) || number <= 0 || number > 10_000_000) continue;
      out.push({
        priority: 2,
        link: {
          key: `issue:${owner.toLowerCase()}/${repo.toLowerCase()}#${number}`,
          url: `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}`,
          label: `${owner}/${repo}#${number}`,
          speculative: true,
          target: { kind: 'issue', owner, repo, number, speculative: true },
        },
      });
      continue;
    }

    if (sha) {
      if (numericSegmentPattern.test(owner) || !shaPattern.test(sha)) continue;
      out.push({
        priority: 2,
        link: {
          key: `commit:${owner.toLowerCase()}/${repo.toLowerCase()}@${sha.toLowerCase()}`,
          url: `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commit/${sha}`,
          label: `${owner}/${repo}@${sha.slice(0, 7)}`,
          speculative: true,
          target: { kind: 'commit', owner, repo, sha, speculative: true },
        },
      });
      continue;
    }

    if (!isLikelyBareRepo(owner, repo)) continue;
    out.push({
      priority: 3,
      link: {
        key: `repo:${owner.toLowerCase()}/${repo.toLowerCase()}`,
        url: `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
        label: `${owner}/${repo}`,
        speculative: true,
        target: { kind: 'repo', owner, repo, speculative: true },
      },
    });
  }
}

/**
 * Extracts previewable GitHub links from a message's text segments. Explicit `http(s)://github.com/...` URLs take
 * precedence; when none exist and `enhanced` is enabled, scans plain text for scheme-less `github.com/...` links and
 * shorthand references (`owner/repo`, `owner/repo#1`, `owner/repo@sha`).
 */
export function extractGitHubLinks(segments: readonly Segment[], options?: { enhanced?: boolean }): ParsedGitHubLink[] {
  const plainParts: string[] = [];
  for (const segment of segments) {
    if (segment.type !== 'text') continue;
    for (const part of splitTextLinks(segment.text)) {
      if (part.type === 'link') {
        const parsed = parseGitHubUrl(part.href);
        if (parsed) return [parsed];
      } else if (options?.enhanced) {
        plainParts.push(part.text);
      }
    }
  }

  if (!options?.enhanced || plainParts.length === 0) return [];

  const candidates: EnhancedCandidate[] = [];
  for (const text of plainParts) {
    scanEnhancedText(text, candidates);
  }
  if (candidates.length === 0) return [];

  candidates.sort((a, b) => a.priority - b.priority);
  const result: ParsedGitHubLink[] = [];
  const seen = new Set<string>();
  for (const { link } of candidates) {
    if (seen.has(link.key)) continue;
    seen.add(link.key);
    result.push(link);
    if (result.length >= maxEnhancedCandidates) break;
  }
  return result;
}
