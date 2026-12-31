import type { KyselyService } from '@fraqjs/plugin-kysely';

import type { ChatClient } from '#core/client/service.ts';
import type { ContactService } from '#core/contacts/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import type { ChatMessage } from '#core/model/message.ts';
import type { Peer } from '#core/model/peer.ts';
import {
  type GroupReactionEvent,
  type MessageReaction,
  type ReactionUser,
  reactionKey,
  sameReactions,
  sameSampleUins,
} from '#core/model/reaction.ts';
import type { MessageReactionRow } from './schema.ts';

/** Max cached `(group, seq, code, type) -> Set<uin>` entries kept in memory for delta deduplication. */
const maxKnownUserSets = 200;
/** Max known reactor UINs persisted per reaction for at-a-glance avatar display. */
const maxSampleUins = 3;
/** Window during which identical push events from the server are ignored as duplicates. */
const pushDedupeWindowMs = 3_000;
/**
 * Age threshold (seconds) beyond which an empty S1 history snapshot is treated as server-expired rather than an
 * authoritative deletion of locally persisted or imported reactions.
 */
const snapshotEmptyPreserveAgeSec = 7 * 24 * 60 * 60;

interface StoredReaction extends MessageReaction {
  position: number;
}

function messageKey(group: number, seq: number): string {
  return `${group}:${seq}`;
}

function itemKey(group: number, seq: number, code: string, type: number): string {
  return `${group}:${seq}:${reactionKey(code, type)}`;
}

function normalizeSampleUins(uins: readonly number[], maxCount: number): number[] {
  const limit = Math.min(Math.max(0, maxCount), maxSampleUins);
  if (limit === 0) return [];
  const result: number[] = [];
  for (const uin of uins) {
    if (!Number.isSafeInteger(uin) || result.includes(uin)) continue;
    result.push(uin);
    if (result.length >= limit) break;
  }
  return result;
}

function parseSampleUins(raw: string, maxCount: number): number[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const uins = parsed.filter((value): value is number => typeof value === 'number');
    return normalizeSampleUins(uins, maxCount);
  } catch {
    return [];
  }
}

function addSampleUin(current: readonly number[], uin: number, maxCount: number): number[] {
  return normalizeSampleUins([uin, ...current], maxCount);
}

function removeSampleUin(
  current: readonly number[],
  uin: number,
  maxCount: number,
  fallbackKnown?: ReadonlySet<number>,
): number[] {
  const remaining = current.filter((candidate) => candidate !== uin);
  if (fallbackKnown) {
    for (const candidate of fallbackKnown) {
      if (candidate !== uin) remaining.push(candidate);
    }
  }
  return normalizeSampleUins(remaining, maxCount);
}

function snapshotSampleUins(
  incoming: MessageReaction,
  existing: StoredReaction | undefined,
  selfUin: number | undefined,
): number[] {
  if (existing && existing.count === incoming.count && existing.isAdded === incoming.isAdded) {
    const base =
      incoming.isAdded && selfUin !== undefined && existing.sampleUins.length < incoming.count
        ? [...existing.sampleUins, selfUin]
        : existing.sampleUins;
    return normalizeSampleUins(base, incoming.count);
  }
  return incoming.isAdded && selfUin !== undefined ? normalizeSampleUins([selfUin], incoming.count) : [];
}

function toReaction(row: MessageReactionRow): StoredReaction {
  return {
    code: row.code,
    type: row.type,
    count: row.count,
    isAdded: row.is_added === 1,
    sampleUins: parseSampleUins(row.sample_uins, row.count),
    position: row.position,
  };
}

function toPublicReactions(rows: readonly StoredReaction[]): MessageReaction[] {
  return rows.map(({ code, type, count, isAdded, sampleUins }) => ({ code, type, count, isAdded, sampleUins }));
}

/**
 * Single canonical state coordinator for group message reactions. Reconciles four asynchronous sources of truth:
 * - S1: full per-message snapshots from `getHistory` (`BotIncomingMessage.reactions`)
 * - S2: real-time per-user deltas from `onGroupMessageReaction`
 * - S3: exact per-reaction user lists from `getGroupMessageReactionUsers`
 * - S4: local optimistic toggles via `setGroupMessageReaction`
 * against S5 (SQLite `cecilia_message_reactions`).
 */
export class ReactionCoordinator {
  private readonly ctx: ChatContext;
  private readonly kysely: KyselyService;
  private readonly client: ChatClient;
  private readonly contacts: ContactService;

  /** Monotonic counter incremented on every live push (S2) or local toggle (S4) to detect async RPC races. */
  private rev = 0;
  /** Per-message serialization queue for SQLite reads and writes (never held across network calls). */
  private readonly messageQueues = new Map<string, Promise<void>>();
  /** Per-reaction serialization queue for local `setGroupMessageReaction` RPCs. */
  private readonly selfOpQueues = new Map<string, Promise<void>>();
  /** Count of in-flight local self mutations per `(group, seq, code, type)` to suppress stale self S2 echoes. */
  private readonly pendingSelfOps = new Map<string, number>();
  /** Latest revision written by a local self op, per `(group, seq, code, type)`. */
  private readonly selfOpRev = new Map<string, number>();
  /** Latest revision touched by any S2 push or S4 toggle, per `(group, seq)`. */
  private readonly messageTouchRev = new Map<string, number>();
  /** Latest revision touched by any S2 push or S4 toggle, per `(group, seq, code, type)`. */
  private readonly reactionTouchRev = new Map<string, number>();
  /** Latest revision written by an authoritative S3 user-list fetch, per `(group, seq, code, type)`. */
  private readonly authoritativeRev = new Map<string, number>();
  /** LRU cache of exact reactor UIN sets observed via S3, keyed by `(group, seq, code, type)`. */
  private readonly knownUsers = new Map<string, Set<number>>();
  /** Short-TTL deduplication map for identical server push events. */
  private readonly recentPushes = new Map<string, number>();
  /** Prevents duplicate background S3 reconciliations for the same `(group, seq, code, type)`. */
  private readonly activeReconciles = new Set<string>();

  constructor(ctx: ChatContext, kysely: KyselyService, client: ChatClient, contacts: ContactService) {
    this.ctx = ctx;
    this.kysely = kysely;
    this.client = client;
    this.contacts = contacts;
  }

  private get db() {
    return this.kysely.db;
  }

  /** Captures the current revision before starting an async `getHistory` request. */
  beginSnapshot(): number {
    return this.rev;
  }

  /** Loads persisted reactions for a batch of messages in one query and returns hydrated copies. */
  async hydrate(peer: Peer, messages: ChatMessage[]): Promise<ChatMessage[]> {
    if (peer.scene !== 'group' || messages.length === 0) return messages;
    const seqs = messages.flatMap((message) =>
      message.seq !== null && message.status !== 'recalled' ? [message.seq] : [],
    );
    if (seqs.length === 0) return messages;
    const rows = await this.db
      .selectFrom('cecilia_message_reactions')
      .selectAll()
      .where('group_uin', '=', peer.uin)
      .where('seq', 'in', seqs)
      .orderBy('position', 'asc')
      .execute();
    if (rows.length === 0) return messages;
    const bySeq = new Map<number, MessageReaction[]>();
    for (const row of rows) {
      const list = bySeq.get(row.seq) ?? [];
      list.push({
        code: row.code,
        type: row.type,
        count: row.count,
        isAdded: row.is_added === 1,
        sampleUins: parseSampleUins(row.sample_uins, row.count),
      });
      bySeq.set(row.seq, list);
    }
    return messages.map((message) => {
      if (message.seq === null) return message;
      const reactions = bySeq.get(message.seq);
      return reactions ? { ...message, reactions } : message;
    });
  }

  /**
   * Reconciles a full per-message snapshot from S1 (`getHistory`). Only replaces items that were not touched by a
   * concurrent S2/S4 event while the history fetch was in flight; any collided `(code, type)` is queued for exact
   * S3 reconciliation.
   */
  async applySnapshot(
    group: number,
    seq: number,
    incoming: readonly MessageReaction[],
    startRev: number,
    announceIfChanged: boolean,
    messageTime?: number,
  ): Promise<void> {
    const collided: Array<{ code: string; type: number }> = [];
    await this.enqueueMessage(group, seq, async () => {
      const mKey = messageKey(group, seq);
      const current = await this.readMessage(group, seq);
      if (
        incoming.length === 0 &&
        current.length > 0 &&
        messageTime !== undefined &&
        Math.floor(Date.now() / 1000) - messageTime > snapshotEmptyPreserveAgeSec
      ) {
        return;
      }
      const currentByKey = new Map(current.map((item) => [reactionKey(item.code, item.type), item]));
      const selfUin = this.client.self?.uin;
      const touched = this.messageTouchRev.get(mKey) ?? 0;

      if (touched <= startRev) {
        const next: StoredReaction[] = incoming.map((item, index) => {
          const existing = currentByKey.get(reactionKey(item.code, item.type));
          return {
            ...item,
            sampleUins: snapshotSampleUins(item, existing, selfUin),
            position: index,
          };
        });
        if (sameReactions(current, next)) return;
        await this.replaceMessage(group, seq, next);
        this.dropKnownUsersForMessage(group, seq);
        if (announceIfChanged) {
          this.emitReactions(group, seq, toPublicReactions(next), 'all');
        }
        return;
      }

      // Rare in-flight race: preserve items touched after `startRev` and schedule exact S3 reconciliation for them.
      const next: StoredReaction[] = [];
      const seen = new Set<string>();
      for (const item of incoming) {
        const key = reactionKey(item.code, item.type);
        seen.add(key);
        const rKey = itemKey(group, seq, item.code, item.type);
        const kept = currentByKey.get(key);
        if ((this.reactionTouchRev.get(rKey) ?? 0) > startRev) {
          collided.push({ code: item.code, type: item.type });
          if (kept) next.push({ ...kept, position: next.length });
        } else {
          next.push({
            ...item,
            sampleUins: snapshotSampleUins(item, kept, selfUin),
            position: next.length,
          });
          this.knownUsers.delete(rKey);
        }
      }
      for (const kept of current) {
        const key = reactionKey(kept.code, kept.type);
        if (seen.has(key)) continue;
        const rKey = itemKey(group, seq, kept.code, kept.type);
        if ((this.reactionTouchRev.get(rKey) ?? 0) > startRev) {
          collided.push({ code: kept.code, type: kept.type });
          next.push({ ...kept, position: next.length });
        }
      }
      if (!sameReactions(current, next)) {
        await this.replaceMessage(group, seq, next);
        if (announceIfChanged) {
          this.emitReactions(group, seq, toPublicReactions(next), 'all');
        }
      }
    });

    for (const item of collided) {
      this.scheduleReconcile(group, seq, item.code, item.type);
    }
  }

  /** Applies a real-time server push delta (S2) onto an existing stored group message. */
  async applyPushEvent(event: GroupReactionEvent): Promise<void> {
    if (!event.code) return;
    let shouldReconcile = false;
    await this.enqueueMessage(event.group, event.seq, async () => {
      if (!(await this.hasActiveGroupMessage(event.group, event.seq))) return;

      const selfUin = this.client.self?.uin;
      const isSelf = selfUin !== undefined && event.userUin === selfUin;
      const rKey = itemKey(event.group, event.seq, event.code, event.type);

      // Suppress stale self echoes while our own local mutation is still in flight for this exact reaction.
      if (isSelf && (this.pendingSelfOps.get(rKey) ?? 0) > 0) return;

      if (this.isDuplicatePush(event)) return;

      const rev = this.touch(event.group, event.seq, event.code, event.type);
      const current = await this.readMessage(event.group, event.seq);
      const index = current.findIndex((item) => item.code === event.code && item.type === event.type);
      const existing = index >= 0 ? current[index] : undefined;

      const known = this.knownUsers.get(rKey);

      if (isSelf) {
        // Idempotent transition on `isAdded`: an echoed self push matching our current state never double-counts.
        const wasAdded = existing?.isAdded ?? false;
        if (wasAdded === event.isAdd) return;
        this.updateKnownUser(rKey, event.userUin, event.isAdd);
        const next = this.applySelfDelta(current, index, event.code, event.type, event.isAdd, event.userUin, known);
        await this.persistSingle(event.group, event.seq, event.code, event.type, next);
        this.emitReactions(event.group, event.seq, toPublicReactions(next), { code: event.code, type: event.type });
        return;
      }

      if (known) {
        const had = known.has(event.userUin);
        if (had === event.isAdd) return;
        if (event.isAdd) known.add(event.userUin);
        else known.delete(event.userUin);
        const exactCount = known.size;
        const exactIsAdded = selfUin !== undefined ? known.has(selfUin) : (existing?.isAdded ?? false);
        const nextSample = event.isAdd
          ? addSampleUin(existing?.sampleUins ?? [], event.userUin, exactCount)
          : removeSampleUin(existing?.sampleUins ?? [], event.userUin, exactCount, known);
        const next = this.applyExact(current, index, event.code, event.type, exactCount, exactIsAdded, nextSample);
        await this.persistSingle(event.group, event.seq, event.code, event.type, next);
        this.emitReactions(event.group, event.seq, toPublicReactions(next), { code: event.code, type: event.type });
        return;
      }

      if (event.isAdd) {
        const nextCount = (existing?.count ?? 0) + 1;
        const nextSample = addSampleUin(existing?.sampleUins ?? [], event.userUin, nextCount);
        const next = this.applyExact(
          current,
          index,
          event.code,
          event.type,
          nextCount,
          existing?.isAdded ?? false,
          nextSample,
        );
        await this.persistSingle(event.group, event.seq, event.code, event.type, next);
        this.emitReactions(event.group, event.seq, toPublicReactions(next), { code: event.code, type: event.type });
        return;
      }

      if (!existing) {
        // Baseline was already missing; still invalidate any cached user list for this reaction.
        this.emitReactions(event.group, event.seq, toPublicReactions(current), { code: event.code, type: event.type });
        return;
      }

      // Invariant: another user removing their reaction can never drop `count` below 1 while self is still added.
      const minCount = existing.isAdded ? 1 : 0;
      if (existing.count <= minCount) {
        shouldReconcile = true;
        this.reactionTouchRev.set(rKey, rev);
        this.emitReactions(event.group, event.seq, toPublicReactions(current), { code: event.code, type: event.type });
        return;
      }
      const nextCount = existing.count - 1;
      const nextSample = removeSampleUin(existing.sampleUins, event.userUin, nextCount);
      const next = this.applyExact(current, index, event.code, event.type, nextCount, existing.isAdded, nextSample);
      await this.persistSingle(event.group, event.seq, event.code, event.type, next);
      this.emitReactions(event.group, event.seq, toPublicReactions(next), { code: event.code, type: event.type });
    });

    if (shouldReconcile) {
      this.scheduleReconcile(event.group, event.seq, event.code, event.type);
    }
  }

  /**
   * Optimistically toggles this account's reaction (S4), serializes per `(group, seq, code, type)`, and rolls back
   * cleanly if the server rejects the request.
   */
  toggleReaction(group: number, seq: number, code: string, type: number, isAdd: boolean): Promise<void> {
    const selfUin = this.client.self?.uin;
    if (selfUin === undefined) throw new AppError('precondition_failed', '尚未登录');
    const rKey = itemKey(group, seq, code, type);
    this.pendingSelfOps.set(rKey, (this.pendingSelfOps.get(rKey) ?? 0) + 1);

    return this.enqueueSelfOp(rKey, async () => {
      let opRev = 0;
      let appliedOptimistic = false;
      try {
        await this.enqueueMessage(group, seq, async () => {
          if (!(await this.hasActiveGroupMessage(group, seq))) {
            throw new AppError('not_found', '消息不存在或已撤回');
          }
          opRev = this.touch(group, seq, code, type);
          this.selfOpRev.set(rKey, opRev);
          const current = await this.readMessage(group, seq);
          const index = current.findIndex((item) => item.code === code && item.type === type);
          const wasAdded = index >= 0 ? (current[index]?.isAdded ?? false) : false;
          if (wasAdded !== isAdd) {
            appliedOptimistic = true;
            this.updateKnownUser(rKey, selfUin, isAdd);
            const next = this.applySelfDelta(current, index, code, type, isAdd, selfUin, this.knownUsers.get(rKey));
            await this.persistSingle(group, seq, code, type, next);
            this.emitReactions(group, seq, toPublicReactions(next), { code, type });
          }
        });

        await this.client.setGroupMessageReaction(group, seq, code, type, isAdd);
      } catch (error) {
        if (appliedOptimistic) {
          await this.enqueueMessage(group, seq, async () => {
            // Only roll back when neither a newer self op nor an authoritative S3 reconciliation superseded us.
            if (this.selfOpRev.get(rKey) !== opRev) return;
            if ((this.authoritativeRev.get(rKey) ?? 0) > opRev) return;
            const current = await this.readMessage(group, seq);
            const index = current.findIndex((item) => item.code === code && item.type === type);
            const isCurrentlyAdded = index >= 0 ? (current[index]?.isAdded ?? false) : false;
            if (isCurrentlyAdded !== isAdd) return;
            this.updateKnownUser(rKey, selfUin, !isAdd);
            const next = this.applySelfDelta(current, index, code, type, !isAdd, selfUin, this.knownUsers.get(rKey));
            await this.persistSingle(group, seq, code, type, next);
            this.emitReactions(group, seq, toPublicReactions(next), { code, type });
          });
        }
        throw error;
      } finally {
        const remaining = (this.pendingSelfOps.get(rKey) ?? 1) - 1;
        if (remaining <= 0) this.pendingSelfOps.delete(rKey);
        else this.pendingSelfOps.set(rKey, remaining);
      }
    });
  }

  /**
   * Fetches the authoritative list of users for `(group, seq, code, type)` (S3), reconciles the exact `count` and
   * `isAdded` back into SQLite when no newer live event intervened, and enriches names from `ContactService`.
   *
   * Read-only hover lookups (`allowEmptyDelete = false`) preserve locally persisted reactions when the server returns
   * an empty user list, since Tencent expires reaction detail lists on older messages without returning an error.
   */
  async getReactionUsers(
    group: number,
    seq: number,
    code: string,
    type: number,
    options?: { allowEmptyDelete?: boolean },
  ): Promise<ReactionUser[]> {
    const startRev = this.rev;
    const rawUsers = await this.client.getGroupMessageReactionUsers(group, seq, code, type);
    const rKey = itemKey(group, seq, code, type);

    await this.enqueueMessage(group, seq, async () => {
      if ((this.reactionTouchRev.get(rKey) ?? 0) > startRev) return;
      if ((this.pendingSelfOps.get(rKey) ?? 0) > 0) return;
      if (!(await this.hasActiveGroupMessage(group, seq))) return;

      const current = await this.readMessage(group, seq);
      const index = current.findIndex((item) => item.code === code && item.type === type);
      const existing = index >= 0 ? current[index] : undefined;
      const exactCount = rawUsers.length;

      if (exactCount === 0 && existing && existing.count > 0 && !options?.allowEmptyDelete) {
        return;
      }

      const rawUins = rawUsers.map((user) => user.uin);
      const rawSet = new Set(rawUins);
      this.setKnownUsers(rKey, rawSet);
      this.authoritativeRev.set(rKey, this.rev);

      const selfUin = this.client.self?.uin;
      const exactIsAdded =
        selfUin !== undefined ? rawUsers.some((user) => user.uin === selfUin) : (existing?.isAdded ?? false);
      // Preserve previously shown sample order for users still present so hovering does not shuffle avatars.
      const keptExisting = (existing?.sampleUins ?? []).filter((uin) => rawSet.has(uin));
      const exactSample = normalizeSampleUins([...keptExisting, ...rawUins], exactCount);

      if (
        (exactCount === 0 && !existing) ||
        (existing &&
          existing.count === exactCount &&
          existing.isAdded === exactIsAdded &&
          sameSampleUins(existing.sampleUins, exactSample))
      ) {
        return;
      }
      const next = this.applyExact(current, index, code, type, exactCount, exactIsAdded, exactSample);
      await this.persistSingle(group, seq, code, type, next);
      // Do NOT invalidate `reactionUsers` here: S3 just produced the fresh list.
      this.emitReactions(group, seq, toPublicReactions(next), undefined);
    });

    const enriched: ReactionUser[] = [];
    for (const user of rawUsers) {
      const liveName = await this.contacts.memberName(group, user.uin);
      enriched.push({
        uin: user.uin,
        nickname: liveName || user.nickname || String(user.uin),
      });
    }
    return enriched;
  }

  /** Drops cached S3 user-list snapshots for the given groups (e.g. after bulk history re-import). */
  invalidateKnownUsersForGroups(groupUins: Iterable<number>): void {
    const prefixes = Array.from(new Set(groupUins), (group) => `${group}:`);
    if (prefixes.length === 0) return;
    for (const key of this.knownUsers.keys()) {
      if (prefixes.some((prefix) => key.startsWith(prefix))) {
        this.knownUsers.delete(key);
      }
    }
  }

  /** Drops all persisted and cached reactions for one recalled message. */
  async clearMessage(group: number, seq: number): Promise<void> {
    await this.enqueueMessage(group, seq, async () => {
      await this.db
        .deleteFrom('cecilia_message_reactions')
        .where('group_uin', '=', group)
        .where('seq', '=', seq)
        .execute();
      this.dropKnownUsersForMessage(group, seq);
      this.messageTouchRev.delete(messageKey(group, seq));
    });
  }

  private scheduleReconcile(group: number, seq: number, code: string, type: number) {
    const rKey = itemKey(group, seq, code, type);
    if (this.activeReconciles.has(rKey)) return;
    this.activeReconciles.add(rKey);
    void this.getReactionUsers(group, seq, code, type, { allowEmptyDelete: true })
      .catch((error: unknown) => {
        this.ctx.logger.warn(`Cannot reconcile reaction ${type}:${code} on ${group}#${seq}`, error);
      })
      .finally(() => {
        this.activeReconciles.delete(rKey);
      });
  }

  private touch(group: number, seq: number, code: string, type: number): number {
    this.rev += 1;
    this.messageTouchRev.set(messageKey(group, seq), this.rev);
    this.reactionTouchRev.set(itemKey(group, seq, code, type), this.rev);
    return this.rev;
  }

  private isDuplicatePush(event: GroupReactionEvent): boolean {
    const now = Date.now();
    if (this.recentPushes.size > 256) {
      for (const [key, at] of this.recentPushes) {
        if (now - at > pushDedupeWindowMs) this.recentPushes.delete(key);
      }
    }
    const key = `${event.group}:${event.seq}:${event.type}:${event.code}:${event.userUin}:${event.isAdd ? 1 : 0}`;
    const previous = this.recentPushes.get(key);
    this.recentPushes.set(key, now);
    return previous !== undefined && now - previous < pushDedupeWindowMs;
  }

  private setKnownUsers(rKey: string, users: Set<number>) {
    this.knownUsers.delete(rKey);
    this.knownUsers.set(rKey, users);
    if (this.knownUsers.size > maxKnownUserSets) {
      const oldest = this.knownUsers.keys().next().value;
      if (oldest !== undefined) this.knownUsers.delete(oldest);
    }
  }

  private updateKnownUser(rKey: string, uin: number, isAdd: boolean) {
    const set = this.knownUsers.get(rKey);
    if (!set) return;
    if (isAdd) set.add(uin);
    else set.delete(uin);
  }

  private dropKnownUsersForMessage(group: number, seq: number) {
    const prefix = `${group}:${seq}:`;
    for (const key of this.knownUsers.keys()) {
      if (key.startsWith(prefix)) this.knownUsers.delete(key);
    }
  }

  private applySelfDelta(
    current: readonly StoredReaction[],
    index: number,
    code: string,
    type: number,
    isAdd: boolean,
    selfUin: number,
    fallbackKnown?: ReadonlySet<number>,
  ): StoredReaction[] {
    const existing = index >= 0 ? current[index] : undefined;
    const nextCount = isAdd ? (existing?.count ?? 0) + 1 : Math.max(0, (existing?.count ?? 0) - 1);
    const nextSample = isAdd
      ? addSampleUin(existing?.sampleUins ?? [], selfUin, nextCount)
      : removeSampleUin(existing?.sampleUins ?? [], selfUin, nextCount, fallbackKnown);
    return this.applyExact(current, index, code, type, nextCount, isAdd, nextSample);
  }

  private applyExact(
    current: readonly StoredReaction[],
    index: number,
    code: string,
    type: number,
    count: number,
    isAdded: boolean,
    sampleUins: number[],
  ): StoredReaction[] {
    if (count <= 0) {
      return index >= 0 ? current.filter((_, at) => at !== index) : [...current];
    }
    const normalized = normalizeSampleUins(sampleUins, count);
    if (index >= 0) {
      const existing = current[index];
      if (!existing) return [...current];
      return current.with(index, { ...existing, count, isAdded, sampleUins: normalized });
    }
    const maxPos = current.reduce((max, item) => Math.max(max, item.position), -1);
    return [...current, { code, type, count, isAdded, sampleUins: normalized, position: maxPos + 1 }];
  }

  private async hasActiveGroupMessage(group: number, seq: number): Promise<boolean> {
    const row = await this.db
      .selectFrom('cecilia_messages')
      .select('status')
      .where('scene', '=', 'group')
      .where('peer_uin', '=', group)
      .where('seq', '=', seq)
      .executeTakeFirst();
    return row !== undefined && row.status !== 'recalled';
  }

  private async readMessage(group: number, seq: number): Promise<StoredReaction[]> {
    const rows = await this.db
      .selectFrom('cecilia_message_reactions')
      .selectAll()
      .where('group_uin', '=', group)
      .where('seq', '=', seq)
      .orderBy('position', 'asc')
      .execute();
    return rows.map(toReaction);
  }

  private async replaceMessage(group: number, seq: number, next: readonly StoredReaction[]): Promise<void> {
    await this.db
      .deleteFrom('cecilia_message_reactions')
      .where('group_uin', '=', group)
      .where('seq', '=', seq)
      .execute();
    if (next.length === 0) return;
    await this.db
      .insertInto('cecilia_message_reactions')
      .values(
        next.map((item, index) => ({
          group_uin: group,
          seq,
          code: item.code,
          type: item.type,
          count: item.count,
          is_added: item.isAdded ? 1 : 0,
          position: index,
          sample_uins: JSON.stringify(item.sampleUins),
        })),
      )
      .execute();
  }

  private async persistSingle(
    group: number,
    seq: number,
    code: string,
    type: number,
    next: readonly StoredReaction[],
  ): Promise<void> {
    const item = next.find((candidate) => candidate.code === code && candidate.type === type);
    if (!item || item.count <= 0) {
      await this.db
        .deleteFrom('cecilia_message_reactions')
        .where('group_uin', '=', group)
        .where('seq', '=', seq)
        .where('code', '=', code)
        .where('type', '=', type)
        .execute();
      return;
    }
    await this.db
      .insertInto('cecilia_message_reactions')
      .values({
        group_uin: group,
        seq,
        code: item.code,
        type: item.type,
        count: item.count,
        is_added: item.isAdded ? 1 : 0,
        position: item.position,
        sample_uins: JSON.stringify(item.sampleUins),
      })
      .onConflict((conflict) =>
        conflict.columns(['group_uin', 'seq', 'code', 'type']).doUpdateSet({
          count: item.count,
          is_added: item.isAdded ? 1 : 0,
          sample_uins: JSON.stringify(item.sampleUins),
        }),
      )
      .execute();
  }

  private emitReactions(
    group: number,
    seq: number,
    reactions: MessageReaction[],
    invalidateUsers: 'all' | { code: string; type: number } | undefined,
  ) {
    this.ctx.emit('store/reactions', {
      peer: { scene: 'group', uin: group },
      seq,
      reactions,
      ...(invalidateUsers !== undefined ? { invalidateUsers } : {}),
    });
  }

  private enqueueMessage<T>(group: number, seq: number, task: () => Promise<T>): Promise<T> {
    return this.enqueueIn(this.messageQueues, messageKey(group, seq), task);
  }

  private enqueueSelfOp<T>(rKey: string, task: () => Promise<T>): Promise<T> {
    return this.enqueueIn(this.selfOpQueues, rKey, task);
  }

  private enqueueIn<T>(queues: Map<string, Promise<void>>, key: string, task: () => Promise<T>): Promise<T> {
    const previous = queues.get(key) ?? Promise.resolve();
    const next = previous.then(task);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    queues.set(key, tail);
    void tail.finally(() => {
      if (queues.get(key) === tail) queues.delete(key);
    });
    return next;
  }
}
