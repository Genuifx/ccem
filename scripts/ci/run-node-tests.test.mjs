import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { groupRssKiB, runNode } from './run-node-tests.mjs';

test('RSS accounting includes siblings but never other process groups', () => {
  assert.equal(groupRssKiB(23, ' 23 1200\n 123 9000\n23 500\n'), 1700);
  assert.throws(() => groupRssKiB(23, '23 ?'), /Invalid/);
});

test('test driver propagates failures and enforces a wall deadline', async () => {
  assert.equal(await runNode(['-e', 'process.exitCode = 17']), 17);
  await assert.rejects(runNode(['-e', 'setTimeout(() => {}, 5000)'], { timeoutMs: 100 }), /wall time/);
});

test('a small RSS budget stops the whole owned group without allocating large buffers',
  { skip: process.platform === 'win32' }, async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'ccem group '));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const file = join(home, 'pid');
    const program = `
      const worker = require('node:child_process').spawn(process.execPath,
        ['-e', 'setTimeout(() => {}, 5000)'], { stdio: 'ignore' });
      require('node:fs').writeFileSync(process.argv[1], String(worker.pid));
    `;
    await assert.rejects(runNode(['-e', program, file], { maxKiB: 1, timeoutMs: 3000 }), /group RSS/);
    const pid = Number(readFileSync(file, 'utf8'));
    for (let i = 0; i < 50; i++) {
      try { process.kill(pid, 0); }
      catch (error) {
        if (error.code === 'ESRCH') return;
        throw error;
      }
      await delay(25);
    }
    assert.fail('child still running after its group hit the limit');
  });
