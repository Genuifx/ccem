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
const bridgeKey = '__CCEM_BROWSER_PANEL_LIFECYCLE_TEST__';
const sourceExtensions = ['', '.ts', '.tsx', '.js', '.jsx', '.json'];
const indexExtensions = ['index.ts', 'index.tsx', 'index.js', 'index.jsx', 'index.json'];

async function resolveDesktopSource(importPath) {
  const basePath = path.join(desktopDir, 'src', importPath.slice(2));
  for (const extension of sourceExtensions) {
    const candidate = `${basePath}${extension}`;
    try {
      if ((await fs.stat(candidate)).isFile()) return candidate;
    } catch {
      // Try the next source extension.
    }
  }
  for (const filename of indexExtensions) {
    const candidate = path.join(basePath, filename);
    try {
      if ((await fs.stat(candidate)).isFile()) return candidate;
    } catch {
      // Try the next index filename.
    }
  }
  return null;
}

const browserPanelTestStubs = {
  name: 'ccem-browser-panel-lifecycle-stubs',
  setup(builder) {
    const virtual = (filter, pathName) => {
      builder.onResolve({ filter }, () => ({
        path: pathName,
        namespace: 'browser-panel-lifecycle-test',
      }));
    };

    virtual(/^@tauri-apps\/api\/core$/, 'tauri-core');
    virtual(/^@tauri-apps\/api\/event$/, 'tauri-event');
    virtual(/^@tauri-apps\/plugin-shell$/, 'tauri-shell');
    virtual(/^sonner$/, 'sonner');
    virtual(/^@\/locales$/, 'locales');
    virtual(/^@\/hooks\/useNativeBrowserSurfaceGeometrySync$/, 'geometry-sync');
    virtual(/^@\/hooks\/useZoom$/, 'zoom');
    virtual(/^@\/lib\/webcontentRecovery$/, 'webcontent-recovery');
    virtual(/^@\/lib\/nativeBrowserOverlay$/, 'native-browser-overlay');
    virtual(/^@\/lib\/lucide-react$/, 'icons');
    virtual(/^@\/components\/ui\/button$/, 'button');
    virtual(/^@\/components\/ui\/input$/, 'input');
    virtual(/^@\/components\/ui\/popover$/, 'popover');
    virtual(/^@\/components\/ui\/tooltip$/, 'tooltip');

    builder.onLoad(
      { filter: /.*/, namespace: 'browser-panel-lifecycle-test' },
      (args) => {
        const modules = {
          'tauri-core': `
            export function invoke(command, args) {
              return globalThis.${bridgeKey}.invoke(command, args);
            }
          `,
          'tauri-event': `
            export function listen(eventName, handler) {
              return globalThis.${bridgeKey}.listen(eventName, handler);
            }
          `,
          'tauri-shell': `
            export function open(url) {
              return globalThis.${bridgeKey}.openExternal(url);
            }
          `,
          sonner: `
            export const toast = {
              success(message) {
                globalThis.${bridgeKey}.toasts.push({ kind: 'success', message });
              },
              error(message) {
                globalThis.${bridgeKey}.toasts.push({ kind: 'error', message });
              },
            };
          `,
          locales: `
            export function useLocale() {
              return { t: globalThis.${bridgeKey}.translate };
            }
          `,
          'geometry-sync': `
            export function useNativeBrowserSurfaceGeometrySync(_frameRef, syncBounds, enabled = true) {
              globalThis.${bridgeKey}.React.useEffect(() => {
                if (!enabled) return;
                syncBounds();
                window.addEventListener('resize', syncBounds);
                return () => window.removeEventListener('resize', syncBounds);
              }, [enabled, syncBounds]);
            }
          `,
          'webcontent-recovery': `
            // This suite isolates the real Panel lifecycle. Recovery protocol and
            // metadata acknowledgement are exercised by the workspace recovery suite.
            export async function invokeBrowserCommand(command, args, prepare) {
              await globalThis.${bridgeKey}.beforeInvoke?.(command);
              return globalThis.${bridgeKey}.invoke(command, { ...args, ...prepare?.() });
            }
          `,
          'native-browser-overlay': `
            export function isNativeBrowserCompositionEnabled() { return globalThis.${bridgeKey}.compositionEnabled === true; }
            export function useNativeBrowserViewport() {}
            export async function waitForNativeBrowserModalSync() {
              if (isNativeBrowserCompositionEnabled()) await globalThis.${bridgeKey}.overlayModalGate?.();
            }
          `,
          zoom: `
            export const CCEM_ZOOM_STORAGE_KEY = 'ccem.test.zoom';
            export function readAppZoom() { return Number(window.localStorage.getItem(CCEM_ZOOM_STORAGE_KEY) || 1); }
            export function readNativeWebviewZoom() { return Number(window.localStorage.getItem(CCEM_ZOOM_STORAGE_KEY) || 1); }
          `,
          icons: `
            const icon = (name) => function TestIcon(props) {
              const React = globalThis.${bridgeKey}.React;
              return React.createElement('span', { ...props, 'data-icon': name });
            };
            export const ArrowLeft = icon('ArrowLeft');
            export const ArrowRight = icon('ArrowRight');
            export const Bot = icon('Bot');
            export const Copy = icon('Copy');
            export const ExternalLink = icon('ExternalLink');
            export const FileImage = icon('FileImage');
            export const FileJson = icon('FileJson');
            export const Files = icon('Files');
            export const Globe = icon('Globe');
            export const LoaderCircle = icon('LoaderCircle');
            export const PanelTopClose = icon('PanelTopClose');
            export const Pause = icon('Pause');
            export const Play = icon('Play');
            export const RefreshCw = icon('RefreshCw');
            export const ScrollText = icon('ScrollText');
            export const ShieldCheck = icon('ShieldCheck');
            export const Square = icon('Square');
            export const UserRound = icon('UserRound');
            export const X = icon('X');
          `,
          button: `
            export function Button({ asChild, children, ...props }) {
              const React = globalThis.${bridgeKey}.React;
              return React.createElement('button', props, children);
            }
          `,
          input: `
            export function Input(props) {
              const React = globalThis.${bridgeKey}.React;
              return React.createElement('input', props);
            }
          `,
          popover: `
            export function Popover({ children }) { return children; }
            export function PopoverTrigger({ children }) { return children; }
            export function PopoverContent() { return null; }
          `,
          tooltip: `
            export function Tooltip({ children }) { return children; }
            export function TooltipTrigger({ children }) { return children; }
            export function TooltipContent({ children }) {
              const React = globalThis.${bridgeKey}.React;
              return React.createElement('span', { 'data-tooltip-content': 'true' }, children);
            }
          `,
        };
        return {
          loader: 'js',
          contents: modules[args.path],
        };
      },
    );
  },
};

const desktopAliasPlugin = {
  name: 'ccem-browser-panel-lifecycle-alias',
  setup(builder) {
    builder.onResolve({ filter: /^@\// }, async (args) => {
      const resolved = await resolveDesktopSource(args.path);
      if (!resolved) {
        return { errors: [{ text: `Could not resolve ${args.path}` }] };
      }
      return { path: resolved };
    });
  },
};

async function importBrowserPanelHarness() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-browser-panel-lifecycle-'));
  const outputPath = path.join(tempDir, 'browser-panel-lifecycle-harness.cjs');
  await build({
    stdin: {
      contents: `
        import React, { act } from 'react';
        import { createRoot } from 'react-dom/client';
        import { BrowserPanel } from '@/components/workspace/BrowserPanel';
        export { createBrowserActivationController } from '@/components/workspace/browserActivation';
        import { nativeSurfaceOcclusionStore } from '@/lib/nativeSurfaceOcclusionStore';

        const translators = {
          zh: (key) => 'zh:' + key,
          en: (key) => 'en:' + key,
        };

        export function mountBrowserPanel(container, initialProps, options = {}) {
          const root = createRoot(container);
          globalThis.${bridgeKey}.React = React;
          const render = (nextProps) => {
            const { locale, ...panelProps } = nextProps;
            globalThis.${bridgeKey}.translate = translators[locale];
            act(() => {
              const panel = <BrowserPanel {...panelProps} />;
              root.render(options.strictMode ? <React.StrictMode>{panel}</React.StrictMode> : panel);
            });
          };
          render(initialProps);
          return {
            render,
            unmount() {
              act(() => root.unmount());
            },
          };
        }

        export async function flushEffects() {
          // Initial geometry schedules a frame, then commits viewport state, then
          // starts acquisition and its state/control effects. Drain each React
          // commit boundary without waiting on intentionally blocked IPC gates.
          for (let turn = 0; turn < 3; turn += 1) {
            await act(async () => {
              await Promise.resolve();
              await new Promise((resolve) => setTimeout(resolve, 0));
              await Promise.resolve();
            });
          }
        }

        export function click(element) {
          act(() => element.click());
        }

        export function changeInput(element, value) {
          act(() => {
            const setter = Object.getOwnPropertyDescriptor(
              element.ownerDocument.defaultView.HTMLInputElement.prototype,
              'value',
            ).set;
            setter.call(element, value);
            element.dispatchEvent(new element.ownerDocument.defaultView.Event('input', { bubbles: true }));
          });
        }

        export function submit(form) {
          act(() => form.dispatchEvent(new form.ownerDocument.defaultView.Event('submit', {
            bubbles: true,
            cancelable: true,
          })));
        }

        export function emitBrowserState(bridge, leaseId, generation, snapshot) {
          act(() => bridge.emitBrowserState(leaseId, generation, snapshot));
        }

        export async function acquireNativeSurfaceOcclusion() {
          let lease;
          await act(async () => {
            lease = nativeSurfaceOcclusionStore.acquire();
            await lease.ready;
          });
          return {
            async release() {
              await act(async () => lease.release());
            },
          };
        }
      `,
      resolveDir: desktopDir,
      sourcefile: 'browser-panel-lifecycle-harness.tsx',
      loader: 'tsx',
    },
    outfile: outputPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    jsx: 'automatic',
    plugins: [browserPanelTestStubs, desktopAliasPlugin],
    define: {
      'process.env.NODE_ENV': '"test"',
    },
    logLevel: 'silent',
  });
  return {
    harness: await import(pathToFileURL(outputPath).href),
    tempDir,
  };
}

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/',
  });
  const { window } = dom;
  const expose = (name, value) => {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value,
    });
  };
  const requestAnimationFrame = (callback) => {
    const handle = setTimeout(() => callback(Date.now()), 0);
    return handle;
  };
  const cancelAnimationFrame = (handle) => clearTimeout(handle);
  class TestMessageChannel {
    constructor() {
      this.port1 = {
        onmessage: null,
        close() {},
        start() {},
        unref() {},
      };
      this.port2 = {
        close() {},
        start() {},
        unref() {},
        postMessage: (data) => {
          queueMicrotask(() => this.port1.onmessage?.({ data }));
        },
      };
    }
  }

  expose('window', window);
  expose('self', window);
  expose('document', window.document);
  expose('navigator', window.navigator);
  expose('localStorage', window.localStorage);
  expose('Node', window.Node);
  expose('Element', window.Element);
  expose('HTMLElement', window.HTMLElement);
  expose('Event', window.Event);
  expose('CustomEvent', window.CustomEvent);
  expose('DOMRect', window.DOMRect);
  expose('getComputedStyle', window.getComputedStyle.bind(window));
  expose('requestAnimationFrame', requestAnimationFrame);
  expose('cancelAnimationFrame', cancelAnimationFrame);
  expose('MessageChannel', TestMessageChannel);
  expose('IS_REACT_ACT_ENVIRONMENT', true);

  Object.defineProperty(window, 'requestAnimationFrame', {
    configurable: true,
    value: requestAnimationFrame,
  });
  Object.defineProperty(window, 'cancelAnimationFrame', {
    configurable: true,
    value: cancelAnimationFrame,
  });
  Object.defineProperty(window.HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value() {
      return new window.DOMRect(0, 0, 720, 480);
    },
  });

  return dom;
}

function createBridge({
  acquireSnapshot = {},
  acquireSnapshots = null,
  acquireSurfaceIds = null,
  navigationActionSnapshots = {},
  syncGate = null,
} = {}) {
  let loginGeneration = 0;
  let loginServerSequence = 100;
  const loginControls = new Map();
  const calls = [];
  const listeners = new Map();
  const bridge = {
    calls,
    toasts: [],
    translate: (key) => `zh:${key}`,
    async listen(eventName, handler) {
      calls.push({ command: `listen:${eventName}`, args: { handler } });
      const eventListeners = listeners.get(eventName) ?? new Set();
      eventListeners.add(handler);
      listeners.set(eventName, eventListeners);
      return () => eventListeners.delete(handler);
    },
    emitBrowserState(leaseId, generation, snapshot) {
      if (snapshot.control !== undefined) loginControls.set(leaseId, snapshot.control);
      const payload = {
        lease_id: leaseId,
        generation,
        client_revision: 0,
        server_sequence: ++loginServerSequence,
        backend: 'login',
        cause: 'test',
        snapshot,
      };
      for (const handler of listeners.get('browser_surface_state_changed') ?? []) {
        handler({ payload });
      }
    },
    async openExternal(url) {
      calls.push({ command: 'open_external', args: { url } });
    },
    async invoke(command, args = {}) {
      calls.push({ command, args });
      switch (command) {
        case 'browser_surface_acquire': {
          loginGeneration += 1;
          const indexedAcquireSnapshot = acquireSnapshots?.[loginGeneration - 1]
            ?? acquireSnapshot;
          const snapshot = {
            url: args.initialUrl ?? null,
            title: 'Login',
            visible: false,
            loading: false,
            error: null,
            lifecycle: 'ready',
            control: 'user',
            auto_handoff: true,
            paused: false,
            profile_id: 'shared-profile',
            session_status: 'running',
            recovery_states: [],
            popup_active: false,
            popup_url: null,
            popup_title: null,
            popup_loading: false,
            popup_error: null,
            ...indexedAcquireSnapshot,
          };
          loginControls.set(`lease-${loginGeneration}`, snapshot.control);
          return {
            lease_id: `lease-${loginGeneration}`,
            generation: loginGeneration,
            surface_id: acquireSurfaceIds?.[loginGeneration - 1]
              ?? `surface-${loginGeneration}`,
            client_revision: args.clientRevision,
            server_sequence: loginGeneration,
            backend: 'login',
            profile_id: 'shared-profile',
            snapshot,
          };
        }
        case 'browser_surface_sync':
          if (syncGate) await syncGate;
          return undefined;
        case 'browser_surface_release':
        case 'browser_surface_navigate':
          return undefined;
        case 'browser_surface_navigation_action':
          return {
            lease_id: args.leaseId,
            generation: args.generation,
            server_sequence: ++loginServerSequence,
            snapshot: {
              lifecycle: 'ready',
              loading: false,
              session_status: 'running',
              popup_active: false,
              ...(navigationActionSnapshots[args.action] ?? {}),
            },
          };
        case 'browser_surface_control': {
          const previousControl = loginControls.get(args.leaseId) ?? 'user';
          const nextControl = args.action === 'handoff'
            ? 'agent'
            : args.action === 'takeover'
              ? 'user'
              : args.action === 'occlude' && previousControl === 'agent'
                ? 'paused'
                : previousControl;
          loginControls.set(args.leaseId, nextControl);
          const responseSequence = ++loginServerSequence;
          return {
            lease_id: args.leaseId,
            generation: args.generation,
            server_sequence: responseSequence,
            snapshot: {
              lifecycle: 'ready',
              control: nextControl,
              auto_handoff: args.action === 'handoff'
                ? true
                : args.action === 'takeover'
                  ? false
                  : undefined,
              paused: nextControl === 'paused',
              session_status: 'running',
              recovery_states: [],
              popup_active: false,
            },
          };
        }
        default:
          throw new Error(`Unexpected BrowserPanel command: ${command}`);
      }
    },
  };
  Object.defineProperty(globalThis, bridgeKey, {
    configurable: true,
    writable: true,
    value: bridge,
  });
  return bridge;
}

function callsFor(bridge, command) {
  return bridge.calls.filter((call) => call.command === command);
}

test('a restored hidden panel waits for positive bounds and reconnects without recreating on later visibility changes', async (t) => {
  const dom = installDom();
  // An off-Space main WebContent can have valid layout while animation frames
  // are suspended. Acquisition must not wait for a frame to be delivered.
  const suspendedAnimationFrame = () => 0;
  globalThis.requestAnimationFrame = suspendedAnimationFrame;
  Object.defineProperty(dom.window, 'requestAnimationFrame', { configurable: true, value: suspendedAnimationFrame });
  const bridge = createBridge({
    acquireSurfaceIds: ['retained-cef-surface'],
    acquireSnapshot: { url: 'https://retained.example.test/', title: 'Retained page' },
  });
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  let mounted;
  t.after(async () => {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });
  // Model the browser's real display:none geometry. The shared suite fixture
  // normally gives every frame positive bounds, including hidden frames.
  Object.defineProperty(dom.window.HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value() {
      return new dom.window.DOMRect(0, 0,
        container.style.display === 'none' ? 0 : 720,
        container.style.display === 'none' ? 0 : 480);
    },
  });
  const invoke = bridge.invoke;
  bridge.invoke = async (command, args) => {
    if (command === 'browser_surface_acquire') {
      assert.ok(args.viewport.width > 0 && args.viewport.height > 0, 'native acquire rejects zero-size bounds');
    }
    return invoke(command, args);
  };
  const props = {
    locale: 'zh', backend: 'login', sessionId: 'runtime:restored-hidden:3',
    workingDir: '/workspace', profileMode: 'default', presentationRevision: 1,
    isActiveSurface: false, surfaceOccluded: true, onClose() {},
  };
  container.style.display = 'none';
  mounted = harness.mountBrowserPanel(container, props);
  await harness.flushEffects();
  await harness.flushEffects();
  assert.equal(callsFor(bridge, 'browser_surface_acquire').length, 0,
    'hydrating a hidden panel must not acquire with zero-size bounds');
  assert.equal(callsFor(bridge, 'browser_surface_release').length, 0);

  container.style.display = 'block';
  mounted.render({ ...props, isActiveSurface: true, surfaceOccluded: false, presentationRevision: 2 });
  await harness.flushEffects();
  await harness.flushEffects();
  assert.equal(container.querySelector('aside').dataset.ccemBrowserLifecycle, 'ready');
  assert.equal(callsFor(bridge, 'browser_surface_acquire').length, 1);
  assert.ok(container.textContent.includes('https://retained.example.test/'));
  assert.ok(callsFor(bridge, 'browser_surface_sync').some(call => call.args.visible === true));

  container.style.display = 'none';
  mounted.render({ ...props, presentationRevision: 3 });
  await harness.flushEffects();
  container.style.display = 'block';
  mounted.render({ ...props, isActiveSurface: true, surfaceOccluded: false, presentationRevision: 4 });
  await harness.flushEffects();
  await harness.flushEffects();
  assert.equal(callsFor(bridge, 'browser_surface_acquire').length, 1,
    'only the initial usable geometry may trigger acquisition');
  assert.equal(callsFor(bridge, 'browser_surface_release').length, 0);
  assert.equal(callsFor(bridge, 'browser_surface_sync').at(-1).args.visible, true);
});

test('the acquire retry button remeasures resized bounds while reconnecting the same panel identity', async (t) => {
  const dom = installDom();
  const bridge = createBridge({ acquireSnapshot: { url: 'https://retained.example.test/' } });
  const invoke = bridge.invoke;
  let fail = true;
  bridge.invoke = async (command, args) => {
    if (command === 'browser_surface_acquire' && fail) {
      fail = false;
      bridge.calls.push({ command, args });
      throw new Error('Transient acquisition failure');
    }
    return invoke(command, args);
  };
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  let mounted;
  t.after(async () => {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });
  const sessionId = 'runtime:recoverable-acquire:3';
  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh', backend: 'login', sessionId,
    workingDir: '/workspace', profileMode: 'default', presentationRevision: 1,
    isActiveSurface: true, surfaceOccluded: false, onClose() {},
  });
  await harness.flushEffects();
  await harness.flushEffects();
  assert.equal(container.querySelector('aside').dataset.ccemBrowserLifecycle, 'failed');
  const retry = container.querySelector('[data-ccem-browser-retry="true"]');
  assert.ok(retry, 'failed acquisition exposes a usable retry gesture');
  const resizedBounds = { x: 300, y: 100, width: 500, height: 400 };
  Object.defineProperty(container.querySelector('[data-ccem-browser-frame]'), 'getBoundingClientRect', {
    value: () => new window.DOMRect(resizedBounds.x, resizedBounds.y, resizedBounds.width, resizedBounds.height),
  });
  harness.click(retry);
  await harness.flushEffects();
  await harness.flushEffects();
  assert.equal(container.querySelector('aside').dataset.ccemBrowserLifecycle, 'ready');
  assert.equal(container.querySelector('[data-ccem-browser-retry="true"]'), null);
  assert.deepEqual(callsFor(bridge, 'browser_surface_acquire').map(call => call.args.panelSessionId), [sessionId, sessionId]);
  assert.deepEqual(callsFor(bridge, 'browser_surface_acquire').at(-1).args.viewport, resizedBounds,
    'retry must not reuse the dimensions captured before the failure');
  assert.equal(callsFor(bridge, 'browser_surface_release').length, 0,
    'retrying an unacquired panel must not close its retained runtime');
});

test('cold acquire reads current bounds after asynchronous listener setup', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const listen = bridge.listen;
  let allowListener;
  const listenerGate = new Promise(resolve => { allowListener = resolve; });
  bridge.listen = async (...args) => {
    await listenerGate;
    return listen(...args);
  };
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  let mounted;
  t.after(async () => {
    allowListener();
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });
  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh', backend: 'login', sessionId: 'runtime:cold-geometry:1',
    workingDir: '/workspace', profileMode: 'default', presentationRevision: 1,
    isActiveSurface: true, surfaceOccluded: false, onClose() {},
  });
  await harness.flushEffects();
  assert.equal(callsFor(bridge, 'browser_surface_acquire').length, 0);
  Object.defineProperty(container.querySelector('[data-ccem-browser-frame]'), 'getBoundingClientRect', {
    value: () => new window.DOMRect(300, 100, 500, 400),
  });
  allowListener();
  await harness.flushEffects();
  await harness.flushEffects();
  assert.deepEqual(callsFor(bridge, 'browser_surface_acquire')[0].args.viewport, {
    x: 300, y: 100, width: 500, height: 400,
  }, 'initial layout is only a readiness signal, not an immutable acquire rectangle');
  assert.equal(container.querySelector('aside').dataset.ccemBrowserLifecycle, 'ready');
});

async function mountGeometryPanel(t, bridge) {
  const dom = installDom();
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  let closed = false;
  const mounted = harness.mountBrowserPanel(container, {
    locale: 'zh', backend: 'login', sessionId: 'runtime:geometry-recovery:1',
    workingDir: '/workspace', profileMode: 'default', presentationRevision: 1,
    isActiveSurface: true, surfaceOccluded: false, onClose() {},
  });
  const close = () => { if (!closed) { mounted.unmount(); closed = true; } };
  t.after(async () => {
    close();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });
  const settle = async (predicate) => {
    for (let i = 0; i < 80; i++) {
      await harness.flushEffects();
      if (predicate()) return;
    }
    assert.fail('geometry state did not settle');
  };
  return { harness, container, close, settle };
}

test('geometry races retry with current dimensions and increasing revisions before becoming ready', async t => {
  const bridge = createBridge();
  const invoke = bridge.invoke;
  const attempts = [];
  bridge.invoke = async (command, args) => {
    if (command === 'browser_surface_acquire') {
      attempts.push(args);
      if (attempts.length < 3) throw new Error('CEF_VIEWPORT_NOT_READY: parent is resizing');
    }
    return invoke(command, args);
  };
  const { container, settle } = await mountGeometryPanel(t, bridge);
  Object.defineProperty(container.querySelector('[data-ccem-browser-frame]'), 'getBoundingClientRect', {
    value: () => new window.DOMRect(100, 80, attempts.length ? 400 : 720, 300),
  });
  await settle(() => container.querySelector('aside').dataset.ccemBrowserLifecycle === 'ready');
  assert.equal(attempts.length, 3);
  assert.equal(attempts[0].viewport.width, 720);
  assert.equal(attempts[2].viewport.width, 400);
  assert.ok(attempts.every((args, i) => i === 0 || args.clientRevision > attempts[i - 1].clientRevision));
  assert.equal(container.querySelector('[data-ccem-browser-retry]'), null);
  assert.equal(callsFor(bridge, 'browser_surface_release').length, 0);
});

for (const [message, expectedAttempts] of [
  ['CEF_VIEWPORT_NOT_READY: persistent layout failure', 3],
  ['Login Browser profile is locked', 1],
]) {
  test(`acquisition stays bounded and actionable: ${message}`, async t => {
    const bridge = createBridge();
    const invoke = bridge.invoke;
    let attempts = 0;
    bridge.invoke = async (command, args) => {
      if (command === 'browser_surface_acquire') { attempts++; throw new Error(message); }
      return invoke(command, args);
    };
    const { container, harness, settle } = await mountGeometryPanel(t, bridge);
    await settle(() => container.querySelector('aside').dataset.ccemBrowserLifecycle === 'failed');
    window.dispatchEvent(new window.Event('resize'));
    await harness.flushEffects();
    assert.equal(attempts, expectedAttempts, 'resize must not turn a persistent failure into an infinite retry loop');
    assert.ok(container.querySelector('[data-ccem-browser-retry]'));
    assert.ok(container.textContent.includes(message));
  });
}

test('a panel hidden during the metadata wait defers acquisition until real layout returns', async t => {
  const bridge = createBridge();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  bridge.beforeInvoke = command => command === 'browser_surface_acquire' ? gate : undefined;
  const { container, harness, settle } = await mountGeometryPanel(t, bridge);
  await harness.flushEffects();
  let hidden = true;
  Object.defineProperty(container.querySelector('[data-ccem-browser-frame]'), 'getBoundingClientRect', {
    value: () => new window.DOMRect(0, 0, hidden ? 0 : 400, hidden ? 0 : 300),
  });
  release();
  await harness.flushEffects();
  assert.equal(callsFor(bridge, 'browser_surface_acquire').length, 0);
  assert.equal(container.querySelector('[data-ccem-browser-retry]'), null);
  hidden = false;
  window.dispatchEvent(new window.Event('resize'));
  await settle(() => container.querySelector('aside').dataset.ccemBrowserLifecycle === 'ready');
  assert.equal(callsFor(bridge, 'browser_surface_acquire').length, 1);
  assert.equal(callsFor(bridge, 'browser_surface_acquire')[0].args.viewport.width, 400);
});

test('unmount during the final acknowledgement cancels acquisition before allocating CEF', async t => {
  const bridge = createBridge();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  bridge.beforeInvoke = command => command === 'browser_surface_acquire' ? gate : undefined;
  const { harness, close } = await mountGeometryPanel(t, bridge);
  await harness.flushEffects();
  close();
  release();
  await harness.flushEffects();
  assert.equal(callsFor(bridge, 'browser_surface_acquire').length, 0);
  assert.equal(callsFor(bridge, 'browser_surface_release').length, 0);
});

test('Login locale changes retain its lease until the panel actually unmounts', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const initialProps = {
    locale: 'zh',
    backend: 'login',
    sessionId: 'runtime:a:2',
    defaultUrl: 'https://accounts.example.test',
    presentationRevision: 10,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  };
  mounted = harness.mountBrowserPanel(container, initialProps);
  await harness.flushEffects();
  await harness.flushEffects();
  assert.equal(callsFor(bridge, 'browser_surface_acquire').length, 1);
  assert.equal(callsFor(bridge, 'browser_surface_release').length, 0);
  for (const key of ['browserBack', 'browserForward', 'browserReload']) {
    assert.ok(container.querySelector(`button[aria-label="zh:workspace.${key}"]`));
    assert.ok([...container.querySelectorAll('[data-tooltip-content="true"]')]
      .some((tooltip) => tooltip.textContent === `zh:workspace.${key}`));
  }

  mounted.render({
    ...initialProps,
    locale: 'en',
  });
  await harness.flushEffects();
  await harness.flushEffects();

  assert.equal(
    callsFor(bridge, 'browser_surface_acquire').length,
    1,
    'changing the translator identity must not reacquire Login',
  );
  assert.equal(
    callsFor(bridge, 'browser_surface_release').length,
    0,
    'changing the translator identity must not close Login',
  );
  for (const key of ['browserBack', 'browserForward', 'browserReload']) {
    assert.ok(container.querySelector(`button[aria-label="en:workspace.${key}"]`));
    assert.ok([...container.querySelectorAll('[data-tooltip-content="true"]')]
      .some((tooltip) => tooltip.textContent === `en:workspace.${key}`));
  }

  mounted.unmount();
  mounted = null;
  await harness.flushEffects();
  const releases = callsFor(bridge, 'browser_surface_release');
  assert.equal(releases.length, 1, 'real unmount must close the exact Login lease');
  assert.equal(releases[0].args.disposition, 'close');
});

test('browser action failures toast without replacing the page with an inline error', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const invoke = bridge.invoke.bind(bridge);
  bridge.invoke = async (command, args) => {
    if (command === 'browser_surface_navigation_action') {
      throw new Error('reload failed');
    }
    return invoke(command, args);
  };
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:action-error:browser:1',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  });
  await harness.flushEffects();
  await harness.flushEffects();

  const reload = container.querySelector('button[aria-label="zh:workspace.browserReload"]');
  assert.ok(reload);
  harness.click(reload);
  await harness.flushEffects();
  await harness.flushEffects();

  assert.deepEqual(bridge.toasts, [{ kind: 'error', message: 'Error: reload failed' }]);
  assert.doesNotMatch(container.textContent, /reload failed/);
});

test('acquire failures stay inline and do not duplicate as a toast', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:acquire-error:browser:1',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '',
    profileMode: 'default',
  });
  await harness.flushEffects();

  assert.match(container.textContent, /zh:workspace\.browserSurfaceUnavailable/);
  assert.deepEqual(bridge.toasts, []);
  assert.equal(callsFor(bridge, 'browser_surface_acquire').length, 0);
});

test('a fresh snapshot clears omitted recovery state and its derived inline error', async (t) => {
  const dom = installDom();
  const bridge = createBridge({
    acquireSnapshot: { recovery_states: ['renderer_process_terminated'] },
  });
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:recovery-cleared:browser:1',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  });
  await harness.flushEffects();
  await harness.flushEffects();

  const panel = container.querySelector('[data-ccem-browser-panel="true"]');
  assert.ok(panel);
  assert.equal(panel.getAttribute('data-ccem-browser-recovery'), 'renderer_process_terminated');
  assert.match(container.textContent, /zh:workspace\.browserRecoveryRendererStopped/);
  const recoveryStatus = container.querySelector('[data-ccem-browser-recovery-status="attention"]');
  assert.ok(recoveryStatus, 'a retained recovery state must surface through the address bar');
  assert.ok(recoveryStatus.closest('[data-ccem-browser-navigation="true"]'),
    'the recovery hint is an on-demand element inside the navigation toolbar');

  harness.emitBrowserState(bridge, 'lease-1', 1, { lifecycle: 'ready' });
  await harness.flushEffects();

  assert.equal(panel.getAttribute('data-ccem-browser-recovery'), 'none');
  assert.doesNotMatch(container.textContent, /zh:workspace\.browserRecoveryRendererStopped/);
  assert.equal(container.querySelector('[data-ccem-browser-recovery-status]'), null,
    'the recovery hint must disappear once no state needs reporting');
});

test('a stopped page reopens in place at its last address and releases the dead lease first', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  let mounted;
  t.after(async () => {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });
  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:reopen:browser:1',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  });
  await harness.flushEffects();
  await harness.flushEffects();
  assert.equal(container.querySelector('[data-ccem-browser-retry="true"]'), null);

  harness.emitBrowserState(bridge, 'lease-1', 1, {
    lifecycle: 'failed',
    url: 'https://accounts.example.test/last',
    recovery_states: ['renderer_process_terminated'],
  });
  await harness.flushEffects();
  const reopen = container.querySelector('[data-ccem-browser-retry="true"]');
  assert.equal(reopen?.textContent, 'zh:workspace.browserReopen');
  harness.click(reopen);
  await harness.flushEffects();
  await harness.flushEffects();

  const order = bridge.calls
    .filter(({ command }) => ['browser_surface_acquire', 'browser_surface_release'].includes(command))
    .map(({ command, args }) => [command, args.leaseId ?? args.initialUrl]);
  assert.deepEqual(order.slice(1), [
    ['browser_surface_release', 'lease-1'],
    ['browser_surface_acquire', 'https://accounts.example.test/last'],
  ]);
  assert.equal(container.querySelector('[data-ccem-browser-retry="true"]'), null);
});

test('address bar navigation actions use exact lease state and authoritative capabilities', async (t) => {
  const dom = installDom();
  const bridge = createBridge({
    acquireSnapshot: {
      url: null,
      can_go_back: false,
      can_go_forward: false,
    },
    navigationActionSnapshots: {
      back: {
        url: 'https://accounts.example.test/start',
        can_go_back: false,
        can_go_forward: true,
      },
      forward: {
        url: 'https://accounts.example.test/next',
        can_go_back: true,
        can_go_forward: false,
      },
      reload: {
        url: 'https://accounts.example.test/next',
        can_go_back: true,
        can_go_forward: false,
      },
    },
  });
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:navigation:browser:1',
    defaultUrl: 'https://accounts.example.test/next',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  });
  await harness.flushEffects();
  await harness.flushEffects();

  const navigation = container.querySelector('[data-ccem-browser-navigation="true"]');
  assert.ok(navigation);
  assert.deepEqual(
    [...navigation.querySelectorAll('button')].map((button) => button.getAttribute('aria-label')),
    [
      'zh:workspace.browserBack',
      'zh:workspace.browserForward',
      'zh:workspace.browserReload',
      'zh:workspace.browserOpenExternal',
      'zh:workspace.browserUrl',
      'zh:loginBrowserControl.handoffAgent',
    ],
    'browser navigation controls must precede External, URL, and the single Agent toggle; the side panel owns closing',
  );

  const button = (key) => navigation.querySelector(`button[aria-label="zh:workspace.${key}"]`);
  assert.equal(button('browserBack')?.disabled, true);
  assert.equal(button('browserForward')?.disabled, true);
  assert.equal(button('browserReload')?.disabled, false);
  harness.click(button('browserBack'));
  harness.click(button('browserForward'));
  assert.equal(callsFor(bridge, 'browser_surface_navigation_action').length, 0);

  harness.emitBrowserState(bridge, 'lease-1', 1, {
    control: 'agent',
    can_go_back: true,
    can_go_forward: true,
  });
  await harness.flushEffects();
  assert.equal(button('browserBack')?.disabled, true);
  assert.equal(button('browserForward')?.disabled, true);
  assert.equal(button('browserReload')?.disabled, true);
  const urlDisplay = navigation.querySelector('[data-ccem-browser-url-display="true"]');
  assert.ok(urlDisplay);
  assert.equal(urlDisplay.disabled, true, 'manual URL navigation requires User control');
  harness.click(button('browserReload'));
  harness.click(urlDisplay);
  assert.equal(callsFor(bridge, 'browser_surface_navigation_action').length, 0);
  assert.equal(navigation.querySelector('[data-ccem-browser-url-input="true"]'), null);

  harness.emitBrowserState(bridge, 'lease-1', 1, {
    control: 'user',
    can_go_back: true,
    can_go_forward: true,
  });
  await harness.flushEffects();
  assert.equal(button('browserBack')?.disabled, false);
  assert.equal(button('browserForward')?.disabled, false);

  harness.click(button('browserBack'));
  harness.click(button('browserBack'));
  assert.equal(button('browserBack')?.disabled, true, 'busy state disables Back immediately');
  assert.equal(button('browserForward')?.disabled, true, 'busy state disables Forward immediately');
  assert.equal(button('browserReload')?.disabled, true, 'busy state disables Reload immediately');
  await harness.flushEffects();
  await harness.flushEffects();
  assert.equal(button('browserBack')?.disabled, true);
  assert.equal(button('browserForward')?.disabled, false);

  harness.click(button('browserForward'));
  await harness.flushEffects();
  await harness.flushEffects();
  assert.equal(button('browserBack')?.disabled, false);
  assert.equal(button('browserForward')?.disabled, true);

  harness.click(button('browserReload'));
  await harness.flushEffects();
  await harness.flushEffects();

  const actionCalls = callsFor(bridge, 'browser_surface_navigation_action');
  assert.deepEqual(
    actionCalls.map(({ args }) => ({
      leaseId: args.leaseId,
      generation: args.generation,
      action: args.action,
    })),
    [
      { leaseId: 'lease-1', generation: 1, action: 'back' },
      { leaseId: 'lease-1', generation: 1, action: 'forward' },
      { leaseId: 'lease-1', generation: 1, action: 'reload' },
    ],
  );
  assert.ok(actionCalls.every(({ args }, index) => (
    index === 0 || args.clientRevision > actionCalls[index - 1].args.clientRevision
  )), 'navigation actions must retain monotonically increasing client revisions');

  const assertHistoryDisabled = () => {
    assert.equal(button('browserBack')?.disabled, true);
    assert.equal(button('browserForward')?.disabled, true);
  };
  harness.emitBrowserState(bridge, 'lease-1', 1, { lifecycle: 'ready', loading: true });
  await harness.flushEffects();
  assertHistoryDisabled();
  assert.equal(button('browserReload'), null);
  assert.equal(
    button('browserStopLoading')?.disabled,
    true,
    'Stop stays disabled until native lifecycle and loading state both agree',
  );
  harness.emitBrowserState(bridge, 'lease-1', 1, { lifecycle: 'loading', loading: true });
  await harness.flushEffects();
  const stop = button('browserStopLoading');
  assert.ok(stop);
  assert.equal(stop.disabled, false);
  assert.ok([...navigation.querySelectorAll('[data-tooltip-content="true"]')]
    .some((tooltip) => tooltip.textContent === 'zh:workspace.browserStopLoading'));
  harness.click(stop);
  assert.equal(stop.disabled, true, 'busy state disables Stop immediately');
  await harness.flushEffects();
  await harness.flushEffects();
  assert.equal(button('browserStopLoading'), null);
  assert.equal(button('browserReload')?.disabled, false);
  assert.deepEqual(
    callsFor(bridge, 'browser_surface_navigation_action').map(({ args }) => args.action),
    ['back', 'forward', 'reload', 'stop'],
  );

  harness.emitBrowserState(bridge, 'lease-1', 1, { loading: false, lifecycle: 'loading' });
  await harness.flushEffects();
  assertHistoryDisabled();
  assert.equal(button('browserReload')?.disabled, true);
  harness.emitBrowserState(bridge, 'lease-1', 1, {
    lifecycle: 'ready',
    popup_active: true,
  });
  await harness.flushEffects();
  assertHistoryDisabled();
  assert.equal(button('browserReload')?.disabled, true);
  harness.emitBrowserState(bridge, 'lease-1', 1, {
    popup_active: false,
    session_status: 'closing',
  });
  await harness.flushEffects();
  assertHistoryDisabled();
  assert.equal(button('browserReload')?.disabled, true);
  harness.click(button('browserReload'));
  assert.equal(callsFor(bridge, 'browser_surface_navigation_action').length, 4);
});

test('a queued navigation action silently supersedes after its surface becomes inactive', async (t) => {
  const dom = installDom();
  let releaseSync;
  const syncGate = new Promise((resolve) => {
    releaseSync = resolve;
  });
  const bridge = createBridge({
    acquireSnapshot: { can_go_back: true, can_go_forward: true },
    syncGate,
  });
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    releaseSync?.();
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const props = {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:navigation-race:browser:1',
    defaultUrl: 'https://accounts.example.test',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  };
  mounted = harness.mountBrowserPanel(container, props);
  await harness.flushEffects();
  assert.ok(callsFor(bridge, 'browser_surface_sync').length >= 1);

  const back = container.querySelector('button[aria-label="zh:workspace.browserBack"]');
  assert.ok(back);
  assert.equal(back.disabled, false);
  harness.click(back);
  mounted.render({
    ...props,
    isActiveSurface: false,
    surfaceOccluded: true,
    presentationRevision: 2,
  });
  await harness.flushEffects();
  releaseSync();
  await harness.flushEffects();
  await harness.flushEffects();

  assert.equal(
    callsFor(bridge, 'browser_surface_navigation_action').length,
    0,
    'the queued action must revalidate current active and occlusion state before invoking IPC',
  );
  assert.deepEqual(bridge.toasts, [], 'superseded navigation must remain silent');
});

test('a queued navigation action silently supersedes when the page starts loading', async (t) => {
  const dom = installDom();
  let releaseSync;
  const syncGate = new Promise((resolve) => {
    releaseSync = resolve;
  });
  const bridge = createBridge({
    acquireSnapshot: { can_go_back: true, can_go_forward: true },
    syncGate,
  });
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    releaseSync?.();
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:navigation-loading-race:browser:1',
    defaultUrl: 'https://accounts.example.test',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  });
  await harness.flushEffects();

  const back = container.querySelector('button[aria-label="zh:workspace.browserBack"]');
  assert.ok(back);
  assert.equal(back.disabled, false);
  harness.click(back);
  harness.emitBrowserState(bridge, 'lease-1', 1, {
    lifecycle: 'loading',
    loading: true,
  });
  await harness.flushEffects();
  releaseSync();
  await harness.flushEffects();
  await harness.flushEffects();

  assert.equal(
    callsFor(bridge, 'browser_surface_navigation_action').length,
    0,
    'a queued action must revalidate authoritative loading state before invoking IPC',
  );
  assert.deepEqual(bridge.toasts, [], 'loading-state supersede must remain silent');
});

test('a queued Stop silently supersedes after loading has already finished', async (t) => {
  const dom = installDom();
  let releaseSync;
  const syncGate = new Promise((resolve) => {
    releaseSync = resolve;
  });
  const bridge = createBridge({
    acquireSnapshot: { lifecycle: 'loading', loading: true },
    syncGate,
  });
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    releaseSync?.();
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:stop-loading-race:browser:1',
    defaultUrl: 'https://accounts.example.test',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  });
  await harness.flushEffects();

  const stop = container.querySelector(
    'button[aria-label="zh:workspace.browserStopLoading"]',
  );
  assert.ok(stop);
  assert.equal(stop.disabled, false);
  harness.click(stop);
  harness.emitBrowserState(bridge, 'lease-1', 1, {
    lifecycle: 'ready',
    loading: false,
  });
  await harness.flushEffects();
  releaseSync();
  await harness.flushEffects();
  await harness.flushEffects();

  assert.equal(
    callsFor(bridge, 'browser_surface_navigation_action').length,
    0,
    'queued Stop must revalidate that this exact lease is still loading',
  );
  assert.deepEqual(bridge.toasts, []);
});

test('a superseded queued URL keeps the newer authoritative browser URL', async (t) => {
  const dom = installDom();
  let releaseSync;
  const syncGate = new Promise((resolve) => {
    releaseSync = resolve;
  });
  const bridge = createBridge({
    acquireSnapshot: { url: 'https://accounts.example.test/a' },
    syncGate,
  });
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    releaseSync?.();
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:url-race:browser:1',
    defaultUrl: 'https://accounts.example.test/a',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  });
  await harness.flushEffects();

  const display = container.querySelector('[data-ccem-browser-url-display="true"]');
  assert.ok(display);
  harness.click(display);
  const input = container.querySelector('[data-ccem-browser-url-input="true"]');
  assert.ok(input);
  harness.changeInput(input, 'https://accounts.example.test/c');
  harness.submit(input.closest('form'));

  harness.emitBrowserState(bridge, 'lease-1', 1, {
    url: 'https://accounts.example.test/b',
    lifecycle: 'loading',
    loading: true,
  });
  await harness.flushEffects();
  releaseSync();
  await harness.flushEffects();
  await harness.flushEffects();

  assert.equal(callsFor(bridge, 'browser_surface_navigate').length, 0);
  assert.equal(
    container.querySelector('[data-ccem-browser-url-display="true"]')?.textContent,
    'https://accounts.example.test/b',
  );
  assert.deepEqual(bridge.toasts, []);
});

test('Login A and B default to their exact Agent once per lease, retain leases across A-to-B-to-A, and close exactly A', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const { harness, tempDir } = await importBrowserPanelHarness();
  const root = document.querySelector('#root');
  assert.ok(root);
  const containerA = document.createElement('div');
  const containerB = document.createElement('div');
  containerA.dataset.owner = 'a';
  containerB.dataset.owner = 'b';
  root.append(containerA, containerB);
  let mountedA;
  let mountedB;

  t.after(async () => {
    mountedA?.unmount();
    mountedB?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const propsA = {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:a:browser:1',
    agentSessionId: 'runtime-a',
    defaultUrl: 'https://accounts.example.test/a',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  };
  const propsB = {
    ...propsA,
    sessionId: 'conversation:b:browser:1',
    agentSessionId: undefined,
    defaultUrl: 'https://accounts.example.test/b',
    isActiveSurface: false,
  };

  mountedA = harness.mountBrowserPanel(containerA, propsA);
  mountedB = harness.mountBrowserPanel(containerB, propsB);
  await harness.flushEffects();
  await harness.flushEffects();

  const acquireCalls = callsFor(bridge, 'browser_surface_acquire');
  assert.equal(acquireCalls.length, 1, 'B waits until its first visible geometry before acquisition');
  const leaseA = acquireCalls.find((call) => (
    call.args.panelSessionId === propsA.sessionId
  ))?.args;
  assert.ok(leaseA);
  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => ({
      leaseId: args.leaseId,
      action: args.action,
      agentSessionId: args.agentSessionId,
    })),
    [{ leaseId: 'lease-1', action: 'handoff', agentSessionId: 'runtime-a' }],
    'a new ready lease with an exact runtime must hand off without another user gesture',
  );

  mountedA.render({
    ...propsA,
    agentSessionId: undefined,
    isActiveSurface: false,
    presentationRevision: 2,
  });
  mountedB.render({
    ...propsB,
    agentSessionId: 'runtime-b',
    isActiveSurface: true,
    presentationRevision: 2,
  });
  await harness.flushEffects();
  await harness.flushEffects();

  assert.deepEqual(callsFor(bridge, 'browser_surface_acquire').map(call => call.args.panelSessionId),
    [propsA.sessionId, propsB.sessionId], 'B acquires its own identity when first selected');

  mountedA.render({ ...propsA, isActiveSurface: true, presentationRevision: 3 });
  mountedB.render({
    ...propsB,
    agentSessionId: undefined,
    isActiveSurface: false,
    presentationRevision: 3,
  });
  await harness.flushEffects();

  const controls = callsFor(bridge, 'browser_surface_control');
  assert.deepEqual(
    controls.map(({ args }) => ({
      leaseId: args.leaseId,
      action: args.action,
      agentSessionId: args.agentSessionId,
    })),
    [
      { leaseId: 'lease-1', action: 'handoff', agentSessionId: 'runtime-a' },
      { leaseId: 'lease-2', action: 'handoff', agentSessionId: 'runtime-b' },
    ],
  );
  assert.equal(
    callsFor(bridge, 'browser_surface_acquire').length,
    2,
    'A-to-B-to-A must not reacquire either retained Login instance',
  );
  assert.equal(
    callsFor(bridge, 'browser_surface_release').length,
    0,
    'visibility switching must not release either retained Login instance',
  );

  mountedA.unmount();
  mountedA = null;
  await harness.flushEffects();
  assert.deepEqual(
    callsFor(bridge, 'browser_surface_release').map(({ args }) => ({
      leaseId: args.leaseId,
      disposition: args.disposition,
    })),
    [{ leaseId: 'lease-1', disposition: 'close' }],
    'removing A must release only A while B remains retained',
  );
  assert.ok(containerB.querySelector(
    '[data-ccem-browser-navigation="true"] button[aria-label="zh:loginBrowserControl.takeover"]',
  ));
  assert.equal(
    containerB.querySelectorAll('[data-ccem-browser-control-toggle="true"]').length,
    1,
    'handoff, pause, and takeover controls must stay a single address-bar toggle',
  );
});

test('Agent control is one address-bar toggle and takeover does not re-handoff the same lease', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const props = {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:agent-default:browser:1',
    agentSessionId: 'runtime-a',
    defaultUrl: 'https://accounts.example.test',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  };
  mounted = harness.mountBrowserPanel(container, props);
  await harness.flushEffects();
  await harness.flushEffects();

  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => args.action),
    ['handoff'],
  );
  const navigation = container.querySelector('[data-ccem-browser-navigation="true"]');
  assert.ok(navigation);
  assert.equal(
    container.querySelector('[data-ccem-browser-tab-strip="true"]'),
    null,
    'the browser panel must not stack a second persistent strip under the workspace side panel tabs',
  );
  assert.equal(
    container.querySelector('[data-ccem-browser-recovery-status]'),
    null,
    'surface status elements occupy no space while no state needs reporting',
  );
  const takeover = navigation.querySelector(
    'button[aria-label="zh:loginBrowserControl.takeover"]',
  );
  assert.ok(takeover);
  assert.equal(
    navigation.querySelectorAll('[data-ccem-browser-control-toggle="true"]').length,
    1,
    'the address bar exposes one control toggle',
  );
  assert.equal(
    container.querySelectorAll('[data-ccem-browser-control-toggle="true"]').length,
    1,
    'no control toggle may exist outside the address bar',
  );
  assert.equal(container.querySelector(
    'button[aria-label="zh:loginBrowserControl.pauseAgent"]',
  ), null);

  harness.click(takeover);
  await harness.flushEffects();
  await harness.flushEffects();
  mounted.render({ ...props, presentationRevision: 2 });
  await harness.flushEffects();

  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => args.action),
    ['handoff', 'takeover'],
    'taking over must not let a render or control-state update auto-handoff the same lease again',
  );
  const handoff = navigation.querySelector(
    'button[aria-label="zh:loginBrowserControl.handoffAgent"]',
  );
  assert.ok(handoff);
  assert.equal(handoff.disabled, false);

  harness.emitBrowserState(bridge, 'lease-1', 1, {
    lifecycle: 'loading',
    loading: true,
  });
  await harness.flushEffects();
  assert.equal(handoff.disabled, true, 'handoff waits for authoritative Ready state');
  harness.emitBrowserState(bridge, 'lease-1', 1, {
    lifecycle: 'ready',
    loading: false,
  });
  await harness.flushEffects();
  assert.equal(handoff.disabled, false);

  mounted.render({
    ...props,
    presentationRevision: 3,
    isActiveSurface: false,
    surfaceOccluded: true,
  });
  await harness.flushEffects();
  assert.equal(handoff.disabled, true, 'an inactive hidden surface exposes no control action');
  mounted.render({ ...props, presentationRevision: 4 });
  await harness.flushEffects();
  assert.equal(handoff.disabled, false);

  mounted.render({
    ...props,
    sessionId: 'conversation:agent-default:browser:2',
    presentationRevision: 5,
  });
  await harness.flushEffects();
  await harness.flushEffects();
  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => ({
      leaseId: args.leaseId,
      action: args.action,
    })),
    [
      { leaseId: 'lease-1', action: 'handoff' },
      { leaseId: 'lease-1', action: 'takeover' },
      { leaseId: 'lease-2', action: 'handoff' },
    ],
    'a genuinely new lease must receive its own one-time default handoff',
  );
});

test('about:blank defaults to the exact Agent as soon as its lease is ready', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:blank-then-ready:browser:1',
    agentSessionId: 'runtime-a',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  });
  await harness.flushEffects();
  await harness.flushEffects();

  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => ({
      action: args.action,
      agentSessionId: args.agentSessionId,
    })),
    [{ action: 'handoff', agentSessionId: 'runtime-a' }],
  );

  harness.emitBrowserState(bridge, 'lease-1', 1, {
    url: 'https://accounts.example.test/login?ready=1',
    lifecycle: 'ready',
    loading: false,
  });
  mounted.render({
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:blank-then-ready:browser:1',
    agentSessionId: 'runtime-a',
    presentationRevision: 2,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  });
  await harness.flushEffects();
  assert.equal(
    callsFor(bridge, 'browser_surface_control').length,
    1,
    'later native events and renders must not consume the same lease twice',
  );
});

test('a temporary overlay resumes the exact Agent on the same lease after restore', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;
  let overlay;

  t.after(async () => {
    await overlay?.release();
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:overlay-resume:browser:1',
    agentSessionId: 'runtime-a',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  });
  await harness.flushEffects();
  await harness.flushEffects();

  overlay = await harness.acquireNativeSurfaceOcclusion();
  await harness.flushEffects();
  assert.equal(
    container.querySelector('[data-ccem-browser-panel="true"]')
      ?.getAttribute('data-ccem-browser-control'),
    'paused',
  );

  await overlay.release();
  overlay = null;
  await harness.flushEffects();
  await harness.flushEffects();

  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => ({
      leaseId: args.leaseId,
      generation: args.generation,
      action: args.action,
      agentSessionId: args.agentSessionId,
    })),
    [
      { leaseId: 'lease-1', generation: 1, action: 'handoff', agentSessionId: 'runtime-a' },
      { leaseId: 'lease-1', generation: 1, action: 'occlude', agentSessionId: undefined },
      { leaseId: 'lease-1', generation: 1, action: 'handoff', agentSessionId: 'runtime-a' },
    ],
    'overlay restore must resume only the exact actor that owned this exact lease before occlusion',
  );
});

test('a queued User takeover silently supersedes when an overlay starts before the queue drains', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const invoke = bridge.invoke.bind(bridge);
  let blockNextSync = false;
  let releaseSync;
  let notifySyncStarted;
  const syncStarted = new Promise((resolve) => {
    notifySyncStarted = resolve;
  });
  const syncGate = new Promise((resolve) => {
    releaseSync = resolve;
  });
  bridge.invoke = async (command, args) => {
    if (command === 'browser_surface_sync' && blockNextSync) {
      blockNextSync = false;
      notifySyncStarted();
      await syncGate;
    }
    return invoke(command, args);
  };
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;
  let overlay;

  t.after(async () => {
    releaseSync?.();
    await overlay?.release();
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const props = {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:takeover-overlay-race:browser:1',
    agentSessionId: 'runtime-a',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  };
  mounted = harness.mountBrowserPanel(container, props);
  await harness.flushEffects();
  await harness.flushEffects();
  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => args.action),
    ['handoff'],
  );

  blockNextSync = true;
  mounted.render({ ...props, presentationRevision: 2 });
  await syncStarted;

  const takeover = container.querySelector(
    'button[aria-label="zh:loginBrowserControl.takeover"]',
  );
  assert.ok(takeover);
  harness.click(takeover);
  const overlayPromise = harness.acquireNativeSurfaceOcclusion();
  await harness.flushEffects();
  releaseSync();
  overlay = await overlayPromise;
  await harness.flushEffects();

  await overlay.release();
  overlay = null;
  await harness.flushEffects();
  await harness.flushEffects();

  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => args.action),
    ['handoff', 'occlude', 'handoff'],
    'the hidden-surface fence must cancel takeover before IPC and restore the prior Agent owner',
  );
  const panel = container.querySelector('[data-ccem-browser-panel="true"]');
  assert.equal(panel?.getAttribute('data-ccem-browser-control'), 'agent');
  assert.equal(panel?.getAttribute('data-ccem-browser-auto-handoff'), 'true');
  assert.deepEqual(bridge.toasts, []);
});

test('an in-flight authoritative User takeover is not undone by a later overlay restore', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const invoke = bridge.invoke.bind(bridge);
  let holdTakeover = false;
  let releaseTakeover;
  let notifyTakeoverStarted;
  const takeoverStarted = new Promise((resolve) => {
    notifyTakeoverStarted = resolve;
  });
  const takeoverGate = new Promise((resolve) => {
    releaseTakeover = resolve;
  });
  bridge.invoke = async (command, args) => {
    const response = await invoke(command, args);
    if (command === 'browser_surface_control' && args.action === 'takeover' && holdTakeover) {
      holdTakeover = false;
      notifyTakeoverStarted();
      await takeoverGate;
    }
    return response;
  };
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;
  let overlay;

  t.after(async () => {
    releaseTakeover?.();
    await overlay?.release();
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:inflight-takeover-overlay:browser:1',
    agentSessionId: 'runtime-a',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  });
  await harness.flushEffects();
  await harness.flushEffects();

  holdTakeover = true;
  const takeover = container.querySelector(
    'button[aria-label="zh:loginBrowserControl.takeover"]',
  );
  assert.ok(takeover);
  harness.click(takeover);
  await takeoverStarted;

  const overlayPromise = harness.acquireNativeSurfaceOcclusion();
  await harness.flushEffects();
  releaseTakeover();
  overlay = await overlayPromise;
  await harness.flushEffects();
  await overlay.release();
  overlay = null;
  await harness.flushEffects();
  await harness.flushEffects();

  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => args.action),
    ['handoff', 'takeover', 'occlude'],
    'the authoritative User/auto_handoff=false snapshot must erase stale overlay resume intent',
  );
  const panel = container.querySelector('[data-ccem-browser-panel="true"]');
  assert.equal(panel?.getAttribute('data-ccem-browser-control'), 'user');
  assert.equal(panel?.getAttribute('data-ccem-browser-auto-handoff'), 'false');
});

test('an overlay during page loading waits for Ready before restoring automatic Agent control', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const invoke = bridge.invoke.bind(bridge);
  bridge.invoke = async (command, args) => {
    const response = await invoke(command, args);
    if (command === 'browser_surface_control' && args.action === 'occlude') {
      response.snapshot.lifecycle = 'loading';
      response.snapshot.loading = true;
    }
    return response;
  };
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;
  let overlay;

  t.after(async () => {
    await overlay?.release();
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:loading-overlay:browser:1',
    agentSessionId: 'runtime-a',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  });
  await harness.flushEffects();
  await harness.flushEffects();

  harness.emitBrowserState(bridge, 'lease-1', 1, {
    lifecycle: 'loading',
    loading: true,
  });
  overlay = await harness.acquireNativeSurfaceOcclusion();
  await harness.flushEffects();
  await overlay.release();
  overlay = null;
  await harness.flushEffects();
  await harness.flushEffects();

  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => args.action),
    ['handoff', 'occlude'],
    'overlay restore must not hand off a browser whose authoritative page is still loading',
  );

  harness.emitBrowserState(bridge, 'lease-1', 1, {
    lifecycle: 'ready',
    loading: false,
    control: 'paused',
    paused: true,
    auto_handoff: true,
  });
  await harness.flushEffects();
  await harness.flushEffects();
  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => args.action),
    ['handoff', 'occlude', 'handoff'],
    'the normal one-shot policy should restore Agent only after the exact lease becomes Ready',
  );
});

test('explicit User takeover stays durable across hide/show and later overlay restore', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;
  let overlay;

  t.after(async () => {
    await overlay?.release();
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const props = {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:durable-takeover:browser:1',
    agentSessionId: 'runtime-a',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  };
  mounted = harness.mountBrowserPanel(container, props);
  await harness.flushEffects();
  await harness.flushEffects();

  const takeover = container.querySelector(
    'button[aria-label="zh:loginBrowserControl.takeover"]',
  );
  assert.ok(takeover);
  harness.click(takeover);
  await harness.flushEffects();
  await harness.flushEffects();

  mounted.render({
    ...props,
    presentationRevision: 2,
    isActiveSurface: false,
    surfaceOccluded: true,
  });
  await harness.flushEffects();
  mounted.render({ ...props, presentationRevision: 3 });
  await harness.flushEffects();
  await harness.flushEffects();
  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => args.action),
    ['handoff', 'takeover'],
    'hiding and showing the retained lease must not undo User takeover',
  );

  overlay = await harness.acquireNativeSurfaceOcclusion();
  await overlay.release();
  overlay = null;
  await harness.flushEffects();
  await harness.flushEffects();

  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => args.action),
    ['handoff', 'takeover', 'occlude'],
    'an overlay must not undo an explicit User takeover',
  );
  assert.ok(container.querySelector(
    'button[aria-label="zh:loginBrowserControl.handoffAgent"]',
  ));
});

test('authoritative User takeover survives a new component and rotated lease for one retained surface', async (t) => {
  const dom = installDom();
  const bridge = createBridge({
    acquireSnapshots: [
      { auto_handoff: true },
      { control: 'user', auto_handoff: false },
    ],
    acquireSurfaceIds: ['retained-surface-a', 'retained-surface-a'],
  });
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const agentStatuses = [];
  const props = {
    locale: 'zh',
    backend: 'login',
    agentSessionId: 'runtime-a',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
    onAgentStatus(status) { agentStatuses.push(status); },
  };
  mounted = harness.mountBrowserPanel(container, {
    ...props,
    sessionId: 'conversation:retained-a:browser:lease-1',
  });
  await harness.flushEffects();
  await harness.flushEffects();
  assert.equal(agentStatuses.at(-1), 'ready');
  const takeover = container.querySelector(
    'button[aria-label="zh:loginBrowserControl.takeover"]',
  );
  assert.ok(takeover);
  harness.click(takeover);
  await harness.flushEffects();
  await harness.flushEffects();
  assert.equal(agentStatuses.at(-1), 'disabled');

  mounted.unmount();
  mounted = null;
  await harness.flushEffects();
  mounted = harness.mountBrowserPanel(container, {
    ...props,
    sessionId: 'conversation:retained-a:browser:lease-2',
    presentationRevision: 2,
  });
  await harness.flushEffects();
  await harness.flushEffects();
  assert.equal(agentStatuses.at(-1), 'disabled');

  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => ({
      leaseId: args.leaseId,
      action: args.action,
    })),
    [
      { leaseId: 'lease-1', action: 'handoff' },
      { leaseId: 'lease-1', action: 'takeover' },
    ],
    'the retained surface snapshot must suppress a new component default handoff',
  );
  const manualHandoff = container.querySelector(
    'button[aria-label="zh:loginBrowserControl.handoffAgent"]',
  );
  assert.ok(manualHandoff);
  harness.click(manualHandoff);
  await harness.flushEffects();
  await harness.flushEffects();
  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => ({
      leaseId: args.leaseId,
      action: args.action,
    })),
    [
      { leaseId: 'lease-1', action: 'handoff' },
      { leaseId: 'lease-1', action: 'takeover' },
      { leaseId: 'lease-2', action: 'handoff' },
    ],
    'manual handoff remains available after durable takeover suppresses only the automatic path',
  );
  assert.equal(agentStatuses.at(-1), 'ready');
});

test('a paused lease stays fail-closed until the single address-bar icon takes over', async (t) => {
  const dom = installDom();
  const bridge = createBridge({
    acquireSnapshot: { control: 'paused', paused: true, auto_handoff: false },
  });
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:paused:browser:1',
    agentSessionId: 'runtime-a',
    defaultUrl: 'https://accounts.example.test',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  });
  await harness.flushEffects();
  await harness.flushEffects();

  assert.equal(callsFor(bridge, 'browser_surface_control').length, 0);
  const navigation = container.querySelector('[data-ccem-browser-navigation="true"]');
  assert.ok(navigation);
  const takeover = navigation.querySelector(
    '[data-ccem-browser-control-state="paused"][aria-label="zh:loginBrowserControl.takeover"]',
  );
  assert.ok(takeover);
  assert.equal(navigation.querySelectorAll('[data-ccem-browser-control-toggle="true"]').length, 1);
  assert.equal(container.querySelector(
    'button[aria-label="zh:loginBrowserControl.pauseAgent"]',
  ), null);

  harness.click(takeover);
  await harness.flushEffects();
  await harness.flushEffects();
  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => args.action),
    ['takeover'],
  );
});

test('the same runtime returning converges an auto-handoff paused lease back to Agent', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const props = {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:runtime-return:browser:1',
    agentSessionId: 'runtime-a',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  };
  mounted = harness.mountBrowserPanel(container, props);
  await harness.flushEffects();
  await harness.flushEffects();
  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => args.action),
    ['handoff'],
  );

  mounted.render({ ...props, agentSessionId: undefined, presentationRevision: 2 });
  harness.emitBrowserState(bridge, 'lease-1', 1, {
    control: 'paused',
    paused: true,
    auto_handoff: true,
  });
  await harness.flushEffects();
  assert.equal(callsFor(bridge, 'browser_surface_control').length, 1);

  mounted.render({ ...props, presentationRevision: 3 });
  await harness.flushEffects();
  await harness.flushEffects();
  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => ({
      action: args.action,
      agentSessionId: args.agentSessionId,
    })),
    [
      { action: 'handoff', agentSessionId: 'runtime-a' },
      { action: 'handoff', agentSessionId: 'runtime-a' },
    ],
  );
});

test('React StrictMode hands off only the final live lease once', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:strict:browser:1',
    agentSessionId: 'runtime-a',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  }, { strictMode: true });
  await harness.flushEffects();
  await harness.flushEffects();
  await harness.flushEffects();

  const acquires = callsFor(bridge, 'browser_surface_acquire');
  const handoffs = callsFor(bridge, 'browser_surface_control')
    .filter(({ args }) => args.action === 'handoff');
  assert.ok(acquires.length >= 1);
  assert.equal(handoffs.length, 1);
  assert.equal(
    handoffs[0].args.leaseId,
    `lease-${acquires.length}`,
    'a disposed StrictMode lease must never receive Agent control',
  );
});

test('a queued handoff revalidates the current exact Agent before IPC', async (t) => {
  const dom = installDom();
  let releaseSync;
  const syncGate = new Promise((resolve) => {
    releaseSync = resolve;
  });
  const bridge = createBridge({ syncGate });
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    releaseSync?.();
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const props = {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:actor-race:browser:1',
    agentSessionId: 'runtime-a',
    defaultUrl: 'https://accounts.example.test',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  };
  mounted = harness.mountBrowserPanel(container, props);
  await harness.flushEffects();
  assert.ok(callsFor(bridge, 'browser_surface_sync').length >= 1);
  assert.equal(callsFor(bridge, 'browser_surface_control').length, 0);

  mounted.render({ ...props, agentSessionId: 'runtime-b', presentationRevision: 2 });
  await harness.flushEffects();
  releaseSync();
  await harness.flushEffects();
  await harness.flushEffects();

  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => ({
      action: args.action,
      agentSessionId: args.agentSessionId,
    })),
    [{ action: 'handoff', agentSessionId: 'runtime-b' }],
    'runtime A must be cancelled and the current exact Agent gets its own one-time default handoff',
  );
});

test('a same-actor auto-handoff superseded by loading retries once the lease is Ready', async (t) => {
  const dom = installDom();
  let releaseSync;
  const syncGate = new Promise((resolve) => {
    releaseSync = resolve;
  });
  const bridge = createBridge({ syncGate });
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    releaseSync?.();
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:same-actor-loading-race:browser:1',
    agentSessionId: 'runtime-a',
    defaultUrl: 'https://accounts.example.test',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  });
  await harness.flushEffects();
  assert.ok(callsFor(bridge, 'browser_surface_sync').length >= 1);
  assert.equal(callsFor(bridge, 'browser_surface_control').length, 0);

  harness.emitBrowserState(bridge, 'lease-1', 1, {
    lifecycle: 'loading',
    loading: true,
  });
  await harness.flushEffects();
  releaseSync();
  await harness.flushEffects();
  await harness.flushEffects();
  assert.equal(
    callsFor(bridge, 'browser_surface_control').length,
    0,
    'the stale queued handoff must not cross the loading fence',
  );

  harness.emitBrowserState(bridge, 'lease-1', 1, {
    lifecycle: 'ready',
    loading: false,
    control: 'user',
    paused: false,
    auto_handoff: true,
  });
  await harness.flushEffects();
  await harness.flushEffects();

  assert.deepEqual(
    callsFor(bridge, 'browser_surface_control').map(({ args }) => ({
      action: args.action,
      agentSessionId: args.agentSessionId,
    })),
    [{ action: 'handoff', agentSessionId: 'runtime-a' }],
    'the same exact auto-handoff attempt must retry after lifecycle convergence',
  );
  assert.deepEqual(bridge.toasts, []);
});

test('a real auto-handoff backend failure remains one-shot for the same lease and actor', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const invoke = bridge.invoke.bind(bridge);
  bridge.invoke = async (command, args) => {
    if (command === 'browser_surface_control' && args.action === 'handoff') {
      bridge.calls.push({ command, args });
      throw new Error('handoff backend unavailable');
    }
    return invoke(command, args);
  };
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  const props = {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:handoff-backend-error:browser:1',
    agentSessionId: 'runtime-a',
    defaultUrl: 'https://accounts.example.test',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  };
  mounted = harness.mountBrowserPanel(container, props);
  await harness.flushEffects();
  await harness.flushEffects();
  mounted.render({ ...props, presentationRevision: 2 });
  harness.emitBrowserState(bridge, 'lease-1', 1, {
    lifecycle: 'ready',
    loading: false,
    control: 'user',
    auto_handoff: true,
  });
  await harness.flushEffects();
  await harness.flushEffects();

  assert.equal(
    callsFor(bridge, 'browser_surface_control').length,
    1,
    'a backend failure must not create a render-driven retry loop',
  );
  assert.deepEqual(bridge.toasts, [
    { kind: 'error', message: 'Error: handoff backend unavailable' },
  ]);
});

test('closing during cold startup unmounts immediately and closes only its late acquire lease', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const invoke = bridge.invoke.bind(bridge);
  let releaseAcquire;
  const acquireGate = new Promise((resolve) => { releaseAcquire = resolve; });
  bridge.invoke = async (command, args) => {
    const response = await invoke(command, args);
    if (command === 'browser_surface_acquire') await acquireGate;
    return response;
  };
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    releaseAcquire();
    mounted?.unmount();
    await harness.flushEffects();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:cold-start:browser:1',
    agentSessionId: 'runtime-cold-start',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  });
  await harness.flushEffects();
  assert.equal(callsFor(bridge, 'browser_surface_acquire').length, 1);
  assert.equal(callsFor(bridge, 'browser_surface_control').length, 0);

  mounted.unmount();
  mounted = null;
  assert.equal(container.querySelector('[data-ccem-browser-panel="true"]'), null);
  assert.deepEqual(bridge.toasts, []);
  assert.equal(callsFor(bridge, 'browser_surface_release').length, 0);

  releaseAcquire();
  await harness.flushEffects();
  await harness.flushEffects();
  assert.deepEqual(callsFor(bridge, 'browser_surface_release').map(({ args }) => ({
    leaseId: args.leaseId,
    generation: args.generation,
    disposition: args.disposition,
  })), [{ leaseId: 'lease-1', generation: 1, disposition: 'close' }]);
  assert.equal(callsFor(bridge, 'browser_surface_control').length, 0,
    'the late lease must never be handed to the Agent after removal');
  assert.equal(callsFor(bridge, 'browser_surface_sync').length, 0,
    'the late lease must never become visible after removal');
});

for (const initiallyHidden of [false, true]) {
  test(`native Stop rolls back a ${initiallyHidden ? 'retained hidden' : 'new cold-start'} panel before late acquire can hand off`, async (t) => {
    const dom = installDom();
    const bridge = createBridge();
    const invoke = bridge.invoke.bind(bridge);
    let releaseAcquire;
    const acquireGate = new Promise((resolve) => { releaseAcquire = resolve; });
    bridge.invoke = async (command, args) => {
      const response = await invoke(command, args);
      if (command === 'browser_surface_acquire') await acquireGate;
      return response;
    };
    const { harness, tempDir } = await importBrowserPanelHarness();
    const container = document.querySelector('#root');
    assert.ok(container);
    let mounted;
    const props = {
      locale: 'zh',
      backend: 'login',
      sessionId: 'conversation:native-stop:browser:1',
      agentSessionId: 'runtime-native-stop',
      presentationRevision: 1,
      isActiveSurface: true,
      surfaceOccluded: false,
      workingDir: '/workspace',
      profileMode: 'default',
      };
    const hiddenProps = { ...props, isActiveSurface: false, surfaceOccluded: true };
    if (initiallyHidden) mounted = harness.mountBrowserPanel(container, hiddenProps);
    const controller = harness.createBrowserActivationController({
      claim: async ({ runtime_id }) => ({
        runtime_id, provider: 'claude', is_active: true, project_dir: '/workspace',
      }),
      reject: async () => {},
      ownerFor: () => 'owner-native-stop',
      reveal() {
        if (mounted) mounted.render(props);
        else mounted = harness.mountBrowserPanel(container, props);
        return () => {
          if (initiallyHidden) mounted.render(hiddenProps);
          else {
            mounted.unmount();
            mounted = null;
          }
        };
      },
    });
    t.after(async () => {
      releaseAcquire();
      controller.dispose();
      mounted?.unmount();
      await harness.flushEffects();
      dom.window.close();
      await fs.rm(tempDir, { recursive: true, force: true });
      await stopEsbuild();
    });

    const request = { runtime_id: 'runtime-native-stop', request_id: 'navigate' };
    await controller.request(request);
    await harness.flushEffects();
    assert.equal(callsFor(bridge, 'browser_surface_acquire').length, 1);
    assert.equal(callsFor(bridge, 'browser_surface_control').length, 0);
    controller.complete({ ...request, activated: false });
    const panel = container.querySelector('[data-ccem-browser-panel="true"]');
    if (initiallyHidden) assert.equal(panel?.getAttribute('data-ccem-browser-active'), 'false');
    else assert.equal(panel, null);

    releaseAcquire();
    await harness.flushEffects();
    await harness.flushEffects();
    assert.equal(callsFor(bridge, 'browser_surface_control').length, 0,
      'a late acquire after native Stop must never hand control to the Agent');
    const releases = callsFor(bridge, 'browser_surface_release').map(({ args }) => ({
      leaseId: args.leaseId, generation: args.generation, disposition: args.disposition,
    }));
    assert.deepEqual(releases, initiallyHidden ? [] : [
      { leaseId: 'lease-1', generation: 1, disposition: 'close' },
    ]);
    assert.equal(callsFor(bridge, 'browser_surface_sync').some(({ args }) => args.visible), false,
      'late acquire must not reveal the cancelled panel');
  });
}

test('Login opens in user control when no exact runtime exists and close uses close semantics', async (t) => {
  const dom = installDom();
  const bridge = createBridge();
  const { harness, tempDir } = await importBrowserPanelHarness();
  const container = document.querySelector('#root');
  assert.ok(container);
  let mounted;

  t.after(async () => {
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });

  mounted = harness.mountBrowserPanel(container, {
    locale: 'zh',
    backend: 'login',
    sessionId: 'conversation:without-runtime:browser:1',
    defaultUrl: 'https://accounts.example.test',
    presentationRevision: 1,
    isActiveSurface: true,
    surfaceOccluded: false,
    workingDir: '/workspace',
    profileMode: 'default',
  });
  await harness.flushEffects();
  await harness.flushEffects();

  const handoff = container.querySelector(
    'button[aria-label="zh:loginBrowserControl.handoffAgent"]',
  );
  assert.ok(handoff);
  assert.ok(handoff.closest('[data-ccem-browser-navigation="true"]'));
  assert.equal(handoff.disabled, true);
  harness.click(handoff);
  await harness.flushEffects();
  assert.equal(callsFor(bridge, 'browser_surface_control').length, 0);

  assert.equal(
    container.querySelector('button[aria-label="zh:workspace.browserClose"]'),
    null,
  );
});

test('composition waits for geometry ACK before control IPC and still waits for Agent pause ACK', async (t) => {
  const dom = installDom();
  const bridge = createBridge({ acquireSnapshot: { control: 'agent', auto_handoff: true } });
  bridge.compositionEnabled = true;
  let allowGeometry;
  let allowPause;
  const geometryGate = new Promise((resolve) => { allowGeometry = resolve; });
  const pauseGate = new Promise((resolve) => { allowPause = resolve; });
  bridge.overlayModalGate = () => geometryGate;
  const invoke = bridge.invoke.bind(bridge);
  bridge.invoke = async (command, args) => {
    const result = await invoke(command, args);
    if (command === 'browser_surface_control' && args.action === 'occlude') await pauseGate;
    return result;
  };
  const { harness, tempDir } = await importBrowserPanelHarness();
  let mounted;
  let overlay;
  t.after(async () => {
    allowGeometry(); allowPause();
    await overlay?.release();
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });
  mounted = harness.mountBrowserPanel(document.querySelector('#root'), {
    locale: 'zh', backend: 'login', sessionId: 'composition-ack-browser', workingDir: '/workspace',
    profileMode: 'default', defaultUrl: 'https://example.test', presentationRevision: 1,
    isActiveSurface: true, surfaceOccluded: false, surfaceHidden: false,
    agentSessionId: 'composition-agent', onClose() {},
  });
  await harness.flushEffects();
  let ready = false;
  const acquiring = harness.acquireNativeSurfaceOcclusion().then((lease) => { ready = true; return lease; });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(callsFor(bridge, 'browser_surface_control').length, 0, 'no occlude before geometry ACK');
  assert.equal(ready, false);
  allowGeometry();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(callsFor(bridge, 'browser_surface_control').map(({ args }) => args.action), ['occlude']);
  assert.equal(ready, false, 'geometry ACK does not replace the Agent-pause ACK');
  allowPause();
  overlay = await acquiring;
  assert.equal(ready, true);
});

test('composition keeps the same live surface through modal pause and restore but hides inactive pages', async (t) => {
  const dom = installDom();
  const bridge = createBridge({ acquireSnapshot: { control: 'agent', auto_handoff: true } });
  bridge.compositionEnabled = true;
  const { harness, tempDir } = await importBrowserPanelHarness();
  let mounted;
  let overlay;
  t.after(async () => {
    await overlay?.release();
    mounted?.unmount();
    dom.window.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await stopEsbuild();
  });
  const props = {
    locale: 'zh', backend: 'login', sessionId: 'composition-browser', workingDir: '/workspace',
    profileMode: 'default', defaultUrl: 'https://example.test', presentationRevision: 1,
    isActiveSurface: true, surfaceOccluded: false, surfaceHidden: false,
    agentSessionId: 'composition-agent', onClose() {},
  };
  mounted = harness.mountBrowserPanel(document.querySelector('#root'), props);
  await harness.flushEffects();
  overlay = await harness.acquireNativeSurfaceOcclusion();
  mounted.render({ ...props, surfaceOccluded: true, presentationRevision: 2 });
  await harness.flushEffects();
  assert.equal(callsFor(bridge, 'browser_surface_sync').at(-1).args.visible, true);
  assert.deepEqual(callsFor(bridge, 'browser_surface_control').map(({ args }) => args.action), ['occlude']);
  mounted.render({ ...props, presentationRevision: 3 });
  await overlay.release();
  overlay = null;
  await harness.flushEffects();
  assert.deepEqual(callsFor(bridge, 'browser_surface_control').map(({ args }) => args.action), ['occlude', 'handoff']);
  assert.ok(callsFor(bridge, 'browser_surface_sync').every(({ args }) => args.visible));
  assert.equal(callsFor(bridge, 'browser_surface_acquire').length, 1);
  assert.equal(callsFor(bridge, 'browser_surface_release').length, 0);

  // Workspace remains mounted when its page becomes inactive. That absence
  // must still hide CEF even while the selected side-panel tab is unchanged.
  mounted.render({ ...props, surfaceHidden: true, surfaceOccluded: true, presentationRevision: 4 });
  await harness.flushEffects();
  assert.equal(callsFor(bridge, 'browser_surface_sync').at(-1).args.visible, false);
  assert.equal(callsFor(bridge, 'browser_surface_acquire').length, 1);
});
