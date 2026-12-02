import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  // highs ships its own .wasm next to its loader; keep it out of pre-bundling
  optimizeDeps: { exclude: ['highs'] },
  assetsInclude: ['**/*.newey', '**/*.mooey'],
});
