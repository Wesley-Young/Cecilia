const defaultSampleCount = 50;
const pcmMinReference = 4096;
const pcmTargetPeak = 135;
const minBarHeightPercent = 18;

/**
 * Computes QQ voice waveform amplitudes (`0..255`) from signed 16-bit little-endian mono PCM.
 * Scales peak RMS to `135` (~89.8% under QQ's cubic ease-out curve `1 - (1 - v/255)^3`) to stay below QQ desktop's
 * `> 0.9` synthetic sine-jitter threshold while keeping quiet recordings from amplifying background noise.
 */
export function extractPcmWaveform(pcmS16Le: Uint8Array, sampleCount = defaultSampleCount): number[] {
  const totalSamples = Math.floor(pcmS16Le.byteLength / 2);
  if (totalSamples <= 0 || sampleCount <= 0) return [];
  const bucketCount = Math.min(sampleCount, totalSamples);
  const view = new DataView(pcmS16Le.buffer, pcmS16Le.byteOffset, totalSamples * 2);
  const rmsValues = new Float64Array(bucketCount);
  let maxRms = 0;
  for (let bucket = 0; bucket < bucketCount; bucket += 1) {
    const start = Math.floor((bucket * totalSamples) / bucketCount);
    const end = Math.max(start + 1, Math.floor(((bucket + 1) * totalSamples) / bucketCount));
    let sumSquares = 0;
    for (let i = start; i < end; i += 1) {
      const sample = view.getInt16(i * 2, true);
      sumSquares += sample * sample;
    }
    const rms = Math.sqrt(sumSquares / (end - start));
    rmsValues[bucket] = rms;
    if (rms > maxRms) maxRms = rms;
  }
  const reference = Math.max(maxRms, pcmMinReference);
  return Array.from(rmsValues, (rms) => Math.min(255, Math.max(0, Math.round((rms / reference) * pcmTargetPeak))));
}

function normalizeAmplitude(raw: number) {
  if (!Number.isFinite(raw)) return 0;
  const unsigned = raw < 0 ? raw + 256 : raw;
  return Math.min(255, Math.max(0, unsigned));
}

function hashSeed(seed: string) {
  let hash = 2_166_136_261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

function fallbackWaveformBars(barCount: number, seed: string) {
  let state = (hashSeed(seed) || 0x9e3779b9) >>> 0;
  const bars: number[] = [];
  for (let i = 0; i < barCount; i += 1) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    const noise = (state >>> 16) / 65_536;
    const envelope = 0.35 + 0.65 * Math.sin(((i + 0.5) / barCount) * Math.PI);
    const height = Math.round(24 + envelope * (22 + noise * 30));
    bars.push(Math.min(76, Math.max(22, height)));
  }
  return bars;
}

/**
 * Resamples raw QQ waveform amplitudes (`0..255`) into `barCount` visual bar height percentages (`18..100`)
 * matching QQ desktop's cubic ease-out gain curve `1 - (1 - avg / 255)^3` and neighbor smoothing pass.
 * Falls back to a stable, seed-deterministic pattern when waveform data is absent (e.g. historical rows).
 */
export function resampleWaveformBars(
  waveform: readonly number[] | undefined,
  barCount: number,
  fallbackSeed = '',
): number[] {
  const count = Math.max(1, Math.floor(barCount));
  if (!waveform || waveform.length === 0) {
    return fallbackWaveformBars(count, fallbackSeed);
  }

  const sourceLength = waveform.length;
  const eased: number[] = [];

  if (sourceLength >= count) {
    for (let bar = 0; bar < count; bar += 1) {
      const start = Math.floor((bar * sourceLength) / count);
      const end = Math.max(start + 1, Math.floor(((bar + 1) * sourceLength) / count));
      let sum = 0;
      for (let i = start; i < end; i += 1) {
        sum += normalizeAmplitude(waveform[i] ?? 0);
      }
      const avg = sum / (end - start);
      const normalized = 1 - (1 - avg / 255) ** 3;
      eased.push(normalized * 100);
    }
  } else if (sourceLength === 1) {
    const avg = normalizeAmplitude(waveform[0] ?? 0);
    const normalized = (1 - (1 - avg / 255) ** 3) * 100;
    for (let bar = 0; bar < count; bar += 1) eased.push(normalized);
  } else {
    for (let bar = 0; bar < count; bar += 1) {
      const position = (bar / (count - 1)) * (sourceLength - 1);
      const leftIndex = Math.floor(position);
      const rightIndex = Math.min(sourceLength - 1, leftIndex + 1);
      const fraction = position - leftIndex;
      const left = normalizeAmplitude(waveform[leftIndex] ?? 0);
      const right = normalizeAmplitude(waveform[rightIndex] ?? 0);
      const avg = left + (right - left) * fraction;
      const normalized = 1 - (1 - avg / 255) ** 3;
      eased.push(normalized * 100);
    }
  }

  // Neighbor smoothing pass matching QQ desktop (`prev * 0.5 > cur` / `next * 0.5 > cur`).
  for (let i = 1; i < eased.length - 1; i += 1) {
    const prev = eased[i - 1] ?? 0;
    const next = eased[i + 1] ?? 0;
    let current = eased[i] ?? 0;
    if (prev * 0.5 > current) current = (current + prev) / 2;
    if (next * 0.5 > current) current = (current + next) / 2;
    eased[i] = current;
  }

  const span = 100 - minBarHeightPercent;
  return eased.map((percent) => Math.round(minBarHeightPercent + (Math.min(100, Math.max(0, percent)) / 100) * span));
}
