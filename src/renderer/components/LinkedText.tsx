import { Fragment } from 'react';

import { useExternalLink } from '@/components/ExternalLinkDialog';
import { splitTextLinks } from '@/lib/links';
import { formatPanguParts } from '@/lib/pangu';

/** Renders plain text with detected http(s) URLs turned into clickable external links. */
export function LinkedText({ text, outgoing, pangu }: { text: string; outgoing?: boolean; pangu?: boolean }) {
  const openLink = useExternalLink();
  const parts = pangu ? formatPanguParts(text) : splitTextLinks(text);
  if (parts.length === 0) return null;
  if (parts.length === 1 && parts[0]?.type === 'text') return <>{parts[0].text}</>;
  const linkClass = outgoing
    ? 'cursor-pointer rounded-xs underline decoration-current/60 underline-offset-2 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-current/60'
    : 'cursor-pointer rounded-xs text-accent underline decoration-current/45 underline-offset-2 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-focus';
  return (
    <>
      {parts.map((part, index) =>
        part.type === 'text' ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: text parts never reorder within a run
          <Fragment key={index}>{part.text}</Fragment>
        ) : (
          <a
            // biome-ignore lint/suspicious/noArrayIndexKey: text parts never reorder within a run
            key={index}
            href={part.href}
            draggable={false}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              // Dragging across a link to select text still fires click; let the selection win.
              const selection = window.getSelection();
              if (selection && !selection.isCollapsed) return;
              openLink?.(part.href);
            }}
            onAuxClick={(event) => {
              if (event.button !== 1) return;
              event.preventDefault();
              event.stopPropagation();
              openLink?.(part.href);
            }}
            className={linkClass}
          >
            {part.text}
          </a>
        ),
      )}
    </>
  );
}
