---
name: cecilia-plugin-dev
description: >-
  Guide for designing, styling, building, and packaging external Cecilia desktop IM plugins with
  `@acidify/cecilia-plugin-sdk`. Use when creating a new Cecilia plugin, choosing extension hooks
  and UI primitives, configuring Vite/tsdown builds, or troubleshooting manifests, styles, or ZIP packaging.
---

# Cecilia Plugin Development

Design and build external Cecilia plugins targeting Plugin API v1 (`apiVersion: 1`) with `@acidify/cecilia-plugin-sdk`.

## 1. Read the Source of Truth First

Do not guess or memorize method signatures, slot props, or component props—inspect the SDK types and live examples directly before writing code:

- **SDK types** (in `node_modules/@acidify/cecilia-plugin-sdk/dist/*.d.ts`, or `packages/plugin-sdk/src/*.ts` inside the Cecilia repo):
  - `index` (`@acidify/cecilia-plugin-sdk`) — manifest, permissions, `configSchema`, `update`, storage/cache, `DisposableBag`, `RpcContract`, `RpcValidationError`
  - `model` (`@acidify/cecilia-plugin-sdk/model`) — pure domain types (`ChatMessage`, `Segment`, `Peer`, `Conversation`, etc.) and formatting/predicate helpers
  - `main` (`@acidify/cecilia-plugin-sdk/main`) — `MainExtensionContext`, `defineMainPlugin()`, `createMainRpc()`
  - `protocol` (`@acidify/cecilia-plugin-sdk/protocol`) — `defineService()`, `defineOidbService()`, `definePushService()`, `oidbCommand()`, `ProtocolError`, `ProtocolServiceContext` / `ProtocolIdentityResolver`
  - `renderer` (`@acidify/cecilia-plugin-sdk/renderer`) — `RendererExtensionContext`, slots, menus, composer, composable message renderers, `getCeciliaSdk()`, `defineRendererPlugin()`, `createRendererRpc()`
  - `ui` (`@acidify/cecilia-plugin-sdk/ui`) — theme-aware UI bridge primitives and `toast`
  - `vite` (`@acidify/cecilia-plugin-sdk/vite`) — `defineCeciliaPluginBuild()`, `buildCeciliaPlugin()`, `devCeciliaPlugin()`, `ceciliaPlugin()`, `ceciliaRendererBridge()`, `validatePluginManifest()`, `packagePluginZip()` (plus the `cecilia-plugin build` / `dev` CLI)
- **Manifest JSON Schema**: `@acidify/cecilia-plugin-sdk/manifest.schema.json` (set `$schema` in `manifest.json`).
- **Live reference plugins**: standalone external repos (`Wesley-Young/cecilia-anti-recall`, `Wesley-Young/cecilia-quick-reply`, `Wesley-Young/cecilia-group-check-in`, `FYWinds/cecilia-ai-reply`) for packaging/CI and dual-process/OIDB conventions, and `plugins/*` inside the Cecilia repo for official bundled-external plugins covering link previews, Protobuf inspection, QR scanning, composer triggers, and message row renderers.

## 2. Architecture & Abstraction Methodology

- **Pick the smallest plugin shape**:
  - Pure visual tweaks → `styles` only.
  - UI, message rendering, composer tools, panels, nav views, domain events → `renderer` only.
  - Add `main` **only** when you genuinely need Node.js APIs, proxy-aware outbound HTTP (`ctx.net`), encrypted secrets (`ctx.secrets`), OS/tray/notification interception, persistent local files, or low-level protocol services (`ctx.protocol` / `ctx.identity`). Main-process plugins trigger an elevated security warning during installation.
- **Keep permissions minimal**: every gated API enforces its `manifest.json` permission at runtime. Pure UI/config plugins often need zero permissions.
- **Type dual-process RPC with a shared `src/contract.ts`**:
  - Declare a type-only `export type XxxRpcContract = RpcContract<{ queries?, mutations?, events? }>` in `src/contract.ts`, using `import type` for payload/result types so Node or validation dependencies (e.g. Zod) never get bundled into `renderer.mjs`.
  - On `main`, wrap `ctx` with `createMainRpc<XxxRpcContract>(ctx)` and prefer `register(...)` so missing handlers or mismatched return types fail at compile time; validate untrusted renderer payloads on `main` via `{ input, handler }` (accepts any Standard Schema v1 validator such as Zod/Valibot or a custom parser, mapping failures to `BAD_REQUEST`).
  - On `renderer`, create `createRendererRpc<XxxRpcContract>(ctx)` once in `activate(ctx)` and pass it to components; use `queryOptions()` for TanStack Query (auto `AbortSignal` forwarding and `DataTag`-typed `queryKey`), `mutate()` for writes or large payloads, and `onEvent()` for main-process pushes.
  - Because `query` and `mutate` share one main-process handler table over plain JSON (`GET` vs `POST`), keep `queries` and `mutations` method names disjoint (enforced by `RpcContract`) and keep payloads JSON-serializable.
- **Use low-level protocol services only for long-tail QQ capabilities**:
  - Prefer semantic host APIs (`ctx.chat`, `ctx.contacts`, etc.) whenever available so local caches stay in sync and mock mode works out of the box.
  - For unexposed SSO/OIDB features, define typed services with `defineService()`, `defineOidbService()`, or `definePushService()` (using `@saltify/typeproto` for Protobuf bodies) and consume `ctx.self` / `ctx.app` / `ctx.protocol` from `ProtocolServiceContext` instead of hardcoding client versions or UINs.
  - Declare exact SSO commands in `manifest.json` (`protocolCommands` for `protocol:send`, `protocolPushCommands` for `protocol:receive`)—wildcards are rejected, credential/login/system commands are hard-blocked at install and runtime, and adding commands in updates forces user re-confirmation.
  - Request `identity:read` independently when `build`/`parse` needs `ctx.identity.resolveUid` / `resolveUin`, rather than requesting full `contacts:read`.
  - Protocol packet send/receive is **disabled by default** until the user explicitly enables it in **设置 → 插件 → 协议与安全** (and passes `--allow-plugin-protocol-packets` on remote `cecilia-server`). Check `ctx.protocol.isEnabled()` in `main` and guide the user cleanly in UI when disabled.
- **Read media through the host, not `fetch()`**: Cecilia's renderer runs under a strict CSP (`connect-src 'self'`, no WASM eval). Declare `media:read` and use `ctx.media.read(...)` instead of adding a `main` entrypoint solely to fetch external images.
- **Prefer declarative host capabilities over custom plumbing**:
  - Use `manifest.json`'s `configSchema` for standard settings; only call `ctx.settings.registerPanel(...)` when you need custom interactive UI. External plugin settings mount as a full secondary page under **设置 → 插件** (`max-w-2xl` scrollable view, not a narrow modal): `configSchema` forms are framed in a surface card automatically, whereas custom `registerPanel` views render directly inside the page container and own their own card/section layout.
  - Use `manifest.json`'s `update` (`github-release` or `json`) instead of writing custom update pollers in `main`.
- **Use the right UI abstraction for messages**:
  - Render non-chat message previews, archives, search results, or AI transcripts with `MessageBubble`, `MessageList`, and `MessageTimeSeparator` from `@acidify/cecilia-plugin-sdk/ui` (supports both `ChatMessage` and custom/synthetic messages) instead of hand-assembling `Card` + `MessageSegments`.
  - Keep `MessageSegments` only when you intentionally need inline segment output without bubble chrome.
- **Compose, never clobber**: message renderers (`registerRowRenderer`, `registerNoticeRenderer`, `registerStandaloneRenderer`, `registerSegmentRenderer`, `registerInlineRule`) run as priority-ordered onion chains. Always call `renderDefault()` when you do not handle a case, and avoid side effects that break sibling plugins.
- **Reuse host reactive state**: prefer `ctx.account.useAccount()`, `ctx.workspace.useActiveChat()`, `ctx.chat.useConversations()`, and `ctx.config.useConfig()` over manual polling or duplicate caches.

## 3. Native Cecilia Taste

Plugins should feel like built-in Cecilia features, not pasted-on overlays:

- **Theme & contrast**: use `@acidify/cecilia-plugin-sdk/ui` primitives and semantic CSS variables—never hardcode hex/rgb colors. For highlights on light surfaces, use `var(--accent-soft)` + `var(--accent-soft-foreground)` rather than raw accent text so yellow and bright accent themes remain readable in both light and dark modes.
- **Visual restraint**:
  - Reserve `Chip` for high-signal states (warnings, limits, actionable/singleton statuses, domain badges); display plain metadata with typography hierarchy, spacing, or small muted icons instead of stacking pills.
  - Avoid `·`-separated metadata strings; use clear hierarchy, spacing, key-value rows, or icons.
  - At most one `primary` button per screen/dialog; use `secondary` for cancel, `ghost` for inline secondary actions, `danger` / `danger-soft` for destructive actions.
  - Confirm irreversible actions with `AlertDialog`. Do **not** fire `toast(...)` when the UI change is already visible in place; reserve `toast` for background/clipboard/file outcomes and `toast.danger` for errors without an inline error slot.
- **Typography & copy**: inherit Cecilia's UI font (`var(--font-ui)`). Use monospace for machine-readable values (UINs, IDs, URLs, versions) and `tabular-nums` for dynamic numbers/timestamps. Write concise Simplified Chinese UI copy; cut filler text that titles or labels already make clear.
- **Window chrome**: Cecilia has no native title bar. In custom `NavView` headers (`layout: 'custom'`), mark drag areas with `app-drag`, interactive controls with `app-no-drag`, and reserve `152px` right padding when `getCeciliaSdk().env.hasCustomWindowControls` is `true`.

## 4. Runtime Invariants & Pitfalls

- **Never bundle React or TanStack Query**: always build renderer code through `defineCeciliaPluginBuild()` (`cecilia-plugin build/dev`), `ceciliaPlugin()`, or `ceciliaRendererBridge()` (which map `react`, `react-dom`, `react/jsx-runtime`, and `@tanstack/react-query` onto `globalThis.__CECILIA_SDK__`).
- **Keep `main.mjs` self-contained and single-file**: installed external plugins run from `data/plugins/<id>/main.mjs` without a `node_modules/` folder, and dev hot reload busts Node's ESM cache only on the entry URL (`?rev=N`). `defineCeciliaPluginBuild()` + `cecilia-plugin build/dev` handles this automatically (inlining non-builtin deps, externalizing `node:*` and Node builtins, disabling code splitting per entry, and synchronizing `dist/` across `main` and `renderer` watchers without race conditions). If you use a custom bundler like `tsdown`, inline runtime deps (including `@acidify/cecilia-plugin-sdk` and `@saltify/typeproto`) with `codeSplitting: false` while keeping `node:*` external. When decoding `Uint8Array` payloads with `@saltify/typeproto`, pass a zero-copy `Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)` view.
- **Define React components at module top level**: never declare components inside `activate(ctx)` or render callbacks, or React hooks and reconciliation will reset on re-render.
- **Use SDK `<Popover>` in composer toolbars**: the composer container clips `position: absolute` children; `<Popover>` mounts in a portal so it never clips.
- **Namespace all CSS classes**: prefix every class in `styles.css` with a unique plugin prefix (e.g. `.myplug-*`) to avoid colliding with Cecilia or other plugins.
- **Clean up everything**: register teardown handlers via `ctx.subscriptions.add(...)` (all `ctx.*` registration helpers attach automatically) so disable, reload, and uninstall leave zero leaks.
- **Entrypoint path safety**: `main` (`.mjs`/`.js`/`.cjs`), `renderer` (`.mjs`/`.js`), and `styles` (`.css`) must be relative paths inside the plugin root with no `..`, leading `/`, backslashes, or dot-prefixed segments.
- **Monochrome plugin logo (`icon.svg`)**: place an optional `icon.svg` at the plugin root (no `manifest.json` field needed; `ceciliaPlugin()` copies and validates it automatically). Keep it ≤ 32 KiB with a transparent background, an explicit `viewBox` (recommended `0 0 24 24` with 2px stroke to match Lucide), and no scripts/foreignObject/event attributes—Cecilia renders it via CSS `mask-image` so it automatically inherits host semantic colors across light, dark, and accent themes.

## 5. Repository, Build, Hot Reload & Release CI

See [Build & Tokens Reference](./references/build-and-tokens.md) for the standalone repository layout, minimal Vite/tsdown/tsconfig/CI templates, dev-directory hot-reload setup, and semantic CSS variables.

### Repository & Release Conventions

- **One repository per plugin (`cecilia-<id>`)**: `manifest.json`'s `provider: "github-release"` updater probes `/releases/latest` and requires strict SemVer tags with an optional single `v` prefix (e.g. `v1.0.0`, no `<plugin-id>-` prefix). Multi-plugin monorepos cannot release plugins independently under `github-release` and must use `provider: "json"` static feeds instead.
- **Manifest & update metadata**:
  - Point `$schema` to `./node_modules/@acidify/cecilia-plugin-sdk/manifest.schema.json`.
  - Declare `update: { "provider": "github-release", "repo": "<owner>/<repo>" }`. Cecilia's updater automatically matches both `<id>-<version>.zip` (`zip: true`) and `<id>.zip` (`zip: { includeVersion: false }`) without needing `assetPattern` (unless extra `.zip` assets are attached).
  - Keep `manifest.json` and `package.json` `version` identical; declare `packageManager` and `engines` in `package.json` and commit `pnpm-lock.yaml` so CI installs reproducibly with `--frozen-lockfile`.
- **Linting (optional)**: Biome (`biome.json` + `pnpm lint`) is optional—enable it if you want unified formatting/lint checks in CI, or keep minimal repos to `typecheck` + `build`.
- **CI workflows (`check.yml` + `release.yml`)**:
  - `check.yml` runs on `main` pushes and PRs: `typecheck`, optional `lint`, `build`, and uploads `<id>-<version>.zip` as a workflow artifact.
  - `release.yml` triggers on `v*` tags: verifies `tag === v<manifest.version>`, `manifest.version === package.version`, valid SemVer, and `update.repo === $GITHUB_REPOSITORY`; adds `--prerelease` automatically for hyphenated SemVer tags so prereleases never hijack `/releases/latest`; and publishes only `<id>-<version>.zip` (GitHub Releases natively populates SHA-256 `asset.digest`, which Cecilia's updater verifies directly—no `.sha256` sidecar upload is needed).

### Pre-Delivery Checklist

1. Run `tsc --noEmit` (and `pnpm lint` if Biome is configured) and build the production bundle/ZIP.
2. Verify `renderer.mjs` contains no bare `react`, `react-dom`, or `@tanstack/react-query` imports.
3. Verify `unzip -t <archive>.zip` has `manifest.json` at the root (or single top-level folder) along with every declared entrypoint.
4. Test in Cecilia (via **设置 → 通用 → 开发者模式** + **链接开发目录** or `.zip` install): enable/disable, reload, settings, light & dark modes, bright accent theme, and minimum window size (`760×520`).
