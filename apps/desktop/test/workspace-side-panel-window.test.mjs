import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, stop } from 'esbuild';
import { JSDOM } from 'jsdom';

const desktop = path.resolve(import.meta.dirname, '..');
const PANEL = 460;

/** A native window that grows and shrinks a little after it is asked to. */
function nativeWindow(innerWidth, room = 2000) {
  const state = { width: innerWidth, grown: 0, fullscreen: false, calls: [] };
  const setWidth = (width) => { state.width = width; window.innerWidth = width; };
  return {
    state,
    setFullscreen(value, width) {
      state.fullscreen = value;
      setWidth(width);
      window.dispatchEvent(new window.Event('resize'));
    },
    invoke: async (command, { open, width }) => {
      assert.equal(command, 'set_side_panel_window');
      state.calls.push(open);
      if (state.fullscreen) return { grown: state.grown, duration_ms: 0, fullscreen: true };
      const next = open ? state.grown || Math.min(width, room) : 0;
      const target = state.width + next - state.grown;
      const moves = next !== state.grown;
      state.grown = next;
      if (moves) setTimeout(() => setWidth(target), 25);
      return { grown: next, duration_ms: moves ? 20 : 0, fullscreen: false };
    },
  };
}

async function setup(t, native) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event']) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: dom.window[key] });
  }
  // Node's own MessageChannel would keep the test process alive.
  globalThis.MessageChannel = class {
    constructor() {
      this.port1 = { onmessage: null };
      this.port2 = { postMessage: (data) => setImmediate(() => this.port1.onmessage?.({ data })) };
    }
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.innerWidth = native.state.width;
  globalThis.__sidePanelWindow = native;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-side-panel-window-'));
  const outfile = path.join(tempDir, 'harness.cjs');
  await build({
    stdin: { contents: `
      import React, { act } from 'react';
      import { createRoot } from 'react-dom/client';
      import { useSidePanelWindow } from '@/components/workspace/useSidePanelWindow';
      let current;
      const frames = [];
      const layoutRef = { current: { getBoundingClientRect: () => ({ width: window.innerWidth }) } };
      function App(props) {
        current = useSidePanelWindow({ layoutRef, width: ${PANEL}, ...props });
        frames.push({ open: props.open, motion: current.motion });
        return null;
      }
      export { act, frames };
      export const hook = () => current;
      export function mount(node) {
        const root = createRoot(node);
        return { render: (props) => act(async () => { root.render(<App {...props} />); }), unmount: () => act(() => root.unmount()) };
      }
    `, resolveDir: desktop, sourcefile: 'side-panel-window-harness.tsx', loader: 'tsx' },
    outfile, bundle: true, platform: 'node', format: 'cjs', target: 'node20', tsconfig: path.join(desktop, 'tsconfig.json'), logLevel: 'silent',
    plugins: [{ name: 'native-boundary', setup(builder) {
      builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: 'core', namespace: 'test' }));
      builder.onResolve({ filter: /^@tauri-apps\/api\/window$/ }, () => ({ path: 'window', namespace: 'test' }));
      builder.onResolve({ filter: /^@\/hooks\/useZoom$/ }, () => ({ path: 'zoom', namespace: 'test' }));
      builder.onLoad({ filter: /.*/, namespace: 'test' }, ({ path: name }) => ({ loader: 'js', contents: {
        core: 'export const invoke = (...args) => globalThis.__sidePanelWindow.invoke(...args);',
        window: 'export const getCurrentWindow = () => ({ isFullscreen: async () => globalThis.__sidePanelWindow.state.fullscreen });',
        zoom: 'export const readNativeWebviewZoom = () => 1;',
      }[name] }));
    } }],
  });
  const harness = await import(pathToFileURL(outfile).href);
  const { act, mount, frames } = harness.default ?? harness;
  const hook = (harness.default ?? harness).hook;
  const root = mount(document.getElementById('root'));
  const props = { open: false, ownerKey: 'one', revision: 0 };
  const render = (next = {}) => root.render(Object.assign(props, next));
  props.close = () => { props.open = false; props.revision += 1; };
  const settle = (ms = 150) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
  t.after(async () => {
    root.unmount();
    dom.window.close();
    await stop();
    await fs.rm(tempDir, { recursive: true, force: true });
  });
  await render();
  await settle();
  return { act, frames, hook, render, settle, props };
}

test('opening grows the window and never narrows the column; closing gives the width back', async (t) => {
  const native = nativeWindow(900);
  const { act, frames, hook, render, settle, props } = await setup(t, native);
  frames.length = 0;

  await render({ open: true, revision: 1 });
  await settle();
  assert.equal(window.innerWidth, 900 + PANEL);
  assert.equal(hook().motion, null);
  const moving = frames.filter((frame) => frame.motion);
  assert.ok(moving.length > 0, 'widths are held while the window moves');
  assert.deepEqual([...new Set(moving.map((frame) => frame.motion.column))], [876]);

  frames.length = 0;
  await act(async () => { hook().requestClose(); });
  assert.equal(hook().closing, true);
  assert.equal(props.open, true, 'the panel leaves only after the window edge covered it');
  await settle();
  assert.equal(props.open, false);
  assert.equal(window.innerWidth, 900);
  assert.deepEqual([...new Set(frames.filter((frame) => frame.motion).map((frame) => frame.motion.column))], [876]);
});

test('switching to a session whose panel is closed leaves the window alone', async (t) => {
  const native = nativeWindow(900);
  const { render, settle } = await setup(t, native);
  await render({ open: true, revision: 1 });
  await settle();
  await render({ open: false, ownerKey: 'two', revision: 0 });
  await settle();
  assert.equal(window.innerWidth, 900 + PANEL);
  await render({ open: true, ownerKey: 'one', revision: 1 });
  await settle();
  assert.equal(window.innerWidth, 900 + PANEL, 'coming back does not grow it a second time');
});

test('a full-screen window shares its width and catches up after full screen', async (t) => {
  const native = nativeWindow(900);
  const { act, frames, hook, render, settle } = await setup(t, native);
  await act(async () => { native.setFullscreen(true, 1920); });
  await settle(550);
  frames.length = 0;
  await render({ open: true, revision: 1 });
  await settle();
  assert.equal(window.innerWidth, 1920);
  assert.ok(frames.every((frame) => frame.motion === null), 'nothing is held when nothing moves');

  await act(async () => { native.setFullscreen(false, 900); });
  await settle(700);
  assert.equal(window.innerWidth, 900 + PANEL);

  await act(async () => { native.setFullscreen(true, 1920); });
  await settle(550);
  await act(async () => { hook().requestClose(); });
  await render();
  await settle();
  await act(async () => { native.setFullscreen(false, 900 + PANEL); });
  await settle(700);
  assert.equal(window.innerWidth, 900, 'closing in full screen gives the width back afterwards');
});

test('opening something while the panel closes brings the panel back', async (t) => {
  const native = nativeWindow(900);
  const { act, hook, render, settle, props } = await setup(t, native);
  await render({ open: true, revision: 1 });
  await settle();
  await act(async () => { hook().requestClose(); });
  await render({ revision: 2 });
  await settle(250);
  assert.equal(props.open, true);
  assert.equal(hook().closing, false);
  assert.equal(window.innerWidth, 900 + PANEL);
});
