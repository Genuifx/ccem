import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { build, stop as stopEsbuild } from 'esbuild';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const desktopDir = path.resolve(import.meta.dirname, '..');
const zh = JSON.parse(await fs.readFile(path.join(desktopDir, 'src/locales/zh.json'), 'utf8'));
const stubs = {
  '@/locales': `const zh = ${JSON.stringify(zh)};
    const t = (key) => key.split('.').reduce((value, part) => value?.[part], zh) ?? key;
    export const useLocale = () => ({ t, lang: 'zh' });`,
  '@tauri-apps/api/core': 'export const invoke = (...args) => globalThis.__invoke(...args);',
  '@/components/layout/MacFullscreenWindowControls': 'export const MacFullscreenWindowControls = () => null;',
  '@/lib/nativeBrowserOverlay': 'export const useNativeBrowserOverlayRef = (ref) => ref;',
};
// Resolve the macOS /var link, or require.cache would never match this path.
const tempDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-onboarding-')));
const outfile = path.join(tempDir, 'harness.cjs');

test.before(async () => {
  await build({
    stdin: {
      contents: `
        import React, { act, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { Onboarding } from '@/components/onboarding/Onboarding';
        import { useOnboarding } from '@/components/onboarding/useOnboarding';
        export { act };
        export function mount(container, environments) {
          const results = [];
          let start;
          function Harness() {
            const [ready, setReady] = useState(false);
            start = () => setReady(true);
            const onboarding = useOnboarding(ready, environments);
            return onboarding.open
              ? <Onboarding onComplete={(preset) => { results.push(preset); onboarding.close(); }} />
              : <p>{ready ? 'workspace' : 'loading'}</p>;
          }
          const root = createRoot(container);
          act(() => root.render(<Harness />));
          return { results, ready: () => act(() => start()), unmount: () => act(() => root.unmount()) };
        }
      `,
      resolveDir: desktopDir, sourcefile: 'onboarding-harness.tsx', loader: 'tsx',
    },
    outfile, bundle: true, platform: 'node', format: 'cjs', target: 'node20', jsx: 'automatic',
    tsconfig: path.join(desktopDir, 'tsconfig.json'), define: { 'process.env.NODE_ENV': '"test"', 'import.meta.env': '{}' }, logLevel: 'silent',
    plugins: [{
      name: 'stubs',
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, ({ path: id }) => (stubs[id] ? { path: id, namespace: 'stub' } : null));
        builder.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path: id }) => ({ contents: stubs[id], loader: 'js' }));
      },
    }],
  });
});

test.after(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
  stopEsbuild();
});

const NEW_USER = [{ name: 'official' }];

// React's scheduler holds Node's real MessagePort open, which keeps the test
// process alive after the last test.
class TestMessageChannel {
  constructor() {
    this.port1 = { onmessage: null };
    this.port2 = { postMessage: (data) => queueMicrotask(() => this.port1.onmessage?.({ data })) };
  }
}

function setup(t, { environments = NEW_USER, storage = {}, installed = ['check_claude_installed'] } = {}) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const { window } = dom;
  window.HTMLCanvasElement.prototype.getContext = () => null;
  // Reduced motion finishes the farewell at once, so results need no waiting.
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  window.PointerEvent ??= window.MouseEvent;
  for (const [key, value] of Object.entries(storage)) window.localStorage.setItem(key, value);
  const previous = new Map();
  const globals = {
    window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement,
    Element: window.Element, Node: window.Node, NodeFilter: window.NodeFilter, CustomEvent: window.CustomEvent,
    MutationObserver: window.MutationObserver, getComputedStyle: window.getComputedStyle.bind(window),
    MessageChannel: TestMessageChannel, IS_REACT_ACT_ENVIRONMENT: true, __invoke: async (command) => installed.includes(command),
  };
  for (const [name, value] of Object.entries(globals)) {
    previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  // First-run detection reads storage while the module loads.
  delete require.cache[outfile];
  const harness = require(outfile);
  const app = harness.mount(window.document.getElementById('root'), environments);
  t.after(async () => {
    app.unmount();
    // Radix hands focus back from a timer after unmounting. Outlast it, even on a busy machine.
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 10));
    window.close();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  const scene = () => window.document.querySelector('[data-onboarding-phase]');
  const button = (label) => [...window.document.querySelectorAll('button')]
    .find((item) => (item.getAttribute('aria-label') ?? item.textContent) === label);
  const key = (value, options = {}) => harness.act(() => {
    window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...options }));
  });
  return {
    window, app, scene, button, key,
    click: (label) => harness.act(() => button(label).click()),
    wait: (ms) => harness.act(() => new Promise((resolve) => setTimeout(resolve, ms))),
    async reachProviders() {
      app.ready();
      for (const letter of 'asdf') key(letter);
      await this.wait(1200);
      this.click('继续');
    },
  };
}

test('a new user types four keys, sees installed tools and connects a provider', async (t) => {
  const ui = setup(t);
  ui.app.ready();
  assert.equal(ui.scene().dataset.onboardingPhase, 'type');
  assert.equal(ui.window.localStorage.getItem('ccem-onboarding'), 'pending');
  ui.key('Shift');
  for (const letter of 'asd') ui.key(letter);
  await ui.wait(1200);
  assert.equal(ui.scene().dataset.onboardingPhase, 'type', 'three letters are not enough');
  ui.key('f');
  await ui.wait(1200);
  assert.equal(ui.scene().dataset.onboardingPhase, 'tools');
  assert.match(ui.scene().textContent, /Claude Code已安装/);
  assert.match(ui.scene().textContent, /Codex未安装/);
  ui.click('继续');
  ui.key('ArrowRight');
  assert.ok(Boolean(ui.button('连接 GLM')));
  ui.click('连接 GLM');
  assert.deepEqual(ui.app.results, ['GLM']);
  assert.equal(ui.window.document.body.textContent.trim(), 'workspace');
  assert.equal(ui.window.localStorage.getItem('ccem-onboarding'), 'done');
});

test('the official provider goes straight in, and arrows wrap around', async (t) => {
  const ui = setup(t);
  await ui.reachProviders();
  ui.key('ArrowLeft');
  assert.equal(Boolean(ui.button('开始使用')), false);
  ui.key('ArrowRight');
  ui.click('开始使用');
  assert.deepEqual(ui.app.results, [null]);
});

for (const [name, leave] of [['skip', (ui) => ui.click('跳过')], ['Escape', (ui) => ui.key('Escape')]]) {
  test(`${name} leaves without choosing`, (t) => {
    const ui = setup(t);
    ui.app.ready();
    leave(ui);
    assert.deepEqual(ui.app.results, [null]);
  });
}

test('app shortcuts stay quiet behind the introduction, except quit', (t) => {
  const ui = setup(t);
  ui.app.ready();
  const heard = [];
  ui.window.addEventListener('keydown', (event) => heard.push(event.key));
  ui.key('n', { metaKey: true });
  ui.key('q', { metaKey: true });
  assert.deepEqual(heard, ['q']);
});

test('no tools installed says what to install', async (t) => {
  const ui = setup(t, { installed: [] });
  ui.app.ready();
  for (const letter of 'asdf') ui.key(letter);
  await ui.wait(1200);
  assert.match(ui.scene().textContent, /还没找到编程工具/);
  assert.match(ui.scene().textContent, /装好 Claude Code 或 Codex 就能开始/);
});

for (const [name, options, mark] of [
  ['an upgraded user', { storage: { 'ccem-settings': '{}' } }, 'done'],
  ['a CLI user with a provider', { environments: [{ name: 'GLM' }, { name: 'official' }] }, 'done'],
  ['someone who finished it', { storage: { 'ccem-onboarding': 'done' } }, 'done'],
  ['an unknown configuration', { environments: [] }, null],
]) {
  test(`${name} never sees the introduction, but can replay it`, (t) => {
    const ui = setup(t, options);
    ui.app.ready();
    assert.equal(Boolean(ui.scene()), false);
    assert.equal(ui.window.localStorage.getItem('ccem-onboarding'), mark);
    require(outfile).act(() => { ui.window.dispatchEvent(new ui.window.Event('ccem:replay-onboarding')); });
    assert.ok(Boolean(ui.scene()));
  });
}

test('an interrupted introduction comes back next launch', (t) => {
  const ui = setup(t, { storage: { 'ccem-onboarding': 'pending', 'ccem-settings': '{}' } });
  ui.app.ready();
  assert.ok(Boolean(ui.scene()));
});
