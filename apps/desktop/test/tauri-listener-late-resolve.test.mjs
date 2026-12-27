import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { transform } from 'esbuild';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

const { code } = await transform(await readFile(
  new URL('../src/hooks/useTauriEvents.ts', import.meta.url), 'utf8',
), { loader: 'ts', format: 'cjs' });

function createSafeListenerSetup(mockListen) {
  // Mount the real hook. Only the native event transport is substituted.
  const require = createRequire(import.meta.url);
  const module = { exports: {} };
  runInNewContext(code, {
    module, console,
    require: (id) => id === '@tauri-apps/api/event' ? { listen: mockListen } : require(id),
  });
  const { useTauriEvent } = module.exports;
  function Listener({ eventName, handler }) {
    useTauriEvent(eventName, handler);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  return {
    start(eventName, handler) {
      act(() => root.render(React.createElement(Listener, { eventName, handler })));
    },
    cleanup() {
      act(() => root.unmount());
    },
  };
}

const dom = new JSDOM();
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
test.after(() => dom.window.close());

test('late-resolve cleanup: listener is cleaned up when listen resolves after unmount', async () => {
  let resolveListen;
  const unlistenCalls = [];

  const mockListen = (eventName, handler) => {
    return new Promise((resolve) => {
      resolveListen = () => resolve(() => {
        unlistenCalls.push(eventName);
      });
    });
  };

  const { start, cleanup } = createSafeListenerSetup(mockListen);
  start('test-event', () => {});

  // Unmount before listen resolves
  cleanup();

  // Now resolve listen — should trigger immediate cleanup
  assert.ok(resolveListen, 'listen promise should be pending');
  resolveListen();

  // Wait for microtask queue to process
  await Promise.resolve();

  assert.equal(unlistenCalls.length, 1, 'unlisten should be called once after late resolve');
  assert.equal(unlistenCalls[0], 'test-event', 'unlisten should be for the correct event');
});

test('normal cleanup: listener is cleaned up on unmount when listen already resolved', async () => {
  const unlistenCalls = [];

  const mockListen = (eventName, handler) => {
    return Promise.resolve(() => {
      unlistenCalls.push(eventName);
    });
  };

  const { start, cleanup } = createSafeListenerSetup(mockListen);
  start('test-event', () => {});

  // Wait for listen to resolve
  await Promise.resolve();

  // Now unmount — should call normal cleanup
  cleanup();

  assert.equal(unlistenCalls.length, 1, 'unlisten should be called once');
  assert.equal(unlistenCalls[0], 'test-event');
});

test('handler does not fire after unmount', async () => {
  let resolveListen;
  let handlerCalls = 0;

  const mockListen = (eventName, handler) => {
    return new Promise((resolve) => {
      resolveListen = () => {
        // Return the unlisten function AND immediately call the handler
        handler({ payload: 'test' });
        resolve(() => {});
      };
    });
  };

  const { start, cleanup } = createSafeListenerSetup(mockListen);
  start('test-event', () => { handlerCalls++; });

  // Unmount
  cleanup();

  // Resolve listen — handler should NOT fire because mounted=false
  resolveListen();
  await Promise.resolve();

  assert.equal(handlerCalls, 0, 'handler should not fire after unmount');
});

test('multiple listeners: late-resolve cleanup handles each independently', async () => {
  const resolvers = [];
  const unlistenCalls = [];

  const mockListen = (eventName, handler) => {
    return new Promise((resolve) => {
      resolvers.push(() => resolve(() => { unlistenCalls.push(eventName); }));
    });
  };

  // Simulate the CronTasks pattern with 3 listeners
  let mounted = true;
  const unsubs = [];

  async function setup() {
    for (const evt of ['cron-task-started', 'cron-task-completed', 'cron-task-failed']) {
      const fn = await mockListen(evt, () => { if (mounted) {} });
      if (!mounted) { fn(); return; }
      unsubs.push(fn);
    }
  }

  setup();

  // Unmount after first listen resolves but before second resolves
  resolvers[0](); // First listen resolves
  await Promise.resolve();

  mounted = false;
  unsubs.forEach((fn) => fn()); // Normal cleanup for first listener

  // Resolve second listen — late-resolve cleanup runs, setup() returns (third never created)
  resolvers[1]();
  await Promise.resolve();

  // First listener: cleaned up via normal cleanup
  // Second listener: cleaned up via late-resolve, setup() returns early
  // Third listener: never created (setup() returned after second)
  assert.equal(unlistenCalls.length, 2, 'two listeners should be cleaned up');
  assert.ok(unlistenCalls.includes('cron-task-started'));
  assert.ok(unlistenCalls.includes('cron-task-completed'));
  assert.equal(resolvers.length, 2, 'only two listeners were created');
});
