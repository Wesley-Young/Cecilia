import type { Peer } from '@acidify/cecilia-core/model/peer';

import { initial } from '@/lib/format';

const mockAvatarPalettes: readonly (readonly [string, string])[] = [
  ['#5b8def', '#3b67d6'],
  ['#9b7ef2', '#6d56d8'],
  ['#f47c9b', '#d9537b'],
  ['#38bdf8', '#0d9488'],
  ['#fb923c', '#e05a2b'],
  ['#4ec98f', '#1f9d68'],
  ['#f2b24c', '#d97706'],
  ['#c084fc', '#8b5cf6'],
  ['#2dd4bf', '#0284c7'],
  ['#7c8cf8', '#4f46e5'],
];

/** Fixed palette indices for prominent mock peers so adjacent rows stay visually distinct. */
const pinnedPaletteIndex: ReadonlyMap<string, number> = new Map([
  ['friend:10000', 0],
  ['group:20001', 9],
  ['friend:10001', 1],
  ['group:20005', 2],
  ['friend:10004', 4],
  ['group:20002', 5],
  ['friend:10003', 3],
  ['group:20006', 6],
  ['friend:10002', 8],
  ['friend:10006', 7],
  ['friend:10007', 2],
  ['friend:10008', 5],
  ['group:20003', 3],
  ['group:20004', 6],
]);

const cache = new Map<string, string>();

function escapeXml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function paletteFor(peer: Peer): readonly [string, string] {
  const key = `${peer.scene}:${peer.uin}`;
  const pinned = pinnedPaletteIndex.get(key);
  if (pinned !== undefined) {
    return mockAvatarPalettes[pinned] ?? mockAvatarPalettes[0];
  }
  const seed = Math.abs(peer.uin * 37 + (peer.scene === 'group' ? 19 : 7));
  return mockAvatarPalettes[seed % mockAvatarPalettes.length] ?? mockAvatarPalettes[0];
}

/**
 * Synthesizes a crisp, deterministic SVG avatar data URL for mock mode so contacts and group speakers are visually
 * distinct without touching real QQ avatar CDNs.
 */
export function mockAvatarUrl(peer: Peer, name: string): string {
  const rawGlyph = initial(name || String(peer.uin));
  const isAscii = /^[A-Za-z0-9]$/.test(rawGlyph);
  const glyph = isAscii ? rawGlyph.toUpperCase() : rawGlyph;
  const key = `${peer.scene}:${peer.uin}:${glyph}`;
  const existing = cache.get(key);
  if (existing) return existing;

  const [from, to] = paletteFor(peer);
  const isSelf = peer.scene === 'friend' && peer.uin === 10000;
  const isFlagshipGroup = peer.scene === 'group' && peer.uin === 20001;

  const backdrop =
    peer.scene === 'group'
      ? '<circle cx="102" cy="24" r="40" fill="#ffffff" fill-opacity="0.16"/><circle cx="22" cy="108" r="34" fill="#ffffff" fill-opacity="0.1"/>'
      : '<circle cx="96" cy="26" r="44" fill="#ffffff" fill-opacity="0.16"/>';

  // Use alphabetic baseline + explicit dy instead of `dominant-baseline="central"` so CJK glyphs stay optically
  // centered across CoreText (macOS PingFang SC) and DirectWrite without drifting downward.
  const fontSize = isAscii ? 56 : 52;
  const dy = isAscii ? '0.355em' : '0.365em';
  const emblem = isSelf
    ? '<path d="M64 28 L72 56 L100 64 L72 72 L64 100 L56 72 L28 64 L56 56 Z" fill="#ffffff" fill-opacity="0.96"/>'
    : isFlagshipGroup
      ? '<rect x="34" y="34" width="60" height="60" rx="18" fill="#ffffff" fill-opacity="0.18"/><path d="M64 38 L70.5 57.5 L90 64 L70.5 70.5 L64 90 L57.5 70.5 L38 64 L57.5 57.5 Z" fill="#ffffff" fill-opacity="0.96"/>'
      : `<text x="64" y="64" dy="${dy}" text-anchor="middle" fill="#ffffff" fill-opacity="0.96" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans', 'Segoe UI', sans-serif" font-size="${fontSize}" font-weight="600">${escapeXml(glyph)}</text>`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${from}"/><stop offset="100%" stop-color="${to}"/></linearGradient></defs><rect width="128" height="128" fill="url(#g)"/>${backdrop}${emblem}</svg>`;
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  cache.set(key, url);
  return url;
}
