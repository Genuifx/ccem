import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';

const entry = path.resolve(import.meta.dirname, '../src/lib/enabledEnvironments.ts');
const result = await build({ entryPoints: [entry], bundle: true, format: 'esm', write: false });
const { isEnvironmentEnabled, filterRuntimeEnvironments, suggestCopiedEnvironmentName, toggleEnabledEnvironment } =
  await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));

const envs = [
  { name: 'official' },
  { name: 'glm' },
  { name: 'kimi' },
];

test('treats null/undefined enable list as all enabled', () => {
  assert.equal(isEnvironmentEnabled('glm', null), true);
  assert.equal(isEnvironmentEnabled('glm', undefined), true);
  assert.deepEqual(filterRuntimeEnvironments(envs, null), envs);
});

test('filters runtime environments by explicit enable list', () => {
  assert.deepEqual(filterRuntimeEnvironments(envs, ['glm']), [{ name: 'glm' }]);
});

test('keeps current env visible even when disabled', () => {
  assert.deepEqual(
    filterRuntimeEnvironments(envs, ['glm'], { currentEnv: 'official' }),
    [{ name: 'official' }, { name: 'glm' }],
  );
});

test('both runtime pickers retain all selected environments exactly once in configured order', () => {
  assert.deepEqual(
    filterRuntimeEnvironments(envs, ['glm'], { currentEnv: ['kimi', 'official', 'glm', 'unknown'] }),
    envs,
  );
  assert.deepEqual(filterRuntimeEnvironments(envs, [], { currentEnv: ['kimi'] }), [{ name: 'kimi' }]);
});

test('bootstraps enable list on first toggle (legacy → managed)', () => {
  assert.deepEqual(
    toggleEnabledEnvironment('kimi', null, ['official', 'glm', 'kimi']),
    ['official', 'glm'],
  );
});

test('toggles within an explicit enable list', () => {
  assert.deepEqual(
    toggleEnabledEnvironment('kimi', ['official', 'glm'], ['official', 'glm', 'kimi']),
    ['official', 'glm', 'kimi'],
  );
  assert.deepEqual(
    toggleEnabledEnvironment('glm', ['official', 'glm'], ['official', 'glm', 'kimi']),
    ['official'],
  );
});

test('suggests unique copied environment names', () => {
  assert.equal(suggestCopiedEnvironmentName('glm', ['official', 'glm']), 'glm-copy');
  assert.equal(
    suggestCopiedEnvironmentName('glm', ['official', 'glm', 'glm-copy']),
    'glm-copy-2',
  );
  assert.equal(
    suggestCopiedEnvironmentName('glm', ['official', 'glm', 'glm-copy', 'glm-copy-2']),
    'glm-copy-3',
  );
});

test('environment enablement persists through its field-scoped command', async () => {
  const source = await fs.readFile(
    path.resolve(import.meta.dirname, '../src/hooks/useTauriCommands.ts'),
    'utf8',
  );

  assert.equal(
    source.match(/invoke\('save_enabled_environments', \{ names(?:: [A-Za-z_]\w*)? \}\)/g)?.length,
    4,
    'add, rename, delete, and explicit toggle paths must avoid stale full-settings writes',
  );
  assert.doesNotMatch(
    source,
    /invoke\('save_settings',[\s\S]{0,180}enabledEnvironments/,
  );
});
