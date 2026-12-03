import { serviceToken } from '@fraqjs/kernel';
import { decode as decodeSilk } from 'silk-wasm';

import type { ChatClient } from '#core/client/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';

import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Output sample rate for decoded SILK V3 audio, matching QQ's standard 24 kHz voice streams. */
const silkSampleRate = 24_000;
const fetchTimeoutMs = 20_000;
const maxRecordBytes = 10 * 1024 * 1024;
const maxCacheBytes = 100 * 1024 * 1024;
const targetCacheBytes = 80 * 1024 * 1024;

/** Tencent SILK V3 magic header: leading `0x02` followed by `#!SILK_V3`. */
const tencentSilkHeader = [0x02, 0x23, 0x21, 0x53, 0x49, 0x4c, 0x4b, 0x5f, 0x56, 0x33] as const;

function isTencentSilk(data: Uint8Array): boolean {
  if (data.byteLength <= tencentSilkHeader.length) return false;
  return tencentSilkHeader.every((byte, index) => data[index] === byte);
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

function hashFileId(fileId: string): string {
  return createHash('sha256').update(fileId).digest('hex');
}

function decodeDataUrl(url: string): Uint8Array {
  const match = /^data:[^;,]*;base64,([A-Za-z0-9+/=]*)$/.exec(url);
  if (!match) throw new AppError('bad_request', '无效的语音地址');
  return new Uint8Array(Buffer.from(match[1] ?? '', 'base64'));
}

/**
 * Fetches, decodes, and caches Tencent SILK V3 voice (`record`) messages on demand, returning 24 kHz mono WAV bytes.
 */
export class VoiceService {
  static readonly token = serviceToken<VoiceService>('cecilia/VoiceService');
  private readonly ctx: ChatContext;
  private readonly client: ChatClient;
  private readonly cacheDir: string;
  private readonly controller = new AbortController();
  private readonly inFlight = new Map<string, Promise<Uint8Array>>();
  private pruning: Promise<void> | undefined;

  constructor(ctx: ChatContext, client: ChatClient, cacheDir: string) {
    this.ctx = ctx;
    this.client = client;
    this.cacheDir = cacheDir;
  }

  /** Returns decoded WAV bytes for a voice segment's `fileId`, decoding and caching it on first access. */
  load(fileId: string): Promise<Uint8Array> {
    const existing = this.inFlight.get(fileId);
    if (existing) return existing;
    const promise = this.loadUncached(fileId).finally(() => {
      this.inFlight.delete(fileId);
    });
    this.inFlight.set(fileId, promise);
    return promise;
  }

  /** Removes every cached voice file for this account, called when switching accounts. */
  async clear() {
    this.inFlight.clear();
    await rm(this.cacheDir, { recursive: true, force: true });
  }

  dispose() {
    this.controller.abort();
    this.inFlight.clear();
  }

  private async loadUncached(fileId: string): Promise<Uint8Array> {
    const hash = hashFileId(fileId);
    const cached = await this.readCache(hash);
    if (cached) return cached;

    const raw = await this.fetchRaw(fileId);
    const wav = await this.decodeRaw(raw);
    await this.writeCache(hash, wav);
    return wav;
  }

  private async fetchRaw(fileId: string): Promise<Uint8Array> {
    let url: string;
    try {
      url = await this.client.getRecordUrl(fileId);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn(`Cannot resolve voice download URL for ${fileId}`, error);
      throw new AppError('bad_gateway', '无法获取语音下载地址，语音可能已过期');
    }

    if (url.startsWith('data:')) {
      const bytes = decodeDataUrl(url);
      if (bytes.byteLength === 0 || bytes.byteLength > maxRecordBytes) {
        throw new AppError('bad_gateway', '语音文件大小异常');
      }
      return bytes;
    }

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new AppError('bad_gateway', '无法获取语音下载地址，语音可能已过期');
    }
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) {
      throw new AppError('bad_gateway', '无法获取语音下载地址，语音可能已过期');
    }

    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(fetchTimeoutMs)]);
    let response: Response;
    try {
      response = await fetch(parsed.href, { signal });
    } catch (error) {
      if (this.controller.signal.aborted) throw new AppError('bad_gateway', '语音加载已取消');
      this.ctx.logger.warn(`Cannot download voice ${fileId}`, error);
      throw new AppError('bad_gateway', '语音下载失败，请检查网络连接');
    }
    if (!response.ok) {
      throw new AppError('bad_gateway', '语音下载失败，语音可能已过期');
    }

    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > maxRecordBytes) {
      throw new AppError('bad_gateway', '语音文件大小异常');
    }
    return bytes;
  }

  private async decodeRaw(raw: Uint8Array): Promise<Uint8Array> {
    if (!isTencentSilk(raw)) {
      const head = Buffer.from(raw.subarray(0, 16)).toString('hex');
      this.ctx.logger.warn(`Unsupported voice payload (${raw.byteLength} bytes, head=${head})`);
      throw new AppError('bad_request', '不支持的语音格式');
    }
    try {
      const decoded = await decodeSilk(raw, silkSampleRate);
      if (decoded.data.byteLength === 0) throw new Error('Decoded SILK buffer is empty');
      return encodeWav(decoded.data, silkSampleRate);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.ctx.logger.warn('Cannot decode SILK V3 voice stream', error);
      throw new AppError('bad_gateway', '语音解码失败');
    }
  }

  private async readCache(hash: string): Promise<Uint8Array | undefined> {
    const filePath = join(this.cacheDir, `${hash}.wav`);
    try {
      const buffer = await readFile(filePath);
      if (buffer.byteLength === 0) return undefined;
      // Best-effort touch so recently played voices stay at the front of LRU eviction.
      const now = new Date();
      void utimes(filePath, now, now).catch(() => undefined);
      return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    } catch {
      return undefined;
    }
  }

  private async writeCache(hash: string, wav: Uint8Array) {
    const finalPath = join(this.cacheDir, `${hash}.wav`);
    const tmpPath = join(this.cacheDir, `.tmp-${hash}-${randomBytes(4).toString('hex')}`);
    try {
      await mkdir(this.cacheDir, { recursive: true });
      await writeFile(tmpPath, wav);
      await rename(tmpPath, finalPath);
      this.schedulePrune();
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      this.ctx.logger.warn('Cannot persist decoded voice to disk cache', error);
    }
  }

  private schedulePrune() {
    if (this.pruning) return;
    this.pruning = this.pruneCache()
      .catch((error: unknown) => this.ctx.logger.warn('Cannot prune voice cache', error))
      .finally(() => {
        this.pruning = undefined;
      });
  }

  private async pruneCache() {
    let names: string[];
    try {
      names = await readdir(this.cacheDir);
    } catch {
      return;
    }
    const entries: { path: string; size: number; mtimeMs: number }[] = [];
    let total = 0;
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const path = join(this.cacheDir, name);
      try {
        const info = await stat(path);
        if (!info.isFile()) continue;
        total += info.size;
        entries.push({ path, size: info.size, mtimeMs: info.mtimeMs });
      } catch {
        // Skip entries removed concurrently.
      }
    }
    if (total <= maxCacheBytes) return;
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of entries) {
      if (total <= targetCacheBytes) break;
      await rm(entry.path, { force: true }).catch(() => undefined);
      total -= entry.size;
    }
  }
}
