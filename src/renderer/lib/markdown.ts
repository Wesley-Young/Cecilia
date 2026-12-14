import {
  normalizeMarkdownImageUrl,
  parseMarkdownImageAlt,
  preprocessMarkdown,
} from '@acidify/cecilia-core/model/markdown';
import { Marked, type Token, type TokenizerExtension, type Tokens, type TokensList } from 'marked';

/** An image extracted from a Markdown message in display order for the image viewer gallery. */
export interface MarkdownGalleryImage {
  url: string;
  alt: string;
}

/** Block-level LaTeX formula (`$$...$$` or `\[...\]`). */
export interface MathBlockToken {
  type: 'mathBlock';
  raw: string;
  formula: string;
}

/** Inline LaTeX formula (`$...$`, `\(...\)`, or inline `$$...$$` / `\[...\]`). */
export interface MathInlineToken {
  type: 'mathInline';
  raw: string;
  formula: string;
  displayMode: boolean;
}

const mathBlockStartPattern = /(?:^|\n)[ \t]{0,3}(?:\$\$|\\\[)/;
const mathBlockRule = /^[ \t]{0,3}(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])[ \t]*(?:\n|$)/;
const mathInlineStartPattern = /\$\$|\$|\\\(|\\\[/;
const mathInlineDisplayRule = /^(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])/;
const mathInlineParenRule = /^\\\(([\s\S]+?)\\\)/;
// Single-dollar inline math forbids leading/trailing spaces so currency like `$100 and $200` stays plain text.
const mathInlineDollarRule = /^\$(?!\$|\s)((?:[^$\n\\]|\\.)+?)(?<!\s)\$(?!\$)/;

const mathBlockExtension: TokenizerExtension = {
  name: 'mathBlock',
  level: 'block',
  start(src) {
    const match = src.match(mathBlockStartPattern);
    if (!match || match.index === undefined) return undefined;
    return match.index + (match[0].startsWith('\n') ? 1 : 0);
  },
  tokenizer(src) {
    const match = src.match(mathBlockRule);
    if (!match) return undefined;
    const formula = (match[1] ?? match[2] ?? '').trim();
    if (!formula) return undefined;
    return { type: 'mathBlock', raw: match[0], formula } satisfies MathBlockToken;
  },
};

const mathInlineExtension: TokenizerExtension = {
  name: 'mathInline',
  level: 'inline',
  start(src) {
    return src.match(mathInlineStartPattern)?.index;
  },
  tokenizer(src) {
    const display = src.match(mathInlineDisplayRule);
    if (display) {
      const formula = (display[1] ?? display[2] ?? '').trim();
      if (!formula) return undefined;
      return { type: 'mathInline', raw: display[0], formula, displayMode: true } satisfies MathInlineToken;
    }
    const paren = src.match(mathInlineParenRule);
    if (paren) {
      const formula = (paren[1] ?? '').trim();
      if (!formula) return undefined;
      return { type: 'mathInline', raw: paren[0], formula, displayMode: false } satisfies MathInlineToken;
    }
    const dollar = src.match(mathInlineDollarRule);
    if (dollar) {
      const formula = (dollar[1] ?? '').trim();
      if (!formula) return undefined;
      return { type: 'mathInline', raw: dollar[0], formula, displayMode: false } satisfies MathInlineToken;
    }
    return undefined;
  },
};

const markdownParser = new Marked({
  gfm: true,
  breaks: true,
  extensions: [mathBlockExtension, mathInlineExtension],
});

/** Parses preprocessed Markdown into a GFM + LaTeX token tree without rendering raw HTML. */
export function parseMarkdownTokens(content: string): TokensList {
  return markdownParser.lexer(preprocessMarkdown(content));
}

/** Builds a stable gallery id for the `imageIndex`-th image inside a Markdown segment. */
export const markdownImageItemId = (prefix: string, imageIndex: number) => `${prefix}:md:${imageIndex}`;

function walkTokensForImages(tokens: readonly Token[] | undefined, images: MarkdownGalleryImage[]) {
  if (!tokens) return;
  for (const token of tokens) {
    if (token.type === 'image') {
      const image = token as Tokens.Image;
      const url = normalizeMarkdownImageUrl(image.href);
      if (url) {
        const meta = parseMarkdownImageAlt(image.text);
        images.push({ url, alt: meta.alt });
      }
      continue;
    }
    if (token.type === 'list') {
      for (const item of (token as Tokens.List).items) {
        walkTokensForImages(item.tokens, images);
      }
      continue;
    }
    if (token.type === 'table') {
      const table = token as Tokens.Table;
      for (const cell of table.header) walkTokensForImages(cell.tokens, images);
      for (const row of table.rows) {
        for (const cell of row) walkTokensForImages(cell.tokens, images);
      }
      continue;
    }
    if ('tokens' in token && Array.isArray(token.tokens)) {
      walkTokensForImages(token.tokens, images);
    }
  }
}

/**
 * Collects every valid image in a Markdown message in exact render order, so gallery indices match `MarkdownView`.
 */
export function extractMarkdownImages(content: string): MarkdownGalleryImage[] {
  const images: MarkdownGalleryImage[] = [];
  walkTokensForImages(parseMarkdownTokens(content), images);
  return images;
}
