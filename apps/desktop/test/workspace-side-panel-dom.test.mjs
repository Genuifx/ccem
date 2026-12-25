import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, stop } from 'esbuild';
import { JSDOM } from 'jsdom';

const desktop = path.resolve(import.meta.dirname, '..');
const model = { changedFiles: [
  { path: 'docs/report.md', status: 'modified', source: 'matched' },
  { path: 'slow.md', status: 'modified', source: 'git' },
], todos: [], artifacts: [], failedTools: [], todoSource: 'unavailable', todoTotal: 0, todoCompleted: 0 };
const session = { runtime_id: 'one', provider: 'claude', provider_session_id: 'provider-one', project_dir: '/project/one', env_name: 'test', status: 'ready' };
const diff = { path: 'docs/report.md', is_repo: true, is_binary: false, lines: [{ kind: 'addition', text: 'changed text', new_line: 1 }], additions: 1, deletions: 0 };
const file = (content) => ({ content, is_binary: false, truncated: false, byte_size: content.length });
const tick = () => new Promise((resolve) => setTimeout(resolve, 15));

async function setup(t, invoke, content = '[Open report](ccem-file://preview?path=docs%2Freport.md) [Unsafe](javascript:alert(1))') {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'MouseEvent', 'CustomEvent', 'MutationObserver', 'getComputedStyle']) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: dom.window[key] });
  }
  // React's bundled async act uses MessageChannel in this browser-like harness.
  // Match the browser queue without retaining Node worker-thread message ports.
  globalThis.MessageChannel = class {
    constructor() {
      this.port1 = { onmessage: null };
      this.port2 = { postMessage: (data) => setImmediate(() => this.port1.onmessage?.({ data })) };
    }
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  document.documentElement.dataset.performanceMode = 'reduced';
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
  globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  globalThis.__sidePanelInvoke = invoke;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-side-panel-'));
  const output = path.join(tempDir, 'harness.cjs');
  await build({
    stdin: { contents: `
      import React, { act, useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { WorkspaceSidePanel, WorkspaceSidePanelContext, useWorkspaceSidePanelController } from '@/components/workspace/WorkspaceSidePanel';
      import { createBrowserActivationController } from '@/components/workspace/browserActivation';
      import { WorkspaceFileLinkContext } from '@/components/workspace/WorkspaceFileLinkContext';
      import { WorkspaceReviewPopover } from '@/components/workspace/WorkspaceReviewPopover';
      import { MarkdownRenderer } from '@/components/history/MarkdownRenderer';
      import { workspaceReviewTriggerRef } from '@/components/workspace/workspaceReviewAnchor';
      import { TooltipProvider } from '@/components/ui/tooltip';
      import { LocaleProvider } from '@/locales';
      let currentPanel;
      function App(props) {
        const panel = useWorkspaceSidePanelController(props.session.runtime_id, false);
        currentPanel = panel;
        const [review, setReview] = useState(true);
        return <LocaleProvider><TooltipProvider><WorkspaceSidePanelContext.Provider value={panel}><WorkspaceFileLinkContext.Provider value={{ workingDir: props.session.project_dir, openFile: path => panel.open('browse', path) }}>
          <button ref={workspaceReviewTriggerRef} onClick={() => setReview(true)}>Review</button>
          <MarkdownRenderer content={props.content} />
          <WorkspaceReviewPopover {...props} isOpen={review} onOpenChange={setReview} isRefreshingGit={false} onRefreshGit={() => {}} />
          <WorkspaceSidePanel controller={panel} width={50} onResizeStart={() => {}} onSelectBrowser={() => panel.open('browser')} onCloseBrowser={props.onCloseBrowser && (() => props.onCloseBrowser(panel))}><div id="retained-browser" hidden={panel.tab !== 'browser'}>Retained browser</div></WorkspaceSidePanel>
        </WorkspaceFileLinkContext.Provider></WorkspaceSidePanelContext.Provider></TooltipProvider></LocaleProvider>;
      }
      export { act, createBrowserActivationController };
      export function mount(node, props) {
        const root = createRoot(node);
        const render = async value => { await act(async () => { root.render(<App {...value} />); }); };
        return { render, panel: () => currentPanel, unmount: () => act(() => root.unmount()) };
      }
    `, resolveDir: desktop, sourcefile: 'side-panel-harness.tsx', loader: 'tsx' },
    outfile: output, bundle: true, platform: 'node', format: 'cjs', target: 'node20', tsconfig: path.join(desktop, 'tsconfig.json'),
    define: { 'import.meta.env.DEV': 'false', 'import.meta.env.VITE_PERF_MODE': 'undefined' }, logLevel: 'silent',
    plugins: [{ name: 'test-boundaries', setup(builder) {
      builder.onResolve({ filter: /gsapMotion/ }, () => ({ path: 'motion', namespace: 'test' }));
      builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: 'ipc', namespace: 'test' }));
      builder.onResolve({ filter: /^@\/lib\/nativeSurfaceOcclusion$/ }, () => ({ path: 'occlusion', namespace: 'test' }));
      builder.onLoad({ filter: /.*/, namespace: 'test' }, ({ path }) => ({ contents: path === 'motion'
        ? 'import { useEffect } from "react"; export const useGSAP = (fn, options) => useEffect(fn, options?.dependencies ?? []); export const ccemMotion = { duration: { quick: 0, base: 0 }, ease: { standard: "none" } }; export const gsap = { utils: { toArray: (s,r) => Array.from((r||document).querySelectorAll(s)) }, set() {}, fromTo() {} }; export const shouldReduceMotion = () => true; export const clearMotionProps = () => {};'
        : path === 'ipc'
        ? 'export const invoke = (...args) => globalThis.__sidePanelInvoke(...args); export const convertFileSrc = p => p;'
        : 'export const useNativeSurfaceOcclusion = open => open; export const useNativeSurfaceOccluded = () => false; export const useNativeSurfaceOcclusionParticipant = () => {};', loader: 'js', resolveDir: desktop }));
    } }],
  });
  const { act, mount, createBrowserActivationController } = await import(pathToFileURL(output).href);
  const root = mount(document.getElementById('root'));
  const props = { session, model, content, onLoadDiff: async () => diff, onLoadSubagents: async () => ({ subagents: [] }) };
  await root.render(props);
  const settle = () => act(async () => { await tick(); });
  const click = async (element) => {
    assert.ok(element, 'click target exists');
    await act(async () => {
      element.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, button: 0, ctrlKey: false }));
      element.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
      element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
      await tick();
    });
  };
  const byText = (text) => [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === text);
  // View buttons are icon-only unless active, so address them by accessible name.
  const view = (label) => document.querySelector(`[role="group"][aria-label="文件视图"] button[aria-label="${label}"]`);
  t.after(async () => { await root.unmount(); dom.window.close(); await fs.rm(tempDir, { recursive: true, force: true }); stop(); });
  return { root, props, click, byText, view, settle, act, createBrowserActivationController };
}

test('the open page closes from its own tab; the panel stays and the button leaves with the page', async (t) => {
  const h = await setup(t, async () => file('x'));
  const pageClose = () => document.querySelector('[data-ccem-browser-page-close]');
  const panel = () => document.querySelector('[data-ccem-workspace-side-panel]').dataset.ccemWorkspaceSidePanel;
  let closed = 0;
  const live = { ...h.props, onCloseBrowser: (controller) => { closed += 1; controller.open('browse'); } };
  await h.root.render(live);
  await h.act(async () => { h.root.panel().open('browse'); });
  assert.equal(pageClose(), null, 'not offered beside an unselected tab');
  await h.act(async () => { h.root.panel().open('browser'); });
  assert.equal(pageClose()?.getAttribute('aria-label'), '关闭网页');
  assert.equal(pageClose().closest('[role="tab"]'), null, 'a button must not nest inside the tab');
  await h.click(pageClose());
  assert.equal(closed, 1);
  assert.equal(panel(), 'browse');
  await h.root.render({ ...live, onCloseBrowser: undefined });
  await h.act(async () => { h.root.panel().open('browser'); });
  assert.equal(pageClose(), null, 'nothing to close without a page');
});

test('changes stays in the side panel; source opens in browse and preserves per-tab files', async (t) => {
  const calls = [];
  const h = await setup(t, async (command, args) => { calls.push({ command, ...args }); return file('# Rendered report\n\n**Ready**\n\n[Next](next.md)'); });
  await h.click(h.byText('改动文件2'));
  assert.equal(Boolean(document.querySelector('[data-ccem-workspace-review-popover]')), false, 'summary closed after navigation');
  assert.equal(document.querySelector('[data-ccem-workspace-side-panel]').dataset.ccemWorkspaceSidePanel, 'changes');
  // Selecting a changed file opens its diff in place — it must not navigate away.
  await h.click(document.querySelector('[data-ccem-change-file][title="docs/report.md"]'));
  await h.settle();
  assert.equal(document.querySelector('[data-ccem-workspace-side-panel]').dataset.ccemWorkspaceSidePanel, 'changes');
  assert.match(document.querySelector('[data-review-page="files"]').textContent, /changed text/);
  // The explicit view-source action is what moves the user into Browse.
  await h.click(document.querySelector('button[aria-label="查看源文件"]'));
  await h.settle();
  assert.equal(document.querySelector('[data-ccem-workspace-side-panel]').dataset.ccemWorkspaceSidePanel, 'browse');
  assert.match(document.querySelector('[data-ccem-file-source]').textContent, /# Rendered report/, 'view-source opens the raw source');
  assert.equal(calls.filter((call) => call.command === 'get_workspace_file_preview').at(-1).workingDir, '/project/one');
  await h.click(h.view('预览'));
  assert.equal(document.querySelector('[data-ccem-markdown-preview] h1')?.textContent, 'Rendered report');
  assert.equal(document.querySelector('[data-ccem-markdown-preview] strong')?.textContent, 'Ready');
  await h.click(h.view('源码'));
  assert.match(document.querySelector('[data-ccem-file-source]').textContent, /# Rendered report/);
  await h.click(h.view('差异'));
  assert.match(document.querySelector('[data-review-page="files"]').textContent, /changed text/);
  const browser = document.getElementById('retained-browser');
  await h.click(h.byText('浏览器'));
  assert.equal(document.getElementById('retained-browser'), browser);
  assert.equal(browser.hidden, false);
  await h.click(h.byText('浏览'));
  assert.match(document.querySelector('[data-ccem-file-source]').textContent, /# Rendered report/, 'browse source survives a tab round trip');
  await h.click(h.view('预览'));
  assert.equal(document.querySelector('[data-ccem-markdown-preview] h1')?.textContent, 'Rendered report');
  await h.click(document.querySelector('[data-ccem-file-link]'));
  assert.equal(browser.hidden, true);
  assert.equal(document.querySelector('[data-ccem-markdown-preview] h1')?.textContent, 'Rendered report');
  await h.click([...document.querySelectorAll('[data-ccem-markdown-preview] a')].find(a => a.textContent === 'Next'));
  assert.equal(calls.filter((call) => call.command === 'get_workspace_file_preview').at(-1).filePath, 'docs/next.md');
  assert.equal(document.querySelector('a[href^="javascript:"]'), null);
});

test('a clean working tree automatically shows the latest commit diff for session files', async (t) => {
  const requests = [];
  const h = await setup(t, async () => file('# Current'));
  const commitDiff = {
    ...diff,
    path: 'docs/report.md',
    lines: [{ kind: 'addition', text: 'committed text', new_line: 1 }],
    commit: 'abc1234',
  };
  await h.root.render({
    ...h.props,
    onLoadDiff: async (filePath, options) => {
      requests.push({ filePath, options });
      return options?.committed ? commitDiff : { ...diff, lines: [] };
    },
  });
  await h.click(h.byText('改动文件2'));
  await h.click(document.querySelector('[data-ccem-change-file][title="docs/report.md"]'));
  await h.settle();
  assert.match(document.querySelector('[data-review-page="files"]').textContent, /committed text/);
  assert.match(document.querySelector('[data-review-page="files"]').textContent, /来自提交 abc1234/);
  assert.deepEqual(requests.at(-1), { filePath: 'docs/report.md', options: { committed: true } });
});

test('agent-drift preview links still open the files tab with the full untruncated path', async (t) => {
  const calls = [];
  const h = await setup(t, async (command, args) => {
    calls.push({ command, ...args });
    return file('# Drift report');
  }, '[Capitalized](ccem-file://Preview?path=design-demos%2Fnatgeo-p1.html) [Hash](ccem-file://preview?path=docs/a#b.md) [Foreign](ccem-file://download?path=docs/x.md)');
  const links = [...document.querySelectorAll('[data-ccem-file-link]')];
  assert.equal(links.length, 2, 'only preview-action links are clickable');
  await h.click(links[0]);
  assert.equal(document.querySelector('[data-ccem-workspace-side-panel]').dataset.ccemWorkspaceSidePanel, 'browse');
  assert.equal(calls.find((call) => call.command === 'get_workspace_file_preview').filePath, 'design-demos/natgeo-p1.html');
  await h.settle();
  // .html previews open in source mode; the file still loads end to end.
  assert.match(document.querySelector('[data-ccem-file-source]')?.textContent ?? '', /Drift report/);
  await h.click(links[1]);
  assert.equal(calls.filter((call) => call.command === 'get_workspace_file_preview').at(-1).filePath, 'docs/a#b.md');
});

test('browser rollback preserves later manual choices and closing fences pending activation', async (t) => {
  const h = await setup(t, async () => file('# Report'));
  let rollback;
  await h.act(async () => { h.root.panel().open('browse', 'docs/report.md'); });
  await h.act(async () => { rollback = h.root.panel().open('browser'); });
  await h.act(async () => { rollback(); });
  assert.equal(h.root.panel().tab, 'browse');
  assert.equal(h.root.panel().filePath, 'docs/report.md');
  await h.act(async () => { rollback = h.root.panel().open('browser'); });
  await h.act(async () => { h.root.panel().open('agents'); rollback(); });
  assert.equal(h.root.panel().tab, 'agents');
  await h.act(async () => { rollback = h.root.panel().open('browser'); });
  await h.act(async () => { h.root.panel().close(); rollback(); });
  assert.equal(h.root.panel().tab, null);
});

test('closing remembers the last tab so reopening does not default to the browser', async (t) => {
  const h = await setup(t, async () => file('# Report'));
  assert.equal(h.root.panel().lastTab, undefined, 'fresh owner has no remembered tab');
  await h.act(async () => { h.root.panel().open('changes'); });
  await h.act(async () => { h.root.panel().close(); });
  assert.equal(h.root.panel().tab, null);
  assert.equal(h.root.panel().lastTab, 'changes');
  await h.act(async () => { h.root.panel().open('browser'); });
  await h.act(async () => { h.root.panel().close(); });
  assert.equal(h.root.panel().lastTab, 'browser');
  await h.act(async () => { h.root.panel().close(); });
  assert.equal(h.root.panel().lastTab, 'browser', 'a repeated close keeps the remembered tab');
});

test('two failed native browser requests restore the original file tab', async (t) => {
  const h = await setup(t, async () => file('# Report'));
  await h.act(async () => { h.root.panel().open('browse', 'docs/report.md'); });
  const activation = h.createBrowserActivationController({
    claim: async () => ({ ...session, is_active: true }),
    reject: async () => {},
    ownerFor: () => session.runtime_id,
    reveal: (_, owner) => h.root.panel().revealBrowser(owner),
  });
  const one = { runtime_id: session.runtime_id, request_id: 'first' };
  const two = { runtime_id: session.runtime_id, request_id: 'second' };
  await h.act(async () => { await activation.request(one); await activation.request(two); });
  await h.act(async () => { activation.complete({ ...one, activated: false }); });
  assert.equal(h.root.panel().tab, 'browser');
  await h.act(async () => { activation.complete({ ...two, activated: false }); });
  assert.equal(h.root.panel().tab, 'browse');
  assert.equal(h.root.panel().filePath, 'docs/report.md');
});

test('Markdown images resolve next to the document through guarded workspace media IPC', async (t) => {
  const calls = [];
  const h = await setup(t, async (command, args) => {
    calls.push({ command, ...args });
    if (command === 'get_workspace_media_preview') return { kind: 'image', data_url: 'data:image/png;base64,AA==', byte_size: 1 };
    return file('# Report\n\n![Diagram](images/diagram.png)');
  });
  await h.click(document.querySelector('[data-ccem-file-link]'));
  await h.settle();
  assert.deepEqual(calls.filter((call) => call.command === 'get_workspace_media_preview').at(-1), { command: 'get_workspace_media_preview', workingDir: '/project/one', filePath: 'docs/images/diagram.png' });
  assert.equal(document.querySelector('[data-ccem-markdown-preview] img')?.getAttribute('src'), 'data:image/png;base64,AA==');
});

test('late diff responses and owner switches cannot replace the current preview', async (t) => {
  let resolveSlow;
  const h = await setup(t, async () => file('# Current'));
  const slowDiff = { ...diff, path: 'slow.md', lines: [{ kind: 'addition', text: 'Stale diff', new_line: 1 }] };
  await h.root.render({
    ...h.props,
    onLoadDiff: (filePath) => filePath === 'slow.md'
      ? new Promise(resolve => { resolveSlow = resolve; })
      : Promise.resolve(diff),
  });
  await h.click(h.byText('改动文件2'));
  await h.click(document.querySelector('[data-ccem-change-file][title="slow.md"]'));
  await h.click(document.querySelector('[data-ccem-change-file][title="docs/report.md"]'));
  await h.act(async () => { resolveSlow(slowDiff); await tick(); });
  assert.match(document.querySelector('[data-review-page="files"]').textContent, /changed text/);
  assert.doesNotMatch(document.querySelector('[data-review-page="files"]').textContent, /Stale diff/);
  await h.click(document.querySelector('[data-ccem-change-file][title="slow.md"]'));
  await h.root.render({ ...h.props, session: { ...session, runtime_id: 'two', project_dir: '/project/two' } });
  await h.act(async () => { resolveSlow(slowDiff); await tick(); });
  assert.equal(document.querySelector('[data-ccem-workspace-side-panel]').dataset.ccemWorkspaceSidePanel, 'closed');
  assert.equal(document.querySelector('[data-review-page="files"]'), null);
});

test('subagent detail opens in the same side panel and renders execution history', async (t) => {
  const h = await setup(t, async () => file(''));
  await h.root.render({ ...h.props, onLoadSubagents: async (id) => ({ subagents: [{ agentId: 'child-one', subagentType: 'Explore', description: 'Inspect files', status: 'completed', toolCount: 1, messageCount: 1 }], detail: id ? [{ uuid: 'child-message', msgType: 'assistant', content: 'Execution completed', segmentIndex: 0, isCompactBoundary: false }] : [] }) });
  await h.click([...document.querySelectorAll('[data-ccem-workspace-review-popover] button')].find(button => button.textContent.trim() === '子 Agent'));
  await h.settle();
  assert.equal(Boolean(document.querySelector('[data-ccem-workspace-review-popover]')), false);
  assert.equal(document.querySelector('[data-ccem-workspace-side-panel]').dataset.ccemWorkspaceSidePanel, 'agents');
  assert.match(document.querySelector('[data-review-page="agents"]').textContent, /Execution completed/);
});
