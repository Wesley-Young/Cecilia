import type { KyselyService } from '@fraqjs/plugin-kysely';
import { type CompiledQuery, sql } from 'kysely';

import type { ChatClient } from '#core/client/service.ts';
import type { ContactService } from '#core/contacts/service.ts';
import type { ChatContext } from '#core/context.ts';
import { foldTraditionalChinese } from '#core/model/cjk-fold.ts';
import { friendName, memberName } from '#core/model/contact.ts';
import { lightAppSummary, parseLightApp } from '#core/model/light-app.ts';
import { markdownSummary } from '#core/model/markdown.ts';
import type { MessageStatus } from '#core/model/message.ts';
import { isDeletedPlaceholder } from '#core/model/message.ts';
import { datalineNameOf, type Peer, type Scene } from '#core/model/peer.ts';
import type { MessageReaction } from '#core/model/reaction.ts';
import {
  defaultLocalMessageScanLimit,
  type LocalMessageCountOptions,
  type LocalMessageNoticeSummary,
  type LocalMessagePeerCount,
  type LocalMessagePeerCountOptions,
  type LocalMessageScanCursor,
  type LocalMessageScanOrder,
  type LocalMessageScanPage,
  type LocalMessageSummary,
  type MessageSearchCursor,
  type MessageSearchHit,
  type MessageSearchIndexState,
  type MessageSearchPage,
  type MessageSearchSender,
  maxLocalMessageScanLimit,
  maxSearchQueryLength,
  maxSearchQueryTerms,
  maxSearchSenderFilters,
  type SearchActiveDatesResult,
  type SearchDateWindow,
  type SearchMessageType,
} from '#core/model/search.ts';
import {
  defaultImageSummary,
  mergeAdjacentTextSegments,
  type Segment,
  type SegmentType,
  visibleSegments,
} from '#core/model/segment.ts';
import type { MessageReactionRow, MessageRow } from './schema.ts';
import { SearchQueryWorker } from './search-worker.ts';

/** Bump whenever the tokenization or segment extraction rules change to trigger an automatic background rebuild. */
export const searchIndexVersion = 2;

/** Default page size for message search results. */
export const defaultSearchPageSize = 30;
/** Hard cap on rows returned per search request. */
export const maxSearchPageSize = 50;

/** Number of messages indexed per transaction during background backfill so the event loop stays responsive. */
const backfillBatchSize = 200;
/** Pause between backfill batches (ms) so protocol heartbeats and live RPC calls are never starved. */
const backfillYieldMs = 16;
/** Minimum interval between progress broadcasts during background backfill (ms). */
const indexStateEmitIntervalMs = 200;
/** Maximum characters extracted per message for FTS indexing. */
const maxIndexedTextLength = 10_000;
/** Maximum non-CJK sub-tokens joined into one phrase expression per search term. */
const maxSubTokensPerTerm = 16;
/** Maximum identifier parts split for camelCase/letter-digit expansion on one token. */
const maxIdentifierParts = 12;
/** Digit run length bounds eligible for arbitrary-substring suffix indexing (QQ/phone/order numbers). */
const minSuffixDigitLength = 4;
const maxSuffixDigitLength = 20;
/** Hard cap on derived extra tokens appended per message so pathological numeric lists never bloat FTS5. */
const maxExtraTokensPerMessage = 256;

const cjkCharPattern = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const wordRunPattern = /[\p{L}\p{N}]+/gu;
const identifierPartPattern = /[\p{Lu}]+(?=\p{Lu}\p{Ll})|[\p{Lu}]?\p{Ll}+|\p{Lu}+|\p{N}+/gu;
const suffixDigitsPattern = /^\d+$/;
const ignoredImageSummaries = new Set([defaultImageSummary('normal'), defaultImageSummary('sticker')]);
const ignoredMarketFaceSummaries = new Set(['[商城表情]', '[动画表情]', '[表情]']);
const genericBracketOnlyPattern = /^\[[^\s[\]]+\]$/;
const urlScanPattern = /(?<![A-Za-z])https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi;
const trailingUrlPunctuation = /[.,;:!?]+$/;
const validHostnamePattern = /^(?:\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)$/i;

type IndexedMessageType = Exclude<SearchMessageType, 'all'>;

function textHasHttpUrl(text: string): boolean {
  if (!text) return false;
  for (const match of text.matchAll(urlScanPattern)) {
    const candidate = match[0].replace(trailingUrlPunctuation, '');
    try {
      const parsed = new URL(candidate);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && validHostnamePattern.test(parsed.hostname)) {
        return true;
      }
    } catch {
      // Ignore malformed URL candidates.
    }
  }
  return false;
}

/** Extracts the indexable filter categories present in a sent message's visible segments. */
export function extractSearchMessageTypes(senderUin: number, segments: readonly Segment[]): IndexedMessageType[] {
  if (isDeletedPlaceholder(senderUin, segments)) return [];
  const shown = visibleSegments(segments);
  const found = new Set<IndexedMessageType>();
  for (const segment of shown) {
    switch (segment.type) {
      case 'image':
        found.add('image');
        break;
      case 'video':
        found.add('video');
        break;
      case 'file':
        found.add('file');
        break;
      case 'record':
        found.add('record');
        break;
      case 'forward':
        found.add('forward');
        break;
      case 'light-app': {
        const parsed = parseLightApp(segment.appName, segment.payload);
        if (parsed?.kind === 'card' && !parsed.groupCard && !parsed.groupInvite) {
          found.add('link');
        }
        break;
      }
      case 'text':
        if (textHasHttpUrl(segment.text)) found.add('link');
        break;
      case 'markdown':
        if (textHasHttpUrl(segment.content)) found.add('link');
        break;
      case 'mention':
      case 'face':
      case 'market-face':
      case 'reply':
      case 'unknown':
      case 'nudge':
      case 'group-member-increase':
      case 'group-mute':
      case 'group-whole-mute':
      case 'group-essence':
        break;
      default:
        unreachable(segment);
    }
  }
  return [...found];
}

const unreachable = (value: never): never => {
  throw new Error(`Unhandled segment ${JSON.stringify(value)}`);
};

/** Atomic alphanumeric FTS5 token for a conversation (`f12345` / `g67890` / `d1`), avoiding separators under `unicode61`. */
export function searchPeerToken(peer: Peer): string {
  const prefix = peer.scene === 'group' ? 'g' : peer.scene === 'dataline' ? 'd' : 'f';
  return `${prefix}${peer.uin}`;
}

function extractLightAppText(appName: string, payload: string): string {
  const parsed = parseLightApp(appName, payload);
  if (parsed?.kind === 'group-announcement') {
    return [parsed.title, parsed.content].filter(Boolean).join(' ');
  }
  if (parsed) {
    const parts: string[] = [parsed.title];
    if (parsed.description && parsed.description !== parsed.title) parts.push(parsed.description);
    if (parsed.sourceName && parsed.sourceName !== parsed.title) parts.push(parsed.sourceName);
    return parts.join(' ');
  }
  const fallback = lightAppSummary(appName, payload);
  return genericBracketOnlyPattern.test(fallback) ? '' : fallback;
}

function extractSegmentText(segment: Segment): string {
  switch (segment.type) {
    case 'text':
      return segment.text;
    case 'mention':
      return segment.name;
    case 'markdown': {
      const text = markdownSummary(segment.content);
      return text === '[Markdown]' ? '' : text;
    }
    case 'file':
      return segment.name;
    case 'forward':
      return [segment.title, ...segment.preview].filter(Boolean).join(' ');
    case 'light-app':
      return extractLightAppText(segment.appName, segment.payload);
    case 'image': {
      const summary = segment.summary.trim();
      return summary && !ignoredImageSummaries.has(summary) ? summary : '';
    }
    case 'market-face': {
      const summary = segment.summary.trim();
      return summary && !ignoredMarketFaceSummaries.has(summary) ? summary : '';
    }
    case 'reply':
    case 'face':
    case 'record':
    case 'video':
    case 'unknown':
    case 'nudge':
    case 'group-member-increase':
    case 'group-mute':
    case 'group-whole-mute':
    case 'group-essence':
      return '';
    default:
      return unreachable(segment);
  }
}

/**
 * Extracts human-searchable plain text from a message's segments, omitting quoted replies, grey-tip notices,
 * server `[已删除]` placeholders, and default media/emoji placeholder brackets.
 */
export function extractSearchableText(senderUin: number, segments: readonly Segment[]): string {
  if (isDeletedPlaceholder(senderUin, segments)) return '';
  const shown = visibleSegments(segments);
  const parts: string[] = [];
  for (const segment of shown) {
    const piece = extractSegmentText(segment);
    if (piece) parts.push(piece);
  }
  const normalized = parts.join(' ').replace(/\s+/g, ' ').trim();
  return normalized.length > maxIndexedTextLength ? normalized.slice(0, maxIndexedTextLength) : normalized;
}

/**
 * Collects derived sub-tokens for one alphanumeric token:
 * - CamelCase / acronym / letter-digit suffix joins (`ChatSearchPanel` -> `SearchPanel`, `Panel`; `v2` -> `2`;
 *   `XMLHttpRequest` -> `HttpRequest`, `Request`) so mid-identifier words and numbers match via prefix queries.
 * - Digit suffixes (`13800138888` -> `3800138888`, ..., `8888`, `888`) for 4..20 digit runs so tail/middle digit
 *   substrings of length >= 3 match via standard `unicode61` prefix queries.
 */
function collectNonCjkExtras(nonCjkRun: string, extras: Set<string>): void {
  if (extras.size >= maxExtraTokensPerMessage) return;
  const addExtra = (value: string) => {
    if (!value || extras.size >= maxExtraTokensPerMessage) return;
    extras.add(value.toLowerCase());
  };
  const addDigitSuffixes = (digits: string) => {
    if (digits.length < minSuffixDigitLength || digits.length > maxSuffixDigitLength) return;
    if (!suffixDigitsPattern.test(digits)) return;
    for (let i = 1; i <= digits.length - 3; i++) {
      addExtra(digits.slice(i));
    }
  };

  for (const match of nonCjkRun.matchAll(wordRunPattern)) {
    if (extras.size >= maxExtraTokensPerMessage) break;
    const token = match[0];
    if (!token) continue;
    const parts = Array.from(token.matchAll(identifierPartPattern), (item) => item[0]);
    if (parts.length >= 2 && parts.length <= maxIdentifierParts) {
      for (let i = 1; i < parts.length; i++) {
        addExtra(parts.slice(i).join(''));
      }
      for (const part of parts) addDigitSuffixes(part);
    } else {
      addDigitSuffixes(token);
    }
  }
}

/**
 * Prepares text for SQLite FTS5 `unicode61`:
 * - Normalizes NFKC and folds Traditional Chinese to Simplified (1-to-1) for cross-script recall.
 * - Expands CJK runs into overlapping bigrams plus a trailing unigram (`吃火锅` -> `吃火 火锅 锅`) so 1-char prefix,
 *   2-char exact, and 3+-char phrase queries all hit the inverted index.
 * - Keeps non-CJK runs in original positional order for phrase matching, and appends camelCase/letter-digit splits
 *   plus 4..20 digit suffixes at the tail so mid-identifier and tail-number queries also match.
 */
export function tokenizeForFts(text: string): string {
  const normalized = foldTraditionalChinese(text.normalize('NFKC'));
  if (!normalized) return '';
  const chars = Array.from(normalized);
  const out: string[] = [];
  const extras = new Set<string>();
  const cjkRun: string[] = [];
  let nonCjkRun = '';

  const flushCjk = () => {
    if (cjkRun.length === 0) return;
    if (cjkRun.length === 1) {
      out.push(cjkRun[0] ?? '');
    } else {
      for (let i = 0; i < cjkRun.length - 1; i++) {
        out.push(`${cjkRun[i]}${cjkRun[i + 1]}`);
      }
      out.push(cjkRun[cjkRun.length - 1] ?? '');
    }
    cjkRun.length = 0;
  };

  const flushNonCjk = () => {
    const trimmed = nonCjkRun.trim();
    if (trimmed) {
      out.push(trimmed);
      collectNonCjkExtras(trimmed, extras);
    }
    nonCjkRun = '';
  };

  for (const char of chars) {
    if (cjkCharPattern.test(char)) {
      flushNonCjk();
      cjkRun.push(char);
    } else {
      flushCjk();
      nonCjkRun += char;
    }
  }
  flushCjk();
  flushNonCjk();

  if (extras.size > 0) {
    for (const extra of extras) out.push(extra);
  }
  return out.join(' ');
}

function quoteFtsToken(token: string): string {
  return `"${token.replaceAll('"', '""')}"`;
}

/**
 * Compiles raw user input into a safe FTS5 `MATCH` expression. Returns `null` when the input contains no searchable
 * tokens (blank or punctuation-only).
 */
export function compileFtsQuery(rawQuery: string, peer?: Peer): string | null {
  const normalized = foldTraditionalChinese(rawQuery.slice(0, maxSearchQueryLength).normalize('NFKC')).trim();
  if (!normalized) return null;

  const rawTerms = normalized.split(/\s+/).filter(Boolean).slice(0, maxSearchQueryTerms);
  const clauses: string[] = [];

  for (const rawTerm of rawTerms) {
    const chars = Array.from(rawTerm);
    const subClauses: string[] = [];
    const cjkRun: string[] = [];
    let nonCjkRun = '';

    const flushCjk = () => {
      if (cjkRun.length === 0) return;
      if (cjkRun.length === 1) {
        subClauses.push(`${quoteFtsToken(cjkRun[0] ?? '')}*`);
      } else {
        const bigrams: string[] = [];
        for (let i = 0; i < cjkRun.length - 1; i++) {
          bigrams.push(`${cjkRun[i]}${cjkRun[i + 1]}`);
        }
        subClauses.push(quoteFtsToken(bigrams.join(' ')));
      }
      cjkRun.length = 0;
    };

    const flushNonCjk = () => {
      if (!nonCjkRun) return;
      const tokens: string[] = [];
      for (const match of nonCjkRun.matchAll(wordRunPattern)) {
        if (match[0]) tokens.push(match[0]);
        if (tokens.length >= maxSubTokensPerTerm) break;
      }
      nonCjkRun = '';
      if (tokens.length === 0) return;
      if (tokens.length === 1) {
        subClauses.push(`${quoteFtsToken(tokens[0] ?? '')}*`);
      } else {
        const prefixPhrase = tokens
          .map((token, index) => (index === tokens.length - 1 ? `${quoteFtsToken(token)}*` : quoteFtsToken(token)))
          .join(' + ');
        subClauses.push(`(${prefixPhrase})`);
      }
    };

    for (const char of chars) {
      if (cjkCharPattern.test(char)) {
        flushNonCjk();
        cjkRun.push(char);
      } else {
        flushCjk();
        nonCjkRun += char;
      }
    }
    flushCjk();
    flushNonCjk();

    if (subClauses.length === 1) {
      clauses.push(subClauses[0] ?? '');
    } else if (subClauses.length > 1) {
      clauses.push(`(${subClauses.join(' AND ')})`);
    }
  }

  if (clauses.length === 0) return null;
  const contentClause = `content:(${clauses.join(' AND ')})`;
  return peer ? `peer_key:${searchPeerToken(peer)} AND ${contentClause}` : contentClause;
}

type SqlExecutor = KyselyService['db'];

type IndexableRow = Pick<
  MessageRow,
  'id' | 'scene' | 'peer_uin' | 'seq' | 'time' | 'sender_uin' | 'segments' | 'status'
>;

interface SearchHitRow {
  id: number;
  scene: Scene;
  peer_uin: number;
  seq: number;
  time: number;
  sender_uin: number;
  sender_name: string;
  segments: string;
  outgoing: number;
}

export interface SearchMessagesOptions {
  peer?: Peer;
  query: string;
  type?: SearchMessageType;
  startTime?: number;
  endTime?: number;
  senderUins?: readonly number[];
  cursor?: MessageSearchCursor;
  limit?: number;
  signal?: AbortSignal | undefined;
}

export interface ScanLocalMessagesOptions {
  peer?: Peer;
  startTime?: number;
  endTime?: number;
  senderUins?: readonly number[];
  includeRecalled?: boolean;
  includeNotices?: boolean;
  includeReactions?: boolean;
  order?: LocalMessageScanOrder;
  cursor?: LocalMessageScanCursor;
  limit?: number;
  signal?: AbortSignal | undefined;
}

export interface CountLocalMessagesOptions extends LocalMessageCountOptions {
  signal?: AbortSignal | undefined;
}

export interface CountLocalMessagesByPeerOptions extends LocalMessagePeerCountOptions {
  signal?: AbortSignal | undefined;
}

interface LocalScanRow {
  id: number;
  scene: Scene;
  peer_uin: number;
  seq: number | null;
  time: number;
  sender_uin: number;
  sender_name: string;
  segments: string;
  status: MessageStatus;
  outgoing: number;
  recall_operator_uin: number | null;
}

function parseReactionSampleUins(raw: string, maxCount: number): number[] {
  const cap = Math.min(Math.max(0, maxCount), 3);
  if (cap === 0) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const result: number[] = [];
    for (const value of parsed) {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || result.includes(value)) continue;
      result.push(value);
      if (result.length >= cap) break;
    }
    return result;
  } catch {
    return [];
  }
}

function summarizeLocalScanRow(row: LocalScanRow): LocalMessageSummary | null {
  let segments: Segment[];
  try {
    segments = mergeAdjacentTextSegments(JSON.parse(row.segments) as Segment[]);
  } catch {
    segments = [];
  }
  if (isDeletedPlaceholder(row.sender_uin, segments)) return null;

  const segmentTypes = new Set<SegmentType>();
  const mentionUins = new Set<number>();
  let mentionAll = false;
  let replyToSeq: number | null = null;
  let replyToSenderUin: number | null = null;
  let textLength = 0;
  let notice: LocalMessageNoticeSummary | undefined;

  for (const segment of segments) {
    segmentTypes.add(segment.type);
    switch (segment.type) {
      case 'text':
        textLength += segment.text.length;
        break;
      case 'markdown':
        textLength += segment.content.length;
        break;
      case 'mention':
        if (segment.uin === null) {
          mentionAll = true;
        } else if (segment.uin > 0) {
          mentionUins.add(segment.uin);
        }
        break;
      case 'reply':
        if (replyToSeq === null) {
          replyToSeq = segment.seq;
          replyToSenderUin = segment.senderUin > 0 ? segment.senderUin : null;
        }
        break;
      case 'nudge':
        notice ??= { type: 'nudge', senderUin: segment.senderUin, receiverUin: segment.receiverUin };
        break;
      case 'group-member-increase':
        notice ??= { type: 'group-member-increase', userUin: segment.userUin, invitorUin: segment.invitorUin };
        break;
      case 'group-mute':
        notice ??= {
          type: 'group-mute',
          userUin: segment.userUin,
          operatorUin: segment.operatorUin,
          duration: segment.duration,
        };
        break;
      case 'group-whole-mute':
        notice ??= { type: 'group-whole-mute', operatorUin: segment.operatorUin, isMute: segment.isMute };
        break;
      case 'group-essence':
        notice ??= {
          type: 'group-essence',
          seq: segment.seq,
          operatorUin: segment.operatorUin,
          senderUin: segment.senderUin,
          isSet: segment.isSet,
        };
        break;
      case 'face':
      case 'image':
      case 'record':
      case 'video':
      case 'file':
      case 'forward':
      case 'market-face':
      case 'light-app':
      case 'unknown':
        break;
      default:
        unreachable(segment);
    }
  }

  return {
    id: row.id,
    peer: { scene: row.scene, uin: row.peer_uin },
    seq: row.seq,
    time: row.time,
    senderUin: row.sender_uin,
    senderName: row.sender_name,
    outgoing: row.outgoing === 1,
    status: row.status,
    segmentTypes: [...segmentTypes],
    mentionUins: [...mentionUins],
    mentionAll,
    replyToSeq,
    replyToSenderUin,
    textLength,
    recalledByUin: row.status === 'recalled' ? row.recall_operator_uin : null,
    ...(notice ? { notice } : {}),
  };
}

const maxListedSearchSenders = 2000;

function normalizeSenderUins(raw: readonly number[] | undefined): number[] {
  if (!raw || raw.length === 0) return [];
  const unique: number[] = [];
  const seen = new Set<number>();
  for (const uin of raw) {
    if (!Number.isSafeInteger(uin) || uin <= 0 || seen.has(uin)) continue;
    seen.add(uin);
    unique.push(uin);
    if (unique.length >= maxSearchSenderFilters) break;
  }
  return unique;
}

function isFtsCorruptionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = 'errcode' in error ? (error as { errcode?: unknown }).errcode : undefined;
  if (typeof code === 'number' && (code === 11 || (code & 0xff) === 11)) return true;
  return /malformed|corrupt|fts5: missing row/i.test(error.message);
}

/**
 * Maintains and queries the SQLite FTS5 full-text index (`cecilia_messages_fts`) over locally persisted sent messages.
 * New and updated messages are synced inline on write; historical messages created before the index existed (or after a
 * version bump) are backfilled incrementally newest-first without blocking the event loop.
 */
export class MessageSearchIndex {
  private readonly ctx: ChatContext;
  private readonly kysely: KyselyService;
  private readonly client: ChatClient;
  private readonly contacts: ContactService;
  private readonly queryWorker: SearchQueryWorker | undefined;
  private indexing = false;
  private remaining = 0;
  private lastEmitAt = 0;
  private disposed = false;
  private recoveredOnce = false;
  private backfillTimer: ReturnType<typeof setTimeout> | undefined;
  private wakeBackfill: (() => void) | undefined;
  private backfillPromise: Promise<void> | undefined;

  constructor(ctx: ChatContext, kysely: KyselyService, client: ChatClient, contacts: ContactService, dbPath?: string) {
    this.ctx = ctx;
    this.kysely = kysely;
    this.client = client;
    this.contacts = contacts;
    this.queryWorker = dbPath && dbPath !== ':memory:' ? new SearchQueryWorker(dbPath, ctx.logger) : undefined;
  }

  private get db() {
    return this.kysely.db;
  }

  private async executeReadQuery<TRow>(compiled: CompiledQuery<TRow>, signal?: AbortSignal): Promise<TRow[]> {
    if (this.queryWorker) {
      return this.queryWorker.query<TRow>(compiled.sql, compiled.parameters, { signal });
    }
    const result = await this.db.executeQuery(compiled);
    return result.rows;
  }

  get isIndexing(): boolean {
    return this.indexing;
  }

  getIndexState(): MessageSearchIndexState {
    return { indexing: this.indexing, remaining: this.indexing ? this.remaining : 0 };
  }

  private emitIndexState(force = false): void {
    if (this.disposed) return;
    const now = Date.now();
    if (!force && now - this.lastEmitAt < indexStateEmitIntervalMs) return;
    this.lastEmitAt = now;
    this.ctx.emit('store/search-index', this.getIndexState());
  }

  /** Upserts or removes one message row in `cecilia_messages_fts` and `cecilia_message_types`. */
  async syncRow(row: IndexableRow, executor: SqlExecutor = this.db): Promise<void> {
    await sql`delete from cecilia_messages_fts where rowid = ${row.id}`.execute(executor);
    await executor.deleteFrom('cecilia_message_types').where('message_id', '=', row.id).execute();
    if (row.status !== 'sent' || row.seq === null) return;
    let segments: Segment[];
    try {
      segments = mergeAdjacentTextSegments(JSON.parse(row.segments) as Segment[]);
    } catch {
      return;
    }
    const types = extractSearchMessageTypes(row.sender_uin, segments);
    if (types.length > 0) {
      await executor
        .insertInto('cecilia_message_types')
        .values(
          types.map((type) => ({
            scene: row.scene,
            peer_uin: row.peer_uin,
            type,
            time: row.time,
            message_id: row.id,
          })),
        )
        .onConflict((conflict) => conflict.columns(['message_id', 'type']).doNothing())
        .execute();
    }
    const text = extractSearchableText(row.sender_uin, segments);
    if (!text) return;
    const tokenized = tokenizeForFts(text);
    if (!tokenized) return;
    const peerToken = searchPeerToken({ scene: row.scene, uin: row.peer_uin });
    await sql`
      insert into cecilia_messages_fts (rowid, content, peer_key)
      values (${row.id}, ${tokenized}, ${peerToken})
    `.execute(executor);
  }

  /** Removes a single message row from `cecilia_messages_fts` and `cecilia_message_types`. */
  async removeRow(id: number, executor: SqlExecutor = this.db): Promise<void> {
    await sql`delete from cecilia_messages_fts where rowid = ${id}`.execute(executor);
    await executor.deleteFrom('cecilia_message_types').where('message_id', '=', id).execute();
  }

  /** Starts non-blocking, crash-resumable background backfill of existing messages (newest first). */
  startBackfill(): void {
    if (this.disposed || this.backfillPromise) return;
    let shouldRequeue = false;
    const promise = this.runBackfill()
      .catch(async (error: unknown) => {
        if (this.disposed) return;
        if (isFtsCorruptionError(error) && !this.recoveredOnce) {
          this.recoveredOnce = true;
          this.ctx.logger.warn('Message search index appears corrupt during backfill; rebuilding from scratch', error);
          shouldRequeue = await this.resetForRebuild();
          return;
        }
        this.ctx.logger.warn('Message search index backfill failed', error);
      })
      .finally(() => {
        if (this.backfillPromise === promise) {
          const wasIndexing = this.indexing;
          this.indexing = false;
          this.remaining = 0;
          this.backfillPromise = undefined;
          if (wasIndexing) this.emitIndexState(true);
          if (shouldRequeue && !this.disposed) this.startBackfill();
        }
      });
    this.backfillPromise = promise;
  }

  private async resetState(executor: SqlExecutor): Promise<void> {
    await sql`insert into cecilia_messages_fts(cecilia_messages_fts) values('delete-all')`.execute(executor);
    await executor.deleteFrom('cecilia_message_types').execute();
    await executor
      .insertInto('cecilia_message_search_state')
      .values({ id: 1, index_version: searchIndexVersion, cursor_id: null, completed: 0 })
      .onConflict((conflict) =>
        conflict.column('id').doUpdateSet({
          index_version: searchIndexVersion,
          cursor_id: null,
          completed: 0,
        }),
      )
      .execute();
  }

  /** Resets the FTS5 index state and starts a non-blocking background rebuild (used after bulk history import). */
  async scheduleRebuild(): Promise<boolean> {
    if (this.disposed) return false;
    if (this.backfillPromise) {
      await this.backfillPromise.catch(() => undefined);
    }
    const ok = await this.resetForRebuild();
    if (ok && !this.disposed) this.startBackfill();
    return ok;
  }

  private async resetForRebuild(): Promise<boolean> {
    if (this.disposed) return false;
    try {
      await this.db.transaction().execute((trx) => this.resetState(trx));
      return true;
    } catch (resetError) {
      if (!this.disposed) this.ctx.logger.warn('Cannot reset corrupt message search index', resetError);
      return false;
    }
  }

  private async runBackfill(): Promise<void> {
    if (this.disposed) return;
    let state = await this.db
      .selectFrom('cecilia_message_search_state')
      .selectAll()
      .where('id', '=', 1)
      .executeTakeFirst();

    if (!state || state.index_version !== searchIndexVersion) {
      await this.db.transaction().execute((trx) => this.resetState(trx));
      state = { id: 1, index_version: searchIndexVersion, cursor_id: null, completed: 0 };
    }

    if (state.completed === 1) return;

    this.indexing = true;
    let cursorId = state.cursor_id;
    let countQuery = this.db.selectFrom('cecilia_messages').select((eb) => eb.fn.countAll<number>().as('count'));
    if (cursorId !== null) countQuery = countQuery.where('id', '<', cursorId);
    const countRow = await countQuery.executeTakeFirst();
    this.remaining = Number(countRow?.count ?? 0);
    this.emitIndexState(true);
    let processed = 0;

    while (!this.disposed) {
      // Read the batch and write FTS rows + cursor checkpoint inside the same transaction so a concurrent recall or
      // segment update can never race with a stale snapshot, and an abrupt exit always rolls back atomically.
      const step = await this.db.transaction().execute(async (trx) => {
        let query = trx
          .selectFrom('cecilia_messages')
          .select(['id', 'scene', 'peer_uin', 'seq', 'time', 'sender_uin', 'segments', 'status'])
          .orderBy('id', 'desc')
          .limit(backfillBatchSize);
        if (cursorId !== null) query = query.where('id', '<', cursorId);
        const batch = await query.execute();

        if (batch.length === 0) {
          await trx
            .updateTable('cecilia_message_search_state')
            .set({ cursor_id: 0, completed: 1 })
            .where('id', '=', 1)
            .execute();
          return { count: 0, oldestId: 0, done: true };
        }

        for (const row of batch) {
          await this.syncRow(row, trx);
        }

        const oldestId = batch.at(-1)?.id ?? 0;
        const done = batch.length < backfillBatchSize;
        await trx
          .updateTable('cecilia_message_search_state')
          .set({ cursor_id: done ? 0 : oldestId, completed: done ? 1 : 0 })
          .where('id', '=', 1)
          .execute();
        return { count: batch.length, oldestId, done };
      });

      processed += step.count;
      cursorId = step.oldestId;
      this.remaining = step.done ? 0 : Math.max(0, this.remaining - step.count);

      if (step.done) {
        await this.mergeIndex();
        if (processed > 0) {
          this.ctx.logger.info(`Finished message search backfill (${processed} message(s) scanned)`);
        }
        return;
      }

      this.emitIndexState(false);

      if (this.disposed) return;
      await this.yieldBackfill();
    }
  }

  private async mergeIndex(): Promise<void> {
    if (this.disposed) return;
    try {
      await sql`insert into cecilia_messages_fts(cecilia_messages_fts, rank) values('merge', -16)`.execute(this.db);
    } catch (error) {
      if (!this.disposed) this.ctx.logger.warn('Cannot merge message search index', error);
    }
  }

  private yieldBackfill(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        this.backfillTimer = undefined;
        this.wakeBackfill = undefined;
        resolve();
      };
      this.wakeBackfill = done;
      this.backfillTimer = setTimeout(done, backfillYieldMs);
    });
  }

  /** Searches indexed sent messages in reverse chronological order (`time DESC, id DESC`). */
  async search(options: SearchMessagesOptions): Promise<MessageSearchPage> {
    const type = options.type ?? 'all';
    const hasQuery = options.query.trim().length > 0;
    const limit = Math.min(Math.max(1, Math.floor(options.limit ?? defaultSearchPageSize)), maxSearchPageSize);
    const hasRange = options.startTime !== undefined && options.endTime !== undefined;
    const senderUins = normalizeSenderUins(options.senderUins);
    const senderList = senderUins.length > 0 ? sql.join(senderUins) : undefined;

    if (!hasQuery) {
      if (type === 'all') {
        const peerFilter = options.peer
          ? sql`and scene = ${options.peer.scene} and peer_uin = ${options.peer.uin}`
          : sql``;
        const timeFilter = hasRange ? sql`and time >= ${options.startTime} and time < ${options.endTime}` : sql``;
        const cursorFilter = options.cursor
          ? sql`and (time < ${options.cursor.time} or (time = ${options.cursor.time} and id < ${options.cursor.id}))`
          : sql``;

        let rows: SearchHitRow[];
        if (senderUins.length > 1) {
          // Union per-sender top-K slices so each branch hits `(scene, peer_uin, sender_uin, time, id)` or
          // `(sender_uin, time, id)` directly.
          const branches = sql.join(
            senderUins.map(
              (uin) => sql`
                select * from (
                  select id, scene, peer_uin, seq, time, sender_uin, sender_name, segments, outgoing
                  from cecilia_messages
                  where status = 'sent'
                    and seq is not null
                    ${peerFilter}
                    and sender_uin = ${uin}
                    ${timeFilter}
                    ${cursorFilter}
                  order by time desc, id desc
                  limit ${limit + 1}
                )
              `,
            ),
            sql`union all`,
          );
          rows = await this.executeReadQuery(
            sql<SearchHitRow>`
              select * from (${branches})
              order by time desc, id desc
              limit ${limit + 1}
            `.compile(this.db),
            options.signal,
          );
        } else {
          const senderFilter = senderUins.length === 1 ? sql`and sender_uin = ${senderUins[0]}` : sql``;
          rows = await this.executeReadQuery(
            sql<SearchHitRow>`
              select id, scene, peer_uin, seq, time, sender_uin, sender_name, segments, outgoing
              from cecilia_messages
              where status = 'sent'
                and seq is not null
                ${peerFilter}
                ${senderFilter}
                ${timeFilter}
                ${cursorFilter}
              order by time desc, id desc
              limit ${limit + 1}
            `.compile(this.db),
            options.signal,
          );
        }
        const hasMore = rows.length > limit;
        const pageRows = hasMore ? rows.slice(0, limit) : rows;
        const items = await this.hydrateHits(pageRows, true);
        const last = pageRows.at(-1);
        const nextCursor: MessageSearchCursor | null = hasMore && last ? { time: last.time, id: last.id } : null;
        return { items, nextCursor, indexing: this.indexing };
      }
      const peerFilter = options.peer
        ? sql`and t.scene = ${options.peer.scene} and t.peer_uin = ${options.peer.uin}`
        : sql``;
      const timeFilter = hasRange ? sql`and t.time >= ${options.startTime} and t.time < ${options.endTime}` : sql``;
      const senderFilter = senderList ? sql`and m.sender_uin in (${senderList})` : sql``;
      const cursorFilter = options.cursor
        ? sql`and (t.time < ${options.cursor.time} or (t.time = ${options.cursor.time} and t.message_id < ${options.cursor.id}))`
        : sql``;
      const rows = await this.executeReadQuery(
        sql<SearchHitRow>`
          select m.id, m.scene, m.peer_uin, m.seq, m.time, m.sender_uin, m.sender_name, m.segments, m.outgoing
          from cecilia_message_types t
          join cecilia_messages m on m.id = t.message_id
          where t.type = ${type}
            and m.status = 'sent'
            and m.seq is not null
            ${peerFilter}
            ${senderFilter}
            ${timeFilter}
            ${cursorFilter}
          order by t.time desc, t.message_id desc
          limit ${limit + 1}
        `.compile(this.db),
        options.signal,
      );
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const items = await this.hydrateHits(pageRows, true);
      const last = pageRows.at(-1);
      const nextCursor: MessageSearchCursor | null = hasMore && last ? { time: last.time, id: last.id } : null;
      return { items, nextCursor, indexing: this.indexing };
    }

    const ftsMatch = compileFtsQuery(options.query, options.peer);
    if (!ftsMatch) {
      return { items: [], nextCursor: null, indexing: this.indexing };
    }
    const typeJoin =
      type !== 'all' ? sql`join cecilia_message_types t on t.message_id = m.id and t.type = ${type}` : sql``;
    const peerFilter = options.peer
      ? sql`and m.scene = ${options.peer.scene} and m.peer_uin = ${options.peer.uin}`
      : sql``;
    const senderFilter = senderList ? sql`and m.sender_uin in (${senderList})` : sql``;
    const timeFilter = hasRange ? sql`and m.time >= ${options.startTime} and m.time < ${options.endTime}` : sql``;
    const cursorFilter = options.cursor
      ? sql`and (m.time < ${options.cursor.time} or (m.time = ${options.cursor.time} and m.id < ${options.cursor.id}))`
      : sql``;

    let rows: SearchHitRow[];
    try {
      rows = await this.executeReadQuery(
        sql<SearchHitRow>`
          select m.id, m.scene, m.peer_uin, m.seq, m.time, m.sender_uin, m.sender_name, m.segments, m.outgoing
          from cecilia_messages_fts f
          join cecilia_messages m on m.id = f.rowid
          ${typeJoin}
          where cecilia_messages_fts match ${ftsMatch}
            and m.status = 'sent'
            and m.seq is not null
            ${peerFilter}
            ${senderFilter}
            ${timeFilter}
            ${cursorFilter}
          order by m.time desc, m.id desc
          limit ${limit + 1}
        `.compile(this.db),
        options.signal,
      );
    } catch (error) {
      if (isFtsCorruptionError(error) && !this.recoveredOnce) {
        this.recoveredOnce = true;
        this.ctx.logger.warn('Message search index appears corrupt during query; rebuilding in background', error);
        if (await this.resetForRebuild()) this.startBackfill();
        return { items: [], nextCursor: null, indexing: true };
      }
      throw error;
    }

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const items = await this.hydrateHits(pageRows, false);
    const last = pageRows.at(-1);
    const nextCursor: MessageSearchCursor | null = hasMore && last ? { time: last.time, id: last.id } : null;
    return { items, nextCursor, indexing: this.indexing };
  }

  /** Lists distinct speakers with sent local messages in `peer`, ordered by most recent message first. */
  async getSenders(peer: Peer, signal?: AbortSignal): Promise<MessageSearchSender[]> {
    if (peer.scene === 'group' && this.client.loginState.kind === 'online') {
      await this.contacts.loadMembers(peer.uin).catch(() => undefined);
    }
    const rows = await this.executeReadQuery(
      sql<{ sender_uin: number; last_time: number | null; sender_name: string | null }>`
        with recursive s(u) as (
          select (
            select sender_uin
            from cecilia_messages
            where scene = ${peer.scene} and peer_uin = ${peer.uin} and sender_uin > 0
            order by sender_uin asc
            limit 1
          )
          union all
          select (
            select sender_uin
            from cecilia_messages
            where scene = ${peer.scene} and peer_uin = ${peer.uin} and sender_uin > s.u
            order by sender_uin asc
            limit 1
          )
          from s
          where s.u is not null
          limit ${maxListedSearchSenders}
        )
        select
          s.u as sender_uin,
          (
            select time
            from cecilia_messages
            where scene = ${peer.scene}
              and peer_uin = ${peer.uin}
              and sender_uin = s.u
              and status = 'sent'
              and seq is not null
            order by time desc, id desc
            limit 1
          ) as last_time,
          (
            select sender_name
            from cecilia_messages
            where scene = ${peer.scene}
              and peer_uin = ${peer.uin}
              and sender_uin = s.u
              and status = 'sent'
              and seq is not null
            order by time desc, id desc
            limit 1
          ) as sender_name
        from s
        where s.u is not null
      `.compile(this.db),
      signal,
    );

    const self = this.client.self;
    const cachedMembers = peer.scene === 'group' ? this.contacts.cachedGroupMembers(peer.uin) : undefined;
    const senders: MessageSearchSender[] = [];

    for (const row of rows) {
      if (row.last_time === null) continue;
      const uin = row.sender_uin;
      const isSelf = self?.uin !== undefined && uin === self.uin;
      const storedName = row.sender_name?.trim() || '';
      const aliasSet = new Set<string>();
      const pushAlias = (value: string | undefined) => {
        const trimmed = value?.trim();
        if (trimmed) aliasSet.add(trimmed);
      };

      let primaryName = '';
      if (peer.scene === 'group') {
        const member = cachedMembers?.get(uin);
        const friend = this.contacts.friend(uin);
        if (member) {
          primaryName = memberName(member);
          pushAlias(member.card);
          pushAlias(member.nickname);
        }
        if (friend) {
          if (!primaryName) primaryName = friendName(friend);
          pushAlias(friend.remark);
          pushAlias(friend.nickname);
        }
        if (!primaryName && isSelf && self?.nickname) primaryName = self.nickname;
        pushAlias(isSelf ? self?.nickname : undefined);
      } else if (peer.scene === 'dataline') {
        primaryName = isSelf ? self?.nickname || storedName || '我' : datalineNameOf(peer.uin);
        pushAlias(primaryName);
      } else {
        const friend = this.contacts.friend(uin);
        if (isSelf) {
          primaryName = self?.nickname || storedName || '我';
        } else if (friend) {
          primaryName = friendName(friend);
          pushAlias(friend.remark);
          pushAlias(friend.nickname);
        } else {
          primaryName = this.contacts.nameOf({ scene: 'friend', uin }) || '';
        }
      }

      pushAlias(storedName);
      const name = primaryName || storedName || String(uin);
      pushAlias(name);

      senders.push({
        uin,
        name,
        searchNames: [...aliasSet],
        lastTime: row.last_time,
        isSelf,
      });
    }

    senders.sort((a, b) => b.lastTime - a.lastTime || a.uin - b.uin);
    return senders;
  }

  /** Returns earliest/latest sent message bounds and which requested local-day windows contain at least one message. */
  async getActiveDates(
    peer: Peer,
    windows: readonly SearchDateWindow[],
    type: SearchMessageType = 'all',
    rawSenderUins?: readonly number[],
    signal?: AbortSignal,
  ): Promise<SearchActiveDatesResult> {
    const senderUins = normalizeSenderUins(rawSenderUins);
    const senderList = senderUins.length > 0 ? sql.join(senderUins) : undefined;
    const firstTimeOf = async (query: { compile(): CompiledQuery<{ time: number }> }): Promise<number | null> => {
      const rows = await this.executeReadQuery(query.compile(), signal);
      return rows[0]?.time ?? null;
    };

    let minTime: number | null = null;
    let maxTime: number | null = null;

    if (type === 'all') {
      if (senderUins.length > 0) {
        const bounds = await Promise.all(
          senderUins.map(async (uin) => {
            const [min, max] = await Promise.all([
              firstTimeOf(
                this.db
                  .selectFrom('cecilia_messages')
                  .select('time')
                  .where('scene', '=', peer.scene)
                  .where('peer_uin', '=', peer.uin)
                  .where('sender_uin', '=', uin)
                  .where('status', '=', 'sent')
                  .where('seq', 'is not', null)
                  .orderBy('time', 'asc')
                  .orderBy('id', 'asc')
                  .limit(1),
              ),
              firstTimeOf(
                this.db
                  .selectFrom('cecilia_messages')
                  .select('time')
                  .where('scene', '=', peer.scene)
                  .where('peer_uin', '=', peer.uin)
                  .where('sender_uin', '=', uin)
                  .where('status', '=', 'sent')
                  .where('seq', 'is not', null)
                  .orderBy('time', 'desc')
                  .orderBy('id', 'desc')
                  .limit(1),
              ),
            ]);
            return { min, max };
          }),
        );
        for (const entry of bounds) {
          if (entry.min !== null && (minTime === null || entry.min < minTime)) minTime = entry.min;
          if (entry.max !== null && (maxTime === null || entry.max > maxTime)) maxTime = entry.max;
        }
      } else {
        const [earliest, latest] = await Promise.all([
          firstTimeOf(
            this.db
              .selectFrom('cecilia_messages')
              .select('time')
              .where('scene', '=', peer.scene)
              .where('peer_uin', '=', peer.uin)
              .where('status', '=', 'sent')
              .where('seq', 'is not', null)
              .orderBy('time', 'asc')
              .orderBy('id', 'asc')
              .limit(1),
          ),
          firstTimeOf(
            this.db
              .selectFrom('cecilia_messages')
              .select('time')
              .where('scene', '=', peer.scene)
              .where('peer_uin', '=', peer.uin)
              .where('status', '=', 'sent')
              .where('seq', 'is not', null)
              .orderBy('time', 'desc')
              .orderBy('id', 'desc')
              .limit(1),
          ),
        ]);
        minTime = earliest;
        maxTime = latest;
      }
    } else if (senderUins.length > 0) {
      const [earliest, latest] = await Promise.all([
        firstTimeOf(
          this.db
            .selectFrom('cecilia_message_types as t')
            .innerJoin('cecilia_messages as m', 'm.id', 't.message_id')
            .select('t.time')
            .where('t.scene', '=', peer.scene)
            .where('t.peer_uin', '=', peer.uin)
            .where('t.type', '=', type)
            .where('m.sender_uin', 'in', senderUins)
            .where('m.status', '=', 'sent')
            .where('m.seq', 'is not', null)
            .orderBy('t.time', 'asc')
            .orderBy('t.message_id', 'asc')
            .limit(1),
        ),
        firstTimeOf(
          this.db
            .selectFrom('cecilia_message_types as t')
            .innerJoin('cecilia_messages as m', 'm.id', 't.message_id')
            .select('t.time')
            .where('t.scene', '=', peer.scene)
            .where('t.peer_uin', '=', peer.uin)
            .where('t.type', '=', type)
            .where('m.sender_uin', 'in', senderUins)
            .where('m.status', '=', 'sent')
            .where('m.seq', 'is not', null)
            .orderBy('t.time', 'desc')
            .orderBy('t.message_id', 'desc')
            .limit(1),
        ),
      ]);
      minTime = earliest;
      maxTime = latest;
    } else {
      const [earliest, latest] = await Promise.all([
        firstTimeOf(
          this.db
            .selectFrom('cecilia_message_types')
            .select('time')
            .where('scene', '=', peer.scene)
            .where('peer_uin', '=', peer.uin)
            .where('type', '=', type)
            .orderBy('time', 'asc')
            .orderBy('message_id', 'asc')
            .limit(1),
        ),
        firstTimeOf(
          this.db
            .selectFrom('cecilia_message_types')
            .select('time')
            .where('scene', '=', peer.scene)
            .where('peer_uin', '=', peer.uin)
            .where('type', '=', type)
            .orderBy('time', 'desc')
            .orderBy('message_id', 'desc')
            .limit(1),
        ),
      ]);
      minTime = earliest;
      maxTime = latest;
    }

    if (minTime === null || maxTime === null || windows.length === 0) {
      return { minTime, maxTime, activeDates: [] };
    }

    const overlapping = windows.filter((window) => window.endTime > minTime && window.startTime <= maxTime);
    if (overlapping.length === 0) {
      return { minTime, maxTime, activeDates: [] };
    }

    const valueTuples = sql.join(
      overlapping.map((window) => sql`(${window.date}, ${window.startTime}, ${window.endTime})`),
      sql`, `,
    );
    const senderFilter = senderList ? sql`and m.sender_uin in (${senderList})` : sql``;
    const rows =
      type === 'all'
        ? await this.executeReadQuery(
            sql<{ date: string }>`
              with windows(date, start_time, end_time) as (values ${valueTuples})
              select windows.date
              from windows
              where exists (
                select 1
                from cecilia_messages m
                where m.scene = ${peer.scene}
                  and m.peer_uin = ${peer.uin}
                  ${senderFilter}
                  and m.status = 'sent'
                  and m.seq is not null
                  and m.time >= windows.start_time
                  and m.time < windows.end_time
                limit 1
              )
            `.compile(this.db),
            signal,
          )
        : await this.executeReadQuery(
            sql<{ date: string }>`
              with windows(date, start_time, end_time) as (values ${valueTuples})
              select windows.date
              from windows
              where exists (
                select 1
                from cecilia_message_types t
                join cecilia_messages m on m.id = t.message_id
                where t.scene = ${peer.scene}
                  and t.peer_uin = ${peer.uin}
                  and t.type = ${type}
                  and t.time >= windows.start_time
                  and t.time < windows.end_time
                  ${senderFilter}
                  and m.status = 'sent'
                  and m.seq is not null
                limit 1
              )
            `.compile(this.db),
            signal,
          );

    return {
      minTime,
      maxTime,
      activeDates: rows.map((row) => row.date),
    };
  }

  /**
   * Bulk read-only scan over locally persisted messages in SQLite without touching the server or hydrating live
   * contact names. Optimized for analytics, social-graph indexing, and export plugins.
   */
  async scanLocalMessages(options: ScanLocalMessagesOptions = {}): Promise<LocalMessageScanPage> {
    const limit = Math.min(
      Math.max(1, Math.floor(options.limit ?? defaultLocalMessageScanLimit)),
      maxLocalMessageScanLimit,
    );
    const ascending = options.order === 'asc';
    const includeRecalled = Boolean(options.includeRecalled);
    const includeNotices = Boolean(options.includeNotices);
    const includeReactions = Boolean(options.includeReactions);
    const senderUins = normalizeSenderUins(options.senderUins);

    const statusFilter = includeRecalled ? sql`status in ('sent', 'recalled')` : sql`status = 'sent'`;
    const seqFilter = includeNotices ? sql`` : sql`and seq is not null`;
    const peerFilter = options.peer ? sql`and scene = ${options.peer.scene} and peer_uin = ${options.peer.uin}` : sql``;
    const startFilter = options.startTime !== undefined ? sql`and time >= ${options.startTime}` : sql``;
    const endFilter = options.endTime !== undefined ? sql`and time < ${options.endTime}` : sql``;
    const cursorFilter = options.cursor
      ? ascending
        ? sql`and (time > ${options.cursor.time} or (time = ${options.cursor.time} and id > ${options.cursor.id}))`
        : sql`and (time < ${options.cursor.time} or (time = ${options.cursor.time} and id < ${options.cursor.id}))`
      : sql``;
    const orderClause = ascending ? sql`order by time asc, id asc` : sql`order by time desc, id desc`;

    let rows: LocalScanRow[];
    if (senderUins.length > 1) {
      const branches = sql.join(
        senderUins.map(
          (uin) => sql`
            select * from (
              select
                id, scene, peer_uin, seq, time, sender_uin, sender_name,
                segments, status, outgoing, recall_operator_uin
              from cecilia_messages
              where ${statusFilter}
                ${seqFilter}
                ${peerFilter}
                and sender_uin = ${uin}
                ${startFilter}
                ${endFilter}
                ${cursorFilter}
              ${orderClause}
              limit ${limit + 1}
            )
          `,
        ),
        sql`union all`,
      );
      rows = await this.executeReadQuery(
        sql<LocalScanRow>`
          select * from (${branches})
          ${orderClause}
          limit ${limit + 1}
        `.compile(this.db),
        options.signal,
      );
    } else {
      const senderFilter = senderUins.length === 1 ? sql`and sender_uin = ${senderUins[0]}` : sql``;
      rows = await this.executeReadQuery(
        sql<LocalScanRow>`
          select
            id, scene, peer_uin, seq, time, sender_uin, sender_name,
            segments, status, outgoing, recall_operator_uin
          from cecilia_messages
          where ${statusFilter}
            ${seqFilter}
            ${peerFilter}
            ${senderFilter}
            ${startFilter}
            ${endFilter}
            ${cursorFilter}
          ${orderClause}
          limit ${limit + 1}
        `.compile(this.db),
        options.signal,
      );
    }

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const last = pageRows.at(-1);
    const nextCursor: LocalMessageScanCursor | null = hasMore && last ? { time: last.time, id: last.id } : null;

    const items: LocalMessageSummary[] = [];
    for (const row of pageRows) {
      const summary = summarizeLocalScanRow(row);
      if (summary) items.push(summary);
    }

    if (includeReactions) {
      const seqsByGroup = new Map<number, number[]>();
      for (const item of items) {
        if (item.peer.scene !== 'group' || item.seq === null) continue;
        let list = seqsByGroup.get(item.peer.uin);
        if (!list) {
          list = [];
          seqsByGroup.set(item.peer.uin, list);
        }
        list.push(item.seq);
      }

      const reactionsByKey = new Map<string, MessageReaction[]>();
      if (seqsByGroup.size > 0) {
        const predicates = [...seqsByGroup.entries()].map(
          ([groupUin, seqs]) => sql`(group_uin = ${groupUin} and seq in (${sql.join(seqs)}))`,
        );
        const reactionRows = await this.executeReadQuery(
          sql<MessageReactionRow>`
            select group_uin, seq, code, type, count, is_added, position, sample_uins
            from cecilia_message_reactions
            where ${sql.join(predicates, sql` or `)}
            order by group_uin asc, seq asc, position asc
          `.compile(this.db),
          options.signal,
        );
        for (const r of reactionRows) {
          const key = `${r.group_uin}:${r.seq}`;
          let list = reactionsByKey.get(key);
          if (!list) {
            list = [];
            reactionsByKey.set(key, list);
          }
          list.push({
            code: r.code,
            type: r.type,
            count: r.count,
            isAdded: r.is_added === 1,
            sampleUins: parseReactionSampleUins(r.sample_uins, r.count),
          });
        }
      }

      for (const item of items) {
        item.reactions =
          item.peer.scene === 'group' && item.seq !== null
            ? (reactionsByKey.get(`${item.peer.uin}:${item.seq}`) ?? [])
            : [];
      }
    }

    return { items, nextCursor };
  }

  /**
   * Counts locally persisted messages matching the given filters without touching the server or parsing message
   * segments. Matches `scanLocalMessages` SQL filters (server deleted placeholders are not excluded).
   */
  async countLocalMessages(options: CountLocalMessagesOptions = {}): Promise<number> {
    if (options.peer && options.scene && options.peer.scene !== options.scene) return 0;
    if (options.startTime !== undefined && options.endTime !== undefined && options.endTime <= options.startTime) {
      return 0;
    }

    const includeRecalled = Boolean(options.includeRecalled);
    const includeNotices = Boolean(options.includeNotices);
    const senderUins = normalizeSenderUins(options.senderUins);

    const statusFilter = includeRecalled ? sql`status in ('sent', 'recalled')` : sql`status = 'sent'`;
    const seqFilter = includeNotices ? sql`` : sql`and seq is not null`;
    const peerFilter = options.peer
      ? sql`and scene = ${options.peer.scene} and peer_uin = ${options.peer.uin}`
      : options.scene
        ? sql`and scene = ${options.scene}`
        : sql``;
    const senderFilter =
      senderUins.length === 1
        ? sql`and sender_uin = ${senderUins[0]}`
        : senderUins.length > 1
          ? sql`and sender_uin in (${sql.join(senderUins)})`
          : sql``;
    const startFilter = options.startTime !== undefined ? sql`and time >= ${options.startTime}` : sql``;
    const endFilter = options.endTime !== undefined ? sql`and time < ${options.endTime}` : sql``;

    const rows = await this.executeReadQuery(
      sql<{ count: number }>`
        select count(*) as count
        from cecilia_messages
        where ${statusFilter}
          ${seqFilter}
          ${peerFilter}
          ${senderFilter}
          ${startFilter}
          ${endFilter}
      `.compile(this.db),
      options.signal,
    );
    return Number(rows[0]?.count ?? 0);
  }

  /**
   * Counts locally persisted messages grouped by `(scene, peer_uin)`, ordered by descending count. Matches
   * `scanLocalMessages` SQL filters (server deleted placeholders are not excluded).
   */
  async countLocalMessagesByPeer(options: CountLocalMessagesByPeerOptions = {}): Promise<LocalMessagePeerCount[]> {
    if (options.startTime !== undefined && options.endTime !== undefined && options.endTime <= options.startTime) {
      return [];
    }

    const includeRecalled = Boolean(options.includeRecalled);
    const includeNotices = Boolean(options.includeNotices);
    const senderUins = normalizeSenderUins(options.senderUins);

    const statusFilter = includeRecalled ? sql`status in ('sent', 'recalled')` : sql`status = 'sent'`;
    const seqFilter = includeNotices ? sql`` : sql`and seq is not null`;
    const sceneFilter = options.scene ? sql`and scene = ${options.scene}` : sql``;
    const senderFilter =
      senderUins.length === 1
        ? sql`and sender_uin = ${senderUins[0]}`
        : senderUins.length > 1
          ? sql`and sender_uin in (${sql.join(senderUins)})`
          : sql``;
    const startFilter = options.startTime !== undefined ? sql`and time >= ${options.startTime}` : sql``;
    const endFilter = options.endTime !== undefined ? sql`and time < ${options.endTime}` : sql``;

    const rows = await this.executeReadQuery(
      sql<{ scene: Scene; peer_uin: number; count: number }>`
        select scene, peer_uin, count(*) as count
        from cecilia_messages
        where ${statusFilter}
          ${seqFilter}
          ${sceneFilter}
          ${senderFilter}
          ${startFilter}
          ${endFilter}
        group by scene, peer_uin
        order by count desc, scene asc, peer_uin asc
      `.compile(this.db),
      options.signal,
    );
    return rows.map((row) => ({
      peer: { scene: row.scene, uin: row.peer_uin },
      count: Number(row.count),
    }));
  }

  private async hydrateHits(rows: readonly SearchHitRow[], allowEmptyText: boolean): Promise<MessageSearchHit[]> {
    if (rows.length === 0) return [];
    const self = this.client.self;
    const groupMemberNames = new Map<string, string | undefined>();
    const resolveName = async (peer: Peer, senderUin: number, outgoing: boolean): Promise<string | undefined> => {
      if (senderUin <= 0) return undefined;
      if (peer.scene === 'group') {
        const cacheKey = `${peer.uin}:${senderUin}`;
        if (!groupMemberNames.has(cacheKey)) {
          groupMemberNames.set(cacheKey, await this.contacts.memberName(peer.uin, senderUin));
        }
        return groupMemberNames.get(cacheKey);
      }
      if (peer.scene === 'dataline') {
        return outgoing ? self?.nickname : datalineNameOf(peer.uin);
      }
      return outgoing ? self?.nickname : this.contacts.nameOf({ scene: 'friend', uin: senderUin });
    };

    const hits: MessageSearchHit[] = [];
    for (const row of rows) {
      const peer: Peer = { scene: row.scene, uin: row.peer_uin };
      const outgoing = row.outgoing === 1;
      let segments: Segment[];
      try {
        segments = mergeAdjacentTextSegments(JSON.parse(row.segments) as Segment[]);
      } catch {
        continue;
      }
      if (isDeletedPlaceholder(row.sender_uin, segments)) continue;
      const text = extractSearchableText(row.sender_uin, segments);
      if (!text && !allowEmptyText) continue;
      const liveName = await resolveName(peer, row.sender_uin, outgoing);
      hits.push({
        id: row.id,
        peer,
        seq: row.seq,
        time: row.time,
        sender: { uin: row.sender_uin, name: liveName || row.sender_name || String(row.sender_uin) },
        outgoing,
        text,
        segments: [...visibleSegments(segments)],
      });
    }
    return hits;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.indexing = false;
    if (this.backfillTimer !== undefined) {
      clearTimeout(this.backfillTimer);
      this.backfillTimer = undefined;
    }
    this.wakeBackfill?.();
    await Promise.all([this.backfillPromise, this.queryWorker?.dispose()]);
  }
}
