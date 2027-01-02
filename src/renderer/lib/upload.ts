import type { ChatMessage } from '@acidify/cecilia-core/model/message';
import { type Peer, peerKey } from '@acidify/cecilia-core/model/peer';
import type { ImageFormat } from '@acidify/cecilia-core/model/segment';
import { useCallback, useSyncExternalStore } from 'react';

import { coreClient, type StartUploadRequest, shellClient, type UploadPhase } from '@/lib/rpc';

/** Size of each chunk streamed from a dropped `File` to the account backend. */
const droppedChunkSize = 512 * 1024;
/** Minimum interval between staging progress updates emitted while reading a dropped file, in ms. */
const stagingProgressIntervalMs = 80;
/** Sliding window length used to average recent byte throughput, in ms. */
const speedWindowMs = 3_000;
/** Minimum elapsed duration required before reporting a transfer speed estimate, in ms. */
const minSampleSpanMs = 50;
/** EWMA weight given to each new sliding-window throughput measurement. */
const ewmaAlpha = 0.7;

export type UploadScope = 'chat' | 'group-files';

export interface UploadProgress {
  phase: UploadPhase;
  uploaded: number;
  total: number;
  /** Smoothed transfer speed in bytes/sec for the active phase, or undefined before enough samples arrive. */
  bytesPerSecond: number | undefined;
}

/** Live state of an in-flight file upload batch, persisted across conversation switches and dialog unmounts. */
export interface ActiveUpload {
  fileName: string;
  folderId?: string;
  folderName?: string;
  index: number;
  total: number;
  progress: UploadProgress;
}

interface SpeedSample {
  time: number;
  bytes: number;
}

/**
 * Estimates per-phase upload throughput using a short sliding window plus light EWMA smoothing.
 * Resets cleanly on phase transitions (`staging` -> `uploading`) and avoids fabricating speed on
 * single-shot instant uploads (`uploaded === total` on the first callback).
 */
class TransferSpeedEstimator {
  private phase: UploadPhase | undefined;
  private phaseStartMs = 0;
  private samples: SpeedSample[] = [];
  private smoothed: number | undefined;

  update(phase: UploadPhase, uploaded: number, total: number, now = performance.now()): number | undefined {
    if (this.phase !== phase || uploaded <= 0) {
      this.phase = phase;
      this.phaseStartMs = now;
      this.samples = [];
      this.smoothed = undefined;
      return undefined;
    }

    const last = this.samples.at(-1);
    if (!last) {
      this.samples.push({ time: now, bytes: uploaded });
      // Do not fabricate a speed when the entire file finishes in one callback (e.g. instant upload or <1 block).
      if (total > 0 && uploaded >= total) return undefined;
      const elapsedMs = now - this.phaseStartMs;
      if (elapsedMs >= minSampleSpanMs) {
        this.smoothed = uploaded / (elapsedMs / 1000);
      }
      return this.smoothed;
    }

    if (uploaded <= last.bytes) return this.smoothed;

    this.samples.push({ time: now, bytes: uploaded });
    const cutoff = now - speedWindowMs;
    while (this.samples.length > 2 && (this.samples[1]?.time ?? now) <= cutoff) {
      this.samples.shift();
    }

    const oldest = this.samples[0];
    if (!oldest) return this.smoothed;
    const spanMs = now - oldest.time;
    const deltaBytes = uploaded - oldest.bytes;
    if (spanMs >= minSampleSpanMs && deltaBytes > 0) {
      const windowRate = deltaBytes / (spanMs / 1000);
      // On the second sample of the `uploading` phase, discard any initial hash-scan latency baked into sample #1.
      if (this.samples.length === 2 && phase === 'uploading') {
        this.smoothed = windowRate;
      } else {
        this.smoothed =
          this.smoothed === undefined ? windowRate : this.smoothed * (1 - ewmaAlpha) + windowRate * ewmaAlpha;
      }
    }
    return this.smoothed;
  }
}

function abortError() {
  return new DOMException('Aborted', 'AbortError');
}

/**
 * Starts uploading a dialog-picked file through the main process and streams throttled byte progress with live
 * transfer speed estimates until the upload finishes, fails, or aborts.
 */
export function uploadPickedFile(
  request: StartUploadRequest,
  onProgress?: (progress: UploadProgress) => void,
  signal?: AbortSignal,
): Promise<{ fileId: string }> {
  const estimator = new TransferSpeedEstimator();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    let settled = false;
    let subscription: { unsubscribe: () => void } | undefined;
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      subscription?.unsubscribe();
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    subscription = shellClient.uploads.start.subscribe(request, {
      onData(event) {
        if (settled) return;
        if (event.type === 'progress') {
          const bytesPerSecond = estimator.update(event.phase, event.uploaded, event.total);
          onProgress?.({
            phase: event.phase,
            uploaded: event.uploaded,
            total: event.total,
            bytesPerSecond,
          });
          return;
        }
        settled = true;
        cleanup();
        subscription?.unsubscribe();
        if (event.type === 'error') {
          reject(new Error(event.message));
          return;
        }
        resolve({ fileId: event.fileId });
      },
      onConnectionStateChange(state) {
        if (settled || !state.error) return;
        settled = true;
        cleanup();
        subscription?.unsubscribe();
        reject(state.error);
      },
      onError(error) {
        if (settled) return;
        settled = true;
        cleanup();
        subscription?.unsubscribe();
        reject(error);
      },
      onComplete() {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('文件上传中断'));
      },
    });
  });
}

export interface DroppedUploadRequest {
  peer: Peer;
  file: File;
  folderId?: string;
}

/**
 * Streams a drag-and-dropped `File` from the sandboxed renderer to the account backend via `coreClient`'s chunked
 * upload procedures, reporting both staging and protocol upload progress with live transfer speed estimates.
 */
export async function uploadDroppedFile(
  request: DroppedUploadRequest,
  onProgress?: (progress: UploadProgress) => void,
  signal?: AbortSignal,
): Promise<{ fileId: string }> {
  const { peer, file, folderId } = request;
  const size = file.size;
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new Error('不能发送空文件');
  }
  if (signal?.aborted) throw abortError();

  const estimator = new TransferSpeedEstimator();
  let uploadId: string | undefined;
  let finishing = false;

  try {
    const started = await coreClient.media.beginFileUpload.mutate({
      peer,
      fileName: file.name,
      size,
      ...(folderId ? { folderId } : {}),
    });
    uploadId = started.uploadId;
    if (signal?.aborted) throw abortError();

    onProgress?.({ phase: 'staging', uploaded: 0, total: size, bytesPerSecond: undefined });

    let sent = 0;
    let lastStagingEmit = 0;
    while (sent < size) {
      if (signal?.aborted) throw abortError();
      const end = Math.min(size, sent + droppedChunkSize);
      let buffer: ArrayBuffer;
      try {
        buffer = await file.slice(sent, end).arrayBuffer();
      } catch {
        throw new Error('无法读取文件，可能已被移动或修改');
      }
      if (signal?.aborted) throw abortError();
      const chunk = new Uint8Array(buffer);
      if (chunk.byteLength === 0) {
        throw new Error('文件在上传过程中发生变化，请重试');
      }
      await coreClient.media.appendFileChunk.mutate({ uploadId, chunk });
      sent += chunk.byteLength;
      const now = performance.now();
      if (sent >= size || lastStagingEmit === 0 || now - lastStagingEmit >= stagingProgressIntervalMs) {
        lastStagingEmit = now;
        const bytesPerSecond = estimator.update('staging', sent, size, now);
        onProgress?.({ phase: 'staging', uploaded: sent, total: size, bytesPerSecond });
      }
    }

    if (sent !== size) {
      throw new Error('文件在上传过程中发生变化，请重试');
    }
    if (signal?.aborted) throw abortError();

    finishing = true;
    onProgress?.({ phase: 'uploading', uploaded: 0, total: size, bytesPerSecond: undefined });
    const activeUploadId = uploadId;

    return await new Promise<{ fileId: string }>((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError());
        return;
      }
      let settled = false;
      let resolvedFileId: string | undefined;
      let subscription: { unsubscribe: () => void } | undefined;
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        subscription?.unsubscribe();
        reject(abortError());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      subscription = coreClient.media.finishFileUpload.subscribe(
        { uploadId: activeUploadId },
        {
          onData(event) {
            if (settled) return;
            if (event.type === 'progress') {
              const bytesPerSecond = estimator.update('uploading', event.uploaded, event.total);
              onProgress?.({
                phase: 'uploading',
                uploaded: event.uploaded,
                total: event.total,
                bytesPerSecond,
              });
              return;
            }
            resolvedFileId = event.fileId;
            settled = true;
            cleanup();
            subscription?.unsubscribe();
            resolve({ fileId: event.fileId });
          },
          onError(error) {
            if (settled) return;
            settled = true;
            cleanup();
            subscription?.unsubscribe();
            reject(error);
          },
          onComplete() {
            if (settled) return;
            settled = true;
            cleanup();
            if (resolvedFileId) resolve({ fileId: resolvedFileId });
            else reject(new Error('文件上传中断'));
          },
        },
      );
    });
  } catch (error) {
    if (uploadId && !finishing) {
      void coreClient.media.abortFileUpload.mutate({ uploadId }).catch(() => undefined);
    }
    throw error;
  }
}

/**
 * Marker error raised when video delivery fails after an optimistic failed message bubble has already been created in
 * the conversation, so active-chat callers can rely on the inline retry badge instead of popping a redundant toast.
 */
export class VideoDeliveryError extends Error {
  override readonly cause: unknown;

  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : '视频发送失败');
    this.name = 'VideoDeliveryError';
    this.cause = cause;
  }
}

export interface DroppedVideoUploadRequest {
  peer: Peer;
  file: File;
  width: number;
  height: number;
  duration: number;
  thumb: Uint8Array;
  thumbFormat: ImageFormat;
}

/**
 * Streams a dropped video `File` with its pre-extracted metadata and cover thumbnail to the account backend via
 * `coreClient`'s chunked video upload procedures, reporting both staging and protocol upload progress with live speed.
 */
export async function uploadDroppedVideo(
  request: DroppedVideoUploadRequest,
  onProgress?: (progress: UploadProgress) => void,
  signal?: AbortSignal,
): Promise<ChatMessage> {
  const { peer, file, width, height, duration, thumb, thumbFormat } = request;
  const size = file.size;
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new Error('不能发送空视频');
  }
  if (signal?.aborted) throw abortError();

  const estimator = new TransferSpeedEstimator();
  let uploadId: string | undefined;
  let finishing = false;

  try {
    const started = await coreClient.media.beginVideoUpload.mutate({
      peer,
      size,
      width,
      height,
      duration,
      thumb,
      thumbFormat,
    });
    uploadId = started.uploadId;
    if (signal?.aborted) throw abortError();

    onProgress?.({ phase: 'staging', uploaded: 0, total: size, bytesPerSecond: undefined });

    let sent = 0;
    let lastStagingEmit = 0;
    while (sent < size) {
      if (signal?.aborted) throw abortError();
      const end = Math.min(size, sent + droppedChunkSize);
      let buffer: ArrayBuffer;
      try {
        buffer = await file.slice(sent, end).arrayBuffer();
      } catch {
        throw new Error('无法读取视频文件，可能已被移动或修改');
      }
      if (signal?.aborted) throw abortError();
      const chunk = new Uint8Array(buffer);
      if (chunk.byteLength === 0) {
        throw new Error('视频文件在上传过程中发生变化，请重试');
      }
      await coreClient.media.appendVideoChunk.mutate({ uploadId, chunk });
      sent += chunk.byteLength;
      const now = performance.now();
      if (sent >= size || lastStagingEmit === 0 || now - lastStagingEmit >= stagingProgressIntervalMs) {
        lastStagingEmit = now;
        const bytesPerSecond = estimator.update('staging', sent, size, now);
        onProgress?.({ phase: 'staging', uploaded: sent, total: size, bytesPerSecond });
      }
    }

    if (sent !== size) {
      throw new Error('视频文件在上传过程中发生变化，请重试');
    }
    if (signal?.aborted) throw abortError();

    finishing = true;
    onProgress?.({ phase: 'uploading', uploaded: 0, total: size, bytesPerSecond: undefined });
    const activeUploadId = uploadId;

    return await new Promise<ChatMessage>((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError());
        return;
      }
      let settled = false;
      let resolvedMessage: ChatMessage | undefined;
      let subscription: { unsubscribe: () => void } | undefined;
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        subscription?.unsubscribe();
        reject(abortError());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      subscription = coreClient.media.finishVideoUpload.subscribe(
        { uploadId: activeUploadId },
        {
          onData(event) {
            if (settled) return;
            if (event.type === 'progress') {
              const bytesPerSecond = estimator.update('uploading', event.uploaded, event.total);
              onProgress?.({
                phase: 'uploading',
                uploaded: event.uploaded,
                total: event.total,
                bytesPerSecond,
              });
              return;
            }
            resolvedMessage = event.message;
            settled = true;
            cleanup();
            subscription?.unsubscribe();
            resolve(event.message);
          },
          onError(error) {
            if (settled) return;
            settled = true;
            cleanup();
            subscription?.unsubscribe();
            reject(new VideoDeliveryError(error));
          },
          onComplete() {
            if (settled) return;
            settled = true;
            cleanup();
            if (resolvedMessage) resolve(resolvedMessage);
            else reject(new VideoDeliveryError(new Error('视频上传中断')));
          },
        },
      );
    });
  } catch (error) {
    if (uploadId && !finishing) {
      void coreClient.media.abortVideoUpload.mutate({ uploadId }).catch(() => undefined);
    }
    throw error;
  }
}

interface ActiveUploadEntry {
  state: ActiveUpload;
  controller: AbortController;
}

const activeUploads = new Map<string, ActiveUploadEntry>();
const listeners = new Map<string, Set<() => void>>();

const uploadKey = (scope: UploadScope, peer: Peer) => `${scope}:${peerKey(peer)}`;

function notify(key: string) {
  const bucket = listeners.get(key);
  if (!bucket) return;
  for (const listener of bucket) listener();
}

function subscribeUpload(key: string, listener: () => void) {
  let bucket = listeners.get(key);
  if (!bucket) {
    bucket = new Set();
    listeners.set(key, bucket);
  }
  bucket.add(listener);
  return () => {
    bucket.delete(listener);
    if (bucket.size === 0) listeners.delete(key);
  };
}

/** Subscribes a component to the active upload batch for one conversation and scope, surviving unmounts. */
export function usePeerUpload(peer: Peer, scope: UploadScope = 'chat'): ActiveUpload | undefined {
  const key = uploadKey(scope, peer);
  return useSyncExternalStore(
    useCallback((listener) => subscribeUpload(key, listener), [key]),
    () => activeUploads.get(key)?.state,
  );
}

/** Whether an upload batch is currently running for the given conversation and scope. */
export function hasPeerUpload(peer: Peer, scope: UploadScope = 'chat'): boolean {
  return activeUploads.has(uploadKey(scope, peer));
}

/** Aborts and clears all active upload batches (called on logout, account switches, or port reconnects). */
export function clearActiveUploads() {
  if (activeUploads.size === 0) return;
  const keys = [...activeUploads.keys()];
  for (const entry of activeUploads.values()) {
    entry.controller.abort();
  }
  activeUploads.clear();
  for (const key of keys) notify(key);
}

export interface UploadBatchItem {
  name: string;
  size: number;
  upload: (onProgress: (progress: UploadProgress) => void, signal: AbortSignal) => Promise<unknown>;
  /** Called if the batch is aborted or rejected before this item starts uploading (e.g. to release picked tokens). */
  onSkip?: () => void;
}

export interface UploadBatchOptions {
  peer: Peer;
  scope: UploadScope;
  initialPhase: UploadPhase;
  folderId?: string;
  folderName?: string;
  items: readonly UploadBatchItem[];
  onFileSuccess?: (fileName: string) => void;
  onFileError?: (fileName: string, error: unknown) => void;
}

export interface UploadBatchResult {
  started: boolean;
  aborted: boolean;
  succeeded: number;
  lastSuccessName: string;
}

/**
 * Runs a sequential upload batch inside the module-level store so progress survives conversation switches and modal
 * unmounts. At most one batch runs per `(scope, peer)` key at a time.
 */
export async function startUploadBatch(options: UploadBatchOptions): Promise<UploadBatchResult> {
  const { peer, scope, initialPhase, folderId, folderName, items, onFileSuccess, onFileError } = options;
  const key = uploadKey(scope, peer);
  if (items.length === 0 || activeUploads.has(key)) {
    for (const item of items) item.onSkip?.();
    return { started: false, aborted: false, succeeded: 0, lastSuccessName: '' };
  }

  const first = items[0];
  if (!first) return { started: false, aborted: false, succeeded: 0, lastSuccessName: '' };

  const controller = new AbortController();
  const entry: ActiveUploadEntry = {
    controller,
    state: {
      fileName: first.name,
      ...(folderId !== undefined ? { folderId } : {}),
      ...(folderName !== undefined ? { folderName } : {}),
      index: 1,
      total: items.length,
      progress: { phase: initialPhase, uploaded: 0, total: first.size, bytesPerSecond: undefined },
    },
  };
  activeUploads.set(key, entry);
  notify(key);

  let succeeded = 0;
  let lastSuccessName = '';
  let nextIndex = 0;

  try {
    for (const [index, item] of items.entries()) {
      if (controller.signal.aborted) break;
      nextIndex = index + 1;
      if (index > 0 && activeUploads.get(key) === entry) {
        entry.state = {
          ...entry.state,
          fileName: item.name,
          index: index + 1,
          progress: { phase: initialPhase, uploaded: 0, total: item.size, bytesPerSecond: undefined },
        };
        notify(key);
      }
      try {
        await item.upload((progress) => {
          if (activeUploads.get(key) === entry && !controller.signal.aborted) {
            entry.state = { ...entry.state, progress };
            notify(key);
          }
        }, controller.signal);
        if (controller.signal.aborted) break;
        succeeded += 1;
        lastSuccessName = item.name;
        onFileSuccess?.(item.name);
      } catch (error) {
        if (controller.signal.aborted) break;
        onFileError?.(item.name, error);
      }
    }
    return { started: true, aborted: controller.signal.aborted, succeeded, lastSuccessName };
  } finally {
    if (controller.signal.aborted) {
      for (let index = nextIndex; index < items.length; index++) {
        items[index]?.onSkip?.();
      }
    }
    if (activeUploads.get(key) === entry) {
      activeUploads.delete(key);
      notify(key);
    }
  }
}
