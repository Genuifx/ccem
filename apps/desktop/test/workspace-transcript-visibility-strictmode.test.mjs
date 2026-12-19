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

const stubPlugin = {
  name: 'ccem-transcript-visibility-stubs',
  setup(builder) {
    builder.onResolve({ filter: /^@\/lib\/gsapMotion$/ }, () => ({
      path: 'gsap-motion-stub',
      namespace: 'transcript-vis-stubs',
    }));
    builder.onLoad({ filter: /^gsap-motion-stub$/, namespace: 'transcript-vis-stubs' }, () => ({
      loader: 'js',
      contents: `
        export const ccemMotion = { duration: { quick: 0, base: 0 }, ease: { standard: 'none', soft: 'none' } };
        export function clearMotionProps() {}
        export const gsap = { fromTo() {}, set() {}, utils: { toArray() { return []; } } };
        export function shouldReduceMotion() { return true; }
        export function useGSAP() {}
      `,
    }));
    builder.onResolve({ filter: /^@\/locales$/ }, () => ({
      path: 'locale-stub',
      namespace: 'transcript-vis-stubs',
    }));
    builder.onLoad({ filter: /^locale-stub$/, namespace: 'transcript-vis-stubs' }, () => ({
      loader: 'js',
      contents: `
        export function useLocale() { return { t(key) { return key; }, lang: 'zh' }; }
        export function LocaleProvider({ children }) { return children; }
      `,
    }));
  },
};

async function importHarness() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-transcript-visibility-'));
  const outputPath = path.join(tempDir, 'harness.cjs');
  await build({
    stdin: {
      contents: `
        import React, { act, StrictMode } from 'react';
        import { createRoot } from 'react-dom/client';
        import { WorkspaceTranscriptList } from '@/components/workspace/WorkspaceTranscriptList';
import { TooltipProvider } from '@/components/ui/tooltip';

        export function mount(container, { viewport, messages, isVisible, followTail = false, strict = false }) {
          const root = createRoot(container);
          let state = { messages, isVisible, followTail, strict };
          const viewportRef = { current: viewport };
          const render = () => act(() => {
            const list = React.createElement(
              TooltipProvider,
              null,
              React.createElement(WorkspaceTranscriptList, {
                messages: state.messages,
                enableTopWindowing: true,
                followTail: state.followTail,
                viewportRef,
                isVisible: state.isVisible,
              }),
            );
            root.render(state.strict ? React.createElement(StrictMode, null, list) : list);
          });
          render();
          return {
            setProps(patch) {
              state = { ...state, ...patch };
              render();
            },
            async scrollTo(top) {
              await act(async () => {
                viewport.scrollTop = top;
                viewport.dispatchEvent(new window.Event('scroll'));
                await new Promise(resolve => setTimeout(resolve, 15));
              });
            },
            unmount() {
              act(() => root.unmount());
            },
          };
        }
      `,
      resolveDir: desktopDir,
      sourcefile: 'transcript-visibility-harness.tsx',
      loader: 'tsx',
    },
    outfile: outputPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    jsx: 'automatic',
    plugins: [stubPlugin],
    define: { 'process.env.NODE_ENV': '"test"' },
    logLevel: 'silent',
  });
  return { harness: await import(pathToFileURL(outputPath).href), tempDir };
}

function setupEnvironment() {
  const dom = new JSDOM('<!doctype html><html><body><div id="viewport"><div id="root"></div></div></body></html>', {
    url: 'http://localhost/',
  });
  const observers = [];
  class MockResizeObserver {
    constructor(callback) {
      this.callback = callback;
      this.observed = new Set();
      this.disconnected = false;
      observers.push(this);
    }
    observe(target) {
      this.observed.add(target);
    }
    unobserve(target) {
      this.observed.delete(target);
    }
    disconnect() {
      this.observed.clear();
      this.disconnected = true;
    }
    trigger(entries) {
      this.callback(entries, this);
    }
  }
  const expose = (name, value) => Object.defineProperty(globalThis, name, {
    configurable: true,
    writable: true,
    value,
  });
  expose('window', dom.window);
  expose('document', dom.window.document);
  expose('navigator', dom.window.navigator);
  expose('HTMLElement', dom.window.HTMLElement);
  expose('Element', dom.window.Element);
  expose('Event', dom.window.Event);
  expose('ResizeObserver', MockResizeObserver);
  expose('MessageChannel', class {
    constructor() {
      this.port1 = { onmessage: null };
      this.port2 = { postMessage: (data) => queueMicrotask(() => this.port1.onmessage?.({ data })) };
    }
  });
  expose('requestAnimationFrame', (cb) => setTimeout(() => cb(performance.now()), 0));
  expose('cancelAnimationFrame', (id) => clearTimeout(id));
  expose('IS_REACT_ACT_ENVIRONMENT', true);

  const viewport = dom.window.document.getElementById('viewport');
  const root = dom.window.document.getElementById('root');
  let visible = true;
  let scrollTopValue = 0;

  Object.defineProperty(viewport, 'clientWidth', { configurable: true, get: () => (visible ? 640 : 0) });
  Object.defineProperty(viewport, 'clientHeight', { configurable: true, get: () => (visible ? 400 : 0) });
  Object.defineProperty(viewport, 'scrollTop', {
    configurable: true,
    get: () => (visible ? scrollTopValue : 0),
    set: (v) => {
      scrollTopValue = v;
    },
  });
  viewport.getBoundingClientRect = () => (visible
    ? { top: 0, left: 0, width: 640, height: 400, bottom: 400, right: 640 }
    : { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 });

  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get() {
      return Number(this.dataset?.mockHeight || 80);
    },
  });

  return {
    dom,
    viewport,
    root,
    observers,
    setVisible(nextVisible) {
      visible = nextVisible;
      if (!nextVisible) {
        scrollTopValue = 0;
      }
    },
    setScrollTop(value) {
      scrollTopValue = value;
      viewport.dispatchEvent(new dom.window.Event('scroll'));
    },
  };
}

const SAMPLE_MESSAGES = [
  { msgType: 'user', uuid: 'u1', segmentIndex: 0, content: 'First prompt' },
  { msgType: 'assistant', uuid: 'a1', segmentIndex: 0, content: 'First answer' },
  { msgType: 'user', uuid: 'u2', segmentIndex: 1, content: 'Second prompt' },
  { msgType: 'assistant', uuid: 'a2', segmentIndex: 1, content: 'Second answer' },
];

test('memoized WorkspaceTranscriptList restores scrollTop across idle visibility toggles', async () => {
  const env = setupEnvironment();
  const { harness, tempDir } = await importHarness();
  let mounted;
  try {
    mounted = harness.mount(env.root, {
      viewport: env.viewport,
      messages: SAMPLE_MESSAGES,
      isVisible: true,
    });
    env.setScrollTop(250);
    assert.equal(env.viewport.scrollTop, 250);

    // Hide pane without changing `messages` reference, resetting container scrollTop to 0.
    env.setVisible(false);
    mounted.setProps({ messages: SAMPLE_MESSAGES, isVisible: false });
    assert.equal(env.viewport.scrollTop, 0);

    // Reveal pane with the exact same idle `messages` array: scroll position must restore to 250.
    env.setVisible(true);
    mounted.setProps({ messages: SAMPLE_MESSAGES, isVisible: true });
    assert.equal(env.viewport.scrollTop, 250, 'returning to an idle hidden pane must restore saved scrollTop');
  } finally {
    mounted?.unmount();
    env.dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    stopEsbuild();
  }
});

test('WorkspaceTranscriptList re-attaches ResizeObserver cleanly under React StrictMode', async () => {
  const env = setupEnvironment();
  const { harness, tempDir } = await importHarness();
  let mounted;
  try {
    mounted = harness.mount(env.root, {
      viewport: env.viewport,
      messages: SAMPLE_MESSAGES,
      isVisible: true,
      strict: true,
    });
    const activeObservers = env.observers.filter((observer) => !observer.disconnected && observer.observed.size > 0);
    assert.equal(activeObservers.length, 1, 'StrictMode remount must re-create an active ResizeObserver');
    assert.equal(
      activeObservers[0].observed.size,
      env.root.querySelectorAll('[data-transcript-item-key]').length,
      'every rendered transcript row must remain observed after StrictMode effect re-run',
    );
  } finally {
    mounted?.unmount();
    env.dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    stopEsbuild();
  }
});

test('large replay mounts only the tail and remounts earlier messages on scroll', async () => {
  const env = setupEnvironment();
  const { harness, tempDir } = await importHarness();
  const messages = Array.from({ length: 500 }, (_, i) => ({
    msgType: 'user', uuid: 'prompt-' + i, segmentIndex: 0, content: 'Prompt #' + i + '.',
  }));
  const rows = () => env.root.querySelectorAll('[data-transcript-item-key]');
  let mounted;
  try {
    mounted = harness.mount(env.root, {
      viewport: env.viewport, messages: messages.slice(-2), isVisible: true, followTail: true,
    });
    const list = rows()[0].parentElement;
    list.getBoundingClientRect = () => ({
      top: -env.viewport.scrollTop, bottom: 500 * 80 - env.viewport.scrollTop,
    });
    env.viewport.scrollTop = 500 * 80 - 400;
    mounted.setProps({ messages });
    assert.ok(rows().length <= 48, 'the first commit must not mount all 500 rows');
    assert.match(env.root.textContent, /Prompt #499\./);
    assert.doesNotMatch(env.root.textContent, /Prompt #0\./);
    await mounted.scrollTo(0);
    assert.match(env.root.textContent, /Prompt #0\./);
    assert.doesNotMatch(env.root.textContent, /Prompt #499\./);
    assert.ok(rows().length < 100);
    await mounted.scrollTo(250 * 80);
    assert.match(env.root.textContent, /Prompt #250\./);
    assert.ok(rows().length < 110);
    await mounted.scrollTo(500 * 80 - 400);
    assert.match(env.root.textContent, /Prompt #499\./);
    assert.ok(rows().length < 100);
    mounted.setProps({ messages: messages.slice(0, 1) });
    assert.equal(rows().length, 1, 'a shortened replay must not leave a blank window');
  } finally {
    mounted?.unmount();
    env.dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    stopEsbuild();
  }
});
