import type { AccentPreset } from '#main/plugins/prefs/service.ts';

/** A built-in color theme: the two colors every surface is derived from, and its own take on the accent presets. */
export interface Theme {
  label: string;
  dark: boolean;
  /** The theme's editor background, which the page takes. */
  background: string;
  /** Its default text color. */
  foreground: string;
  /** The theme's own color for each accent preset its palette has one for. */
  accents: Partial<Record<AccentPreset, string>>;
}

/** The accent presets in the order of the palette columns below. Kept here: the preferences load this module. */
const paletteColumns = [
  'blue',
  'purple',
  'pink',
  'red',
  'orange',
  'yellow',
  'green',
] as const satisfies readonly AccentPreset[];

/**
 * The colors each theme publishes for its editor: background, text, and the palette entry of each accent hue (`-`
 * where the palette has none; a palette without a blue gives its cyan).
 *
 * id                   | label                | kind  | page    | text    | blue    purple  pink    red     orange  yellow  green
 */
const table = `
one-dark-pro         | One Dark Pro         | dark  | #282c34 | #abb2bf | #61afef #c678dd -       #e06c75 #d19a66 #e5c07b #98c379
one-light            | One Light            | light | #fafafa | #383a42 | #4078f2 #a626a4 -       #e45649 #986801 #c18401 #50a14f
catppuccin-latte     | Catppuccin Latte     | light | #eff1f5 | #4c4f69 | #1e66f5 #8839ef #ea76cb #d20f39 #fe640b #df8e1d #40a02b
catppuccin-frappe    | Catppuccin Frappé    | dark  | #303446 | #c6d0f5 | #8caaee #ca9ee6 #f4b8e4 #e78284 #ef9f76 #e5c890 #a6d189
catppuccin-macchiato | Catppuccin Macchiato | dark  | #24273a | #cad3f5 | #8aadf4 #c6a0f6 #f5bde6 #ed8796 #f5a97f #eed49f #a6da95
catppuccin-mocha     | Catppuccin Mocha     | dark  | #1e1e2e | #cdd6f4 | #89b4fa #cba6f7 #f5c2e7 #f38ba8 #fab387 #f9e2af #a6e3a1
nord                 | Nord                 | dark  | #2e3440 | #d8dee9 | #5e81ac #b48ead -       #bf616a #d08770 #ebcb8b #a3be8c
dracula              | Dracula              | dark  | #282a36 | #f8f8f2 | #8be9fd #bd93f9 #ff79c6 #ff5555 #ffb86c #f1fa8c #50fa7b
dracula-alucard      | Dracula Alucard      | light | #fffbeb | #1f1f1f | #036a96 #644ac9 #a3144d #cb3a2a #a34d14 #846e15 #14710a
tokyo-night          | Tokyo Night          | dark  | #1a1b26 | #a9b1d6 | #7aa2f7 #bb9af7 -       #f7768e #ff9e64 #e0af68 #9ece6a
tokyo-night-storm    | Tokyo Night Storm    | dark  | #24283b | #a9b1d6 | #7aa2f7 #bb9af7 -       #f7768e #ff9e64 #e0af68 #9ece6a
tokyo-night-light    | Tokyo Night Light    | light | #e6e7ed | #343b59 | #2959aa #7b43ba -       #8c4351 #965027 #8f5e15 #385f0d
gruvbox-dark         | Gruvbox Dark         | dark  | #282828 | #ebdbb2 | #83a598 #d3869b -       #fb4934 #fe8019 #fabd2f #b8bb26
gruvbox-light        | Gruvbox Light        | light | #fbf1c7 | #3c3836 | #076678 #8f3f71 -       #9d0006 #af3a03 #b57614 #79740e
solarized-light      | Solarized Light      | light | #fdf6e3 | #657b83 | #268bd2 #6c71c4 #d33682 #dc322f #cb4b16 #b58900 #859900
solarized-dark       | Solarized Dark       | dark  | #002b36 | #839496 | #268bd2 #6c71c4 #d33682 #dc322f #cb4b16 #b58900 #859900
github-light         | GitHub Light         | light | #ffffff | #1f2328 | #0550ae #6639ba #bf3989 #cf222e #953800 #9a6700 #116329
github-dark          | GitHub Dark          | dark  | #0d1117 | #f0f6fc | #79c0ff #d2a8ff #ff9bce #ff7b72 #ffa657 #e3b341 #7ee787
github-dark-dimmed   | GitHub Dark Dimmed   | dark  | #212830 | #d1d7e0 | #6cb6ff #dcbdfb #fc8dc7 #f47067 #f69d50 #daaa3f #8ddb8c
rose-pine            | Rosé Pine            | dark  | #191724 | #e0def4 | #31748f #c4a7e7 #ebbcba #eb6f92 -       #f6c177 -
rose-pine-moon       | Rosé Pine Moon       | dark  | #232136 | #e0def4 | #3e8fb0 #c4a7e7 #ea9a97 #eb6f92 -       #f6c177 -
rose-pine-dawn       | Rosé Pine Dawn       | light | #faf4ed | #575279 | #286983 #907aa9 #d7827e #b4637a -       #ea9d34 -
ayu-light            | Ayu Light            | light | #fcfcfc | #5c6166 | #22a4e6 #a37acc #f2a191 #f07171 #fa8532 #eba400 #86b300
ayu-mirage           | Ayu Mirage           | dark  | #242936 | #cccac2 | #73d0ff #dfbfff #f29e74 #f28779 #ffa659 #ffcd66 #d5ff80
ayu-dark             | Ayu Dark             | dark  | #10141c | #bfbdb6 | #59c2ff #d2a6ff #f29668 #f07178 #ff8f40 #ffb454 #aad94c
everforest-dark      | Everforest Dark      | dark  | #2d353b | #d3c6aa | #7fbbb3 #d699b6 -       #e67e80 #e69875 #dbbc7f #a7c080
everforest-light     | Everforest Light     | light | #fdf6e3 | #5c6a72 | #3a94c5 #df69ba -       #f85552 #f57d26 #dfa000 #8da101
monokai              | Monokai              | dark  | #272822 | #f8f8f2 | #66d9ef #ae81ff -       #f92672 #fd971f #e6db74 #a6e22e
material-oceanic     | Material Oceanic     | dark  | #263238 | #b0bec5 | #82aaff #c792ea -       #f07178 #f78c6c #ffcb6b #c3e88d
material-darker      | Material Darker      | dark  | #212121 | #b0bec5 | #82aaff #c792ea -       #f07178 #f78c6c #ffcb6b #c3e88d
material-palenight   | Material Palenight   | dark  | #292d3e | #a6accd | #82aaff #c792ea -       #f07178 #f78c6c #ffcb6b #c3e88d
material-deep-ocean  | Material Deep Ocean  | dark  | #0f111a | #8f93a2 | #82aaff #c792ea -       #f07178 #f78c6c #ffcb6b #c3e88d
material-lighter     | Material Lighter     | light | #fafafa | #546e7a | #6182b8 #7c4dff -       #e53935 #f76d47 #f6a434 #91b859
night-owl            | Night Owl            | dark  | #011627 | #d6deeb | #82aaff #c792ea #ff5874 #ef5350 #f78c6c #ffcb8b #c5e478
night-owl-light      | Night Owl Light      | light | #fbfbfb | #403f53 | #4876d6 #994cc3 #aa0982 #de3d3b -       #e0af02 #08916a
kanagawa-wave        | Kanagawa Wave        | dark  | #1f1f28 | #dcd7ba | #7e9cd8 #957fb8 #d27e99 #e46876 #ffa066 #e6c384 #98bb6c
kanagawa-dragon      | Kanagawa Dragon      | dark  | #181616 | #c5c9c5 | #8ba4b0 #8992a7 #a292a3 #c4746e #b6927b #c4b28a #8a9a7b
kanagawa-lotus       | Kanagawa Lotus       | light | #f2ecbc | #545464 | #4d699b #624c83 #b35b79 #c84053 #cc6d00 #77713f #6f894e
`;

/** The built-in themes by id, in the order the settings list them. */
export const themes: ReadonlyMap<string, Theme> = new Map(
  table
    .trim()
    .split('\n')
    .map((row) => {
      const [id = '', label = '', kind, background = '', foreground = '', palette = ''] = row
        .split('|')
        .map((cell) => cell.trim());
      const colors = palette.split(/\s+/);
      const accents: Theme['accents'] = {};
      paletteColumns.forEach((preset, index) => {
        const color = colors[index];
        if (color?.startsWith('#')) accents[preset] = color;
      });
      return [id, { label, dark: kind === 'dark', background, foreground, accents }];
    }),
);

/** Stands for the app's neutral colors where a theme can be chosen. */
export const defaultTheme = 'default';

/** Stands for the app's colors softly tinted with the current accent hue. */
export const tintedTheme = 'tinted';

/** Stands for surfaces derived from a user-picked background color for that mode. */
export const customTheme = 'custom';

/** Whether `value` names one of the app's surface modes or a built-in theme of the given kind. */
export function isThemeChoice(value: unknown, dark: boolean): value is string {
  return (
    value === defaultTheme ||
    value === tintedTheme ||
    value === customTheme ||
    (typeof value === 'string' && themes.get(value)?.dark === dark)
  );
}

/** What the settings need to list a theme. */
export interface ThemeSummary {
  id: string;
  label: string;
  dark: boolean;
  background: string;
  foreground: string;
  /** The theme's blue, which the default accent maps to. */
  accent: string;
}

export const themeSummaries: readonly ThemeSummary[] = [...themes].map(([id, theme]) => ({
  id,
  label: theme.label,
  dark: theme.dark,
  background: theme.background,
  foreground: theme.foreground,
  accent: theme.accents.blue ?? theme.foreground,
}));
