import { Dropdown, Separator, toast } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import {
  BookMarked,
  Building2,
  CircleCheck,
  CircleDot,
  CircleSlash,
  Copy,
  ExternalLink,
  FileCode2,
  FileDiff,
  GitCommitHorizontal,
  GitFork,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Link2,
  type LucideIcon,
  MessageSquare,
  Star,
  Tag,
  Users,
} from 'lucide-react';
import { type MouseEvent, type ReactNode, useEffect, useState } from 'react';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { useExternalLink } from '@/components/ExternalLinkDialog';
import { copyParts } from '@/lib/clipboard';
import { initial } from '@/lib/format';
import type { GitHubPreviewData, GitHubPreviewResult, GitHubTarget, ParsedGitHubLink } from '@/lib/github';
import { queryClient, shell } from '@/lib/rpc';

const previewStaleTime = 10 * 60 * 1000;
const fetchDelayMs = 150;

const issueStatusMeta = {
  open: { icon: CircleDot, colorClass: 'text-github-open-foreground', label: 'Open' },
  completed: { icon: CircleCheck, colorClass: 'text-github-merged-foreground', label: 'Completed' },
  'not-planned': { icon: CircleSlash, colorClass: 'text-github-draft-foreground', label: 'Not planned' },
} satisfies Record<
  Extract<GitHubPreviewData, { kind: 'issue' }>['state'],
  { icon: LucideIcon; colorClass: string; label: string }
>;

const pullStatusMeta = {
  open: { icon: GitPullRequest, colorClass: 'text-github-open-foreground', label: 'Open' },
  draft: { icon: GitPullRequestDraft, colorClass: 'text-github-draft-foreground', label: 'Draft' },
  merged: { icon: GitMerge, colorClass: 'text-github-merged-foreground', label: 'Merged' },
  closed: { icon: GitPullRequestClosed, colorClass: 'text-github-closed-foreground', label: 'Closed' },
} satisfies Record<
  Extract<GitHubPreviewData, { kind: 'pull' }>['state'],
  { icon: LucideIcon; colorClass: string; label: string }
>;

const releaseTagClass = {
  latest: 'bg-github-open text-github-open-foreground',
  prerelease: 'bg-github-prerelease text-github-prerelease-foreground',
  normal: 'bg-github-draft text-github-draft-foreground',
} satisfies Record<Extract<GitHubPreviewData, { kind: 'release' }>['status'], string>;

const releaseStatusTitles = {
  latest: 'Latest',
  prerelease: 'Pre-release',
  normal: 'Release',
} satisfies Record<Extract<GitHubPreviewData, { kind: 'release' }>['status'], string>;

const targetIcons = {
  repo: BookMarked,
  issue: CircleDot,
  pull: GitPullRequest,
  release: Tag,
  commit: GitCommitHorizontal,
  blob: FileCode2,
  profile: Users,
} satisfies Record<GitHubTarget['kind'], LucideIcon>;

/** Semantic dot color classes from `styles.css` for popular programming languages. */
function languageDotClass(language: string): string {
  switch (language.toLowerCase()) {
    case 'typescript':
    case 'css':
    case 'go':
    case 'dart':
    case 'c':
    case 'c++':
      return 'bg-file-doc-foreground';
    case 'javascript':
    case 'zig':
      return 'bg-file-archive-foreground';
    case 'python':
    case 'shell':
    case 'vue':
    case 'vue.js':
      return 'bg-file-sheet-foreground';
    case 'rust':
    case 'swift':
    case 'html':
    case 'java':
      return 'bg-file-slide-foreground';
    case 'kotlin':
    case 'c#':
    case 'elixir':
      return 'bg-file-video-foreground';
    case 'ruby':
    case 'scala':
      return 'bg-file-pdf-foreground';
    case 'php':
    case 'lua':
      return 'bg-file-code-foreground';
    default:
      return 'bg-file-other-foreground';
  }
}

/** Compact count formatter (e.g. `1240` → `1.2k`, `1200000` → `1.2m`). */
function compactCount(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}m`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(Math.floor(value));
}

/** Concise relative Chinese timestamp for GitHub items. */
function relativeTime(seconds: number): string {
  if (!seconds) return '';
  const diffSec = Math.floor(Date.now() / 1000) - seconds;
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const days = Math.floor(diffSec / 86_400);
  if (days === 1) return '昨天';
  if (days < 30) return `${days} 天前`;
  const date = new Date(seconds * 1000);
  const now = new Date();
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}/${date.getDate()}`;
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

function shortRef(ref: string): string {
  return /^[0-9a-fA-F]{12,40}$/.test(ref) ? ref.slice(0, 7) : ref;
}

function GitHubAvatar({
  src,
  name,
  className,
  textClass = 'text-[10px]',
}: {
  src: string | null;
  name: string;
  className: string;
  textClass?: string;
}) {
  const [brokenSrc, setBrokenSrc] = useState<string>();
  const showImage = src !== null && brokenSrc !== src;
  if (showImage) {
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        referrerPolicy="no-referrer"
        onError={() => setBrokenSrc(src)}
        className={`shrink-0 object-cover ${className}`}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center bg-default font-medium text-muted select-none ${textClass} ${className}`}
    >
      {initial(name)}
    </span>
  );
}

function copyTextForData(data: GitHubPreviewData): string {
  switch (data.kind) {
    case 'repo':
      return `${data.owner}/${data.repo}`;
    case 'issue':
    case 'pull':
      return `${data.owner}/${data.repo}#${data.number} ${data.title}`;
    case 'release':
      return `${data.owner}/${data.repo} ${data.tag}`;
    case 'commit':
      return `${data.shortSha} ${data.subject}`;
    case 'blob':
      return `${data.owner}/${data.repo}:${data.path}`;
    case 'profile':
      return `${data.name} (@${data.login})`;
  }
}

function CardBody({ data }: { data: GitHubPreviewData }) {
  switch (data.kind) {
    case 'repo':
      return (
        <>
          <span className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2">
              <GitHubAvatar src={data.ownerAvatarUrl} name={data.owner} className="size-5 rounded-md" />
              <span className="min-w-0 truncate font-mono text-xs">
                <span className="text-muted">{data.owner} / </span>
                <span className="font-semibold text-foreground">{data.repo}</span>
              </span>
            </span>
            {data.archived && (
              <span className="inline-flex shrink-0 items-center rounded-full bg-github-prerelease px-1.5 py-0.5 font-medium text-github-prerelease-foreground text-xs leading-none">
                已归档
              </span>
            )}
          </span>
          {data.description && (
            <span className="mt-2 line-clamp-2 block text-muted text-xs leading-relaxed">{data.description}</span>
          )}
        </>
      );

    case 'issue': {
      const status = issueStatusMeta[data.state];
      const StatusIcon = status.icon;
      return (
        <>
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className={`inline-flex shrink-0 ${status.colorClass}`}
              title={status.label}
              aria-label={status.label}
            >
              <StatusIcon className="size-4" aria-hidden="true" />
            </span>
            <span className="min-w-0 truncate font-mono text-muted text-xs">
              {data.owner}/{data.repo}#{data.number}
            </span>
          </span>
          <span className="mt-1.5 line-clamp-2 block wrap-anywhere font-medium text-[14px] leading-snug">
            {data.title}
          </span>
          {data.labels.length > 0 && (
            <span className="mt-2 flex flex-wrap items-center gap-1.5">
              {data.labels.map((label) => (
                <span
                  key={label}
                  className="inline-flex max-w-full truncate rounded-full bg-github-draft px-2 py-0.5 text-muted text-xs leading-none"
                >
                  {label}
                </span>
              ))}
            </span>
          )}
        </>
      );
    }

    case 'pull': {
      const status = pullStatusMeta[data.state];
      const StatusIcon = status.icon;
      return (
        <>
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className={`inline-flex shrink-0 ${status.colorClass}`}
              title={status.label}
              aria-label={status.label}
            >
              <StatusIcon className="size-4" aria-hidden="true" />
            </span>
            <span className="min-w-0 truncate font-mono text-muted text-xs">
              {data.owner}/{data.repo}#{data.number}
            </span>
          </span>
          <span className="mt-1.5 line-clamp-2 block wrap-anywhere font-medium text-[14px] leading-snug">
            {data.title}
          </span>
          <span className="mt-2 flex items-center gap-2.5 font-mono text-xs tabular-nums">
            <span className="text-github-add">+{data.additions}</span>
            <span className="text-github-del">−{data.deletions}</span>
            <span className="inline-flex items-center gap-1 text-muted" title="变更文件">
              <FileDiff className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{data.changedFiles}</span>
            </span>
          </span>
        </>
      );
    }

    case 'release':
      return (
        <>
          <span className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate font-mono text-muted text-xs">
              {data.owner}/{data.repo}
            </span>
            <span
              title={releaseStatusTitles[data.status]}
              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-medium font-mono text-xs leading-none ${releaseTagClass[data.status]}`}
            >
              <Tag className="size-3 shrink-0" aria-hidden="true" />
              <span className="max-w-28 truncate">{data.tag}</span>
            </span>
          </span>
          <span className="mt-1.5 line-clamp-2 block wrap-anywhere font-medium text-[14px] leading-snug">
            {data.name}
          </span>
          {data.summary && (
            <span className="mt-1 line-clamp-2 block text-muted text-xs leading-relaxed">{data.summary}</span>
          )}
        </>
      );

    case 'commit':
      return (
        <>
          <span className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate font-mono text-muted text-xs">
              {data.owner}/{data.repo}
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-github-draft px-2 py-0.5 font-medium font-mono text-github-draft-foreground text-xs leading-none">
              <GitCommitHorizontal className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{data.shortSha}</span>
            </span>
          </span>
          <span className="mt-1.5 line-clamp-2 block wrap-anywhere font-medium text-[14px] leading-snug">
            {data.subject}
          </span>
        </>
      );

    case 'blob': {
      const rangeBadge =
        data.startLine !== undefined
          ? data.endLine !== undefined && data.endLine !== data.startLine
            ? `L${data.startLine}–L${data.endLine}`
            : `L${data.startLine}`
          : shortRef(data.ref);
      const highlightLine =
        data.startLine !== undefined && (data.endLine === undefined || data.endLine === data.startLine)
          ? data.startLine
          : undefined;
      return (
        <>
          <span className="flex items-center justify-between gap-2">
            <span className="inline-flex min-w-0 items-center gap-1.5 font-medium font-mono text-xs">
              <FileCode2 className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
              <span className="truncate">{data.path}</span>
            </span>
            <span className="shrink-0 font-mono text-muted text-xs tabular-nums">{rangeBadge}</span>
          </span>
          <span className="mt-2 block overflow-hidden rounded-xl border border-separator/80 bg-github-code px-2.5 py-2 font-mono text-xs">
            {data.lines.map((line) => (
              <span
                key={line.number}
                className={`flex gap-2.5 whitespace-pre leading-[1.55] ${
                  line.number === highlightLine ? 'font-medium text-foreground' : ''
                }`}
              >
                <span className="w-6 shrink-0 select-none text-right text-muted/60 tabular-nums">{line.number}</span>
                <span className="min-w-0 truncate">{line.text || ' '}</span>
              </span>
            ))}
            {data.remainingLines > 0 && (
              <span className="mt-1 block pl-8.5 text-muted text-xs">
                {data.startLine !== undefined ? `… 还有 ${data.remainingLines} 行` : `… 共 ${data.totalLines} 行`}
              </span>
            )}
          </span>
        </>
      );
    }

    case 'profile': {
      const isOrg = data.accountType === 'org';
      return (
        <>
          <span className="flex items-center gap-3">
            <GitHubAvatar
              src={data.avatarUrl}
              name={data.name}
              className={`size-11 ${isOrg ? 'rounded-xl' : 'rounded-full'}`}
              textClass="text-sm"
            />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                <span className="truncate font-medium text-[14px] leading-snug">{data.name}</span>
                {isOrg && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-github-draft px-1.5 py-0.5 text-muted text-xs leading-none">
                    <Building2 className="size-3 shrink-0" aria-hidden="true" />
                    <span>组织</span>
                  </span>
                )}
              </span>
              <span className="mt-0.5 block truncate font-mono text-muted text-xs">@{data.login}</span>
            </span>
          </span>
          {data.bio && <span className="mt-2 line-clamp-2 block text-muted text-xs leading-relaxed">{data.bio}</span>}
        </>
      );
    }
  }
}

function CardFooter({ data }: { data: GitHubPreviewData }) {
  switch (data.kind) {
    case 'repo':
      return (
        <>
          {data.language && (
            <span className="inline-flex shrink-0 items-center gap-1.5">
              <span className={`size-2.5 rounded-full ${languageDotClass(data.language)}`} aria-hidden="true" />
              <span className="max-w-24 truncate">{data.language}</span>
            </span>
          )}
          <span className="inline-flex shrink-0 items-center gap-1 tabular-nums" title="Stars">
            <Star className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{compactCount(data.stars)}</span>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 tabular-nums" title="Forks">
            <GitFork className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{compactCount(data.forks)}</span>
          </span>
        </>
      );

    case 'issue':
    case 'pull': {
      const time = relativeTime(data.createdAt);
      return (
        <>
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <GitHubAvatar src={data.authorAvatarUrl} name={data.author} className="size-4 rounded-full" />
            <span className="truncate">{data.author}</span>
          </span>
          {time && <span className="shrink-0">{time}</span>}
          <span className="inline-flex shrink-0 items-center gap-1 tabular-nums" title="评论数">
            <MessageSquare className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{compactCount(data.comments)}</span>
          </span>
        </>
      );
    }

    case 'release': {
      const time = relativeTime(data.publishedAt);
      return (
        <>
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <GitHubAvatar src={data.authorAvatarUrl} name={data.author} className="size-4 rounded-full" />
            <span className="truncate">{data.author}</span>
          </span>
          {time && <span className="shrink-0">{time}</span>}
        </>
      );
    }

    case 'commit': {
      const time = relativeTime(data.committedAt);
      const hasStats = data.additions > 0 || data.deletions > 0;
      return (
        <>
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <GitHubAvatar src={data.authorAvatarUrl} name={data.author} className="size-4 rounded-full" />
            <span className="truncate">{data.author}</span>
          </span>
          {time && <span className="shrink-0">{time}</span>}
          {hasStats && (
            <span className="inline-flex shrink-0 items-center gap-1.5 font-mono tabular-nums">
              <span className="text-github-add">+{data.additions}</span>
              <span className="text-github-del">−{data.deletions}</span>
            </span>
          )}
        </>
      );
    }

    case 'blob':
      return (
        <span className="inline-flex min-w-0 items-center gap-1.5 font-mono">
          <BookMarked className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">
            {data.owner}/{data.repo}
          </span>
        </span>
      );

    case 'profile':
      return (
        <>
          <span className="inline-flex shrink-0 items-center gap-1 tabular-nums" title="公开仓库">
            <BookMarked className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{compactCount(data.publicRepos)}</span>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 tabular-nums" title="关注者">
            <Users className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{compactCount(data.followers)}</span>
          </span>
        </>
      );
  }
}

function CardShell({
  href,
  copyText,
  outgoing,
  body,
  footer,
}: {
  href: string;
  copyText: string;
  outgoing?: boolean;
  body: ReactNode;
  footer: ReactNode;
}) {
  const openLink = useExternalLink();
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const clickable = openLink !== undefined;

  const onContextMenu = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };

  const ring = menuAt ? 'ring-2 ring-focus ring-offset-1 ring-offset-background' : '';
  const corner = outgoing ? 'rounded-tr-md' : 'rounded-tl-md';
  const base = `group block w-80 max-w-full overflow-hidden whitespace-normal rounded-2xl ${corner} border border-separator/70 bg-bubble-in text-left text-bubble-in-foreground shadow-xs ${ring}`;

  const content = (
    <>
      <span className="block px-3.5 pt-3 pb-2.5">{body}</span>
      <span className="mx-3.5 block border-separator border-t" />
      <span className="flex items-center justify-between gap-2 px-3.5 py-2 text-muted text-xs">
        <span className="flex min-w-0 items-center gap-2.5">{footer}</span>
        {clickable && (
          <ExternalLink
            aria-hidden="true"
            className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-70 group-focus-visible:opacity-70"
          />
        )}
      </span>
    </>
  );

  return (
    <>
      {clickable ? (
        <a
          href={href}
          draggable={false}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            openLink(href);
          }}
          onAuxClick={(event) => {
            if (event.button !== 1) return;
            event.preventDefault();
            event.stopPropagation();
            openLink(href);
          }}
          onContextMenu={onContextMenu}
          className={`${base} cursor-pointer outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus`}
        >
          {content}
        </a>
      ) : (
        <div onContextMenu={onContextMenu} className={base}>
          {content}
        </div>
      )}
      <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
        <Dropdown.Menu
          aria-label="预览卡片操作"
          autoFocus="first"
          className="gap-0.5"
          onAction={(key) => {
            setMenuAt(undefined);
            if (key === 'open-link') openLink?.(href);
            if (key === 'copy-link') {
              navigator.clipboard.writeText(href).catch(() => toast.danger('复制失败'));
            }
            if (key === 'copy-title') {
              copyParts([{ type: 'text', text: copyText }]).catch(() => toast.danger('复制失败'));
            }
          }}
        >
          {clickable && (
            <ContextMenuItem id="open-link" icon={<ExternalLink className="size-3.5" />} label="打开链接" />
          )}
          <ContextMenuItem id="copy-link" icon={<Link2 className="size-3.5" />} label="复制链接" />
          <Separator />
          <ContextMenuItem id="copy-title" icon={<Copy className="size-3.5" />} label="复制标题" />
        </Dropdown.Menu>
      </ContextMenu>
    </>
  );
}

function SkeletonCard({ link, outgoing }: { link: ParsedGitHubLink; outgoing?: boolean }) {
  const Icon = targetIcons[link.target.kind];
  return (
    <CardShell
      href={link.url}
      copyText={link.label}
      outgoing={outgoing}
      body={
        <>
          <span className="flex items-center gap-1.5 font-mono text-muted text-xs">
            <Icon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate">{link.label}</span>
          </span>
          <span className="mt-2 block space-y-1.5">
            <span className="block h-3.5 w-4/5 animate-pulse rounded-md bg-current/10" />
            <span className="block h-3 w-3/5 animate-pulse rounded-md bg-current/10" />
          </span>
        </>
      }
      footer={
        <>
          <span className="h-3 w-20 animate-pulse rounded-md bg-current/10" />
          <span className="h-3 w-12 animate-pulse rounded-md bg-current/10" />
        </>
      }
    />
  );
}

/**
 * Fetches and renders a compact preview card for a single parsed GitHub link. Shows an immediately clickable skeleton
 * while loading, and collapses silently when the target is private, missing, rate-limited, or unreachable.
 */
export function GitHubPreviewCard({ link, outgoing }: { link: ParsedGitHubLink; outgoing?: boolean }) {
  const queryOptions = shell.github.preview.queryOptions(link.target, {
    staleTime: previewStaleTime,
    retry: false,
  });
  const [ready, setReady] = useState(
    () => queryClient.getQueryData<GitHubPreviewResult>(queryOptions.queryKey) !== undefined,
  );

  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(() => setReady(true), fetchDelayMs);
    return () => clearTimeout(timer);
  }, [ready]);

  const query = useQuery({ ...queryOptions, enabled: ready });

  useEffect(() => {
    if (query.data?.status !== 'rate-limited') return;
    const { resetAt } = query.data;
    queryClient.setQueryData(shell.github.status.queryKey(), (prev) =>
      prev ? { ...prev, rateLimitedUntil: resetAt } : prev,
    );
  }, [query.data]);

  if (!ready || query.isPending) {
    return <SkeletonCard link={link} outgoing={outgoing} />;
  }
  if (query.isError || query.data.status !== 'ok') {
    return null;
  }

  const { data } = query.data;
  return (
    <CardShell
      href={link.url}
      copyText={copyTextForData(data)}
      outgoing={outgoing}
      body={<CardBody data={data} />}
      footer={<CardFooter data={data} />}
    />
  );
}
