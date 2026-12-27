import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import test from 'node:test';

import { inspectWindowsTreeSafety } from '../scripts/updater-replacement-smoke-platform-runner.mjs';

// Each PowerShell integration gets its own Node test file deadline. On a cold
// Windows runner the scanner alone can take over a minute.
test('Windows PowerShell 5 tree scanner reports a real nested ADS with root-relative semantics', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'ccem-updater-ps5-tree-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const nested = path.join(root, 'nested');
  const file = path.join(nested, 'runtime.bin');
  await fsp.mkdir(nested);
  await fsp.writeFile(file, 'runtime');
  await fsp.writeFile(`${file}:ccem-test`, 'ads');
  const observation = await inspectWindowsTreeSafety(root);
  assert.equal(observation.rootType, 'directory');
  assert.equal(observation.rootNoReparsePoint, true);
  assert.deepEqual(observation.reparsePointPaths, []);
  assert.deepEqual(observation.adsPaths, ['nested/runtime.bin:ccem-test']);
  assert.deepEqual(observation.reservedNamePaths, []);
  assert.deepEqual(observation.unsupportedEntries, []);
});
