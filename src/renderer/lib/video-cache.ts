import { TRPCClientError } from '@trpc/client';

import { coreClient, queryClient, type ShellOutputs, shell, shellClient } from '@/lib/rpc';

export type CachedVideo = NonNullable<ShellOutputs['media']['videoCached']>;
export type SaveVideoResult = ShellOutputs['media']['saveVideo'];

export interface VideoDownloadProgress {
  received: number;
  total: number;
}

export type VideoPlaybackSource =
  | ({ kind: 'cached' } & CachedVideo)
  | {
      kind: 'stream';
      token: string;
      src: string;
      mimeType: string;
      size: number;
    };

interface VideoLoadOptions {
  signal?: AbortSignal;
  onProgress?: (progress: VideoDownloadProgress) => void;
}

const maxCachedVideos = 64;
const cachedVideos = new Map<string, CachedVideo>();

function getRemembered(fileId: string): CachedVideo | undefined {
  const entry = cachedVideos.get(fileId);
  if (!entry) return undefined;
  cachedVideos.delete(fileId);
  cachedVideos.set(fileId, entry);
  return entry;
}

function remember(fileId: string, entry: CachedVideo) {
  cachedVideos.delete(fileId);
  cachedVideos.set(fileId, entry);
  while (cachedVideos.size > maxCachedVideos) {
    const oldestKey = cachedVideos.keys().next().value;
    if (oldestKey === undefined) break;
    cachedVideos.delete(oldestKey);
  }
}

async function activeAccountId(): Promise<string> {
  const cached = queryClient.getQueryData(shell.accounts.state.queryKey())?.activeId;
  if (cached) return cached;
  const fresh = (await queryClient.fetchQuery(shell.accounts.state.queryOptions())).activeId;
  if (!fresh) throw new Error('尚未选择账号');
  return fresh;
}

function subscribeCacheVideo(
  accountId: string,
  fileId: string,
  url: string,
  options: { signal?: AbortSignal; onProgress?: (progress: VideoDownloadProgress) => void },
): Promise<CachedVideo> {
  const { signal, onProgress } = options;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    let settled = false;
    let subscription: { unsubscribe: () => void } | undefined;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      subscription?.unsubscribe();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    subscription = shellClient.media.cacheVideo.subscribe(
      { accountId, fileId, url },
      {
        onData(event) {
          if (settled) return;
          if (event.type === 'progress') {
            onProgress?.({ received: event.received, total: event.total });
            return;
          }
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          subscription?.unsubscribe();
          resolve({ src: event.src, mimeType: event.mimeType, size: event.size });
        },
        onError(error) {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          reject(error);
        },
        onComplete() {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          reject(new Error('视频下载中断'));
        },
      },
    );
  });
}

/** Clears the in-memory video cache map (called on logout or account switches). */
export function clearVideoCache() {
  cachedVideos.clear();
}

/** Drops one entry from the in-memory map so the next load re-checks disk or re-fetches from the server. */
export function forgetVideoCacheEntry(fileId: string) {
  cachedVideos.delete(fileId);
}

/** Releases an active main-process progressive stream session (fire-and-forget). */
export function releaseVideoStream(token: string) {
  void shellClient.media.releaseVideoStream.mutate({ token }).catch(() => undefined);
}

/**
 * Resolves a playable video source: returns the local `/video/` URL on cache hit, or starts a main-process
 * progressive cache download and returns `/video-stream/<token>` as soon as headers and initial bytes arrive so
 * playback starts immediately while the file caches to disk. Falls back to full download progress when the upstream
 * omits `Content-Length`, and transparently refreshes an expired `rkey` once.
 */
export async function prepareVideoPlayback(
  fileId: string,
  options: VideoLoadOptions = {},
): Promise<VideoPlaybackSource> {
  const { signal, onProgress } = options;
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const inMemory = getRemembered(fileId);
  if (inMemory) return { kind: 'cached', ...inMemory };

  const accountId = await activeAccountId();
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const onDisk = await shellClient.media.videoCached.query({ accountId, fileId }, { signal });
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (onDisk) {
    remember(fileId, onDisk);
    return { kind: 'cached', ...onDisk };
  }

  let resolvedUrl = await coreClient.media.videoUrl.query({ fileId }, { signal });
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  let prepared: ShellOutputs['media']['prepareVideoStream'];
  try {
    prepared = await shellClient.media.prepareVideoStream.mutate({ accountId, fileId, url: resolvedUrl }, { signal });
  } catch (error) {
    if (signal?.aborted || !/^https?:\/\//.test(resolvedUrl) || !/[?&]rkey=[^&#]+/.test(resolvedUrl)) throw error;
    const freshUrl = await coreClient.media.videoUrl.query({ fileId, refresh: true }, { signal });
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (freshUrl === resolvedUrl) throw error;
    resolvedUrl = freshUrl;
    prepared = await shellClient.media.prepareVideoStream.mutate({ accountId, fileId, url: freshUrl }, { signal });
  }

  if (signal?.aborted) {
    if (prepared.mode === 'stream') releaseVideoStream(prepared.token);
    throw new DOMException('Aborted', 'AbortError');
  }

  if (prepared.mode === 'cached') {
    const cached: CachedVideo = { src: prepared.src, mimeType: prepared.mimeType, size: prepared.size };
    remember(fileId, cached);
    return { kind: 'cached', ...cached };
  }

  if (prepared.mode === 'stream') {
    return {
      kind: 'stream',
      token: prepared.token,
      src: prepared.src,
      mimeType: prepared.mimeType,
      size: prepared.size,
    };
  }

  // Upstream did not supply a usable Content-Length; coalesce onto the already-running download with progress events.
  const stored = await subscribeCacheVideo(accountId, fileId, resolvedUrl, { signal, onProgress });
  remember(fileId, stored);
  return { kind: 'cached', ...stored };
}

/**
 * Resolves a video's local `/video/...` URL, hitting memory and disk caches first and otherwise fetching a fresh
 * temporary download URL from the account process and streaming it into the main-process cache with progress events.
 */
export async function ensureVideoCached(fileId: string, options: VideoLoadOptions = {}): Promise<CachedVideo> {
  const { signal, onProgress } = options;
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const inMemory = getRemembered(fileId);
  if (inMemory) return inMemory;

  const accountId = await activeAccountId();
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const onDisk = await shellClient.media.videoCached.query({ accountId, fileId }, { signal });
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (onDisk) {
    remember(fileId, onDisk);
    return onDisk;
  }

  const remoteUrl = await coreClient.media.videoUrl.query({ fileId }, { signal });
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  let stored: CachedVideo;
  try {
    stored = await subscribeCacheVideo(accountId, fileId, remoteUrl, { signal, onProgress });
  } catch (error) {
    if (signal?.aborted || !/^https?:\/\//.test(remoteUrl) || !/[?&]rkey=[^&#]+/.test(remoteUrl)) throw error;
    const freshUrl = await coreClient.media.videoUrl.query({ fileId, refresh: true }, { signal });
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (freshUrl === remoteUrl) throw error;
    stored = await subscribeCacheVideo(accountId, fileId, freshUrl, { signal, onProgress });
  }
  remember(fileId, stored);
  return stored;
}

/** Ensures the video is cached locally, then launches it in the OS default media player. */
export async function openVideoExternal(fileId: string, options: VideoLoadOptions = {}): Promise<void> {
  await ensureVideoCached(fileId, options);
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const accountId = await activeAccountId();
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  await shellClient.media.openVideoExternal.mutate({ accountId, fileId });
}

function isPayloadTooLarge(error: unknown): boolean {
  if (!(error instanceof TRPCClientError)) return false;
  const data = error.data as { code?: string } | undefined;
  return data?.code === 'PAYLOAD_TOO_LARGE';
}

function subscribeSaveVideoDirect(
  accountId: string,
  fileId: string,
  url: string,
  options: VideoLoadOptions & { suggestedName?: string },
): Promise<SaveVideoResult> {
  const { signal, onProgress, suggestedName } = options;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    let settled = false;
    let subscription: { unsubscribe: () => void } | undefined;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      subscription?.unsubscribe();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    subscription = shellClient.media.saveVideoDirect.subscribe(
      {
        accountId,
        fileId,
        url,
        ...(suggestedName ? { suggestedName } : {}),
      },
      {
        onData(event) {
          if (settled) return;
          if (event.type === 'progress') {
            onProgress?.({ received: event.received, total: event.total });
            return;
          }
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          subscription?.unsubscribe();
          resolve(event.fileName ? { saved: event.saved, fileName: event.fileName } : { saved: event.saved });
        },
        onError(error) {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          reject(error);
        },
        onComplete() {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          reject(new Error('视频保存中断'));
        },
      },
    );
  });
}

/** Ensures the video is cached locally (or streams directly when oversized), then exports a copy via Save dialog. */
export async function saveVideoFile(
  fileId: string,
  options: VideoLoadOptions & { suggestedName?: string } = {},
): Promise<SaveVideoResult> {
  try {
    await ensureVideoCached(fileId, options);
  } catch (error) {
    if (!isPayloadTooLarge(error) || options.signal?.aborted) throw error;
    const accountId = await activeAccountId();
    if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const remoteUrl = await coreClient.media.videoUrl.query({ fileId }, { signal: options.signal });
    if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    return subscribeSaveVideoDirect(accountId, fileId, remoteUrl, options);
  }
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const accountId = await activeAccountId();
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  return shellClient.media.saveVideo.mutate({
    accountId,
    fileId,
    ...(options.suggestedName ? { suggestedName: options.suggestedName } : {}),
  });
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}
