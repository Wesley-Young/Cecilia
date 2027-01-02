import { queryOptions } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';

import { coreClient, type ImageCacheProgressUpdate, queryClient, shell, shellClient } from '@/lib/rpc';

/** Image URLs expire; one this old is fetched again the next time it is shown. */
export const imageUrlLifetime = 30 * 60 * 1000;

/** Prefix of every query made by `chatImageOptions`. */
export const chatImageKey = ['chat-image'] as const;

/** Routes Qzone / group-album CDN image URLs through the main-process `/qzone-media` proxy while leaving `data:` URIs intact. */
export function qzoneMediaUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('data:image/')) return rawUrl;
  return `/qzone-media?url=${encodeURIComponent(rawUrl)}`;
}

export interface ChatImageProgress {
  phase: 'queued' | 'downloading';
  received: number;
  total: number;
}

const progressByFileId = new Map<string, ChatImageProgress>();
const listenersByFileId = new Map<string, Set<() => void>>();
/** One-shot `fileId`s whose next `imageUrl` fetch should bypass any cached `rkey` template. */
const pendingRefreshFileIds = new Set<string>();
const rkeyParamPattern = /[?&]rkey=[^&#]+/;

function abortError() {
  return new DOMException('Aborted', 'AbortError');
}

function hasRKeyParam(url: string) {
  return /^https?:\/\//.test(url) && rkeyParamPattern.test(url);
}

function notifyFileId(fileId: string) {
  const listeners = listenersByFileId.get(fileId);
  if (!listeners) return;
  for (const listener of listeners) listener();
}

function subscribeFileId(fileId: string, listener: () => void) {
  let set = listenersByFileId.get(fileId);
  if (!set) {
    set = new Set();
    listenersByFileId.set(fileId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listenersByFileId.delete(fileId);
  };
}

const noopSubscribe = () => () => {};

/** Applies a live queue/download progress update pushed from the main process `ImageCache`. */
export function applyImageCacheProgress(update: ImageCacheProgressUpdate) {
  const activeId = queryClient.getQueryData(shell.accounts.state.queryKey())?.activeId;
  if (activeId && update.accountId !== activeId) return;
  if (update.phase === 'done') {
    for (const fileId of update.fileIds) {
      if (!progressByFileId.delete(fileId)) continue;
      notifyFileId(fileId);
    }
    return;
  }
  const next: ChatImageProgress = {
    phase: update.phase,
    received: update.received,
    total: update.total,
  };
  for (const fileId of update.fileIds) {
    progressByFileId.set(fileId, next);
    notifyFileId(fileId);
  }
}

/** Drops all transient image download progress entries on account switch or logout. */
export function clearImageCacheProgress() {
  if (progressByFileId.size === 0) return;
  const affected = [...progressByFileId.keys()];
  progressByFileId.clear();
  for (const fileId of affected) notifyFileId(fileId);
}

/** Subscribes to the live download progress of a single chat image `fileId`, re-rendering only that image. */
export function useChatImageProgress(fileId: string | undefined): ChatImageProgress | undefined {
  const subscribe = useCallback(
    (listener: () => void) => (fileId ? subscribeFileId(fileId, listener) : noopSubscribe()),
    [fileId],
  );
  return useSyncExternalStore(subscribe, () => (fileId ? progressByFileId.get(fileId) : undefined));
}

/** Marks `fileId` so its next remote URL lookup bypasses any cached `rkey` template. */
export function markChatImageRefresh(fileId: string) {
  pendingRefreshFileIds.add(fileId);
}

/** Resets a failed or broken chat image query back to pending so it fetches a fresh URL and retries caching. */
export function retryChatImage(fileId: string): Promise<void> {
  pendingRefreshFileIds.add(fileId);
  return queryClient.resetQueries({ queryKey: [...chatImageKey, fileId], exact: true });
}

async function activeAccountId() {
  const cached = queryClient.getQueryData(shell.accounts.state.queryKey())?.activeId;
  if (cached) return cached;
  const fresh = (await queryClient.fetchQuery(shell.accounts.state.queryOptions())).activeId;
  if (!fresh) throw new Error('尚未选择账号');
  return fresh;
}

/**
 * Where to show the image of a message from. The main process keeps every image it has fetched, so the server is
 * asked for an address only the first time; an image that cannot be kept is shown from the server as before.
 * Passes `signal` through so images scrolled out of view cancel queued/in-flight downloads, and refreshes a stale
 * cached `rkey` once if the CDN rejects the synthesized URL.
 */
async function resolveChatImage(fileId: string, signal?: AbortSignal) {
  if (signal?.aborted) throw abortError();
  const accountId = await activeAccountId();
  if (signal?.aborted) throw abortError();
  const cached = await shellClient.media.imageCached.query({ accountId, fileId }, { signal });
  if (cached) return cached.src;
  if (signal?.aborted) throw abortError();

  const forceRefresh = pendingRefreshFileIds.delete(fileId);
  const url = await coreClient.media.imageUrl.query(forceRefresh ? { fileId, refresh: true } : { fileId }, { signal });
  if (signal?.aborted) throw abortError();
  // Not a server address: an image sent from here that the server does not hold yet comes as a data URL.
  if (!/^https?:/.test(url)) return url;

  try {
    return (await shellClient.media.cacheImage.mutate({ accountId, fileId, url }, { signal })).src;
  } catch (error) {
    if (signal?.aborted) throw error;
    if (!forceRefresh && hasRKeyParam(url)) {
      try {
        const freshUrl = await coreClient.media.imageUrl.query({ fileId, refresh: true }, { signal });
        if (signal?.aborted) throw abortError();
        if (!/^https?:/.test(freshUrl)) return freshUrl;
        if (freshUrl !== url) {
          try {
            return (await shellClient.media.cacheImage.mutate({ accountId, fileId, url: freshUrl }, { signal })).src;
          } catch (retryError) {
            if (signal?.aborted) throw retryError;
            return freshUrl;
          }
        }
      } catch (refreshError) {
        if (signal?.aborted) throw refreshError;
      }
    }
    return url;
  }
}

/** The address a chat image is shown from, by the `fileId` of its segment. */
export const chatImageOptions = (fileId: string) =>
  queryOptions({
    queryKey: [...chatImageKey, fileId],
    queryFn: ({ signal }) => resolveChatImage(fileId, signal),
    staleTime: imageUrlLifetime,
  });

/** How long a prepared image is kept decoded, for the message that shows it to mount, in ms. */
const preparedLifetime = 5_000;

/** Decoded images by `fileId`. Holding the element keeps Chromium from dropping what it has decoded. */
const preparedImages = new Map<string, { image: HTMLImageElement; timer: ReturnType<typeof setTimeout> }>();
let preparedEpoch = 0;

/** Drops all pre-decoded chat images and their expiry timers on account switch or logout. */
export function clearPreparedChatImages(): void {
  preparedEpoch += 1;
  for (const entry of preparedImages.values()) clearTimeout(entry.timer);
  preparedImages.clear();
}

/** Loads and decodes an image ahead of the message that shows it, so that it paints along with the message. */
export async function prepareChatImage(fileId: string): Promise<void> {
  const epoch = preparedEpoch;
  const image = new Image();
  image.src = await queryClient.fetchQuery(chatImageOptions(fileId));
  await image.decode();
  if (epoch !== preparedEpoch) return;
  const existing = preparedImages.get(fileId);
  if (existing) clearTimeout(existing.timer);
  const timer = setTimeout(() => {
    if (preparedImages.get(fileId)?.image === image) preparedImages.delete(fileId);
  }, preparedLifetime);
  preparedImages.set(fileId, { image, timer });
}

export const isChatImagePrepared = (fileId: string): boolean => preparedImages.has(fileId);
