import { type Peer as AcidifyPeer, MessageScene, PeerFriend, PeerGroup, type PeerInput } from '@acidify/core';

import { AppError } from '#core/errors.ts';
import type { Peer, Scene } from '#core/model/peer.ts';

// Shared primitives for `core/acidify/mapper/*`; everything past `core/acidify/` sees plain data.

/** Temporary sessions are not shown. */
function toScene(scene: MessageScene): Scene | undefined {
  if (scene === MessageScene.FRIEND) return 'friend';
  if (scene === MessageScene.GROUP) return 'group';
  return undefined;
}

export function toPeer(scene: MessageScene, uin: bigint): Peer | undefined {
  const mapped = toScene(scene);
  return mapped ? { scene: mapped, uin: Number(uin) } : undefined;
}

export function toPeerFromModel(peer: AcidifyPeer): Peer | undefined {
  if (peer instanceof PeerFriend) return { scene: 'friend', uin: Number(peer.uin) };
  if (peer instanceof PeerGroup) return { scene: 'group', uin: Number(peer.uin) };
  return undefined;
}

export function toPeerInput(peer: Peer, uid?: string): PeerInput {
  if (peer.scene === 'friend') {
    return { type: 'friend', uin: BigInt(peer.uin), ...(uid ? { uid } : {}) };
  }
  if (peer.scene === 'group') {
    return { type: 'group', uin: BigInt(peer.uin) };
  }
  throw new AppError('bad_request', '此设备会话暂不支持该操作');
}

export function toUinList(uins: readonly bigint[]): number[] {
  return uins.map(Number);
}

/**
 * Normalizes a server-supplied image URL for Cecilia's production CSP (`img-src 'self' data: blob: https:`):
 * upgrades `http:` and scheme-less URLs to `https:`, and drops invalid or non-HTTP(S) URLs.
 */
export function normalizeRemoteImageUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const candidate = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'http:') parsed.protocol = 'https:';
    if (parsed.protocol === 'https:' && parsed.hostname) return parsed.href;
  } catch {
    // Ignore malformed URLs so the renderer falls back cleanly.
  }
  return '';
}
