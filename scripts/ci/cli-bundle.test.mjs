import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const cli = resolve(import.meta.dirname, '../../apps/cli');
const pkg = JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8'));

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ccem cli ')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const profile = join(home, '.ccem/agents/claude');
  const project = join(profile, 'projects/synthetic');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(profile, '.ccem-migration-v1.json'), '{"version":1}');
  function run(args, status = 0, tz = 'UTC') {
    const result = spawnSync(process.execPath, [join(cli, pkg.bin.ccem), ...args], {
      cwd: home, encoding: 'utf8', timeout: 10_000, maxBuffer: 1024 * 1024,
      env: { HOME: home, USERPROFILE: home, PATH: home, NO_COLOR: '1', TZ: tz, CLAUDECODE: 'nested' },
    });
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stderr || result.stdout);
    return result;
  }
  return { run, home, profile, project };
}

test('the published executable starts without a TTY and reports an actionable missing provider', t => {
  const { run } = fixture(t);
  assert.equal(run(['--version']).stdout.trim(), pkg.version);
  const { stderr } = run(['launch', '--session-id', 'ci-test', '--env', 'official'], 1);
  assert.match(stderr, /npm install -g @anthropic-ai\/claude-code/);
  assert.match(stderr, /claude --version/);
  assert.match(stderr, /PATH/);
});

test('launch keeps argv boundaries, isolated credentials, working directory and child exit status',
  { skip: process.platform === 'win32' }, t => {
    const { run, home, profile } = fixture(t);
    const cwd = join(home, 'my project');
    mkdirSync(cwd);
    writeFileSync(join(home, 'claude'), [
      '#!/bin/sh',
      'printf "%s\\n" "$PWD" "$CLAUDE_CONFIG_DIR" "$CCEM_SESSION_ID" "$CLAUDECODE" "$@" > "$HOME/args"',
      'exit 17',
    ].join('\n'), { mode: 0o700 });
    const session = 'fixture session';
    run(['launch', '--env', 'official', '--working-dir', cwd, '--session-id', 'ci-test',
      '--perm', 'readonly', '--resume-session', session], 17);
    const args = readFileSync(join(home, 'args'), 'utf8').trimEnd().split('\n');
    assert.deepEqual(args.slice(0, 4), [cwd, profile, 'ci-test', '']);
    assert.deepEqual(args.slice(4, 6), ['--permission-mode', 'plan']);
    assert.deepEqual(args.slice(-2), ['--resume', session]);
    assert.equal(readFileSync(join(home, '.ccem/sessions/ci-test.exit'), 'utf8'), '17');
  });

test('offline daily totals count a repeated assistant message once across local midnight and cache hits', t => {
  const { run, project } = fixture(t);
  const row = JSON.stringify({
    type: 'assistant', timestamp: '2026-01-01T23:30:00.000Z',
    message: {
      id: 'msg_test_01', model: 'claude-sonnet-4-5-20250929',
      content: [{ type: 'text', text: 'safe' }],
      usage: { input_tokens: '100', output_tokens: 20, cache_read_input_tokens: 300 },
    },
  });
  writeFileSync(join(project, 'session.jsonl'), [row, row, '{incomplete'].join('\n'));
  for (const [tz, day] of [['Asia/Shanghai', '2026-01-02'], ['America/Los_Angeles', '2026-01-01']]) {
    const rows = JSON.parse(run(['usage', '--offline', '--daily-models', '--json'], 0, tz).stdout);
    assert.equal(rows.length, 1);
    const { date, model, inputTokens, outputTokens, cacheReadTokens, cost } = rows[0];
    assert.deepEqual([date, model, inputTokens, outputTokens, cacheReadTokens], [day, 'claude-sonnet-4-5', 100, 20, 300]);
    assert.ok(Number.isFinite(cost) && cost > 0);
  }
});

test('bundled cron examples name supported commands and options in the executable', t => {
  const { run } = fixture(t);
  const skill = readFileSync(resolve(cli, '../../packages/agent-skills/ccem/SKILL.md'), 'utf8');
  const help = run(['cron', '--help']).stdout;
  const available = new Set([...help.matchAll(/^  ([a-z][\w-]*)\s/gm)].map(m => m[1]));
  const checked = new Map();
  for (const [, command, args] of skill.matchAll(/\bccem cron ([a-z][\w-]*)([^`\r\n]*)/g)) {
    assert.ok(available.has(command), 'unknown cron command in SKILL.md: ' + command);
    // Only ask for help. Never execute a documented action or pass its arguments.
    if (!checked.has(command)) {
      const usage = run(['cron', command, '--help']).stdout;
      checked.set(command, new Set(usage.match(/--[\w-]+/g)));
    }
    for (const flag of args.match(/--[\w-]+/g) ?? []) {
      assert.ok(checked.get(command).has(flag), 'unknown option in SKILL.md for ' + command + ': ' + flag);
    }
  }
  for (const command of ['list', 'show', 'notification-targets', 'create', 'delete', 'trigger']) {
    assert.ok(checked.has(command), 'missing cron example: ' + command);
  }
});

test('setup installs a usable scheduling skill inside the managed profile', t => {
  const { run, profile } = fixture(t);
  run(['setup', 'cron']);
  const skill = readFileSync(join(profile, 'skills/ccem-cron.md'), 'utf8');
  assert.doesNotMatch(skill, /open\(\s*['"]\$HOME\//, 'Python open() cannot expand a literal $HOME');
  assert.match(skill, /ccem cron create --from-json - --json/);
  assert.match(skill, /ccem cron list --json/);
  assert.doesNotMatch(skill, /(?:>|tee)\s*\S*cron-tasks\.json/);
  assert.deepEqual(JSON.parse(run(['cron', 'list', '--json']).stdout), []);
});
