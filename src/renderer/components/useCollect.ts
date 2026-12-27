import type { CollectImageInput } from '@acidify/cecilia-core/model/collection';
import { toast } from '@heroui/react';
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';

import { invalidateCollectionsQueries } from '@/lib/collections';
import { core, errorMessage } from '@/lib/rpc';

const settledToastTimeoutMs = 4_000;

export type CollectImageTarget = Extract<CollectImageInput, { type: 'image' | 'market-face' }>;

function isSameCollectImageTarget(candidate: unknown, target: CollectImageTarget): boolean {
  if (!candidate || typeof candidate !== 'object') return false;
  const entry = candidate as Partial<CollectImageTarget>;
  if (entry.type !== target.type) return false;
  return entry.type === 'image' && target.type === 'image'
    ? entry.fileId === target.fileId
    : entry.type === 'market-face' && target.type === 'market-face' && entry.emojiId === target.emojiId;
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
 * Adds a chat image or market face to QQ Collections, immediately showing a loading toast that updates in place once
 * the upload settles (even if the viewer closes first).
 */
export function useCollectImage(target?: CollectImageTarget) {
  const queryClient = useQueryClient();
  const mutationKey = core.collections.collectImage.mutationKey();

  const isPending =
    useIsMutating({
      mutationKey,
      predicate: (mutation) => target !== undefined && isSameCollectImageTarget(mutation.state.variables, target),
    }) > 0;

  const mutation = useMutation(
    core.collections.collectImage.mutationOptions({
      onMutate: () => ({
        toastId: toast('正在收藏…', { isLoading: true, timeout: 0 }),
      }),
      onSuccess: (result, _variables, context) => {
        invalidateCollectionsQueries(result.cid);
        settleCollectToast(context?.toastId, '已添加到收藏', 'default');
      },
      onError: (error, _variables, context) => {
        settleCollectToast(context?.toastId, errorMessage(error), 'danger');
      },
    }),
  );

  const mutate = (next: CollectImageTarget) => {
    const alreadyPending =
      queryClient.isMutating({
        mutationKey,
        predicate: (entry) => isSameCollectImageTarget(entry.state.variables, next),
      }) > 0;
    if (alreadyPending) return;
    mutation.mutate(next);
  };

  return { mutate, isPending };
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
