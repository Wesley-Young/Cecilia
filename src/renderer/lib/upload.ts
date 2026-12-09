import { type StartUploadRequest, shellClient, type UploadPhase } from '@/lib/rpc';

/** Sliding window length used to average recent byte throughput, in ms. */
const speedWindowMs = 3_000;
/** Minimum elapsed duration required before reporting a transfer speed estimate, in ms. */
const minSampleSpanMs = 50;
/** EWMA weight given to each new sliding-window throughput measurement. */
const ewmaAlpha = 0.7;

export interface UploadProgress {
  phase: UploadPhase;
  uploaded: number;
  total: number;
  /** Smoothed transfer speed in bytes/sec for the active phase, or undefined before enough samples arrive. */
  bytesPerSecond: number | undefined;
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

/**
 * Starts uploading a dialog-picked file through the main process and streams throttled byte progress with live
 * transfer speed estimates until the upload finishes or fails.
 */
export function uploadPickedFile(
  request: StartUploadRequest,
  onProgress?: (progress: UploadProgress) => void,
): Promise<{ fileId: string }> {
  const estimator = new TransferSpeedEstimator();
  return new Promise<{ fileId: string }>((resolve, reject) => {
    let settled = false;
    let subscription: { unsubscribe: () => void } | undefined;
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
        subscription?.unsubscribe();
        reject(state.error);
      },
      onError(error) {
        if (settled) return;
        settled = true;
        subscription?.unsubscribe();
        reject(error);
      },
      onComplete() {
        if (settled) return;
        settled = true;
        reject(new Error('文件上传中断'));
      },
    });
  });
}
