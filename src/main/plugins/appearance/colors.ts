import type { AccentPreset, AppearancePrefs } from '#main/plugins/prefs/service.ts';
import { customTheme, defaultTheme, type Theme, themes, tintedTheme } from './themes.ts';

type Mode = 'light' | 'dark';

const modes: readonly Mode[] = ['light', 'dark'];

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

function css([l, c, h]: Oklch) {
  return `oklch(${round(l, 4)} ${round(c, 4)} ${round(h, 1)})`;
}

function round(value: number, digits: number) {
  return Number(value.toFixed(digits));
}

function foregroundFor(lightness: number): string {
  return lightness >= 0.72 ? darkForeground : lightForeground;
}

function srgbToLinear(channel: number) {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(channel: number) {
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

/** Mixes two `#rrggbb` colors in OKLab, as CSS `color-mix(in oklab, …)` does; `share` is how much of `b`. */
function mix(a: string, b: string, share: number) {
  const [l1, c1, h1] = hexToOklch(a);
  const [l2, c2, h2] = hexToOklch(b);
  const rad = Math.PI / 180;
  const lerp = (from: number, to: number) => from + (to - from) * share;
  const x = lerp(c1 * Math.cos(h1 * rad), c2 * Math.cos(h2 * rad));
  const y = lerp(c1 * Math.sin(h1 * rad), c2 * Math.sin(h2 * rad));
  const hue = Math.atan2(y, x) / rad;
  return oklchToHex([lerp(l1, l2), Math.hypot(x, y), hue < 0 ? hue + 360 : hue]);
}

/** WCAG relative luminance of `#rrggbb`. */
function luminance(hex: string) {
  const channel = (start: number) => srgbToLinear(Number.parseInt(hex.slice(start, start + 2), 16) / 255);
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** WCAG contrast ratio of two `#rrggbb` colors, from 1 to 21. */
function contrast(a: string, b: string) {
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** The two accent foregrounds as `#rrggbb`, to measure against. */
const lightForegroundHex = oklchToHex([0.99, 0, 0]);
const darkForegroundHex = oklchToHex([0.2103, 0.0059, 285.89]);

/** A built-in theme's own color as the accent; the text on it is whichever of the two foregrounds reads better. */
function themeAccent(hex: string): AccentTokens {
  const light = contrast(hex, lightForegroundHex) >= contrast(hex, darkForegroundHex);
  return { color: hex, foreground: light ? lightForeground : darkForeground };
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

/**
 * How far each surface of a built-in theme sits from its background towards its text color. A theme gives only those
 * two colors, so every theme layers the same way. Dark surfaces rise above the page in the order HeroUI's do; light
 * ones are a shade darker than the page, as light editor themes have their panels, which leaves fields, popovers and
 * the selected segment on the page color itself.
 */
const themeSteps = {
  light: {
    surface: 0.06,
    'surface-secondary': 0.085,
    'surface-tertiary': 0.105,
    overlay: 0,
    default: 0.09,
    'field-background': 0,
    segment: 0,
    border: 0.14,
    separator: 0.1,
  },
  dark: {
    surface: 0.09,
    'surface-secondary': 0.13,
    'surface-tertiary': 0.155,
    overlay: 0.09,
    default: 0.155,
    'field-background': 0.09,
    segment: 0.28,
    border: 0.17,
    separator: 0.13,
  },
} satisfies Record<Mode, Record<Exclude<SurfaceToken, 'background' | 'muted'>, number>>;

/** Secondary text has to read on the page (4.5:1) without matching the text color, which caps how strong it gets. */
function mutedText(background: string, foreground: string) {
  for (let share = 0.55; share < 0.85; share += 0.05) {
    const color = mix(background, foreground, share);
    if (contrast(color, background) >= 4.5) return color;
  }
  return mix(background, foreground, 0.85);
}

/** The two colors every surface is mixed from: a built-in theme's, or a picked background with the mode's text. */
type Palette = Pick<Theme, 'dark' | 'background' | 'foreground'>;

function themeSurfaces(theme: Palette): Record<SurfaceToken, string> {
  const { background, foreground } = theme;
  const steps = themeSteps[theme.dark ? 'dark' : 'light'];
  return {
    background,
    surface: mix(background, foreground, steps.surface),
    'surface-secondary': mix(background, foreground, steps['surface-secondary']),
    'surface-tertiary': mix(background, foreground, steps['surface-tertiary']),
    overlay: mix(background, foreground, steps.overlay),
    default: mix(background, foreground, steps.default),
    'field-background': mix(background, foreground, steps['field-background']),
    segment: mix(background, foreground, steps.segment),
    border: mix(background, foreground, steps.border),
    separator: mix(background, foreground, steps.separator),
    muted: mutedText(background, foreground),
  };
}

/** The lightness a picked background is kept within, so the mode's text and its `dark:` styles still suit it. */
const backgroundLightness = { light: [0.86, 1], dark: [0, 0.36] } as const;
const maxBackgroundChroma = 0.12;

/** A picked background as a theme of its own, read with the mode's usual text color. */
function pickedBackground(prefs: AppearancePrefs, mode: Mode): Palette {
  const [l, c, h] = hexToOklch(mode === 'dark' ? prefs.backgroundDark : prefs.backgroundLight);
  const [min, max] = backgroundLightness[mode];
  return {
    dark: mode === 'dark',
    background: oklchToHex([Math.min(Math.max(l, min), max), Math.min(c, maxBackgroundChroma), h]),
    foreground: mode === 'dark' ? lightForegroundHex : darkForegroundHex,
  };
}

/**
 * HeroUI's page color with a trace of `hue`: what the picked backgrounds start from, and what the hue that earlier
 * versions stored turns into.
 */
export function tintedBackground(hue: number, mode: Mode): string {
  return oklchToHex([surfaceLadder[mode].background, tintChroma[mode].background, hue]);
}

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

/** The saved theme choice for a mode (`default`, `tinted`, `custom`, or a built-in id). */
function themeChoiceOf(prefs: AppearancePrefs, mode: Mode) {
  return mode === 'dark' ? prefs.darkTheme : prefs.lightTheme;
}

/** The built-in theme chosen for a mode, if any. */
function themeOf(prefs: AppearancePrefs, mode: Mode): Theme | undefined {
  return themes.get(themeChoiceOf(prefs, mode));
}

/** The accent as the app tunes it: a preset, or tokens derived from a picked color. */
function ownAccent({ prefs, systemAccent }: AppearanceInput): Record<Mode, Oklch> {
  if (prefs.accent === 'custom') return derivedAccent(prefs.customAccent);
  if (prefs.accent === 'system') return systemAccent ? derivedAccent(systemAccent) : presetAccents.blue;
  return presetAccents[prefs.accent];
}

/** The accent of one mode. A built-in theme replaces the presets it has a color of its own for. */
function modeAccent(input: AppearanceInput, mode: Mode): AccentTokens {
  const { accent } = input.prefs;
  const preset = accent === 'system' && !input.systemAccent ? 'blue' : accent;
  const themed = preset === 'custom' || preset === 'system' ? undefined : themeOf(input.prefs, mode)?.accents[preset];
  return themed ? themeAccent(themed) : accentTokens(ownAccent(input)[mode]);
}

/** What a mode's surfaces are mixed from, where they are not HeroUI's ladder. */
function paletteOf(prefs: AppearancePrefs, mode: Mode): Palette | undefined {
  const choice = themeChoiceOf(prefs, mode);
  if (choice === customTheme) return pickedBackground(prefs, mode);
  return themes.get(choice);
}

/** HeroUI's own page background, which a mode shows while neutral. */
const neutralBackground = {
  light: 'oklch(0.9702 0 0)',
  dark: 'oklch(0.12 0.005 285.823)',
} satisfies Record<Mode, string>;

/** The page background of one mode when tinted with the current accent hue. */
function accentTintedBackground(input: AppearanceInput, mode: Mode) {
  return css([surfaceLadder[mode].background, tintChroma[mode].background, ownAccent(input).light[2]]);
}

/** The surfaces of one mode, where they differ from HeroUI's. */
function modeSurfaces(input: AppearanceInput, mode: Mode): Partial<Record<SurfaceToken, string>> {
  const choice = themeChoiceOf(input.prefs, mode);
  const palette = paletteOf(input.prefs, mode);
  if (palette) return themeSurfaces(palette);
  if (choice === defaultTheme || choice !== tintedTheme) return {};
  // Following the accent keeps HeroUI's ladder and only gives it the accent's hue.
  const hue = ownAccent(input).light[2];
  const ladder = surfaceLadder[mode];
  return Object.fromEntries(
    (Object.keys(ladder) as SurfaceToken[]).map((token) => [token, css([ladder[token], tintChroma[mode][token], hue])]),
  );
}

function rule(selector: string, entries: Record<string, string>) {
  const body = Object.entries(entries)
    .map(([key, value]) => `  ${key}: ${value};`)
    .join('\n');
  return `${selector} {\n${body}\n}`;
}

/**
 * Generates the window's appearance stylesheet. It is unlayered and declares only variables nothing else in the app
 * declares at the same level, so it wins over HeroUI's layered theme and does not depend on stylesheet order.
 */
export function appearanceCss(input: AppearanceInput): string {
  const { prefs, systemAccent } = input;
  const nativeFont = prefs.fontStyle === 'native';
  const root: Record<string, string> = {
    '--font-ui': prefs.uiFont || systemFontVar,
    '--font-smoothing': nativeFont ? 'auto' : 'antialiased',
    '--cecilia-weight-item': nativeFont ? '400' : '500',
    ...(nativeFont ? { '--font-weight-semibold': '500', '--font-weight-bold': '600' } : {}),
    '--message-font-size': `${prefs.messageFontSize / 16}rem`,
    'dynamic-range-limit': prefs.hdr ? 'no-limit' : 'standard',
  };

  // Settings swatches preview the custom and system accents through `[data-accent]` in `styles.css`.
  const swatches: [string, Record<Mode, Oklch> | null][] = [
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
  // The theme lists preview Cecilia's neutral, accent-tinted, and clamped custom surfaces per mode.
  for (const mode of modes) {
    root[`--cecilia-${mode}-default-bg`] = neutralBackground[mode];
    root[`--cecilia-${mode}-tinted-bg`] = accentTintedBackground(input, mode);
    root[`--cecilia-${mode}-custom-bg`] = pickedBackground(prefs, mode).background;
    root[`--cecilia-${mode}-accent`] = css(ownAccent(input)[mode]);
  }

  const rules = [rule(':root', root)];
  for (const mode of modes) {
    // Not a bare `:root` for light mode: being unlayered, its surfaces would beat HeroUI's dark theme as well.
    const selector = mode === 'dark' ? ':root.dark' : ':root:not(.dark)';
    const accent = modeAccent(input, mode);
    const tokens: Record<string, string> = { '--accent': accent.color, '--accent-foreground': accent.foreground };
    for (const [token, color] of Object.entries(modeSurfaces(input, mode))) tokens[`--${token}`] = color;
    const theme = themeOf(prefs, mode);
    if (theme) {
      // HeroUI sets these apart from `--foreground`, as fixed light or dark text.
      for (const token of ['foreground', 'default-foreground', 'field-foreground', 'segment-foreground']) {
        tokens[`--${token}`] = theme.foreground;
      }
    }
    rules.push(rule(selector, tokens));
    // The preset swatches in the settings show the theme's own colors.
    for (const preset of Object.keys(presetAccents) as AccentPreset[]) {
      const color = theme?.accents[preset];
      if (!color) continue;
      const swatch = themeAccent(color);
      rules.push(
        rule(`${selector} [data-accent="${preset}"]`, {
          '--accent': swatch.color,
          '--accent-foreground': swatch.foreground,
        }),
      );
    }
  }
  return `${rules.join('\n\n')}\n`;
}

/** The native window background for the current appearance, so resizing and the first frame show no flash. */
export function windowBackground(input: AppearanceInput, dark: boolean): string {
  const mode = dark ? 'dark' : 'light';
  const token = windowBackgroundToken[mode];
  const palette = paletteOf(input.prefs, mode);
  if (palette) return themeSurfaces(palette)[token];
  if (themeChoiceOf(input.prefs, mode) !== tintedTheme) return neutralWindowBackground[mode];
  return oklchToHex([surfaceLadder[mode][token], tintChroma[mode][token], ownAccent(input).light[2]]);
}
