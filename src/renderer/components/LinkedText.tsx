import { Fragment } from 'react';

import { useExternalLink } from '@/components/ExternalLinkDialog';
import type { TextTransform } from '@/lib/extensions/types';
import { splitTextLinks } from '@/lib/links';

/** Renders plain text with detected http(s) URLs turned into clickable external links. */
export function LinkedText({ text, transformText }: { text: string; transformText?: TextTransform }) {
  const openLink = useExternalLink();
  const formatted = transformText ? transformText(text) : text;
  const parts = splitTextLinks(formatted);
  if (parts.length === 0) return null;
  if (parts.length === 1 && parts[0]?.type === 'text') return <>{parts[0].text}</>;
  const linkClass =
    'cursor-pointer rounded-xs text-accent underline decoration-current/45 underline-offset-2 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-focus';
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
