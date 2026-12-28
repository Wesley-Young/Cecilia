---
name: cecilia-plugin-dev
description: >-
  Guide for developing, styling, building, and packaging external Cecilia desktop IM plugins with
  `@acidify/cecilia-plugin-sdk`. Use when creating a new Cecilia plugin, adding main-process or
  renderer-process hooks, building plugin settings or composer UIs, configuring Vite/tsdown builds,
  or troubleshooting external plugin manifests, styles, or ZIP packaging.
---

# Cecilia Plugin Development (`@acidify/cecilia-plugin-sdk`)

Build external Cecilia plugins targeting Plugin API v1 (`apiVersion: 1`) using `@acidify/cecilia-plugin-sdk`.

## 1. Choose the Right Plugin Shape

Pick the minimal entrypoint set that satisfies the feature—omit `main` whenever possible because main-process plugins run in Electron's full Node.js environment and show an elevated security warning during installation.

| Plugin Shape | `manifest.json` Entrypoints | Best For |
| :--- | :--- | :--- |
| **Pure CSS** | `styles` | Theme tweaks, layout hiding, visual refinements with zero JS |
| **Renderer-only** | `renderer` (+ optional `styles`) | Message row/inline/notice/standalone/segment renderers, link previews/handlers, `beforeSend`/`afterSend` hooks, composer toolbars/triggers/paste/drop, command palette & shortcuts, context menus, chat side panels, top-level nav views, declarative or custom settings UI, domain event listeners |
| **Main-only** | `main` | Notification filtering/rewriting (`onBeforeNotify`), rich app/tray menus with submenus/accelerators, `window.insertCSS` / `window.focus`, account status triggers, local HTTP/OS integrations |
| **Dual-process** | `main` + `renderer` (+ optional `styles`) | Features combining Node.js/proxy networking/encrypted secrets (`ctx.net`, `ctx.secrets`) with custom renderer UI over plugin RPC (`rpc.handle` / `rpc.emit` / `rpc.onEvent`) |

## 2. Package Subpaths

`@acidify/cecilia-plugin-sdk` exposes six focused entrypoints plus a JSON Schema:

- `@acidify/cecilia-plugin-sdk` — `pluginApiVersion` (`1`), `ExternalPluginManifest`, `ExternalPluginUpdateConfig`, `ExternalPluginJsonUpdateFeed`, `ExtensionManifest`, `ExtensionPermission`, `PluginConfigSchema`, `PluginConfigField`, `ExtensionStorage`, `ExtensionCache`, `Disposable`, `DisposableBag`, `defineManifest()`
- `@acidify/cecilia-plugin-sdk/model` — pure domain types and helpers (`Peer`, `Segment`, `ChatMessage`, `Conversation`, `Friend`, `Group`, `GroupMember`, `SelfInfo`, `SystemFaceItem`, `CustomFace`, `MarketFace`, `MessagePage`, `MessageAlert`, `AccountStatus`, `OutgoingContentSegment`, `ResolvableMediaSegment`, `ReadableMediaTarget`, `MediaReadOptions`, `MediaReadResult`, `peerKey`, `samePeer`, `friendName`, `groupName`, `memberName`, `splitTextLinks`, `isRepeatableMessage`, `maxMessageTextLength`, `maxImageSummaryLength`, etc.)
- `@acidify/cecilia-plugin-sdk/main` — `MainExtensionContext`, `MainExtensionModule`, `ExtensionMenuItemInput`, `ExtensionLogger`, `defineMainPlugin()`
- `@acidify/cecilia-plugin-sdk/renderer` — `RendererExtensionContext`, `RendererExtensionModule`, `CeciliaRendererSdk`, `getCeciliaSdk()`, `createSearchIndex()`, `defineRendererPlugin()`
- `@acidify/cecilia-plugin-sdk/ui` — 23 theme-aware UI primitives (`Button`, `Switch`, `Checkbox`, `TextField`, `TextArea`, `Select`, `Tabs`, `Chip`, `Avatar`, `Skeleton`, `Spinner`, `Card`, `SettingRow`, `Separator`, `Stack`, `Popover`, `Tooltip`, `Dialog`, `AlertDialog`, `ContextMenu`, `QrCode`, `FaceView`, `MessageSegments`) plus `toast`
- `@acidify/cecilia-plugin-sdk/vite` — `ceciliaPlugin()`, `ceciliaRendererBridge()`, `validatePluginManifest()`, `packagePluginZip()`
- `@acidify/cecilia-plugin-sdk/manifest.schema.json` — JSON Schema for `manifest.json`

## 3. Standard Development Workflow

1. **Create `manifest.json`** at the project root with `"apiVersion": 1` (required—Cecilia rejects any missing or mismatched version), valid `id` (`^[a-z0-9][a-z0-9._-]{0,63}$`), `name`, SemVer `version`, optional `minCeciliaVersion`, minimal `permissions`, declared entrypoints (`main`, `renderer`, `styles`), optional `defaultConfig` + declarative `configSchema` (auto-rendered by Cecilia's plugin settings dialog with zero boilerplate), and optional declarative `update` source (`github-release` or `json`) so Cecilia handles update checks, downloads, integrity checks, permission-diff review, and hot reload automatically.
   - See [Manifest & Packaging Reference](./references/manifest-and-packaging.md).
2. **Implement entrypoints**:
   - **Renderer (`src/renderer.tsx`)**: export `default defineRendererPlugin({ activate(ctx) { ... } })`. Write standard React 19 TSX and `@tanstack/react-query` hooks—never bundle a second copy of React or TanStack Query.
     - See [Renderer API Reference](./references/renderer-api.md) and [UI Bridge & Styles Reference](./references/ui-and-styles.md).
   - **Main (`src/main.ts`)**: export `default defineMainPlugin({ activate(ctx) { ... } })`. Declare matching permissions (`network`, `secrets`, `storage`, `cache`, `notifications`, `shell:ui`) in `manifest.json` before calling the corresponding APIs.
     - See [Main API Reference](./references/main-api.md).
3. **Configure builds**:
   - **Renderer-only**: a minimal `vite.config.ts` with `ceciliaPlugin({ entry: 'src/renderer.tsx', zip: true })` automatically maps `react`, `react/jsx-runtime`, and `@tanstack/react-query` onto Cecilia's host bridge (`globalThis.__CECILIA_SDK__`), matches JS/CSS output names to `manifest.json`, validates/copies `manifest.json`, and builds `<id>-<version>.zip`.
   - **Dual-process**: build `src/main.ts` to `dist/main.mjs` with `tsdown` first, then run `vite build` with `build.emptyOutDir: false` so `ceciliaPlugin` verifies all declared entries and packs them into one `.zip`.
   - **Main-only**: bundle `src/main.ts` to `dist/main.mjs` (or ship plain ESM) and package with `packagePluginZip('dist', '<id>-<version>.zip')`.
4. **Verify before delivering**:
   - Run TypeScript typechecking (`tsc --noEmit`).
   - Build the plugin and verify the generated `.zip` archive (`unzip -t <archive>.zip`) contains `manifest.json` at the archive root plus every declared `main` / `renderer` / `styles` file.
   - Verify the built `renderer.mjs` has no bare `react` or `@tanstack/react-query` imports left unbridged.
   - Drag and drop the `.zip` into Cecilia's **设置 → 插件** page (or install from folder / link dev folder) and test enable/disable, reload, settings dialog, light/dark themes, and uninstall cleanup.

## 4. Hot-Reload Development (Developer Mode)

Iterate on a plugin without repackaging or reinstalling `.zip` archives on every edit:

1. Enable **开发者模式** in Cecilia (**设置 → 通用 → 开发者模式**).
2. Run an initial build so `dist/` contains `manifest.json` and declared entrypoints (`main.mjs`, `renderer.mjs`, `styles.css`).
3. In Cecilia (**设置 → 插件 → 安装插件 → 链接开发目录**), select the plugin's build output directory (e.g. `dist/`, or the plugin root for zero-build ESM/CSS plugins).
4. Start a watch build (`vite build --watch`, and `tsdown --watch` for dual-process plugins). Cecilia watches the linked directory with a ~250ms debounce and automatically hot-reloads `main`, `renderer`, and `styles` in place with a fresh cache-busting revision.
5. Use the per-plugin **重载插件** action in **设置 → 插件** for manual reloads, or click the plugin title to open its details dialog and click the displayed local path to reveal it in the OS file manager. Removing a dev link (**移除开发链接**) never deletes files in the local directory.

- See [Manifest & Packaging Reference](./references/manifest-and-packaging.md#local-dev-linking--hot-reload) for watch-mode build scripts and troubleshooting.

## 5. Critical Constraints & Pitfalls

- **Never bundle React or TanStack Query**: always build renderer modules through `ceciliaPlugin()` or `ceciliaRendererBridge()` (or access `getCeciliaSdk()` directly in zero-build `.mjs` files).
- **Prefer declarative `configSchema` for settings**: declare standard settings in `manifest.json`'s `configSchema` (`boolean`, `string`, `number`, `enum`, `secret`, `string-list`); only register a custom panel via `ctx.settings.registerPanel(...)` when you need custom interactive UI.
- **Use SDK `<Popover>` for composer toolbars**: Cecilia's composer clips absolute-positioned children. Always render composer popovers with `Popover` from `@acidify/cecilia-plugin-sdk/ui` (portal-mounted) rather than `position: absolute`.
- **Keep components at module top level**: define React components outside `activate(ctx)` so hooks and React reconciliation stay stable across re-renders.
- **No hardcoded colors**: use `@acidify/cecilia-plugin-sdk/ui` primitives and Cecilia's semantic CSS custom properties (`--surface`, `--foreground`, `--muted`, `--separator`, `--default`, `--default-hover`, `--overlay-shadow`, `--accent-soft`, `--accent-soft-foreground`, `--danger`) so light mode, dark mode, and all theme accents work automatically.
- **Respect cleanup & least-privilege permissions**: register all teardown callbacks via `ctx.subscriptions.add(...)` (built-in registration helpers already attach to `ctx.subscriptions`). Every gated API in both `main` and `renderer` enforces its declared `manifest.json` permission at runtime and throws if undeclared.
- **Read images/media through `ctx.media.read` in the renderer**: Cecilia's renderer runs under a strict CSP (`connect-src 'self'`, `script-src 'self'` without WASM eval), so renderer code cannot `fetch()` external `https://` image URLs or read cross-origin `<canvas>` pixels directly. Declare `"media:read"` and call `ctx.media.read(target)` to read bounded binary bytes via Cecilia's host caches and safe binary proxy instead of adding a `main` entrypoint solely to fetch images.
- **Use declarative `update` instead of custom updaters**: declare `update` (`github-release` or `json`) in `manifest.json` so Cecilia checks, downloads over proxy, verifies SHA-256/SemVer/permissions, and hot-reloads updates uniformly—never poll GitHub or self-update from a `main` entrypoint.
- **Entrypoint path rules**: `main`, `renderer`, and `styles` must be relative paths inside the plugin directory without `..`, leading `/`, backslashes, or hidden (`.`-prefixed) path segments. Allowed extensions: `main` (`.mjs`/`.js`/`.cjs`), `renderer` (`.mjs`/`.js`), `styles` (`.css`).
- **UI copy**: Cecilia's interface is in Simplified Chinese; write user-facing plugin names, labels, descriptions, and toasts in concise Chinese unless targeting another locale.

## References

- [Manifest & Packaging Reference](./references/manifest-and-packaging.md) — `manifest.json` fields, permissions, `configSchema`, declarative updates, limits, Vite/tsdown configs, ZIP packaging, dev linking
- [Main Process API Reference](./references/main-api.md) — `MainExtensionContext`, RPC, dual-scope storage, managed cache, notifications, rich tray/app menus, secrets, window control
- [Renderer Process API Reference](./references/renderer-api.md) — `RendererExtensionContext`, domain facades & events, slots, menus, composer, triggers/paste/drop, command palette, panels/nav views, composable message renderers, domain models
- [UI Bridge & Styles Reference](./references/ui-and-styles.md) — `@acidify/cecilia-plugin-sdk/ui` primitives (including `MessageSegments`, `Dialog`, `AlertDialog`, `Tabs`, `Select`) and theme CSS variables
