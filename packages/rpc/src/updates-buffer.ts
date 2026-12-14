import type { ChatContext } from '@acidify/cecilia-core/context';

import type { H2ResumeCursor, H2StreamFrame } from './h2-protocol.ts';
import { type ChatUpdate, subscribeChatUpdates } from './routes/updates.ts';

import { randomBytes } from 'node:crypto';

const defaultCapacity = 512;

interface SequencedUpdate {
  seq: number;
  update: ChatUpdate;
}

/**
 * Keeps a bounded ring buffer of recent `ChatUpdate` events with monotonically increasing sequence numbers and a
 * per-instance `epoch`. Remote HTTP/2 clients that experience brief network drops can resume from `(epoch, lastSeq)`
 * without losing updates or triggering a full cache reset.
 */
export class UpdatesBuffer {
  readonly epoch = randomBytes(8).toString('hex');
  private readonly capacity: number;
  private readonly ring: SequencedUpdate[] = [];
  private readonly listeners = new Set<(entry: SequencedUpdate) => void>();
  private readonly unsubscribe: () => void;
  private latestSeq = 0;
  private disposed = false;

  constructor(ctx: ChatContext, capacity = defaultCapacity) {
    this.capacity = Math.max(1, capacity);
    this.unsubscribe = subscribeChatUpdates(ctx, (update) => {
      if (this.disposed) return;
      const entry: SequencedUpdate = { seq: ++this.latestSeq, update };
      this.ring.push(entry);
      if (this.ring.length > this.capacity) {
        this.ring.shift();
      }
      for (const listener of this.listeners) listener(entry);
    });
  }

  /**
   * Streams frames starting with `ready` (fresh or seamlessly resumed) or `reset` (cursor out of window / wrong
   * epoch), followed by any missed buffered updates and then live updates until `signal` aborts or `dispose()` runs.
   */
  async *subscribe(resume: H2ResumeCursor | undefined, signal: AbortSignal | undefined): AsyncGenerator<H2StreamFrame> {
    if (this.disposed || signal?.aborted) return;

    const queue: SequencedUpdate[] = [];
    let wake: (() => void) | undefined;
    let ended = false;

    const listener = (entry: SequencedUpdate) => {
      queue.push(entry);
      wake?.();
    };
    this.listeners.add(listener);

    const onAbort = () => {
      ended = true;
      wake?.();
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      let handshake: H2StreamFrame;
      if (!resume) {
        handshake = { kind: 'ready', epoch: this.epoch, seq: this.latestSeq };
      } else if (resume.epoch === this.epoch && this.canResumeFrom(resume.lastSeq)) {
        handshake = { kind: 'ready', epoch: this.epoch, seq: resume.lastSeq };
        for (const entry of this.ring) {
          if (entry.seq > resume.lastSeq) queue.push(entry);
        }
      } else {
        handshake = { kind: 'reset', epoch: this.epoch, seq: this.latestSeq };
      }
      yield handshake;

      let lastEmitted = handshake.seq;
      while (!ended && !this.disposed && !signal?.aborted) {
        const next = queue.shift();
        if (next) {
          if (next.seq <= lastEmitted) continue;
          lastEmitted = next.seq;
          yield { kind: 'data', seq: next.seq, data: next.update };
          continue;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      }
    } finally {
      this.listeners.delete(listener);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
    this.ring.length = 0;
    this.listeners.clear();
  }

  private canResumeFrom(lastSeq: number): boolean {
    if (!Number.isSafeInteger(lastSeq) || lastSeq < 0 || lastSeq > this.latestSeq) return false;
    if (lastSeq === this.latestSeq) return true;
    const oldest = this.ring[0];
    // Replayable when the very next sequence number (`lastSeq + 1`) is still inside the ring.
    return oldest !== undefined && lastSeq >= oldest.seq - 1;
  }
}
