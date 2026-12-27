import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SNAPSHOT = {
  theme: 'dark',
  english: true,
  leads: [{ id: 'main', name: 'Owl', avatar: 'owl', running: false, asks: [
    { id: 'ask', title: 'Ship it?', body: '', options: ['Yes', 'No'], runtimeId: 'r-ask' },
  ] }],
  sessions: Array.from({ length: 7 }, (_, index) => ({
    id: `s${index}`, title: `Session ${index}`, project: 'ccem', state: 'waiting', need: null, updatedAt: Date.now(),
  })),
  projects: [{ path: 'D:\\code\\ccem', name: 'ccem' }],
};
const BUCKETS = [{ label: '09:00', cost: 1.5, tokens: 1500 }, { label: '10:00', cost: 0, tokens: 0 }];
const USAGE = { cost: 7.05, tokens: 16_700_000, monthCost: 412.3, incomplete: true, hours: BUCKETS, days: BUCKETS };

let tempDir;
let lib;

before(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-tray-panel-'));
  const outfile = path.join(tempDir, 'panel.cjs');
  await build({
    stdin: {
      contents: `
        export { TrayPanel } from '@/pages/TrayPanel';
        export { age, moveSelection, resolveTarget } from '@/lib/trayPanel';
        export { createElement } from 'react';
        export { act } from 'react-dom/test-utils';
        export { createRoot } from 'react-dom/client';`,
      resolveDir: desktopDir,
      loader: 'tsx',
    },
    alias: { '@': path.join(desktopDir, 'src') },
    bundle: true, format: 'cjs', platform: 'node', jsx: 'automatic', outfile, loader: { '.css': 'empty' },
    logLevel: 'silent',
  });
  // React and Radix look for these while loading.
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const { window } = dom;
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  window.Element.prototype.scrollIntoView = () => {};
  // No layout here: a session row is as tall as in the stylesheet, the rest is nothing.
  window.Element.prototype.getBoundingClientRect = function rect() {
    return { height: this.querySelectorAll('.tray-session').length * 42, width: 0, left: 0, top: 0 };
  };
  Object.assign(globalThis, {
    window,
    document: window.document,
    localStorage: window.localStorage,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    getComputedStyle: window.getComputedStyle,
    ResizeObserver: class { observe() {} disconnect() {} unobserve() {} },
    IS_REACT_ACT_ENVIRONMENT: true,
    // Node's own keeps the process alive.
    MessageChannel: class {
      constructor() {
        this.port1 = { onmessage: null };
        this.port2 = { postMessage: () => setTimeout(() => this.port1.onmessage?.({}), 0) };
      }
    },
  });
  lib = createRequire(import.meta.url)(outfile);
});

after(async () => {
  window.close();
  await fs.rm(tempDir, { recursive: true, force: true });
});

async function openPanel(t) {
  const callbacks = new Map();
  const listeners = new Map();
  const actions = [];
  const emitted = [];
  const heights = [];
  let next = 1;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'tray-cockpit' }, currentWebview: { label: 'tray-cockpit' } },
    transformCallback(callback) { callbacks.set(next, callback); return next++; },
    async invoke(command, args) {
      if (command === 'plugin:event|listen') listeners.set(args.event, args.handler);
      if (command === 'plugin:event|emit') emitted.push(args.event);
      if (command === 'resize_tray_cockpit') heights.push(args.panelHeight);
      if (command === 'tray_panel_action') actions.push(args.action);
      return next++;
    },
  };
  const { act } = lib;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  const send = (event, payload) => act(async () => {
    callbacks.get(listeners.get(event))({ event, id: 0, payload });
    await settle();
  });
  document.body.innerHTML = '<div id="root"></div>';
  const root = lib.createRoot(document.getElementById('root'));
  await act(async () => { root.render(lib.createElement(lib.TrayPanel)); await settle(); });
  t.after(() => act(async () => root.unmount()));

  const input = document.querySelector('textarea');
  return {
    actions, emitted, heights, send, input,
    type: (text) => act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(input, text);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    }),
    key: (key, init = {}) => act(async () => {
      input.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
      await settle();
    }),
    click: (text) => act(async () => {
      const button = [...document.querySelectorAll('button')].find((item) => item.textContent.includes(text));
      assert.ok(button, `no button "${text}"`);
      button.click();
      await settle();
    }),
  };
}

test('asks for content, then reports ready only once it has some', async (t) => {
  const panel = await openPanel(t);
  assert.deepEqual(panel.actions, [{ type: 'opened' }]);
  assert.deepEqual(panel.emitted, []);
  await panel.send('tray-panel', { snapshot: SNAPSHOT });
  assert.deepEqual(panel.emitted, ['tray-cockpit-ready']);
  await panel.send('tray-panel', { usage: USAGE });
  assert.match(document.body.textContent, /≥\$7\.05/);
  assert.match(document.body.textContent, /This month \$412/);
});

test('sends a message, and gives the text back when that fails', async (t) => {
  const panel = await openPanel(t);
  await panel.send('tray-panel', { snapshot: SNAPSHOT });
  await panel.type('hello');
  // Enter picks a candidate while an input method is composing.
  await panel.key('Enter', { isComposing: true });
  await panel.key('Enter', { keyCode: 229 });
  assert.equal(panel.actions.length, 1);

  await panel.key('Enter');
  const { token, ...sent } = panel.actions.at(-1);
  assert.deepEqual(sent, { type: 'sendLead', id: 'main', text: 'hello' });
  assert.equal(panel.input.value, '');
  await panel.type('next');
  await panel.send('tray-panel', { result: { token, error: 'LEAD_NOT_FOUND' } });
  assert.equal(panel.input.value, 'hello\nnext');
  assert.match(document.querySelector('[role=alert]').textContent, /LEAD_NOT_FOUND/);
});

test('arrow keys pick a session, Enter opens it and Escape closes the panel', async (t) => {
  const panel = await openPanel(t);
  await panel.send('tray-panel', { snapshot: SNAPSHOT });
  await panel.key('ArrowDown');
  await panel.key('ArrowDown');
  await panel.key('Enter');
  assert.deepEqual(panel.actions.at(-1), { type: 'openSession', id: 's1' });
  await panel.key('Escape');
  assert.deepEqual(panel.actions.at(-1), { type: 'close' });
});

test('answers a question once', async (t) => {
  const panel = await openPanel(t);
  await panel.send('tray-panel', { snapshot: SNAPSHOT });
  await panel.click('Yes');
  await panel.click('No');
  const { token, ...answer } = panel.actions.at(-1);
  assert.deepEqual(answer, { type: 'answerAsk', id: 'ask', text: 'Yes' });
  assert.equal(panel.actions.length, 2);
  await panel.send('tray-panel', { result: { token, error: 'ASK_ALREADY_ANSWERED' } });
  assert.match(document.querySelector('[role=alert]').textContent, /ASK_ALREADY_ANSWERED/);
});

test('shows five sessions until asked for more', async (t) => {
  const panel = await openPanel(t);
  await panel.send('tray-panel', { snapshot: SNAPSHOT });
  const rows = () => document.querySelectorAll('.tray-session').length;
  assert.equal(rows(), 5);
  await panel.click('2 more');
  assert.equal(rows(), 7);
  // The window follows without a resize observer, which hidden windows do not run.
  assert.deepEqual(panel.heights, [210, 294]);
});

test('a target that is gone falls back to the first lead, then the first project', () => {
  const { resolveTarget } = lib;
  const project = { kind: 'project', id: 'D:\\code\\ccem' };
  assert.deepEqual(resolveTarget(project, SNAPSHOT), project);
  assert.deepEqual(resolveTarget({ kind: 'project', id: 'gone' }, SNAPSHOT), { kind: 'lead', id: 'main' });
  assert.deepEqual(resolveTarget(null, { ...SNAPSHOT, leads: [] }), project);
  assert.ok(resolveTarget(null, { ...SNAPSHOT, leads: [], projects: [] }) === null,
    'no target remains when there are no projects or leads');
});

test('selection stops at the last row and leaves the list above the first', () => {
  const { moveSelection, age } = lib;
  assert.equal(moveSelection(['a', 'b'], null, 1), 'a');
  assert.equal(moveSelection(['a', 'b'], 'b', 1), 'b');
  assert.ok(moveSelection(['a', 'b'], 'a', -1) === null, 'up from the first row returns to the composer');
  assert.ok(moveSelection([], null, 1) === null, 'down cannot select a row in an empty list');
  assert.deepEqual(age(0, 59_000), ['now', 0]);
  assert.deepEqual(age(0, 61 * 60_000), ['hours', 1]);
  assert.deepEqual(age(0, 49 * 3_600_000), ['days', 2]);
});
