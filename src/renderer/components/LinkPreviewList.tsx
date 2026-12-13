import { useEffect, useRef } from 'react';

import type { ChatMessage } from '#core/model/message.ts';
import type { Segment } from '#core/model/segment.ts';
import { ExtensionSlot } from '@/components/ExtensionSlot';
import { useSlotEntries } from '@/lib/extensions/registry';

/**
 * Renders extension contributions attached below a message bubble (such as inline link preview cards and reaction
 * bars) and notifies the message list whenever dynamic card height grows so a pinned viewport stays at the bottom.
 */
export function LinkPreviewList({
  message,
  segments,
  outgoing,
  standalone,
  selecting,
  recalling,
  resolveSenderName,
  onToggleReaction,
  onResize,
  className = '',
}: {
  message?: ChatMessage;
  segments: readonly Segment[];
  outgoing?: boolean;
  standalone?: boolean;
  selecting?: boolean;
  recalling?: boolean;
  resolveSenderName?: (uin: number) => string | undefined;
  onToggleReaction?: (code: string, type: number, isAdd: boolean) => void;
  /** Called when a preview card changes height so a pinned message list can stay at the bottom. */
  onResize?: () => void;
  className?: string;
}) {
  const entries = useSlotEntries('message.below');
  const hasEntries = entries.length > 0;
  const containerRef = useRef<HTMLDivElement>(null);
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;

  useEffect(() => {
    if (!hasEntries) return;
    const element = containerRef.current;
    if (!element || !onResizeRef.current) return;
    let lastHeight = element.getBoundingClientRect().height;
    const observer = new ResizeObserver((observed) => {
      const nextHeight = observed[0]?.contentRect.height ?? 0;
      if (nextHeight > lastHeight + 1) onResizeRef.current?.();
      lastHeight = nextHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasEntries]);

  if (!hasEntries) return null;

  return (
    <div
      ref={containerRef}
      className={`mt-1.5 flex max-w-full flex-col gap-1.5 empty:hidden ${outgoing ? 'items-end' : 'items-start'} ${className}`}
    >
      <ExtensionSlot
        name="message.below"
        props={{
          message,
          segments,
          outgoing,
          standalone,
          selecting,
          recalling,
          resolveSenderName,
          onToggleReaction,
          onResize,
        }}
      />
    </div>
  );
}
