import { build } from 'esbuild';
import test from 'node:test';

test('the shared browser entry and all its exports bundle without Node builtins', async () => {
  await build({
    stdin: { contents: "export * from '@ccem/core/browser'", resolveDir: import.meta.dirname },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
  });
});
