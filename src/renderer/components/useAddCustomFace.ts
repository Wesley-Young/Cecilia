import { toast } from '@heroui/react';
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';

import type { CustomFaceSource } from '@/lib/faces';
import { core, errorMessage } from '@/lib/rpc';

const settledToastTimeoutMs = 4_000;

function isSameSource(candidate: unknown, target: CustomFaceSource): boolean {
  if (!candidate || typeof candidate !== 'object') return false;
  const source = candidate as Partial<CustomFaceSource>;
  if (source.type !== target.type) return false;
  return source.type === 'image' && target.type === 'image'
    ? source.fileId === target.fileId
    : source.type === 'market-face' && target.type === 'market-face' && source.emojiId === target.emojiId;
}

/**
 * Adds a chat image or market face to the account's favorited custom faces, immediately showing a loading toast
 * that updates in place once the request settles (even if the triggering view unmounts first).
 */
export function useAddCustomFace(source?: CustomFaceSource) {
  const queryClient = useQueryClient();
  const mutationKey = core.faces.customAdd.mutationKey();

  const isPending =
    useIsMutating({
      mutationKey,
      predicate: (mutation) => source !== undefined && isSameSource(mutation.state.variables, source),
    }) > 0;

  const mutation = useMutation(
    core.faces.customAdd.mutationOptions({
      onMutate: () => ({
        toastId: toast('正在存表情…', { isLoading: true, timeout: 0 }),
      }),
      onSuccess: (result, _variables, context) => {
        const message = result.alreadyExists ? '已在收藏表情中' : '已添加到收藏表情';
        if (context?.toastId) {
          toast.update(context.toastId, message, {
            isLoading: false,
            variant: 'default',
            timeout: settledToastTimeoutMs,
          });
        } else {
          toast(message);
        }
      },
      onError: (error, _variables, context) => {
        const message = errorMessage(error);
        if (context?.toastId) {
          toast.update(context.toastId, message, {
            isLoading: false,
            variant: 'danger',
            timeout: settledToastTimeoutMs,
          });
        } else {
          toast.danger(message);
        }
      },
    }),
  );

  const mutate = (target: CustomFaceSource) => {
    const alreadyPending =
      queryClient.isMutating({
        mutationKey,
        predicate: (entry) => isSameSource(entry.state.variables, target),
      }) > 0;
    if (alreadyPending) return;
    mutation.mutate(target);
  };

  return { mutate, isPending };
}
