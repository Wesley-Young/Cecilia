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
  "minCeciliaVersion": "0.26.0",
  "permissions": ["storage"],
  "main": "main.mjs",
  "renderer": "renderer.mjs",
  "styles": "styles.css",
  "update": {
    "provider": "github-release",
    "repo": "your-org/cecilia-plugin-example"
  },
  "defaultConfig": {
    "enabledFeature": true,
    "limit": 20
  },
  "configSchema": {
    "enabledFeature": {
      "type": "boolean",
      "title": "启用功能",
      "description": "开启后在聊天界面中生效",
      "default": true
    },
    "limit": {
      "type": "number",
      "title": "条数上限",
      "default": 20,
      "min": 5,
      "max": 100,
      "step": 5
    }
  }
}
```

### Field Rules

| Field               | Required | Constraints                                                                                                                                                    |
| :------------------ | :------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apiVersion`        | **Yes**  | Must be the integer `1` (`pluginApiVersion`). Missing or mismatched values are rejected on install and load.                                                   |
| `id`                | **Yes**  | Matches `/^[a-z0-9][a-z0-9._-]{0,63}$/`. Must not collide with bundled Cecilia plugin IDs (`cecilia.*`).                                                       |
| `name`              | **Yes**  | 1–64 characters.                                                                                                                                               |
| `description`       | No       | Up to 200 characters (defaults to `""`). Shown truncated on the plugin list row and in full inside the plugin details dialog.                                  |
| `version`           | **Yes**  | 1–32 characters (e.g. `1.0.0`). Must be valid SemVer 2.0.0 when `update` is declared.                                                                          |
| `author`            | No       | 1–64 characters.                                                                                                                                               |
| `minCeciliaVersion` | No       | Optional SemVer 2.0.0 string (e.g. `0.26.0`). Cecilia blocks installing or updating the plugin when the running host version is lower.                         |
| `permissions`       | No       | Unique array of `ExtensionPermission` strings (see table below). Request only what you actually call.                                                          |
| `main`              | No       | Relative path inside plugin root; `.mjs`, `.js`, or `.cjs`. No `..`, leading `/`, `\`, or hidden segments. Displayed as an elevated capability during install. |
| `renderer`          | No       | Relative path inside plugin root; `.mjs` or `.js` (ESM). Served from `app://cecilia/ext-plugins/<id>/<path>?v=<rev>`.                                          |
| `styles`            | No       | Relative path inside plugin root; `.css`. Auto-mounted into `<head>` while active and removed on disable/uninstall/reload.                                     |
| `defaultConfig`     | No       | Plain JSON object merged as defaults under the user's persisted `config.json`.                                                                                 |
| `configSchema`      | No       | Declarative settings schema automatically rendered by Cecilia's plugin settings dialog (unless overridden by `ctx.settings.registerPanel`).                    |
| `update`            | No       | Optional declarative update source (`github-release` or `json`) managed by Cecilia's host updater. Omitting it disables online update checks for the plugin.   |

### Permissions (`permissions`)

All permissions are enforced at runtime in both main and renderer contexts—calling a gated API without declaring its permission throws an error.

| Permission      | Elevated? | APIs Unlocked                                                                                                                                                                                                                                                        |
| :-------------- | :-------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chat:read`     | No        | `ctx.chat.listConversations`, `useConversations`, `onConversationsChange`, `getConversation`, `getMessages`, `getMessagesAround`, `searchMessages`; `ctx.events.on` for chat/conversation events (`message:*`, `conversation:*`)                                     |
| `chat:write`    | **Yes**   | `ctx.chat.send`, `repeat`, `toggleReaction`, `recall`; `ctx.composer.clearDraft`, `replaceDraft`, `insert`, `insertText`, `setReply`                                                                                                                                 |
| `chat:raw`      | **Yes**   | `ctx.chat.getRawMessage` (both main and renderer; returns raw server Protobuf bytes)                                                                                                                                                                                 |
| `contacts:read` | No        | `ctx.contacts.listFriends`, `getFriend`, `listGroups`, `getGroup`, `getGroupMembers`                                                                                                                                                                                 |
| `media:read`    | No        | `ctx.media.resolveUrl`, `ctx.media.read` (both main and renderer; bounded binary media reads reusing host caches); `ctx.faces.useCustomFaces`, `useMarketFaces`, `useCustomFaceAsset`, `resolveCustomFaceSend`, `resolveMarketFaceSend`, `loadCustomFaceInlineImage` |
| `network`       | No        | `ctx.net.fetch` (main process, proxy-aware)                                                                                                                                                                                                                          |
| `secrets`       | No        | `ctx.secrets.get/set/delete` (main process) and `type: "secret"` fields in `configSchema`                                                                                                                                                                            |
| `storage`       | No        | `ctx.storage.global.*` and `ctx.storage.profile.*` (both main and renderer)                                                                                                                                                                                          |
| `cache`         | No        | `ctx.cache.get/set/delete/clear` (both main and renderer) and `ctx.cache.dir` / `registerCleaner` (main)                                                                                                                                                             |
| `notifications` | No        | `ctx.notifications.onBeforeNotify` (main process)                                                                                                                                                                                                                    |
| `shell:ui`      | No        | `ctx.menu.addItem`, `ctx.tray.addMenuItem`, `ctx.window.insertCSS`, `ctx.window.focus` (main process)                                                                                                                                                                |

> **Zero-permission plugins**: Pure renderer UI plugins that only read props passed into slots/renderers and persist simple preferences in `config` (e.g. `examples/anti-recall`) do not need any `permissions` at all.

### Declarative `configSchema` Fields

Each entry in `configSchema` maps a config key to a field definition with required `type` and `title` (1–64 chars) plus optional `description` (up to 200 chars):

| `type`          | Additional Properties                                                                      | Storage                                                                                                                  |
| :-------------- | :----------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------- |
| `'boolean'`     | `default?: boolean`                                                                        | Persisted in plugin `config` (`ctx.config`)                                                                              |
| `'string'`      | `default?: string`, `placeholder?`, `minLength?`, `maxLength?`, `monospace?`, `multiline?` | Persisted in plugin `config`                                                                                             |
| `'number'`      | `default?: number`, `min?`, `max?`, `step?`                                                | Persisted in plugin `config`                                                                                             |
| `'enum'`        | `default?: string`, `options: { value: string; label: string }[]` (at least 1)             | Persisted in plugin `config`                                                                                             |
| `'secret'`      | `placeholder?`                                                                             | Stored encrypted via Electron `safeStorage` (requires `"secrets"` permission; read in `main` via `ctx.secrets.get(key)`) |
| `'string-list'` | `default?: string[]`, `placeholder?`, `maxItems?`                                          | Persisted in plugin `config` as `string[]`                                                                               |

### Declarative Updates (`update`)

Plugins can opt into host-managed update checks and one-click upgrades by declaring an optional `update` object in `manifest.json` (dev-linked folders are always skipped). All requests run in Cecilia's main process through the configured network proxy with ETag/cooldown caching.

#### Option 1: GitHub Releases (`provider: "github-release"`)

```json
{
  "update": {
    "provider": "github-release",
    "repo": "example-org/cecilia-plugin-translator",
    "assetPattern": "example.translator-*.zip",
    "includePrerelease": false
  }
}
```

- `repo` (**required**): `owner/name` matching `/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/`.
- `assetPattern` (optional): filename glob (`*` / `?`, no path separators). When omitted, Cecilia prefers a unique `<id>-*.zip` asset (matching `ceciliaPlugin({ zip: true })`'s default output) and falls back to the release's sole `.zip` asset; multiple ambiguous `.zip` assets fail the check with an error.
- `includePrerelease` (optional, default `false`): when `false`, Cecilia probes `releases/latest` redirects before calling the GitHub REST API (zero API quota when up-to-date); when `true`, non-draft prereleases are included.
- Version tags strip a leading `v`/`V` and are compared as SemVer 2.0.0. Integrity is automatically verified if GitHub provides `asset.digest` (`sha256:...`) or if the release includes a sidecar `<asset>.sha256` file.

#### Option 2: Static JSON Feed (`provider: "json"`)

```json
{
  "update": {
    "provider": "json",
    "url": "https://plugins.example.com/translator/update.json"
  }
}
```

Expected remote JSON payload (`ExternalPluginJsonUpdateFeed`):

```json
{
  "version": "1.1.0",
  "downloadUrl": "https://plugins.example.com/translator/example.translator-1.1.0.zip",
  "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "changelog": "- 修复长消息截断问题",
  "releaseUrl": "https://plugins.example.com/translator/releases/1.1.0",
  "apiVersion": 1,
  "minCeciliaVersion": "0.26.0"
}
```

#### Update Security & Review Rules

- **Strict HTTPS**: `update.url`, `downloadUrl`, and every HTTP redirect hop must be public `https://` URLs (HTTP, `file://`, credentials, and loopback/private IP targets are blocked).
- **Package verification**: extracted `manifest.json` must keep the exact same `id`, declare a strictly higher SemVer `version`, match `apiVersion: 1`, and satisfy `minCeciliaVersion`.
- **Mandatory re-confirmation**: if an update adds any permission, introduces a `main` entrypoint for the first time, or modifies the `update` source, Cecilia pauses and shows a diff confirmation dialog before applying.
- **Atomic swap & preservation**: updates back up the previous directory, roll back on error, preserve the plugin's config/storage/secrets and enabled state, and hot-reload only the updated plugin.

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
    "@acidify/cecilia-plugin-sdk": "^0.2.0",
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
console.log(`Packed ${result.fileCount} files (${result.bytes} bytes, sha256=${result.sha256}) -> ${result.zipPath}`);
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

## Local Dev Linking & Hot Reload

Cecilia's **Developer Mode** supports linking a local directory directly into the extension host without copying files into `data/plugins/`.

### Recommended Watch Scripts

For a **renderer-only** plugin, add a `dev` script using Vite's watch mode (disable ZIP creation in watch mode for faster rebuilds):

```json
{
  "scripts": {
    "dev": "vite build --watch",
    "build": "vite build",
    "typecheck": "tsc --noEmit"
  }
}
```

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

For a **dual-process** plugin, run `tsdown --watch` and `vite build --watch` together (keep `build.emptyOutDir: false` in `vite.config.ts` and `clean: false` during watch so the two watchers do not wipe each other's output in `dist/`).

### How Cecilia's Hot-Reload Watcher Works

1. Enable **设置 → 通用 → 开发者模式**, then link the output directory (`dist/`, containing `manifest.json` and built entry files) via **设置 → 插件 → 安装插件 → 链接开发目录**.
2. While Developer Mode is on and the plugin is enabled, Cecilia watches the linked directory (`fs.watch`, recursive on macOS/Windows; root + declared entry parent dirs on Linux) and ignores `.git`, `node_modules`, `.DS_Store`, `.zip`, and editor swap/temp files.
3. File changes are debounced (~250ms) and trigger a single-plugin reload (`reloadOne`) that increments the plugin revision, reloads `main` (re-running `deactivate` → `activate`), re-imports `renderer` (`?v=<rev>`), and remounts `styles.css` (`?v=<rev>`).
4. If a mid-build save leaves `manifest.json` or an entry file temporarily invalid, the plugin switches to `异常` while keeping its watcher alive—the next clean build recovers it automatically.
5. Clicking the plugin title in **设置 → 插件** opens the details dialog, where clicking the displayed local directory path reveals it in the OS file manager.
6. Disabling the plugin or turning off Developer Mode stops all watchers immediately. Removing the link (**移除开发链接**) only clears the link entry from Cecilia's host state and never deletes files from your local workspace.
