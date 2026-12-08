import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { DIST, ES_TARGET } from './scripts/target.mjs';

// Extension pages (side panel, options, offscreen engine). background.js + content.js are built by scripts/build-content.mjs.

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: DIST,
    emptyOutDir: true,
    target: ES_TARGET,
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      input: {
        sidepanel: resolve(import.meta.dirname, 'sidepanel.html'),
        options: resolve(import.meta.dirname, 'options.html'),
        engine: resolve(import.meta.dirname, 'engine.html'),
        workspace: resolve(import.meta.dirname, 'workspace.html'),
        welcome: resolve(import.meta.dirname, 'welcome.html'),
      },
    },
  },
  // Direct file access to the ONNX runtime wasm (not in the package's exports map).
  resolve: { alias: { 'ort-dist': resolve(import.meta.dirname, 'node_modules/onnxruntime-web/dist') } },
  optimizeDeps: { exclude: ['@huggingface/transformers'] },
});
