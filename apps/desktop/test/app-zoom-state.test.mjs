import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import postcss from 'postcss';
import ts from 'typescript';
import postcssZoomRem from '../postcss-zoom-rem.js';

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

function mountZoom({ stored = null, storageFails = false, nativeFails = false } = {}) {
  const nativeSetZoomCalls = [];
  const effects = [];
  const listeners = new Map();
  const zoomEvents = [];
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
    document: { documentElement },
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
        listeners.get(event.type)?.(event);
      },
    },
  };
  vm.runInNewContext(outputText, sandbox);
  const api = sandbox.exports;
  api.useZoom();
  const dispose = effects[0]();
  return {
    api,
    dispose,
    documentElement,
    listeners,
    nativeSetZoomCalls,
    readStored: () => stored,
    zoomEvents,
  };
}

test('mount resets native WebView zoom to 1x while applying stored root rem scale synchronously', async () => {
  const { api, documentElement, nativeSetZoomCalls, dispose, zoomEvents } = mountZoom({ stored: '0.8' });
  assert.deepEqual(nativeSetZoomCalls, [1]);
  assert.equal(api.readAppZoom(), 0.8);
  assert.equal(api.readNativeWebviewZoom(), 1);
  assert.equal(documentElement.style.fontSize, '12.8px');
  assert.equal(documentElement.style.getPropertyValue('--ccem-app-zoom'), '0.8');
  assert.equal(documentElement.dataset.appZoom, '0.8');
  assert.deepEqual(zoomEvents, [0.8]);
  await settleNativeZoom();
  assert.equal(api.readNativeWebviewZoom(), 1);
  dispose();
});

test('zoom scales cleanly up to 2.0x and resets inline font-size at 1.0x without touching native pageZoom', () => {
  const { api, documentElement, nativeSetZoomCalls, readStored, dispose } = mountZoom();
  assert.equal(documentElement.style.fontSize, '');
  assert.equal(documentElement.dataset.appZoom, undefined);

  for (let step = 1; step <= 12; step += 1) {
    api.dispatchAppZoomCommand('zoom_in');
  }
  assert.equal(api.readAppZoom(), 2);
  assert.equal(api.readNativeWebviewZoom(), 1);
  assert.equal(documentElement.style.fontSize, '32px');
  assert.equal(readStored(), '2');
  assert.deepEqual(nativeSetZoomCalls, [1], 'zoom steps must not invoke blurry native setPageZoom');

  api.dispatchAppZoomCommand('zoom_reset');
  assert.equal(api.readAppZoom(), 1);
  assert.equal(documentElement.style.fontSize, '');
  assert.equal(documentElement.dataset.appZoom, undefined);
  assert.equal(readStored(), null);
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

test('postcss-zoom-rem converts UI px lengths to rem while preserving hairlines, blur kernels, and window chrome', async () => {
  const css = `
    :root {
      --ccem-titlebar-height: 48px;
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
