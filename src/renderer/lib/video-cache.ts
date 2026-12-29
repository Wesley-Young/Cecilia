import { coreClient, queryClient, type ShellOutputs, shell, shellClient } from '@/lib/rpc';

export type CachedVideo = NonNullable<ShellOutputs['media']['videoCached']>;
export type SaveVideoResult = ShellOutputs['media']['saveVideo'];

export interface VideoDownloadProgress {
  received: number;
  total: number;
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

interface VideoLoadOptions {
  signal?: AbortSignal;
  onProgress?: (progress: VideoDownloadProgress) => void;
}

export type PlaybackSource = CachedVideo | { src: string; remote: true };

export function ensureVideoCached(fileId: string, options: VideoLoadOptions = {}): Promise<CachedVideo> {
  return resolveVideo(fileId, options, false);
}

export function resolveVideo(fileId: string, options: VideoLoadOptions, stream: false): Promise<CachedVideo>;
export function resolveVideo(fileId: string, options: VideoLoadOptions, stream: boolean): Promise<PlaybackSource>;
export async function resolveVideo(
  fileId: string,
  options: VideoLoadOptions,
  stream: boolean,
): Promise<PlaybackSource> {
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

  if (stream && /^https?:\/\//i.test(remoteUrl)) {
    const url = new URL(remoteUrl);
    if (url.protocol === 'https:' || url.hostname.endsWith('.qq.com')) {
      url.protocol = 'https:';
      return { src: url.href, remote: true };
    }
  }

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
export async function openVideoExternal(
  fileId: string,
  options: { signal?: AbortSignal; onProgress?: (progress: VideoDownloadProgress) => void } = {},
): Promise<void> {
  await ensureVideoCached(fileId, options);
  const accountId = await activeAccountId();
  await shellClient.media.openVideoExternal.mutate({ accountId, fileId });
}

/** Ensures the video is cached locally, then opens the native Save dialog to export a copy. */
export async function saveVideoFile(
  fileId: string,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: VideoDownloadProgress) => void;
    suggestedName?: string;
  } = {},
): Promise<SaveVideoResult> {
  await ensureVideoCached(fileId, options);
  const accountId = await activeAccountId();
  return shellClient.media.saveVideo.mutate({
    accountId,
    fileId,
    ...(options.suggestedName ? { suggestedName: options.suggestedName } : {}),
  });
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}
