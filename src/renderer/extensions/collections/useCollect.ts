import type { CollectImageInput } from '@acidify/cecilia-core/model/collection';
import { toast } from '@heroui/react';
import { useMutation } from '@tanstack/react-query';

import { core, coreClient, errorMessage } from '@/lib/rpc';
import { invalidateCollectionsQueries } from './state';

const settledToastTimeoutMs = 4_000;

export type CollectImageTarget = Extract<CollectImageInput, { type: 'image' | 'market-face' }>;

const pendingImageTargets = new Set<string>();

function collectImageTargetKey(target: CollectImageTarget): string {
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
 * once the request settles.
 */
export async function runWithCollectToast(task: () => Promise<{ cid: string }>): Promise<void> {
  const toastId = toast('正在收藏…', { isLoading: true, timeout: 0 });
  try {
    const result = await task();
    invalidateCollectionsQueries(result.cid);
    settleCollectToast(toastId, '已添加到收藏', 'default');
  } catch (error) {
    settleCollectToast(toastId, errorMessage(error), 'danger');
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

/**
 * Collects selected chat messages into QQ Collections with an immediate loading toast that updates in place on
 * completion or failure.
 */
export function useCollectMessages(options?: { onSuccess?: () => void }) {
  return useMutation(
    core.collections.collectMessages.mutationOptions({
      onMutate: () => ({
        toastId: toast('正在收藏…', { isLoading: true, timeout: 0 }),
      }),
      onSuccess: (result, _variables, context) => {
        invalidateCollectionsQueries(result.cid);
        options?.onSuccess?.();
        settleCollectToast(context?.toastId, '已添加到收藏', 'default');
      },
      onError: (error, _variables, context) => {
        settleCollectToast(context?.toastId, errorMessage(error), 'danger');
      },
    }),
  );
}
