import { useEffect, useMemo, useRef } from 'react';

import type { Segment } from '#core/model/segment.ts';
import { GitHubPreviewCard } from '@/components/GitHubPreviewCard';
import { extractFirstGitHubLink } from '@/lib/github';
import { useToolboxFeature } from '@/lib/toolbox';

/**
 * Renders inline link preview cards directly below a text message bubble when the corresponding Toolbox feature is
 * enabled. Additional preview providers can hook into this list in the future.
 */
export function LinkPreviewList({
  segments,
  outgoing,
  hasReactions,
  onResize,
}: {
  segments: readonly Segment[];
  outgoing?: boolean;
  /** When reactions render right below this list, skip the extra bottom separation since ReactionBar owns it. */
  hasReactions?: boolean;
  /** Called when a preview card changes height so a pinned message list can stay at the bottom. */
  onResize?: () => void;
}) {
  const githubEnabled = useToolboxFeature('github-preview');
  const githubLink = useMemo(
    () => (githubEnabled ? extractFirstGitHubLink(segments) : null),
    [githubEnabled, segments],
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;

  useEffect(() => {
    if (!githubLink) return;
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
  }, [githubLink]);

  if (!githubLink) return null;

  return (
    <div
      ref={containerRef}
      className={`mt-0.5 flex max-w-full flex-col gap-1 empty:hidden ${hasReactions ? '' : 'mb-1.5'} ${
        outgoing ? 'items-end' : 'items-start'
      }`}
    >
      <GitHubPreviewCard key={githubLink.key} link={githubLink} outgoing={outgoing} />
    </div>
  );
}
