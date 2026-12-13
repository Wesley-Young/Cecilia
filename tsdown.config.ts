import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: { index: 'src/account/server/index.ts' },
  outDir: 'out/server',
  format: 'esm',
  platform: 'node',
  target: 'node24',
  tsconfig: 'tsconfig.node.json',
  clean: true,
  dts: false,
  minify: true,
  inputOptions(options) {
    return {
      ...options,
      resolve: {
        ...options.resolve,
        conditionNames: ['cecilia-source', 'node', 'import', 'default'],
      },
    };
  },
  // Bundle all pure-JS dependencies into one standalone executable except `@acidify/core` (whose bundled `fflate`
  // declares a top-level `require` that collides with bundler shims). `onlyImport` fails the build if `electron`,
  // `silk-wasm`, `velopack`, or any unexpected external dependency ever leaks into the server import tree.
  deps: {
    neverBundle: ['@acidify/core'],
    alwaysBundle: [/^(?!@acidify\/core(?:\/|$)).*/],
    onlyImport: ['@acidify/core'],
    onlyBundle: ['commander', 'mitt', '@fraqjs/kernel', 'kysely', '@fraqjs/plugin-kysely', '@trpc/server', 'zod'],
  },
});
