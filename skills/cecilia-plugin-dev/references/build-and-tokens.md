# Build, Hot Reload & Semantic CSS Tokens

Only covers scaffolding and host tokens that cannot be read directly from `@acidify/cecilia-plugin-sdk` `.d.ts` files.

## Minimal Build Setups

### Renderer-Only (`vite.config.ts`)

```ts
import { ceciliaPlugin } from '@acidify/cecilia-plugin-sdk/vite';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => ({
  plugins: [
    ceciliaPlugin({
      entry: 'src/renderer.tsx',
      zip: mode !== 'development',
    }),
  ],
}));
```

`ceciliaPlugin()` bridges `react`, `react/jsx-runtime`, and `@tanstack/react-query` to `globalThis.__CECILIA_SDK__`, matches JS/CSS filenames to `manifest.json`, validates/copies `manifest.json` into `dist/`, and packages `<id>-<version>.zip` in production builds.

### Dual-Process (`main` + `renderer`)

Build `main.mjs` with `tsdown` first, then run `vite build` with `build.emptyOutDir: false` so `ceciliaPlugin()` validates and packs both entrypoints into one ZIP:

```ts
// tsdown.config.ts
import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: { main: 'src/main.ts' },
  outDir: 'dist',
  format: 'esm',
  platform: 'node',
  target: 'node24',
  clean: false,
  dts: false,
  minify: true,
  outExtensions: () => ({ js: '.mjs' }),
});
```

Keep `clean: false` during watch mode (`tsdown --watch` + `vite build --watch`) so the two watchers do not wipe each other's output in `dist/`.

### Main-Only or Pure-CSS Packaging

Use `packagePluginZip(sourceDir, outZipPath)` from `@acidify/cecilia-plugin-sdk/vite` (zero external zip dependencies).

### `tsconfig.json` Essentials

Include `"types": ["vite/client", "node"]` when importing `./styles.css` in `src/renderer.tsx`, with `"jsx": "react-jsx"`, `"moduleResolution": "Bundler"`, `"strict": true`, and `"verbatimModuleSyntax": true`.

## Developer Mode Hot Reload

1. Enable **设置 → 通用 → 开发者模式** in Cecilia.
2. Run an initial build so `dist/` contains `manifest.json` and all declared entrypoints.
3. Link `dist/` via **设置 → 插件 → 安装插件 → 链接开发目录** and run watch builds (`vite build --watch`, plus `tsdown --watch` if dual-process).
4. Cecilia watches the linked directory (~250ms debounce) and hot-reloads `main`, `renderer`, and `styles` in place. Removing a dev link never deletes local files.

## Semantic CSS Variables (`styles.css`)

Import `./styles.css` from `src/renderer.tsx` and declare `"styles": "styles.css"` in `manifest.json`. Always prefix selectors with a unique plugin namespace and use Cecilia's semantic tokens:

| Token                                                                    | Usage                                                                                     |
| :----------------------------------------------------------------------- | :---------------------------------------------------------------------------------------- |
| `var(--surface)` / `var(--background)`                                   | Card/panel surface and page background                                                    |
| `var(--foreground)` / `var(--muted)`                                     | Primary and secondary text                                                                |
| `var(--separator)`                                                       | Hairline borders and dividers                                                             |
| `var(--default)` / `var(--default-hover)`                                | Neutral fill and row/button hover surface                                                 |
| `var(--accent-soft)` / `var(--accent-soft-foreground)`                   | Soft accent highlight + high-contrast text (safe on bright/yellow themes)                 |
| `var(--danger)` / `var(--danger-soft)` / `var(--danger-soft-foreground)` | Destructive/error accents and soft banners                                                |
| `var(--bubble-in)` / `var(--bubble-in-foreground)`                       | Message-stream card surface and text                                                      |
| `var(--overlay-shadow)`                                                  | Floating popover/menu elevation shadow (note: `--overlay-shadow`, not `--shadow-overlay`) |
| `var(--font-ui)`                                                         | Default system UI font stack                                                              |
