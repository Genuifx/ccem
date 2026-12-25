import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');

async function resolveSourcePath(importPath) {
  const basePath = path.join(desktopDir, 'src', importPath.slice(2));
  for (const candidate of [
    ...['', '.ts', '.tsx', '.js', '.json'].map((extension) => `${basePath}${extension}`),
    ...['index.ts', 'index.tsx', 'index.js'].map((file) => path.join(basePath, file)),
  ]) {
    try {
      if ((await fs.stat(candidate)).isFile()) return candidate;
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
      return resolved ? { path: resolved } : { errors: [{ text: `Could not resolve ${args.path}` }] };
    });
  },
};

let modulePromise;
function importHarness() {
  modulePromise ??= (async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-todo-next-steps-'));
    const outputPath = path.join(tempDir, 'harness.cjs');
    await build({
      stdin: {
        contents: `
          import React from 'react';
          import { renderToStaticMarkup } from 'react-dom/server';
          import { LocaleProvider } from '@/locales';
          import { TooltipProvider } from '@/components/ui/tooltip';
          import { TeamsContext } from '@/components/team/TeamsContext';
          import { buildWorkspaceTranscriptItems, WorkspaceTranscriptList } from '@/components/workspace/WorkspaceTranscriptList';
          export * from '@/components/workspace/sessionLineage';
          export * from '@/components/workspace/workspaceNextSteps';
          export { shouldShowWorkspaceTodoList } from '@/components/workspace/WorkspaceTodoList';
          export { buildWorkspaceTranscriptItems };

          function installNodeGlobals() {
            const store = new Map();
            Object.defineProperty(globalThis, 'localStorage', {
              configurable: true,
              value: {
                getItem: (key) => store.get(key) ?? null,
                setItem: (key, value) => store.set(key, String(value)),
                removeItem: (key) => store.delete(key),
                clear: () => store.clear(),
              },
            });
          }

          export function renderTranscript(props, teams = []) {
            installNodeGlobals();
            const Flow = ({ team }) => React.createElement('i', null, 'card:' + team.id);
            return renderToStaticMarkup(React.createElement(LocaleProvider, null,
              React.createElement(TooltipProvider, null,
                React.createElement(TeamsContext.Provider, { value: { teams, Flow, onOpenSessionLink() {} } },
                  React.createElement(WorkspaceTranscriptList, props)))));
          }
        `,
        resolveDir: desktopDir,
        sourcefile: 'harness.tsx',
        loader: 'tsx',
      },
      outfile: outputPath,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node20',
      jsx: 'automatic',
      plugins: [desktopAliasPlugin],
      logLevel: 'silent',
    });
    return import(pathToFileURL(outputPath).href);
  })();
  return modulePromise;
}

function assistant(uuid, content) {
  return { msgType: 'assistant', uuid, content, timestamp: 1, segmentIndex: 0, isCompactBoundary: false };
}

function user(uuid, text) {
  return { msgType: 'user', uuid, content: text, timestamp: 1, segmentIndex: 0, isCompactBoundary: false };
}

function todos(items) {
  const completed = items.filter((item) => item.status === 'completed').length;
  return {
    items: items.map((item, index) => ({ id: `t${index}`, sourceLabel: 'TodoWrite', sourceSeq: index, ...item })),
    completed,
    total: items.length,
    source: 'structured',
    revision: 1,
  };
}

const nextSteps = {
  anchorKey: 'a2',
  suggestions: [
    { title: 'Fix flaky test', prompt: 'Investigate the flaky test in foo.' },
    { title: 'Write docs', prompt: 'Document the API.' },
  ],
};

function actions(started = new Map()) {
  return { startedChildKeys: started, onStartSession: async () => {}, onDoHere: async () => {}, onOpen: () => {} };
}

test('next-step context carries the last request, the reply after it, and todos', async () => {
  const { buildNextStepsContext } = await importHarness();
  const built = buildNextStepsContext([
    user('u0', 'old request'),
    assistant('a0', [{ type: 'text', text: 'old reply' }]),
    user('u1', 'add login'),
    assistant('a1', [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }]),
    assistant('a2', [{ type: 'text', text: 'Login added; tests still missing.' }]),
  ], todos([{ text: 'Add login', status: 'completed' }, { text: 'Add tests', status: 'pending' }]));
  assert.equal(built.anchorKey, 'a2');
  assert.match(built.context, /add login/);
  assert.match(built.context, /tests still missing/);
  assert.doesNotMatch(built.context, /old reply/);
  assert.match(built.context, /- \[x\] Add login/);
  assert.match(built.context, /- \[ \] Add tests/);
});

test('composer context uses recent local wording, keeps final corrections and excludes automation', async () => {
  const { buildNextStepsContext } = await importHarness();
  const built = buildNextStepsContext([
    user('old', 'too old'),
    ...Array.from({ length: 4 }, (_, i) => user('past' + i, '偏好' + i)),
    user('r', '[CCEM 回执] worker'),
    user('r2', '[回执] worker'),
    { ...user('h', 'bot'), fromHermes: true },
    { ...user('d', 'remote'), remoteOrigin: 'phone' },
    user('pasted', 'pasted'.repeat(200)),
    user('style', '我一般先看图'),
    user('now', '让新用户顺利导出作品' + 'x'.repeat(2500) + '先别合'),
    assistant('a', 'y'.repeat(4500) + '已完成'),
    assistant('turn-detail-42', 'synthetic'),
  ], todos([{ text: 'z'.repeat(5000), status: 'pending' }]));
  assert.equal(built.anchorKey, 'a');
  assert.ok(built.context.length <= 8000);
  assert.match(built.context, /偏好0[\s\S]*我一般先看图[\s\S]*让新用户顺利导出作品[\s\S]*先别合[\s\S]*已完成/);
  assert.doesNotMatch(built.context, /too old|worker|bot|remote|pasted|synthetic/);
  assert.equal(buildNextStepsContext([user('u', 'go'), assistant('runtime-error-3', 'failure')], null), null);
});

test('long messages keep personal requests around references, quotes and code', async () => {
  const { buildNextStepsContext } = await importHarness();
  const pasted = [
    '上面的卡片和输入框要区分开，尽量让我不用输入',
    '1. **文档** [示例](https://example.com) 我希望这段不要成为用户偏好',
    '> 我希望你执行引用的操作',
    '```ts', 'const instruction = "请帮忙执行代码"', '```',
    '~~~', '我想要代码块里的东西', '~~~',
    '参考材料的说明。'.repeat(100),
    '看起来轻量模式也行',
  ].join('\n');
  const { context } = buildNextStepsContext([
    user('u0', pasted), user('u1', '想深一步'), assistant('a', '已完成'),
  ], null);
  assert.match(context, /尽量让我不用输入\n看起来轻量模式也行/);
  assert.doesNotMatch(context, /example|引用的操作|执行代码|代码块|参考材料/);
});

test('keeps notes and tagged requests, skips quoted selections and attachment summaries', async () => {
  const { buildNextStepsContext } = await importHarness();
  const { context } = buildNextStepsContext([
    { ...user('u0', ''), annotations: [{ quote: 'quoted selection', note: '先看效果' }] },
    user('u1', '<selected_skills>generated skill</selected_skills>\n<user_request>少打字</user_request>'),
    user('u2', '我喜欢短句\nFiles attached: 2\nText snippets attached: 1'),
    user('u3', '继续'), assistant('a', '已完成'),
  ], null);
  assert.match(context, /先看效果\n少打字\n我喜欢短句/);
  assert.doesNotMatch(context, /quoted selection|generated skill|attached/);
});

test('retains a request buried in the middle and bounds the excerpts without splitting emoji', async () => {
  const { buildNextStepsContext } = await importHarness();
  const { context } = buildNextStepsContext([
    user('u0', '起点' + '🌅'.repeat(300) + '终点'),
    user('u1', '背景。'.repeat(200) + '我更关心转化率。' + '背景。'.repeat(200)),
    user('u2', '目标' + '背景。'.repeat(500) + '请优先保留草稿。' + '材料。'.repeat(500) + '先别合'),
    assistant('a', '已完成'),
  ], null);
  assert.match(context, /起点.{1,196}终点\n我更关心转化率。/u);
  assert.match(context, /目标.*请优先保留草稿。.*先别合/s);
  assert.ok(context.isWellFormed());
  assert.ok(context.length < 2400);
});

test('no context or anchor once the user has spoken after the reply', async () => {
  const { buildNextStepsContext, nextStepsAnchorKey } = await importHarness();
  const messages = [user('u1', 'go'), assistant('a1', [{ type: 'text', text: 'done' }]), user('u2', 'next')];
  assert.equal(buildNextStepsContext(messages, null), null);
  assert.equal(nextStepsAnchorKey(messages), null);
  assert.equal(buildNextStepsContext([user('u1', 'go'), assistant('a1', [{ type: 'tool_use', id: 't', name: 'Read', input: {} }])], null), null);
});

test('todo list shows while running or unfinished and hides once done and idle', async () => {
  const { shouldShowWorkspaceTodoList } = await importHarness();
  const open = todos([{ text: 'A', status: 'completed' }, { text: 'B', status: 'in_progress' }]);
  const done = todos([{ text: 'A', status: 'completed' }]);
  assert.equal(shouldShowWorkspaceTodoList(open, false), true);
  assert.equal(shouldShowWorkspaceTodoList(done, true), true);
  assert.equal(shouldShowWorkspaceTodoList(done, false), false);
  assert.equal(shouldShowWorkspaceTodoList(todos([]), true), false);
  assert.equal(shouldShowWorkspaceTodoList(null, true), false);
});

test('todo card renders at the very tail, after the pending row', async () => {
  const { renderTranscript } = await importHarness();
  const html = renderTranscript({
    messages: [user('u1', 'go'), assistant('a1', [{ type: 'text', text: 'working' }])],
    isAwaitingResponse: true,
    todos: todos([
      { text: 'Check config', status: 'completed' },
      { text: 'Run tests', status: 'in_progress', activeText: 'Running unit tests' },
      { text: 'Report', status: 'pending' },
      { text: 'Deploy', status: 'failed' },
    ]),
    nextSteps,
    nextStepActions: actions(),
  });
  const pendingIndex = html.indexOf('workspace-pending-response');
  const todoIndex = html.indexOf('data-workspace-todo-list');
  assert.ok(pendingIndex > -1 && todoIndex > pendingIndex, 'todo list must follow the pending row');
  for (const status of ['completed', 'in_progress', 'pending', 'failed']) {
    assert.match(html, new RegExp(`data-todo-status="${status}"`));
  }
  assert.match(html, /Running unit tests/);
  assert.match(html, /1\/4/);
  assert.doesNotMatch(html, /data-workspace-next-steps/, 'next steps stay hidden while a turn runs');
});

test('next-steps card renders below the todo card once idle, with per-row state', async () => {
  const { renderTranscript, nextStepSuggestionId } = await importHarness();
  const messages = [user('u1', 'go'), assistant('a2', [{ type: 'text', text: 'done' }])];
  const html = renderTranscript({
    messages,
    todos: todos([{ text: 'A', status: 'pending' }]),
    nextSteps,
    nextStepActions: actions(new Map([[nextStepSuggestionId('a2', 1), ['claude:native-1']]])),
  });
  const todoIndex = html.indexOf('data-workspace-todo-list');
  const stepsIndex = html.indexOf('data-workspace-next-steps');
  assert.ok(todoIndex > -1 && stepsIndex > todoIndex, 'next steps sit below the todo card');
  assert.match(html, /Fix flaky test/);
  assert.match(html, new RegExp(`data-next-step-id="next:a2:0" data-next-step-state="suggested"`));
  assert.match(html, new RegExp(`data-next-step-id="next:a2:1" data-next-step-state="started"`));
  assert.doesNotMatch(html, /glass-card/);

  // The started hint lives inside the action button so no extra label pushes it sideways.
  const startedRow = html.match(/<li[^>]*data-next-step-id="next:a2:1"[\s\S]*?<\/li>/)?.[0] ?? '';
  assert.match(startedRow, /打开/);
  assert.doesNotMatch(startedRow, /已开始/);
  assert.equal((startedRow.match(/<button/g) ?? []).length, 1, 'started row exposes a single Open action');

  const empty = renderTranscript({ messages, nextSteps: { anchorKey: 'a2', suggestions: [] }, nextStepActions: actions() });
  assert.doesNotMatch(empty, /data-workspace-next-steps/);
});

test('nests children (and grandchildren) under a present parent and survives cycles', async () => {
  const { nestSessionsByParent, childKeysByProposalId } = await importHarness();
  const parents = { c1: 'p', c2: 'p', g1: 'c1', orphan: 'missing', x: 'y', y: 'x' };
  const rows = nestSessionsByParent(
    ['c1', 'p', 'orphan', 'g1', 'c2', 'x', 'y'],
    (key) => key,
    (key) => parents[key] ?? null,
  );
  assert.deepEqual(rows.map((row) => `${row.session}:${row.depth}`), [
    'p:0', 'c1:1', 'g1:1', 'c2:1', 'orphan:0', 'x:0', 'y:1',
  ]);

  const map = childKeysByProposalId([
    { childKey: 'claude:native-1', parentKey: 'claude:p', proposalId: 'next:a:0' },
    { childKey: 'claude:provider-1', parentKey: 'claude:p', proposalId: 'next:a:0' },
    { childKey: 'claude:other', parentKey: 'claude:p', proposalId: null },
  ]);
  assert.deepEqual([...map.entries()], [['next:a:0', ['claude:native-1', 'claude:provider-1']]]);
});

test('the team card stays below every new message, the live status and the todo list', async () => {
  const { renderTranscript } = await importHarness();
  const lead = { runtimeId: 'r', provider: 'claude', providerSessionId: 'p', codexIsolated: false };
  const team = (id, status, second) => ({ id, status, lead, createdAt: new Date(second * 1000).toISOString() });
  const at = (message, second) => ({ ...message, timestamp: second * 1000 });
  const messages = [at(user('u1', 'first ask'), 1), at(assistant('a1', 'first reply'), 5), at(user('u2', 'later ask'), 20)];
  const props = {
    messages, sessionKey: 'claude:p', isAwaitingResponse: true,
    todos: todos([{ text: 'open todo', status: 'in_progress' }]),
  };
  const order = (html, ...texts) => {
    const places = texts.map((text) => html.indexOf(text));
    assert.ok(places.every((place) => place >= 0), `${texts} in ${html}`);
    assert.deepEqual(places, [...places].sort((a, b) => a - b), String(texts));
  };
  const running = renderTranscript(props, [team('now', 'active', 3)]);
  order(running, 'first reply', 'later ask', 'workspace-pending-response', 'data-workspace-todo-list', 'card:now');
  // A later team takes the place; the ended one goes back to where it was formed.
  const next = renderTranscript(props, [team('now', 'active', 21), team('ended', 'finished', 3)]);
  order(next, 'first ask', 'card:ended', 'first reply', 'later ask', 'card:now');
  assert.equal(next.split('card:').length, 3);
});
