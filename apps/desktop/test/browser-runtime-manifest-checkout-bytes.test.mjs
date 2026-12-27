import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const desktopDir = path.resolve(import.meta.dirname, '..');
const repoDir = path.resolve(desktopDir, '..', '..');
const manifestDir = path.join(desktopDir, 'src-tauri', 'runtime-manifests');

async function assertWindowsCheckoutBytes(manifestDir, assetNames) {
  assetNames ??= (await fs.readdir(manifestDir)).filter((name) =>
    /\.(?:json|pub|sig)$/u.test(name),
  );

  for (const assetName of assetNames) {
    const repoPath = path
      .relative(repoDir, path.join(manifestDir, assetName))
      .split(path.sep)
      .join('/');
    const options = { cwd: repoDir, maxBuffer: 16 * 1024 * 1024 };
    const repositoryBytes = execFileSync('git', ['show', `HEAD:${repoPath}`], options);
    const windowsCheckoutBytes = execFileSync(
      'git',
      [
        '-c',
        'core.autocrlf=true',
        'cat-file',
        '--filters',
        `--path=${repoPath}`,
        `HEAD:${repoPath}`,
      ],
      options,
    );

    assert.equal(
      windowsCheckoutBytes.equals(repositoryBytes),
      true,
      `${repoPath} must not change bytes when checked out on Windows ` +
        `(repository=${repositoryBytes.length}, checkout=${windowsCheckoutBytes.length})`,
    );
  }
}

test('signed browser runtime assets keep their exact repository bytes on Windows checkout', () =>
  assertWindowsCheckoutBytes(manifestDir));

test('signed Hermes fixture assets keep their exact repository bytes on Windows checkout', () =>
  assertWindowsCheckoutBytes(path.join(desktopDir, 'src-tauri', 'src', 'hermes_installer', 'fixtures')));

test('Windows checkout preserves the lockfile used for SDK validation', () =>
  assertWindowsCheckoutBytes(repoDir, ['pnpm-lock.yaml']));

test('Windows checkout preserves the desktop launch resources', () =>
  assertWindowsCheckoutBytes(path.join(desktopDir, 'src-tauri', 'resources')));

test('Windows checkout preserves the embedded lead rules', () =>
  assertWindowsCheckoutBytes(repoDir, ['apps/desktop/src-tauri/src/lead/rules.md']));

test('Windows checkout preserves the embedded agent skill', () =>
  assertWindowsCheckoutBytes(repoDir, ['packages/agent-skills/ccem/SKILL.md']));
