import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import { defaultClientConditions, defaultServerConditions } from 'vite';

import { fileURLToPath } from 'node:url';

const devPort = 5173;
const src = (path: string) => fileURLToPath(new URL(`src/${path}`, import.meta.url));
const serverConditions = ['cecilia-source', ...defaultServerConditions];

export default defineConfig({
  main: {
    resolve: {
      conditions: serverConditions,
    },
    ssr: {
      resolve: {
        conditions: serverConditions,
      },
    },
    build: {
      // Everything is bundled into out/main except `dependencies` (@acidify/core, silk-wasm, velopack), which ship in
      // app.asar (with `.node` addons unpacked): acidify's fflate declares a top-level `require` that collides with the
      // bundle's own, silk-wasm loads its sibling `silk.wasm` binary relative to `import.meta.url`, and velopack loads
      // its native `.node` addon at runtime.
      rollupOptions: {
        // The account utilityProcess and dev-mode HTTP/2 daemon build alongside the main process.
        input: {
          index: src('main/index.ts'),
          account: src('account/index.ts'),
          server: fileURLToPath(new URL('packages/server/src/dev.ts', import.meta.url)),
        },
      },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        input: { index: src('preload/index.ts') },
        // Sandboxed preloads must be CommonJS.
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: 'src/renderer',
    resolve: {
      alias: { '@': src('renderer') },
      conditions: ['cecilia-source', ...defaultClientConditions],
    },
    plugins: [react(), tailwindcss()],
    build: {
      minify: true,
      // Loaded from local disk, so one larger chunk costs nothing over the network.
      chunkSizeWarningLimit: 2048,
      rollupOptions: { input: { index: src('renderer/index.html') } },
    },
    // In development the main process proxies app://cecilia/* to this server, so the page origin is app://cecilia
    // and the HMR client cannot infer the socket address from it.
    server: {
      host: 'localhost',
      port: devPort,
      strictPort: true,
      hmr: { protocol: 'ws', host: 'localhost', port: devPort },
    },
  },
});
