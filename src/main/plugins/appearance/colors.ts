import type { AccentPreset, AppearancePrefs } from '#main/plugins/prefs/service.ts';

/** An OKLCH color: lightness 0–1, chroma, hue in degrees. */
type Oklch = readonly [l: number, c: number, h: number];

interface AccentTokens {
  color: string;
  foreground: string;
}

const lightForeground = 'oklch(0.99 0 0)';
const darkForeground = 'var(--eclipse)';

/** Hand-tuned accents for light and dark mode; the foreground flips to dark text on light accents (yellow). */
const presetAccents = {
  blue: { light: [0.62, 0.2, 262], dark: [0.66, 0.19, 262] },
  purple: { light: [0.54, 0.17, 327], dark: [0.63, 0.17, 327] },
  pink: { light: [0.62, 0.21, 355], dark: [0.67, 0.2, 355] },
  red: { light: [0.58, 0.21, 25], dark: [0.64, 0.2, 25] },
  orange: { light: [0.67, 0.18, 52], dark: [0.69, 0.17, 53] },
  yellow: { light: [0.79, 0.16, 84], dark: [0.82, 0.16, 86] },
  green: { light: [0.63, 0.17, 140], dark: [0.66, 0.16, 140] },
} satisfies Record<AccentPreset, { light: Oklch; dark: Oklch }>;

function css([l, c, h]: Oklch): string {
  return `oklch(${round(l, 4)} ${round(c, 4)} ${round(h, 1)})`;
}

function round(value: number, digits: number): number {
  return Number(value.toFixed(digits));
}

function foregroundFor(lightness: number): string {
  return lightness >= 0.72 ? darkForeground : lightForeground;
}

function srgbToLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(channel: number): number {
  const value = channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055;
  return Math.min(Math.max(value, 0), 1);
}

/** Converts `#rrggbb` to OKLCH. */
export function hexToOklch(hex: string): Oklch {
  const r = srgbToLinear(Number.parseInt(hex.slice(1, 3), 16) / 255);
  const g = srgbToLinear(Number.parseInt(hex.slice(3, 5), 16) / 255);
  const b = srgbToLinear(Number.parseInt(hex.slice(5, 7), 16) / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const hue = (Math.atan2(bb, a) * 180) / Math.PI;
  return [lightness, Math.hypot(a, bb), hue < 0 ? hue + 360 : hue];
}

/** Converts OKLCH to `#rrggbb`, clipping out-of-gamut channels. */
export function oklchToHex([lightness, chroma, hue]: Oklch): string {
  const rad = (hue * Math.PI) / 180;
  const a = chroma * Math.cos(rad);
  const b = chroma * Math.sin(rad);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const channels = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return `#${channels
    .map((channel) =>
      Math.round(linearToSrgb(channel) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

/**
 * Derives light- and dark-mode accent tokens from any picked color, the way the presets are tuned: lightness is kept
 * in a range where the accent reads on both surfaces, dark mode lifts it slightly, and chroma is capped.
 */
function derivedAccent(hex: string): { light: Oklch; dark: Oklch } {
  const [l, c, h] = hexToOklch(hex);
  const chroma = Math.min(c, 0.24);
  return {
    light: [Math.min(Math.max(l, 0.5), 0.82), chroma, h],
    dark: [Math.min(Math.max(l + 0.04, 0.58), 0.86), chroma, h],
  };
}

function accentTokens(value: Oklch): AccentTokens {
  return { color: css(value), foreground: foregroundFor(value[0]) };
}

/**
 * The neutral surfaces HeroUI's default theme defines, by lightness. A tint keeps this ladder and only swaps in a
 * hue with a small, capped chroma, so contrast stays as tuned in every mode and with every accent.
 */
const surfaceLadder = {
  light: {
    background: 0.9702,
    surface: 0.995,
    'surface-secondary': 0.9524,
    'surface-tertiary': 0.9373,
    overlay: 0.995,
    default: 0.94,
    'field-background': 0.995,
    segment: 0.995,
    border: 0.9,
    separator: 0.92,
    muted: 0.5517,
  },
  dark: {
    background: 0.12,
    surface: 0.2103,
    'surface-secondary': 0.257,
    'surface-tertiary': 0.2721,
    overlay: 0.2103,
    default: 0.274,
    'field-background': 0.2103,
    segment: 0.3964,
    border: 0.28,
    separator: 0.25,
    muted: 0.705,
  },
} as const;

type SurfaceToken = keyof (typeof surfaceLadder)['light'];

const tintChroma = {
  light: {
    background: 0.014,
    surface: 0.004,
    'surface-secondary': 0.012,
    'surface-tertiary': 0.012,
    overlay: 0.004,
    default: 0.014,
    'field-background': 0.004,
    segment: 0.004,
    border: 0.018,
    separator: 0.016,
    muted: 0.03,
  },
  dark: {
    background: 0.014,
    surface: 0.018,
    'surface-secondary': 0.02,
    'surface-tertiary': 0.02,
    overlay: 0.018,
    default: 0.022,
    'field-background': 0.018,
    segment: 0.022,
    border: 0.022,
    separator: 0.022,
    muted: 0.03,
  },
} satisfies Record<'light' | 'dark', Record<SurfaceToken, number>>;

/** Window background before the page paints: the page background in light mode, the surface in dark mode. */
const neutralWindowBackground = { light: '#f5f5f5', dark: '#18181b' };
const windowBackgroundToken = { light: 'background', dark: 'surface' } as const satisfies Record<string, SurfaceToken>;

/** The system font stack lives in `styles.css`; an empty preference falls back to it. */
const systemFontVar = 'var(--font-system)';

export interface AppearanceInput {
  prefs: AppearancePrefs;
  /** The OS accent as `#rrggbb`, or `null` where the platform reports none. */
  systemAccent: string | null;
}

function resolveAccent({ prefs, systemAccent }: AppearanceInput): { light: Oklch; dark: Oklch } {
  if (prefs.accent === 'custom') return derivedAccent(prefs.customAccent);
  if (prefs.accent === 'system') return systemAccent ? derivedAccent(systemAccent) : presetAccents.blue;
  return presetAccents[prefs.accent];
}

/** The hue surfaces are tinted with, or `null` for HeroUI's own neutrals. */
function tintHue(input: AppearanceInput): number | null {
  const { background, backgroundHue } = input.prefs;
  if (background === 'neutral') return null;
  return background === 'custom' ? backgroundHue : resolveAccent(input).light[2];
}

function declarations(entries: Record<string, string>): string {
  return Object.entries(entries)
    .map(([key, value]) => `  ${key}: ${value};`)
    .join('\n');
}

/**
 * Generates the window's appearance stylesheet. It is unlayered and declares only variables nothing else in the app
 * declares at the same level, so it wins over HeroUI's layered theme and does not depend on stylesheet order.
 */
export function appearanceCss(input: AppearanceInput): string {
  const { prefs, systemAccent } = input;
  const accent = resolveAccent(input);
  const light = accentTokens(accent.light);
  const dark = accentTokens(accent.dark);

  const root: Record<string, string> = {
    '--accent': light.color,
    '--accent-foreground': light.foreground,
    '--font-ui': prefs.uiFont || systemFontVar,
    '--message-font-size': `${prefs.messageFontSize / 16}rem`,
    'dynamic-range-limit': prefs.hdr ? 'no-limit' : 'standard',
  };
  const darkRoot: Record<string, string> = {
    '--accent': dark.color,
    '--accent-foreground': dark.foreground,
  };

  // Settings swatches preview the custom and system accents through `[data-accent]` in `styles.css`.
  const swatches: [string, { light: Oklch; dark: Oklch } | null][] = [
    ['custom', derivedAccent(prefs.customAccent)],
    ['system', systemAccent ? derivedAccent(systemAccent) : null],
  ];
  for (const [name, value] of swatches) {
    if (!value) continue;
    const lightTokens = accentTokens(value.light);
    const darkTokens = accentTokens(value.dark);
    root[`--accent-${name}`] = lightTokens.color;
    root[`--accent-${name}-foreground`] = lightTokens.foreground;
    root[`--accent-${name}-dark`] = darkTokens.color;
    root[`--accent-${name}-dark-foreground`] = darkTokens.foreground;
  }

  const hue = tintHue(input);
  if (hue !== null) {
    for (const token of Object.keys(surfaceLadder.light) as SurfaceToken[]) {
      root[`--${token}`] = css([surfaceLadder.light[token], tintChroma.light[token], hue]);
      darkRoot[`--${token}`] = css([surfaceLadder.dark[token], tintChroma.dark[token], hue]);
    }
  }

  return `:root {\n${declarations(root)}\n}\n\n:root.dark {\n${declarations(darkRoot)}\n}\n`;
}

/** The native window background for the current appearance, so resizing and the first frame show no flash. */
export function windowBackground(input: AppearanceInput, dark: boolean): string {
  const hue = tintHue(input);
  const mode = dark ? 'dark' : 'light';
  if (hue === null) return neutralWindowBackground[mode];
  const token = windowBackgroundToken[mode];
  return oklchToHex([surfaceLadder[mode][token], tintChroma[mode][token], hue]);
}
