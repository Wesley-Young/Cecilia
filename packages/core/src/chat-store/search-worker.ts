import type { Logger } from '@fraqjs/kernel';

import { AppError } from '#core/errors.ts';

import { Worker } from 'node:worker_threads';

/** Default wall-clock budget for a single read-only search SQL statement before terminating the worker. */
const defaultQueryTimeoutMs = 6_000;
/** Hard cap on queued search statements to prevent unbounded backlog from runaway callers. */
const maxQueuedQueries = 32;

const searchWorkerScript = `import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';

const db = new DatabaseSync(workerData.dbPath, { readOnly: true });
db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 1000; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000;');

parentPort.on('message', (req) => {
  try {
    const rows = db.prepare(req.sql).all(...req.params);
    parentPort.postMessage({ id: req.id, ok: true, rows });
  } catch (error) {
    parentPort.postMessage({
      id: req.id,
      ok: false,
      message: error instanceof Error ? error.message : String(error),
      code: error && typeof error === 'object' && 'code' in error ? error.code : undefined,
      errcode: error && typeof error === 'object' && 'errcode' in error ? error.errcode : undefined,
    });
  }
});
`;

interface WorkerResponse {
  id: number;
  ok: boolean;
  rows?: unknown[];
  message?: string;
  code?: unknown;
  errcode?: unknown;
}

interface PendingQuery {
  id: number;
  sql: string;
  params: unknown[];
  timeoutMs: number;
  signal?: AbortSignal | undefined;
  resolve: (rows: unknown[]) => void;
  reject: (error: Error) => void;
  cleanupAbort: () => void;
  timer?: ReturnType<typeof setTimeout> | undefined;
}

function createAbortError(): Error {
  const error = new Error('搜索已取消');
  error.name = 'AbortError';
  return error;
}

function createWorkerError(response: WorkerResponse): Error {
  const error = new Error(response.message || '搜索查询失败') as Error & { code?: unknown; errcode?: unknown };
  if (response.code !== undefined) error.code = response.code;
  if (response.errcode !== undefined) error.errcode = response.errcode;
  return error;
}

/**
 * Executes read-only SQLite search queries in a dedicated `worker_threads` worker against the WAL database so slow
 * FTS5 or scan queries never block the account process event loop (protocol heartbeats, live messages, and RPC).
 * When an active query times out or its `AbortSignal` fires, the worker is terminated immediately (safe for a
 * read-only WAL connection) and lazily respawned for the next request.
 */
export class SearchQueryWorker {
  private readonly dbPath: string;
  private readonly logger: Logger;
  private readonly defaultTimeoutMs: number;
  private worker: Worker | undefined;
  private active: PendingQuery | undefined;
  private readonly queue: PendingQuery[] = [];
  private readonly terminating = new Set<Promise<number>>();
  private nextId = 1;
  private disposed = false;

  constructor(dbPath: string, logger: Logger, defaultTimeoutMs = defaultQueryTimeoutMs) {
    this.dbPath = dbPath;
    this.logger = logger;
    this.defaultTimeoutMs = defaultTimeoutMs;
  }

  query<TRow>(
    sqlText: string,
    parameters: readonly unknown[],
    options?: { signal?: AbortSignal | undefined; timeoutMs?: number | undefined },
  ): Promise<TRow[]> {
    if (this.disposed) {
      return Promise.reject(createAbortError());
    }
    if (options?.signal?.aborted) {
      return Promise.reject(createAbortError());
    }
    if (this.queue.length >= maxQueuedQueries) {
      return Promise.reject(new AppError('too_many_requests', '搜索请求过多，请稍后重试'));
    }

    const id = this.nextId++;
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
    const signal = options?.signal;

    return new Promise<TRow[]>((resolve, reject) => {
      const entry: PendingQuery = {
        id,
        sql: sqlText,
        params: [...parameters],
        timeoutMs,
        signal,
        resolve: resolve as (rows: unknown[]) => void,
        reject,
        cleanupAbort: () => {},
      };

      if (signal) {
        const onAbort = () => this.cancelEntry(entry, createAbortError());
        signal.addEventListener('abort', onAbort, { once: true });
        entry.cleanupAbort = () => signal.removeEventListener('abort', onAbort);
      }

      this.queue.push(entry);
      this.drain();
    });
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(searchWorkerScript, {
      eval: true,
      workerData: { dbPath: this.dbPath },
    });
    // Don't keep the process alive solely because of an idle read-only search worker.
    worker.unref();

    worker.on('message', (response: WorkerResponse) => {
      if (this.worker !== worker) return;
      const current = this.active;
      if (!current || current.id !== response.id) return;
      this.finishActive(current);
      if (response.ok) {
        current.resolve(response.rows ?? []);
      } else {
        current.reject(createWorkerError(response));
      }
      this.drain();
    });

    worker.on('error', (error: Error) => {
      if (this.worker !== worker) return;
      this.logger.warn('Read-only search worker failed; respawning on next query', error);
      const current = this.active;
      this.killWorker(worker);
      if (current) {
        this.finishActive(current);
        current.reject(error);
      }
      this.drain();
    });

    worker.on('exit', (code) => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      const current = this.active;
      if (current) {
        this.finishActive(current);
        current.reject(new Error(`Search worker exited unexpectedly (code ${code})`));
      }
      this.drain();
    });

    this.worker = worker;
    return worker;
  }

  private drain(): void {
    if (this.disposed || this.active) return;

    while (this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next) break;
      if (next.signal?.aborted) {
        next.cleanupAbort();
        next.reject(createAbortError());
        continue;
      }

      let worker: Worker;
      try {
        worker = this.ensureWorker();
      } catch (error) {
        next.cleanupAbort();
        next.reject(error instanceof Error ? error : new Error(String(error)));
        continue;
      }

      this.active = next;
      next.timer = setTimeout(() => {
        if (this.active !== next) return;
        this.logger.warn(`Read-only search query timed out after ${next.timeoutMs}ms; terminating worker`);
        this.cancelEntry(next, new AppError('bad_request', '搜索超时，请换更具体的关键词或缩小范围'));
      }, next.timeoutMs);

      worker.postMessage({ id: next.id, sql: next.sql, params: next.params });
      return;
    }
  }

  private finishActive(entry: PendingQuery): void {
    if (this.active === entry) this.active = undefined;
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    entry.cleanupAbort();
  }

  private cancelEntry(entry: PendingQuery, reason: Error): void {
    if (this.active === entry) {
      const stuck = this.worker;
      this.finishActive(entry);
      if (stuck) this.killWorker(stuck);
      entry.reject(reason);
      this.drain();
      return;
    }

    const idx = this.queue.indexOf(entry);
    if (idx >= 0) {
      this.queue.splice(idx, 1);
      entry.cleanupAbort();
      entry.reject(reason);
    }
  }

  private killWorker(worker: Worker): void {
    if (this.worker === worker) this.worker = undefined;
    worker.removeAllListeners();
    const pending = worker
      .terminate()
      .catch(() => 0)
      .finally(() => {
        this.terminating.delete(pending);
      });
    this.terminating.add(pending);
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;

    const abortError = createAbortError();
    if (this.active) {
      const current = this.active;
      this.finishActive(current);
      current.reject(abortError);
    }
    while (this.queue.length > 0) {
      const entry = this.queue.shift();
      if (!entry) break;
      entry.cleanupAbort();
      entry.reject(abortError);
    }
    if (this.worker) {
      this.killWorker(this.worker);
    }
    if (this.terminating.size > 0) {
      await Promise.all([...this.terminating]);
    }
  }
}
