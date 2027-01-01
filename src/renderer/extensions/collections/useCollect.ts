import type { CollectImageInput } from '@acidify/cecilia-core/model/collection';
import { toast } from '@heroui/react';

import { coreClient, errorMessage } from '@/lib/rpc';
import { invalidateCollectionsQueries } from './state';

const settledToastTimeoutMs = 4_000;

export type CollectImageTarget = Extract<CollectImageInput, { type: 'image' | 'market-face' }>;

const pendingImageTargets = new Set<string>();

function collectImageTargetKey(target: CollectImageTarget) {
  return target.type === 'image' ? `image:${target.fileId}` : `market-face:${target.emojiId}`;
}

function settleCollectToast(toastId: string | undefined, message: string, variant: 'default' | 'danger') {
  if (toastId) {
    toast.update(toastId, message, {
      isLoading: false,
      variant,
      timeout: settledToastTimeoutMs,
    });
  } else if (variant === 'danger') {
    toast.danger(message);
  } else {
    toast(message);
  }
}

/**
 * Runs an imperative collection request while showing a loading toast in the top-right corner that updates in place
 * once the request settles. Returns `true` when the request succeeded.
 */
export async function runWithCollectToast(task: () => Promise<{ cid: string }>): Promise<boolean> {
  const toastId = toast('正在收藏…', { isLoading: true, timeout: 0 });
  try {
    const result = await task();
    invalidateCollectionsQueries(result.cid);
    settleCollectToast(toastId, '已添加到收藏', 'default');
    return true;
  } catch (error) {
    settleCollectToast(toastId, errorMessage(error), 'danger');
    return false;
  }
}

/**
 * Adds a chat image or market face to QQ Collections, deduplicating concurrent requests for the same target and
 * showing a loading toast that updates in place once the upload settles.
 */
export async function collectImageWithToast(target: CollectImageTarget): Promise<void> {
  const key = collectImageTargetKey(target);
  if (pendingImageTargets.has(key)) return;
  pendingImageTargets.add(key);
  try {
    await runWithCollectToast(() => coreClient.collections.collectImage.mutate(target));
  } finally {
    pendingImageTargets.delete(key);
  }
}
