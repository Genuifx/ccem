import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';

const source = path.resolve(import.meta.dirname, '../src/lib/dotField.ts');
const { outputFiles } = await build({ entryPoints: [source], bundle: true, write: false, format: 'esm', logLevel: 'silent' });
const { createDotField, dotGap } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

// Masks here fill whole rows, so a stub context only has to remember rectangles.
function install(t, { reduced = false } = {}) {
  const frames = [];
  const lit = [];
  let now = 0;
  const context = (canvas) => {
    let rects = [];
    return {
      canvas,
      fillRect: (x, y, w, h) => rects.push([x, y, w, h]),
      getImageData: (_x, _y, w, h) => {
        const data = new Uint8ClampedArray(w * h * 4);
        for (const [x, y, rw, rh] of rects) {
          for (let row = y; row < y + rh; row++) for (let col = x; col < x + rw; col++) data.fill(255, (row * w + col) * 4, (row * w + col) * 4 + 4);
        }
        rects = [];
        return { data };
      },
      clearRect() { lit.length = 0; }, setTransform() {}, fill() {},
    };
  };
  const globals = {
    window: { innerWidth: 900, innerHeight: 700, devicePixelRatio: 1 },
    document: {
      createElement: () => { const canvas = {}; canvas.getContext = () => context(canvas); return canvas; },
      documentElement: { style: { setProperty() {} } },
    },
    getComputedStyle: () => ({ color: '#fff', getPropertyValue: () => '' }),
    requestAnimationFrame: (callback) => frames.push(callback),
    cancelAnimationFrame: () => { frames.length = 0; },
    Path2D: class { moveTo() {} arc(x, y, r) { if (r > 2) lit.push(Math.floor(y / 10)); } },
  };
  for (const [name, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => (before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name]));
  }
  t.mock.method(performance, 'now', () => now);
  const canvas = { clientWidth: 900, clientHeight: 700 };
  canvas.getContext = () => context(canvas);
  return {
    field: createDotField(canvas, reduced),
    run(ms) { for (const end = now + ms; now < end && frames.length;) { now += 16.7; frames.shift()(now); } },
    rows: () => [...new Set(lit)].sort((a, b) => a - b),
    count: () => lit.length,
    asleep: () => frames.length === 0,
  };
}

const row = (y) => (ctx, cols) => ctx.fillRect(0, y, cols, 1);

test('quick changes leave no trace of earlier shapes, even when an older front arrives last', (t) => {
  const { field, run, rows, count } = install(t);
  field.show(row(10));
  field.show(row(20), { x: 0, y: 350, speed: 60 });
  run(200);
  field.show(row(30), { x: 900, y: 350, speed: 60 });
  run(200);
  field.show(row(40), { x: 450, y: 350, speed: 300 });
  run(6000);
  assert.deepEqual(rows(), [40]);
  assert.equal(count(), 90);
});

test('the loop sleeps once the surface is calm and wakes on touch', (t) => {
  const { field, run, asleep } = install(t);
  field.show(row(10), { x: 450, y: 350 });
  field.poke(450, 350, 5);
  assert.equal(asleep(), false);
  run(20_000);
  assert.equal(asleep(), true);
  field.poke(450, 350, 5);
  assert.equal(asleep(), false);
});

test('reduced motion shows shapes at once and never starts the loop', (t) => {
  const { field, rows, asleep } = install(t, { reduced: true });
  field.show(row(12), { x: 0, y: 0 });
  field.poke(450, 350, 5);
  assert.deepEqual(rows(), [12]);
  assert.equal(asleep(), true);
});

test('the grid stays affordable on large displays', () => {
  assert.equal(dotGap(900, 700), 10);
  assert.equal(dotGap(1440, 900), 12);
  assert.ok((2560 * 1440) / dotGap(2560, 1440) ** 2 < 10_000);
});
