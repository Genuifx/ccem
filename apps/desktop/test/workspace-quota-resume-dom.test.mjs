import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const desktop = path.resolve(import.meta.dirname, '..');

test('quota card toggles the current incident and preserves the choice on reopen', async () => {
  const bundle = await build({
    stdin: {
      resolveDir: desktop,
      loader: 'tsx',
      contents: `
        import { act } from 'react';
        import { createRoot } from 'react-dom/client';
        import { LocaleProvider } from './src/locales';
        import { WorkspaceQuotaResumeCard } from './src/components/workspace/WorkspaceQuotaResumeCard';
        const root = createRoot(document.body.appendChild(document.createElement('main')));
        window.show = runtimeId => act(async () => root.render(runtimeId
          ? <LocaleProvider><WorkspaceQuotaResumeCard key={runtimeId} runtimeId={runtimeId} /></LocaleProvider> : null));
        window.toggle = () => act(async () => document.querySelector('input[type=checkbox]').click());
      `,
    },
    alias: { '@': path.join(desktop, 'src') },
    bundle: true,
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{
      name: 'quota-card-test',
      setup(builder) {
        builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ },
          ({ path }) => ({ path, namespace: 'mock' }));
        builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
          contents: 'export const invoke = (...args) => window.invoke(...args);',
        }));
      },
    }],
  });
  const dom = new JSDOM('<!doctype html><body></body>', {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const { window } = dom;
  const writes = [];
  let failWrite = false;
  const incident = { incident_seq: 227, reset_at: new Date(Date.now() + 3600000).toISOString(), enabled: true };
  window.IS_REACT_ACT_ENVIRONMENT = true;
  window.MessageChannel = class {
    port1 = {};
    port2 = { postMessage: () => setImmediate(() => this.port1.onmessage()) };
  };
  window.invoke = async (command, args) => {
    if (command === 'get_native_quota_resume') return args.runtimeId === 'waiting' ? { ...incident } : null;
    assert.equal(command, 'set_native_quota_resume');
    writes.push({ ...args });
    if (failWrite) throw new Error('Backend unavailable');
    incident.enabled = args.enabled;
    return { ...incident };
  };
  const checkbox = () => window.document.querySelector('input[type=checkbox]');
  try {
    window.eval(bundle.outputFiles[0].text);
    await window.show('waiting');
    assert.equal(checkbox()?.checked, true);
    assert.equal(window.document.querySelector('time')?.dateTime, incident.reset_at);
    assert.ok(checkbox().labels[0]?.textContent.trim());
    await window.toggle();
    assert.equal(checkbox()?.checked, false);
    await window.show('other');
    assert.equal(checkbox(), null);
    await window.show('waiting');
    assert.equal(checkbox()?.checked, false);
    await window.toggle();
    assert.equal(checkbox()?.checked, true);
    assert.deepEqual(writes, [false, true].map(enabled => ({
      runtimeId: 'waiting', incidentSeq: 227, enabled,
    })));
    failWrite = true;
    await window.toggle();
    assert.equal(checkbox()?.checked, true);
    assert.ok(window.document.querySelector('[role=alert]')?.textContent.trim());
  } finally {
    await window.show?.(null);
    window.close();
  }
});
