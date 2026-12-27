import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `@` points at the desktop renderer so the H5 reuses the exact same
// transcript reducer and transcript components as the PC app.
// H5 code itself only uses relative imports.
export default defineConfig({
  base: '/app/',
  plugins: [react()],
  resolve: {
    alias: [
      { find: '@tauri-apps/api/core', replacement: path.resolve(__dirname, 'src/lib/tauri-stub.ts') },
      { find: '@tauri-apps/api/webview', replacement: path.resolve(__dirname, 'src/lib/tauri-webview-stub.ts') },
      // No hover on a phone; must precede the generic `@` alias.
      { find: /^@\/components\/ui\/tooltip$/, replacement: path.resolve(__dirname, 'src/lib/tooltip-stub.tsx') },
      { find: '@', replacement: path.resolve(__dirname, '../desktop/src') },
      // One toast store shared with the desktop components the H5 renders.
      { find: 'sonner', replacement: path.resolve(__dirname, '../desktop/node_modules/sonner') },
    ],
    // Desktop components resolve packages from apps/desktop/node_modules;
    // a second React copy would break hooks.
    dedupe: ['react', 'react-dom'],
  },
  server: {
    port: 5174,
    proxy: {
      '/v1': { target: process.env.CCEM_RELAY_DEV_TARGET ?? 'http://127.0.0.1:3000', ws: true },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    // Self-hosted, possibly behind slow mainland links: one small bundle.
    chunkSizeWarningLimit: 900,
  },
  test: {
    // Preserve the individual passing cases for comparison with the historical evidence.
    ...(process.env.GITHUB_ACTIONS === 'true' ? { reporters: ['verbose', 'github-actions'] } : {}),
    maxWorkers: 2,
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
