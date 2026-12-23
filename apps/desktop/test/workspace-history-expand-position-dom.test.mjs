import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build, stop as stopEsbuild } from 'esbuild';
import { JSDOM } from 'jsdom';
import { fileURLToPath, pathToFileURL } from 'node:url';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROW = 100;
const VIEWPORT = 600;

// The real history view with its scrolling logic; only leaf components are stubbed.
const stubs = {
  '@/locales': 'export const useLocale = () => ({ t: (key) => key, lang: "zh" });',
  '@/components/ui/scroll-area': `
    import React from 'react';
    export const ScrollArea = ({ viewportRef, children }) =>
      React.createElement('div', { ref: viewportRef, id: 'viewport' }, children);`,
  './WorkspaceTranscriptList': `
    import React from 'react';
    export const WorkspaceTranscriptList = ({ messages }) => messages.map((message) =>
      React.createElement('div', { key: message.uuid, 'data-transcript-item-key': message.uuid }));`,
  './WorkspaceTranscriptSelection': 'export const WorkspaceTranscriptSelection = () => null;',
  './WorkspaceTranscriptBackfillStatus': 'export const WorkspaceTranscriptBackfillStatus = () => null;',
  './WorkspaceQuotaResumeCard': 'export const WorkspaceQuotaResumeCard = () => null;',
};

let harness;
let tempDir;
test.before(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-history-expand-'));
  const outfile = path.join(tempDir, 'harness.cjs');
  await build({
    stdin: {
      contents: `
        import React, { act } from 'react';
        import { createRoot } from 'react-dom/client';
        import { WorkspaceConversationDetail } from '@/components/workspace/WorkspaceConversationDetail';
        export { React, act, createRoot, WorkspaceConversationDetail };`,
      resolveDir: desktopDir,
      loader: 'tsx',
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"test"' },
    logLevel: 'silent',
    plugins: [{
      name: 'stubs',
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, ({ path: id }) => (id in stubs ? { path: id, namespace: 'stub' } : null));
        builder.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path: id }) => (
          { contents: stubs[id], loader: 'js', resolveDir: desktopDir }));
      },
    }],
  });
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'navigator', 'localStorage']) {
    Object.defineProperty(globalThis, name, {
      configurable: true, writable: true, value: name === 'window' ? dom.window : dom.window[name],
    });
  }
  globalThis.requestAnimationFrame = dom.window.requestAnimationFrame;
  globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // React's scheduler would keep Node alive through an open MessageChannel.
  globalThis.MessageChannel = class {
    constructor() {
      this.port1 = { onmessage: null };
      this.port2 = { postMessage: () => setTimeout(() => this.port1.onmessage?.({}), 0) };
    }
  };
  harness = await import(pathToFileURL(outfile).href);
});
test.after(async () => {
  window.close();
  stopEsbuild();
  await fs.rm(tempDir, { recursive: true, force: true });
});

const makeMessages = (count) => Array.from({ length: count }, (_, index) => ({
  uuid: `m${index}`, msgType: index % 2 ? 'assistant' : 'user', content: `text ${index}`, segmentIndex: 0,
}));

/** Mount with layout simulated: every row is ROW px unless `heights` says otherwise. */
async function mountHistory(messages) {
  const { React, act, createRoot, WorkspaceConversationDetail } = harness;
  const heights = new Map();
  const resizeCallbacks = new Set();
  let intersect = null;
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback; }
    observe() { resizeCallbacks.add(this.callback); }
    unobserve() {}
    disconnect() { resizeCallbacks.delete(this.callback); }
  };
  globalThis.IntersectionObserver = class {
    constructor(callback) { this.callback = callback; }
    observe() { intersect = this.callback; }
    disconnect() { if (intersect === this.callback) intersect = null; }
  };
  const proto = window.HTMLElement.prototype;
  const rows = () => [...document.querySelectorAll('[data-transcript-item-key]')];
  const heightOf = (row) => heights.get(row.dataset.transcriptItemKey) ?? ROW;
  const contentHeight = () => rows().reduce((sum, row) => sum + heightOf(row), 0);
  let position = 0;
  const isViewport = (element) => element.id === 'viewport';
  Object.defineProperties(proto, {
    clientWidth: { configurable: true, get() { return 800; } },
    clientHeight: { configurable: true, get() { return VIEWPORT; } },
    scrollHeight: { configurable: true, get() { return Math.max(VIEWPORT, contentHeight()); } },
    scrollTop: {
      configurable: true,
      get() { return isViewport(this) ? position : 0; },
      set(value) { if (isViewport(this)) position = Math.max(0, Math.min(value, contentHeight() - VIEWPORT)); },
    },
  });
  proto.scrollTo = function scrollTo({ top }) { this.scrollTop = top; };
  proto.getBoundingClientRect = function rect() {
    if (this.dataset.transcriptItemKey === undefined) return { top: 0, bottom: VIEWPORT, height: VIEWPORT };
    const before = rows().slice(0, rows().indexOf(this)).reduce((sum, row) => sum + heightOf(row), 0);
    return { top: before - position, bottom: before - position + heightOf(this), height: heightOf(this) };
  };

  const root = createRoot(document.getElementById('root'));
  const settle = (ms = 0) => act(() => new Promise((resolve) => { setTimeout(resolve, ms); }));
  await act(async () => root.render(React.createElement(WorkspaceConversationDetail, {
    selectedSession: { id: 's1', source: 'claude' }, messages, activeSegment: null, isLoadingMessages: false,
  })));
  const viewport = document.getElementById('viewport');
  const scrollEvent = () => viewport.dispatchEvent(new window.Event('scroll'));
  const resize = () => [...resizeCallbacks].forEach((callback) => callback([]));
  return {
    settle,
    heights,
    scrollEvent,
    resize,
    viewport,
    rowCount: () => rows().length,
    topOf: (key) => document.querySelector(`[data-transcript-item-key="${key}"]`).getBoundingClientRect().top,
    /** One real wheel step: the wheel event, then the scroll event. */
    wheelTo(top) {
      const event = new window.Event('wheel');
      event.deltaY = top - position;
      viewport.dispatchEvent(event);
      viewport.scrollTop = top;
      scrollEvent();
    },
    expand: () => act(async () => intersect([{ isIntersecting: true }])),
    distanceFromBottom: () => contentHeight() - VIEWPORT - position,
    unmount: () => act(() => root.unmount()),
  };
}

test('expanding history of a cached session keeps the message being read in place', async () => {
  const view = await mountHistory(makeMessages(150));
  await view.settle(250);
  assert.equal(view.distanceFromBottom(), 0, 'opens at the latest message');
  const first = view.rowCount();
  view.wheelTo(120);
  const reading = document.querySelectorAll('[data-transcript-item-key]')[1].dataset.transcriptItemKey;
  const before = view.topOf(reading);

  await view.expand();
  assert.ok(view.rowCount() > first, 'earlier rows are mounted');
  assert.equal(view.topOf(reading), before);
  assert.ok(view.viewport.hasAttribute('data-scroll-layer-swap'),
    'native scrolling is paused, so a gesture in progress cannot overwrite the correction');
  await view.settle(250);
  assert.equal(view.topOf(reading), before, 'no late pin to the bottom');
  assert.equal(view.viewport.hasAttribute('data-scroll-layer-swap'), false);
  view.unmount();
});

for (const order of ['scroll event first', 'resize first']) {
  for (const [change, height] of [['grows', 1000], ['shrinks', 20]]) {
    test(`a diagram above that ${change} after the expansion does not move the reading position (${order})`, async () => {
      const view = await mountHistory(makeMessages(150));
      await view.settle(250);
      view.wheelTo(120);
      const reading = document.querySelectorAll('[data-transcript-item-key]')[1].dataset.transcriptItemKey;
      const before = view.topOf(reading);
      await view.expand();

      const added = document.querySelectorAll('[data-transcript-item-key]')[3].dataset.transcriptItemKey;
      view.heights.set(added, height);
      if (order === 'scroll event first') view.scrollEvent();
      view.resize();
      view.scrollEvent();
      view.resize();
      assert.equal(view.topOf(reading), before);

      const at = view.viewport.scrollTop;
      view.wheelTo(at - 90);
      view.resize();
      assert.equal(view.viewport.scrollTop, at - 90, 'the user can keep scrolling');
      view.unmount();
    });
  }
}
