import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { build } from 'esbuild';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.resolve(__dirname, '..');

function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

async function waitUntilGone(pid, detail) {
  const deadline = Date.now() + 5_000;
  while (processExists(pid)) {
    assert.ok(Date.now() < deadline, detail);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test('parent stdin EOF kills the owned helper group and stubborn descendant only', {
  skip: process.platform === 'win32',
}, async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-parent-eof-test-'));
  let sibling;
  let helper;
  let descendantPid;
  t.after(async () => {
    if (helper?.pid && (processExists(helper.pid) || (descendantPid && processExists(descendantPid)))) {
      try {
        process.kill(-helper.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
    if (sibling && sibling.exitCode == null) {
      sibling.kill('SIGKILL');
      await new Promise((resolve) => sibling.once('exit', resolve));
    }
    await fs.rm(tempDir, { recursive: true, force: true });
  });
  const outfile = path.join(tempDir, 'parent-eof-harness.mjs');
  // Let the production readline handler own EOF. Calling the teardown utility
  // in a test listener would miss a disconnected or failing handler in index.ts.
  await build({
    stdin: {
      resolveDir: packageDir,
      contents: `
        import './src/index.ts';
        import { spawn } from 'node:child_process';
        const descendant = spawn('/bin/sh', ['-c', 'trap "" TERM; exec /bin/sleep 30'], {
          stdio: 'ignore',
        });
        process.stdout.write('descendant=' + descendant.pid + '\\n');
      `,
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    logLevel: 'silent',
  });

  sibling = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
  helper = spawn(process.execPath, [outfile], {
    detached: true,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  descendantPid = await new Promise((resolve, reject) => {
    let stdout = '';
    helper.stdout.setEncoding('utf8');
    helper.stdout.on('data', (chunk) => {
      stdout += chunk;
      const match = /^descendant=(\d+)\n/m.exec(stdout);
      if (match) resolve(Number(match[1]));
    });
    helper.once('error', reject);
    helper.once('exit', (code, signal) => {
      reject(new Error(`helper exited before reporting descendant: ${code ?? signal}`));
    });
  });

  assert.notEqual(helper.pid, process.pid);
  assert.ok(processExists(descendantPid), 'owned process must be alive before closing stdin');
  helper.stdin.end();
  await waitUntilGone(helper.pid, 'helper survived parent stdin EOF');
  await waitUntilGone(descendantPid, 'stubborn descendant survived parent stdin EOF');
  assert.equal(sibling.exitCode, null, 'EOF cleanup must not touch an unrelated sibling');
});
