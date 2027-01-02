import { maxRecordSize } from '@acidify/cecilia-core/model/segment';
import {
  type VoiceCodecSampleRate,
  type VoiceDecodeFormat,
  type VoiceDecodeOptions,
  type VoiceDecodeResult,
  type VoiceEncodeOptions,
  type VoiceEncodeResult,
  voiceCodecSampleRates,
} from '@acidify/cecilia-plugin-sdk/model';
import type { Logger } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';
import { decode as decodeSilk, encode as encodeSilk, getWavFileInfo, isSilk, isWav } from 'silk-wasm';

import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const voiceUrlPrefix = '/voice';
const safeProfile = /^(mock|uin-[1-9]\d{4,10})$/;
/** Output sample rate for decoded SILK V3 audio, matching QQ's standard 24 kHz voice streams. */
const silkSampleRate = 24_000;
const fetchTimeoutMs = 20_000;
const maxRecordBytes = maxRecordSize;
/** Upper bound on raw mono `pcm_s16le` or RIFF/WAVE input accepted for SILK encoding (~120s at 48 kHz). */
const maxEncodeInputBytes = 12 * 1024 * 1024;
const defaultMaxCacheBytes = 100 * 1024 * 1024;
const pruneTargetRatio = 0.8;

export {
  type VoiceCodecSampleRate,
  type VoiceDecodeFormat,
  type VoiceDecodeOptions,
  type VoiceDecodeResult,
  type VoiceEncodeOptions,
  type VoiceEncodeResult,
  voiceCodecSampleRates,
};

export interface EncodedVoice {
  /** Base64-encoded Tencent SILK V3 voice payload. */
  silkBase64: string;
  /** Encoded duration rounded to whole seconds (`>= 1`). */
  duration: number;
  /** Extracted waveform amplitudes (`0..255` per sample), when available from the input audio. */
  waveform?: number[];
}

export interface DecodedVoice {
  /** Base64-encoded decoded RIFF/WAVE or raw mono `pcm_s16le` payload. */
  dataBase64: string;
  /** Decoded duration in seconds. */
  duration: number;
  sampleRate: VoiceCodecSampleRate;
  format: VoiceDecodeFormat;
}

function isSupportedSampleRate(value: number): value is VoiceCodecSampleRate {
  return (voiceCodecSampleRates as readonly number[]).includes(value);
}

function assertProfileId(accountId: string) {
  if (!safeProfile.test(accountId)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的账号标识' });
  }
  return accountId;
}

const waveformSampleCount = 50;
const waveformMinReference = 4096;
const waveformTargetPeak = 135;

/** Locates the raw PCM `data` chunk payload inside a standard RIFF/WAVE buffer. */
function extractWavPcmData(wav: Uint8Array): Uint8Array | undefined {
  if (wav.byteLength < 12) return undefined;
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  if (view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) return undefined;
  let offset = 12;
  while (offset + 8 <= wav.byteLength) {
    const chunkId = view.getUint32(offset, false);
    const chunkSize = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    if (chunkId === 0x64617461) {
      const dataEnd = Math.min(wav.byteLength, dataStart + chunkSize);
      return dataEnd > dataStart ? wav.subarray(dataStart, dataEnd) : undefined;
    }
    offset = dataStart + chunkSize + (chunkSize & 1);
  }
  return undefined;
}

/**
 * Computes QQ voice waveform amplitudes (`0..255`) from signed 16-bit little-endian mono PCM.
 * Scales peak RMS to `135` (~89.8% under QQ's cubic ease-out curve `1 - (1 - v/255)^3`) to stay below QQ desktop's
 * `> 0.9` synthetic sine-jitter threshold while keeping quiet recordings from amplifying background noise.
 */
function extractPcmWaveform(pcmS16Le: Uint8Array): number[] | undefined {
  const totalSamples = Math.floor(pcmS16Le.byteLength / 2);
  if (totalSamples <= 0) return undefined;
  const bucketCount = Math.min(waveformSampleCount, totalSamples);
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
  const reference = Math.max(maxRms, waveformMinReference);
  return Array.from(rmsValues, (rms) => Math.min(255, Math.max(0, Math.round((rms / reference) * waveformTargetPeak))));
}

/** Wraps signed 16-bit little-endian mono PCM samples in a standard 44-byte RIFF/WAVE header. */
function encodeWav(pcmS16Le: Uint8Array, sampleRate: number): Uint8Array {
  const dataSize = pcmS16Le.byteLength;
  const wav = new Uint8Array(44 + dataSize);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  view.setUint32(0, 0x52494646, false); // "RIFF"
  view.setUint32(4, 36 + dataSize, true);
  view.setUint32(8, 0x57415645, false); // "WAVE"
  view.setUint32(12, 0x666d7420, false); // "fmt "
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(36, 0x64617461, false); // "data"
  view.setUint32(40, dataSize, true);
  wav.set(pcmS16Le, 44);
  return wav;
}

function hashFileId(fileId: string) {
  return createHash('sha256').update(fileId).digest('hex');
}

function decodeDataUrl(url: string): Uint8Array {
  const match = /^data:[^;,]*;base64,([A-Za-z0-9+/=]*)$/.exec(url);
  if (!match) throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的语音地址' });
  return new Uint8Array(Buffer.from(match[1] ?? '', 'base64'));
}

export interface CachedVoice {
  /** URL path served by the app protocol (`/voice/<profileId>/<sha256>.wav`). */
  src: string;
}

/**
 * Per-profile local disk cache for decoded Tencent SILK V3 voice (`record`) messages under
 * `profilesDir/<accountId>/voice-cache/`. Downloads directly without going through the proxy session, decodes to
 * 24 kHz mono WAV on the client, and serves under `/voice/<profileId>/<sha256>.wav`.
 */
export class VoiceCache {
  private readonly profilesDir: string;
  private readonly logger: Logger;
  private readonly controller = new AbortController();
  private readonly inFlight = new Map<string, Promise<CachedVoice>>();
  private readonly pruning = new Map<string, Promise<void>>();
  private maxCacheBytes: number;

  constructor(profilesDir: string, logger: Logger, maxCacheBytes = defaultMaxCacheBytes) {
    this.profilesDir = profilesDir;
    this.logger = logger;
    this.maxCacheBytes = Math.max(1024 * 1024, Math.floor(maxCacheBytes));
  }

  /** Updates the per-profile voice cache byte limit and schedules pruning for `profileId` when lowered. */
  setMaxCacheBytes(bytes: number, profileId?: string | null) {
    const normalized = Math.max(1024 * 1024, Math.floor(bytes));
    const lowered = normalized < this.maxCacheBytes;
    this.maxCacheBytes = normalized;
    if (lowered && profileId && safeProfile.test(profileId)) {
      this.schedulePrune(profileId, this.cacheDirOf(profileId));
    }
  }

  /** Waits for any in-flight LRU pruning tasks to finish. */
  async waitForPruning(): Promise<void> {
    if (this.pruning.size === 0) return;
    await Promise.all([...this.pruning.values()].map((task) => task.catch(() => undefined)));
  }

  private cacheDirOf(profileId: string) {
    return join(this.profilesDir, profileId, 'voice-cache');
  }

  private importedDirOf(profileId: string) {
    return join(this.profilesDir, profileId, 'imported-media', 'voice');
  }

  private publicUrlOf(profileId: string, hash: string) {
    return `${voiceUrlPrefix}/${encodeURIComponent(profileId)}/${hash}.wav`;
  }

  /** Returns the local disk path of a cached or imported decoded voice WAV for `fileId`, or null on cache miss. */
  async getCachedFilePath(accountId: string, fileId: string): Promise<string | null> {
    const profileId = assertProfileId(accountId);
    const hash = hashFileId(fileId);
    const filePath = join(this.cacheDirOf(profileId), `${hash}.wav`);
    try {
      const info = await stat(filePath);
      if (info.isFile() && info.size > 0) {
        const now = new Date();
        void utimes(filePath, now, now).catch(() => undefined);
        return filePath;
      }
    } catch {
      // Fall through to imported offline archive.
    }
    const archivedPath = join(this.importedDirOf(profileId), `${hash}.wav`);
    try {
      const archived = await stat(archivedPath);
      if (archived.isFile() && archived.size > 0) {
        return archivedPath;
      }
    } catch {
      // Cache miss.
    }
    return null;
  }

  /** Returns the `/voice/` path if this `fileId` is already decoded and cached on disk, or null on cache miss. */
  async getCached(accountId: string, fileId: string): Promise<CachedVoice | null> {
    const filePath = await this.getCachedFilePath(accountId, fileId);
    if (!filePath) return null;
    const profileId = assertProfileId(accountId);
    return { src: this.publicUrlOf(profileId, hashFileId(fileId)) };
  }

  /**
   * Decodes a local historical SILK V3 (or WAV) voice file and archives it under
   * `profilesDir/<accountId>/imported-media/voice/`, outside LRU eviction.
   */
  async importLocal(accountId: string, fileId: string, raw: Uint8Array): Promise<boolean> {
    const profileId = assertProfileId(accountId);
    if (raw.byteLength === 0 || raw.byteLength > maxRecordBytes) return false;
    const hash = hashFileId(fileId);
    const dir = this.importedDirOf(profileId);
    const finalPath = join(dir, `${hash}.wav`);
    try {
      const existing = await stat(finalPath);
      if (existing.isFile() && existing.size > 0) return false;
    } catch {
      // Not archived yet.
    }
    let wav: Uint8Array;
    if (isWav(raw)) {
      wav = raw;
    } else if (isSilk(raw)) {
      try {
        const decoded = await decodeSilk(raw, silkSampleRate);
        if (decoded.data.byteLength === 0) return false;
        wav = encodeWav(decoded.data, silkSampleRate);
      } catch {
        return false;
      }
    } else {
      return false;
    }
    const tmpPath = join(dir, `.tmp-${hash}-${randomBytes(4).toString('hex')}`);
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(tmpPath, wav);
      await rename(tmpPath, finalPath);
      return true;
    } catch {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      return false;
    }
  }

  /** Removes all archived imported voice WAV files for `accountId`. */
  async clearImported(accountId: string): Promise<void> {
    const profileId = assertProfileId(accountId);
    const dir = this.importedDirOf(profileId);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return;
    }
    await Promise.all(
      names
        .filter((name) => !name.startsWith('.'))
        .map((name) => rm(join(dir, name), { force: true }).catch(() => undefined)),
    );
  }

  /** Downloads, decodes, and caches a SILK V3 voice stream from `url`, returning its `/voice/` path. */
  cache(accountId: string, fileId: string, url: string): Promise<CachedVoice> {
    const profileId = assertProfileId(accountId);
    const key = `${profileId}\0${fileId}`;
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const promise = this.loadAndCache(profileId, fileId, url).finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  /** Encodes raw mono `pcm_s16le` or RIFF/WAVE bytes into a Tencent SILK V3 payload for outgoing voice messages. */
  async encodeBytes(input: Uint8Array, options: VoiceEncodeOptions): Promise<VoiceEncodeResult> {
    if (!(input instanceof Uint8Array) || input.byteLength === 0) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的音频数据' });
    }
    if (input.byteLength > maxEncodeInputBytes) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '音频文件过大' });
    }

    let sampleRate: number;
    let pcmForWaveform: Uint8Array | undefined;
    if (options.format === 'wav') {
      if (!isWav(input)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的 WAV 音频文件' });
      }
      let fmt: ReturnType<typeof getWavFileInfo>['fmt'];
      try {
        fmt = getWavFileInfo(input).fmt;
      } catch {
        throw new TRPCError({ code: 'BAD_REQUEST', message: '无法解析 WAV 文件头' });
      }
      if (fmt.formatCode !== 1 || fmt.bitsPerSample !== 16 || fmt.numberOfChannels !== 1) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: '仅支持 16-bit 单声道 PCM WAV 音频' });
      }
      if (!isSupportedSampleRate(fmt.sampleRate)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: `不支持的采样率：${fmt.sampleRate} Hz` });
      }
      sampleRate = 0;
      pcmForWaveform = extractWavPcmData(input);
    } else {
      if (!isSupportedSampleRate(options.sampleRate)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: '不支持的采样率' });
      }
      if (input.byteLength % 2 !== 0) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的录音数据' });
      }
      const minSamples = Math.floor(options.sampleRate * 0.25);
      if (input.byteLength / 2 < minSamples) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: '说话时间太短' });
      }
      sampleRate = options.sampleRate;
      pcmForWaveform = input;
    }

    try {
      const encoded = await encodeSilk(input, sampleRate);
      if (encoded.data.byteLength === 0 || !isSilk(encoded.data)) {
        throw new Error('Encoded SILK payload is empty or invalid');
      }
      if (encoded.data.byteLength > maxRecordBytes) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: '语音不能超过 10 MB' });
      }
      const duration = Math.max(1, Math.round(encoded.duration / 1000));
      const waveform = pcmForWaveform ? extractPcmWaveform(pcmForWaveform) : undefined;
      return { data: encoded.data, duration, ...(waveform ? { waveform } : {}) };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      this.logger.warn('Cannot encode audio to SILK V3 voice stream', error);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '语音编码失败，请重试' });
    }
  }

  /** Base64 wrapper around `encodeBytes` for JSON RPC callers. */
  async encode(dataBase64: string, options: VoiceEncodeOptions): Promise<EncodedVoice> {
    const trimmed = dataBase64.trim();
    if (!trimmed) throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的音频数据' });
    const bytes = Buffer.from(trimmed, 'base64');
    const encoded = await this.encodeBytes(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), options);
    return {
      silkBase64: Buffer.from(encoded.data.buffer, encoded.data.byteOffset, encoded.data.byteLength).toString('base64'),
      duration: encoded.duration,
      ...(encoded.waveform ? { waveform: [...encoded.waveform] } : {}),
    };
  }

  /** Decodes a Tencent SILK V3 voice payload into mono RIFF/WAVE (default) or raw `pcm_s16le` bytes. */
  async decodeBytes(silk: Uint8Array, options?: VoiceDecodeOptions): Promise<VoiceDecodeResult> {
    if (!(silk instanceof Uint8Array) || silk.byteLength === 0) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的语音数据' });
    }
    if (silk.byteLength > maxRecordBytes) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '语音不能超过 10 MB' });
    }
    if (!isSilk(silk)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '不支持的语音格式' });
    }
    const sampleRate = options?.sampleRate ?? silkSampleRate;
    if (!isSupportedSampleRate(sampleRate)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '不支持的采样率' });
    }
    const format = options?.format ?? 'wav';
    if (format !== 'wav' && format !== 'pcm') {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '不支持的输出格式' });
    }
    try {
      const decoded = await decodeSilk(silk, sampleRate);
      if (decoded.data.byteLength === 0) throw new Error('Decoded SILK buffer is empty');
      const data = format === 'wav' ? encodeWav(decoded.data, sampleRate) : decoded.data;
      return {
        data,
        duration: decoded.duration / 1000,
        sampleRate,
        format,
      };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      this.logger.warn('Cannot decode SILK V3 voice stream', error);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '语音解码失败' });
    }
  }

  /** Base64 wrapper around `decodeBytes` for JSON RPC callers. */
  async decode(silkBase64: string, options?: VoiceDecodeOptions): Promise<DecodedVoice> {
    const trimmed = silkBase64.trim();
    if (!trimmed) throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的语音数据' });
    const bytes = Buffer.from(trimmed, 'base64');
    const decoded = await this.decodeBytes(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), options);
    return {
      dataBase64: Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength).toString('base64'),
      duration: decoded.duration,
      sampleRate: decoded.sampleRate,
      format: decoded.format,
    };
  }

  /** Removes all cached decoded voice WAV files for `accountId` without interrupting active temp writes. */
  async clear(accountId: string): Promise<void> {
    const profileId = assertProfileId(accountId);
    await this.pruning.get(profileId)?.catch(() => undefined);
    const cacheDir = this.cacheDirOf(profileId);
    let names: string[];
    try {
      names = await readdir(cacheDir);
    } catch {
      return;
    }
    await Promise.all(
      names
        .filter((name) => !name.startsWith('.'))
        .map((name) => rm(join(cacheDir, name), { force: true }).catch(() => undefined)),
    );
  }

  dispose() {
    this.controller.abort();
    this.inFlight.clear();
  }

  private async loadAndCache(profileId: string, fileId: string, url: string): Promise<CachedVoice> {
    const cached = await this.getCached(profileId, fileId);
    if (cached) return cached;

    const raw = await this.fetchRaw(fileId, url);
    const wav = await this.decodeRaw(raw);
    const hash = hashFileId(fileId);
    await this.writeCache(profileId, hash, wav);
    return { src: this.publicUrlOf(profileId, hash) };
  }

  private async fetchRaw(fileId: string, url: string): Promise<Uint8Array> {
    if (url.startsWith('data:')) {
      const bytes = decodeDataUrl(url);
      if (bytes.byteLength === 0 || bytes.byteLength > maxRecordBytes) {
        throw new TRPCError({ code: 'BAD_GATEWAY', message: '语音文件大小异常' });
      }
      return bytes;
    }

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '无法获取语音，可能已过期' });
    }
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) {
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '无法获取语音，可能已过期' });
    }

    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(fetchTimeoutMs)]);
    let response: Response;
    try {
      response = await fetch(parsed.href, { signal });
    } catch (error) {
      if (this.controller.signal.aborted) throw new TRPCError({ code: 'BAD_GATEWAY', message: '语音加载已取消' });
      this.logger.warn(`Cannot download voice ${fileId}`, error);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '语音下载失败，请检查网络连接' });
    }
    if (!response.ok) {
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '语音下载失败，语音可能已过期' });
    }

    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > maxRecordBytes) {
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '语音文件大小异常' });
    }
    return bytes;
  }

  private async decodeRaw(raw: Uint8Array): Promise<Uint8Array> {
    if (isWav(raw)) return raw;
    if (!isSilk(raw)) {
      const head = Buffer.from(raw.subarray(0, 16)).toString('hex');
      this.logger.warn(`Unsupported voice payload (${raw.byteLength} bytes, head=${head})`);
      throw new TRPCError({ code: 'BAD_REQUEST', message: '不支持的语音格式' });
    }
    try {
      const decoded = await decodeSilk(raw, silkSampleRate);
      if (decoded.data.byteLength === 0) throw new Error('Decoded SILK buffer is empty');
      return encodeWav(decoded.data, silkSampleRate);
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      this.logger.warn('Cannot decode SILK V3 voice stream', error);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '语音解码失败' });
    }
  }

  private async writeCache(profileId: string, hash: string, wav: Uint8Array) {
    const cacheDir = this.cacheDirOf(profileId);
    const finalPath = join(cacheDir, `${hash}.wav`);
    const tmpPath = join(cacheDir, `.tmp-${hash}-${randomBytes(4).toString('hex')}`);
    try {
      await mkdir(cacheDir, { recursive: true });
      await writeFile(tmpPath, wav);
      await rename(tmpPath, finalPath);
      this.schedulePrune(profileId, cacheDir);
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      this.logger.warn('Cannot persist decoded voice to disk cache', error);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: '无法保存语音缓存' });
    }
  }

  private schedulePrune(profileId: string, cacheDir: string) {
    if (this.pruning.has(profileId)) return;
    const task = this.pruneCache(cacheDir)
      .catch((error: unknown) => this.logger.warn('Cannot prune voice cache', error))
      .finally(() => {
        this.pruning.delete(profileId);
      });
    this.pruning.set(profileId, task);
  }

  private async pruneCache(cacheDir: string) {
    let names: string[];
    try {
      names = await readdir(cacheDir);
    } catch {
      return;
    }
    const entries: { path: string; size: number; mtimeMs: number }[] = [];
    let total = 0;
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const path = join(cacheDir, name);
      try {
        const info = await stat(path);
        if (!info.isFile()) continue;
        total += info.size;
        entries.push({ path, size: info.size, mtimeMs: info.mtimeMs });
      } catch {
        // Skip entries removed concurrently.
      }
    }
    if (total <= this.maxCacheBytes) return;
    const targetBytes = Math.floor(this.maxCacheBytes * pruneTargetRatio);
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of entries) {
      if (total <= targetBytes) break;
      await rm(entry.path, { force: true }).catch(() => undefined);
      total -= entry.size;
    }
  }
}
