import type { CollectionFileInfo } from '@acidify/cecilia-core/model/collection';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { fileDownloadKey } from '@acidify/cecilia-core/model/segment';
import { useCallback, useSyncExternalStore } from 'react';

import { coreClient, type ShellOutputs, shellClient } from '@/lib/rpc';

export type DownloadResult = ShellOutputs['downloads']['start'];

interface PendingDownload {
  phase: 'resolving' | 'started';
  controller: AbortController;
  promise: Promise<DownloadResult>;
}

const pendingDownloads = new Map<string, PendingDownload>();
const listeners = new Map<string, Set<() => void>>();

const downloadCompoundKey = (accountId: string, key: string) => `${accountId}\0${key}`;

function notify(compoundKey: string) {
  const bucket = listeners.get(compoundKey);
  if (!bucket) return;
  for (const listener of bucket) listener();
}

function subscribe(compoundKey: string, listener: () => void) {
  let bucket = listeners.get(compoundKey);
  if (!bucket) {
    bucket = new Set();
    listeners.set(compoundKey, bucket);
  }
  bucket.add(listener);
  return () => {
    bucket.delete(listener);
    if (bucket.size === 0) listeners.delete(compoundKey);
  };
}

/**
 * Whether a download initiated from this window is currently resolving its URL or waiting for the main process
 * download call to finish. Survives component unmounts and conversation switches.
 */
export function usePendingDownload(accountId: string | null, key: string | undefined): boolean {
  const compoundKey = accountId && key ? downloadCompoundKey(accountId, key) : null;
  return useSyncExternalStore(
    useCallback((listener) => (compoundKey ? subscribe(compoundKey, listener) : () => {}), [compoundKey]),
    () => (compoundKey ? pendingDownloads.has(compoundKey) : false),
  );
}

/** Aborts all renderer-side URL resolution tasks (called on account switch or MessagePort reconnect). */
export function clearPendingDownloads() {
  if (pendingDownloads.size === 0) return;
  const keys = [...pendingDownloads.keys()];
  for (const entry of pendingDownloads.values()) {
    entry.controller.abort();
  }
  pendingDownloads.clear();
  for (const key of keys) notify(key);
}

function runTrackedDownload(
  accountId: string,
  key: string,
  resolveLink: () => Promise<{ url: string; cookie?: string | undefined }>,
  startMain: (link: { url: string; cookie?: string | undefined }) => Promise<DownloadResult>,
): Promise<DownloadResult> {
  const compoundKey = downloadCompoundKey(accountId, key);
  const existing = pendingDownloads.get(compoundKey);
  if (existing) return existing.promise;

  const controller = new AbortController();
  const entry: PendingDownload = {
    phase: 'resolving',
    controller,
    promise: Promise.resolve({ status: 'cancelled' }),
  };

  const promise = (async (): Promise<DownloadResult> => {
    try {
      let link: { url: string; cookie?: string | undefined };
      try {
        link = await resolveLink();
      } catch (error) {
        if (controller.signal.aborted) return { status: 'cancelled' };
        throw error;
      }
      if (controller.signal.aborted) return { status: 'cancelled' };

      entry.phase = 'started';
      const result = await startMain(link);
      return controller.signal.aborted ? { status: 'cancelled' } : result;
    } finally {
      if (pendingDownloads.get(compoundKey) === entry) {
        pendingDownloads.delete(compoundKey);
        notify(compoundKey);
      }
    }
  })();

  entry.promise = promise;
  pendingDownloads.set(compoundKey, entry);
  notify(compoundKey);
  return promise;
}

export interface FileDownloadInput {
  accountId: string;
  peer: Peer;
  fileId: string;
  hash: string | null;
  outgoing: boolean;
  name: string;
  size: number;
}

/** Resolves a chat or group file's temporary download link and starts downloading it in the main process. */
export function startFileDownload(input: FileDownloadInput): Promise<DownloadResult> {
  const key = fileDownloadKey(input.peer, input.fileId);
  return runTrackedDownload(
    input.accountId,
    key,
    () =>
      coreClient.media.fileDownload.query({
        peer: input.peer,
        fileId: input.fileId,
        hash: input.hash,
        outgoing: input.outgoing,
      }),
    (link) =>
      shellClient.downloads.start.mutate({
        accountId: input.accountId,
        peer: input.peer,
        fileId: input.fileId,
        name: input.name,
        size: input.size,
        url: link.url,
        ...(link.cookie ? { cookie: link.cookie } : {}),
      }),
  );
}

export interface CollectionFileDownloadInput {
  accountId: string;
  cid: string;
  key: string;
  fileInfo: CollectionFileInfo;
}

/** Resolves a QQ Collection file's download link and starts downloading it in the main process. */
export function startCollectionDownload(input: CollectionFileDownloadInput): Promise<DownloadResult> {
  return runTrackedDownload(
    input.accountId,
    input.key,
    () =>
      coreClient.collections.fileDownloadUrl.mutate({
        cid: input.cid,
        fileInfo: input.fileInfo,
      }),
    (link) =>
      shellClient.downloads.startCollection.mutate({
        accountId: input.accountId,
        cid: input.cid,
        fileId: input.fileInfo.fid,
        name: input.fileInfo.name || input.fileInfo.fid,
        size: input.fileInfo.size,
        url: link.url,
        ...(link.cookie ? { cookie: link.cookie } : {}),
      }),
  );
}

/**
 * Cancels an in-flight download, handling both the pre-start URL resolution phase in the renderer and the active
 * transfer in the main process.
 */
export async function cancelDownload(accountId: string, key: string): Promise<void> {
  const compoundKey = downloadCompoundKey(accountId, key);
  const pending = pendingDownloads.get(compoundKey);
  if (pending) {
    pending.controller.abort();
    pendingDownloads.delete(compoundKey);
    notify(compoundKey);
    if (pending.phase === 'resolving') return;
  }
  await shellClient.downloads.cancel.mutate({ accountId, key });
}
