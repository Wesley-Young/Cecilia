import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import type { ChatMessage } from '@acidify/cecilia-core/model/message';
import type { Segment } from '@acidify/cecilia-core/model/segment';
import { useEffect, useRef } from 'react';

import { ExtensionSlot } from '@/components/ExtensionSlot';
import { useSlotEntries } from '@/lib/extensions/registry';
import type { SlotContribution } from '@/lib/extensions/types';

const isReactionSlot = (entry: SlotContribution<'message.below'>) =>
  entry.extensionId === essentialExtensionIds.reactions;

const isNotReactionSlot = (entry: SlotContribution<'message.below'>) => !isReactionSlot(entry);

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
  includeLinkPreviews = true,
  includeReactions = true,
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
  /** Whether to include non-reaction below-bubble slots such as link previews. */
  includeLinkPreviews?: boolean;
  /** Whether to include the built-in reactions bar slot (disable for read-only non-chat previews). */
  includeReactions?: boolean;
  /** Called when a preview card or reaction bar grows so the message list can keep it scrolled into view. */
  onResize?: (element?: HTMLElement | null) => void;
  className?: string;
}) {
  const allEntries = useSlotEntries('message.below');
  const slotFilter =
    includeLinkPreviews && includeReactions
      ? undefined
      : includeLinkPreviews
        ? isNotReactionSlot
        : includeReactions
          ? isReactionSlot
          : () => false;
  const entries = slotFilter ? allEntries.filter(slotFilter) : allEntries;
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
      const nextHeight = observed[0]?.contentRect.height ?? element.getBoundingClientRect().height;
      if (nextHeight > lastHeight + 0.5) onResizeRef.current?.(element);
      lastHeight = nextHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasEntries]);

  if (!hasEntries) return null;

  return (
    <div
      ref={containerRef}
      className={`flex max-w-full flex-col empty:hidden [&>:not(.collapsible-row)]:mt-1.5 ${
        outgoing ? 'items-end' : 'items-start'
      } ${className}`}
    >
      <ExtensionSlot
        name="message.below"
        filter={slotFilter}
        props={{
          message,
          segments,
          outgoing,
          standalone,
          selecting,
          recalling,
          resolveSenderName,
          onResize: onResize ? () => onResize(containerRef.current) : undefined,
        }}
      />
    </div>
  );
}
