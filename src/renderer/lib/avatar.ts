import type { Peer } from '@acidify/cecilia-core/model/peer';
import type { AvatarSize } from '@acidify/cecilia-plugin-sdk/model';

import { avatarUrl } from '@/lib/format';
import { mockAvatarUrl } from '@/lib/mock-avatar';
import { queryClient, shell } from '@/lib/rpc';

let avatarCacheVersion = 0;
const avatarCacheListeners = new Set<() => void>();

export function subscribeAvatarCache(listener: () => void): () => void {
  avatarCacheListeners.add(listener);
  return () => {
    avatarCacheListeners.delete(listener);
  };
}

export function getAvatarCacheVersion(): number {
  return avatarCacheVersion;
}

/** Forces mounted peer avatars to re-fetch from the main-process cache after clearing local avatar storage. */
export function invalidateAvatarCache(): void {
  avatarCacheVersion += 1;
  for (const listener of avatarCacheListeners) listener();
}

/**
 * Resolves a same-origin cached avatar URL for `peer`, a deterministic SVG data URL in mock mode, or `null` when
 * the peer does not have a network avatar (such as `dataline` peers).
 */
export function resolvePeerAvatarUrl(peer: Peer, options?: { size?: AvatarSize; name?: string }): string | null {
  if (peer.scene === 'dataline') return null;
  if (!Number.isSafeInteger(peer.uin) || peer.uin <= 0) return null;
  const info = queryClient.getQueryData(shell.system.info.queryKey());
  if (!info) return null;
  if (info.mock) {
    return mockAvatarUrl(peer, options?.name || String(peer.uin));
  }
  const size: AvatarSize = options?.size === 640 ? 640 : 100;
  return avatarUrl(peer, size, avatarCacheVersion);
}
