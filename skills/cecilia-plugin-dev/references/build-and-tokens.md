# Build, Hot Reload & Semantic CSS Tokens

Only covers scaffolding and host tokens that cannot be read directly from `@acidify/cecilia-plugin-sdk` `.d.ts` files.

## Minimal Build Setups

### Unified Build (`cecilia.config.ts` + `cecilia-plugin` CLI, Recommended)

Works for dual-process (`main` + `renderer`), `renderer`-only, `main`-only, and static JS/CSS plugins with zero extra build tools (`vite` only—no `tsdown` or `concurrently` needed):

```ts
// cecilia.config.ts
import { defineCeciliaPluginBuild } from '@acidify/cecilia-plugin-sdk/vite';

export default defineCeciliaPluginBuild({
  // String shorthand, or `{ entry, external, ...viteUserConfig }` (isolated per target)
  main: 'src/main.ts',
  // String shorthand, or `{ entry, plugins, resolve, ...viteUserConfig }` (auto-applies ceciliaRendererBridge)
  renderer: 'src/renderer.tsx',
});
```

```json
{
  "scripts": {
    "dev": "cecilia-plugin dev",
    "build": "cecilia-plugin build"
  }
}
```

- `cecilia-plugin build` cleans `dist/` once, builds `main` (Node target, all non-builtin deps inlined, single-file per entry) and `renderer` (with `ceciliaRendererBridge()`), copies `manifest.json`, `icon.svg`, `copy` entries, and any prebuilt static entry files declared in `manifest.json`, validates all entries, and emits `<id>-<version>.zip` (pass `--no-zip` or `zip: false` to skip; `zip: { includeVersion: false }` emits `<id>.zip`).
- `cecilia-plugin dev` starts coordinated watch builds for `main` and `renderer` and waits until all initial bundles finish before syncing `manifest.json` into `dist/`, preventing partial-build reload errors.
- Static/prebuilt JS `main` or CSS-only plugins with no build step can run `cecilia-plugin build` with no `cecilia.config.ts` at all.

### Standalone Renderer-Only (`vite.config.ts`, Alternative)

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

`ceciliaPlugin()` bridges `react`, `react-dom`, `react/jsx-runtime`, and `@tanstack/react-query` to `globalThis.__CECILIA_SDK__`, matches JS/CSS filenames to `manifest.json`, validates/copies `manifest.json` (plus any prebuilt static entries present at root) into `dist/`, and packages `<id>-<version>.zip` in production builds. Pass `zip: { includeVersion: false }` for an unversioned `<id>.zip` (or a custom path / `(manifest) => string` callback), and keep CI workflow artifact filenames aligned if customized.

### Programmatic ZIP Only

Use `packagePluginZip(sourceDir, outZipPath)` from `@acidify/cecilia-plugin-sdk/vite` (zero external zip dependencies).

### `tsconfig.json` Essentials

Include `"types": ["vite/client", "node"]` when importing `./styles.css` in `src/renderer.tsx`, with `"jsx": "react-jsx"`, `"moduleResolution": "Bundler"`, `"strict": true`, and `"verbatimModuleSyntax": true`.

## Developer Mode Hot Reload

1. Enable **设置 → 通用 → 开发者模式** in Cecilia.
2. Run an initial build so `dist/` contains `manifest.json` and all declared entrypoints.
3. Link `dist/` via **设置 → 插件 → 安装插件 → 链接开发目录** and run `pnpm dev` (`cecilia-plugin dev`, or `vite build --mode development --watch` if using a standalone `vite.config.ts`).
4. Cecilia watches the linked directory (~250ms debounce) and hot-reloads `main`, `renderer`, and `styles` in place. Removing a dev link never deletes local files.

## Standalone Repository Layout & GitHub Actions CI

Recommended single-plugin repository structure (`cecilia-<id>`):

```text
cecilia-<id>/
├── .github/workflows/
│   ├── check.yml         # PR / main branch check + artifact upload
│   └── release.yml       # v* tag validation + GitHub Release publish
├── src/
│   ├── contract.ts       # optional (dual-process RPC contract)
│   ├── renderer.tsx
│   ├── main.ts           # optional (dual-process only)
│   └── styles.css
├── manifest.json         # $schema + update (github-release)
├── package.json          # packageManager, engines, dev/build/typecheck (+ optional lint)
├── pnpm-lock.yaml
├── tsconfig.json
├── cecilia.config.ts     # unified main + renderer build config (or vite.config.ts for renderer-only)
├── biome.json            # optional (when enabling Biome lint/format)
├── .gitignore            # node_modules, dist, *.zip
├── LICENSE
└── README.md
```

### `.github/workflows/check.yml`

```yaml
name: check

on:
  push:
    branches: [main]
  pull_request:
  workflow_dispatch:

permissions:
  contents: read

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: pnpm/action-setup@v6
        with:
          cache: true
      - uses: actions/setup-node@v7
        with:
          node-version: 24
          package-manager-cache: false
      - run: pnpm install --frozen-lockfile
      - run: pnpm typecheck
      # Optional when Biome is configured:
      # - run: pnpm lint
      - run: pnpm build
      - name: Read plugin metadata
        id: meta
        run: |
          id="$(jq -r .id manifest.json)"
          version="$(jq -r .version manifest.json)"
          echo "id=$id" >> "$GITHUB_OUTPUT"
          echo "zip=${id}-${version}.zip" >> "$GITHUB_OUTPUT"
      - uses: actions/upload-artifact@v7
        with:
          name: ${{ steps.meta.outputs.id }}
          path: ${{ steps.meta.outputs.zip }}
          if-no-files-found: error
```

### `.github/workflows/release.yml`

```yaml
name: release

on:
  push:
    tags: ["v*"]

permissions:
  contents: write

jobs:
  release:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - name: Validate release metadata
        id: meta
        run: |
          id="$(jq -r .id manifest.json)"
          manifest_ver="$(jq -r .version manifest.json)"
          pkg_ver="$(jq -r .version package.json)"
          tag_ver="${GITHUB_REF_NAME#v}"

          if [ "$manifest_ver" != "$tag_ver" ] || [ "$manifest_ver" != "$pkg_ver" ]; then
            echo "::error::Version mismatch: tag=$GITHUB_REF_NAME, manifest.json=$manifest_ver, package.json=$pkg_ver"
            exit 1
          fi

          if ! [[ "$manifest_ver" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$ ]]; then
            echo "::error::Version '$manifest_ver' is not valid SemVer"
            exit 1
          fi

          update_provider="$(jq -r '.update.provider // empty' manifest.json)"
          update_repo="$(jq -r '.update.repo // empty' manifest.json)"
          if [ "$update_provider" = "github-release" ] && [ "$update_repo" != "$GITHUB_REPOSITORY" ]; then
            echo "::error::manifest.json update.repo ($update_repo) does not match repository ($GITHUB_REPOSITORY)"
            exit 1
          fi

          prerelease="false"
          if [[ "$manifest_ver" == *-* ]]; then
            prerelease="true"
          fi

          echo "zip=${id}-${manifest_ver}.zip" >> "$GITHUB_OUTPUT"
          echo "prerelease=$prerelease" >> "$GITHUB_OUTPUT"
      - uses: pnpm/action-setup@v6
        with:
          cache: true
      - uses: actions/setup-node@v7
        with:
          node-version: 24
          package-manager-cache: false
      - run: pnpm install --frozen-lockfile
      - run: pnpm typecheck
      # Optional when Biome is configured:
      # - run: pnpm lint
      - run: pnpm build
      - name: Publish GitHub Release
        env:
          GH_TOKEN: ${{ github.token }}
        run: |
          args=(
            "$GITHUB_REF_NAME"
            "${{ steps.meta.outputs.zip }}"
            --title "$GITHUB_REF_NAME"
            --generate-notes
            --verify-tag
          )
          if [ "${{ steps.meta.outputs.prerelease }}" = "true" ]; then
            args+=(--prerelease)
          fi
          gh release create "${args[@]}"
```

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
