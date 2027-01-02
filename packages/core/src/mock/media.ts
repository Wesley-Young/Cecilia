import { encode as encodeSilk } from 'silk-wasm';

import type { ImageFormat, Segment } from '#core/model/segment.ts';
import { svgUrl } from './utils.ts';

import { deflateSync } from 'node:zlib';

export const mockQrCodeUrl = 'https://xui.ptlogin2.qq.com/ssl/ptqrlogin?qrsig=cecilia-mock-session-preview-qrcode';

export function placeholderQrCode(): string {
  const cells: string[] = [];
  for (let y = 0; y < 21; y++) {
    for (let x = 0; x < 21; x++) {
      if ((x * 7 + y * 13 + x * y) % 3 === 0) cells.push(`<rect x="${x}" y="${y}" width="1" height="1"/>`);
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1 -1 23 23"><rect x="-1" y="-1" width="23" height="23" fill="#fff"/><g fill="#111">${cells.join('')}</g></svg>`;
  return svgUrl(svg);
}

export interface Picture {
  width: number;
  height: number;
  /** Animated: its dot spins. */
  sticker: boolean;
  hue: number;
  /** Optional rich SVG illustration preset for showcased conversations. */
  scene?: 'terminal' | 'sunset';
}

function terminalIllustration(width: number, height: number) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 560" width="${width}" height="${height}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1e2230"/>
      <stop offset="100%" stop-color="#141722"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#60a5fa"/>
      <stop offset="100%" stop-color="#818cf8"/>
    </linearGradient>
  </defs>
  <rect width="960" height="560" fill="url(#bg)"/>
  <rect x="44" y="38" width="872" height="484" rx="20" fill="#181c28" stroke="#2c3347" stroke-width="2"/>
  <rect x="44" y="38" width="872" height="48" rx="20" fill="#202536"/>
  <rect x="44" y="66" width="872" height="20" fill="#202536"/>
  <circle cx="80" cy="62" r="7" fill="#f87171"/>
  <circle cx="104" cy="62" r="7" fill="#fbbf24"/>
  <circle cx="128" cy="62" r="7" fill="#4ade80"/>
  <text x="480" y="67" text-anchor="middle" fill="#94a3b8" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="16">cecilia — pnpm typecheck &amp;&amp; pnpm build</text>
  <g font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="21">
    <text x="84" y="142" fill="#60a5fa">$</text>
    <text x="110" y="142" fill="#e2e8f0">pnpm typecheck &amp;&amp; pnpm lint &amp;&amp; pnpm build</text>
    <text x="84" y="192" fill="#4ade80">✓</text>
    <text x="112" y="192" fill="#cbd5e1">tsc --noEmit (node + web)</text>
    <text x="874" y="192" text-anchor="end" fill="#64748b">1.14s</text>
    <text x="84" y="236" fill="#4ade80">✓</text>
    <text x="112" y="236" fill="#cbd5e1">biome check — 0 errors, 0 warnings</text>
    <text x="874" y="236" text-anchor="end" fill="#64748b">0.28s</text>
    <text x="84" y="280" fill="#4ade80">✓</text>
    <text x="112" y="280" fill="#cbd5e1">electron-vite build (main / preload / renderer)</text>
    <text x="874" y="280" text-anchor="end" fill="#64748b">2.65s</text>
    <text x="84" y="324" fill="#4ade80">✓</text>
    <text x="112" y="324" fill="#cbd5e1">tsdown server bundle (out/server/index.mjs)</text>
    <text x="874" y="324" text-anchor="end" fill="#64748b">0.72s</text>
  </g>
  <rect x="84" y="370" width="792" height="110" rx="14" fill="#1e2436" stroke="#2c3550" stroke-width="1.5"/>
  <text x="116" y="410" fill="#94a3b8" font-family="-apple-system, BlinkMacSystemFont, sans-serif" font-size="16">常驻内存占用（空闲 7 天）</text>
  <text x="844" y="410" text-anchor="end" fill="#60a5fa" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="18" font-weight="600">88.4 MB</text>
  <rect x="116" y="432" width="728" height="14" rx="7" fill="#2a3249"/>
  <rect x="116" y="432" width="218" height="14" rx="7" fill="url(#accent)"/>
</svg>`;
  return svgUrl(svg);
}

function sunsetIllustration(width: number, height: number) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 600" width="${width}" height="${height}">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#314174"/>
      <stop offset="48%" stop-color="#7c6c9c"/>
      <stop offset="78%" stop-color="#e59a7d"/>
      <stop offset="100%" stop-color="#f6c78e"/>
    </linearGradient>
    <radialGradient id="sun" cx="68%" cy="62%" r="28%">
      <stop offset="0%" stop-color="#fff4d6" stop-opacity="0.95"/>
      <stop offset="45%" stop-color="#ffd29d" stop-opacity="0.5"/>
      <stop offset="100%" stop-color="#ffd29d" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="water" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#6b5c82"/>
      <stop offset="100%" stop-color="#222742"/>
    </linearGradient>
  </defs>
  <rect width="960" height="420" fill="url(#sky)"/>
  <rect width="960" height="420" fill="url(#sun)"/>
  <circle cx="652" cy="272" r="46" fill="#fff3d1" fill-opacity="0.92"/>
  <path d="M0 368 Q170 255 345 316 T720 296 T960 330 L960 420 L0 420 Z" fill="#595079" fill-opacity="0.72"/>
  <path d="M0 392 Q210 300 440 358 T840 326 T960 360 L960 420 L0 420 Z" fill="#3a375c" fill-opacity="0.88"/>
  <rect y="418" width="960" height="182" fill="url(#water)"/>
  <ellipse cx="652" cy="444" rx="112" ry="8" fill="#ffd9a8" fill-opacity="0.45"/>
  <ellipse cx="648" cy="472" rx="76" ry="5" fill="#ffd9a8" fill-opacity="0.32"/>
  <ellipse cx="654" cy="498" rx="44" ry="3.5" fill="#ffd9a8" fill-opacity="0.22"/>
  <path d="M0 418 Q240 432 480 416 T960 424 L960 434 L0 434 Z" fill="#252742" fill-opacity="0.55"/>
</svg>`;
  return svgUrl(svg);
}

/** A gradient picture; its file id is its JSON, so `getImageUrl` can draw it again. */
export function placeholderImage({ width, height, sticker, hue, scene }: Picture): string {
  if (scene === 'terminal') return terminalIllustration(width, height);
  if (scene === 'sunset') return sunsetIllustration(width, height);
  const [x, y, r] = [width / 2, height / 3, Math.min(width, height) / 8];
  // Tall pictures get evenly spaced section markers so scrolling is easy to inspect in mock mode.
  const detail =
    height / width >= 2.5
      ? Array.from({ length: Math.floor(height / 400) }, (_, index) => {
          const top = index * 400;
          return `<rect x="48" y="${top + 48}" width="${width - 96}" height="304" rx="24" fill="#fff" fill-opacity=".18"/><text x="${width / 2}" y="${top + 220}" text-anchor="middle" fill="#fff" fill-opacity=".85" font-family="sans-serif" font-size="64">${index + 1}</text>`;
        }).join('')
      : sticker
        ? `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" fill-opacity=".8"><animateTransform attributeName="transform" type="rotate" from="0 ${x} ${height / 2}" to="360 ${x} ${height / 2}" dur="2s" repeatCount="indefinite"/></circle>`
        : `<circle cx="${width * 0.78}" cy="${height * 0.24}" r="${Math.min(width, height) * 0.32}" fill="#fff" fill-opacity=".14"/><path d="M0 ${height * 0.76} Q${width * 0.35} ${height * 0.54} ${width * 0.65} ${height * 0.7} T${width} ${height * 0.62} L${width} ${height} L0 ${height} Z" fill="#fff" fill-opacity=".16"/>`;
  return svgUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 62% 62%)"/><stop offset="1" stop-color="hsl(${hue + 48} 60% 44%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/>${detail}</svg>`,
  );
}

/** A landscape photo, a portrait one, a tall screenshot, or an animated sticker. */
export function mockImage(at: number): Segment {
  const hue = (at * 47) % 360;
  const [width, height, sticker] = [
    [1200, 800, false],
    [900, 1600, false],
    [800, 3200, false],
    [240, 240, true],
  ][at % 4] as [number, number, boolean];
  const picture: Picture = { width, height, sticker, hue };
  return {
    type: 'image',
    fileId: JSON.stringify(picture),
    width,
    height,
    summary: sticker ? '[动画表情]' : '[图片]',
    subType: sticker ? 'sticker' : 'normal',
  };
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array) {
  const chunk = new Uint8Array(12 + data.byteLength);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.byteLength, false);
  for (let index = 0; index < 4; index++) chunk[4 + index] = type.charCodeAt(index);
  chunk.set(data, 8);
  view.setUint32(8 + data.byteLength, crc32(chunk.subarray(4, 8 + data.byteLength)), false);
  return chunk;
}

/** Synthesizes a valid RGBA PNG sticker badge so mock custom faces exercise the real PNG caching and send pipeline. */
export function synthesizeMockStickerPng(bg: readonly [number, number, number], variant: number): string {
  const size = 96;
  const raw = new Uint8Array(size * (1 + size * 4));
  const half = (size - 1) / 2;
  const radius = size * 0.44;
  for (let y = 0; y < size; y++) {
    const row = y * (1 + size * 4);
    raw[row] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x - half;
      const dy = y - half;
      const dist = Math.hypot(dx, dy);
      const pixel = row + 1 + x * 4;
      if (dist > radius) continue;
      // Draw a simple cheerful face inside each colored sticker circle.
      const leftEye = Math.hypot(dx + 14, dy + 8) < 5;
      const rightEye = Math.hypot(dx - 14, dy + 8) < 5;
      const mouthDist = Math.hypot(dx, dy - 6);
      const smile =
        variant % 3 === 0
          ? dy > 8 && mouthDist > 12 && mouthDist < 17
          : variant % 3 === 1
            ? Math.abs(dy - 14) < 3 && Math.abs(dx) < 14
            : Math.hypot(dx, dy - 14) < 7;
      const dark = leftEye || rightEye || smile;
      raw[pixel] = dark ? 42 : bg[0];
      raw[pixel + 1] = dark ? 42 : bg[1];
      raw[pixel + 2] = dark ? 48 : bg[2];
      raw[pixel + 3] = dist > radius - 1.2 ? Math.round((radius - dist) * 210) : 255;
    }
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, size, false);
  view.setUint32(4, size, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = new Uint8Array(deflateSync(raw));
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array(0))];
  const png = Buffer.concat(parts);
  return `data:image/png;base64,${png.toString('base64')}`;
}

export function hslToRgb(h: number, s: number, l: number): readonly [number, number, number] {
  const hue = (((h % 360) + 360) % 360) / 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue * 6) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    hue < 1 / 6
      ? [c, x, 0]
      : hue < 2 / 6
        ? [x, c, 0]
        : hue < 3 / 6
          ? [0, c, x]
          : hue < 4 / 6
            ? [0, x, c]
            : hue < 5 / 6
              ? [x, 0, c]
              : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/** Synthesizes a valid RGBA gradient PNG so mock SVG placeholders can flow through the real re-upload pipeline. */
export function synthesizeMockPicturePng(picture: Partial<Picture>): string {
  const srcWidth = picture.width && picture.width > 0 ? picture.width : 120;
  const srcHeight = picture.height && picture.height > 0 ? picture.height : 90;
  const maxSide = 96;
  const scale = maxSide / Math.max(srcWidth, srcHeight);
  const width = Math.max(16, Math.round(srcWidth * scale));
  const height = Math.max(16, Math.round(srcHeight * scale));
  const hue = picture.hue ?? 205;
  const [r1, g1, b1] = hslToRgb(hue, 0.62, 0.62);
  const [r2, g2, b2] = hslToRgb(hue + 48, 0.6, 0.44);
  const raw = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 4);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const t = (x / Math.max(1, width - 1) + y / Math.max(1, height - 1)) / 2;
      const pixel = row + 1 + x * 4;
      raw[pixel] = Math.round(r1 + (r2 - r1) * t);
      raw[pixel + 1] = Math.round(g1 + (g2 - g1) * t);
      raw[pixel + 2] = Math.round(b1 + (b2 - b1) * t);
      raw[pixel + 3] = 255;
    }
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width, false);
  view.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = new Uint8Array(deflateSync(raw));
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const png = Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array(0))]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

export const mockImageMimeTypes = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
} satisfies Record<ImageFormat, string>;

export function synthesizeMockMarketFacePng(emojiId: string): string {
  const seed = Number.parseInt(emojiId.slice(-8), 16);
  const index = Number.isNaN(seed) ? 0 : Math.abs(seed);
  const hue = (index * 83) % 360;
  return synthesizeMockStickerPng(hslToRgb(hue, 0.72, 0.72), index);
}

const mockRecordDurations = [3, 8, 18, 42] as const;

export const mockVoiceTranscripts = [
  '刚看了一下，深浅色和主题色下表现都挺正常的。',
  '行，那我待会儿把打包好的版本传上去。',
  '收到，等会儿开会的时候顺便过一下这个细节。',
  '声音听着没问题，音量也刚好。',
] as const;

export function mockRecordWaveform(seed: number, count = 40): number[] {
  let state = (Math.abs(Math.floor(seed)) * 1_103_515_245 + 12_345) >>> 0;
  const samples: number[] = [];
  for (let index = 0; index < count; index += 1) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    const noise = (state >>> 16) / 65_536;
    const phrase = Math.max(0, Math.sin((index / count) * Math.PI * (2 + (seed % 3)) + (seed % 5) * 0.6));
    const value = Math.round((8 + phrase * 92) * (0.55 + noise * 0.7));
    samples.push(Math.min(135, Math.max(4, value)));
  }
  return samples;
}

export function mockRecord(at: number): Segment {
  const index = Math.floor(Math.abs(at) / 10) % mockRecordDurations.length;
  const duration = mockRecordDurations[index] ?? 8;
  return {
    type: 'record',
    fileId: `mock-record:${duration}:${index}`,
    duration,
    waveform: mockRecordWaveform(at + index * 17),
  };
}

export const mockVideoDurations = [14, 42, 75, 198] as const;

/** Pre-encoded VP8 keyframes (320x180 landscape and 180x320 portrait) for playable WebM mock clips. */
const mockVp8Frames = {
  landscape: [
    'cBsAnQEqQAG0AAYHCIWFiJmEiBgDu4MlCi6C/qyv9Bf4YvFoT8Vx7RVO/4sNgHbA+YHyQP2r1gH0AXJasVlCBCkfeQncyVWlByogBV41yEa5ObnQiNcon3vpFotfJMQK2whTK9kYVfOXaoL4PVEAPB0nXIAMkGaY/blpmp1NXGRlLsrNPY/mh2RtNumLssIUzpNdvGtz4OkLVf76ju8mZj55b3VaN4Hbtld2tkYtuEhF9XTF3SSlG82J3wEC1BS7K6ztzG6nXZ289cghF3H0gJTa7w9WjpDmrjSNB3SfebbhohsdoP6wuNXwFA3VNhMrTED1Tt0cCvnwgMQlA967fECHiHBL9G9+Ocf2h2jdIFcYHCFK20MaGNPdEAwM30sivx1OqyFptAum2BZionnyPAJjyZ3XiV0r0M9tVCXueRUUYEo6XLn3kcWhoqthNbDAQ0C1CB3USFYY14ZerrRcdC42sksdvfFKVQ5pRehMR0yzBp5DXGtodjZYQkw+K6o426A1JGo8Pu4i8iLFePT6wEFuCM+F7+uRv1zY7hOcFC3p8yasvd3UJgPW3KKNByaUcD4ASUT0Hig4SQuImq4sxUG0gleSZuHadJbk8XMQbi6q7G+wJKK1ne5qyzxX/24jWO5l3u5M+rDlf9daGXRVpw2pZmWZ/frofM+L5bZLSzQv92BEo0HQtMMr8B4XYx69Gx+PMnu0avXVrTyW9brZXWS4a0DLtZuWE/3u3ilxy451YjG5O7aPMaOcFQB1GvlB2ZB62TotbQgQDsMmJUKzh14WaGyI9JNhnUnWPJBwMXRWjt/XFABqJNT42HifUMExkLyzN4kA+XX/TtktZA/cpQUTmr3mTWNt9ylPt/IVGuZwWdLRKYtCsMdeQA==',
    'cBoAnQEqQAG0AAWHCIWFiJmEiBgDu4MlCd6CtUlBbuqr+aH4HFoYhBbkc2AdsldrfoAuPjYnKDV1o7NBW9BW9BW9CE5gK4zy5Jr69XLt0PfC7h29TRLdI23raQ1LUawKH9ofRcz9d9eqF0mciKkOuYLy5Q3K4k6yDMmI0+zpsf5Dvcu/VuZTIhUczd9YyNcLsoZLE9+o7z9QMemPKN/wMIS5TDHEEKL8fgjYrZ9D4IYWz+3SwN6Ui9TCfi4oNK2QG5DD6wRmVzEg/+6WW3pYz9d9e86e3AhDhVQ1QUD+q3tQi413WRZAEZgEXg88g4bQwmTUaxDGwugKUSf3qnyatRrFHTf0MRPyKCSyBJMADam2jW3Fkw1jhthhPLdUiy94IGUs0N1E+kFK4BIx+pg8vMAEUKImML5MDK8dYw6Y0bb1HBA/D72HAuXyBvx22tzrsbaeVNZ7xOT0mo5/QHiXs/Ae8yWqcxI3g99YMakVkAPGqov3p/uvyIbW4IcOBf+sNqtweIhq5RcCWAMhAf12dGCQ3LNmje0CzOmiUTylkaKEf3E7TpyRsIpN0QMi9pFugqI4vMN1mCSASRLbI8TaIfA6ImjfJjgO2ctt9zv81eBENEU3xjGEANnwWI/K6bodRVM30rMP1G2DGzxZBvL+35yVMCcqpfhXOMIB+kLW5E/UX5lYWLEVe4UXsCEWMd6G0KIX02zlIRU79Xfmy6c/Qs2T7NSlO/elMOCCHR7yNEoCTlP7RRaN89zxfFnXfjszVfJlQRTA5Ult8OverfxKwUTjq8LbBezfsoPTGazjlr4mg/BnjM+XeujFdYbwDISEHAxdFaOxDj3QOL7y/ght+bNgbZiZeTGaF8iP0Cv1kX9IARpi8VmMVuvkK4vuxmGLy+ovij/xsAGWI4gKNKXppvMJkpLRWvjt+iNMFTUkukTA',
    '0BgAnQEqQAG0AAWHCIWFiJmEiBgDu4MlCJuqTN2Ex/9O+2tD7KysVlBriOWNX8o6K8yC0n9+X+6SiCmpC0n55xDTLbV+cIxKOCwno4L4L+P48Je1AEFU5jDMHrVOxrDJqZuGyfp+S9YnSB8YGBsv1muNP4sCHSc+IvD+HXzUmmclXmRAFmp9gwUGMruv+DegmVmAa5uluz75/ITGoMumYCV7ubYwBSgmuZZe5dxlof4c3hROGPBOpvYs/mrQ1Ca3Ai/YYJgPSkqcRg5gQbwQAP6qX0JuwfiYs6Vz9BQfUVMHfrtjUCXHvvAQEkKKggTJcvDnUOTqI9m0zTCLG4Uf8p+KNVY9HemPdI3KFdrpQo0/+uGu/TcSgt+Uk3ZekR4l0gOjb7HP4PVzH+y6Nzt07c1rh1Dw2gixpPkCbDxEcLYyMb4oWYYjM5RPVJz2tvzPIqWzjjbH8Zb1fA13uXtNa/kUC6wVHqZy8WumqU/jjFF3OvGox3MrbWW+L7VNjBmcyCo8d4/GMRlUtJMXf8M0tvw6pRbH96/jb4bdPvBwlKa4+l4EdVpdWLb1pbwCfzs1ciZUppmFZMqlrCcSuFJ+W/a6fh1GjxFHpszBPijDzZmFkHPQ193g7lRs4bY792K1ynDhrS1TN2jHBz3utcZmbABdNcxe86e/u3VWkLq7tnhVks47L4nOrM4WlEsdS2iGLS9q7s4OvXdDPA24L9yX98KwW41n/lBkyy4Im0H9A/YL4ulDtUITLFzGCvY5ULpRBNnX6j6E0l/djbcM5NfzEm0LEwEWrB6sPI3I+syqgSTIZlv6roiBuCA=',
  ],
  portrait: [
    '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',
  ],
} as const;

function ebmlVint(value: number) {
  if (value < 0x7f) return Uint8Array.from([0x80 | value]);
  if (value < 0x3fff) return Uint8Array.from([0x40 | (value >> 8), value & 0xff]);
  if (value < 0x1fffff) return Uint8Array.from([0x20 | (value >> 16), (value >> 8) & 0xff, value & 0xff]);
  return Uint8Array.from([0x10 | (value >> 24), (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]);
}

function concatBytes(parts: readonly Uint8Array[]) {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function ebmlEl(id: readonly number[], data: Uint8Array) {
  return concatBytes([Uint8Array.from(id), ebmlVint(data.byteLength), data]);
}

function ebmlUint(id: readonly number[], value: number) {
  const bytes: number[] = [];
  let remaining = value;
  do {
    bytes.unshift(remaining & 0xff);
    remaining = Math.floor(remaining / 256);
  } while (remaining > 0);
  return ebmlEl(id, Uint8Array.from(bytes));
}

function ebmlFloat64(id: readonly number[], value: number) {
  const buf = new Uint8Array(8);
  new DataView(buf.buffer).setFloat64(0, value, false);
  return ebmlEl(id, buf);
}

function ebmlAscii(id: readonly number[], text: string) {
  return ebmlEl(id, Uint8Array.from(Buffer.from(text, 'ascii')));
}

/** Muxes pre-encoded VP8 keyframes into a seekable WebM clip of `durationSec` seconds for mock video playback. */
export function synthesizeMockWebm(portrait: boolean, durationSec: number): Uint8Array {
  const [width, height] = portrait ? [180, 320] : [320, 180];
  const frames = (portrait ? mockVp8Frames.portrait : mockVp8Frames.landscape).map((b64) =>
    Uint8Array.from(Buffer.from(b64, 'base64')),
  );
  const seconds = Math.max(2, Math.min(30, Math.round(durationSec)));
  const durationMs = seconds * 1000;

  const header = ebmlEl(
    [0x1a, 0x45, 0xdf, 0xa3],
    concatBytes([
      ebmlUint([0x42, 0x86], 1),
      ebmlUint([0x42, 0xf7], 1),
      ebmlUint([0x42, 0xf2], 4),
      ebmlUint([0x42, 0xf3], 8),
      ebmlAscii([0x42, 0x82], 'webm'),
      ebmlUint([0x42, 0x87], 4),
      ebmlUint([0x42, 0x85], 2),
    ]),
  );

  const info = ebmlEl(
    [0x15, 0x49, 0xa9, 0x66],
    concatBytes([
      ebmlUint([0x2a, 0xd7, 0xb1], 1_000_000),
      ebmlFloat64([0x44, 0x89], durationMs),
      ebmlAscii([0x4d, 0x80], 'Cecilia'),
      ebmlAscii([0x57, 0x41], 'Cecilia'),
    ]),
  );

  const videoTrack = ebmlEl([0xe0], concatBytes([ebmlUint([0xb0], width), ebmlUint([0xba], height)]));
  const tracks = ebmlEl(
    [0x16, 0x54, 0xae, 0x6b],
    ebmlEl(
      [0xae],
      concatBytes([
        ebmlUint([0xd7], 1),
        ebmlUint([0x73, 0xc5], 1),
        ebmlUint([0x83], 1),
        ebmlAscii([0x86], 'V_VP8'),
        videoTrack,
      ]),
    ),
  );

  const clusters: Uint8Array[] = [];
  const cuePoints: Uint8Array[] = [];
  let clusterOffset = info.byteLength + tracks.byteLength;
  for (let sec = 0; sec <= seconds; sec += 1) {
    const timecode = sec * 1000;
    const frame = frames[sec % frames.length] ?? frames[0];
    if (!frame) continue;
    const block = ebmlEl([0xa3], concatBytes([Uint8Array.from([0x81, 0x00, 0x00, 0x80]), frame]));
    const cluster = ebmlEl([0x1f, 0x43, 0xb6, 0x75], concatBytes([ebmlUint([0xe7], timecode), block]));
    cuePoints.push(
      ebmlEl(
        [0xbb],
        concatBytes([
          ebmlUint([0xb3], timecode),
          ebmlEl([0xb7], concatBytes([ebmlUint([0xf7], 1), ebmlUint([0xf1], clusterOffset)])),
        ]),
      ),
    );
    clusters.push(cluster);
    clusterOffset += cluster.byteLength;
  }

  const cues = ebmlEl([0x1c, 0x53, 0xbb, 0x6b], concatBytes(cuePoints));
  const segment = ebmlEl([0x18, 0x53, 0x80, 0x67], concatBytes([info, tracks, ...clusters, cues]));
  return concatBytes([header, segment]);
}

/** A landscape or portrait video whose `thumbFileId` encodes the mock cover artwork. */
export function mockVideo(at: number): Segment {
  const index = Math.floor(Math.abs(at) / 10) % mockVideoDurations.length;
  const portrait = index % 2 === 1;
  const [width, height] = portrait ? [720, 1280] : [1280, 720];
  const hue = (at * 61 + 190) % 360;
  const thumb: Picture = { width, height, sticker: false, hue };
  return {
    type: 'video',
    fileId: `mock-video:${at}`,
    thumbFileId: JSON.stringify(thumb),
    duration: mockVideoDurations[index] ?? 18,
    width,
    height,
  };
}

/** Synthesizes a soft pentatonic chime in 24 kHz mono s16le PCM and encodes it as Tencent SILK V3. */
export async function synthesizeMockSilk(durationSec: number, variant: number): Promise<Uint8Array> {
  const sampleRate = 24_000;
  const seconds = Math.max(1, Math.min(60, Math.round(durationSec)));
  const totalSamples = seconds * sampleRate;
  const pcm = new Int16Array(totalSamples);
  // C major pentatonic notes so seeking across the progress bar produces an audible progression.
  const notes = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25];
  const noteDuration = 0.5;
  for (let index = 0; index < totalSamples; index++) {
    const t = index / sampleRate;
    const step = Math.floor(t / noteDuration);
    const localT = t - step * noteDuration;
    const freq = notes[(step + variant) % notes.length] ?? 329.63;
    const attack = Math.min(1, localT / 0.02);
    const decay = Math.exp(-localT * 4.5);
    const sample =
      (Math.sin(2 * Math.PI * freq * t) * 0.7 + Math.sin(2 * Math.PI * freq * 2 * t) * 0.2) * attack * decay;
    pcm[index] = Math.round(sample * 11_000);
  }
  const encoded = await encodeSilk(pcm, sampleRate);
  return encoded.data;
}

export const showcaseTerminalImage: Segment = {
  type: 'image',
  fileId: JSON.stringify({ width: 960, height: 560, sticker: false, hue: 220, scene: 'terminal' } satisfies Picture),
  width: 960,
  height: 560,
  summary: '[图片]',
  subType: 'normal',
};

export const showcaseSunsetImage: Segment = {
  type: 'image',
  fileId: JSON.stringify({ width: 960, height: 600, sticker: false, hue: 28, scene: 'sunset' } satisfies Picture),
  width: 960,
  height: 600,
  summary: '[图片]',
  subType: 'normal',
};

export const showcaseSunsetVideo: Segment = {
  type: 'video',
  fileId: 'mock-video:showcase-sunset',
  thumbFileId: JSON.stringify({ width: 1280, height: 720, sticker: false, hue: 24, scene: 'sunset' } satisfies Picture),
  duration: 24,
  width: 1280,
  height: 720,
};
