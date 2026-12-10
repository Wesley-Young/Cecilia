import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef } from 'react';

import type { Segment } from '#core/model/segment.ts';
import { GitHubPreviewCard } from '@/components/GitHubPreviewCard';
import { extractGitHubLinks } from '@/lib/github';
import { shell } from '@/lib/rpc';
import { useGitHubPreviewOptions, useToolboxFeature } from '@/lib/toolbox';

/**
 * Renders inline link preview cards directly below a text message bubble when the corresponding Toolbox feature is
 * enabled. Additional preview providers can hook into this list in the future.
 */
export function LinkPreviewList({
  segments,
  outgoing,
  onResize,
  className = '',
}: {
  segments: readonly Segment[];
  outgoing?: boolean;
  /** Called when a preview card changes height so a pinned message list can stay at the bottom. */
  onResize?: () => void;
  className?: string;
}) {
  const githubEnabled = useToolboxFeature('github-preview');
  const githubOptions = useGitHubPreviewOptions();
  const githubStatus = useQuery({
    ...shell.github.status.queryOptions(),
    enabled: githubEnabled && githubOptions.enhanced,
  });
  const githubEnhanced = githubEnabled && githubOptions.enhanced && (githubStatus.data?.hasToken ?? false);
  const githubLinks = useMemo(
    () => (githubEnabled ? extractGitHubLinks(segments, { enhanced: githubEnhanced }) : []),
    [githubEnabled, githubEnhanced, segments],
  );
  const hasLinks = githubLinks.length > 0;
  const containerRef = useRef<HTMLDivElement>(null);
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;

  useEffect(() => {
    if (!hasLinks) return;
    const element = containerRef.current;
    if (!element || !onResizeRef.current) return;
    let lastHeight = element.getBoundingClientRect().height;
    const observer = new ResizeObserver((entries) => {
      const nextHeight = entries[0]?.contentRect.height ?? 0;
      if (nextHeight > lastHeight + 1) onResizeRef.current?.();
      lastHeight = nextHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasLinks]);

  if (!hasLinks) return null;

  return (
    <div
      ref={containerRef}
      className={`mt-1.5 flex max-w-full flex-col gap-1 empty:hidden ${outgoing ? 'items-end' : 'items-start'} ${className}`}
    >
      {githubLinks.map((link) => (
        <GitHubPreviewCard key={link.key} link={link} outgoing={outgoing} />
      ))}
    </div>
  );
}
