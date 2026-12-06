import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build, stop as stopEsbuild } from 'esbuild';
import { JSDOM } from 'jsdom';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');

async function importHarness() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-split-skill-caches-'));
  const outputPath = path.join(tempDir, 'harness.cjs');
  await build({
    stdin: {
      contents: `
        import React, { act } from 'react';
        import { createRoot } from 'react-dom/client';
        import {
          EMPTY_INSTALLED_SKILLS,
          resolvePaneInstalledSkills,
          useSplitWorkspaceSkillCaches,
        } from '@/components/workspace/useSplitWorkspaceSkillCaches';

        export { EMPTY_INSTALLED_SKILLS, resolvePaneInstalledSkills };

        export function mount(container, initialProps) {
          const root = createRoot(container);
          let props = initialProps;
          let latest = null;
          function Harness(currentProps) {
            latest = useSplitWorkspaceSkillCaches(currentProps);
            return null;
          }
          const render = async () => {
            await act(async () => {
              root.render(React.createElement(Harness, props));
            });
            await act(async () => {
              await new Promise((resolve) => setTimeout(resolve, 0));
            });
          };
          return {
            async init() {
              await render();
            },
            async setProps(nextProps) {
              props = { ...props, ...nextProps };
              await render();
            },
            result() {
              return latest;
            },
            unmount() {
              act(() => root.unmount());
            },
          };
        }
      `,
      resolveDir: desktopDir,
      sourcefile: 'split-skill-caches-harness.tsx',
      loader: 'tsx',
    },
    outfile: outputPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"test"' },
    logLevel: 'silent',
  });
  return { harness: await import(pathToFileURL(outputPath).href), tempDir };
}

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/',
  });
  const expose = (name, value) => Object.defineProperty(globalThis, name, {
    configurable: true,
    writable: true,
    value,
  });
  expose('window', dom.window);
  expose('document', dom.window.document);
  expose('navigator', dom.window.navigator);
  expose('MessageChannel', class {
    constructor() {
      this.port1 = { onmessage: null };
      this.port2 = { postMessage: (data) => queueMicrotask(() => this.port1.onmessage?.({ data })) };
    }
  });
  expose('IS_REACT_ACT_ENVIRONMENT', true);
  return dom;
}

test('split skill and command caches invalidate when global installedSkills changes outside split view', async () => {
  const dom = installDom();
  const { harness, tempDir } = await importHarness();
  const container = document.getElementById('root');
  let mounted;
  try {
    let version = 'v1';
    const calls = { skills: [], commands: [] };
    const fetchSkills = async (ctx) => {
      calls.skills.push(`${ctx.workingDir}:${version}`);
      return [{ name: `skill-${path.basename(ctx.workingDir)}-${version}`, description: version }];
    };
    const fetchCommands = async (ctx) => {
      calls.commands.push(`${ctx.workingDir}:${version}`);
      return [{ name: `cmd-${path.basename(ctx.workingDir)}-${version}`, description: version }];
    };
    const liveSessionsByRuntimeId = {
      'rt-a': { session: { runtime_id: 'rt-a', project_dir: '/repo/a', provider: 'claude' } },
      'rt-b': { session: { runtime_id: 'rt-b', project_dir: '/repo/b', provider: 'claude' } },
    };
    const ctxA = { workingDir: '/repo/a', provider: 'claude', codexIsolated: null };
    const skillsV1 = [{ name: 'global-v1' }];
    const skillsV2 = [{ name: 'global-v2' }];

    mounted = harness.mount(container, {
      isSplitView: true,
      splitRuntimeIds: ['rt-a', 'rt-b'],
      liveSessionsByRuntimeId,
      activeContext: ctxA,
      activeInstalledSkills: [{ name: 'skill-a-v1' }],
      activeCommands: [{ name: 'cmd-a-v1' }],
      installedSkills: skillsV1,
      fetchSkills,
      fetchCommands,
    });
    await mounted.init();
    assert.deepEqual(mounted.result().skillsByContextKey['claude:0:/repo/b']?.map((s) => s.name), ['skill-b-v1']);
    assert.deepEqual(mounted.result().commandsByContextKey['claude:0:/repo/b']?.map((c) => c.name), ['cmd-b-v1']);

    // Exit split view, update global installedSkills while non-split, then re-enter split view.
    await mounted.setProps({ isSplitView: false });
    version = 'v2';
    await mounted.setProps({
      isSplitView: false,
      installedSkills: skillsV2,
      activeInstalledSkills: [{ name: 'skill-a-v2' }],
      activeCommands: [{ name: 'cmd-a-v2' }],
    });
    await mounted.setProps({ isSplitView: true });

    assert.deepEqual(
      mounted.result().skillsByContextKey['claude:0:/repo/b']?.map((s) => s.name),
      ['skill-b-v2'],
      're-entering split view must return updated skills for pane B',
    );
    assert.deepEqual(
      mounted.result().commandsByContextKey['claude:0:/repo/b']?.map((c) => c.name),
      ['cmd-b-v2'],
      're-entering split view must return updated commands for pane B',
    );
  } finally {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    stopEsbuild();
  }
});

test('unshown split pane invalidates cached skills and commands when global installedSkills changes while showing other panes', async () => {
  const dom = installDom();
  const { harness, tempDir } = await importHarness();
  const container = document.getElementById('root');
  let mounted;
  try {
    let version = 'v1';
    const fetchSkills = async (ctx) => [
      { name: `skill-${path.basename(ctx.workingDir)}-${version}`, description: version },
    ];
    const fetchCommands = async (ctx) => [
      { name: `cmd-${path.basename(ctx.workingDir)}-${version}`, description: version },
    ];
    const liveSessionsByRuntimeId = {
      'rt-a': { session: { runtime_id: 'rt-a', project_dir: '/repo/a', provider: 'claude' } },
      'rt-b': { session: { runtime_id: 'rt-b', project_dir: '/repo/b', provider: 'claude' } },
      'rt-c': { session: { runtime_id: 'rt-c', project_dir: '/repo/c', provider: 'claude' } },
    };
    const ctxA = { workingDir: '/repo/a', provider: 'claude', codexIsolated: null };

    mounted = harness.mount(container, {
      isSplitView: true,
      splitRuntimeIds: ['rt-a', 'rt-b'],
      liveSessionsByRuntimeId,
      activeContext: ctxA,
      activeInstalledSkills: [{ name: 'skill-a-v1' }],
      activeCommands: [{ name: 'cmd-a-v1' }],
      installedSkills: [{ name: 'global-v1' }],
      fetchSkills,
      fetchCommands,
    });
    await mounted.init();
    assert.deepEqual(mounted.result().skillsByContextKey['claude:0:/repo/b']?.map((s) => s.name), ['skill-b-v1']);

    // Switch split view to A + C (hiding B), then update global installedSkills while B is unshown.
    await mounted.setProps({ splitRuntimeIds: ['rt-a', 'rt-c'] });
    assert.deepEqual(mounted.result().skillsByContextKey['claude:0:/repo/c']?.map((s) => s.name), ['skill-c-v1']);

    version = 'v2';
    await mounted.setProps({
      splitRuntimeIds: ['rt-a', 'rt-c'],
      installedSkills: [{ name: 'global-v2' }],
      activeInstalledSkills: [{ name: 'skill-a-v2' }],
      activeCommands: [{ name: 'cmd-a-v2' }],
    });
    assert.deepEqual(mounted.result().skillsByContextKey['claude:0:/repo/c']?.map((s) => s.name), ['skill-c-v2']);
    assert.equal(mounted.result().skillsByContextKey['claude:0:/repo/b'], undefined, 'hidden pane B stale cache pruned on update');

    // Switch back to A + B and verify pane B refetches v2 skills and commands.
    await mounted.setProps({ splitRuntimeIds: ['rt-a', 'rt-b'] });
    assert.deepEqual(
      mounted.result().skillsByContextKey['claude:0:/repo/b']?.map((s) => s.name),
      ['skill-b-v2'],
      'reopening previously hidden pane B must serve updated v2 skills',
    );
    assert.deepEqual(
      mounted.result().commandsByContextKey['claude:0:/repo/b']?.map((c) => c.name),
      ['cmd-b-v2'],
      'reopening previously hidden pane B must serve updated v2 commands',
    );
  } finally {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    stopEsbuild();
  }
});

test('resolvePaneInstalledSkills returns empty list instead of active pane skills while reloading another pane context', async () => {
  const { harness, tempDir } = await importHarness();
  try {
    const skillsA = [{ name: 'skill-project-a', description: 'A' }];
    const skillsB = [{ name: 'skill-project-b', description: 'B' }];
    const keyA = 'claude:0:/repo/a';
    const keyB = 'claude:0:/repo/b';

    assert.equal(
      harness.resolvePaneInstalledSkills(true, {}, keyB, keyA, skillsA),
      harness.EMPTY_INSTALLED_SKILLS,
      'uncached pane B must not flash pane A skills',
    );
    assert.deepEqual(
      harness.resolvePaneInstalledSkills(true, {}, keyA, keyA, skillsA),
      skillsA,
    );
    assert.deepEqual(
      harness.resolvePaneInstalledSkills(true, { [keyB]: skillsB }, keyB, keyA, skillsA),
      skillsB,
    );
    assert.equal(
      harness.resolvePaneInstalledSkills(true, {}, keyB, keyB, skillsA, keyA),
      harness.EMPTY_INSTALLED_SKILLS,
      'late result still attributed to context A must not flash in focused pane B',
    );
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
    stopEsbuild();
  }
});

test('late context-A active skills result arriving after focus moves to context B never overwrites pane B cache', async () => {
  const dom = installDom();
  const { harness, tempDir } = await importHarness();
  const container = document.getElementById('root');
  let mounted;
  try {
    const skillsA1 = [{ name: 'skill-a-v1' }];
    const skillsA2 = [{ name: 'skill-a-v2' }];
    const skillsB1 = [{ name: 'skill-b-v1' }];
    const ctxA = { workingDir: '/repo/a', provider: 'claude', codexIsolated: null };
    const ctxB = { workingDir: '/repo/b', provider: 'claude', codexIsolated: null };
    const keyA = 'claude:0:/repo/a';
    const keyB = 'claude:0:/repo/b';
    const liveSessionsByRuntimeId = {
      'rt-a': { session: { runtime_id: 'rt-a', project_dir: '/repo/a', provider: 'claude' } },
      'rt-b': { session: { runtime_id: 'rt-b', project_dir: '/repo/b', provider: 'claude' } },
    };

    mounted = harness.mount(container, {
      isSplitView: true,
      splitRuntimeIds: ['rt-a', 'rt-b'],
      liveSessionsByRuntimeId,
      activeContext: ctxA,
      activeInstalledSkills: skillsA1,
      activeCommands: [],
      activeInstalledSkillsContextKey: keyA,
      activeCommandsContextKey: keyA,
      installedSkills: [{ name: 'global' }],
      fetchSkills: async (ctx) => (ctx.workingDir === '/repo/b' ? skillsB1 : skillsA1),
      fetchCommands: async () => [],
    });
    await mounted.init();
    assert.deepEqual(mounted.result().skillsByContextKey[keyA], skillsA1);
    assert.deepEqual(mounted.result().skillsByContextKey[keyB], skillsB1);

    // Focus moves to context B, while an in-flight load from context A resolves late.
    await mounted.setProps({
      activeContext: ctxB,
      activeInstalledSkills: skillsA2,
      activeInstalledSkillsContextKey: keyA,
    });

    assert.deepEqual(
      mounted.result().skillsByContextKey[keyA],
      skillsA2,
      'late result attributed to context A updates context A cache',
    );
    assert.deepEqual(
      mounted.result().skillsByContextKey[keyB],
      skillsB1,
      'context B cache must remain intact instead of receiving context A skills',
    );
  } finally {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    stopEsbuild();
  }
});
