import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadExpectedWorkspacePaths } from './prod-audit-workspaces.mjs';

const root = path.resolve(import.meta.dirname, '../..');

test('the remote config server participates in recursive tests and production audit', async () => {
  const workspaces = await loadExpectedWorkspacePaths(root);
  assert.ok(workspaces.has('server'), 'remote config server missing from the pnpm workspace');
});

// Build a fresh copy of the actual dependency graph. A new public workspace
// depending on a skipped private package can make every version bump fail.
test('a CLI minor bump updates every release manifest in a clean workspace', async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'ccem-version-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const workspaces = await loadExpectedWorkspacePaths(root);
  for (const file of [
    ...Array.from(workspaces, (workspace) => path.join(workspace, 'package.json')),
    'pnpm-workspace.yaml', '.changeset/config.json', 'scripts/sync-version.js',
    'apps/desktop/src-tauri/tauri.conf.json', 'apps/desktop/src-tauri/Cargo.toml',
    'apps/desktop/src-tauri/Cargo.lock', 'scripts/ci/check-release-version.mjs',
  ]) {
    const destination = path.join(cwd, file);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(path.join(root, file), destination);
  }

  const cli = async () => JSON.parse(await readFile(path.join(cwd, 'apps/cli/package.json'), 'utf8'));
  const { name, version } = await cli();
  await writeFile(path.join(cwd, '.changeset/ci-minor.md'), `---\n"${name}": minor\n---\n\nTest minor bump.\n`);
  const options = { cwd, encoding: 'utf8', stdio: 'pipe' };
  const changeset = fileURLToPath(import.meta.resolve('@changesets/cli/bin.js'));
  execFileSync(process.execPath, [changeset, 'version'], options);
  const bumped = (await cli()).version;
  assert.notEqual(bumped, version, 'Changesets did not bump the CLI');
  const check = ['scripts/ci/check-release-version.mjs', bumped];
  const drift = spawnSync(process.execPath, check, options);
  assert.equal(drift.status, 1, 'unsynced Desktop manifests must block a release');
  assert.match(drift.stderr, /Release version mismatch/u);
  execFileSync(process.execPath, ['scripts/sync-version.js'], options);
  execFileSync(process.execPath, check, options);
});

// Reuse the repo's workflow YAML parser. Inspect the step values, independent
// of comments, step labels, indentation or folding.
const workflows = JSON.parse(execFileSync('ruby', ['-ryaml', '-rjson', '-e', `
  puts JSON.generate(Dir.glob('.github/workflows/*.{yaml,yml}').to_h do |file|
    spec = YAML.safe_load(File.read(file))
    # Psych treats the unquoted YAML 1.1 key "on" as true.
    [File.basename(file), { jobs: spec.fetch('jobs'), on: spec['on'] || spec[true] }]
  end)
`], { cwd: root, encoding: 'utf8' }));
const jobs = Object.fromEntries(Object.entries(workflows).map(([name, spec]) => [name, spec.jobs]));

test('desktop tests on a fresh checkout prepare the core browser entry first', async () => {
  const { scripts } = JSON.parse(await readFile(path.join(root, 'apps/desktop/package.json'), 'utf8'));
  const commands = scripts['test:run'].split(/\s*&&\s*/u);
  const build = commands.findIndex(cmd => /\bpnpm\s+--filter\s+@ccem\/core\s+(?:run\s+)?build\b/u.test(cmd));
  const suite = commands.findIndex(cmd => /\bnode\s/u.test(cmd));
  assert.ok(build >= 0 && suite > build, 'build @ccem/core before the desktop Node tests');
});

test('desktop updates read the published manifest from the CLI repository', async () => {
  const { repository } = JSON.parse(await readFile(path.join(root, 'apps/cli/package.json'), 'utf8'));
  const { plugins } = JSON.parse(await readFile(path.join(root, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'));
  const repo = repository.url.replace(/^git\+/, '').replace(/\.git$/, '');
  assert.deepEqual(plugins.updater.endpoints, [repo + '/releases/latest/download/latest.json']);
});

test('the desktop updater has no rate-limited GitHub API endpoint', async () => {
  const { parser } = await import('@lezer/rust');
  const src = path.join(root, 'apps/desktop/src-tauri/src');
  for (const file of await readdir(src, { recursive: true })) {
    if (!/updat.*\.rs$/i.test(file)) continue;
    const code = await readFile(path.join(src, file), 'utf8');
    parser.parse(code).iterate({
      enter({ name, from, to }) {
        if (!name.includes('String')) return;
        const literal = code.slice(from, to);
        assert.doesNotMatch(literal, /\bapi\.github\.com\b/i,
          file + ' must use the signed manifest without a GitHub API request');
      },
    });
  }
});

test('manual desktop releases default to draft and forward the explicit input to publication', () => {
  const desktop = workflows['release-desktop.yml'];
  const draft = desktop.on.workflow_dispatch.inputs.draft;
  assert.equal(draft.default, 'true');
  assert.deepEqual([...draft.options].sort(), ['false', 'true']);
  const publish = Object.values(desktop.jobs).flatMap(job => job.steps ?? [])
    .filter(step => step.run?.includes('publish-draft-github-release.mjs'));
  assert.equal(publish.length, 1);
  assert.equal(publish[0].env.DESIRED_DRAFT.replace(/\s+/g, ''),
    "${{github.event_name=='workflow_dispatch'&&inputs.draft||'false'}}",
    'draft mode must preserve the explicit dispatch choice');
});

test('workflow pnpm setup has one version source', async () => {
  const { packageManager } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  assert.match(packageManager, /^pnpm@/u);
  for (const [file, workflow] of Object.entries(jobs)) {
    for (const [name, job] of Object.entries(workflow)) {
      for (const step of job.steps ?? []) {
        if (step.uses?.startsWith('pnpm/action-setup@') && !step.with?.package_json_file) {
          assert.equal(step.with?.version, undefined, `${file} (${name}) must inherit pnpm from package.json`);
        }
      }
    }
  }
});

test('CLI publication builds core first and tests and builds only the CLI dependency graph', () => {
  const selections = new Map();
  function select(filter) {
    if (!selections.has(filter)) {
      // Ask pnpm which packages a filter would run. Never execute a publish command.
      const result = execFileSync('pnpm', [
        ...(filter ? ['--filter', filter] : ['-r']), 'list', '--depth=-1', '--json',
      ], { cwd: root, encoding: 'utf8' });
      selections.set(filter, JSON.parse(result).map(({ name }) => name).sort());
    }
    return selections.get(filter);
  }
  const expected = select('ccem...');
  assert.ok(expected.includes('ccem') && expected.includes('@ccem/core'));
  const built = new Set();
  const tested = new Set();
  for (const step of jobs['release-cli.yml']['publish-cli'].steps) {
    const task = step.run?.trim().match(/^pnpm(?:\s+-r|\s+--filter\s+([@\w./-]+))?\s+(?:run\s+)?(build|test:run)$/u);
    if (!task) continue;
    const [, filter, operation] = task;
    for (const name of select(filter)) {
      if (name === 'ccem' && operation === 'test:run') {
        assert.ok(built.has('@ccem/core'), 'clean CLI tests require a prior core build');
      }
      (operation === 'build' ? built : tested).add(name);
    }
  }
  assert.deepEqual([...tested].sort(), expected, 'unexpected CLI test scope');
  assert.deepEqual([...built].sort(), expected, 'unexpected CLI build scope');
});
