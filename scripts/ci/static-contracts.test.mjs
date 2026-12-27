import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { checkTranslations, compareLocales, messages } from '../check-i18n.js';
import { checkInvocations, commandSignatures, validateInvocation } from './check-tauri-invocations.mjs';

test('the desktop pet has permission to initiate a native drag', () => {
  const config = new URL('../../apps/desktop/src-tauri/capabilities/default.json', import.meta.url);
  const { webviews, windows, permissions } = JSON.parse(readFileSync(config, 'utf8'));
  assert.ok((webviews ?? windows ?? []).includes('desktop-pet'), 'the pet needs an explicit drag capability');
  assert.ok(permissions.some(p => (p.identifier ?? p) === 'core:window:allow-start-dragging'));
});

test('catalogs reject duplicates, invalid values, omissions and placeholder drift', () => {
  for (const bad of [
    '{}', '{"a":{"k":"   "}}', '{"a":{"k":1}}', '{"a":[]}', '{"a":{},"a":{"k":"x"}}',
    '{"a":{"k":"x","\\u006b":"y"}}', '{"a":{"k":"x",}}', '{"a.b":{"key":"v"}}',
  ]) assert.throws(() => messages(bad, 'invalid.json'), undefined, bad);
  const zh = messages('{"x":{"one":"{n} {label} {n}","two":"两个"}}', 'zh.json');
  const en = messages('{"x":{"one":"{label} {n}","two":"two"}}', 'en.json');
  assert.deepEqual(compareLocales(zh, en), []);
  const drift = messages('{"x":{"one":"{number}","three":"three"}}', 'drift.json');
  assert.deepEqual(compareLocales(zh, drift).map(s => s.split(':')[0]), ['x.one', 'x.two', 'x.three']);
});

test('locale calls require known literal keys and the correct parameters', () => {
  const locale = messages('{"x":{"one":"{n} items"}}', 'en.json');
  const check = code => checkTranslations('fixture.tsx', code, locale);
  assert.deepEqual(check("const a = <p>{t('x.one', { n: 0 })}</p>; // t('x.none')"), []);
  assert.deepEqual(check("t('x.one').replace('{n}', String(n)); t(dynamicKey);"), []);
  assert.match(check("t('x.one')")[0], /needs \[n\]/);
  assert.match(check("t('x.one', { count: 2 })")[0], /got \[count\]/);
  assert.match(check("t('common.noResults')")[0], /missing translation/);
});

function programFor(text) {
  const options = { strict: true, noLib: true, noResolve: true, types: [] };
  const host = ts.createCompilerHost(options);
  const file = ts.createSourceFile('fixture.ts', text, ts.ScriptTarget.Latest, true);
  host.getSourceFile = name => name === file.fileName ? file : undefined;
  return ts.createProgram([file.fileName], options, host);
}

test('Rust signatures respect optional, injected, renamed and platform-specific parameters', () => {
  const [first, other] = commandSignatures([
    '#[cfg(unix)] #[tauri::command]',
    'async fn add_environment(app: tauri::AppHandle, state: State<Config>, base_url: String, api_key: Option<String>) {}',
    '#[cfg(windows)] #[tauri::command(rename_all = "snake_case")]',
    'fn add_environment(window: WebviewWindow, base_url: String) {}',
    'fn not_a_command(x: i32) {}',
  ].join('\n'));
  assert.equal(first.name, 'add_environment');
  assert.deepEqual([...first.keys], [['baseUrl', false], ['apiKey', true]]);
  assert.deepEqual([...other.keys], [['base_url', false]]);
  const commands = new Map([[first.name, [first.keys, other.keys]]]);
  assert.match(validateInvocation(commands, first.name, new Set(['baseUrl'])).join(' '), /requires "base_url"/);
  assert.deepEqual(validateInvocation(commands, 'plugin:window|show', new Set()), []);
});

test('IPC checks follow imported aliases, namespace calls, unions and typed payloads', () => {
  const commands = new Map([
    ['add_environment', [new Map([['baseUrl', false], ['apiKey', true]])]],
    ['add_cron_task', [new Map([['name', false], ['prompt', false]])]],
  ]);
  const result = checkInvocations(programFor([
    "import { invoke as call } from '@tauri-apps/api/core';",
    "import * as core from '@tauri-apps/api/core';",
    "const args = { baseUrl: 'test' }; call('add_environment', args);",
    "function unrelated(call: any) { call('ignored'); }",
    "core.invoke('add_environment', { base_url: 'test' });",
    "call('add_cron_task', { task: { name: 'a', prompt: 'b' } });",
    "call(condition ? 'add_environment' : 'typo', { ...args });",
    "call('add_cron_task');",
  ].join('\n')), commands);
  assert.equal(result.count, 6);
  const errors = result.errors.join('\n');
  assert.match(errors, /:5: add_environment has no parameter "base_url"/);
  assert.match(errors, /:5: add_environment requires "baseUrl"/);
  assert.match(errors, /:6: add_cron_task has no parameter "task"/);
  assert.match(errors, /:7: unregistered command "typo"/);
  assert.match(errors, /:8: add_cron_task requires "prompt"/);
  assert.doesNotMatch(errors, /:3:|:4:|requires "apiKey"/);
});
