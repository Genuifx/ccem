import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import pkg from '../package.json' with { type: 'json' };

test('the optional file-drop smoke skips cleanly without Playwright', () => {
  const desktop = path.resolve(import.meta.dirname, '..');
  const [node, entry] = pkg.scripts['test:file-drop-e2e'].split(/\s+/);
  assert.equal(node, 'node');
  const output = execFileSync(process.execPath, [entry], {
    cwd: desktop, encoding: 'utf8', timeout: 5000,
    env: { ...process.env, PLAYWRIGHT_MODULE: path.join(desktop, '__missing_playwright__') },
  });
  const result = JSON.parse(output);
  assert.equal(result.skipped, true);
  assert.match(result.reason, /playwright/i);
});
