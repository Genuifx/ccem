import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `@` points at the desktop renderer so the H5 reuses the exact same pure
// transcript reducer (workspaceEventTranscript.ts and its type-only deps).
// H5 code itself only uses relative imports.
export default defineConfig({
  base: '/app/',
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '../desktop/src'),
    },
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
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
