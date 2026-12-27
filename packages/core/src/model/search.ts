import {
  type MessageSearchCursor,
  type MessageSearchHit,
  type MessageSearchPage,
  type SearchMessageType,
  searchMessageTypes,
} from '@acidify/cecilia-plugin-sdk/model';

import { foldTraditionalChinese } from './cjk-fold.ts';

export {
  type MessageSearchCursor,
  type MessageSearchHit,
  type MessageSearchPage,
  type SearchMessageType,
  searchMessageTypes,
};

/** Maximum number of distinct speakers selected in one message search filter. */
export const maxSearchSenderFilters = 20;

/** One speaker who has sent local messages in a conversation, for multi-select search filtering. */
export interface MessageSearchSender {
  uin: number;
  name: string;
  /** Searchable aliases (live card/remark/nickname plus stored fallback name) for client-side filtering. */
  searchNames: string[];
  /** Unix time in seconds of the speaker's latest sent local message in this conversation. */
  lastTime: number;
  /** Whether this speaker is the signed-in account. */
  isSelf: boolean;
}

/** One day-bucket window in the user's local timezone for querying message activity. */
export interface SearchDateWindow {
  /** Calendar date key (`YYYY-MM-DD`). */
  date: string;
  /** Inclusive Unix timestamp in seconds (local midnight). */
  startTime: number;
  /** Exclusive Unix timestamp in seconds (next local midnight). */
  endTime: number;
}

/** Local message calendar availability for one conversation across requested day windows. */
export interface SearchActiveDatesResult {
  /** Earliest sent local message Unix timestamp in seconds, or `null` when empty. */
  minTime: number | null;
  /** Latest sent local message Unix timestamp in seconds, or `null` when empty. */
  maxTime: number | null;
  /** Subset of requested `date` keys that contain at least one sent local message. */
  activeDates: string[];
}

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
