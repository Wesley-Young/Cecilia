import { Fragment } from 'react';

import { useExternalLink } from '@/components/ExternalLinkDialog';
import { type RegisteredInlineRule, useInlineTextRules } from '@/lib/extensions/registry';
import type { InlineTextContext, InlineTextToken, TextTransform } from '@/lib/extensions/types';
import { splitTextLinks } from '@/lib/links';

function applyInlineRules(
  text: string,
  rules: readonly RegisteredInlineRule[],
  ctx: InlineTextContext,
): readonly InlineTextToken[] {
  let tokens: InlineTextToken[] = [text];
  for (const entry of rules) {
    if (!entry.rule.render) continue;
    const next: InlineTextToken[] = [];
    for (const token of tokens) {
      if (typeof token !== 'string') {
        next.push(token);
        continue;
      }
      try {
        const rendered = entry.rule.render(token, ctx);
        if (rendered && rendered.length > 0) {
          next.push(...rendered);
        } else {
          next.push(token);
        }
      } catch (error) {
        console.error(`[extension:${entry.extensionId}] inline rule "${entry.id}" render failed`, error);
        next.push(token);
      }
    }
    tokens = next;
  }
  return tokens;
}

function applyContextualTransforms(
  text: string,
  rules: readonly RegisteredInlineRule[],
  ctx: InlineTextContext,
  fallbackTransform?: TextTransform,
): string {
  const hasContextual =
    (ctx.message !== undefined || ctx.peer !== undefined || ctx.outgoing !== undefined) &&
    rules.some((entry) => entry.rule.transformText !== undefined);
  if (!hasContextual) {
    return fallbackTransform ? fallbackTransform(text) : text;
  }
  let current = text;
  for (const entry of rules) {
    if (!entry.rule.transformText) continue;
    try {
      current = entry.rule.transformText(current, ctx);
    } catch (error) {
      console.error(`[extension:${entry.extensionId}] inline rule "${entry.id}" transformText failed`, error);
    }
  }
  return current;
}

/** Renders plain text with detected http(s) URLs and composable extension inline rules. */
export function LinkedText({
  text,
  transformText,
  inlineContext,
}: {
  text: string;
  transformText?: TextTransform;
  inlineContext?: InlineTextContext;
}) {
  const openLink = useExternalLink();
  const rules = useInlineTextRules();
  const ctx = inlineContext ?? {};
  const formatted = applyContextualTransforms(text, rules, ctx, transformText);
  const parts = splitTextLinks(formatted);
  if (parts.length === 0) return null;
  const hasRichRules = rules.some((entry) => entry.rule.render !== undefined);
  if (parts.length === 1 && parts[0]?.type === 'text' && !hasRichRules) return <>{parts[0].text}</>;
  const linkClass =
    'cursor-pointer rounded-xs text-accent underline decoration-current/45 underline-offset-2 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-focus';
  return (
    <>
      {parts.map((part, index) => {
        if (part.type === 'text') {
          if (!hasRichRules) {
            // biome-ignore lint/suspicious/noArrayIndexKey: text parts never reorder within a run
            return <Fragment key={index}>{part.text}</Fragment>;
          }
          const tokens = applyInlineRules(part.text, rules, ctx);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: text parts never reorder within a run
            <Fragment key={index}>
              {tokens.map((token, tokenIndex) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: inline tokens preserve deterministic run order
                <Fragment key={tokenIndex}>{token}</Fragment>
              ))}
            </Fragment>
          );
        }
        return (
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
        );
      })}
    </>
  );
}
