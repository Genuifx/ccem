import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const __dirname = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@ccem/core': resolve(__dirname, '../../packages/core/src/index.ts'),
      '@ccem/core/browser': resolve(__dirname, '../../packages/core/src/browser.ts'),
    },
  },
  test: {
    // Preserve the individual passing cases for comparison with the historical evidence.
    ...(process.env.GITHUB_ACTIONS === 'true' ? { reporters: ['verbose', 'github-actions'] } : {}),
    maxWorkers: 2,
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/index.ts', 'src/components/**'],
    },
  },
});
