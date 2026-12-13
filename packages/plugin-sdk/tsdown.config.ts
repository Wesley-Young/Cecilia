import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    model: 'src/model.ts',
    main: 'src/main.ts',
    renderer: 'src/renderer.ts',
    ui: 'src/ui.ts',
    vite: 'src/vite.ts',
  },
  outDir: 'dist',
  format: 'esm',
  platform: 'neutral',
  target: 'es2024',
  tsconfig: 'tsconfig.json',
  clean: true,
  dts: true,
  deps: {
    neverBundle: [/^node:/, 'react', 'react/jsx-runtime', '@tanstack/react-query', 'vite'],
  },
});
