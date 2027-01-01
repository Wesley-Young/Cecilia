import type { Peer } from '@acidify/cecilia-core/model/peer';
import type { AvatarSize } from '@acidify/cecilia-plugin-sdk/model';

import { avatarUrl } from '@/lib/format';
import { mockAvatarUrl } from '@/lib/mock-avatar';
import { queryClient, shell } from '@/lib/rpc';

let nextAvatarVersion = 0;
let globalClearVersion = 0;
const peerVersions = new Map<string, number>();
const peerListeners = new Map<string, Set<() => void>>();
const preloading = new Map<string, { version: number; image: HTMLImageElement }>();

function peerSizeKey(peer: Peer, size: AvatarSize) {
  return `${peer.scene}:${peer.uin}:${size}`;
}

function notifyKey(key: string) {
  const listeners = peerListeners.get(key);
  if (!listeners) return;
  for (const listener of Array.from(listeners)) listener();
}

export function subscribePeerAvatar(peer: Peer, size: AvatarSize, listener: () => void): () => void {
  const key = peerSizeKey(peer, size);
  let listeners = peerListeners.get(key);
  if (!listeners) {
    listeners = new Set();
    peerListeners.set(key, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) peerListeners.delete(key);
  };
}

export function getPeerAvatarVersion(peer: Peer, size: AvatarSize): number {
  return peerVersions.get(peerSizeKey(peer, size)) ?? globalClearVersion;
}

/** Forces mounted peer avatars to re-fetch from the main-process cache after clearing local avatar storage. */
export function invalidateAvatarCache(): void {
  nextAvatarVersion += 1;
  globalClearVersion = nextAvatarVersion;
  peerVersions.clear();
  preloading.clear();
  for (const listeners of Array.from(peerListeners.values())) {
    for (const listener of Array.from(listeners)) listener();
  }
}

/**
 * Applies a main-process avatar refresh notification. Mounted `100`px avatars preload the new image offscreen first
 * so the swap happens in one frame without flashing the fallback initial.
 */
export function applyAvatarUpdate(update: { peer: Peer; size: AvatarSize }): void {
  const { peer, size } = update;
  if (size === 640) {
    nextAvatarVersion += 1;
    const key640 = peerSizeKey(peer, 640);
    peerVersions.set(key640, nextAvatarVersion);
    notifyKey(key640);
    return;
  }

  // A changed 100px avatar marks any cached 640px preview stale on disk, so bump 640px to bypass browser max-age.
  nextAvatarVersion += 1;
  const key640 = peerSizeKey(peer, 640);
  peerVersions.set(key640, nextAvatarVersion);
  notifyKey(key640);

  const key100 = peerSizeKey(peer, 100);
  nextAvatarVersion += 1;
  const targetVersion = nextAvatarVersion;
  const listeners = peerListeners.get(key100);
  if (!listeners || listeners.size === 0) {
    preloading.delete(key100);
    peerVersions.set(key100, targetVersion);
    return;
  }

  const clearGen = globalClearVersion;
  const image = new Image();
  preloading.set(key100, { version: targetVersion, image });

  const commit = () => {
    const current = preloading.get(key100);
    if (clearGen !== globalClearVersion || current?.version !== targetVersion) return;
    peerVersions.set(key100, targetVersion);
    notifyKey(key100);
    // Drop the preload reference after mounted avatars commit so Blink keeps the decoded image warm during swap.
    preloading.delete(key100);
  };

  image.onload = () => {
    if (typeof image.decode === 'function') {
      void image.decode().then(commit, commit);
    } else {
      commit();
    }
  };
  image.onerror = () => {
    if (preloading.get(key100)?.version === targetVersion) {
      preloading.delete(key100);
    }
  };
  image.src = avatarUrl(peer, 100, targetVersion);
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
  const size = options?.size === 640 ? 640 : 100;
  return avatarUrl(peer, size, getPeerAvatarVersion(peer, size));
}
