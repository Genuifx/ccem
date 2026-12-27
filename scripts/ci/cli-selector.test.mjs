import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { stripVTControlCharacters } from 'node:util';

test('arrow navigation in a narrow terminal preserves untouched environment rows', {
  skip: process.platform !== 'linux' && 'requires util-linux script',
}, async t => {
  const root = resolve(import.meta.dirname, '../..');
  const home = mkdtempSync(join(tmpdir(), 'ccem-selector-'));
  t.after(() => rmSync(home, { force: true, recursive: true }));
  symlinkSync(join(root, 'apps/cli/node_modules'), join(home, 'node_modules'), 'dir');

  // Run the actual picker inside a PTY with fixed dimensions. Bells mark the
  // end of each render without consuming columns or using timing assumptions.
  execFileSync(join(root, 'apps/desktop/node_modules/.bin/esbuild'), [
    '--bundle', '--platform=node', '--format=esm', '--packages=external',
    '--log-level=error', '--outfile=' + join(home, 'picker.mjs'),
  ], {
    cwd: root, timeout: 15_000,
    input: String.raw`
      import { selectEnvWithKeys } from './apps/cli/src/ui.ts';
      if (!process.stdin.isTTY || process.stdout.columns !== 40) throw Error('Missing 40-column PTY');
      const picked = selectEnvWithKeys({ alpha: {}, bravo: {}, charlie: {} }, 'alpha');
      const ready = () => process.stdout.write('\x07');
      process.stdin.once('data', ready);
      ready();
      picked.then(result => {
        process.stdin.pause();
        console.log('selected ' + result.action + ' ' + result.name);
      });
    `,
  });
  const child = spawn('script', ['-qefc', 'stty rows 12 cols 40 && exec node picker.mjs', '/dev/null'], {
    cwd: home, timeout: 10_000,
    env: { HOME: home, PATH: process.env.PATH, NO_COLOR: '1', TERM: 'xterm-256color' },
  });
  const keys = ['\x1b[B', '\r'];
  let transcript = '';
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
  child.stdout.setEncoding('utf8').on('data', chunk => {
    transcript += chunk;
    if (chunk.includes('\x07') && keys.length) child.stdin.write(keys.shift());
  });
  const [code, signal] = await once(child, 'close');
  if (code !== 0 || keys.length) {
    throw new Error('PTY did not complete (' + (signal ?? code) + '): ' + (errors || transcript).slice(-500));
  }
  const [initial, movement, result] = transcript.split('\x07').map(stripVTControlCharacters);
  assert.match(initial, /❯ alpha/);
  assert.match(initial, /charlie/);
  assert.match(movement, /❯ bravo/);
  assert.match(result, /selected select bravo/);
  assert.doesNotMatch(movement, /charlie/, 'one arrow key must not repaint the whole list');
  assert.ok(initial.trim().split(/\r?\n/).every(line => [...line].length <= 40),
    'the footer should fit without wrapping to another terminal row');
});
