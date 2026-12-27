import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import pkg from '../package.json' with { type: 'json' };

test('the optional file-drop smoke skips cleanly without Playwright', () => {
  const desktop = path.resolve(import.meta.dirname, '..');
  const [node, entry] = pkg.scripts['test:file-drop-e2e'].split(/\s+/);
  assert.equal(node, 'node');
  const output = spawnSync(process.execPath, [entry], {
    cwd: desktop, encoding: 'utf8', timeout: 5000,
    env: { ...process.env, PLAYWRIGHT_MODULE: path.join(desktop, '__missing_playwright__') },
  });
  assert.ifError(output.error);
  assert.equal(output.status, 0, output.stderr);
  const result = JSON.parse(output.stdout);
  assert.equal(result.skipped, true);
  assert.match(result.reason, /playwright/i);
});
