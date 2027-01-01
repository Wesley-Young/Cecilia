import {
  defaultLocalMessageScanLimit,
  type LocalMessageCountOptions,
  type LocalMessageNoticeSummary,
  type LocalMessagePeerCount,
  type LocalMessagePeerCountOptions,
  type LocalMessageScanCursor,
  type LocalMessageScanOptions,
  type LocalMessageScanOrder,
  type LocalMessageScanPage,
  type LocalMessageSummary,
  type MessageSearchCursor,
  type MessageSearchHit,
  type MessageSearchOptions,
  type MessageSearchPage,
  type MessageSearchSender,
  maxLocalMessageScanLimit,
  type SearchActiveDatesOptions,
  type SearchActiveDatesResult,
  type SearchDateWindow,
  type SearchMessageType,
  searchMessageTypes,
} from '@acidify/cecilia-model';

import { foldTraditionalChinese } from './cjk-fold.ts';

export {
  defaultLocalMessageScanLimit,
  type LocalMessageCountOptions,
  type LocalMessageNoticeSummary,
  type LocalMessagePeerCount,
  type LocalMessagePeerCountOptions,
  type LocalMessageScanCursor,
  type LocalMessageScanOptions,
  type LocalMessageScanOrder,
  type LocalMessageScanPage,
  type LocalMessageSummary,
  type MessageSearchCursor,
  type MessageSearchHit,
  type MessageSearchOptions,
  type MessageSearchPage,
  type MessageSearchSender,
  maxLocalMessageScanLimit,
  type SearchActiveDatesOptions,
  type SearchActiveDatesResult,
  type SearchDateWindow,
  type SearchMessageType,
  searchMessageTypes,
};

/** Maximum number of distinct speakers selected in one message search filter. */
export const maxSearchSenderFilters = 20;

/** Live background FTS5 backfill status for local message search. */
export interface MessageSearchIndexState {
  indexing: boolean;
  /** Approximate number of local messages remaining to be indexed; 0 when idle. */
  remaining: number;
}

/** Maximum query length accepted by full-text search. */
export const maxSearchQueryLength = 200;

/** Maximum whitespace-separated terms compiled into one FTS5 query. */
export const maxSearchQueryTerms = 8;

const cjkCharPattern = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const wordRunPattern = /[\p{L}\p{N}]+/gu;

/**
 * Splits a raw user query into normalized display/highlight terms: CJK runs stay intact while non-CJK chunks are split
 * into alphanumeric tokens matching SQLite's `unicode61` boundaries.
 */
export function extractSearchTerms(rawQuery: string): string[] {
  const normalized = rawQuery.slice(0, maxSearchQueryLength).normalize('NFKC').trim();
  if (!normalized) return [];
  const rawParts = normalized.split(/\s+/).filter(Boolean).slice(0, maxSearchQueryTerms);
  const terms: string[] = [];
  const seen = new Set<string>();
  const push = (term: string) => {
    const key = term.toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    terms.push(term);
  };

  for (const part of rawParts) {
    const chars = Array.from(part);
    let cjk = '';
    let nonCjk = '';
    const flushCjk = () => {
      if (!cjk) return;
      push(cjk);
      cjk = '';
    };
    const flushNonCjk = () => {
      if (!nonCjk) return;
      for (const match of nonCjk.matchAll(wordRunPattern)) {
        if (match[0]) push(match[0]);
      }
      nonCjk = '';
    };

    for (const char of chars) {
      if (cjkCharPattern.test(char)) {
        flushNonCjk();
        cjk += char;
      } else {
        flushCjk();
        nonCjk += char;
      }
    }
    flushCjk();
    flushNonCjk();
  }
  return terms;
}

export interface TextHighlightPiece {
  offset: number;
  text: string;
  matched: boolean;
}

export interface SearchSnippet {
  pieces: TextHighlightPiece[];
  leadingEllipsis: boolean;
  trailingEllipsis: boolean;
}

/**
 * Builds a windowed snippet around the earliest matching term in `text` and splits it into highlighted pieces.
 * Case-insensitive and NFKC-aware for Latin/fullwidth queries without altering the displayed characters unnecessarily.
 */
export function buildSearchSnippet(
  text: string,
  rawQuery: string,
  options?: { maxLength?: number; leadChars?: number },
): SearchSnippet {
  const maxLength = options?.maxLength ?? 120;
  const leadChars = options?.leadChars ?? 28;
  const normalizedText = text.normalize('NFKC');
  const terms = extractSearchTerms(rawQuery).sort((a, b) => b.length - a.length);
  if (terms.length === 0 || !normalizedText) {
    const clipped = normalizedText.length > maxLength ? normalizedText.slice(0, maxLength) : normalizedText;
    return {
      pieces: clipped ? [{ offset: 0, text: clipped, matched: false }] : [],
      leadingEllipsis: false,
      trailingEllipsis: normalizedText.length > maxLength,
    };
  }

  const lower = foldTraditionalChinese(normalizedText).toLowerCase();
  const loweredTerms = terms.map((term) => foldTraditionalChinese(term).toLowerCase());
  const ranges: Array<{ start: number; end: number }> = [];

  for (const needle of loweredTerms) {
    let from = 0;
    while (from < lower.length) {
      const index = lower.indexOf(needle, from);
      if (index === -1) break;
      ranges.push({ start: index, end: index + needle.length });
      from = index + needle.length;
    }
  }

  // Sort by start ascending, then longer match first, and merge overlapping intervals.
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Array<{ start: number; end: number }> = [];
  for (const range of ranges) {
    const prev = merged.at(-1);
    if (!prev || range.start > prev.end) {
      merged.push({ ...range });
    } else if (range.end > prev.end) {
      prev.end = range.end;
    }
  }

  const firstHit = merged[0]?.start ?? 0;
  let windowStart = 0;
  if (normalizedText.length > maxLength && firstHit > leadChars) {
    windowStart = Math.min(firstHit - leadChars, Math.max(0, normalizedText.length - maxLength));
  }
  const windowEnd = Math.min(normalizedText.length, windowStart + maxLength);

  const pieces: TextHighlightPiece[] = [];
  let cursor = windowStart;
  for (const range of merged) {
    if (range.end <= windowStart) continue;
    if (range.start >= windowEnd) break;
    const start = Math.max(range.start, windowStart);
    const end = Math.min(range.end, windowEnd);
    if (start > cursor) {
      pieces.push({ offset: cursor, text: normalizedText.slice(cursor, start), matched: false });
    }
    if (end > start) {
      pieces.push({ offset: start, text: normalizedText.slice(start, end), matched: true });
    }
    cursor = end;
  }
  if (cursor < windowEnd) {
    pieces.push({ offset: cursor, text: normalizedText.slice(cursor, windowEnd), matched: false });
  }

  return {
    pieces,
    leadingEllipsis: windowStart > 0,
    trailingEllipsis: windowEnd < normalizedText.length,
  };
}
