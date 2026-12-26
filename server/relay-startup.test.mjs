// Process-level checks: relay stays unmounted by default; CCEM_RELAY=1
// generates an owner token (0600 on POSIX), serves /app and accepts host sockets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { connectFakeHost } from './test-support/fake-host.mjs';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));

const startProcess = async (t, env) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccem-relay-proc-'));
  const appDir = path.join(dataDir, 'app');
  fs.mkdirSync(appDir);
  fs.writeFileSync(path.join(appDir, 'index.html'), '<!doctype html><title>ccem</title>');
  const port = 33000 + (process.pid % 5000) + Math.floor(Math.random() * 500);
  const child = spawn(process.execPath, ['-e', `import('./index.js').then(m => m.startServer({ appDir: ${JSON.stringify(appDir)} }))`], {
    cwd: SERVER_DIR,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), CCEM_RELAY_DATA_DIR: dataDir, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const deadline = Date.now() + 5000;
  while (!/Relay: (enabled|disabled)/.test(output) || !/Server started/.test(output)) {
    if (Date.now() > deadline) throw new Error(`server did not start:\n${output}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return { origin: `http://127.0.0.1:${port}`, dataDir, output: () => output };
};

test('relay is not mounted without an owner token', async (t) => {
  const proc = await startProcess(t, { CCEM_RELAY: '', CCEM_RELAY_OWNER_TOKEN: '' });
  assert.match(proc.output(), /Relay: disabled/);
  assert.equal((await fetch(`${proc.origin}/app/`)).status, 404);
  const ws = new WebSocket(`${proc.origin.replace('http', 'ws')}/v1/host`);
  const [error] = await once(ws, 'error');
  assert.ok(error);
  assert.equal((await fetch(`${proc.origin}/health`)).status, 200);
});

test('CCEM_RELAY=1 generates a private owner token and serves the relay', async (t) => {
  const port = 34500 + (process.pid % 3000);
  const proc = await startProcess(t, { CCEM_RELAY: '1', CCEM_RELAY_OWNER_TOKEN: '', CCEM_RELAY_PUBLIC_ORIGIN: `http://127.0.0.1:${port}`, PORT: String(port) });
  const tokenFile = path.join(proc.dataDir, 'owner-token');
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  assert.match(token, /^rt_/);
  // Node's Windows mode bits do not describe NTFS ACLs.
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
  }
  assert.ok(proc.output().includes(token), 'token printed once at generation');

  const app = await fetch(`http://127.0.0.1:${port}/app/`);
  assert.equal(app.status, 200);
  assert.match(app.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(app.headers.get('content-security-policy'), /frame-ancestors 'none'/);

  const host = await connectFakeHost({ relayOrigin: `http://127.0.0.1:${port}`, ownerToken: token });
  assert.ok(host.acked);
  host.close();
});
