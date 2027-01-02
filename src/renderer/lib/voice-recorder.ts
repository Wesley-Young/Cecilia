import { type Peer, peerKey } from '@acidify/cecilia-core/model/peer';
import { maxRecordDuration, type OutgoingContentSegment } from '@acidify/cecilia-core/model/segment';
import { useSyncExternalStore } from 'react';

import { errorMessage, shellClient } from '@/lib/rpc';
import { stopVoicePlayback } from '@/lib/voice-player';
import { extractPcmWaveform } from '@/lib/voice-waveform';

/** Target sample rate matching QQ's standard 24 kHz SILK V3 voice streams. */
const targetSampleRate = 24_000;
/** Minimum captured audio length accepted for sending, in ms. */
const minRecordDurationMs = 600;
/** Number of live level bars retained for the recording meter. */
export const voiceMeterBarCount = 24;

const preferredMimeTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'] as const;

export type VoiceRecorderPhase = 'idle' | 'requesting' | 'recording' | 'ready' | 'encoding' | 'error';

export interface VoiceRecorderSnapshot {
  phase: VoiceRecorderPhase;
  peer: Peer | null;
  /** Elapsed or recorded duration in seconds. */
  duration: number;
  /** True when the recording stopped automatically upon reaching `maxRecordDuration`. */
  reachedLimit: boolean;
  /** Normalized recent microphone RMS levels (`0..1`) for the live meter. */
  levels: readonly number[];
  /** Object URL for local preview playback in `'ready'` state; null otherwise. */
  previewUrl: string | null;
  /** Extracted waveform amplitudes (`0..255`) for the recorded audio in `'ready'` state. */
  previewWaveform: readonly number[];
  /** User-facing error message when `phase === 'error'`. */
  error: string | null;
  /** True when the OS provides a direct microphone privacy settings screen. */
  canOpenSettings: boolean;
}

export interface VoiceSendHandler {
  send: (segments: OutgoingContentSegment[]) => Promise<void>;
  focus?: () => void;
}

const emptyLevels: readonly number[] = Array.from({ length: voiceMeterBarCount }, () => 0);
const emptyPreviewWaveform: readonly number[] = [];

const idleSnapshot: VoiceRecorderSnapshot = {
  phase: 'idle',
  peer: null,
  duration: 0,
  reachedLimit: false,
  levels: emptyLevels,
  previewUrl: null,
  previewWaveform: emptyPreviewWaveform,
  error: null,
  canOpenSettings: false,
};

const listeners = new Set<() => void>();
const sendHandlers = new Map<string, VoiceSendHandler>();

let snapshot = idleSnapshot;
let generation = 0;
let activeStream: MediaStream | null = null;
let activeRecorder: MediaRecorder | null = null;
let activeAudioContext: AudioContext | null = null;
let activeAnalyser: AnalyserNode | null = null;
let activeAnalyserData: Uint8Array<ArrayBuffer> | null = null;
let activeChunks: Blob[] = [];
let recordedBlob: Blob | null = null;
let recordedPcm: Uint8Array | null = null;
let recordedDurationSec = 0;
let recordStartMs = 0;
let meterRafId: number | undefined;
let lastMeterSampleMs = 0;
let limitTimer: ReturnType<typeof setTimeout> | undefined;
let stopPromise: Promise<Blob | null> | null = null;
let resolveStop: ((blob: Blob | null) => void) | null = null;

function emit(next: VoiceRecorderSnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

function revokePreviewUrl(url: string | null) {
  if (url) URL.revokeObjectURL(url);
}

function clearTimers() {
  if (meterRafId !== undefined) {
    cancelAnimationFrame(meterRafId);
    meterRafId = undefined;
  }
  if (limitTimer !== undefined) {
    clearTimeout(limitTimer);
    limitTimer = undefined;
  }
}

/** Releases the microphone stream and Web Audio analyzer immediately so the OS mic indicator turns off. */
function releaseCaptureHardware() {
  clearTimers();
  if (activeStream) {
    for (const track of activeStream.getTracks()) track.stop();
    activeStream = null;
  }
  if (activeAudioContext) {
    void activeAudioContext.close().catch(() => undefined);
    activeAudioContext = null;
  }
  activeAnalyser = null;
  activeAnalyserData = null;
}

function resetRecorderInternals(dropBlob: boolean) {
  const recorder = activeRecorder;
  activeRecorder = null;
  if (recorder && recorder.state !== 'inactive') {
    recorder.ondataavailable = null;
    recorder.onstop = null;
    recorder.onerror = null;
    try {
      recorder.stop();
    } catch {
      // Ignore already-stopped recorders.
    }
  }
  releaseCaptureHardware();
  activeChunks = [];
  if (resolveStop) {
    const finish = resolveStop;
    resolveStop = null;
    stopPromise = null;
    finish(null);
  }
  if (dropBlob) {
    recordedBlob = null;
    recordedPcm = null;
    recordedDurationSec = 0;
  }
}

function pickRecorderMimeType() {
  if (typeof MediaRecorder === 'undefined') return undefined;
  for (const candidate of preferredMimeTypes) {
    if (MediaRecorder.isTypeSupported(candidate)) return candidate;
  }
  return undefined;
}

function describeCaptureError(error: unknown, canOpenSettings: boolean) {
  if (error instanceof DOMException) {
    switch (error.name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return {
          message: '麦克风权限已被拒绝，请在系统设置中允许 Cecilia 访问麦克风',
          canOpenSettings,
        };
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return { message: '未检测到可用的麦克风设备', canOpenSettings: false };
      case 'NotReadableError':
      case 'TrackStartError':
        return { message: '麦克风正被其他应用占用或无法打开', canOpenSettings: false };
      case 'AbortError':
        return { message: '录音已中断，请重试', canOpenSettings: false };
      default:
        break;
    }
  }
  return { message: errorMessage(error), canOpenSettings: false };
}

function bytesToBase64(bytes: Uint8Array) {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

function base64ToBytes(base64: string) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function float32ToPcmS16Le(samples: Float32Array) {
  const pcm = new Uint8Array(samples.length * 2);
  const view = new DataView(pcm.buffer);
  for (let index = 0; index < samples.length; index += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[index] ?? 0));
    const sample = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(index * 2, sample, true);
  }
  return pcm;
}

function encodeWav(pcmS16Le: Uint8Array, sampleRate: number) {
  const dataSize = pcmS16Le.byteLength;
  const wav = new Uint8Array(new ArrayBuffer(44 + dataSize));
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

async function decodeToMono24kPcm(blob: Blob) {
  const arrayBuffer = await blob.arrayBuffer();
  const decodeContext = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await decodeContext.decodeAudioData(arrayBuffer);
  } finally {
    void decodeContext.close().catch(() => undefined);
  }
  if (decoded.length === 0 || decoded.duration <= 0) {
    throw new Error('录音内容为空');
  }
  if (decoded.sampleRate === targetSampleRate && decoded.numberOfChannels === 1) {
    return { pcm: float32ToPcmS16Le(decoded.getChannelData(0)), duration: decoded.duration };
  }
  const frameCount = Math.max(1, Math.ceil(decoded.duration * targetSampleRate));
  const offline = new OfflineAudioContext(1, frameCount, targetSampleRate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start(0);
  const rendered = await offline.startRendering();
  return { pcm: float32ToPcmS16Le(rendered.getChannelData(0)), duration: rendered.duration };
}

function sampleLevel() {
  if (!activeAnalyser || !activeAnalyserData) return 0;
  activeAnalyser.getByteTimeDomainData(activeAnalyserData);
  let sum = 0;
  for (let index = 0; index < activeAnalyserData.length; index += 1) {
    const centered = ((activeAnalyserData[index] ?? 128) - 128) / 128;
    sum += centered * centered;
  }
  const rms = Math.sqrt(sum / activeAnalyserData.length);
  // Amplify typical speech RMS (~0.02..0.25) onto a readable 0..1 curve.
  return Math.min(1, (rms * 4.2) ** 0.72);
}

function startMeterLoop(token: number) {
  lastMeterSampleMs = 0;
  const tick = (now: number) => {
    if (token !== generation || snapshot.phase !== 'recording') {
      meterRafId = undefined;
      return;
    }
    const elapsedSec = Math.min(maxRecordDuration, Math.max(0, (performance.now() - recordStartMs) / 1000));
    if (now - lastMeterSampleMs >= 65) {
      lastMeterSampleMs = now;
      const level = sampleLevel();
      const nextLevels = [...snapshot.levels.slice(1), level];
      emit({ ...snapshot, duration: elapsedSec, levels: nextLevels });
    } else if (Math.floor(elapsedSec) !== Math.floor(snapshot.duration)) {
      emit({ ...snapshot, duration: elapsedSec });
    }
    meterRafId = requestAnimationFrame(tick);
  };
  meterRafId = requestAnimationFrame(tick);
}

function waitForRecorderStop() {
  if (!activeRecorder) return Promise.resolve(recordedBlob);
  if (stopPromise) return stopPromise;
  const recorder = activeRecorder;
  const mimeType = recorder.mimeType || 'audio/webm';
  stopPromise = new Promise((resolve) => {
    resolveStop = resolve;
    recorder.onstop = () => {
      activeRecorder = null;
      releaseCaptureHardware();
      const chunks = activeChunks;
      activeChunks = [];
      const blob = chunks.length > 0 ? new Blob(chunks, { type: mimeType }) : null;
      resolveStop = null;
      stopPromise = null;
      resolve(blob);
    };
    try {
      recorder.stop();
    } catch {
      activeRecorder = null;
      releaseCaptureHardware();
      resolveStop = null;
      stopPromise = null;
      resolve(null);
    }
  });
  return stopPromise;
}

/** Registers the active composer's send callback for a peer so the recording bar can dispatch encoded voice messages. */
export function registerVoiceSendHandler(peer: Peer, handler: VoiceSendHandler): () => void {
  const key = peerKey(peer);
  sendHandlers.set(key, handler);
  return () => {
    if (sendHandlers.get(key) === handler) sendHandlers.delete(key);
  };
}

/** Cancels any in-progress recording, error banner, or preview and releases microphone resources. */
export function cancelVoiceRecording(onlyPeer?: Peer) {
  if (onlyPeer && (!snapshot.peer || peerKey(snapshot.peer) !== peerKey(onlyPeer))) return;
  generation += 1;
  revokePreviewUrl(snapshot.previewUrl);
  resetRecorderInternals(true);
  if (snapshot.phase !== 'idle') emit(idleSnapshot);
}

/** Starts capturing microphone audio for `peer`, stopping any active voice playback first. */
export async function startVoiceRecording(peer: Peer): Promise<void> {
  const token = ++generation;
  stopVoicePlayback();
  revokePreviewUrl(snapshot.previewUrl);
  resetRecorderInternals(true);

  const targetPeer: Peer = { scene: peer.scene, uin: peer.uin };
  emit({
    phase: 'requesting',
    peer: targetPeer,
    duration: 0,
    reachedLimit: false,
    levels: emptyLevels,
    previewUrl: null,
    previewWaveform: emptyPreviewWaveform,
    error: null,
    canOpenSettings: false,
  });

  let canOpenSettings = false;
  try {
    const access = await shellClient.media.requestMicrophoneAccess.mutate({});
    if (token !== generation) return;
    canOpenSettings = access.canOpenSettings;
    if (access.status !== 'granted') {
      emit({
        phase: 'error',
        peer: targetPeer,
        duration: 0,
        reachedLimit: false,
        levels: emptyLevels,
        previewUrl: null,
        previewWaveform: emptyPreviewWaveform,
        error:
          access.status === 'restricted'
            ? '系统限制了麦克风访问，无法录制语音'
            : '麦克风权限已被拒绝，请在系统设置中允许 Cecilia 访问麦克风',
        canOpenSettings,
      });
      return;
    }
  } catch (error) {
    if (token !== generation) return;
    emit({
      phase: 'error',
      peer: targetPeer,
      duration: 0,
      reachedLimit: false,
      levels: emptyLevels,
      previewUrl: null,
      previewWaveform: emptyPreviewWaveform,
      error: errorMessage(error),
      canOpenSettings: false,
    });
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    if (token !== generation) return;
    emit({
      phase: 'error',
      peer: targetPeer,
      duration: 0,
      reachedLimit: false,
      levels: emptyLevels,
      previewUrl: null,
      previewWaveform: emptyPreviewWaveform,
      error: '当前环境不支持麦克风录音',
      canOpenSettings: false,
    });
    return;
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (error) {
    if (token !== generation) return;
    const described = describeCaptureError(error, canOpenSettings);
    emit({
      phase: 'error',
      peer: targetPeer,
      duration: 0,
      reachedLimit: false,
      levels: emptyLevels,
      previewUrl: null,
      previewWaveform: emptyPreviewWaveform,
      error: described.message,
      canOpenSettings: described.canOpenSettings,
    });
    return;
  }

  if (token !== generation) {
    for (const track of stream.getTracks()) track.stop();
    return;
  }

  try {
    const mimeType = pickRecorderMimeType();
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    const audioContext = new AudioContext();
    const source = audioContext.createMediaStreamSource(stream);
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.7;
    source.connect(analyser);

    activeStream = stream;
    activeRecorder = recorder;
    activeAudioContext = audioContext;
    activeAnalyser = analyser;
    activeAnalyserData = new Uint8Array(analyser.frequencyBinCount);
    activeChunks = [];
    recordStartMs = performance.now();

    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) activeChunks.push(event.data);
    };
    recorder.onerror = () => {
      if (token !== generation) return;
      resetRecorderInternals(true);
      emit({
        phase: 'error',
        peer: targetPeer,
        duration: 0,
        reachedLimit: false,
        levels: emptyLevels,
        previewUrl: null,
        previewWaveform: emptyPreviewWaveform,
        error: '录音过程中发生错误，请重试',
        canOpenSettings: false,
      });
    };

    recorder.start(100);
    emit({
      phase: 'recording',
      peer: targetPeer,
      duration: 0,
      reachedLimit: false,
      levels: emptyLevels,
      previewUrl: null,
      previewWaveform: emptyPreviewWaveform,
      error: null,
      canOpenSettings: false,
    });
    startMeterLoop(token);
    limitTimer = setTimeout(() => {
      if (token !== generation || snapshot.phase !== 'recording') return;
      void stopVoiceRecording(true);
    }, maxRecordDuration * 1000);
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    resetRecorderInternals(true);
    if (token !== generation) return;
    emit({
      phase: 'error',
      peer: targetPeer,
      duration: 0,
      reachedLimit: false,
      levels: emptyLevels,
      previewUrl: null,
      previewWaveform: emptyPreviewWaveform,
      error: errorMessage(error),
      canOpenSettings: false,
    });
  }
}

/** Stops live recording, releases the microphone, and opens local preview playback. */
export async function stopVoiceRecording(reachedLimit = false): Promise<void> {
  if (snapshot.phase !== 'recording' || !snapshot.peer) return;
  const token = generation;
  const targetPeer = snapshot.peer;
  const elapsedMs = performance.now() - recordStartMs;
  clearTimers();
  const blob = await waitForRecorderStop();
  if (token !== generation) return;

  if (!blob || blob.size === 0 || elapsedMs < minRecordDurationMs) {
    recordedBlob = null;
    recordedPcm = null;
    recordedDurationSec = 0;
    emit({
      phase: 'error',
      peer: targetPeer,
      duration: 0,
      reachedLimit: false,
      levels: emptyLevels,
      previewUrl: null,
      previewWaveform: emptyPreviewWaveform,
      error: '说话时间太短',
      canOpenSettings: false,
    });
    return;
  }

  let pcm: Uint8Array;
  let exactDuration: number;
  try {
    const decoded = await decodeToMono24kPcm(blob);
    pcm = decoded.pcm;
    exactDuration = decoded.duration;
  } catch (error) {
    if (token !== generation) return;
    recordedBlob = null;
    recordedPcm = null;
    recordedDurationSec = 0;
    emit({
      phase: 'error',
      peer: targetPeer,
      duration: 0,
      reachedLimit: false,
      levels: emptyLevels,
      previewUrl: null,
      previewWaveform: emptyPreviewWaveform,
      error: errorMessage(error),
      canOpenSettings: false,
    });
    return;
  }
  if (token !== generation) return;

  recordedBlob = blob;
  recordedPcm = pcm;
  recordedDurationSec = Math.min(maxRecordDuration, Math.max(1, Math.round(exactDuration)));
  // Wrap the decoded PCM in a standard RIFF/WAVE blob so HTMLAudioElement always has exact duration and linear seeking,
  // avoiding Chromium's unindexed MediaRecorder WebM (`duration === Infinity`) quirks.
  const previewBlob = new Blob([encodeWav(pcm, targetSampleRate)], { type: 'audio/wav' });
  const previewUrl = URL.createObjectURL(previewBlob);
  const previewWaveform = extractPcmWaveform(pcm);
  emit({
    phase: 'ready',
    peer: targetPeer,
    duration: Math.min(maxRecordDuration, exactDuration),
    reachedLimit,
    levels: emptyLevels,
    previewUrl,
    previewWaveform,
    error: null,
    canOpenSettings: false,
  });
}

/** Finishes recording (if still active), encodes audio to SILK V3, and sends it through the active composer. */
export async function sendVoiceRecording(): Promise<void> {
  if ((snapshot.phase !== 'recording' && snapshot.phase !== 'ready') || !snapshot.peer) return;
  const token = generation;
  const targetPeer = snapshot.peer;
  const handler = sendHandlers.get(peerKey(targetPeer));
  if (!handler) {
    cancelVoiceRecording();
    return;
  }

  let blob = recordedBlob;
  let durationSec = recordedDurationSec;

  if (snapshot.phase === 'recording') {
    const elapsedMs = performance.now() - recordStartMs;
    clearTimers();
    blob = await waitForRecorderStop();
    if (token !== generation) return;
    if (!blob || blob.size === 0 || elapsedMs < minRecordDurationMs) {
      recordedBlob = null;
      recordedPcm = null;
      recordedDurationSec = 0;
      emit({
        phase: 'error',
        peer: targetPeer,
        duration: 0,
        reachedLimit: false,
        levels: emptyLevels,
        previewUrl: null,
        previewWaveform: emptyPreviewWaveform,
        error: '说话时间太短',
        canOpenSettings: false,
      });
      return;
    }
    recordedBlob = blob;
    recordedPcm = null;
    durationSec = Math.min(maxRecordDuration, Math.max(1, Math.round(elapsedMs / 1000)));
    recordedDurationSec = durationSec;
  }

  if (!blob || blob.size === 0) {
    cancelVoiceRecording();
    return;
  }

  const prevPreviewUrl = snapshot.previewUrl;
  const prevPreviewWaveform = snapshot.previewWaveform;
  emit({
    ...snapshot,
    phase: 'encoding',
    duration: durationSec,
    error: null,
  });

  try {
    const pcm = recordedPcm ?? (await decodeToMono24kPcm(blob)).pcm;
    if (token !== generation) return;
    const encoded = await shellClient.media.encodeVoice.mutate({
      format: 'pcm',
      dataBase64: bytesToBase64(pcm),
      sampleRate: targetSampleRate,
    });
    if (token !== generation) return;
    const silkBytes = base64ToBytes(encoded.silkBase64);
    const finalDuration = Math.min(maxRecordDuration, Math.max(1, encoded.duration || durationSec));
    const waveform =
      encoded.waveform && encoded.waveform.length > 0
        ? encoded.waveform
        : prevPreviewWaveform.length > 0
          ? [...prevPreviewWaveform]
          : undefined;

    revokePreviewUrl(prevPreviewUrl);
    resetRecorderInternals(true);
    emit(idleSnapshot);

    await handler.send([
      {
        type: 'record',
        data: silkBytes,
        duration: finalDuration,
        ...(waveform ? { waveform } : {}),
      },
    ]);
    handler.focus?.();
  } catch (error) {
    if (token !== generation) return;
    emit({
      phase: 'error',
      peer: targetPeer,
      duration: durationSec,
      reachedLimit: snapshot.reachedLimit,
      levels: emptyLevels,
      previewUrl: prevPreviewUrl,
      previewWaveform: prevPreviewWaveform,
      error: errorMessage(error),
      canOpenSettings: false,
    });
  }
}

/** Opens the OS microphone privacy settings page when supported. */
export async function openMicrophonePrivacySettings(): Promise<void> {
  await shellClient.media.openMicrophoneSettings.mutate({});
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return snapshot;
}

/** Subscribes a component to the global single-instance microphone recorder state. */
export function useVoiceRecorder(): VoiceRecorderSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot);
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => cancelVoiceRecording());
}
