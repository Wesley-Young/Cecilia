import type { KyselyService } from '@fraqjs/plugin-kysely';

import type { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { type ChatMessage, isDeletedPlaceholder } from '#core/model/message.ts';
import { type Peer, peerKey } from '#core/model/peer.ts';
import { mergeAdjacentTextSegments, type Segment, summarize } from '#core/model/segment.ts';
import type {} from './schema.ts';

/** Resolved metadata and content for a quoted message, from local SQLite or a single-seq server lookup. */
export interface ResolvedQuote {
  senderUin: number;
  senderName: string;
  time: number;
  /** Non-reply body segments of the quoted message, or null when recalled, deleted, or empty. */
  segments: Segment[] | null;
}

/** Maximum number of remote single-message quote lookups allowed in flight at once. */
const maxRemoteConcurrency = 4;

/** Maximum number of confirmed-missing `(peer, seq)` keys cached in memory per session. */
const maxUnresolvedEntries = 500;

const quoteCacheKey = (peer: Peer, seq: number) => `${peerKey(peer)}:${seq}`;

function extractQuoteBody(segments: readonly Segment[]): Segment[] | null {
  // A quote shows what the message says, not what it quoted in turn.
  const body = mergeAdjacentTextSegments(segments).filter((segment) => segment.type !== 'reply');
  return summarize(body) === '' ? null : body;
}

/**
 * Resolves missing quoted-message content via a cascading lookup:
 * 1. Local `cecilia_messages` rows (authoritative for already-stored and locally recalled messages).
 * 2. Remote single-seq `client.getHistory(peer, 1, seq)` when online and not present locally.
 *
 * Remote results are intentionally not inserted into `cecilia_messages` as standalone rows, because isolated
 * out-of-window rows would create gaps in pagination; callers persist healed `reply.segments` onto the replying row.
 */
export class QuoteResolver {
  private readonly ctx: ChatContext;
  private readonly kysely: KyselyService;
  private readonly client: ChatClient;
  private readonly inFlight = new Map<string, Promise<ResolvedQuote | null>>();
  private readonly unresolved = new Set<string>();

  constructor(ctx: ChatContext, kysely: KyselyService, client: ChatClient) {
    this.ctx = ctx;
    this.kysely = kysely;
    this.client = client;
  }

  private get db() {
    return this.kysely.db;
  }

  /** Drops any negative-cache entry when a message for `(peer, seq)` arrives in local storage. */
  invalidate(peer: Peer, seq: number) {
    this.unresolved.delete(quoteCacheKey(peer, seq));
  }

  /**
   * Resolves all quoted `seq`s referenced by `messages`. Always checks local SQLite; when `allowRemote` is true and
   * the client is online, falls back to fetching missing quotes whose embedded `reply.segments` are empty.
   */
  async resolveForMessages(
    peer: Peer,
    messages: readonly ChatMessage[],
    options: { allowRemote: boolean },
  ): Promise<Map<number, ResolvedQuote>> {
    const allSeqs = new Set<number>();
    const needContent = new Set<number>();
    for (const message of messages) {
      for (const segment of message.segments) {
        if (segment.type !== 'reply' || segment.seq <= 0) continue;
        allSeqs.add(segment.seq);
        if (summarize(segment.segments) === '' && (message.seq === null || segment.seq < message.seq)) {
          needContent.add(segment.seq);
        }
      }
    }
    if (allSeqs.size === 0) return new Map();

    const resolved = await this.loadLocal(peer, [...allSeqs]);
    if (!options.allowRemote || needContent.size === 0 || this.client.loginState.kind !== 'online') {
      return resolved;
    }

    const remoteSeqs = [...needContent].filter(
      (seq) => !resolved.has(seq) && !this.unresolved.has(quoteCacheKey(peer, seq)),
    );
    if (remoteSeqs.length === 0) return resolved;

    let cursor = 0;
    const workerCount = Math.min(maxRemoteConcurrency, remoteSeqs.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < remoteSeqs.length) {
          const seq = remoteSeqs[cursor++];
          if (seq === undefined) break;
          const fetched = await this.fetchRemote(peer, seq);
          if (fetched) resolved.set(seq, fetched);
        }
      }),
    );
    return resolved;
  }

  private async loadLocal(peer: Peer, seqs: number[]): Promise<Map<number, ResolvedQuote>> {
    const rows = await this.db
      .selectFrom('cecilia_messages')
      .select(['seq', 'sender_uin', 'sender_name', 'time', 'segments', 'status'])
      .where('scene', '=', peer.scene)
      .where('peer_uin', '=', peer.uin)
      .where('seq', 'in', seqs)
      .execute();

    const result = new Map<number, ResolvedQuote>();
    for (const row of rows) {
      if (row.seq === null) continue;
      let segments: Segment[] | null = null;
      if (row.status !== 'recalled') {
        const parsed = mergeAdjacentTextSegments(JSON.parse(row.segments) as Segment[]);
        if (!isDeletedPlaceholder(row.sender_uin, parsed)) {
          segments = extractQuoteBody(parsed);
        }
      }
      result.set(row.seq, {
        senderUin: row.sender_uin,
        senderName: row.sender_name,
        time: row.time,
        segments,
      });
    }
    return result;
  }

  private fetchRemote(peer: Peer, seq: number): Promise<ResolvedQuote | null> {
    const key = quoteCacheKey(peer, seq);
    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const promise = (async (): Promise<ResolvedQuote | null> => {
      try {
        const messages = await this.client.getHistory(peer, 1, seq);
        const match = messages.find((message) => message.seq === seq);
        if (!match) {
          this.markUnresolved(key);
          return null;
        }
        const parsed = mergeAdjacentTextSegments(match.segments);
        if (isDeletedPlaceholder(match.sender.uin, parsed)) {
          this.markUnresolved(key);
          return null;
        }
        const segments = extractQuoteBody(parsed);
        if (!segments) {
          this.markUnresolved(key);
          return null;
        }
        return {
          senderUin: match.sender.uin,
          senderName: match.sender.name,
          time: match.time,
          segments,
        };
      } catch (error) {
        this.ctx.logger.warn(`Cannot resolve quoted message ${peer.scene} ${peer.uin}#${seq}`, error);
        return null;
      } finally {
        this.inFlight.delete(key);
      }
    })();

    this.inFlight.set(key, promise);
    return promise;
  }

  private markUnresolved(key: string) {
    if (this.unresolved.size >= maxUnresolvedEntries) {
      const oldest = this.unresolved.values().next().value;
      if (oldest !== undefined) this.unresolved.delete(oldest);
    }
    this.unresolved.add(key);
  }
}
