import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import postcss from 'postcss';
import ts from 'typescript';
import postcssZoomRem from '../postcss-zoom-rem.js';

const require = createRequire(import.meta.url);
const source = await fs.readFile(new URL('../src/hooks/useZoom.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const settleNativeZoom = () => new Promise((resolve) => setImmediate(resolve));

function createMockDocumentElement() {
  const props = new Map();
  const dataset = {};
  return {
    dataset,
    style: {
      get fontSize() {
        return props.get('font-size') ?? '';
      },
      set fontSize(value) {
        if (value === '') props.delete('font-size');
        else props.set('font-size', String(value));
      },
      setProperty(name, value) {
        props.set(name, String(value));
      },
      getPropertyValue(name) {
        return props.get(name) ?? '';
      },
      removeProperty(name) {
        props.delete(name);
      },
    },
  };
}

function mountZoom({
  stored = null,
  storageFails = false,
  nativeFails = false,
  scrollElements = [],
} = {}) {
  const nativeSetZoomCalls = [];
  const effects = [];
  const listeners = new Map();
  const zoomEvents = [];
  const feedbackEvents = [];
  const rafQueue = [];
  let nextRafId = 1;
  const documentElement = createMockDocumentElement();
  const sandbox = {
    exports: {},
    require: (name) => {
      if (name === 'react') return { useEffect: (effect) => effects.push(effect) };
      if (name === '@tauri-apps/api/webview') {
        return {
          getCurrentWebview: () => ({
            setZoom: (value) => {
              nativeSetZoomCalls.push(value);
              return nativeFails
                ? Promise.reject(Error('native zoom unavailable'))
                : Promise.resolve();
            },
          }),
        };
      }
      throw Error(`Unexpected import: ${name}`);
    },
    console: { warn() {} },
    document: {
      documentElement,
      querySelectorAll: () => scrollElements,
    },
    navigator: { platform: 'MacIntel', userAgent: 'Macintosh' },
    localStorage: {
      getItem: () => stored,
      setItem: (_, value) => {
        if (storageFails) throw Error('QuotaExceededError');
        stored = value;
      },
      removeItem: () => {
        if (storageFails) throw Error('QuotaExceededError');
        stored = null;
      },
    },
    requestAnimationFrame: (cb) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    },
    cancelAnimationFrame: (id) => {
      const idx = rafQueue.findIndex((item) => item.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    },
    setTimeout,
    clearTimeout,
    CustomEvent: class {
      constructor(type, options) {
        this.type = type;
        this.detail = options.detail;
      }
    },
    window: {
      addEventListener: (name, handler) => listeners.set(name, handler),
      removeEventListener: (name) => listeners.delete(name),
      dispatchEvent: (event) => {
        if (event.type === 'ccem-zoom-change') zoomEvents.push(event.detail.zoom);
        if (event.type === 'ccem-zoom-feedback') feedbackEvents.push(event.detail.zoom);
        listeners.get(event.type)?.(event);
      },
    },
  };
  vm.runInNewContext(outputText, sandbox);
  const api = sandbox.exports;
  api.useZoom();
  const dispose = effects[0]();
  const flushAnimationFrame = () => {
    const batch = rafQueue.splice(0, rafQueue.length);
    for (const item of batch) item.cb(0);
  };
  return {
    api,
    dispose,
    documentElement,
    feedbackEvents,
    flushAnimationFrame,
    listeners,
    nativeSetZoomCalls,
    readStored: () => stored,
    zoomEvents,
  };
}

test('mount resets native WebView zoom to 1x while applying stored root rem scale without HUD noise', async () => {
  const { api, documentElement, nativeSetZoomCalls, dispose, zoomEvents, feedbackEvents } = mountZoom({ stored: '0.8' });
  assert.deepEqual(nativeSetZoomCalls, [1]);
  assert.equal(api.readAppZoom(), 0.8);
  assert.equal(api.readNativeWebviewZoom(), 1);
  assert.equal(documentElement.style.fontSize, '12.8px');
  assert.equal(documentElement.style.getPropertyValue('--ccem-app-zoom'), '0.8');
  assert.equal(documentElement.dataset.appZoom, '0.8');
  assert.equal(documentElement.dataset.zoomTransitioning, undefined, 'mount should not mark interactive transition');
  assert.deepEqual(zoomEvents, [0.8]);
  assert.deepEqual(feedbackEvents, [], 'mount must not pop the interactive zoom HUD');
  await settleNativeZoom();
  assert.equal(api.readNativeWebviewZoom(), 1);
  dispose();
});

test('perceptual zoom ladder steps smoothly from 50% to 200% and handles legacy stored floats', () => {
  const { api, documentElement, nativeSetZoomCalls, readStored, feedbackEvents, dispose } = mountZoom();
  assert.equal(documentElement.style.fontSize, '');
  assert.equal(documentElement.dataset.appZoom, undefined);

  const upExpected = [1.1, 1.2, 1.35, 1.5, 1.75, 2, 2];
  for (const expected of upExpected) {
    api.dispatchAppZoomCommand('zoom_in');
    assert.equal(api.readAppZoom(), expected);
  }
  assert.equal(documentElement.style.fontSize, '32px');
  assert.equal(readStored(), '2');
  assert.deepEqual(nativeSetZoomCalls, [1], 'zoom steps must not invoke blurry native setPageZoom');
  assert.equal(feedbackEvents.at(-1), 2, 'pressing zoom_in at max still triggers HUD confirmation');

  api.dispatchAppZoomCommand('zoom_reset');
  assert.equal(api.readAppZoom(), 1);
  assert.equal(documentElement.style.fontSize, '');
  assert.equal(documentElement.dataset.appZoom, undefined);
  assert.equal(readStored(), null);

  const downExpected = [0.9, 0.8, 0.75, 0.67, 0.6, 0.5, 0.5];
  for (const expected of downExpected) {
    api.dispatchAppZoomCommand('zoom_out');
    assert.equal(api.readAppZoom(), expected);
  }
  dispose();

  // Legacy arbitrary stored value (e.g. 1.3) snaps cleanly onto adjacent perceptual steps.
  const legacy = mountZoom({ stored: '1.3' });
  assert.equal(legacy.api.readAppZoom(), 1.3);
  legacy.api.dispatchAppZoomCommand('zoom_in');
  assert.equal(legacy.api.readAppZoom(), 1.35);
  legacy.api.dispatchAppZoomCommand('zoom_out');
  assert.equal(legacy.api.readAppZoom(), 1.2);
  legacy.dispose();
});

test('interactive zoom freezes CSS transitions for two animation frames to prevent layout wobble', () => {
  const { api, documentElement, flushAnimationFrame, dispose } = mountZoom();
  api.dispatchAppZoomCommand('zoom_in');
  assert.equal(documentElement.dataset.zoomTransitioning, 'true');
  flushAnimationFrame();
  assert.equal(documentElement.dataset.zoomTransitioning, 'true');
  flushAnimationFrame();
  assert.equal(documentElement.dataset.zoomTransitioning, undefined);
  dispose();
});

test('interactive zoom preserves scroll ratio and bottom pin while leaving live transcript compensator untouched', () => {
  let docElRef = null;
  const currentScale = () => {
    const px = Number.parseFloat(docElRef?.style.fontSize || '16');
    return Number.isFinite(px) && px > 0 ? px / 16 : 1;
  };
  const midScrollEl = {
    clientHeight: 500,
    get scrollHeight() { return Math.round(2000 * currentScale()); },
    scrollTop: 750, // 50% of maxScroll (1500) at 1.0x
    querySelector: () => null,
  };
  const bottomPinnedEl = {
    clientHeight: 400,
    get scrollHeight() { return Math.round(1400 * currentScale()); },
    scrollTop: 996, // within 8px of bottom (maxScroll = 1000) at 1.0x
    querySelector: () => null,
  };
  const liveTranscriptEl = {
    clientHeight: 500,
    get scrollHeight() { return Math.round(3000 * currentScale()); },
    scrollTop: 1200,
    querySelector: (sel) => (sel === '[data-transcript-item-key]' ? {} : null),
  };

  const { api, documentElement, dispose } = mountZoom({
    scrollElements: [midScrollEl, bottomPinnedEl, liveTranscriptEl],
  });
  docElRef = documentElement;
  // Step 4 times: 1.0 -> 1.1 -> 1.2 -> 1.35 -> 1.5
  for (let step = 0; step < 4; step += 1) {
    api.dispatchAppZoomCommand('zoom_in');
  }
  assert.equal(api.readAppZoom(), 1.5);

  // midScrollEl: next maxScroll = 3000 - 500 = 2500, 50% => 1250
  assert.equal(midScrollEl.scrollTop, 1250);
  // bottomPinnedEl: stays pinned to new scrollHeight (2100)
  assert.equal(bottomPinnedEl.scrollTop, 2100);
  // liveTranscriptEl: untouched so attachTranscriptResizeCompensator owns it
  assert.equal(liveTranscriptEl.scrollTop, 1200);
  dispose();
});

test('zoom remains functional when localStorage writes or native WebView reset fail', async () => {
  const { api, documentElement, dispose, zoomEvents } = mountZoom({
    storageFails: true,
    nativeFails: true,
  });
  await settleNativeZoom();
  for (const expected of [0.9, 0.8]) {
    api.dispatchAppZoomCommand('zoom_out');
    assert.equal(api.readAppZoom(), expected);
    assert.equal(api.readNativeWebviewZoom(), 1);
  }
  assert.equal(documentElement.style.fontSize, '12.8px');
  assert.deepEqual(zoomEvents, [1, 0.9, 0.8]);
  dispose();
});

test('keyboard shortcuts support main keys and numpad zoom keys on macOS', () => {
  const { api, listeners, dispose } = mountZoom();
  const keydown = listeners.get('keydown');
  let prevented = 0;
  const fire = (key, code) => keydown({
    key,
    code,
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    preventDefault: () => { prevented += 1; },
  });

  fire('+', 'Equal');
  assert.equal(api.readAppZoom(), 1.1);
  fire('+', 'NumpadAdd');
  assert.equal(api.readAppZoom(), 1.2);
  fire('-', 'NumpadSubtract');
  assert.equal(api.readAppZoom(), 1.1);
  fire('0', 'Digit0');
  assert.equal(api.readAppZoom(), 1);
  assert.equal(prevented, 4);
  dispose();
});

test('AppZoomHud stays hidden on mount, shows percentage on feedback, and dispatches zoom_reset on click', async (t) => {
  const hudSource = await fs.readFile(
    new URL('../src/components/layout/AppZoomHud.tsx', import.meta.url),
    'utf8',
  );
  const compiledHud = ts.transpileModule(hudSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;

  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  });
  const saved = new Map();
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'CustomEvent', 'Event', 'IS_REACT_ACT_ENVIRONMENT']) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : dom.window[key],
      configurable: true,
      writable: true,
    });
  }
  const React = require('react');
  const { createRoot } = require('react-dom/client');
  const jsxRuntime = require('react/jsx-runtime');
  const hudExports = {};
  new Function('require', 'exports', compiledHud)((name) => {
    if (name === 'react') return React;
    if (name === 'react/jsx-runtime') return jsxRuntime;
    if (name === '@/locales') return { useLocale: () => ({ t: () => '重置' }) };
    throw new Error(`Unexpected import: ${name}`);
  }, hudExports);

  const root = createRoot(dom.window.document.getElementById('root'));
  t.after(async () => {
    await React.act(async () => root.unmount());
    dom.window.close();
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  });

  await React.act(async () => {
    root.render(React.createElement(hudExports.AppZoomHud));
  });
  assert.equal(dom.window.document.querySelector('[data-testid="app-zoom-hud"]'), null);

  await React.act(async () => {
    dom.window.dispatchEvent(new dom.window.CustomEvent('ccem-zoom-feedback', { detail: { zoom: 1.35 } }));
  });
  const hud = dom.window.document.querySelector('[data-testid="app-zoom-hud"]');
  assert.ok(hud);
  assert.match(hud.textContent, /135%/);
  assert.match(hud.textContent, /重置/);

  const commands = [];
  dom.window.addEventListener('ccem-zoom-command', (ev) => commands.push(ev.detail.command));
  await React.act(async () => {
    dom.window.document.querySelector('[data-testid="app-zoom-hud-reset"]').click();
  });
  assert.deepEqual(commands, ['zoom_reset']);
});

test('postcss-zoom-rem converts UI px lengths to rem while preserving hairlines, blur kernels, and window chrome', async () => {
  const css = `
    :root {
      --ccem-titlebar-height: 48px;
      --ccem-window-controls-width: 78px;
      --ccem-window-controls-size: 12px;
      --pele-radius: 8px;
    }
    .msg {
      font-size: 14px;
      margin-inline: -8px;
      padding: 0px 12px;
      max-width: min(420px, calc(100vw - 24px));
      border: 1px solid #ccc;
      box-shadow: 0 4px 16px rgba(0,0,0,0.1), inset 0 0.5px 0 0 #fff;
      backdrop-filter: blur(20px);
      background-image: url("icon-16px.png");
    }
    html[data-window='desktop-pet'] .pet {
      width: 120px;
    }
    @media (min-width: 1024px) {
      .msg { font-size: 16px; }
    }
  `;
  const appResult = await postcss([postcssZoomRem()]).process(css, {
    from: '/app/src/index.css',
  });
  assert.match(appResult.css, /--ccem-titlebar-height:\s*3rem/);
  assert.match(appResult.css, /--ccem-window-controls-width:\s*78px/);
  assert.match(appResult.css, /--ccem-window-controls-size:\s*12px/);
  assert.match(appResult.css, /--pele-radius:\s*0\.5rem/);
  assert.match(appResult.css, /font-size:\s*0\.875rem/);
  assert.match(appResult.css, /margin-inline:\s*-0\.5rem/);
  assert.match(appResult.css, /padding:\s*0px 0\.75rem/);
  assert.match(appResult.css, /max-width:\s*min\(26\.25rem,\s*calc\(100vw - 1\.5rem\)\)/);
  assert.match(appResult.css, /border:\s*1px solid #ccc/);
  assert.match(appResult.css, /0 0\.25rem 1rem rgba\(0,0,0,0\.1\),\s*inset 0 0\.5px 0 0 #fff/);
  assert.match(appResult.css, /backdrop-filter:\s*blur\(20px\)/);
  assert.match(appResult.css, /url\("icon-16px\.png"\)/);
  assert.match(appResult.css, /html\[data-window='desktop-pet'\]\s*\.pet\s*\{\s*width:\s*120px;\s*\}/);
  assert.match(appResult.css, /@media\s*\(min-width:\s*64rem\)/);

  const vendorResult = await postcss([postcssZoomRem()]).process('.xterm { font-size: 13px; }', {
    from: '/app/node_modules/@xterm/xterm/css/xterm.css',
  });
  assert.match(vendorResult.css, /font-size:\s*13px/);
});
