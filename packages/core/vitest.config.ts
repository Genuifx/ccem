import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Preserve the individual passing cases for comparison with the historical evidence.
    reporters: process.env.GITHUB_ACTIONS === 'true' ? ['verbose', 'github-actions'] : undefined,
    maxWorkers: 2,
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/index.ts'],
    },
  },
});
