import { marked, type Token, type Tokens, type TokensList } from 'marked';

import { normalizeMarkdownImageUrl, parseMarkdownImageAlt, preprocessMarkdown } from '#core/model/markdown.ts';

/** An image extracted from a Markdown message in display order for the image viewer gallery. */
export interface MarkdownGalleryImage {
  url: string;
  alt: string;
}

/** Parses preprocessed Markdown into a GFM token tree without rendering raw HTML. */
export function parseMarkdownTokens(content: string): TokensList {
  return marked.lexer(preprocessMarkdown(content), { gfm: true, breaks: true });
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
