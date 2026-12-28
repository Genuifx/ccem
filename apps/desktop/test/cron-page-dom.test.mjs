import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build, stop as stopEsbuild } from 'esbuild';
import { JSDOM } from 'jsdom';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
let harness, temp, dom, root, calls, api, tasks, runs;

const task = (id, name, cronExpression, extra = {}) => ({
  id, name, cronExpression, prompt: 'Review it', workingDir: '/tmp/project', envName: null, executionProfile: 'standard',
  maxBudgetUsd: null, allowedTools: [], disallowedTools: [], requiredSkills: [], enabled: true, timeoutSecs: 90, templateId: null, ...extra,
});
const wait = (ms = 0) => harness.act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const buttons = (scope = document) => [...scope.querySelectorAll('button')];
const button = (text, scope) => {
  const found = buttons(scope).find((item) => item.textContent.trim() === text);
  assert.ok(found, `Missing button ${text}`);
  return found;
};
// The second pass lets effects started by the first one (dialogs, IPC) finish.
const settle = async (action) => { await harness.act(async () => { action(); await new Promise((resolve) => setTimeout(resolve, 10)); }); await wait(20); };
const click = (element) => settle(() => element.click());
const row = (id) => document.querySelector(`[data-cron-task-id="${id}"]`);
const dialog = () => document.querySelector('[role=dialog]');
const pressed = () => [...document.querySelectorAll('[data-cron-editor] [aria-pressed=true]')].map((item) => item.textContent);
const pickers = () => [...document.querySelectorAll('[data-cron-editor] [role=combobox]')].map((item) => item.textContent);
const last = (command) => calls.filter(([name]) => name === command).at(-1)?.[1];
const type = async (selector, value) => {
  const input = document.querySelector(selector);
  const prototype = input.tagName === 'TEXTAREA' ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
  await harness.act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(input, value);
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
};
const escape = () => settle(() => document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
const mount = async () => {
  const container = document.createElement('main');
  document.body.append(container);
  root = harness.mount(container);
  // Tasks, then schedules, then runs: each act() only flushes one link of the chain.
  for (let pass = 0; pass < 4; pass += 1) await wait(5);
};

test.before(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-cron-page-'));
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  for (const key of ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'HTMLSelectElement', 'NodeFilter', 'Element', 'Node', 'DocumentFragment', 'MutationObserver', 'Event', 'MouseEvent', 'CustomEvent', 'KeyboardEvent']) {
    Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
  globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  globalThis.requestAnimationFrame = (callback) => setTimeout(callback, 0);
  globalThis.cancelAnimationFrame = clearTimeout;
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  globalThis.CSS = { escape: String, supports: () => false };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // Node's MessageChannel would keep React's scheduler alive after unmount.
  globalThis.MessageChannel = class {
    constructor() {
      this.port1 = { onmessage: null };
      this.port2 = { postMessage: (data) => queueMicrotask(() => this.port1.onmessage?.({ data })) };
    }
  };
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const outfile = path.join(temp, 'harness.cjs');
  await build({
    stdin: {
      contents: `import React, { act } from 'react'; import { createRoot } from 'react-dom/client';
        import { CronTasks } from '@/pages/CronTasks'; import { LocaleProvider } from '@/locales';
        export { act }; export * from '@/components/cron/cronSchedule'; export * from '@/components/cron/cronTrack'; export { useAppStore } from '@/store';
        export function mount(container) { const root = createRoot(container); act(() => root.render(<LocaleProvider><CronTasks /></LocaleProvider>)); return root; }`,
      loader: 'tsx', resolveDir: desktop,
    },
    outfile, bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', logLevel: 'silent',
    loader: { '.svg': 'dataurl', '.png': 'dataurl', '.css': 'empty' },
    plugins: [{ name: 'cron page boundary', setup(builder) {
      const stubs = {
        '@tauri-apps/api/core': 'export const invoke = (name, args) => globalThis.__cronInvoke(name, args); export class Channel {}',
        '@tauri-apps/api/event': 'export const listen = async (name, handler) => { (globalThis.__cronListeners[name] ??= new Set()).add(handler); return () => globalThis.__cronListeners[name].delete(handler); }; export const emit = async () => {};',
        '@/lib/gsapMotion': 'export const ccemMotion = {}; export const clearMotionProps = () => {}; export const getMotionTargets = () => []; export const gsap = {}; export const shouldReduceMotion = () => true; export const useGSAP = () => {};',
        '@/components/layout': 'export const PageActionsSlot = ({ children }) => children;',
        '@/components/chat-app/hermes/HermesPlatformIcon': 'export const HermesBotAvatar = () => null;',
      };
      builder.onResolve({ filter: /.*/ }, (args) => (stubs[args.path] ? { path: args.path, namespace: 'stub' } : undefined));
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: stubs[args.path], loader: 'js' }));
      builder.onResolve({ filter: /^@\// }, async (args) => {
        const base = path.join(desktop, 'src', args.path.slice(2));
        for (const suffix of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
          try { if ((await fs.stat(base + suffix)).isFile()) return { path: base + suffix }; } catch { /* try the next suffix */ }
        }
        return { errors: [{ text: `Missing source ${args.path}` }] };
      });
    } }],
  });
  harness = require(outfile);
});

test.beforeEach(() => {
  localStorage.clear();
  calls = [];
  tasks = [task('daily', 'Daily', '0 7 * * *'), task('weekly', 'Weekly', '30 18 * * 1-5'), task('yearly', 'Yearly', '0 9 1 1 *')];
  runs = {};
  globalThis.__cronListeners = {};
  const soon = () => new Date(Date.now() + 3_600_000).toISOString();
  api = {
    list_cron_tasks: () => structuredClone(tasks),
    get_cron_task_runs: ({ taskId }) => structuredClone(runs[taskId] ?? []),
    get_cron_next_runs: () => [soon()],
    list_cron_templates: () => [{ id: 'test-runner', name: 'Test Runner', description: 'Runs tests', cronExpression: '0 */4 * * *', prompt: 'Run tests', icon: '' }],
    get_platform_capabilities: () => ({ tmuxSupported: false, tmuxInstalled: false }),
    get_wecom_task_binding_options: () => [],
    hermes_notification_targets: () => [],
    update_cron_task: (args) => args,
    add_cron_task: (args) => args,
  };
  globalThis.__cronInvoke = async (name, args) => { calls.push([name, args]); return api[name]?.(args ?? {}) ?? null; };
  harness.useAppStore.setState({ cronTasks: [], cronRuns: {}, environments: [] });
});
test.afterEach(async () => { await harness.act(async () => root?.unmount()); root = null; document.body.innerHTML = ''; });
test.after(async () => { dom.window.close(); stopEsbuild(); await fs.rm(temp, { recursive: true, force: true }); });

test('schedules survive a parse and format round trip', () => {
  const { parseCronSchedule, formatCronSchedule } = harness;
  for (const expression of ['* * * * *', '*/15 * * * *', '5 * * * *', '0 */4 * * *', '0 9 * * *', '5 11 * * 1-5', '0 9 * * 0,3,6', '0 9 * * 0-6', '30 8 31 * *']) {
    assert.equal(formatCronSchedule(parseCronSchedule(expression)), expression);
  }
  for (const expression of ['0 9 1 1 *', '0 9 1 * 1', '0 9,18 * * *', '0 9 * * 7', '0 24 * * *', '60 * * * *', '0 9 * *', '*/0 * * * *', '0 9 * * 5-1']) {
    assert.ok(parseCronSchedule(expression) === null, expression);
  }
});

test('earlier runs leave a trace under the same time of day', () => {
  const now = new Date(2026, 5, 10, 14, 0).getTime();
  const at = (day, hour) => new Date(2026, 5, day, hour, 0).toISOString();
  const run = (id, startedAt, status = 'success') => ({ id, taskId: 'daily', startedAt, finishedAt: startedAt, durationMs: 0, status });
  const { marks, echoes } = harness.buildTrack([task('daily', 'Daily', '0 7 * * *')], {
    daily: [run('old', at(3, 7)), run('two', at(8, 7), 'failed'), run('late', at(9, 20)), run('today', at(10, 7))],
  }, { daily: [at(10, 20)] }, now);
  const near = (value, expected) => assert.ok(Math.abs(value - expected) < 0.01, `${value} is not ${expected}`);
  assert.deepEqual(marks.map((mark) => mark.run?.id ?? 'next'), ['today', 'next']);
  assert.deepEqual(echoes.map((mark) => [mark.run.id, mark.daysAgo]), [['two', 2], ['late', 1]]);
  near(echoes[0].left, marks[0].left);
  near(echoes[1].left, marks[1].left);
});

test('timeline names never overlap each other or another stem', () => {
  const now = Date.now();
  const hours = [6, 7, 9, 10.25, 10.5, 11.1];
  const marks = hours.map((hour, index) => ({ key: `${index}`, task: task(`t${index}`, `每日发布检查 ${index}`, '0 7 * * *'), start: now + hour, left: (hour / 24) * 100 + 50, width: 0, daysAgo: 0 }));
  for (const width of [560, 760, 1100, 1500]) {
    const labels = harness.placeLabels(marks, width).map((label) => {
      const stem = (label.mark.left / 100) * width;
      return { ...label, stem, from: label.flipped ? stem - label.width : stem, to: label.flipped ? stem : stem + label.width };
    });
    assert.ok(labels.length >= 4, `${labels.length} names at ${width}`);
    for (const a of labels) for (const b of labels) {
      if (a === b) continue;
      assert.ok(a.lane !== b.lane || a.to <= b.from || b.to <= a.from, `names overlap at ${width}`);
      assert.ok(b.lane < a.lane || b.stem <= a.from || b.stem >= a.to, `a stem crosses a name at ${width}`);
    }
  }
});

test('editing one task after another always shows the schedule of the task being edited', async () => {
  await mount();
  await click(button('编辑', row('daily')));
  assert.deepEqual([pressed(), pickers()], [['每天'], ['07', '00']]);
  await escape();
  assert.ok(!dialog(), 'an untouched form closes straight away');
  await click(button('编辑', row('weekly')));
  assert.deepEqual([pressed(), pickers()], [['每周', '一', '二', '三', '四', '五'], ['18', '30']]);
});

for (const [language, edit, every, minuteLabel, expected] of [
  ['en', 'Edit', 1, 'Minute', ['Every', 'hour at minute']],
  ['en', 'Edit', 4, 'Minute', ['Every', 'hours at minute']],
  ['zh', '编辑', 4, '分', ['每', '小时，在第', '分']],
]) {
  test(`hourly editor names the minute picker and renders the time once (${language}, ${every}h)`, async () => {
    api.get_settings = () => ({ language });
    tasks = [task('hourly', 'Hourly', every === 1 ? '15 * * * *' : '15 */4 * * *')];
    await mount();
    await click(button(edit, row('hourly')));
    const [, minute] = document.querySelectorAll('[data-cron-editor] [role=combobox]');
    assert.equal(minute.getAttribute('aria-label'), minuteLabel);
    assert.deepEqual(pickers(), [String(every), '15']);
    // Radix also renders a hidden native select with every possible option.
    const labels = [...minute.parentElement.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE);
    assert.deepEqual(labels.map((node) => node.textContent.trim()).filter(Boolean), expected);
  });
}

test('saving an unrelated edit keeps a schedule and timeout the form cannot simplify', async () => {
  await mount();
  await click(button('编辑', row('yearly')));
  assert.equal(document.querySelector('[data-cron-editor] input').value, '0 9 1 1 *');
  await type('#cron-name', 'Renamed');
  await click(button('保存'));
  const saved = last('update_cron_task');
  assert.deepEqual([saved.name, saved.cronExpression, saved.timeoutSecs], ['Renamed', '0 9 1 1 *', 90]);
  assert.ok(!dialog());
});

test('closing an edited form asks before discarding it', async () => {
  await mount();
  await click(button('编辑', row('daily')));
  await type('#cron-prompt', 'Changed');
  await escape();
  assert.match(dialog().textContent, /放弃未保存的修改/);
  await click(button('继续编辑'));
  assert.equal(document.querySelector('#cron-prompt').value, 'Changed');
  await escape();
  await click(button('放弃'));
  assert.ok(!dialog());
  assert.ok(!calls.some(([name]) => name === 'update_cron_task'));
});

test('an incomplete task names what is missing, and a failed save keeps the form', async () => {
  await mount();
  await click(button('添加任务'));
  await click(button('保存'));
  assert.deepEqual([...document.querySelectorAll('[role=alert]')].map((item) => item.textContent), ['请填写任务名称', '请填写 Prompt', '请选择工作目录']);
  assert.ok(!calls.some(([name]) => name === 'add_cron_task'));
  api.add_cron_task = () => { throw 'minute field: invalid value'; };
  await type('#cron-name', 'New');
  await type('#cron-prompt', 'Do it');
  await type('#cron-dir', '/tmp');
  await click(button('保存'));
  assert.match(dialog().textContent, /minute field: invalid value/);
  assert.equal(document.querySelector('#cron-name').value, 'New');
});

test('a template fills the form without creating an enabled task', async () => {
  tasks = [];
  await mount();
  await click(buttons().find((item) => item.textContent.includes('Test Runner')));
  assert.equal(document.querySelector('#cron-name').value, 'Test Runner');
  assert.ok(!calls.some(([name]) => name === 'add_cron_task'));
});

test('a task event refreshes rows in place instead of replacing the page with a skeleton', async () => {
  await mount();
  const before = row('daily');
  let release;
  api.list_cron_tasks = () => new Promise((resolve) => { release = () => resolve(structuredClone(tasks)); });
  const run = { id: 'r1', taskId: 'daily', startedAt: new Date().toISOString(), finishedAt: null, durationMs: null, status: 'running', stdout: '', stderr: '' };
  runs.daily = [run];
  await harness.act(async () => globalThis.__cronListeners['cron-task-started'].forEach((handler) => handler({ payload: run })));
  assert.ok(row('daily') === before, 'rows stay mounted while the list reloads');
  release();
  for (let pass = 0; pass < 4; pass += 1) await wait(5);
  assert.ok(row('daily') === before);
  assert.match(before.textContent, /运行中/);
  assert.ok(before.querySelector('button[aria-label^="立即执行"]').disabled, 'a running task cannot be started twice');
});

test('switching a task on or off moves it without reloading the page', async () => {
  api.toggle_cron_task = ({ id }) => { const found = tasks.find((item) => item.id === id); found.enabled = !found.enabled; };
  await mount();
  assert.notEqual(row('daily').closest('section').getAttribute('aria-label'), '已暂停');
  await click(row('daily').querySelector('[role=switch]'));
  assert.equal(row('daily').closest('section').getAttribute('aria-label'), '已暂停');
  api.toggle_cron_task = () => { throw 'read-only'; };
  await click(row('daily').querySelector('[role=switch]'));
  assert.equal(row('daily').querySelector('[role=switch]').getAttribute('aria-checked'), 'false');
});

test('a failed load offers a retry instead of claiming there are no tasks', async () => {
  const load = api.list_cron_tasks;
  api.list_cron_tasks = () => { throw 'unreadable'; };
  await mount();
  assert.match(document.body.textContent, /读取定时任务失败/);
  assert.doesNotMatch(document.body.textContent, /暂无定时任务/);
  api.list_cron_tasks = load;
  await click(button('重试'));
  assert.ok(row('daily'));
});
