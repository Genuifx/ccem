import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import ts from 'typescript';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Run the hook's effect against controlled geometry, observer and frames. */
async function mountGuard(initialHeight) {
  const source = await fs.readFile(
    path.join(desktopDir, 'src/components/workspace/useScrollLayerSwapGuard.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const { document } = new JSDOM('<div id="viewport"><div id="content"></div></div>').window;
  const viewport = document.getElementById('viewport');
  const geometry = { scrollHeight: initialHeight, clientHeight: 800 };
  for (const key of Object.keys(geometry)) {
    Object.defineProperty(viewport, key, { get: () => geometry[key] });
  }
  const frames = new Map();
  let nextFrame = 0;
  let resized = null;
  let cleanup = null;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', outputText)(
    () => ({ useLayoutEffect: (effect) => { cleanup = effect(); } }),
    module,
    module.exports,
    class { constructor(callback) { resized = callback; } observe() {} disconnect() { resized = null; } },
    (callback) => { frames.set(++nextFrame, callback); return nextFrame; },
    (id) => frames.delete(id),
  );
  module.exports.useScrollLayerSwapGuard(
    { current: viewport }, { current: document.getElementById('content') });
  return {
    resize(scrollHeight, clientHeight = 800) {
      Object.assign(geometry, { scrollHeight, clientHeight });
      resized();
    },
    paused: () => viewport.hasAttribute('data-scroll-layer-swap'),
    frame() { const due = [...frames.values()]; frames.clear(); due.forEach((run) => run()); },
    unmount: () => cleanup(),
    pendingFrames: () => frames.size,
  };
}

test('native scrolling pauses for exactly one frame when content crosses the tiling threshold', async () => {
  const guard = await mountGuard(1500);
  guard.resize(1900);
  assert.equal(guard.paused(), false, 'growth below the threshold is left alone');
  guard.resize(5000);
  assert.equal(guard.paused(), true);
  guard.frame();
  assert.equal(guard.paused(), false);
  guard.resize(7000);
  assert.equal(guard.paused(), false, 'an already tiled layer never swaps');
  guard.resize(1500);
  assert.equal(guard.paused(), true, 'shrinking back swaps the layer too');
});

test('hiding and showing a long session is not a crossing', async () => {
  const guard = await mountGuard(5000);
  guard.resize(0, 0);
  assert.equal(guard.paused(), false);
  guard.resize(5000);
  assert.equal(guard.paused(), false);
});

test('leaving mid-frame restores scrolling and cancels the frame', async () => {
  const guard = await mountGuard(1500);
  guard.resize(5000);
  guard.unmount();
  assert.equal(guard.paused(), false);
  assert.equal(guard.pendingFrames(), 0);
});

test('both transcript views use the guard and WebKit honours its attribute', async () => {
  const read = (file) => fs.readFile(path.join(desktopDir, 'src', file), 'utf8');
  for (const view of ['WorkspaceConversationDetail', 'WorkspaceNativeSessionView']) {
    assert.match(await read(`components/workspace/${view}.tsx`), /useScrollLayerSwapGuard\(\w+, contentRef\);/);
  }
  assert.match(await read('index.css'), /\[data-scroll-layer-swap\] \{\s*overflow-y: hidden !important;/);
});
