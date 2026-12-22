import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const root = path.resolve(import.meta.dirname, '..');

async function load(contents, format) {
  const result = await build({
    stdin: { contents, loader: 'tsx', resolveDir: root },
    bundle: true,
    write: false,
    format,
    globalName: 'harness',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    alias: { '@': path.join(root, 'src') },
    logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

const waveSource = await load(`export * from './src/components/workspace/effortWave';`, 'esm');
const wave = await import(`data:text/javascript;base64,${Buffer.from(waveSource).toString('base64')}`);

function run(state, input, seconds) {
  for (let t = 0; t < seconds; t += 1 / 60) wave.stepEffortWave(state, input, 1 / 60);
}

test('every stop lands on a bar for any level count', () => {
  for (const stops of [2, 3, 4, 5]) {
    assert.equal((wave.barCountFor(286, stops) - 1) % (stops - 1), 0);
  }
  assert.ok(wave.barCountFor(286, 1) > 1);
});

test('bars rise behind the needle and rest as dots ahead of it', () => {
  const state = wave.createEffortWave(57);
  run(state, { target: 0.5, dragging: false }, 3);
  assert.ok(Math.abs(state.needle.x - 0.5) < 0.001);
  assert.ok(state.bars.slice(2, 27).every((bar) => bar.x > 0.04));
  assert.ok(state.bars.slice(31).every((bar) => Math.abs(bar.x) < 0.01));
});

test('the simulation stays finite after a long stall and a violent drag', () => {
  const state = wave.createEffortWave(57);
  for (let i = 0; i < 400; i += 1) {
    wave.sendRipple(state, i % 2, 0.5);
    wave.stepEffortWave(state, { target: i % 2, dragging: true }, i % 7 ? 1 / 60 : 30);
  }
  assert.ok(state.bars.every((bar) => Number.isFinite(bar.x) && Math.abs(bar.x) < 3));
  assert.ok(state.ripples.length <= 4);
});

test('detents keep stops exact and stay monotonic', () => {
  let previous = -1;
  for (let i = 0; i <= 100; i += 1) {
    const value = wave.magnetize(i / 100, 5);
    assert.ok(value >= previous - 1e-9);
    previous = value;
  }
  for (let i = 0; i < 5; i += 1) assert.ok(Math.abs(wave.magnetize(i / 4, 5) - i / 4) < 1e-9);
  assert.equal(wave.magnetize(0.7, 1), 0);
});

test('drag, release and keyboard choose levels', async () => {
  const dom = new JSDOM('<div id="root"></div>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  window.IS_REACT_ACT_ENVIRONMENT = true;
  window.MessageChannel = class {
    constructor() {
      this.port1 = { onmessage: null };
      this.port2 = { postMessage: (data) => queueMicrotask(() => this.port1.onmessage?.({ data })) };
    }
  };
  window.matchMedia = () => ({ matches: false });
  window.HTMLCanvasElement.prototype.getContext = () => null;
  window.HTMLCanvasElement.prototype.getBoundingClientRect = () => ({ left: 0, width: 444 });
  window.Element.prototype.setPointerCapture = () => {};
  window.eval(await load(`
    import { act, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { EffortSlider } from './src/components/workspace/EffortSlider';
    const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
    function Host() {
      const [value, setValue] = useState('low');
      return <EffortSlider levels={levels} labels={levels} value={value} onChange={setValue} ariaLabel="effort" />;
    }
    export { act };
    export const mount = () => {
      const root = createRoot(document.getElementById('root'));
      root.render(<Host />);
      return root;
    };
  `, 'iife').then((code) => `${code}\nwindow.harness = harness;`));
  const { act, mount } = window.harness;
  let mounted;
  await act(async () => { mounted = mount(); });
  const slider = window.document.querySelector('[role="slider"]');
  const fire = (type, init) => act(async () => {
    const Type = type === 'keydown' ? window.KeyboardEvent : window.MouseEvent;
    slider.dispatchEvent(new Type(type, { bubbles: true, cancelable: true, ...init }));
  });
  const level = () => slider.getAttribute('aria-valuetext');

  // Track spans x = 22..422, one stop every 100px.
  await fire('pointerdown', { button: 2, clientX: 422 });
  assert.equal(level(), 'low');
  await fire('pointerdown', { button: 0, clientX: 215 });
  assert.equal(level(), 'high');
  assert.doesNotMatch(slider.className, /focus-visible:ring/);
  await fire('pointermove', { clientX: 900 });
  assert.equal(level(), 'max');
  await fire('pointerup', { clientX: 900 });
  await fire('pointermove', { clientX: 22 });
  assert.equal(level(), 'max');
  await fire('keydown', { key: 'ArrowRight' });
  assert.equal(level(), 'max');
  await fire('keydown', { key: 'ArrowLeft' });
  assert.equal(level(), 'xhigh');
  assert.match(slider.className, /focus-visible:ring/);
  await fire('keydown', { key: 'Home' });
  assert.equal(level(), 'low');
  await act(async () => mounted.unmount());
  window.close();
});
