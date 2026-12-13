# Manifest & Packaging Reference

## `manifest.json` Schema (`apiVersion: 1`)

Every external Cecilia plugin requires a `manifest.json` at its root directory (or inside a single top-level folder in a `.zip` archive).

```json
{
  "$schema": "./node_modules/@acidify/cecilia-plugin-sdk/manifest.schema.json",
  "apiVersion": 1,
  "id": "my-plugin",
  "name": "示例插件",
  "description": "一句话介绍插件功能",
  "version": "1.0.0",
  "author": "Your Name",
  "permissions": ["storage"],
  "main": "main.mjs",
  "renderer": "renderer.mjs",
  "styles": "styles.css",
  "defaultConfig": {
    "enabledFeature": true
  }
}
```

### Field Rules

| Field           | Required | Constraints                                                                                                                |
| :-------------- | :------- | :------------------------------------------------------------------------------------------------------------------------- |
| `apiVersion`    | **Yes**  | Must be the integer `1` (`pluginApiVersion`). Missing or mismatched values are rejected on install and load.               |
| `id`            | **Yes**  | Matches `/^[a-z0-9][a-z0-9._-]{0,63}$/`. Must not collide with bundled Cecilia plugin IDs (`cecilia.*`).                   |
| `name`          | **Yes**  | 1–64 characters.                                                                                                           |
| `description`   | No       | Up to 200 characters (defaults to `""`).                                                                                   |
| `version`       | **Yes**  | 1–32 characters (e.g. `1.0.0`).                                                                                            |
| `author`        | No       | 1–64 characters.                                                                                                           |
| `permissions`   | No       | Array of `'network' \| 'secrets' \| 'storage' \| 'cache'`.                                                                 |
| `main`          | No       | Relative path inside plugin root; `.mjs`, `.js`, or `.cjs`. No `..`, leading `/`, `\`, or hidden segments.                 |
| `renderer`      | No       | Relative path inside plugin root; `.mjs` or `.js` (ESM). Served from `app://cecilia/ext-plugins/<id>/<path>?v=<rev>`.      |
| `styles`        | No       | Relative path inside plugin root; `.css`. Auto-mounted into `<head>` while active and removed on disable/uninstall/reload. |
| `defaultConfig` | No       | Plain JSON object merged as defaults under the user's persisted `config.json`.                                             |

### Archive & Runtime Limits

- Max `.zip` file size: **32 MiB**
- Max extracted entries: **512 files**, max total inflated size: **48 MiB**
- Symlinks escaping the plugin directory are rejected.
- Main-process crash guard: if Cecilia exits abnormally while activating an external plugin's `main` entry, Cecilia automatically disables that plugin on next startup.

## Building with `@acidify/cecilia-plugin-sdk/vite`

### Renderer-Only Plugin

`package.json`:

```json
{
  "name": "my-cecilia-plugin",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "vite build",
    "typecheck": "tsc --noEmit"
  },
  "devDependencies": {
    "@acidify/cecilia-plugin-sdk": "^0.1.0",
    "@tanstack/react-query": "^5.0.0",
    "@types/react": "^19.0.0",
    "react": "^19.0.0",
    "typescript": "^5.8.0",
    "vite": "^8.0.0"
  }
}
```

`vite.config.ts`:

```ts
import { ceciliaPlugin } from '@acidify/cecilia-plugin-sdk/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    ceciliaPlugin({
      entry: 'src/renderer.tsx',
      zip: true,
    }),
  ],
});
```

What `ceciliaPlugin()` does automatically:
1. Registers `ceciliaRendererBridge()`, rewriting `react`, `react/jsx-runtime`, `react/jsx-dev-runtime`, and `@tanstack/react-query` to virtual modules delegating to `globalThis.__CECILIA_SDK__`.
2. When `entry` is set, reads `manifest.json` and auto-configures `build.lib` (`formats: ['es']`, `fileName` from `manifest.renderer`, `cssFileName` from `manifest.styles`) plus `process.env.NODE_ENV = "production"`.
3. On `writeBundle`, validates `manifest.json`, copies it into `build.outDir`, verifies every declared entry (`main`, `renderer`, `styles`) exists, and optionally emits `<id>-<version>.zip` (or a custom path passed to `zip`).

### Dual-Process Plugin (`main` + `renderer`)

Build `main.mjs` first with `tsdown`, then build the renderer with `emptyOutDir: false` so both artifacts end up in `dist/` and in the `.zip`:

`tsdown.config.ts`:

```ts
import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: { main: 'src/main.ts' },
  outDir: 'dist',
  format: 'esm',
  platform: 'node',
  target: 'node24',
  clean: true,
  dts: false,
  minify: true,
  outExtensions: () => ({ js: '.mjs' }),
});
```

`vite.config.ts`:

```ts
import { ceciliaPlugin } from '@acidify/cecilia-plugin-sdk/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    ceciliaPlugin({
      entry: 'src/renderer.tsx',
      zip: true,
    }),
  ],
  build: {
    outDir: 'dist',
    emptyOutDir: false,
  },
});
```

`package.json` scripts:

```json
{
  "scripts": {
    "build:main": "tsdown",
    "build:renderer": "vite build",
    "build": "pnpm run build:main && pnpm run build:renderer"
  }
}
```

### Main-Only or Pure-CSS Packaging

Call `packagePluginZip(sourceDir, outZipPath)` from `@acidify/cecilia-plugin-sdk/vite` in a Node script (zero external zip dependencies):

```ts
import { packagePluginZip } from '@acidify/cecilia-plugin-sdk/vite';

const result = await packagePluginZip('dist', 'dist-release/my-plugin-1.0.0.zip');
console.log(`Packed ${result.fileCount} files (${result.bytes} bytes) -> ${result.zipPath}`);
```

### `tsconfig.json` Essentials

Include `"types": ["vite/client", "node"]` when importing `.css` files in `src/renderer.tsx` so TypeScript recognizes side-effect CSS imports:

```json
{
  "compilerOptions": {
    "target": "ES2024",
    "lib": ["ES2024", "DOM", "DOM.Iterable"],
    "module": "Preserve",
    "moduleResolution": "Bundler",
    "jsx": "react-jsx",
    "types": ["vite/client", "node"],
    "noEmit": true,
    "strict": true,
    "verbatimModuleSyntax": true
  },
  "include": ["src", "vite.config.ts", "tsdown.config.ts"]
}
```
