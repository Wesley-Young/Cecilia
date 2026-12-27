import { useSyncExternalStore } from 'react';

import { coreClient, queryClient, shell, shellClient } from '@/lib/rpc';

export type VoiceStatus = 'idle' | 'loading' | 'playing' | 'paused';

export interface VoicePlaybackState {
  /** Stable id of the currently active voice bubble, or null when idle. */
  activeId: string | null;
  status: VoiceStatus;
  /** Current playback position in seconds. */
  currentTime: number;
  /** Audio duration in seconds; 0 when unknown. */
  duration: number;
}

const idleState: VoicePlaybackState = {
  activeId: null,
  status: 'idle',
  currentTime: 0,
  duration: 0,
};

const maxCachedUrls = 64;

const listeners = new Set<() => void>();
const urlCache = new Map<string, string>();
let state: VoicePlaybackState = idleState;
let audio: HTMLAudioElement | undefined;
let rafId: number | undefined;
/** Incremented on every track switch or stop so stale async loads bail out cleanly. */
let generation = 0;

function emit(next: VoicePlaybackState) {
  if (
    state.activeId === next.activeId &&
    state.status === next.status &&
    state.currentTime === next.currentTime &&
    state.duration === next.duration
  ) {
    return;
  }
  state = next;
  for (const listener of listeners) listener();
}

function stopTicker() {
  if (rafId !== undefined) {
    cancelAnimationFrame(rafId);
    rafId = undefined;
  }
}

function startTicker() {
  stopTicker();
  const tick = () => {
    if (!audio || state.status !== 'playing') {
      rafId = undefined;
      return;
    }
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : state.duration;
    emit({
      ...state,
      currentTime: Math.min(audio.currentTime, duration || audio.currentTime),
      duration,
    });
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

function getAudio(): HTMLAudioElement {
  if (audio) return audio;
  const element = new Audio();
  element.preload = 'auto';
  element.addEventListener('loadedmetadata', () => {
    if (state.activeId === null) return;
    if (Number.isFinite(element.duration) && element.duration > 0) {
      emit({ ...state, duration: element.duration });
    }
  });
  element.addEventListener('ended', () => {
    stopTicker();
    emit(idleState);
  });
  element.addEventListener('error', () => {
    stopTicker();
    if (state.status === 'playing' || state.status === 'paused') {
      emit(idleState);
    }
  });
  element.addEventListener('pause', () => {
    stopTicker();
    if (state.status === 'playing' && !element.ended) {
      emit({ ...state, status: 'paused', currentTime: element.currentTime });
    }
  });
  element.addEventListener('play', () => {
    if (state.activeId === null) return;
    const duration = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : state.duration;
    emit({ ...state, status: 'playing', currentTime: element.currentTime, duration });
    startTicker();
  });
  audio = element;
  return element;
}

function getCachedUrl(fileId: string): string | undefined {
  const url = urlCache.get(fileId);
  if (!url) return undefined;
  // Refresh LRU order.
  urlCache.delete(fileId);
  urlCache.set(fileId, url);
  return url;
}

function rememberUrl(fileId: string, url: string) {
  urlCache.delete(fileId);
  urlCache.set(fileId, url);
  while (urlCache.size > maxCachedUrls) {
    const oldestKey = urlCache.keys().next().value;
    if (oldestKey === undefined) break;
    urlCache.delete(oldestKey);
  }
}

async function activeAccountId(): Promise<string> {
  const cached = queryClient.getQueryData(shell.accounts.state.queryKey())?.activeId;
  if (cached) return cached;
  const fresh = (await queryClient.fetchQuery(shell.accounts.state.queryOptions())).activeId;
  if (!fresh) throw new Error('尚未选择账号');
  return fresh;
}

async function resolveAudioUrl(fileId: string): Promise<string> {
  const inMemory = getCachedUrl(fileId);
  if (inMemory) return inMemory;
  const accountId = await activeAccountId();
  const cached = await shellClient.media.voiceCached.query({ accountId, fileId });
  if (cached) {
    rememberUrl(fileId, cached.src);
    return cached.src;
  }
  const remoteUrl = await coreClient.media.recordUrl.query({ fileId });
  let stored: { src: string };
  try {
    stored = await shellClient.media.cacheVoice.mutate({ accountId, fileId, url: remoteUrl });
  } catch (error) {
    if (!/^https?:\/\//.test(remoteUrl) || !/[?&]rkey=[^&#]+/.test(remoteUrl)) throw error;
    const freshUrl = await coreClient.media.recordUrl.query({ fileId, refresh: true });
    if (freshUrl === remoteUrl) throw error;
    stored = await shellClient.media.cacheVoice.mutate({ accountId, fileId, url: freshUrl });
  }
  rememberUrl(fileId, stored.src);
  return stored.src;
}

function sniffNativeAudioMime(base64: string): string | undefined {
  let bytes: Uint8Array;
  try {
    const sample = atob(base64.slice(0, 64));
    bytes = new Uint8Array(sample.length);
    for (let i = 0; i < sample.length; i += 1) bytes[i] = sample.charCodeAt(i);
  } catch {
    return undefined;
  }
  if (bytes.byteLength < 4) return undefined;
  // OggS
  if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) return 'audio/ogg';
  // ID3 or MPEG frame sync (MP3)
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
    (bytes[0] === 0xff && (bytes[1] === 0xfb || bytes[1] === 0xf3 || bytes[1] === 0xf2))
  ) {
    return 'audio/mpeg';
  }
  // ISO BMFF / M4A (`....ftyp`)
  if (bytes.byteLength >= 8 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    return 'audio/mp4';
  }
  // WebM / Matroska
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'audio/webm';
  return undefined;
}

async function resolveCollectionAudioUrl(cid: string, knownDataBase64?: string): Promise<string> {
  const cacheKey = `collection-audio:${cid}`;
  const inMemory = getCachedUrl(cacheKey);
  if (inMemory) return inMemory;
  const accountId = await activeAccountId();
  const cached = await shellClient.media.voiceCached.query({ accountId, fileId: cacheKey });
  if (cached) {
    rememberUrl(cacheKey, cached.src);
    return cached.src;
  }
  let dataBase64 = knownDataBase64?.trim() ?? '';
  if (!dataBase64) {
    const full = await coreClient.collections.detail.query({ cid });
    dataBase64 = full?.content?.audio?.dataBase64?.trim() ?? '';
  }
  if (!dataBase64) throw new Error('该语音收藏暂无可播放的音频数据');

  const nativeMime = sniffNativeAudioMime(dataBase64);
  if (nativeMime) {
    const dataUrl = `data:${nativeMime};base64,${dataBase64}`;
    rememberUrl(cacheKey, dataUrl);
    return dataUrl;
  }

  const stored = await shellClient.media.cacheVoice.mutate({
    accountId,
    fileId: cacheKey,
    url: `data:application/octet-stream;base64,${dataBase64}`,
  });
  rememberUrl(cacheKey, stored.src);
  return stored.src;
}

function waitForMetadata(element: HTMLAudioElement): Promise<void> {
  if (element.readyState >= HTMLMediaElement.HAVE_METADATA && Number.isFinite(element.duration)) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      element.removeEventListener('loadedmetadata', onReady);
      element.removeEventListener('error', onError);
    };
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('语音音频加载失败'));
    };
    element.addEventListener('loadedmetadata', onReady, { once: true });
    element.addEventListener('error', onError, { once: true });
  });
}

async function startTrackWithResolver(
  id: string,
  hintDuration: number,
  resolveUrl: () => Promise<string>,
): Promise<void> {
  const token = ++generation;
  stopTicker();
  if (audio) {
    audio.pause();
  }
  const safeHint = Number.isFinite(hintDuration) && hintDuration > 0 ? hintDuration : 0;
  emit({ activeId: id, status: 'loading', currentTime: 0, duration: safeHint });

  let url: string;
  try {
    url = await resolveUrl();
  } catch (error) {
    if (token === generation) emit(idleState);
    throw error;
  }
  if (token !== generation) return;

  const element = getAudio();
  if (element.src !== url) {
    element.src = url;
    element.load();
  }

  try {
    await waitForMetadata(element);
    if (token !== generation) return;
    const duration = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : safeHint;
    element.currentTime = 0;
    emit({ activeId: id, status: 'loading', currentTime: 0, duration });
    await element.play();
  } catch (error) {
    if (token === generation) {
      stopTicker();
      emit(idleState);
    }
    throw error;
  }
}

/** Stops any active playback and resets state to idle. */
export function stopVoicePlayback() {
  generation += 1;
  stopTicker();
  if (audio) {
    audio.pause();
    audio.currentTime = 0;
  }
  emit(idleState);
}

/** Stops playback and clears the in-memory voice URL map (for logout or account switches). */
export function clearVoiceCache() {
  stopVoicePlayback();
  if (audio) {
    audio.removeAttribute('src');
    audio.load();
  }
  urlCache.clear();
}

async function toggleTrack(id: string, hintDuration: number, resolveUrl: () => Promise<string>): Promise<void> {
  if (state.activeId === id) {
    if (state.status === 'loading') {
      stopVoicePlayback();
      return;
    }
    const element = getAudio();
    if (state.status === 'playing') {
      element.pause();
      return;
    }
    if (state.status === 'paused') {
      await element.play();
      return;
    }
  }
  await startTrackWithResolver(id, hintDuration, resolveUrl);
}

/** Plays, pauses, or resumes a voice bubble; starting a new one stops any previously playing voice. */
export function toggleVoicePlayback(id: string, fileId: string, hintDuration: number): Promise<void> {
  return toggleTrack(id, hintDuration, () => resolveAudioUrl(fileId));
}

/** Plays, pauses, or resumes a QQ Collection voice item using the shared single-instance audio player. */
export function toggleCollectionVoicePlayback(
  id: string,
  cid: string,
  hintDuration: number,
  knownDataBase64?: string,
): Promise<void> {
  return toggleTrack(id, hintDuration, () => resolveCollectionAudioUrl(cid, knownDataBase64));
}

/** Seeks the currently playing voice bubble to `ratio` (0..1). */
export function seekVoicePlayback(id: string, ratio: number) {
  if (state.activeId !== id || state.status !== 'playing') return;
  const element = getAudio();
  const duration = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : state.duration;
  if (duration <= 0) return;
  const nextTime = Math.min(1, Math.max(0, ratio)) * duration;
  element.currentTime = nextTime;
  emit({ ...state, currentTime: nextTime, duration });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): VoicePlaybackState {
  return state;
}

/** Subscribes a component to the global single-instance voice player state. */
export function useVoicePlayback(): VoicePlaybackState {
  return useSyncExternalStore(subscribe, getSnapshot);
}
