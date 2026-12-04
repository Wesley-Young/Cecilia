import { z } from 'zod';

const ownerPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const repoPattern = /^[A-Za-z0-9._-]{1,100}$/;
const shaPattern = /^[0-9a-fA-F]{7,40}$/;

const ownerSchema = z.string().regex(ownerPattern);
const repoSchema = z
  .string()
  .regex(repoPattern)
  .refine((value) => value !== '.' && value !== '..');
const safeSegmentSchema = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => !value.includes('..') && !value.includes('\\') && !/[\r\n\0]/.test(value));

/** Structured GitHub target accepted by the main-process preview service; prevents arbitrary URL fetching (SSRF). */
export const githubTargetSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('repo'),
    owner: ownerSchema,
    repo: repoSchema,
  }),
  z.object({
    kind: z.literal('issue'),
    owner: ownerSchema,
    repo: repoSchema,
    number: z.number().int().positive().max(10_000_000),
  }),
  z.object({
    kind: z.literal('pull'),
    owner: ownerSchema,
    repo: repoSchema,
    number: z.number().int().positive().max(10_000_000),
  }),
  z.object({
    kind: z.literal('release'),
    owner: ownerSchema,
    repo: repoSchema,
    /** Tag name, or omitted to resolve the repository's latest release. */
    tag: safeSegmentSchema.optional(),
  }),
  z.object({
    kind: z.literal('commit'),
    owner: ownerSchema,
    repo: repoSchema,
    sha: z.string().regex(shaPattern),
  }),
  z.object({
    kind: z.literal('blob'),
    owner: ownerSchema,
    repo: repoSchema,
    ref: safeSegmentSchema,
    path: z
      .string()
      .min(1)
      .max(500)
      .refine(
        (value) =>
          !value.startsWith('/') && !value.split('/').some((part) => part === '' || part === '.' || part === '..'),
      ),
    startLine: z.number().int().positive().max(1_000_000).optional(),
    endLine: z.number().int().positive().max(1_000_000).optional(),
  }),
  z.object({
    kind: z.literal('profile'),
    login: ownerSchema,
  }),
]);

export type GitHubTarget = z.infer<typeof githubTargetSchema>;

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

export interface GitHubSnippetLine {
  number: number;
  text: string;
}

export interface GitHubBlobPreview {
  kind: 'blob';
  owner: string;
  repo: string;
  ref: string;
  path: string;
  startLine?: number;
  endLine?: number;
  lines: GitHubSnippetLine[];
  totalLines: number;
  remainingLines: number;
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
  | GitHubBlobPreview
  | GitHubProfilePreview;

export type GitHubPreviewResult =
  | { status: 'ok'; data: GitHubPreviewData }
  | { status: 'not-found' }
  | { status: 'rate-limited'; resetAt: number }
  | { status: 'error' };

export interface GitHubStatus {
  hasToken: boolean;
  /** Unix timestamp in ms until which requests are short-circuited due to rate limiting, or null when healthy. */
  rateLimitedUntil: number | null;
}
