import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import postcss from 'postcss';
import postcssZoomRem from '../postcss-zoom-rem.js';
import {
  act,
  click,
  deferred,
  desktopDir,
  disposeHarness,
  invalidateHistoryCache,
  mountApp,
  mountSplitHistoryPane,
  navMenuTo,
  query,
  resetHarness as resetHarnessBase,
  settle,
  tauriEventHandlers,
  tauriIsDragRegion,
  typeInto,
  useAppStore,
} from './helpers/navigation-history-dom-harness.mjs';

let backend;
function resetHarness() {
  backend = resetHarnessBase();
  return backend;
}

test.after(async () => {
  await disposeHarness();
});

for (const hidden of [false, true]) {
  test(`tab changes and history traversal render at full opacity immediately (hidden=${hidden})`, async (t) => {
    resetHarness();
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    t.after(() => { delete document.hidden; });
    const unmount = mountApp(query('#root'));
    t.after(async () => { unmount(); await settle(); });
    await settle();
    const assertInstant = (tab) => {
      const page = query('[data-motion-page]');
      assert.equal(page.dataset.motionPage, tab);
      assert.equal(page.style.opacity, '');
      assert.equal(page.style.visibility, '');
      assert.equal(page.style.transform, '');
    };
    navMenuTo('settings');
    assertInstant('settings');
    click('[data-testid="nav-history-back"]');
    assertInstant('workspace');
    click('[data-testid="nav-history-forward"]');
    assertInstant('settings');
  });
}

test('Real App + Workspace: #1 rapid double-Back, #3 cancel in-flight history rollback, #5 stopped live downgrade, #12 focus=history persistence', async (t) => {
  resetHarness();
  const sA = { id: 'sess-a', source: 'claude', display: 'Session A', timestamp: 3000, project: '/repo/a', projectName: 'a' };
  const sB = { id: 'sess-b', source: 'claude', display: 'Session B', timestamp: 2000, project: '/repo/a', projectName: 'a' };
  const sC = { id: 'sess-c', source: 'claude', display: 'Session C', timestamp: 1000, project: '/repo/a', projectName: 'a' };
  backend.overviewSessions = [sA, sB, sC];

  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();

  // Open A (completes normally)
  click('[data-testid="tree-select-claude:sess-a"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a');
  assert.equal(query('[data-testid="history-composer"]')?.dataset.disabled, 'false');

  // Finding #3: click Claude history B with delayed listNativeSessions, immediately switch to Settings!
  const gateB = deferred();
  backend.nextListNativeGate = gateB;
  click('[data-testid="tree-select-claude:sess-b"]');
  navMenuTo('settings');
  await settle();
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'settings');
  gateB.resolve();
  await settle();
  // Return to Workspace -> MUST show intact Session A (NOT half-loaded/stuck B)!
  navMenuTo('workspace');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.loading, 'false');
  assert.equal(query('[data-testid="history-composer"]')?.dataset.disabled, 'false');

  // Open B and C cleanly, then test Finding #1 (rapid double-Back without awaiting B!).
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-b');
  click('[data-testid="tree-select-claude:sess-c"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-c');

  const slowBackGate = deferred();
  backend.nextListNativeGate = slowBackGate;
  // Two rapid Back clicks with NO await in between!
  click('[data-testid="nav-history-back"]');
  click('[data-testid="nav-history-back"]');
  slowBackGate.resolve();
  await settle(40);
  assert.equal(
    query('[data-testid="history-detail"]')?.dataset.sessionKey,
    'claude:sess-a',
    'two rapid Back clicks from C must land on A, not stall on B',
  );

  // Finding #12: focus=history on a live session stays in history on 1st AND 2nd Back!
  backend.nativeSessions = [{
    runtime_id: 'rt-live-a',
    provider: 'claude',
    codex_isolated: false,
    provider_session_id: 'sess-a',
    project_dir: '/repo/a',
    env_name: 'official',
    status: 'running',
    is_active: true,
    created_at: '2026-12-19T10:00:00Z',
    updated_at: '2026-12-19T10:05:00Z',
    last_event_seq: 3,
  }];
  act(() => {
    tauriEventHandlers.get('ccem-control-request')?.({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=claude&idKind=provider&id=sess-a&focus=history',
      },
    });
  });
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a');

  navMenuTo('settings');
  await settle();
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a', '1st Back stays history');

  click('[data-testid="nav-history-forward"]');
  await settle();
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'settings');
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a', '2nd Back still stays history');

  // Finding #5: open live A -> switch to B -> backend stops A -> Back downgrades A to history!
  click('[data-testid="tree-select-claude:sess-a"]');
  await settle();
  assert.equal(query('[data-testid="native-view-rt-live-a"]')?.dataset.visible, 'true');
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  backend.nativeSessions = [{ ...backend.nativeSessions[0], status: 'stopped', is_active: false }];
  const callsBefore = backend.listNativeCalls;
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.ok(backend.listNativeCalls > callsBefore, 'Back must consult authoritative listNativeSessions');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a');
});

test('Real App + Workspace: #2 cold-start restore guard, #4 async create/continue focus & cursor sync, #11 Compose dir + draft', async (t) => {
  resetHarness();
  localStorage.setItem('ccem-workspace-live-runtime', 'rt-startup');
  localStorage.setItem('ccem-workspace-live-runtimes', JSON.stringify(['rt-startup']));
  backend.nativeSessions = [{
    runtime_id: 'rt-startup',
    provider: 'claude',
    codex_isolated: false,
    provider_session_id: 'prov-startup',
    project_dir: '/repo/startup',
    env_name: 'official',
    status: 'running',
    is_active: true,
    created_at: '2026-12-19T10:00:00Z',
    updated_at: '2026-12-19T10:05:00Z',
    last_event_seq: 1,
  }];
  const sA = { id: 'hist-a', source: 'claude', display: 'Hist A', timestamp: 3000, project: '/repo/a', projectName: 'a' };
  const sB = { id: 'hist-b', source: 'claude', display: 'Hist B', timestamp: 2000, project: '/repo/a', projectName: 'a' };
  backend.overviewSessions = [sA, sB];

  // Startup restores immediately alongside history. Hold the actual IPC so
  // the Settings gesture happens before the persisted selection resolves.
  const restoreGate = deferred();
  backend.nextListNativeGate = restoreGate;
  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();

  assert.ok(backend.nextListNativeGate === null, 'startup requested native sessions');
  assert.ok(query('[data-testid="compose-composer"]'));
  navMenuTo('settings');
  await settle();
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'settings');
  restoreGate.resolve();
  const deferredCallbacks = [...globalThis.__testScheduledDeferred];
  globalThis.__testScheduledDeferred = [];
  await act(async () => {
    for (const cb of deferredCallbacks) cb();
  });
  await settle();
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'settings', 'startup restore must NOT hijack Settings');
  // Back -> Compose, Forward -> Settings (Settings entry was NOT replaced by rt-startup!)
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'workspace');
  click('[data-testid="nav-history-forward"]');
  await settle();
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'settings');

  // Finding #11: Compose dir change via Cmd+O + unsent draft survive leaving & Back!
  click('[data-testid="nav-history-back"]');
  await settle();
  backend.nextDirectoryPick = '/repo/b';
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', metaKey: true, bubbles: true, cancelable: true }));
  });
  await settle();
  assert.equal(query('[data-testid="compose-composer"]')?.dataset.workingDir, '/repo/b');
  typeInto('[data-testid="compose-composer-input"]', 'my unsent draft in repo b');
  await settle();

  // Leave Compose -> open Hist A -> click Back -> dir MUST stay /repo/b AND draft preserved!
  click('[data-testid="tree-select-claude:hist-a"]');
  await settle();
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-testid="compose-composer"]')?.dataset.workingDir, '/repo/b');
  assert.equal(query('[data-testid="compose-composer-input"]')?.value, 'my unsent draft in repo b');

  // Finding #4 (part 1): Compose submit delayed -> switch to Settings -> create completes -> stays on Settings, Back -> Compose!
  const createGate = deferred();
  backend.nextCreateNativeGate = createGate;
  backend.nextCreateSummary = {
    runtime_id: 'rt-from-compose',
    provider: 'claude',
    codex_isolated: false,
    provider_session_id: 'prov-from-compose',
    project_dir: '/repo/b',
    env_name: 'official',
    status: 'running',
    is_active: true,
    created_at: '2026-12-19T10:10:00Z',
    updated_at: '2026-12-19T10:10:00Z',
    last_event_seq: 1,
  };
  click('[data-testid="compose-composer-submit"]');
  navMenuTo('settings');
  await settle();
  createGate.resolve();
  await settle();
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'settings', 'async create must NOT push over Settings');
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'workspace', 'first Back from Settings leaves Settings immediately');

  // Finding #4 (part 2): History A continuation delayed -> switch to Hist B -> create completes -> B keeps focus, Back -> promoted live A!
  click('[data-testid="tree-select-claude:hist-a"]');
  await settle();
  typeInto('[data-testid="history-composer-input"]', 'continue A');
  const continueGate = deferred();
  backend.nextCreateNativeGate = continueGate;
  backend.nextCreateSummary = {
    runtime_id: 'rt-cont-a',
    provider: 'claude',
    codex_isolated: false,
    provider_session_id: 'hist-a',
    project_dir: '/repo/a',
    env_name: 'official',
    status: 'running',
    is_active: true,
    created_at: '2026-12-19T10:12:00Z',
    updated_at: '2026-12-19T10:12:00Z',
    last_event_seq: 1,
  };
  click('[data-testid="history-composer-submit"]');
  click('[data-testid="tree-select-claude:hist-b"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:hist-b');
  continueGate.resolve();
  await settle();
  // Focus MUST stay on Hist B (not stolen by A)!
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:hist-b');
  // One Back returns to promoted live A!
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-testid="native-view-rt-cont-a"]')?.dataset.visible, 'true');
});

test('Real App + Workspace: #6 archived native split readOnly, #7 Codex isolated link, #8 >240 Cron link, #9 non-primary pointerdown, #13 unarchive', async (t) => {
  resetHarness();
  const sharedCodex = { id: 'dup-id', source: 'codex', codexIsolated: false, display: 'Shared Codex', timestamp: 4000, project: '/repo/c', projectName: 'c' };
  const isolatedCodex = { id: 'dup-id', source: 'codex', codexIsolated: true, display: 'Isolated Codex', timestamp: 3000, project: '/repo/c', projectName: 'c' };
  const olderBeyond240 = { id: 'old-300', source: 'claude', display: 'Older 300', timestamp: 500, project: '/repo/old', projectName: 'old' };
  const sLiveA = { id: 'prov-live-a', source: 'claude', display: 'Live A', timestamp: 5000, project: '/repo/a', projectName: 'a' };
  const sEndedB = { id: 'prov-ended-b', source: 'claude', display: 'Ended B', timestamp: 4500, project: '/repo/a', projectName: 'a' };

  backend.overviewSessions = [sLiveA, sEndedB, sharedCodex, isolatedCodex];
  backend.fullOverviewSessions = [sLiveA, sEndedB, sharedCodex, isolatedCodex, olderBeyond240];
  backend.nativeSessions = [
    {
      runtime_id: 'rt-live-a',
      provider: 'claude',
      codex_isolated: false,
      provider_session_id: 'prov-live-a',
      project_dir: '/repo/a',
      env_name: 'official',
      status: 'running',
      is_active: true,
      created_at: '2026-12-19T10:00:00Z',
      updated_at: '2026-12-19T10:05:00Z',
      last_event_seq: 2,
    },
    {
      runtime_id: 'rt-ended-b',
      provider: 'claude',
      codex_isolated: false,
      provider_session_id: 'prov-ended-b',
      project_dir: '/repo/a',
      env_name: 'official',
      status: 'stopped',
      is_active: false,
      created_at: '2026-12-19T10:00:00Z',
      updated_at: '2026-12-19T10:04:00Z',
      last_event_seq: 2,
    },
    {
      runtime_id: 'rt-codex-iso',
      provider: 'codex',
      codex_isolated: true,
      provider_session_id: 'dup-id',
      project_dir: '/repo/c',
      env_name: 'official',
      status: 'stopped',
      is_active: false,
      created_at: '2026-12-19T10:00:00Z',
      updated_at: '2026-12-19T10:03:00Z',
      last_event_seq: 1,
    },
  ];

  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();

  // Finding #8: From Cron tab, open a >240 older session via ccem:// link!
  navMenuTo('cron');
  await settle();
  globalThis.__testCronLink = 'ccem://workspace/session?source=claude&idKind=provider&id=old-300&focus=history';
  click('[data-testid="cron-open-link"]');
  await settle(40);
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'workspace');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:old-300');
  assert.ok(backend.overviewLimits.includes(0), 'deep link must fall back to limit=0 unlimited overview');
  // Back returns to Cron!
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'cron');

  // Invalid Cron link stays on Cron without corrupting cursor!
  globalThis.__testCronLink = 'ccem://workspace/session?source=claude&idKind=provider&id=does-not-exist&focus=history';
  click('[data-testid="cron-open-link"]');
  await settle(40);
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'cron');

  // Finding #7: ccem:// link pointing to isolated Codex runtime opens ISOLATED history (NOT shared)!
  globalThis.__testCronLink = 'ccem://workspace/session?source=codex&idKind=runtime&id=rt-codex-iso&providerSessionId=dup-id&cwd=%2Frepo%2Fc&focus=history';
  click('[data-testid="cron-open-link"]');
  await settle(40);
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'codex:isolated:dup-id');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.codexIsolated, 'true');

  // Finding #6 + #9: Split view with Live A + Ended Native B -> side-button pointerdown on unfocused A + archive B read-only!
  click('[data-testid="tree-select-claude:prov-live-a"]');
  await settle();
  click('[data-testid="tree-split-claude:prov-ended-b"]');
  await settle();
  assert.equal(query('[data-testid="native-view-rt-ended-b"]')?.dataset.focused, 'true');
  assert.equal(query('[data-testid="native-view-rt-ended-b"]')?.dataset.hasResumeTerminal, 'true');

  // Finding #9: Hover unfocused pane A and press mouse Back side button (button 3) -> ONE clean back to A (not B -> A -> B)!
  const paneA = query('[data-ccem-split-pane="rt-live-a"]');
  assert.ok(paneA, 'split pane A must exist');
  act(() => {
    paneA.dispatchEvent(new MouseEvent('pointerdown', { button: 3, bubbles: true, cancelable: true }));
    paneA.dispatchEvent(new MouseEvent('mousedown', { button: 3, bubbles: true, cancelable: true }));
    paneA.dispatchEvent(new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true }));
    paneA.dispatchEvent(new MouseEvent('auxclick', { button: 3, bubbles: true, cancelable: true }));
  });
  await settle();
  assert.equal(query('[data-testid="native-view-rt-live-a"]')?.dataset.focused, 'true', 'side button on unfocused pane A performs ONE back step to A');

  // Forward back to Ended B, then Archive B -> native split pane B becomes strictly readOnly with NO onResumeTerminal!
  click('[data-testid="nav-history-forward"]');
  await settle();
  assert.equal(query('[data-testid="native-view-rt-ended-b"]')?.dataset.focused, 'true');
  click('[data-testid="tree-archive-claude:prov-ended-b"]');
  await settle();
  assert.equal(query('[data-testid="native-view-rt-ended-b"]')?.dataset.readonly, 'true');
  assert.equal(query('[data-testid="native-view-rt-ended-b"]')?.dataset.hasResumeTerminal, 'false');
  // Back to A, Forward to B -> B stays readOnly with NO onResumeTerminal!
  click('[data-testid="nav-history-back"]');
  await settle();
  click('[data-testid="nav-history-forward"]');
  await settle();
  assert.equal(query('[data-testid="native-view-rt-ended-b"]')?.dataset.readonly, 'true');
  assert.equal(query('[data-testid="native-view-rt-ended-b"]')?.dataset.hasResumeTerminal, 'false');

  // Finding #13: Open archived single-view session -> strictly read-only -> Unarchive -> immediately editable!
  click('[data-testid="tree-open-first-archived"]');
  await settle();
  assert.ok(query('[data-ccem-archived-readonly="true"]'), 'archived single view shows read-only notice');
  assert.ok(query('[data-testid="history-composer"]') === null, 'archived single view hides composer');
  click('[data-testid="tree-unarchive-first"]');
  await settle();
  assert.ok(query('[data-ccem-archived-readonly="true"]') === null, 'unarchived session clears read-only notice');
  assert.ok(query('[data-testid="history-composer"]'), 'unarchived session immediately restores editable composer');
});

test('Finding #15 & Tauri 2.11.5 drag.js: 880px + 200% zoom + update + 60% browser + sidebar collapsed + macOS fullscreen traffic lights have zero overlap or clipping', async (t) => {
  resetHarness();
  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();

  // Tauri 2.11.5 drag.js exact rules on Workspace & non-Workspace topbars.
  const stripOuter = query('.workspace-status-strip');
  const stripInner = stripOuter.firstElementChild;
  assert.equal(tauriIsDragRegion(stripOuter), true);
  assert.equal(tauriIsDragRegion(stripInner), true);

  const navAnchor = query('[data-testid="app-nav-history-controls"]');
  const backBtn = query('[data-testid="nav-history-back"]');
  assert.equal(tauriIsDragRegion(navAnchor), true);
  assert.equal(tauriIsDragRegion(backBtn), false);
  assert.equal(tauriIsDragRegion(backBtn.parentElement), false);

  navMenuTo('settings');
  await settle();
  assert.equal(tauriIsDragRegion(query('.app-titlebar-row')), true);

  // Compile REAL index.css through REAL postcssZoomRem and verify 200% zoom (1rem = 32px) geometry!
  const rawCss = await fs.readFile(path.join(desktopDir, 'src', 'index.css'), 'utf8');
  const compiled = await postcss([postcssZoomRem()]).process(rawCss, {
    from: path.join(desktopDir, 'src', 'index.css'),
  });
  const readVarPxAt200 = (prop) => {
    const remMatch = compiled.css.match(new RegExp(`${prop}:\\s*([\\d.]+)rem`));
    if (remMatch) return Number(remMatch[1]) * 32;
    const pxMatch = compiled.css.match(new RegExp(`${prop}:\\s*([\\d.]+)px`));
    if (pxMatch) return Number(pxMatch[1]);
    assert.fail(`missing CSS variable ${prop}`);
  };

  // 1. Fullscreen macOS traffic lights right edge vs AppNavigation left edge at 200% zoom:
  const wcInsetLeft = readVarPxAt200('--ccem-window-controls-inset-left');
  const wcSize = readVarPxAt200('--ccem-window-controls-size');
  const wcGap = readVarPxAt200('--ccem-window-controls-gap');
  const fullscreenTrafficLightsRight = wcInsetLeft + wcSize * 3 + wcGap * 2;
  const windowControlsWidth = 78;
  const gapEffective = Math.min(readVarPxAt200('--ccem-sidebar-toggle-gap'), readVarPxAt200('--ccem-titlebar-gap-max'));
  const navMenuLeft = windowControlsWidth + gapEffective;
  assert.ok(
    fullscreenTrafficLightsRight < navMenuLeft,
    `fullscreen traffic lights right edge (${fullscreenTrafficLightsRight}px) must not overlap AppNavigation (${navMenuLeft}px) at 200% zoom`,
  );

  // 2. Complete topbar button budget at 880px + 200% zoom + update visible + 60% browser split + sidebar collapsed:
  const btnEffective = Math.min(readVarPxAt200('--ccem-sidebar-toggle-size'), readVarPxAt200('--ccem-titlebar-control-max-size'));
  const tightGapEffective = Math.min(readVarPxAt200('--ccem-nav-history-gap'), readVarPxAt200('--ccem-titlebar-tight-gap-max'));
  const navHistoryWidth = btnEffective * 2 + tightGapEffective;
  const updateEffective = Math.min(readVarPxAt200('--ccem-update-indicator-size'), readVarPxAt200('--ccem-titlebar-control-max-size'));
  const leadingChromeWidth = windowControlsWidth + gapEffective + btnEffective + tightGapEffective + navHistoryWidth + updateEffective;

  const sidebarToggleAndNewSessionWidth = btnEffective * 2 + 8; // PanelLeft + SquarePen + mr-1 at 200%
  const rightPaddingAtBrowserOpen = 8; // pr-1 at 200%
  const requiredWorkspaceColumnWidth = leadingChromeWidth + sidebarToggleAndNewSessionWidth + rightPaddingAtBrowserOpen;
  const minWorkspaceColumnAtMax60Browser = 880 * 0.4; // 352px

  assert.ok(
    requiredWorkspaceColumnWidth <= minWorkspaceColumnAtMax60Browser,
    `nav + update + sidebar toggle + new session (${requiredWorkspaceColumnWidth}px) must fit inside min workspace column (${minWorkspaceColumnAtMax60Browser}px) at 880px + 200% zoom`,
  );
  assert.ok(
    btnEffective < readVarPxAt200('--ccem-titlebar-height'),
    `effective button height (${btnEffective}px) fits inside titlebar height at 200% zoom`,
  );
});

test('typing in an existing draft does not rerender the project tree for each character', async t => {
  resetHarness();
  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();
  click('[data-testid="tree-new-session"]');
  await settle();
  const input = '[data-testid="compose-composer-input"]';
  typeInto(input, 'a');
  await settle();
  const start = backend.projectTreeRenders;
  assert.ok(start > 0);
  for (const value of ['ab', 'abc', 'abcd', 'abcde']) typeInto(input, value);
  assert.equal(query(input).value, 'abcde');
  assert.equal(backend.projectTreeRenders, start);
  typeInto(input, '');
});

test('cron submission keeps invalid input and clears the accepted request on return to compose', async t => {
  resetHarness();
  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();
  click('[data-testid="tree-new-session"]');
  await settle();
  const field = '[data-testid="compose-composer-input"]';
  const submit = '[data-testid="compose-composer-submit"]';
  typeInto(field, '/ccem-cron');
  click(submit);
  await settle();
  assert.equal(backend.creations.length, 0);
  assert.equal(query(field).value, '/ccem-cron');
  typeInto(field, '/ccem-cron daily summary');
  click(submit);
  await settle();
  assert.equal(backend.creations.length, 1);
  assert.match(backend.creations[0].initialPrompt, /daily summary/);
  assert.equal(backend.creations[0].useSharedMemory, false);
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query(field).value, '');
});

test('a native history todo stays with its session during navigation', async t => {
  resetHarness();
  const at = '2026-12-19T10:00:00Z';
  backend.nativeSessions = [{
    runtime_id: 'native-failed', project_dir: '/repo/a', provider: 'claude',
    display_title: 'Worker', provider_session_id: null, last_event_seq: 2, status: 'error',
    is_active: false, updated_at: at, created_at: at,
  }];
  backend.nativeReplay = id => ({
    events: [
      { runtime_id: id, seq: 1, occurred_at: at, payload: {
        type: 'tool_use_started', tool_use_id: 'todo-1', raw_name: 'TodoWrite', input_summary: '',
        category: { category: 'task_mgmt', raw_name: 'TodoWrite' }, needs_response: false,
        todo_snapshot: { version: 1, provider: 'claude', source: 'TodoWrite', revision: 1,
          items: [{ id: 'task', text: 'worker draft', status: 'pending' }] },
      } },
      { runtime_id: id, seq: 2, occurred_at: at, payload: { type: 'lifecycle', stage: 'error', detail: 'stopped' } },
    ],
    oldest_available_seq: 1, newest_available_seq: 2, snapshot_newest_seq: 2,
    has_more: false, next_cursor: 2, source_available: true, gap_detected: false,
  });
  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();
  navMenuTo('history');
  await settle();
  click('[data-testid="receipt-source"]');
  await settle();
  const review = '[data-ccem-workspace-review-trigger]';
  const tasks = '[data-testid="review-todos"]';
  click(review);
  await settle();
  assert.equal(query(tasks).textContent, 'worker draft');
  click('[data-testid="tree-new-session"]');
  await settle();
  click(review);
  await settle();
  assert.equal(query(tasks).textContent, '');
});

test('split history respects archives and resumes editable sessions with their saved controls', async (t) => {
  const session = {
    id: 'arch-split-1',
    source: 'claude',
    display: 'Archived Split Session',
    timestamp: 1_700_000_000_000,
    project: '/repo/a',
    projectName: 'a',
    archived: true,
  };
  const initialControls = { envName: 'official', permMode: 'dev', effort: 'max' };

  const unmountReadOnly = mountSplitHistoryPane(query('#root'), {
    session,
    initialControls,
    readOnly: true,
    onResume: async () => true,
  });
  await settle();
  assert.ok(query('[data-ccem-archived-readonly="true"]'));
  assert.ok(query('[data-testid="history-composer"]') === null);
  unmountReadOnly();
  await settle();

  const expected = { envName: 'project-qa', permMode: 'readonly', effort: 'low' };
  const resumes = [];
  const unmountEditable = mountSplitHistoryPane(query('#root'), {
    session: { ...session, archived: false },
    initialControls: expected,
    readOnly: false,
    onResume: async (payload, controls) => { resumes.push([payload.text, controls]); return true; },
  });
  t.after(async () => { unmountEditable(); await settle(); });
  await settle();
  assert.ok(query('[data-ccem-archived-readonly="true"]') === null);
  assert.ok(query('[data-testid="history-composer"]'));
  typeInto('[data-testid="history-composer-input"]', 'continue in QA');
  click('[data-testid="history-composer-submit"]');
  await settle();
  assert.deepEqual(resumes, [['continue in QA', { ...expected, model: null }]]);
});

test('Round 2 regressions F1, F2, F3, F9, F10: consecutive cancel rollback, truncated branch isolation, draft/route preservation, canceled Back button reset, and delayed Cmd+O guard', async (t) => {
  resetHarness();
  const sA = { id: 'sess-a', source: 'claude', display: 'Session A', timestamp: 4000, project: '/repo/a', projectName: 'a' };
  const sB = { id: 'sess-b', source: 'claude', display: 'Session B', timestamp: 3000, project: '/repo/a', projectName: 'a' };
  const sC = { id: 'sess-c', source: 'claude', display: 'Session C', timestamp: 2000, project: '/repo/a', projectName: 'a' };
  backend.overviewSessions = [sA, sB, sC];

  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();

  // F10: Compose starts at /repo/initial -> Cmd+O hangs -> tray-open-tab switches to Settings -> picker resolves /repo/b -> Settings MUST remain intact!
  const pickGate = deferred();
  backend.nextDirectoryPick = '/repo/b';
  backend.nextDirectoryPickGate = pickGate;
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', metaKey: true, bubbles: true, cancelable: true }));
  });
  const trayHandler = tauriEventHandlers.get('tray-open-tab');
  assert.ok(trayHandler, 'tray-open-tab listener must be registered');
  act(() => trayHandler({ payload: { tab: 'settings' } }));
  await settle();
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'settings');
  pickGate.resolve();
  await settle();
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'settings');
  // Back -> Compose (/repo/initial), Forward -> Settings!
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'workspace');
  assert.equal(query('[data-testid="compose-composer"]')?.dataset.workingDir, '/repo/initial');
  click('[data-testid="nav-history-forward"]');
  await settle();
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'settings');

  // Return to Workspace and test F1: A loaded -> click B (pending) -> click C (pending) -> Settings -> release B & C -> return Workspace -> A intact!
  click('[data-testid="nav-history-back"]');
  await settle();
  click('[data-testid="tree-select-claude:sess-a"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.loading, 'false');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.msgCount, '1');

  const gateB = deferred();
  const gateC = deferred();
  backend.nextListNativeGates.push(gateB, gateC);
  click('[data-testid="tree-select-claude:sess-b"]');
  click('[data-testid="tree-select-claude:sess-c"]');
  navMenuTo('settings');
  await settle();
  gateB.resolve();
  gateC.resolve();
  await settle();
  navMenuTo('workspace');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a', 'F1: consecutive cancel must restore committed A');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.loading, 'false', 'F1: restored A must not be stuck loading');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.msgCount, '1', 'F1: restored A keeps its messages');
  assert.equal(query('[data-testid="history-composer"]')?.dataset.disabled, 'false', 'F1: restored A composer remains enabled');

  // F3 (part 1): History A continue hangs -> switch to B -> type draft-B + select custom route -> release A -> draft-B & route preserved!
  typeInto('[data-testid="history-composer-input"]', 'continue A');
  const contAGate = deferred();
  backend.nextCreateNativeGate = contAGate;
  backend.nextCreateSummary = {
    runtime_id: 'rt-f3-a',
    provider: 'claude',
    codex_isolated: false,
    provider_session_id: 'sess-a',
    project_dir: '/repo/a',
    env_name: 'official',
    status: 'running',
    is_active: true,
    created_at: '2026-12-19T10:00:00Z',
    updated_at: '2026-12-19T10:05:00Z',
    last_event_seq: 1,
  };
  click('[data-testid="history-composer-submit"]');
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  typeInto('[data-testid="history-composer-input"]', 'draft-B');
  click('[data-testid="history-select-custom-route"]');
  await settle();
  assert.equal(query('[data-testid="history-composer-input"]')?.value, 'draft-B');
  assert.equal(query('[data-testid="history-composer"]')?.dataset.routeOptIn, 'true');
  assert.equal(query('[data-testid="history-composer"]')?.dataset.routeProfileId, 'custom');
  contAGate.resolve();
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-b');
  assert.equal(query('[data-testid="history-composer-input"]')?.value, 'draft-B', 'F3: late A submit must not clear draft-B');
  assert.equal(query('[data-testid="history-composer"]')?.dataset.routeOptIn, 'true', 'F3: late A submit must not reset route optIn');
  assert.equal(query('[data-testid="history-composer"]')?.dataset.routeProfileId, 'custom', 'F3: late A submit must not reset route profileId');

  // F3 (part 2): Compose submit hangs -> jump to C -> Back to Compose -> type draft-2 -> release 1st create -> draft-2 preserved!
  click('[data-testid="tree-new-session"]');
  await settle();
  typeInto('[data-testid="compose-composer-input"]', 'draft-1');
  const composeGate = deferred();
  backend.nextCreateNativeGate = composeGate;
  backend.nextCreateSummary = {
    runtime_id: 'rt-f3-compose',
    provider: 'claude',
    codex_isolated: false,
    provider_session_id: 'prov-f3-compose',
    project_dir: '/repo/initial',
    env_name: 'official',
    status: 'running',
    is_active: true,
    created_at: '2026-12-19T10:06:00Z',
    updated_at: '2026-12-19T10:06:00Z',
    last_event_seq: 1,
  };
  click('[data-testid="compose-composer-submit"]');
  click('[data-testid="tree-select-claude:sess-c"]');
  await settle();
  click('[data-testid="nav-history-back"]');
  await settle();
  typeInto('[data-testid="compose-composer-input"]', 'draft-2');
  await settle();
  composeGate.resolve();
  await settle();
  assert.equal(query('[data-testid="compose-composer-input"]')?.value, 'draft-2', 'F3: late Compose submit must not wipe second draft');

  // F2: A -> B -> continue B (pending) -> Back to A -> switch Settings (truncates B) -> release B -> Back goes straight to A, Forward is Settings (never truncated B)!
  backend.nativeSessions = [];
  click('[data-testid="tree-select-claude:sess-a"]');
  await settle();
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  typeInto('[data-testid="history-composer-input"]', 'continue B before truncate');
  const contBGate = deferred();
  backend.nextCreateNativeGate = contBGate;
  backend.nextCreateSummary = {
    runtime_id: 'rt-f2-b',
    provider: 'claude',
    codex_isolated: false,
    provider_session_id: 'sess-b',
    project_dir: '/repo/a',
    env_name: 'official',
    status: 'running',
    is_active: true,
    created_at: '2026-12-19T10:08:00Z',
    updated_at: '2026-12-19T10:08:00Z',
    last_event_seq: 1,
  };
  click('[data-testid="history-composer-submit"]');
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a');
  navMenuTo('settings');
  await settle();
  assert.equal(query('[data-testid="nav-history-forward"]')?.disabled, true);
  contBGate.resolve();
  await settle();
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'settings');
  assert.equal(query('[data-testid="nav-history-forward"]')?.disabled, true, 'F2: Forward must remain disabled after stale truncated promotion');
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a', 'F2: Back from Settings returns directly to A');
  click('[data-testid="nav-history-forward"]');
  await settle();
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'settings', 'F2: Forward returns to Settings, never truncated B');

  // F9 (async cache-miss Back): At stack tip B (Forward disabled), open >240 overflow session X
  // then return to B so Back targets uncached X -> Back hangs -> invalid ccem:// link cancels Back -> Forward MUST be disabled!
  backend.nativeSessions = [];
  const overflowX = { id: 'f9-overflow-x', source: 'claude', display: 'Overflow X', timestamp: 100, project: '/repo/a', projectName: 'a' };
  backend.fullOverviewSessions = [...backend.overviewSessions, overflowX];
  const controlHandler = tauriEventHandlers.get('ccem-control-request');
  assert.ok(controlHandler, 'ccem-control-request listener must be registered');
  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=claude&idKind=provider&id=f9-overflow-x&focus=history',
      },
    });
  });
  await settle(40);
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:f9-overflow-x');
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  // Trigger a focus refresh so overflow X drops out of the 240-session in-memory
  // list, forcing Back onto the authoritative async cache-miss path.
  invalidateHistoryCache();
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  await settle(260);
  assert.equal(query('[data-testid="nav-history-forward"]')?.disabled, true);
  const backCancelGate = deferred();
  backend.nextListNativeGates.push(backCancelGate);
  click('[data-testid="nav-history-back"]');
  // Trigger nonexistent ccem:// link via ccem-control-request while async Back is pending!
  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=claude&idKind=provider&id=missing-f9&focus=history',
      },
    });
  });
  backCancelGate.resolve();
  await settle(40);
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-b');
  assert.equal(query('[data-testid="nav-history-forward"]')?.disabled, true, 'F9: canceled async Back must immediately disable Forward button');
});

test('Round 2 regressions F4, F5, F6, F7, F8: stopped ccem link downgrade, Codex dual-runtime isolation, >240 pet open, menu return focus=history, cold-start archive unarchive', async (t) => {
  resetHarness();
  const sA = { id: 'sess-a', source: 'claude', display: 'Session A', timestamp: 5000, project: '/repo/a', projectName: 'a' };
  const sB = { id: 'sess-b', source: 'claude', display: 'Session B', timestamp: 4500, project: '/repo/a', projectName: 'a' };
  const sharedCodex = { id: 'dup', source: 'codex', codexIsolated: false, display: 'Codex Shared', timestamp: 4000, project: '/repo/c', projectName: 'c' };
  const isolatedCodex = { id: 'dup', source: 'codex', codexIsolated: true, display: 'Codex Isolated', timestamp: 3500, project: '/repo/c', projectName: 'c' };
  const petOlderX = { id: 'pet-old-x', source: 'claude', display: 'Pet Older X', timestamp: 1000, project: '/repo/old', projectName: 'old' };
  const coldArchivedX = { id: 'cold-arch-x', source: 'claude', display: 'Cold Archived X', timestamp: 2500, project: '/repo/a', projectName: 'a', archived: true };

  backend.overviewSessions = [sA, sB, sharedCodex, isolatedCodex];
  backend.fullOverviewSessions = [sA, sB, sharedCodex, isolatedCodex, petOlderX];
  backend.archivedSessions = [coldArchivedX];
  backend.nativeSessions = [
    {
      runtime_id: 'rt-a',
      provider: 'claude',
      codex_isolated: false,
      provider_session_id: 'sess-a',
      project_dir: '/repo/a',
      env_name: 'official',
      status: 'running',
      is_active: true,
      created_at: '2026-12-19T10:00:00Z',
      updated_at: '2026-12-19T10:05:00Z',
      last_event_seq: 1,
    },
    {
      runtime_id: 'iso',
      provider: 'codex',
      codex_isolated: true,
      provider_session_id: 'dup',
      project_dir: '/repo/c',
      env_name: 'official',
      status: 'stopped',
      is_active: false,
      created_at: '2026-12-19T09:00:00Z',
      updated_at: '2026-12-19T09:05:00Z',
      last_event_seq: 1,
    },
    {
      runtime_id: 'shared',
      provider: 'codex',
      codex_isolated: false,
      provider_session_id: 'dup',
      project_dir: '/repo/c',
      env_name: 'official',
      status: 'stopped',
      is_active: false,
      created_at: '2026-12-19T09:00:00Z',
      updated_at: '2026-12-19T10:15:00Z', // newer than iso!
      last_event_seq: 1,
    },
  ];

  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();

  // F8: Cold start has coldArchivedX ONLY in archivedSessions -> open from archive list -> unarchive (same fields except archived:false) -> immediately editable + survives B -> Back!
  click('[data-testid="tree-open-first-archived"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:cold-arch-x');
  assert.ok(query('[data-ccem-archived-readonly="true"]'));
  assert.ok(query('[data-testid="history-composer"]') === null);
  click('[data-testid="tree-unarchive-first"]');
  await settle();
  assert.ok(query('[data-ccem-archived-readonly="true"]') === null, 'F8: unarchive immediately clears read-only notice');
  assert.ok(query('[data-testid="history-composer"]'), 'F8: unarchive immediately restores editable composer');
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:cold-arch-x');
  assert.ok(query('[data-ccem-archived-readonly="true"]') === null, 'F8: replay after unarchive stays editable');
  assert.ok(query('[data-testid="history-composer"]'));

  // F7: Still-running A opened via focus=history -> Settings -> menu back to Workspace -> Cron -> Back -> MUST stay history A (not live)!
  const controlHandler = tauriEventHandlers.get('ccem-control-request');
  assert.ok(controlHandler, 'ccem-control-request listener must be registered');
  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=claude&idKind=provider&id=sess-a&focus=history',
      },
    });
  });
  await settle(40);
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a');
  navMenuTo('settings');
  await settle();
  navMenuTo('workspace');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a');
  navMenuTo('cron');
  await settle();
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a', 'F7: Back after menu return to Workspace must preserve focus=history');
  assert.equal(query('[data-testid="native-view-rt-a"]')?.dataset.visible ?? 'false', 'false');

  // F4: Open live A -> switch to B -> stop A in backend while stale active remains in memory -> Back downgrades A -> open B -> ccem://...focus=live MUST query listNativeSessions and open history A!
  click('[data-testid="tree-select-claude:sess-a"]');
  await settle();
  assert.equal(query('[data-testid="native-view-rt-a"]')?.dataset.visible, 'true');
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  backend.nativeSessions = backend.nativeSessions.map((s) =>
    s.runtime_id === 'rt-a' ? { ...s, is_active: false, status: 'stopped' } : s,
  );
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a');
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  const listCallsBeforeLink = backend.listNativeCalls;
  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=claude&idKind=runtime&id=rt-a&focus=live',
      },
    });
  });
  await settle(40);
  assert.ok(backend.listNativeCalls > listCallsBeforeLink, 'F4: focus=live ccem link must query authoritative listNativeSessions');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a', 'F4: stopped runtime via focus=live link must downgrade to history');
  assert.equal(query('[data-testid="native-view-rt-a"]')?.dataset.visible ?? 'false', 'false');

  // F5: Dual stopped Codex runtimes (`iso` older isolated, `shared` newer shared) with same providerSessionId='dup' -> link naming id=iso MUST open codex:isolated:dup!
  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=codex&idKind=runtime&id=iso&providerSessionId=dup&focus=history',
      },
    });
  });
  await settle(40);
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'codex:isolated:dup', 'F5: exact runtimeId must win over newer shared providerSessionId');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.codexIsolated, 'true');

  // F6: From Settings, pet-open-session for >240 ended session X resolves via limit=0, opens X, and Back returns to Settings!
  navMenuTo('settings');
  await settle();
  const petHandler = tauriEventHandlers.get('pet-open-session');
  assert.ok(petHandler, 'pet-open-session listener must be registered');
  backend.overviewLimits = [];
  act(() => {
    petHandler({ payload: { runtimeId: 'rt-pet-old-x', providerSessionId: 'pet-old-x', provider: 'claude' } });
  });
  await settle(50);
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'workspace', 'F6: pet-open-session must reveal Workspace for >240 session');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:pet-old-x', 'F6: pet-open-session must open >240 session');
  assert.ok(backend.overviewLimits.includes(0), 'F6: pet-open-session must fall back to limit=0 full overview snapshot');
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'settings', 'F6: Back after pet-open-session returns to Settings');
});

test('Round 3 regressions R1, R2, R3, R7, R8, R9: Compose cross-project text cleanup, detail-stage cancel rollback, persisted route guard, explicit history preservation, atomic replay commit, and null-dir Compose restore', async (t) => {
  // R9: Cold start with selectedWorkingDir=null & defaultWorkingDir=null -> open live A (/repo/a) -> Back restores null dir!
  resetHarness();
  useAppStore.setState({ selectedWorkingDir: null, defaultWorkingDir: null });
  const sA = { id: 'sess-a', source: 'claude', display: 'Session A', timestamp: 5000, project: '/repo/a', projectName: 'a' };
  const sB = { id: 'sess-b', source: 'claude', display: 'Session B', timestamp: 4000, project: '/repo/a', projectName: 'a' };
  const sC = { id: 'sess-c', source: 'claude', display: 'Session C', timestamp: 3000, project: '/repo/a', projectName: 'a' };
  backend.overviewSessions = [sA, sB, sC];
  backend.nativeSessions = [{
    runtime_id: 'rt-live-a',
    provider: 'claude',
    codex_isolated: false,
    provider_session_id: 'sess-a',
    project_dir: '/repo/a',
    env_name: 'official',
    status: 'running',
    is_active: true,
    created_at: '2026-12-19T10:00:00Z',
    updated_at: '2026-12-19T10:05:00Z',
    last_event_seq: 1,
  }];

  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();

  assert.equal(query('[data-testid="compose-composer"]')?.dataset.workingDir, '', 'R9: initial cold-start Compose dir is empty');
  click('[data-testid="tree-select-claude:sess-a"]');
  await settle();
  assert.equal(query('[data-testid="native-view-rt-live-a"]')?.dataset.visible, 'true');
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-testid="compose-composer"]')?.dataset.workingDir, '', 'R9: Back to initial empty Compose must restore null dir');

  // R1: Compose /repo/initial -> submit original-sent (pending) -> open live A (/repo/a) -> New Session (no new text) -> release 1st create -> leave & Back -> no leftover text!
  backend.nextDirectoryPick = '/repo/initial';
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', metaKey: true, bubbles: true, cancelable: true }));
  });
  await settle();
  typeInto('[data-testid="compose-composer-input"]', 'original-sent');
  const r1CreateGate = deferred();
  backend.nextCreateNativeGate = r1CreateGate;
  backend.nextCreateSummary = {
    runtime_id: 'rt-r1-init',
    provider: 'claude',
    codex_isolated: false,
    provider_session_id: 'prov-r1-init',
    project_dir: '/repo/initial',
    env_name: 'official',
    status: 'running',
    is_active: true,
    created_at: '2026-12-19T10:06:00Z',
    updated_at: '2026-12-19T10:06:00Z',
    last_event_seq: 1,
  };
  click('[data-testid="compose-composer-submit"]');
  click('[data-testid="tree-select-claude:sess-a"]');
  await settle();
  click('[data-testid="tree-new-session"]');
  await settle();
  assert.equal(query('[data-testid="compose-composer"]')?.dataset.workingDir, '/repo/a');
  r1CreateGate.resolve();
  await settle();
  // Leave Compose -> Back to Compose -> original-sent MUST have been cleared!
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-testid="compose-composer-input"]')?.value, '', 'R1: sent Compose prompt must not remain in a different project Compose');

  // R2: A loaded -> invalidate detail cache so B is uncached -> click B (native finishes, detail hangs) -> click C (native hangs) -> Settings -> release all -> menu back to Workspace -> intact loaded A!
  backend.nativeSessions = [];
  invalidateHistoryCache();
  click('[data-testid="tree-select-claude:sess-a"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.loading, 'false');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.msgCount, '1');

  const detailGateB = deferred();
  backend.nextDetailGatesByKey.set('claude:sess-b', detailGateB);
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle(); // B's listNativeSessions completes, now hanging on get_conversation_detail!
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-b');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.loading, 'true');

  const nativeGateC = deferred();
  backend.nextListNativeGates.push(nativeGateC);
  click('[data-testid="tree-select-claude:sess-c"]');
  navMenuTo('settings');
  await settle();
  detailGateB.resolve();
  nativeGateC.resolve();
  await settle();
  navMenuTo('workspace');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a', 'R2: detail-stage cancel must roll back to committed A');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.loading, 'false', 'R2: restored A must not be stuck loading');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.msgCount, '1', 'R2: restored A keeps its messages');
  assert.equal(query('[data-testid="history-composer"]')?.dataset.disabled, 'false', 'R2: restored A composer stays enabled');

  // R3 & R7: History A submit continuation (pending) -> switch B -> return A via focus=history -> type new draft + pick custom route -> release 1st create -> switch Settings -> Back -> stays history A AND custom route persisted!
  typeInto('[data-testid="history-composer-input"]', 'first-continue-a');
  const r3Gate = deferred();
  backend.nextCreateNativeGate = r3Gate;
  backend.nextCreateSummary = {
    runtime_id: 'rt-r3-a',
    provider: 'claude',
    codex_isolated: false,
    provider_session_id: 'sess-a',
    project_dir: '/repo/a',
    env_name: 'official',
    status: 'running',
    is_active: true,
    created_at: '2026-12-19T10:10:00Z',
    updated_at: '2026-12-19T10:10:00Z',
    last_event_seq: 1,
  };
  click('[data-testid="history-composer-submit"]');
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  const controlHandler = tauriEventHandlers.get('ccem-control-request');
  assert.ok(controlHandler, 'ccem-control-request listener must be registered');
  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=claude&idKind=provider&id=sess-a&focus=history',
      },
    });
  });
  await settle(40);
  typeInto('[data-testid="history-composer-input"]', 'second-draft-a');
  click('[data-testid="history-select-custom-route"]');
  await settle();
  r3Gate.resolve();
  await settle();
  // R7: switch to Settings -> Back MUST keep explicit focus=history A (NOT native-view-rt-r3-a)!
  navMenuTo('settings');
  await settle();
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a', 'R7: stale promotion must not override later focus=history A');
  assert.equal(query('[data-testid="native-view-rt-r3-a"]')?.dataset.visible ?? 'false', 'false');
  // R3: switch to B -> reopen A via focus=history -> persisted custom route MUST still exist!
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=claude&idKind=provider&id=sess-a&focus=history',
      },
    });
  });
  await settle(40);
  assert.equal(query('[data-testid="history-composer"]')?.dataset.routeOptIn, 'true', 'R3: late continuation must not wipe newly saved route optIn');
  assert.equal(query('[data-testid="history-composer"]')?.dataset.routeProfileId, 'custom', 'R3: late continuation must not wipe newly saved route profileId');

  // R8: History A with stopped native record -> open B -> Back replays A (hang background native event backfill) -> fire missing ccem:// link -> cursor already committed to A, Forward enabled and goes to B!
  backend.nativeSessions = [{
    runtime_id: 'rt-stopped-r8',
    provider: 'claude',
    codex_isolated: false,
    provider_session_id: 'sess-a',
    project_dir: '/repo/a',
    env_name: 'official',
    status: 'stopped',
    is_active: false,
    created_at: '2026-12-19T10:00:00Z',
    updated_at: '2026-12-19T10:05:00Z',
    last_event_seq: 3,
  }];
  click('[data-testid="tree-select-claude:sess-a"]');
  await settle();
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  const backfillGate = deferred();
  backend.nextNativeEventPageGate = backfillGate;
  click('[data-testid="nav-history-back"]');
  await settle(40);
  // UI is on A AND coordinator cursor MUST already be committed to A (Forward enabled)!
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a');
  assert.equal(query('[data-testid="nav-history-forward"]')?.disabled, false, 'R8: Forward must already be enabled once UI switched to A');
  // Fire nonexistent ccem:// link while background native backfill is still pending!
  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=claude&idKind=provider&id=nonexistent-r8&focus=history',
      },
    });
  });
  backfillGate.resolve();
  await settle(40);
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a');
  assert.equal(query('[data-testid="nav-history-forward"]')?.disabled, false, 'R8: Forward must remain enabled after failed ccem link');
  click('[data-testid="nav-history-forward"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-b', 'R8: Forward cleanly returns to B');
});

test('Round 3 regressions R4, R5-matching, R6, R10: authoritative live pruning across ProjectTree/link/pet, isolated-only Codex provider link, vanished isolated runtime guard, and 200% update dot CSS geometry', async (t) => {
  resetHarness();
  const sA = { id: 'sess-a', source: 'claude', display: 'Session A', timestamp: 5000, project: '/repo/a', projectName: 'a' };
  const sB = { id: 'sess-b', source: 'claude', display: 'Session B', timestamp: 4500, project: '/repo/a', projectName: 'a' };
  const isolatedOnlyCodex = { id: 'dup', source: 'codex', codexIsolated: true, display: 'Isolated Codex Only', timestamp: 3500, project: '/repo/c', projectName: 'c' };
  backend.overviewSessions = [sA, sB, isolatedOnlyCodex];
  backend.nativeSessions = [
    {
      runtime_id: 'rt-a',
      provider: 'claude',
      codex_isolated: false,
      provider_session_id: 'sess-a',
      project_dir: '/repo/a',
      env_name: 'official',
      status: 'running',
      is_active: true,
      created_at: '2026-12-19T10:00:00Z',
      updated_at: '2026-12-19T10:05:00Z',
      last_event_seq: 1,
    },
    {
      runtime_id: 'iso',
      provider: 'codex',
      codex_isolated: true,
      provider_session_id: 'dup',
      project_dir: '/repo/c',
      env_name: 'official',
      status: 'running',
      is_active: true,
      created_at: '2026-12-19T09:00:00Z',
      updated_at: '2026-12-19T09:05:00Z',
      last_event_seq: 1,
    },
    {
      runtime_id: 'shared',
      provider: 'codex',
      codex_isolated: false,
      provider_session_id: 'dup',
      project_dir: '/repo/c',
      env_name: 'official',
      status: 'running',
      is_active: true,
      created_at: '2026-12-19T09:00:00Z',
      updated_at: '2026-12-19T10:15:00Z', // newer running shared runtime!
      last_event_seq: 1,
    },
  ];

  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();

  const controlHandler = tauriEventHandlers.get('ccem-control-request');
  const petHandler = tauriEventHandlers.get('pet-open-session');
  assert.ok(controlHandler && petHandler);

  // R4: Open live A -> open B -> remove rt-a completely from authoritative backend list -> Back downgrades A -> open B -> ProjectTree click, focus=live link, and pet open ALL downgrade to history A!
  click('[data-testid="tree-select-claude:sess-a"]');
  await settle();
  assert.equal(query('[data-testid="native-view-rt-a"]')?.dataset.visible, 'true');
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  backend.nativeSessions = backend.nativeSessions.filter((s) => s.runtime_id !== 'rt-a');
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a');
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  click('[data-testid="tree-select-claude:sess-a"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a', 'R4: ProjectTree click must downgrade vanished live A to history');
  assert.ok(query('[data-testid="native-view-rt-a"]') === null, 'R4: vanished live runtime pruned from memory');

  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=claude&idKind=runtime&id=rt-a&providerSessionId=sess-a&focus=live',
      },
    });
  });
  await settle(40);
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a', 'R4: focus=live link must downgrade vanished runtime to history');

  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  act(() => {
    petHandler({ payload: { runtimeId: 'rt-a', providerSessionId: 'sess-a', provider: 'claude' } });
  });
  await settle(40);
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a', 'R4: pet open must downgrade vanished runtime to history');

  // R5 (matching bug): Pure provider link when ONLY isolated history exists & both shared/iso native runtimes exist -> MUST open isolated history!
  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=codex&idKind=provider&id=dup&cwd=%2Frepo%2Fc&focus=history',
      },
    });
  });
  await settle(40);
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'codex:isolated:dup', 'R5: provider link must open sole isolated Codex history even when newer shared runtime exists');

  // R6: Open isolated runtime `iso` to seed identity cache -> switch B -> remove `iso` from backend (only running `shared` remains) -> BOTH link(id=iso,focus=live) AND pet(runtimeId=iso) must open codex:isolated:dup history (NEVER native-view-shared)!
  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=codex&idKind=runtime&id=iso&providerSessionId=dup&cwd=%2Frepo%2Fc&focus=live',
      },
    });
  });
  await settle(40);
  assert.equal(query('[data-testid="native-view-iso"]')?.dataset.visible, 'true');
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  backend.nativeSessions = backend.nativeSessions.filter((s) => s.runtime_id !== 'iso');

  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=codex&idKind=runtime&id=iso&providerSessionId=dup&cwd=%2Frepo%2Fc&focus=live',
      },
    });
  });
  await settle(40);
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'codex:isolated:dup', 'R6: vanished isolated runtime link must fall back to isolated history, never shared live');
  assert.ok(query('[data-testid="native-view-shared"]') === null);

  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  act(() => {
    petHandler({ payload: { runtimeId: 'iso', providerSessionId: 'dup', provider: 'codex' } });
  });
  await settle(40);
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'codex:isolated:dup', 'R6: vanished isolated runtime pet open must fall back to isolated history, never shared live');
  assert.ok(query('[data-testid="native-view-shared"]') === null);

  // R10: Compiled CSS at 200% zoom keeps update button icon & corner dot capped so dot never overlaps icon!
  const rawCss = await fs.readFile(path.join(desktopDir, 'src', 'index.css'), 'utf8');
  const compiled = await postcss([postcssZoomRem()]).process(rawCss, {
    from: path.join(desktopDir, 'src', 'index.css'),
  });
  const readVarPxAt200 = (prop) => {
    const remMatch = compiled.css.match(new RegExp(`${prop}:\\s*([\\d.]+)rem`));
    if (remMatch) return Number(remMatch[1]) * 32;
    const pxMatch = compiled.css.match(new RegExp(`${prop}:\\s*([\\d.]+)px`));
    if (pxMatch) return Number(pxMatch[1]);
    assert.fail(`missing CSS variable ${prop}`);
  };
  const btn = Math.min(readVarPxAt200('--ccem-update-indicator-size'), readVarPxAt200('--ccem-titlebar-control-max-size'));
  const icon = Math.min(readVarPxAt200('--ccem-titlebar-icon-size'), readVarPxAt200('--ccem-titlebar-icon-max-size'));
  const dot = Math.min(readVarPxAt200('--ccem-update-dot-size'), readVarPxAt200('--ccem-update-dot-max-size'));
  const offset = Math.min(readVarPxAt200('--ccem-update-dot-offset'), readVarPxAt200('--ccem-update-dot-max-offset'));
  const iconTop = (btn - icon) / 2;
  const iconRight = (btn + icon) / 2;
  const dotBottom = offset + dot;
  const dotLeft = btn - offset - dot;
  assert.ok(
    dotBottom <= iconTop || dotLeft >= iconRight,
    `R10: 200% zoom update dot [left=${dotLeft}, bottom=${dotBottom}] must not overlap centered icon [right=${iconRight}, top=${iconTop}] inside ${btn}px button`,
  );
});

test('Round 4 regressions S1–S6: replay rollback consistency, stale list pruning guard, detail-cancel stack sync, runtime replacement upsert, runtime-only link downgrade, and 200% button radius cap', async (t) => {
  resetHarness();
  const sA = { id: 'sess-a', source: 'claude', display: 'Session A', timestamp: 5000, project: '/repo/a', projectName: 'a' };
  const sB = { id: 'sess-b', source: 'claude', display: 'Session B', timestamp: 4500, project: '/repo/a', projectName: 'a' };
  const sIso = { id: 'dup-s5', source: 'codex', codexIsolated: true, display: 'Codex Isolated S5', timestamp: 3500, project: '/repo/c', projectName: 'c' };
  backend.overviewSessions = [sB, sIso];
  // S1: A has NO provider history messages yet (only live/stopped native runtime).
  backend.detailsByKey.set('claude:rt-s1-a', { messages: [], segments: [] });
  backend.detailsByKey.set('claude:sess-a', { messages: [{ msgType: 'user', content: 'msg for claude:sess-a', segmentIndex: 0, isCompactBoundary: false }], segments: [] });
  backend.detailsByKey.set('claude:sess-b', { messages: [{ msgType: 'user', content: 'msg for claude:sess-b', segmentIndex: 0, isCompactBoundary: false }], segments: [] });
  backend.nativeSessions = [
    {
      runtime_id: 'rt-s1-a',
      provider: 'claude',
      codex_isolated: false,
      provider_session_id: null,
      project_dir: '/repo/a',
      env_name: 'official',
      status: 'running',
      is_active: true,
      created_at: '2026-12-19T10:00:00Z',
      updated_at: '2026-12-19T10:05:00Z',
      last_event_seq: 3,
    },
    {
      runtime_id: 'iso-s5',
      provider: 'codex',
      codex_isolated: true,
      provider_session_id: 'dup-s5',
      project_dir: '/repo/c',
      env_name: 'official',
      status: 'running',
      is_active: true,
      created_at: '2026-12-19T09:00:00Z',
      updated_at: '2026-12-19T09:05:00Z',
      last_event_seq: 1,
    },
    {
      runtime_id: 'shared-s5',
      provider: 'codex',
      codex_isolated: false,
      provider_session_id: 'dup-s5',
      project_dir: '/repo/c',
      env_name: 'official',
      status: 'running',
      is_active: true,
      created_at: '2026-12-19T09:00:00Z',
      updated_at: '2026-12-19T10:15:00Z',
      last_event_seq: 1,
    },
  ];

  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();

  const controlHandler = tauriEventHandlers.get('ccem-control-request');
  assert.ok(controlHandler, 'ccem-control-request listener must be registered');

  // S1: Open live A (no provider history) -> switch to B -> stop A (keep native events) -> Back replays A (hang getNativeSessionEventPage) -> cancel with invalid ccem:// link -> MUST stay B with B's messages (never A key + B messages)!
  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=claude&idKind=runtime&id=rt-s1-a&runtimeId=rt-s1-a&focus=live',
      },
    });
  });
  await settle(40);
  assert.equal(query('[data-testid="native-view-rt-s1-a"]')?.dataset.visible, 'true');
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-b');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.firstMsg, 'msg for claude:sess-b');

  backend.nativeSessions = backend.nativeSessions.map((s) =>
    s.runtime_id === 'rt-s1-a' ? { ...s, is_active: false, status: 'stopped' } : s,
  );
  const s1EventGate = deferred();
  backend.nextNativeEventPageGate = s1EventGate;
  click('[data-testid="nav-history-back"]');
  await settle(40);
  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=claude&idKind=provider&id=missing-s1&focus=history',
      },
    });
  });
  s1EventGate.resolve();
  await settle(40);
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-b', 'S1: canceled replay must restore B key (not A)');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.firstMsg, 'msg for claude:sess-b', 'S1: canceled replay must preserve B messages');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.loading, 'false');
  assert.equal(query('[data-testid="nav-history-forward"]')?.disabled, true);

  // S3: Detail-stage cancel must NOT leave canceled B in the navigation stack!
  backend.overviewSessions = [sA, sB, sIso];
  // Refresh tree with sA present by opening A via link
  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=claude&idKind=provider&id=sess-a&focus=history',
      },
    });
  });
  await settle(40);
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a');
  const s3DetailGate = deferred();
  backend.nextDetailGatesByKey.set('claude:sess-b', s3DetailGate);
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle(); // native list done, detail hanging!
  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=claude&idKind=provider&id=missing-s3&focus=history',
      },
    });
  });
  s3DetailGate.resolve();
  await settle(40);
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a', 'S3: UI restored to A');
  assert.equal(query('[data-testid="nav-history-forward"]')?.disabled, true, 'S3: canceled B must NOT appear in Forward branch');

  // S3 (part 2): Detail-stage cancel via Settings -> Back goes straight to A (NOT canceled B)!
  const s3DetailGate2 = deferred();
  backend.nextDetailGatesByKey.set('claude:sess-b', s3DetailGate2);
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  navMenuTo('settings');
  await settle();
  s3DetailGate2.resolve();
  await settle();
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:sess-a', 'S3: Back from Settings skips canceled B and goes straight to A');
  click('[data-testid="nav-history-forward"]');
  await settle();
  assert.equal(query('[data-active-tab]')?.dataset.activeTab, 'settings');
  click('[data-testid="nav-history-back"]');
  await settle();

  // S2: Stale listNativeSessions() snapshot from clicking B resolves AFTER new live C is created -> MUST NOT prune C!
  const staleListGate = deferred();
  staleListGate.freezeSnapshot = true;
  backend.nextListNativeGates.push(staleListGate);
  click('[data-testid="tree-select-claude:sess-b"]');
  click('[data-testid="tree-new-session"]');
  await settle();
  typeInto('[data-testid="compose-composer-input"]', 'launch C');
  backend.nextCreateSummary = {
    runtime_id: 'rt-s2-c',
    provider: 'claude',
    codex_isolated: false,
    provider_session_id: 'prov-s2-c',
    project_dir: '/repo/a',
    env_name: 'official',
    status: 'running',
    is_active: true,
    created_at: '2026-12-19T10:20:00Z',
    updated_at: '2026-12-19T10:20:00Z',
    last_event_seq: 1,
  };
  click('[data-testid="compose-composer-submit"]');
  await settle();
  assert.equal(query('[data-testid="native-view-rt-s2-c"]')?.dataset.visible, 'true', 'S2: newly created live C is visible');
  staleListGate.resolve();
  await settle(40);
  assert.equal(query('[data-testid="native-view-rt-s2-c"]')?.dataset.visible, 'true', 'S2: stale listNativeSessions must NOT evict live C back to Compose');

  // S4: Same provider session replaces runtime (`rt-s4-old` stops, `rt-s4-new` runs) -> clicking A in ProjectTree opens `native-view-rt-s4-new` (NOT Compose)!
  backend.nativeSessions.push({
    runtime_id: 'rt-s4-old',
    provider: 'claude',
    codex_isolated: false,
    provider_session_id: 'sess-a',
    project_dir: '/repo/a',
    env_name: 'official',
    status: 'running',
    is_active: true,
    created_at: '2026-12-19T10:22:00Z',
    updated_at: '2026-12-19T10:22:00Z',
    last_event_seq: 1,
  });
  click('[data-testid="tree-select-claude:sess-a"]');
  await settle();
  assert.equal(query('[data-testid="native-view-rt-s4-old"]')?.dataset.visible, 'true');
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  backend.nativeSessions = backend.nativeSessions.map((s) =>
    s.runtime_id === 'rt-s4-old' ? { ...s, is_active: false, status: 'stopped' } : s,
  );
  backend.nativeSessions.push({
    runtime_id: 'rt-s4-new',
    provider: 'claude',
    codex_isolated: false,
    provider_session_id: 'sess-a',
    project_dir: '/repo/a',
    env_name: 'official',
    status: 'running',
    is_active: true,
    created_at: '2026-12-19T10:25:00Z',
    updated_at: '2026-12-19T10:26:00Z',
    last_event_seq: 1,
  });
  click('[data-testid="tree-select-claude:sess-a"]');
  await settle();
  assert.equal(query('[data-testid="native-view-rt-s4-new"]')?.dataset.visible, 'true', 'S4: replaced runtime must be upserted and rendered (never fall back to Compose)');

  // S5: Runtime-only ccem:// link (NO providerSessionId param) downgrades to isolated history after `iso-s5` vanishes!
  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=codex&idKind=runtime&id=iso-s5&runtimeId=iso-s5&cwd=%2Frepo%2Fc&focus=live',
      },
    });
  });
  await settle(40);
  assert.equal(query('[data-testid="native-view-iso-s5"]')?.dataset.visible, 'true');
  click('[data-testid="tree-select-claude:sess-b"]');
  await settle();
  backend.nativeSessions = backend.nativeSessions.filter((s) => s.runtime_id !== 'iso-s5');
  act(() => {
    controlHandler({
      payload: {
        kind: 'openSession',
        link: 'ccem://workspace/session?source=codex&idKind=runtime&id=iso-s5&runtimeId=iso-s5&cwd=%2Frepo%2Fc&focus=live',
      },
    });
  });
  await settle(40);
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'codex:isolated:dup-s5', 'S5: runtime-only link must reuse cached providerSessionId & codexIsolated to open isolated history');
  assert.ok(query('[data-testid="native-view-shared-s5"]') === null);

  // S6: Compiled CSS locks titlebar button radius <= 6px at 200% zoom and keeps update button overflow visible!
  const rawCss = await fs.readFile(path.join(desktopDir, 'src', 'index.css'), 'utf8');
  const compiled = await postcss([postcssZoomRem()]).process(rawCss, {
    from: path.join(desktopDir, 'src', 'index.css'),
  });
  const radiusMaxMatch = compiled.css.match(/--ccem-titlebar-control-max-radius:\s*([\d.]+)px/);
  assert.ok(radiusMaxMatch && Number(radiusMaxMatch[1]) <= 6, 'S6: titlebar control max radius must be capped in host px (<= 6px)');
  assert.match(
    compiled.css,
    /\.app-update-indicator-anchor\s+\.global-update-button\s*\{[^}]*overflow:\s*visible/,
    'S6: update button must keep overflow: visible so rounded corner never clips status dot',
  );
});

test('v3 perf: optimistic Back/Forward across live & cached history with stalled backend IPCs (0 blocking IPCs, 0 white flash, rapid 8-step burst)', async (t) => {
  resetHarness();
  const sessions = ['a', 'b', 'c', 'd', 'e'].map((ch, idx) => ({
    id: `perf-${ch}`,
    source: 'claude',
    display: `Perf ${ch.toUpperCase()}`,
    timestamp: 5000 - idx * 100,
    project: '/repo/perf',
    projectName: 'perf',
  }));
  backend.overviewSessions = sessions;
  backend.nativeSessions = [
    {
      runtime_id: 'rt-perf-live-1',
      provider: 'claude',
      codex_isolated: false,
      provider_session_id: 'perf-a',
      project_dir: '/repo/perf',
      env_name: 'official',
      status: 'running',
      is_active: true,
      created_at: '2026-12-19T10:00:00Z',
      updated_at: '2026-12-19T10:05:00Z',
      last_event_seq: 1,
    },
    {
      runtime_id: 'rt-perf-live-2',
      provider: 'claude',
      codex_isolated: false,
      provider_session_id: 'perf-b',
      project_dir: '/repo/perf',
      env_name: 'official',
      status: 'running',
      is_active: true,
      created_at: '2026-12-19T10:01:00Z',
      updated_at: '2026-12-19T10:06:00Z',
      last_event_seq: 1,
    },
  ];

  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();

  // Visit A (live), B (live), C (history), D (history), E (history) to warm LRU cache.
  for (const ch of ['a', 'b', 'c', 'd', 'e']) {
    click(`[data-testid="tree-select-claude:perf-${ch}"]`);
    await settle();
    if (ch === 'b') {
      const liveA = query('[data-testid="native-view-rt-perf-live-1"]');
      assert.ok(liveA.closest('.hidden'));
      navMenuTo('settings');
      click('[data-testid="nav-history-back"]');
      await settle();
      assert.ok(query('[data-testid="native-view-rt-perf-live-1"]') === liveA);
      assert.ok(liveA.closest('.hidden'), 'returning to the workspace lays out only the selected conversation');
    }
  }
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:perf-e');

  // Hold the native list and detail requests until both bursts complete.
  const stallGates = [];
  backend.onInvoke = async (cmd) => {
    if (cmd === 'get_conversation_detail') {
      const g = deferred();
      stallGates.push(g);
      await g.promise;
    }
    return undefined;
  };
  for (let i = 0; i < 10; i += 1) {
    const g = deferred();
    stallGates.push(g);
    backend.nextListNativeGates.push(g);
  }

  // Rapid 8-step synchronous burst: E -> D -> C -> B(live) -> A(live) -> B(live) -> C -> D -> E!
  // Zero `await settle()` between clicks AND backend IPCs are completely frozen!
  const t0 = performance.now();
  click('[data-testid="nav-history-back"]'); // E -> D (cached history)
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:perf-d', 'v3: E->D switches synchronously');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.loading, 'false', 'v3: cached history shows zero loading flash');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.firstMsg, 'msg for claude:perf-d');

  click('[data-testid="nav-history-back"]'); // D -> C (cached history)
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:perf-c', 'v3: D->C switches synchronously');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.loading, 'false');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.firstMsg, 'msg for claude:perf-c');

  click('[data-testid="nav-history-back"]'); // C -> B (live)
  assert.equal(query('[data-testid="native-view-rt-perf-live-2"]')?.dataset.visible, 'true', 'v3: C->live B switches synchronously');

  const liveB = query('[data-testid="native-view-rt-perf-live-2"]');
  click('[data-testid="nav-history-back"]'); // B -> A (live)
  assert.ok(liveB.closest('.hidden'), 'B keeps its DOM but leaves the layout');
  assert.ok(query('[data-testid="native-view-rt-perf-live-1"]').closest('.hidden') === null);
  assert.equal(query('[data-testid="native-view-rt-perf-live-1"]')?.dataset.visible, 'true', 'v3: live B->live A switches synchronously');

  click('[data-testid="nav-history-forward"]'); // A -> B (live)
  assert.ok(query('[data-testid="native-view-rt-perf-live-2"]') === liveB);
  assert.ok(liveB.closest('.hidden') === null);
  assert.equal(query('[data-testid="native-view-rt-perf-live-2"]')?.dataset.visible, 'true');

  click('[data-testid="nav-history-forward"]'); // B -> C (cached history)
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:perf-c');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.loading, 'false');

  click('[data-testid="nav-history-forward"]'); // C -> D (cached history)
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:perf-d');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.loading, 'false');

  click('[data-testid="nav-history-forward"]'); // D -> E (cached history)
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:perf-e');
  assert.equal(query('[data-testid="history-detail"]')?.dataset.loading, 'false');
  const elapsedMs = performance.now() - t0;

  // The assertions after each click prove nothing waits on IPC; the budget only
  // catches gross slowdowns, and shared CI runners are several times slower.
  const budgetMs = process.env.CI ? 1000 : 250;
  assert.ok(elapsedMs < budgetMs, `v3: 8 synchronous Back/Forward switches while IPCs are frozen took ${elapsedMs.toFixed(2)}ms (expected < ${budgetMs}ms, 0 blocking IPCs)`);
  console.log(`[v3-perf] 8-step live+history Back/Forward burst (IPCs frozen): total=${elapsedMs.toFixed(2)}ms, avg=${(elapsedMs / 8).toFixed(2)}ms/switch, blockingIPCs=0`);

  // Warm the cross-page history. Opening a Radix menu in jsdom is setup
  // work, and its cost varies independently of replaying the history stack.
  const setupT0 = performance.now();
  for (const tab of ['settings', 'cron', 'history', 'environments']) {
    navMenuTo(tab);
    assert.equal(query('[data-active-tab]')?.dataset.activeTab, tab);
  }
  const setupMs = performance.now() - setupT0;
  const tabT0 = performance.now();
  for (const [direction, tab] of [
    ['back', 'history'], ['back', 'cron'], ['back', 'settings'],
    ['forward', 'cron'], ['forward', 'history'], ['forward', 'environments'],
    ['back', 'history'], ['back', 'cron'], ['forward', 'history'],
  ]) {
    click(`[data-testid="nav-history-${direction}"]`);
    assert.equal(query('[data-active-tab]')?.dataset.activeTab, tab);
  }
  const tabElapsedMs = performance.now() - tabT0;
  console.log(`[v3-perf] menu setup=${setupMs.toFixed(2)}ms, 9 cross-tab Back/Forward switches=${tabElapsedMs.toFixed(2)}ms`);
  assert.ok(tabElapsedMs < budgetMs, `v3: 9 cross-tab switches took ${tabElapsedMs.toFixed(2)}ms`);

  // Release background SWR gates cleanly so test exits cleanly.
  backend.onInvoke = null;
  for (const g of stallGates) g.resolve();
  await settle();
});

test('Cached replay restores the previous screen on read error and skips consecutive deleted targets through the end', async (t) => {
  resetHarness();
  backend.overviewSessions = ['a', 'b', 'c'].map((id, i) => ({
    id, source: 'claude', display: id, timestamp: 3000 - i, project: '/repo/a', projectName: 'a',
  }));
  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();
  for (const id of ['a', 'b', 'c']) {
    click('[data-testid="tree-select-claude:' + id + '"]');
    await settle();
  }
  const back = '[data-testid="nav-history-back"]';
  const forward = '[data-testid="nav-history-forward"]';
  const detail = () => query('[data-testid="history-detail"]')?.dataset;
  backend.detailsByKey.set('claude:b', new Error('temporary read failure'));
  click(back);
  assert.equal(detail().sessionKey, 'claude:b');
  assert.equal(detail().loading, 'false');
  await settle();
  assert.equal(detail().sessionKey, 'claude:c');
  assert.equal(detail().firstMsg, 'msg for claude:c');
  assert.equal(query(forward).disabled, true);
  backend.detailsByKey.delete('claude:b');
  click(back);
  await settle();
  assert.equal(detail().sessionKey, 'claude:b');
  click(back);
  await settle();
  assert.equal(detail().sessionKey, 'claude:a');
  for (const id of ['b', 'c']) backend.detailsByKey.set('claude:' + id, { messages: [], segments: [] });
  click(forward);
  await settle(60);
  assert.equal(detail().sessionKey, 'claude:a');
  assert.equal(detail().firstMsg, 'msg for claude:a');
  assert.equal(query(forward).disabled, true);
  click(back);
  await settle();
  assert.ok(query('[data-testid="compose-composer"]'));
});

test('A cached Claude transcript renders immediately but cannot send before route verification, including after a menu return', async (t) => {
  resetHarness();
  backend.overviewSessions = ['one', 'two'].map((id, i) => ({
    id, source: 'claude', display: id, timestamp: 3000 - i, project: '/repo/a', projectName: 'a',
  }));
  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();
  for (const id of ['one', 'two']) {
    click('[data-testid="tree-select-claude:' + id + '"]');
    await settle();
  }
  const gate = deferred();
  backend.nextListNativeGate = gate;
  click('[data-testid="nav-history-back"]');
  assert.equal(query('[data-testid="history-detail"]').dataset.firstMsg, 'msg for claude:one');
  assert.equal(query('[data-testid="history-composer"]').dataset.disabled, 'true');
  navMenuTo('settings');
  await settle();
  navMenuTo('workspace');
  await settle();
  assert.equal(query('[data-testid="history-composer"]').dataset.disabled, 'false');
  gate.resolve();
  await settle();
  assert.equal(query('[data-testid="history-detail"]').dataset.sessionKey, 'claude:one');
  assert.equal(query('[data-testid="history-composer"]').dataset.disabled, 'false');
});

test('Cold restore into another directory keeps the live session as the Back destination after Settings', async (t) => {
  resetHarness();
  localStorage.setItem('ccem-workspace-live-runtime', 'restored');
  localStorage.setItem('ccem-workspace-live-runtimes', JSON.stringify(['restored']));
  backend.nativeSessions = [{
    runtime_id: 'restored', provider: 'claude', provider_session_id: 'startup',
    project_dir: '/another/project', env_name: 'official', status: 'running', is_active: true,
    created_at: '2026-12-19T10:00:00Z', updated_at: '2026-12-19T10:01:00Z', last_event_seq: 1,
  }];
  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();
  const active = () => query('[data-testid="native-view-restored"]')?.dataset.visible;
  assert.equal(active(), 'true');
  assert.equal(query('[data-testid="nav-history-back"]').disabled, true);
  navMenuTo('settings');
  await settle();
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(active(), 'true');
  assert.equal(query('[data-testid="nav-history-back"]').disabled, true);
  assert.equal(query('[data-testid="nav-history-forward"]').disabled, false);
});

test('receipt jump to failed worker preserves native-only history through Back and Forward', async (t) => {
  resetHarness();
  backend.nativeSessions = [{
    runtime_id: 'native-failed', project_dir: '/repo/a', provider: 'claude',
    display_title: 'Worker', provider_session_id: null, last_event_seq: null, status: 'error',
    is_active: false, updated_at: '2026-12-19T10:00:00Z', created_at: '2026-12-19T10:00:00Z',
  }];
  backend.nativeReplay = (id) => ({
    events: [{ runtime_id: id, seq: 1, occurred_at: '2026-12-19T10:00:00Z',
      payload: { type: 'lifecycle', stage: 'error', detail: 'worker startup failed' } }],
    oldest_available_seq: 1, newest_available_seq: 1, snapshot_newest_seq: 1,
    has_more: false, next_cursor: 1, source_available: true, gap_detected: false,
  });
  const providerQueries = [];
  backend.onInvoke = (cmd, args) => {
    if (cmd === 'get_conversation_detail') providerQueries.push(args.sessionId);
  };
  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();
  navMenuTo('history');
  await settle();
  const checkWorker = () => {
    assert.equal(query('[data-active-tab]').dataset.activeTab, 'workspace');
    assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:native-failed');
    assert.equal(query('[data-testid="history-detail"]')?.dataset.msgCount, '1');
    assert.ok(query('[data-testid="history-composer"]') === null);
    assert.equal(providerQueries.includes('native-failed'), false);
  };
  click('[data-testid="receipt-source"]');
  await settle();
  checkWorker();
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-active-tab]').dataset.activeTab, 'history');
  click('[data-testid="nav-history-forward"]');
  await settle();
  checkWorker();
  click('[data-testid="nav-history-back"]');
  await settle();
  const gate = deferred();
  backend.nextListNativeGate = gate;
  click('[data-testid="receipt-source"]');
  navMenuTo('settings');
  gate.resolve();
  await settle();
  assert.equal(query('[data-active-tab]').dataset.activeTab, 'settings');
});

test('receipt jump returns to the full history transcript even when a live runtime shares the provider ID', async (t) => {
  resetHarness();
  backend.overviewSessions = [{
    id: 'lead', source: 'claude', display: 'Lead', timestamp: 3000, project: '/repo/a', projectName: 'a',
  }];
  const unmount = mountApp(query('#root'));
  t.after(async () => { unmount(); await settle(); });
  await settle();
  click('[data-testid="tree-select-claude:lead"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:lead');
  backend.nativeSessions = ['worker', 'lead'].map((id) => ({
    runtime_id: 'rt-' + id, provider: 'claude', provider_session_id: id, project_dir: '/repo/a',
    status: 'running', is_active: true, created_at: '2026-12-19T10:00:00Z',
    updated_at: '2026-12-19T10:05:00Z', last_event_seq: 3,
  }));
  click('[data-testid="history-receipt-source"]');
  await settle();
  assert.ok(query('[data-testid="native-view-rt-worker"]'));
  click('[data-testid="nav-history-back"]');
  await settle();
  assert.equal(query('[data-testid="history-detail"]')?.dataset.sessionKey, 'claude:lead');
  click('[data-testid="nav-history-forward"]');
  await settle();
  assert.ok(query('[data-testid="native-view-rt-worker"]'));
});
