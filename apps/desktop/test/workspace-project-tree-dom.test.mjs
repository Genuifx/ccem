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

const SOURCE_EXTENSIONS = ['', '.ts', '.tsx', '.js', '.jsx', '.json'];
const INDEX_EXTENSIONS = ['index.ts', 'index.tsx', 'index.js', 'index.jsx', 'index.json'];

async function resolveSourcePath(importPath) {
  const basePath = path.join(desktopDir, 'src', importPath.slice(2));
  for (const extension of SOURCE_EXTENSIONS) {
    const candidate = `${basePath}${extension}`;
    try {
      const stat = await fs.stat(candidate);
      if (stat.isFile()) {
        return candidate;
      }
    } catch {
      // Try the next candidate.
    }
  }

  for (const filename of INDEX_EXTENSIONS) {
    const candidate = path.join(basePath, filename);
    try {
      const stat = await fs.stat(candidate);
      if (stat.isFile()) {
        return candidate;
      }
    } catch {
      // Try the next candidate.
    }
  }

  return null;
}

const desktopAliasPlugin = {
  name: 'ccem-desktop-alias',
  setup(builder) {
    builder.onResolve({ filter: /^@\// }, async (args) => {
      const resolved = await resolveSourcePath(args.path);
      if (!resolved) {
        return { errors: [{ text: `Could not resolve ${args.path}` }] };
      }
      return { path: resolved };
    });
  },
};

const motionStubPlugin = {
  name: 'ccem-project-tree-motion-stub',
  setup(builder) {
    builder.onResolve({ filter: /^@\/lib\/gsapMotion$/ }, () => ({
      path: 'gsapMotion',
      namespace: 'project-tree-test-stub',
    }));
    builder.onResolve({ filter: /^@\/components\/workspace\/sessionTreeIcons$/ }, () => ({
      path: 'sessionTreeIcons',
      namespace: 'project-tree-test-stub',
    }));
    builder.onLoad(
      { filter: /^gsapMotion$/, namespace: 'project-tree-test-stub' },
      () => ({
        loader: 'js',
        contents: `
          export const ccemMotion = {
            duration: { quick: 0, base: 0, handoff: 0 },
            ease: { standard: 'none', soft: 'none' },
          };
          export const gsap = {
            utils: {
              toArray(selector, root) {
                return Array.from((root || document).querySelectorAll(selector));
              },
            },
            fromTo(target, from) {
              if (from.autoAlpha === 0) target.dataset.testEntrance = 'true';
            },
            set() {},
          };
          export function shouldReduceMotion() { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
          export function clearMotionProps() {}
          export function useGSAP() {}
        `,
      }),
    );
    builder.onLoad(
      { filter: /^sessionTreeIcons$/, namespace: 'project-tree-test-stub' },
      () => ({
        loader: 'js',
        contents: `
          export function resolveSessionClient(session, decoration) {
            const client = decoration?.client || session.source;
            return client === 'codex' || client === 'opencode' ? client : 'claude';
          }
          export function SessionTreeItemIcon() { return null; }
        `,
      }),
    );
  },
};

async function importProjectTreeHarness() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-project-tree-dom-test-'));
  const outputPath = path.join(tempDir, 'workspace-project-tree-harness.cjs');
  await build({
    stdin: {
      contents: `
        import React, { act, useMemo, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { LocaleProvider } from '@/locales';
        import { TooltipProvider } from '@/components/ui/tooltip';
        import { ProjectTree } from '@/components/workspace/ProjectTree';
        import { buildProjectNodes } from '@/components/workspace/workspaceProjectTreeModel';
        import {
          buildLiveSessionTreeState,
          buildWorkspaceSidebarSessions,
        } from '@/components/workspace/workspaceSidebarSessions';

        function ControlledProjectTree({ historySessions, liveEntries, onSelect, ...extraProps }) {
          const [selectedKey, setSelectedKey] = useState(null);
          const sidebarSessions = useMemo(
            () => buildWorkspaceSidebarSessions(historySessions, liveEntries),
            [historySessions, liveEntries],
          );
          const projectNodes = useMemo(
            () => buildProjectNodes(historySessions),
            [historySessions],
          );
          const liveTreeState = useMemo(
            () => buildLiveSessionTreeState(liveEntries),
            [liveEntries],
          );

          return (
            <LocaleProvider>
              <TooltipProvider>
                <ProjectTree
                  sessions={sidebarSessions}
                  precomputedProjectNodes={projectNodes}
                  canonicalKeyBySessionKey={liveTreeState.canonicalKeyBySessionKey}
                  activeSessionKeys={liveTreeState.activeSessionKeys}
                  isLoading={false}
                  selectedKey={selectedKey}
                  onSelect={(session) => {
                    setSelectedKey(session.source + ':' + session.id);
                    onSelect(session);
                  }}
                  onRefresh={() => {}}
                  {...extraProps}
                />
              </TooltipProvider>
            </LocaleProvider>
          );
        }

        export function mountProjectTree(container, props) {
          const root = createRoot(container);
          const render = (nextProps) => {
            act(() => {
              root.render(<ControlledProjectTree {...nextProps} />);
            });
          };

          render(props);
          return {
            render,
            click(element) {
              act(() => {
                element.click();
              });
            },
            dispatch(element, event) {
              act(() => {
                element.dispatchEvent(event);
              });
            },
            unmount() {
              act(() => {
                root.unmount();
              });
            },
          };
        }
      `,
      resolveDir: desktopDir,
      sourcefile: 'workspace-project-tree-harness.tsx',
      loader: 'tsx',
    },
    outfile: outputPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    jsx: 'automatic',
    loader: {
      '.png': 'dataurl',
    },
    // Animation timing and provider icon internals are outside this test's
    // contract. Their global browser observers otherwise keep node:test alive.
    plugins: [motionStubPlugin, desktopAliasPlugin],
    define: {
      'process.env.NODE_ENV': '"test"',
    },
    logLevel: 'silent',
  });

  return {
    harness: await import(pathToFileURL(outputPath).href),
    tempDir,
  };
}

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/',
  });
  const { window } = dom;
  const scrollCalls = [];

  const expose = (name, value) => {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value,
    });
  };

  expose('window', window);
  expose('self', window);
  expose('document', window.document);
  expose('navigator', window.navigator);
  expose('localStorage', window.localStorage);
  expose('sessionStorage', window.sessionStorage);
  expose('Node', window.Node);
  expose('NodeFilter', window.NodeFilter);
  expose('HTMLInputElement', window.HTMLInputElement);
  expose('Element', window.Element);
  expose('HTMLElement', window.HTMLElement);
  expose('SVGElement', window.SVGElement);
  expose('Event', window.Event);
  expose('MouseEvent', window.MouseEvent);
  expose('KeyboardEvent', window.KeyboardEvent);
  expose('CustomEvent', window.CustomEvent);
  expose('MutationObserver', window.MutationObserver);
  expose('DOMRect', window.DOMRect);
  expose('getComputedStyle', window.getComputedStyle.bind(window));
  expose('IS_REACT_ACT_ENVIRONMENT', true);

  class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  const requestAnimationFrame = (callback) => {
    const handle = setTimeout(() => callback(Date.now()), 0);
    handle.unref?.();
    return handle;
  };
  const cancelAnimationFrame = (handle) => clearTimeout(handle);
  const matchMedia = () => ({
    matches: true,
    media: '(prefers-reduced-motion: reduce)',
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; },
  });

  Object.defineProperty(window, 'ResizeObserver', { configurable: true, value: ResizeObserver });
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: window.MouseEvent });
  Object.defineProperty(window, 'requestAnimationFrame', {
    configurable: true,
    value: requestAnimationFrame,
  });
  Object.defineProperty(window, 'cancelAnimationFrame', {
    configurable: true,
    value: cancelAnimationFrame,
  });
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: matchMedia });
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value(options) {
      scrollCalls.push({
        key: this.dataset.workspaceSessionKey ?? null,
        options,
      });
    },
  });

  expose('ResizeObserver', ResizeObserver);
  expose('PointerEvent', window.PointerEvent);
  expose('requestAnimationFrame', requestAnimationFrame);
  expose('cancelAnimationFrame', cancelAnimationFrame);
  expose('matchMedia', matchMedia);

  return { dom, scrollCalls };
}

const PROJECT = '/Users/wzt/G/Github/claude-code-env-manager';
const BASE_TIMESTAMP = Date.parse('2026-07-17T12:00:00.000Z');
const FIRST_ACTIVE_PROVIDER_ID = 'active-provider-1';
const SECOND_ACTIVE_PROVIDER_ID = 'active-provider-2';
const MISSING_RUNTIME_ID = 'native-1784217587618';
const MISSING_PROVIDER_ID = '784591d3-62d2-4702-908e-677a934c7f61';
const MISSING_PROVIDER_KEY = `claude:${MISSING_PROVIDER_ID}`;

function historySession({ id, timestamp, display = id, project = PROJECT, projectName = 'claude-code-env-manager' }) {
  return {
    id,
    source: 'claude',
    display,
    timestamp,
    project,
    projectName,
    envName: 'DeepSeek',
    configSource: 'ccem',
  };
}

function liveEntry({ runtimeId, providerSessionId, updatedAt, title }) {
  return {
    session: {
      runtime_id: runtimeId,
      provider: 'claude',
      provider_session_id: providerSessionId,
      project_dir: PROJECT,
      env_name: 'DeepSeek',
      status: 'ready',
      is_active: true,
      created_at: updatedAt,
      updated_at: updatedAt,
    },
    generatedTitle: title,
  };
}

function rowsWithKey(root, key) {
  return Array.from(root.querySelectorAll('[data-workspace-session-key]'))
    .filter((element) => element.dataset.workspaceSessionKey === key);
}

test('restored rows appear immediately but a later new session still animates', async (t) => {
  const { dom } = installDom();
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false }) });
  const { harness, tempDir } = await importProjectTreeHarness();
  const container = document.querySelector('#root');
  const props = { liveEntries: [], historySessions: [], onSelect() {} };
  const mounted = harness.mountProjectTree(container, { ...props, isLoading: true });
  t.after(async () => {
    mounted.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });
  const first = historySession({ id: 'restored', timestamp: BASE_TIMESTAMP });
  mounted.render({ ...props, historySessions: [first] });
  assert.ok(rowsWithKey(container, 'claude:restored').length);
  assert.ok(container.querySelector('[data-test-entrance]') === null);
  const second = historySession({ id: 'new', timestamp: BASE_TIMESTAMP + 10 });
  mounted.render({ ...props, historySessions: [second, first] });
  assert.equal(rowsWithKey(container, 'claude:new')[0].dataset.testEntrance, 'true');
});

test('row actions open on demand without selecting a session and use the current row', async (t) => {
  const { dom } = installDom();
  const { harness, tempDir } = await importProjectTreeHarness();
  const container = document.querySelector('#root');
  const selected = [];
  const split = [];
  const rows = ['one', 'two'].map((id) => historySession({ id, timestamp: BASE_TIMESTAMP }));
  const mounted = harness.mountProjectTree(container, {
    historySessions: rows,
    liveEntries: [],
    onSelect: (session) => selected.push(session.id),
    onToggleSplit: (session) => split.push(session.id),
    onSaveAnnotation: async () => {},
  });
  t.after(async () => {
    mounted.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });
  const row = (id) => rowsWithKey(container, 'claude:' + id)[0];
  assert.ok(document.querySelector('[role=menuitem], [role=dialog]') === null);
  mounted.dispatch(row('two'), new window.MouseEvent('contextmenu', { bubbles: true, clientX: 55, clientY: 80 }));
  assert.match(document.querySelector('[role=menu]').textContent, /复制会话 ID/);
  mounted.click(document.querySelector('[role=menuitem]'));
  assert.deepEqual(split, ['two']);
  const trigger = row('one').querySelector('[aria-label="给这个会话贴贴纸"]');
  mounted.click(trigger);
  assert.match(document.querySelector('[role=dialog]').textContent, /保存贴纸/);
  mounted.click(trigger);
  assert.ok(document.querySelector('[role=dialog]') === null);
  assert.deepEqual(selected, []);
  mounted.click(row('one'));
  assert.deepEqual(selected, ['one']);
});

test('ProjectTree keeps three ready active rows visible through runtime-to-provider migration', async (t) => {
  const { dom, scrollCalls } = installDom();
  const { harness, tempDir } = await importProjectTreeHarness();
  const container = document.querySelector('#root');
  assert.ok(container);

  let mounted;
  t.after(async () => {
    await mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const ordinarySessions = Array.from({ length: 154 }, (_, index) => historySession({
    id: index === 0
      ? FIRST_ACTIVE_PROVIDER_ID
      : index === 5
        ? SECOND_ACTIVE_PROVIDER_ID
        : `ordinary-${index}`,
    timestamp: BASE_TIMESTAMP - index * 1_000,
  }));
  const initialLiveEntries = [
    liveEntry({
      runtimeId: 'native-active-1',
      providerSessionId: FIRST_ACTIVE_PROVIDER_ID,
      updatedAt: new Date(BASE_TIMESTAMP).toISOString(),
      title: 'active one',
    }),
    liveEntry({
      runtimeId: 'native-active-2',
      providerSessionId: SECOND_ACTIVE_PROVIDER_ID,
      updatedAt: new Date(BASE_TIMESTAMP - 5_000).toISOString(),
      title: 'active two',
    }),
    liveEntry({
      runtimeId: MISSING_RUNTIME_ID,
      providerSessionId: null,
      updatedAt: new Date(BASE_TIMESTAMP - 500).toISOString(),
      title: '修复 workspace 问题',
    }),
  ];
  const selectedSessions = [];

  mounted = await harness.mountProjectTree(container, {
    historySessions: [],
    liveEntries: initialLiveEntries,
    isLoading: true,
    onSelect: (session) => selectedSessions.push(session),
  });

  const earlyRow = rowsWithKey(container, `claude:${MISSING_RUNTIME_ID}`)[0];
  assert.ok(earlyRow, 'the first restored runtimes must not wait for history providers');
  await mounted.click(earlyRow);
  assert.equal(selectedSessions.pop().id, MISSING_RUNTIME_ID);
  mounted.render({
    historySessions: ordinarySessions,
    liveEntries: initialLiveEntries,
    onSelect: (session) => selectedSessions.push(session),
  });
  assert.equal(rowsWithKey(container, `claude:${MISSING_RUNTIME_ID}`).length, 1);

  const providerSession = historySession({
    id: MISSING_PROVIDER_ID,
    display: '修复 workspace 问题',
    timestamp: BASE_TIMESTAMP - 1_000_000,
  });
  const migratedLiveEntries = initialLiveEntries.map((entry) => (
    entry.session.runtime_id === MISSING_RUNTIME_ID
      ? liveEntry({
          runtimeId: MISSING_RUNTIME_ID,
          providerSessionId: MISSING_PROVIDER_ID,
          updatedAt: entry.session.updated_at,
          title: '修复 workspace 问题',
        })
      : entry
  ));
  const migratedHistorySessions = [...ordinarySessions, providerSession];
  assert.equal(migratedHistorySessions.length, 155);
  assert.equal(
    [...migratedHistorySessions].sort((left, right) => right.timestamp - left.timestamp).at(-1).id,
    MISSING_PROVIDER_ID,
  );

  await mounted.render({
    historySessions: migratedHistorySessions,
    liveEntries: migratedLiveEntries,
    onSelect: (session) => selectedSessions.push(session),
  });

  const projectNode = Array.from(container.querySelectorAll('[data-project-motion-key]'))
    .find((element) => element.dataset.projectMotionKey === `project:main:${PROJECT}`);
  assert.ok(projectNode, 'expected the main project node to be rendered');

  const expectedActiveKeys = [
    `claude:${FIRST_ACTIVE_PROVIDER_ID}`,
    `claude:${SECOND_ACTIVE_PROVIDER_ID}`,
    MISSING_PROVIDER_KEY,
  ];
  for (const key of expectedActiveKeys) {
    assert.equal(
      rowsWithKey(projectNode, key).length,
      1,
      `expected active row ${key} exactly once in the same project`,
    );
  }

  assert.equal(rowsWithKey(container, MISSING_PROVIDER_KEY).length, 1);
  assert.equal(rowsWithKey(container, `claude:${MISSING_RUNTIME_ID}`).length, 0);

  const missingProviderRow = rowsWithKey(projectNode, MISSING_PROVIDER_KEY)[0];
  await mounted.click(missingProviderRow);

  assert.equal(selectedSessions.length, 1);
  assert.equal(selectedSessions[0].id, MISSING_PROVIDER_ID);
  assert.equal(selectedSessions[0].source, 'claude');

  const selectedRow = rowsWithKey(projectNode, MISSING_PROVIDER_KEY)[0];
  assert.match(selectedRow.className, /bg-primary\/\[0\.08\]/);
  // The migrated provider row is already visible in the JSDOM viewport, so
  // the scroll-into-view guard intentionally skips scrolling.
  assert.equal(scrollCalls.some((call) => call.key === MISSING_PROVIDER_KEY), false);
});

test('ProjectTree moves an existing session to its new recency position when activity advances', async (t) => {
  const { dom } = installDom();
  const { harness, tempDir } = await importProjectTreeHarness();
  const container = document.querySelector('#root');
  assert.ok(container);

  let mounted;
  t.after(async () => {
    await mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const initialSessions = [
    historySession({ id: 'newest', timestamp: BASE_TIMESTAMP }),
    historySession({ id: 'middle', timestamp: BASE_TIMESTAMP - 1_000 }),
    historySession({ id: 'scheduled', timestamp: BASE_TIMESTAMP - 2_000 }),
  ];

  mounted = await harness.mountProjectTree(container, {
    historySessions: initialSessions,
    liveEntries: [],
    onSelect: () => {},
  });

  const projectNode = Array.from(container.querySelectorAll('[data-project-motion-key]'))
    .find((element) => element.dataset.projectMotionKey === `project:main:${PROJECT}`);
  assert.ok(projectNode);

  const rowKeys = () => Array.from(projectNode.querySelectorAll('[data-workspace-session-key]'))
    .map((element) => element.dataset.workspaceSessionKey);
  assert.deepEqual(rowKeys(), [
    'claude:newest',
    'claude:middle',
    'claude:scheduled',
  ]);

  await mounted.render({
    historySessions: initialSessions.map((session) => (
      session.id === 'scheduled'
        ? { ...session, timestamp: BASE_TIMESTAMP - 500 }
        : session
    )),
    liveEntries: [],
    onSelect: () => {},
  });

  assert.deepEqual(rowKeys(), [
    'claude:newest',
    'claude:scheduled',
    'claude:middle',
  ]);
});

test('ProjectTree applies a generated live title while its precomputed history nodes stay stale', async (t) => {
  const { dom } = installDom();
  const { harness, tempDir } = await importProjectTreeHarness();
  const container = document.querySelector('#root');
  const selected = [];
  const historySessions = [historySession({ id: 'title-provider', timestamp: Date.now(), display: '原始用户请求' })];
  const entry = liveEntry({ runtimeId: 'title-runtime', providerSessionId: 'title-provider', updatedAt: new Date().toISOString() });
  const props = { historySessions, liveEntries: [entry], onSelect: (session) => selected.push(session) };
  const mounted = harness.mountProjectTree(container, props);
  t.after(async () => { mounted.unmount(); dom.window.close(); await fs.rm(tempDir, { recursive: true, force: true }); });
  const before = rowsWithKey(container, 'claude:title-provider')[0];
  assert.equal(before.querySelector('[data-title-current]').textContent, '原始用户请求');
  mounted.render({ ...props, liveEntries: [{ ...entry, session: { ...entry.session, display_title: '生成的短标题', display_title_revision: 2 } }] });
  const after = rowsWithKey(container, 'claude:title-provider')[0];
  assert.ok(after === before, 'title changes must preserve the existing row DOM');
  assert.equal(after.querySelector('[data-title-current]').textContent, '生成的短标题');
  mounted.click(after);
  assert.equal(selected.at(-1).display, '生成的短标题');
  assert.equal(historySessions[0].display, '原始用户请求', 'cached snapshots remain immutable');
});

test('ProjectTree toggles between project groups and a time-sorted flat session list', async (t) => {
  const { dom } = installDom();
  const { harness, tempDir } = await importProjectTreeHarness();
  const container = document.querySelector('#root');
  assert.ok(container);

  let mounted;
  t.after(async () => {
    await mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const OTHER_PROJECT = '/Users/wzt/G/Github/other-project';
  // Interleaved timestamps across the two projects so only a global time sort
  // (not per-project grouping) produces the expected flat order. All four fall
  // into the same "older" bucket (BASE_TIMESTAMP is weeks in the past), so the
  // flat row order below also proves bucket-internal ordering.
  const sessions = [
    historySession({ id: 'alpha-newest', timestamp: BASE_TIMESTAMP - 1_000 }),
    historySession({ id: 'beta-middle', timestamp: BASE_TIMESTAMP - 2_000, project: OTHER_PROJECT, projectName: 'other-project' }),
    historySession({ id: 'alpha-older', timestamp: BASE_TIMESTAMP - 3_000 }),
    historySession({ id: 'beta-oldest', timestamp: BASE_TIMESTAMP - 4_000, project: OTHER_PROJECT, projectName: 'other-project' }),
  ];

  mounted = await harness.mountProjectTree(container, {
    historySessions: sessions,
    liveEntries: [],
    onSelect: () => {},
  });

  const sortButton = () => container.querySelector('button[aria-label="按时间排序"], button[aria-label="按项目分组"]');

  // Project mode by default: two grouped project headers are rendered.
  const projectHeaderKeys = () => Array.from(container.querySelectorAll('[data-project-motion-key]'))
    .map((element) => element.dataset.projectMotionKey)
    .filter((key) => key.startsWith('project:'));
  assert.ok(projectHeaderKeys().some((key) => key === `project:main:${PROJECT}`));
  assert.ok(projectHeaderKeys().some((key) => key === `project:main:${OTHER_PROJECT}`));
  assert.equal(sortButton().getAttribute('aria-pressed'), 'false');

  // Switch to the time-sorted mode.
  await mounted.click(sortButton());

  assert.equal(sortButton().getAttribute('aria-label'), '按项目分组');
  assert.equal(sortButton().getAttribute('aria-pressed'), 'true');
  assert.deepEqual(projectHeaderKeys(), [], 'expected no project headers in time-sorted mode');
  assert.equal(localStorage.getItem('ccem-workspace-project-tree-sort'), 'recent');

  const recentRowKeys = () => Array.from(container.querySelectorAll('[data-workspace-session-key]'))
    .map((element) => element.dataset.workspaceSessionKey);
  assert.deepEqual(recentRowKeys(), [
    'claude:alpha-newest',
    'claude:beta-middle',
    'claude:alpha-older',
    'claude:beta-oldest',
  ]);

  // All four fixture sessions are weeks old, so they share one "older" bucket.
  assert.deepEqual(
    Array.from(container.querySelectorAll('[data-recent-bucket]')).map((element) => element.dataset.recentBucket),
    ['older'],
  );

  // Recent rows carry the project name so the flat list keeps project context.
  const middleRow = container.querySelector('[data-workspace-session-key="claude:beta-middle"]');
  assert.ok(middleRow);
  assert.match(middleRow.textContent, /other-project/);

  // Switch back to project grouping.
  await mounted.click(sortButton());

  assert.equal(sortButton().getAttribute('aria-pressed'), 'false');
  assert.equal(localStorage.getItem('ccem-workspace-project-tree-sort'), 'project');
  assert.ok(projectHeaderKeys().some((key) => key === `project:main:${PROJECT}`));
  assert.ok(projectHeaderKeys().some((key) => key === `project:main:${OTHER_PROJECT}`));
  assert.deepEqual(recentRowKeys().slice().sort(), [
    'claude:alpha-newest',
    'claude:alpha-older',
    'claude:beta-middle',
    'claude:beta-oldest',
  ]);
});

test('ProjectTree recent mode buckets sessions into running-first calendar groups', async (t) => {
  const { dom } = installDom();
  const { harness, tempDir } = await importProjectTreeHarness();
  const container = document.querySelector('#root');
  assert.ok(container);

  let mounted;
  t.after(async () => {
    await mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  // Anchor timestamps to the local midnight boundaries so the test cannot flake
  // when it runs across a day change.
  const now = Date.now();
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const today = startOfToday.getTime();
  const DAY = 86_400_000;

  const sessions = [
    historySession({ id: 'today-active', timestamp: now - 10 * 60_000 }),
    historySession({ id: 'today-idle', timestamp: today + 60_000 }),
    historySession({ id: 'yesterday-one', timestamp: today - 60_000 }),
    historySession({ id: 'week-one', timestamp: today - 3 * DAY }),
    historySession({ id: 'older-one', timestamp: today - 9 * DAY }),
    // 17 fillers so the "older" bucket (18 total) overflows the 15-per-page window.
    ...Array.from({ length: 17 }, (_, index) => historySession({
      id: `older-filler-${index}`,
      timestamp: today - 10 * DAY - index * 60_000,
    })),
  ];
  const liveEntries = [
    liveEntry({
      runtimeId: 'native-today-active',
      providerSessionId: 'today-active',
      updatedAt: new Date(now).toISOString(),
      title: 'today active',
    }),
  ];

  mounted = await harness.mountProjectTree(container, {
    historySessions: sessions,
    liveEntries,
    onSelect: () => {},
  });

  await mounted.click(container.querySelector('button[aria-label="按时间排序"]'));

  const bucketIds = () => Array.from(container.querySelectorAll('[data-recent-bucket]'))
    .map((element) => element.dataset.recentBucket);
  assert.deepEqual(bucketIds(), ['running', 'today', 'yesterday', 'week', 'older']);

  const rowsInBucket = (bucketId) => Array.from(
    container.querySelectorAll(`[data-recent-bucket="${bucketId}"] [data-workspace-session-key]`)
  ).map((element) => element.dataset.workspaceSessionKey);

  assert.deepEqual(rowsInBucket('running'), ['claude:today-active']);
  // The running session is pulled out of its calendar bucket — never duplicated.
  assert.deepEqual(rowsInBucket('today'), ['claude:today-idle']);
  assert.equal(
    container.querySelectorAll('[data-workspace-session-key="claude:today-active"]').length,
    1,
  );
  assert.deepEqual(rowsInBucket('yesterday'), ['claude:yesterday-one']);
  assert.deepEqual(rowsInBucket('week'), ['claude:week-one']);

  // Per-bucket pagination: the 18-session "older" bucket renders its first
  // page (15) plus a load-more control; clicking it reveals the rest.
  const olderRows = rowsInBucket('older');
  assert.equal(olderRows.length, 15);
  assert.equal(olderRows[0], 'claude:older-one');
  const olderBucket = container.querySelector('[data-recent-bucket="older"]');
  assert.ok(olderBucket);
  assert.match(olderBucket.textContent, /15\/18/);
  const loadMoreButton = Array.from(olderBucket.querySelectorAll('button'))
    .find((button) => button.textContent === '加载更多');
  assert.ok(loadMoreButton);
  await mounted.click(loadMoreButton);
  assert.equal(rowsInBucket('older').length, 18);

  // Bucket headers use the light section style, not project-folder headers.
  const runningHeader = container.querySelector('[data-recent-bucket="running"]');
  assert.ok(runningHeader);
  assert.match(runningHeader.textContent, /运行中/);
});

test('ProjectTree scrolls a selected row into view only when it is outside the viewport', async (t) => {
  const { dom, scrollCalls } = installDom();
  const { harness, tempDir } = await importProjectTreeHarness();
  const container = document.querySelector('#root');
  assert.ok(container);

  let mounted;
  t.after(async () => {
    await mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const sessions = Array.from({ length: 20 }, (_, index) => historySession({
    id: `session-${index}`,
    timestamp: BASE_TIMESTAMP - index * 1_000,
  }));

  mounted = await harness.mountProjectTree(container, {
    historySessions: sessions,
    liveEntries: [],
    onSelect: () => {},
  });

  const projectNode = Array.from(container.querySelectorAll('[data-project-motion-key]'))
    .find((element) => element.dataset.projectMotionKey === `project:main:${PROJECT}`);
  assert.ok(projectNode);

  const rowA = rowsWithKey(projectNode, 'claude:session-0')[0];
  const rowB = rowsWithKey(projectNode, 'claude:session-5')[0];
  assert.ok(rowA);
  assert.ok(rowB);

  // Make the container think every row is fully visible.
  const originalGetBoundingClientRect = dom.window.HTMLElement.prototype.getBoundingClientRect;
  dom.window.HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
    if (this === projectNode || this.contains(projectNode)) {
      return { top: 0, bottom: 400, left: 0, right: 300, width: 300, height: 400 };
    }
    return { top: 10, bottom: 30, left: 0, right: 300, width: 300, height: 20 };
  };

  await mounted.click(rowA);
  assert.equal(scrollCalls.length, 0, 'expected no scroll when target is already visible');

  // Now make the container think the selected row is below the viewport.
  dom.window.HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
    if (this === projectNode || this.contains(projectNode)) {
      return { top: 0, bottom: 100, left: 0, right: 300, width: 300, height: 100 };
    }
    return { top: 150, bottom: 170, left: 0, right: 300, width: 300, height: 20 };
  };

  // Click another row to trigger selection change and scroll-into-view.
  await mounted.click(rowB);
  assert.deepEqual(scrollCalls.at(-1), {
    key: 'claude:session-5',
    options: { block: 'nearest' },
  });

  dom.window.HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
});

test('ProjectTree folds worktrees into their repository and gathers other origins into fixed groups', async (t) => {
  const { dom } = installDom();
  const { harness, tempDir } = await importProjectTreeHarness();
  const container = document.querySelector('#root');
  assert.ok(container);

  let mounted;
  t.after(async () => {
    await mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const WORKTREE = '/Users/wzt/G/Github/copilot-worktrees/claude-code-env-manager/genuifx-psychic-dollop';
  const HERMES_RUN = '/Users/wzt/.hermes/demand-inbox/executor-state/worktrees/0f1e2d3c4b5a69788796a5b4c3d2e1f0';
  const sessions = [
    // A scheduled run inside the repository still belongs to the scheduled group.
    { ...historySession({ id: 'nightly-report', timestamp: BASE_TIMESTAMP - 500 }), launchMode: 'cron' },
    historySession({ id: 'repo-main', timestamp: BASE_TIMESTAMP - 1_000 }),
    historySession({ id: 'repo-worktree', timestamp: BASE_TIMESTAMP - 2_000, project: WORKTREE, projectName: 'genuifx-psychic-dollop' }),
    historySession({ id: 'hermes-run', timestamp: BASE_TIMESTAMP - 3_000, project: HERMES_RUN, projectName: '0f1e2d3c4b5a69788796a5b4c3d2e1f0' }),
    historySession({ id: 'home-chat', timestamp: BASE_TIMESTAMP - 4_000, project: '/Users/wzt', projectName: 'wzt' }),
  ];

  mounted = await harness.mountProjectTree(container, {
    historySessions: sessions,
    liveEntries: [],
    onSelect: () => {},
  });

  const headerKeys = () => Array.from(container.querySelectorAll('[data-project-motion-key]'))
    .map((element) => element.dataset.projectMotionKey)
    .filter((key) => key.startsWith('project:'));
  const rowKeysIn = (selector) => Array.from(container.querySelectorAll(`${selector} [data-workspace-session-key]`))
    .map((element) => element.dataset.workspaceSessionKey);
  const nodeSelector = (motionKey) => `[data-project-motion-key="${motionKey}"]`;
  const groupToggle = (groupId) => container.querySelector(
    `${nodeSelector(`project:group:ccem-group:${groupId}`)} button[aria-expanded]`,
  );

  const backgroundToggle = () => container.querySelector('[data-sidebar-background-toggle="true"]');

  // Project and direct no-project group show at top level, while automated
  // groups collapse behind the single "后台与临时" disclosure row.
  assert.deepEqual(headerKeys(), [
    `project:main:${PROJECT}`,
    'project:group:ccem-group:chat',
  ]);
  const groupsBlock = container.querySelector('[data-sidebar-groups]');
  assert.ok(groupsBlock);
  assert.equal(groupsBlock.querySelectorAll('[data-project-motion-key^="project:main:"]').length, 0);
  assert.ok(backgroundToggle(), 'expected background disclosure toggle');
  assert.equal(backgroundToggle().getAttribute('aria-expanded'), 'false');
  assert.match(backgroundToggle().textContent, /后台与临时\s*2/);
  assert.match(groupToggle('chat').textContent, /无项目会话\s*1/);

  // The worktree run sits under its repository and names the worktree; the
  // scheduled run does not, even though it used the same directory.
  assert.deepEqual(rowKeysIn(nodeSelector(`project:main:${PROJECT}`)), ['claude:repo-main', 'claude:repo-worktree']);
  assert.match(
    container.querySelector('[data-workspace-session-key="claude:repo-worktree"]').textContent,
    /genuifx-psychic-dollop/,
  );
  assert.doesNotMatch(
    container.querySelector('[data-workspace-session-key="claude:repo-main"]').textContent,
    /genuifx-psychic-dollop/,
  );

  // Expanding "后台与临时" reveals automated and temporary groups, which start collapsed.
  await mounted.click(backgroundToggle());
  assert.equal(backgroundToggle().getAttribute('aria-expanded'), 'true');
  assert.deepEqual(headerKeys(), [
    `project:main:${PROJECT}`,
    'project:group:ccem-group:chat',
    'project:group:ccem-group:agent',
    'project:group:ccem-group:scheduled',
  ]);
  const scheduledToggle = groupToggle('scheduled');
  assert.equal(scheduledToggle.getAttribute('aria-expanded'), 'false');
  assert.match(scheduledToggle.textContent, /定时任务\s*1/);
  assert.match(groupToggle('agent').textContent, /Agent 任务\s*1/);
  await mounted.click(scheduledToggle);
  assert.equal(groupToggle('scheduled').getAttribute('aria-expanded'), 'true');
  assert.deepEqual(rowKeysIn(nodeSelector('project:group:ccem-group:scheduled')), ['claude:nightly-report']);

  // Recent mode keeps hand-run sessions on the timeline and moves finished
  // automated runs into the groups below it.
  await mounted.click(container.querySelector('button[aria-label="按时间排序"]'));
  assert.deepEqual(rowKeysIn('[data-recent-bucket]'), [
    'claude:repo-main',
    'claude:repo-worktree',
    'claude:home-chat',
  ]);
  assert.deepEqual(headerKeys(), [
    'project:group:ccem-group:agent',
    'project:group:ccem-group:scheduled',
  ]);
  assert.match(
    container.querySelector('[data-recent-bucket] [data-workspace-session-key="claude:repo-worktree"]').textContent,
    /claude-code-env-manager · genuifx-psychic-dollop/,
  );
  assert.match(
    container.querySelector('[data-recent-bucket] [data-workspace-session-key="claude:home-chat"]').textContent,
    /无项目会话/,
  );
});

test('ProjectTree archives a row from its hover button and a project batch from the header menu', async (t) => {
  const { dom } = installDom();
  const { harness, tempDir } = await importProjectTreeHarness();
  const container = document.querySelector('#root');
  assert.ok(container);

  let mounted;
  t.after(async () => {
    await mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const now = Date.now();
  const RUNNING_PROVIDER_ID = 'running-provider';
  const sessions = [
    historySession({ id: 'stale-a', timestamp: now - 9 * 86_400_000 }),
    historySession({ id: 'stale-b', timestamp: now - 20 * 86_400_000 }),
    { ...historySession({ id: 'fresh-done', timestamp: now - 60_000 }), taskStage: 'done' },
    historySession({ id: RUNNING_PROVIDER_ID, timestamp: now - 30 * 86_400_000 }),
  ];
  const archiveCalls = [];
  mounted = await harness.mountProjectTree(container, {
    historySessions: sessions,
    liveEntries: [liveEntry({
      runtimeId: 'native-running',
      providerSessionId: RUNNING_PROVIDER_ID,
      updatedAt: new Date(now).toISOString(),
      title: 'running',
    })],
    onSelect: () => {},
    onArchiveSessions: async (targets) => {
      archiveCalls.push(targets.map((session) => session.id));
    },
  });

  const row = (id) => container.querySelector(`[data-workspace-session-key="claude:${id}"]`);
  const archiveButton = (id) => row(id)?.querySelector('[data-testid="workspace-session-archive"]');

  // Running sessions offer no archive action; idle ones do.
  assert.ok(row(RUNNING_PROVIDER_ID), 'running row is rendered');
  assert.ok(archiveButton(RUNNING_PROVIDER_ID) === null);
  assert.ok(archiveButton('stale-a'));

  // The hover button archives that row only, without selecting it.
  await mounted.click(archiveButton('stale-a'));
  assert.deepEqual(archiveCalls, [['stale-a']]);
  assert.ok(row('stale-a').getAttribute('aria-selected') === null);

  // Right-click the project header and use the stale batch action.
  const header = container.querySelector(`[data-project-motion-key="project:main:${PROJECT}"] button[aria-expanded]`);
  assert.ok(header, 'project header is rendered');
  await mounted.dispatch(
    header,
    new window.MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 }),
  );
  const menuItems = Array.from(document.querySelectorAll('[role="menuitem"]'));
  const staleItem = menuItems.find((item) => item.textContent.includes('归档 7 天前的会话'));
  const doneItem = menuItems.find((item) => item.textContent.includes('归档已完成的会话'));
  assert.ok(staleItem && doneItem, `menu items: ${menuItems.map((item) => item.textContent).join(' | ')}`);
  // The running session is old but protected, so only the idle stale rows count.
  assert.match(staleItem.textContent, /（2）/);
  assert.match(doneItem.textContent, /（1）/);

  await mounted.click(staleItem);
  assert.deepEqual(archiveCalls.at(-1).slice().sort(), ['stale-a', 'stale-b']);
});

test('ProjectTree archives several projects at once from a multi-selection', async (t) => {
  const { dom } = installDom();
  const { harness, tempDir } = await importProjectTreeHarness();
  const container = document.querySelector('#root');
  let mounted;
  t.after(async () => {
    await mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const now = Date.now();
  const names = ['a', 'b', 'c', 'd'];
  const archiveCalls = [];
  mounted = await harness.mountProjectTree(container, {
    historySessions: names.map((name, index) => historySession({
      id: `s-${name}`, timestamp: now - index * 1000, project: `/work/${name}`, projectName: name,
    })),
    liveEntries: [],
    onSelect: () => {},
    onArchiveSessions: async (targets) => {
      archiveCalls.push(targets.map((session) => session.id).sort());
    },
  });

  const header = (name) => container.querySelector(
    `[data-project-motion-key="project:main:/work/${name}"] [data-project-toggle]`,
  );
  const press = (name, init = {}) => mounted.dispatch(
    header(name), new window.MouseEvent('click', { bubbles: true, cancelable: true, ...init }),
  );
  const openMenu = async (element) => {
    await mounted.dispatch(element, new window.MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 }));
    return (label) => Array.from(document.querySelectorAll('[role="menuitem"]'))
      .find((item) => item.textContent.includes(label));
  };
  const bar = () => container.querySelector('[data-testid="project-selection-bar"]');
  const escape = () => mounted.dispatch(
    document.body, new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  );

  // A fresh one-session project can be archived outright.
  let item = await openMenu(header('d'));
  assert.match(item('归档全部会话').textContent, /（1）/);
  assert.ok(item('归档 7 天前的会话') === undefined);
  await mounted.click(item('归档全部会话'));
  assert.deepEqual(archiveCalls.at(-1), ['s-d']);

  // Cmd+click starts selecting without expanding; plain clicks then toggle.
  const expandedBefore = header('a').getAttribute('aria-expanded');
  await press('a', { metaKey: true });
  assert.equal(header('a').getAttribute('aria-pressed'), 'true');
  assert.equal(header('a').getAttribute('aria-expanded'), expandedBefore);
  await press('b');
  assert.match(bar().textContent, /已选 2 个项目/);
  await press('b');
  assert.match(bar().textContent, /已选 1 个项目/);

  // Escape leaves selection mode and restores the normal click.
  await escape();
  assert.ok(bar() === null);
  await press('a');
  assert.notEqual(header('a').getAttribute('aria-expanded'), expandedBefore);

  // Shift+click takes the range; the menu on a selected project covers it all.
  await press('a', { metaKey: true });
  await press('c', { shiftKey: true });
  assert.match(bar().textContent, /已选 3 个项目/);
  item = await openMenu(header('b'));
  await mounted.click(item('归档全部会话'));
  assert.deepEqual(archiveCalls.at(-1), ['s-a', 's-b', 's-c']);
  assert.ok(bar() === null);

  // The menu entry is the discoverable way in; the bar archives the same set.
  item = await openMenu(header('b'));
  await mounted.click(item('选择多个项目'));
  await press('c');
  await mounted.click(bar().querySelector('button'));
  assert.deepEqual(archiveCalls.at(-1), ['s-b', 's-c']);

  // A time bucket archives everything it holds.
  await mounted.click(container.querySelector('[aria-label="按时间排序"]'));
  item = await openMenu(container.querySelector('[data-recent-bucket] button[aria-expanded]'));
  await mounted.click(item('归档全部会话'));
  assert.ok(archiveCalls.at(-1).length > 0);
});

test('ProjectTree expands only the focused workspace project by default when focusedProjectPath is supplied', async (t) => {
  const { dom } = installDom();
  const { harness, tempDir } = await importProjectTreeHarness();
  const container = document.querySelector('#root');
  assert.ok(container);

  let mounted;
  t.after(async () => {
    await mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const PROJECT_A = '/Users/wzt/G/Github/alpha-repo';
  const PROJECT_B = '/Users/wzt/G/Github/beta-repo';
  const PROJECT_COLD = '/Users/wzt/G/Github/cold-repo';
  const DAY = 86_400_000;

  const sessions = [
    historySession({ id: 'a-1', project: PROJECT_A, projectName: 'alpha-repo', timestamp: BASE_TIMESTAMP }),
    historySession({ id: 'b-1', project: PROJECT_B, projectName: 'beta-repo', timestamp: BASE_TIMESTAMP - 1_000 }),
    historySession({ id: 'cold-1', project: PROJECT_COLD, projectName: 'cold-repo', timestamp: BASE_TIMESTAMP - 30 * DAY }),
  ];

  mounted = await harness.mountProjectTree(container, {
    historySessions: sessions,
    liveEntries: [],
    focusedProjectPath: PROJECT_B,
    onSelect: () => {},
  });

  const toggleFor = (project) => container.querySelector(
    `[data-project-motion-key="project:main:${project}"] button[aria-expanded]`,
  );

  assert.equal(toggleFor(PROJECT_A).getAttribute('aria-expanded'), 'false');
  assert.equal(toggleFor(PROJECT_B).getAttribute('aria-expanded'), 'true');
  assert.equal(toggleFor(PROJECT_COLD).getAttribute('aria-expanded'), 'false');
  assert.match(toggleFor(PROJECT_COLD).textContent, /cold-repo\s*1/);
});

test('ProjectTree auto-collapses the older recent bucket when recent buckets already have 6+ sessions and expands it on click', async (t) => {
  const { dom } = installDom();
  const { harness, tempDir } = await importProjectTreeHarness();
  const container = document.querySelector('#root');
  assert.ok(container);

  let mounted;
  t.after(async () => {
    await mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const now = Date.now();
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const today = startOfToday.getTime();
  const DAY = 86_400_000;

  const sessions = [
    ...Array.from({ length: 6 }, (_, index) => historySession({
      id: `recent-${index}`,
      timestamp: today + 60_000 + index * 1_000,
    })),
    historySession({ id: 'older-a', timestamp: today - 10 * DAY }),
    historySession({ id: 'older-b', timestamp: today - 12 * DAY }),
  ];

  mounted = await harness.mountProjectTree(container, {
    historySessions: sessions,
    liveEntries: [],
    onSelect: () => {},
  });

  await mounted.click(container.querySelector('button[aria-label="按时间排序"]'));

  const olderBucket = container.querySelector('[data-recent-bucket="older"]');
  const olderToggle = olderBucket?.querySelector('button[aria-expanded]');
  assert.ok(olderToggle);
  assert.equal(olderToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(olderBucket.querySelectorAll('[data-workspace-session-key]').length, 0);

  await mounted.click(olderToggle);
  assert.equal(olderToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(olderBucket.querySelectorAll('[data-workspace-session-key]').length, 2);
});
