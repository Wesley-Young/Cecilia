import { queryOptions } from '@tanstack/react-query';

import { coreClient, queryClient, shell, shellClient } from '@/lib/rpc';

/** Image URLs expire; one this old is fetched again the next time it is shown. */
export const imageUrlLifetime = 30 * 60 * 1000;

/** Prefix of every query made by `chatImageOptions`. */
export const chatImageKey = ['chat-image'] as const;

async function activeAccountId(): Promise<string> {
  const cached = queryClient.getQueryData(shell.accounts.state.queryKey())?.activeId;
  if (cached) return cached;
  const fresh = (await queryClient.fetchQuery(shell.accounts.state.queryOptions())).activeId;
  if (!fresh) throw new Error('尚未选择账号');
  return fresh;
}

/**
 * Where to show the image of a message from. The main process keeps every image it has fetched, so the server is
 * asked for an address only the first time; an image that cannot be kept is shown from the server as before.
 */
async function resolveChatImage(fileId: string): Promise<string> {
  const accountId = await activeAccountId();
  const cached = await shellClient.media.imageCached.query({ accountId, fileId });
  if (cached) return cached.src;
  const url = await coreClient.media.imageUrl.query({ fileId });
  // Not a server address: an image sent from here that the server does not hold yet comes as a data URL.
  if (!/^https?:/.test(url)) return url;
  try {
    return (await shellClient.media.cacheImage.mutate({ accountId, fileId, url })).src;
  } catch {
    return url;
  }
}

/** The address a chat image is shown from, by the `fileId` of its segment. */
export const chatImageOptions = (fileId: string) =>
  queryOptions({
    queryKey: [...chatImageKey, fileId],
    queryFn: () => resolveChatImage(fileId),
    staleTime: imageUrlLifetime,
  });
