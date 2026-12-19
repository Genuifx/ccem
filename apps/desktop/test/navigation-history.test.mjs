import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build, stop as stopEsbuild } from 'esbuild';

const desktopDir = path.resolve(import.meta.dirname, '..');
const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-nav-history-unit-'));
const outputPath = path.join(tempDir, 'bundle.cjs');

await build({
  stdin: {
    contents: `
      export * from '@/lib/navigationHistory';
      export * from '@/lib/navigationCoordinator';
      export * from '@/lib/navigationInput';
      export * from '@/features/conversations/historyData';
      export * from '@/components/workspace/workspaceSidebarSessions';
    `,
    resolveDir: desktopDir,
    sourcefile: 'entry.ts',
    loader: 'ts',
  },
  outfile: outputPath,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  logLevel: 'silent',
  plugins: [{
    name: 'alias-resolve',
    setup(builder) {
      builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({
        path: '@tauri-apps/api/core',
        namespace: 'tauri-stub',
      }));
      builder.onLoad({ filter: /.*/, namespace: 'tauri-stub' }, () => ({
        loader: 'js',
        contents: 'export const invoke = (...args) => globalThis.__unitInvoke(...args);',
      }));
      builder.onResolve({ filter: /^@\// }, async (args) => {
        const base = path.join(desktopDir, 'src', args.path.slice(2));
        for (const suffix of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
          const candidate = `${base}${suffix}`;
          if (await fs.stat(candidate).then((s) => s.isFile()).catch(() => false)) {
            return { path: candidate };
          }
        }
        return { errors: [{ text: `Unresolved import: ${args.path}` }] };
      });
    },
  }],
});

const mod = await import(pathToFileURL(outputPath).href);

test.after(async () => {
  stopEsbuild();
  await fs.rm(tempDir, { recursive: true, force: true });
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeNative(overrides = {}) {
  return {
    runtime_id: 'rt-1',
    provider: 'claude',
    codex_isolated: false,
    provider_session_id: 'prov-1',
    project_dir: '/repo/a',
    env_name: 'official',
    status: 'running',
    is_active: true,
    created_at: '2026-12-19T10:00:00Z',
    updated_at: '2026-12-19T10:05:00Z',
    last_event_seq: 5,
    ...overrides,
  };
}

function makeHistory(overrides = {}) {
  return {
    id: 'prov-1',
    source: 'claude',
    codexIsolated: false,
    display: 'Session 1',
    timestamp: 1_700_000_000_000,
    project: '/repo/a',
    projectName: 'a',
    ...overrides,
  };
}

test('history stack enforces boundary flags, truncation on branch, dedupe, and 50-entry cap', () => {
  const initial = mod.createComposeNavEntry('/repo/init');
  let state = mod.createNavigationHistory(initial);
  assert.equal(mod.canGoBack(state), false);
  assert.equal(mod.canGoForward(state), false);

  state = mod.pushNavEntry(state, mod.createTabNavEntry('environments'));
  state = mod.pushNavEntry(state, mod.createTabNavEntry('settings'));
  assert.equal(state.entries.length, 3);
  assert.equal(state.index, 2);
  assert.equal(mod.canGoBack(state), true);
  assert.equal(mod.canGoForward(state), false);

  // Pushing consecutive identical entry does not add a duplicate.
  const same = mod.pushNavEntry(state, mod.createTabNavEntry('settings'));
  assert.equal(same.entries.length, 3);

  // Step back twice: settings -> environments -> compose.
  const step1 = mod.stepNavHistory(state, 'back');
  assert.equal(step1.entry.tab, 'environments');
  assert.equal(mod.canGoBack(step1.state), true);
  assert.equal(mod.canGoForward(step1.state), true);

  // Branch from middle: forward entry ('settings') is truncated.
  const branched = mod.pushNavEntry(step1.state, mod.createTabNavEntry('cron'));
  assert.deepEqual(
    branched.entries.map((e) => (e.kind === 'tab' ? e.tab : e.target.mode)),
    ['compose', 'environments', 'cron'],
  );
  assert.equal(mod.canGoForward(branched), false);

  // Cap at 50 entries.
  let capped = mod.createNavigationHistory(mod.createComposeNavEntry('/repo/0'));
  for (let i = 1; i <= 65; i += 1) {
    capped = mod.pushNavEntry(
      capped,
      mod.createSessionNavEntryFromHistory(makeHistory({ id: `s-${i}` })),
    );
  }
  assert.equal(capped.entries.length, mod.MAX_NAV_HISTORY_ENTRIES);
  assert.equal(capped.index, mod.MAX_NAV_HISTORY_ENTRIES - 1);
  assert.equal(capped.entries[0].target.sessionId, 's-16');
  assert.equal(capped.entries.at(-1).target.sessionId, 's-65');
});

test('strictly separates Codex shared (codex:id) from Codex isolated (codex:isolated:id)', () => {
  const shared = mod.createSessionNavEntryFromHistory(
    makeHistory({ source: 'codex', id: 'same-id', codexIsolated: false }),
  );
  const isolated = mod.createSessionNavEntryFromHistory(
    makeHistory({ source: 'codex', id: 'same-id', codexIsolated: true }),
  );

  assert.equal(shared.target.sessionKey, 'codex:same-id');
  assert.equal(isolated.target.sessionKey, 'codex:isolated:same-id');
  assert.equal(mod.areNavEntriesEquivalent(shared, isolated), false);

  let state = mod.createNavigationHistory(shared);
  state = mod.pushNavEntry(state, isolated);
  assert.equal(state.entries.length, 2, 'shared and isolated Codex sessions must NOT deduplicate');

  // Promoting isolated session must NOT mutate or merge the shared session entry.
  const promoted = mod.promoteHistorySessionToLive(state, {
    source: 'codex',
    codexIsolated: true,
    providerSessionId: 'same-id',
    runtimeId: 'rt-isolated',
    project: '/repo/a',
  });
  assert.equal(promoted.entries.length, 2);
  assert.equal(promoted.entries[0].target.runtimeId, null);
  assert.equal(promoted.entries[0].target.codexIsolated, false);
  assert.equal(promoted.entries[1].target.runtimeId, 'rt-isolated');
  assert.equal(promoted.entries[1].target.codexIsolated, true);
});

test('enrichSessionIdentity backfills providerSessionId, collapses adjacent duplicates, and bounds cache', () => {
  const coord = mod.createNavigationCoordinator(
    mod.createSessionNavEntryFromHistory(makeHistory({ id: 'prov-42' }), { forceHistory: true }),
    { maxIdentityCacheSize: 3 },
  );
  // Push a live runtime entry before its provider_session_id was known.
  coord.recordNavigation(
    mod.createSessionNavEntryFromNative(makeNative({ runtime_id: 'rt-42', provider_session_id: null })),
  );
  assert.equal(coord.getState().entries.length, 2);

  // Raw summary (even stopped!) arrives with provider_session_id -> enriches & collapses adjacent duplicates!
  coord.observeNativeSummaries([
    makeNative({ runtime_id: 'rt-42', provider_session_id: 'prov-42', status: 'stopped', is_active: false }),
  ]);
  assert.equal(coord.getState().entries.length, 1);
  assert.equal(coord.getState().index, 0);
  assert.equal(coord.getState().entries[0].target.providerSessionId, 'prov-42');
  assert.equal(coord.getState().entries[0].target.runtimeId, 'rt-42');

  // Bounded identity cache evicts oldest beyond maxIdentityCacheSize (3).
  coord.observeNativeSummaries([
    makeNative({ runtime_id: 'rt-a', provider_session_id: 'p-a' }),
    makeNative({ runtime_id: 'rt-b', provider_session_id: 'p-b' }),
    makeNative({ runtime_id: 'rt-c', provider_session_id: 'p-c' }),
  ]);
  assert.equal(coord.getIdentityCache().size, 3);
  assert.equal(coord.getIdentityCache().findProviderSessionId('claude', false, 'rt-42'), null);
  assert.equal(coord.getIdentityCache().findProviderSessionId('claude', false, 'rt-c'), 'p-c');
});

test('promoteHistoryToLive clears forceHistory/archived on matching nodes only and collapses duplicates', () => {
  const archivedHistory = mod.createSessionNavEntryFromHistory(
    makeHistory({ id: 'p-1', archived: true }),
    { forceHistory: true, archived: true },
  );
  const other = mod.createSessionNavEntryFromHistory(makeHistory({ id: 'p-2' }), { forceHistory: true });
  let state = mod.createNavigationHistory(other);
  state = mod.pushNavEntry(state, archivedHistory);
  const next = mod.promoteHistorySessionToLive(state, {
    source: 'claude',
    codexIsolated: false,
    providerSessionId: 'p-1',
    runtimeId: 'rt-new',
    project: '/repo/a',
  });
  assert.equal(next.entries.length, 2);
  assert.equal(next.entries[0].target.forceHistory, true, 'non-matching node keeps its forceHistory');
  assert.equal(next.entries[1].target.runtimeId, 'rt-new');
  assert.equal(next.entries[1].target.forceHistory, undefined);
  assert.equal(next.entries[1].target.archived, undefined);
});

test('single navigation generation invalidates stale in-flight replay and cold-start restore without blocking concurrent manual clicks', async () => {
  const initial = mod.createComposeNavEntry('/repo/init');
  const coord = mod.createNavigationCoordinator(initial);
  const initialToken = coord.currentGeneration();

  const s1 = mod.createSessionNavEntryFromHistory(makeHistory({ id: 's-1' }));
  const s2 = mod.createSessionNavEntryFromHistory(makeHistory({ id: 's-2' }));
  coord.recordNavigation(s1);
  coord.recordNavigation(s2);

  // Cold-start restore with old initialToken MUST be rejected after user navigated.
  assert.equal(
    coord.replaceCurrent(mod.createSessionNavEntryFromNative(makeNative({ runtime_id: 'rt-old' })), initialToken),
    false,
  );

  // Start slow Back replay from s2 -> s1.
  const slowReplay = deferred();
  const applied = [];
  const traversePromise = coord.traverse('back', {
    activateTab: () => {},
    activateWorkspaceCompose: () => {},
    replayWorkspaceSession: async (target, token) => {
      await slowReplay.promise;
      if (!coord.isCurrent(token)) return { status: 'stale' };
      applied.push(target.sessionId);
      return { status: 'applied' };
    },
  });

  // While slow Back replay is in flight, user manually navigates to 'settings'.
  coord.recordNavigation(mod.createTabNavEntry('settings'));
  assert.equal(coord.getState().entries.at(-1).tab, 'settings');
  assert.equal(coord.getState().index, 3);

  // Now the old slow replay resolves -> MUST be stale and NOT mutate cursor or applied!
  slowReplay.resolve();
  const result = await traversePromise;
  assert.equal(result, 'stale');
  assert.deepEqual(applied, []);
  assert.equal(coord.getState().index, 3);
  assert.equal(coord.getState().entries[3].tab, 'settings');
});

test('resolveWorkspaceSessionReplayTarget handles stopped live fallback, >240 older sessions, archived read-only, confirmed missing skip, and query error rollback', async () => {
  const baseDeps = (overrides = {}) => ({
    isCurrent: () => true,
    isSplitViewActive: () => false,
    findMatchingSplitPaneId: () => null,
    getLiveSessions: () => [],
    canRestoreLive: (s) => s.is_active && !['stopped', 'error', 'handoff'].includes(s.status),
    getLoadedHistorySessions: () => [],
    isLocallyArchived: () => false,
    isArchiveOverlayLoaded: () => true,
    lookupCachedProviderSessionId: () => null,
    observeNativeSummaries: () => {},
    listNativeSessions: async () => [],
    fetchFullOverviewSnapshot: async () => ({ sessions: [] }),
    getArchivedSessions: async () => [],
    fetchConversationDetail: async () => ({ messages: [], segments: [] }),
    normalizeError: (e) => (e && typeof e === 'object' && 'code' in e ? e : { code: 'unknown', message: String(e) }),
    ...overrides,
  });

  const failed = makeNative({ runtime_id: 'native-failed', provider_session_id: null,
    status: 'error', is_active: false, last_event_seq: null });
  const failedTarget = mod.createSessionNavEntryFromHistory(
    makeHistory({ id: failed.runtime_id, nativeOnlyReadOnly: true }),
    { runtimeId: failed.runtime_id, forceHistory: true },
  ).target;
  assert.equal(failedTarget.providerSessionId, null);
  const replay = await mod.resolveWorkspaceSessionReplayTarget(failedTarget, 1, baseDeps({
    listNativeSessions: async () => [failed],
    fetchConversationDetail: async () => assert.fail('runtime ID must not be used for a provider query'),
  }));
  assert.equal(replay.kind, 'history');
  assert.equal(replay.readOnly, true);
  assert.equal(replay.session.nativeOnlyReadOnly, true);
  assert.equal(replay.nativeHistorySession.runtime_id, failed.runtime_id);

  // 1. Live session stopped -> raw listNativeSessions supplies provider_session_id -> falls back to history!
  const stoppedSummary = makeNative({
    runtime_id: 'rt-stop',
    provider_session_id: 'prov-old-300',
    status: 'stopped',
    is_active: false,
  });
  const olderSession = makeHistory({ id: 'prov-old-300', display: 'Session #300 beyond 240 limit' });
  const observed = [];
  const resFallback = await mod.resolveWorkspaceSessionReplayTarget(
    mod.createSessionNavEntryFromNative(makeNative({ runtime_id: 'rt-stop', provider_session_id: null })).target,
    1,
    baseDeps({
      observeNativeSummaries: (list) => observed.push(...list),
      listNativeSessions: async () => [stoppedSummary],
      // Not in 240-item loaded list, ONLY in unlimited (limit=0) full overview!
      getLoadedHistorySessions: () => [],
      fetchFullOverviewSnapshot: async () => ({ sessions: [olderSession] }),
      fetchConversationDetail: async () => ({
        messages: [{ msgType: 'user', content: 'hello', segmentIndex: 0, isCompactBoundary: false }],
        segments: [],
      }),
    }),
  );
  assert.equal(observed.length, 1);
  assert.equal(resFallback.kind, 'history');
  assert.equal(resFallback.session.id, 'prov-old-300');
  assert.equal(resFallback.readOnly, false);

  // 2. Archived session -> strictly readOnly=true, isArchived=true.
  const archivedItem = makeHistory({ id: 'arch-1', archived: true });
  const resArchived = await mod.resolveWorkspaceSessionReplayTarget(
    mod.createSessionNavEntryFromHistory(archivedItem).target,
    1,
    baseDeps({
      getArchivedSessions: async () => [archivedItem],
      fetchConversationDetail: async () => ({
        messages: [{ msgType: 'user', content: 'old', segmentIndex: 0, isCompactBoundary: false }],
        segments: [],
      }),
    }),
  );
  assert.equal(resArchived.kind, 'history');
  assert.equal(resArchived.isArchived, true);
  assert.equal(resArchived.readOnly, true);

  // 3. Archive query failure -> conservative readOnly=true when found in overview, and error when unconfirmed.
  const resConservative = await mod.resolveWorkspaceSessionReplayTarget(
    mod.createSessionNavEntryFromHistory(olderSession).target,
    1,
    baseDeps({
      fetchFullOverviewSnapshot: async () => ({ sessions: [olderSession] }),
      getArchivedSessions: async () => { throw { code: 'legacy_error', message: 'disk busy' }; },
      fetchConversationDetail: async () => ({
        messages: [{ msgType: 'user', content: 'hi', segmentIndex: 0, isCompactBoundary: false }],
        segments: [],
      }),
    }),
  );
  assert.equal(resConservative.kind, 'history');
  assert.equal(resConservative.readOnly, true, 'archive query failure must conservatively keep session read-only');

  // 4. Query failure (not found + IPC error) -> returns 'error' (NOT 'not_found') so coordinator keeps entry & cursor!
  const resQueryErr = await mod.resolveWorkspaceSessionReplayTarget(
    mod.createSessionNavEntryFromHistory(makeHistory({ id: 'err-1' })).target,
    1,
    baseDeps({
      fetchFullOverviewSnapshot: async () => { throw { code: 'legacy_error', message: 'io failed' }; },
    }),
  );
  assert.equal(resQueryErr.kind, 'error');
  assert.equal(resQueryErr.error.code, 'legacy_error');

  // 5. Confirmed nonexistent (all queries succeed, empty detail) -> returns 'not_found'.
  const resNotFound = await mod.resolveWorkspaceSessionReplayTarget(
    mod.createSessionNavEntryFromHistory(makeHistory({ id: 'gone-1' })).target,
    1,
    baseDeps(),
  );
  assert.equal(resNotFound.kind, 'not_found');

  // 6. Coordinator skips confirmed missing node & lands on earlier valid node; preserves cursor on query error.
  const coord = mod.createNavigationCoordinator(mod.createTabNavEntry('environments'));
  coord.recordNavigation(mod.createSessionNavEntryFromHistory(makeHistory({ id: 'gone-mid' })));
  coord.recordNavigation(mod.createTabNavEntry('settings'));
  const skipped = [];
  const tabsActivated = [];
  const skipOutcome = await coord.traverse('back', {
    activateTab: (tab) => tabsActivated.push(tab),
    activateWorkspaceCompose: () => {},
    replayWorkspaceSession: async () => ({ status: 'not_found' }),
    onSkippedMissing: (entry) => skipped.push(entry),
  });
  assert.equal(skipOutcome, 'applied');
  assert.equal(skipped.length, 1);
  assert.deepEqual(tabsActivated, ['environments']);
  assert.deepEqual(
    coord.getState().entries.map((e) => e.tab),
    ['environments', 'settings'],
  );
  assert.equal(coord.getState().index, 0);

  // Error case: cursor does NOT drift!
  const coordErr = mod.createNavigationCoordinator(
    mod.createSessionNavEntryFromHistory(makeHistory({ id: 'flaky' })),
  );
  coordErr.recordNavigation(mod.createTabNavEntry('settings'));
  const errors = [];
  const errOutcome = await coordErr.traverse('back', {
    activateTab: () => {},
    activateWorkspaceCompose: () => {},
    replayWorkspaceSession: async () => ({
      status: 'error',
      error: { code: 'legacy_error', message: 'boom' },
    }),
    onReplayError: (_entry, err) => errors.push(err),
  });
  assert.equal(errOutcome, 'error');
  assert.equal(errors.length, 1);
  assert.equal(coordErr.getState().index, 1, 'cursor stays on settings when replay errors');
  assert.equal(coordErr.getState().entries.length, 2, 'entry is preserved on error');
});

test('split view active: focuses matching pane (including stopped runtime pane) without exiting split view', async () => {
  const target = mod.createSessionNavEntryFromNative(
    makeNative({ runtime_id: 'rt-stopped-in-split', status: 'stopped', is_active: false }),
  ).target;
  const resolved = await mod.resolveWorkspaceSessionReplayTarget(target, 1, {
    isCurrent: () => true,
    isSplitViewActive: () => true,
    findMatchingSplitPaneId: (t) => (
      t.runtimeId === 'rt-stopped-in-split'
        ? { paneId: 'rt-stopped-in-split', sessionKey: 'claude:prov-1' }
        : null
    ),
    getLiveSessions: () => [],
    canRestoreLive: () => false,
    getLoadedHistorySessions: () => [],
    isLocallyArchived: () => false,
    isArchiveOverlayLoaded: () => true,
    lookupCachedProviderSessionId: () => null,
    observeNativeSummaries: () => {},
    listNativeSessions: async () => { throw new Error('should not hit IPC when focusing split pane'); },
    fetchFullOverviewSnapshot: async () => ({ sessions: [] }),
    getArchivedSessions: async () => [],
    fetchConversationDetail: async () => ({ messages: [], segments: [] }),
    normalizeError: (e) => ({ code: 'unknown', message: String(e) }),
  });
  assert.deepEqual(resolved, {
    kind: 'split_pane',
    paneId: 'rt-stopped-in-split',
    sessionKey: 'claude:prov-1',
  });
});

test('keyboard and mouse side button input helpers respect OS bindings, inputs, BrowserPanel focus, and physical press pairing', () => {
  // macOS Cmd+[ / Cmd+]
  assert.equal(
    mod.resolveNavigationKeyDirection(
      { key: '[', code: 'BracketLeft', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, defaultPrevented: false, isComposing: false, target: null },
      { isMac: true },
    ),
    'back',
  );
  assert.equal(
    mod.resolveNavigationKeyDirection(
      { key: ']', code: 'BracketRight', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, defaultPrevented: false, isComposing: false, target: null },
      { isMac: true },
    ),
    'forward',
  );
  // Ctrl+[ on macOS must NOT trigger back
  assert.equal(
    mod.resolveNavigationKeyDirection(
      { key: '[', code: 'BracketLeft', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false, defaultPrevented: false, isComposing: false, target: null },
      { isMac: true },
    ),
    null,
  );
  // Non-macOS Alt+ArrowLeft / Alt+ArrowRight
  assert.equal(
    mod.resolveNavigationKeyDirection(
      { key: 'ArrowLeft', code: 'ArrowLeft', metaKey: false, ctrlKey: false, altKey: true, shiftKey: false, defaultPrevented: false, isComposing: false, target: null },
      { isMac: false },
    ),
    'back',
  );
  assert.equal(
    mod.resolveNavigationKeyDirection(
      { key: 'ArrowRight', code: 'ArrowRight', metaKey: false, ctrlKey: false, altKey: true, shiftKey: false, defaultPrevented: false, isComposing: false, target: null },
      { isMac: false },
    ),
    'forward',
  );
  // Input & BrowserPanel activeElement both block shortcuts
  assert.equal(
    mod.resolveNavigationKeyDirection(
      { key: '[', code: 'BracketLeft', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, defaultPrevented: false, isComposing: false, target: { tagName: 'INPUT' } },
      { isMac: true },
    ),
    null,
  );
  const browserEl = { closest: (sel) => (sel.includes('data-ccem-browser-panel') ? {} : null) };
  assert.equal(
    mod.resolveNavigationKeyDirection(
      { key: '[', code: 'BracketLeft', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, defaultPrevented: false, isComposing: false, target: null },
      { isMac: true, activeElement: browserEl },
    ),
    null,
  );

  // Physical press-pairing mouse side button deduplication (no timer!).
  const tracker = mod.createMouseSideButtonTracker();
  // Press 1: mousedown -> mouseup -> auxclick fires ONCE.
  assert.equal(tracker.handleMouseDown(3, false), true);
  assert.equal(tracker.handleMouseUp(3, false), 'back');
  assert.equal(tracker.handleAuxClick(3, false), null, 'trailing auxclick for same physical press suppressed');
  // Immediate Press 2 (0ms later!): MUST fire again (no short-timeout drop!).
  assert.equal(tracker.handleMouseDown(3, false), true);
  assert.equal(tracker.handleMouseUp(3, false), 'back');
  assert.equal(tracker.handleAuxClick(3, false), null);
  // Forward button via auxclick-only environment fires once.
  assert.equal(tracker.handleAuxClick(4, false), 'forward');
  // Press inside BrowserPanel is completely ignored.
  assert.equal(tracker.handleMouseDown(3, true), false);
  assert.equal(tracker.handleMouseUp(3, true), null);
  assert.equal(tracker.handleAuxClick(3, true), null);
});

test('Finding #1: rapid consecutive Back clicks without awaiting intermediate step advance all the way to A', async () => {
  const sA = mod.createSessionNavEntryFromHistory(makeHistory({ id: 's-a' }));
  const sB = mod.createSessionNavEntryFromHistory(makeHistory({ id: 's-b' }));
  const sC = mod.createSessionNavEntryFromHistory(makeHistory({ id: 's-c' }));
  const coord = mod.createNavigationCoordinator(sA);
  coord.recordNavigation(sB);
  coord.recordNavigation(sC);

  const gateB = deferred();
  const gateA = deferred();
  const applied = [];

  const adapter = {
    activateTab: () => {},
    activateWorkspaceCompose: () => {},
    replayWorkspaceSession: async (target, token) => {
      if (target.sessionId === 's-b') await gateB.promise;
      if (target.sessionId === 's-a') await gateA.promise;
      if (!coord.isCurrent(token)) return { status: 'stale' };
      applied.push(target.sessionId);
      return { status: 'applied' };
    },
  };

  // Fire TWO consecutive Back traversals synchronously without awaiting the first!
  const p1 = coord.traverse('back', adapter);
  const p2 = coord.traverse('back', adapter);
  gateA.resolve();
  gateB.resolve();
  const [r1, r2] = await Promise.all([p1, p2]);

  assert.equal(r1, 'stale');
  assert.equal(r2, 'applied');
  assert.deepEqual(applied, ['s-a']);
  assert.equal(coord.getState().index, 0);
  assert.equal(coord.getState().entries[0].target.sessionId, 's-a');
});

test('Finding #5: stale in-memory active live summary still queries authoritative listNativeSessions and downgrades to history when stopped', async () => {
  let listCalls = 0;
  const staleActiveInMemory = makeNative({
    runtime_id: 'rt-stale',
    provider_session_id: 'prov-stale',
    status: 'running',
    is_active: true,
  });
  const stoppedAuthoritative = makeNative({
    runtime_id: 'rt-stale',
    provider_session_id: 'prov-stale',
    status: 'stopped',
    is_active: false,
  });
  const histItem = makeHistory({ id: 'prov-stale' });

  const resolved = await mod.resolveWorkspaceSessionReplayTarget(
    mod.createSessionNavEntryFromNative(staleActiveInMemory).target,
    1,
    {
      isCurrent: () => true,
      isSplitViewActive: () => false,
      findMatchingSplitPaneId: () => null,
      getLiveSessions: () => [staleActiveInMemory],
      canRestoreLive: (s) => s.is_active && !['stopped', 'error', 'handoff'].includes(s.status),
      getLoadedHistorySessions: () => [histItem],
      isLocallyArchived: () => false,
      isArchiveOverlayLoaded: () => true,
      lookupCachedProviderSessionId: () => null,
      observeNativeSummaries: () => {},
      listNativeSessions: async () => {
        listCalls += 1;
        return [stoppedAuthoritative];
      },
      fetchFullOverviewSnapshot: async () => ({ sessions: [histItem] }),
      getArchivedSessions: async () => [],
      fetchConversationDetail: async () => ({
        messages: [{ msgType: 'user', content: 'from history', segmentIndex: 0, isCompactBoundary: false }],
        segments: [],
      }),
      normalizeError: (e) => ({ code: 'unknown', message: String(e) }),
    },
  );

  assert.equal(listCalls, 1, 'authoritative listNativeSessions must be queried even when in-memory summary looks active');
  assert.equal(resolved.kind, 'history');
  assert.equal(resolved.session.id, 'prov-stale');
});

test('Finding #10: session identities observed during async replay survive commit and subsequent LRU cache eviction', async () => {
  const entryR = mod.createSessionNavEntryFromNative(makeNative({ runtime_id: 'rt-R', provider_session_id: null }));
  const entryB = mod.createSessionNavEntryFromHistory(makeHistory({ id: 'prov-B' }));
  const entryC = mod.createSessionNavEntryFromHistory(makeHistory({ id: 'prov-C' }));
  const coord = mod.createNavigationCoordinator(entryR, { maxIdentityCacheSize: 200 });
  coord.recordNavigation(entryB);
  coord.recordNavigation(entryC);

  const gateB = deferred();
  const traversePromise = coord.traverse('back', {
    activateTab: () => {},
    activateWorkspaceCompose: () => {},
    replayWorkspaceSession: async (_target, token) => {
      await gateB.promise;
      if (!coord.isCurrent(token)) return { status: 'stale' };
      return { status: 'applied' };
    },
  });

  // While replay of B is still in-flight, raw summary R -> S arrives!
  coord.observeNativeSummaries([
    makeNative({ runtime_id: 'rt-R', provider_session_id: 'prov-S', status: 'stopped', is_active: false }),
  ]);

  gateB.resolve();
  assert.equal(await traversePromise, 'applied');

  // Evict R from bounded identity cache by pushing 205 unrelated runtimes.
  const bulk = Array.from({ length: 205 }, (_, i) =>
    makeNative({ runtime_id: `rt-evict-${i}`, provider_session_id: `prov-evict-${i}` }),
  );
  coord.observeNativeSummaries(bulk);
  assert.equal(coord.getIdentityCache().findProviderSessionId('claude', false, 'rt-R'), null);

  // Stack entry 0 MUST still retain providerSessionId === 'prov-S' even after cache eviction!
  assert.equal(coord.getState().entries[0].target.providerSessionId, 'prov-S');
  assert.equal(coord.getState().entries[0].target.sessionId, 'prov-S');
});

test('Finding #14: Workspace unlimited overview snapshot (limit=0) never pollutes History page all:full cache or diagnostics', async () => {
  mod.invalidateHistoryCache();
  globalThis.__unitInvoke = async (cmd, args) => {
    if (cmd === 'get_conversation_history') {
      return {
        sessions: [
          makeHistory({ id: 'c-1', source: 'claude' }),
          makeHistory({ id: 'dsh-1', source: 'dsh', display: 'DSH Session' }),
        ],
        diagnostics: [{ source: 'dsh', code: 'partial', message: '1 shard slow' }],
      };
    }
    if (cmd === 'get_workspace_overview_snapshot') {
      assert.equal(args.limit, 0);
      return {
        sessions: [makeHistory({ id: 'c-1', source: 'claude' })],
        projectNodes: [],
        totalSessions: 1,
        totalProjects: 0,
      };
    }
    throw new Error(`unexpected command: ${cmd}`);
  };

  await mod.fetchHistorySessionsWithDiagnostics('all', true);
  assert.equal(mod.getCachedHistorySessions('all').some((s) => s.source === 'dsh'), true);
  assert.equal(mod.getCachedDiagnostics('all').length, 1);

  // Trigger Workspace limit=0 full overview lookup
  await mod.fetchWorkspaceOverviewSnapshot(0, true);

  // History page's all:full cache & diagnostics MUST remain completely intact!
  const cachedAfter = mod.getCachedHistorySessions('all');
  const diagAfter = mod.getCachedDiagnostics('all');
  assert.equal(cachedAfter.some((s) => s.source === 'dsh'), true, 'DSH session must survive Workspace limit=0 lookup');
  assert.equal(diagAfter.length, 1, 'History diagnostics must survive Workspace limit=0 lookup');
  assert.equal(diagAfter[0].code, 'partial');
});

test('F2: stale promoteHistoryToLive without allowPush never re-inserts a truncated forward branch', () => {
  const sA = mod.createSessionNavEntryFromHistory(makeHistory({ id: 'sess-a' }));
  const sB = mod.createSessionNavEntryFromHistory(makeHistory({ id: 'sess-b' }));
  const settings = mod.createTabNavEntry('settings');
  // Exact A -> B -> Back to A -> Settings (truncates B)
  let stack = mod.createNavigationHistory(sA);
  stack = mod.pushNavEntry(stack, sB);
  stack = mod.stepNavHistory(stack, 'back').state;
  stack = mod.pushNavEntry(stack, settings);
  assert.deepEqual(stack.entries.map((e) => (e.kind === 'tab' ? e.tab : e.target.sessionId)), ['sess-a', 'settings']);
  assert.equal(stack.index, 1);

  // Late promotion of truncated B with allowPush: false must NOT push B!
  const afterLatePromote = mod.promoteHistorySessionToLive(
    stack,
    {
      source: 'claude',
      codexIsolated: false,
      providerSessionId: 'sess-b',
      runtimeId: 'rt-late-b',
      project: '/repo/a',
    },
    { allowPush: false },
  );
  assert.deepEqual(
    afterLatePromote.entries.map((e) => (e.kind === 'tab' ? e.tab : e.target.sessionId)),
    ['sess-a', 'settings'],
    'truncated forward branch must never be re-inserted by a stale continuation',
  );
  assert.equal(afterLatePromote.index, 1);
  assert.equal(mod.canGoForward(afterLatePromote), false);
});

test('F8: retainStableHistorySessions detects archived flag changes and observeSessionUnarchived clears stack markers', () => {
  const archivedX = makeHistory({ id: 'arch-x', archived: true });
  const unarchivedX = makeHistory({ id: 'arch-x', archived: false });
  assert.equal(mod.areHistorySessionItemsEqual(archivedX, unarchivedX), false);
  const retained = mod.retainStableHistorySessions([archivedX], [unarchivedX]);
  assert.equal(retained[0].archived, false, 'unarchived session must replace stale archived reference');

  const coord = mod.createNavigationCoordinator(
    mod.createSessionNavEntryFromHistory(archivedX, { archived: true, forceHistory: true }),
  );
  coord.observeSessionUnarchived({ source: 'claude', codexIsolated: false, sessionId: 'arch-x' });
  const target = coord.getState().entries[0].target;
  assert.equal(target.archived, undefined);
  assert.equal(target.forceHistory, undefined);
});

test('F9: canceling an in-flight Back traversal via beginNavigation immediately restores true button availability', async () => {
  const sA = mod.createSessionNavEntryFromHistory(makeHistory({ id: 'sess-a' }));
  const sB = mod.createSessionNavEntryFromHistory(makeHistory({ id: 'sess-b' }));
  const coord = mod.createNavigationCoordinator(sA);
  coord.recordNavigation(sB);

  const snapshots = [];
  const unsub = coord.subscribe(() => snapshots.push(coord.getSnapshot()));

  const gateA = deferred();
  const traversePromise = coord.traverse('back', {
    activateTab: () => {},
    activateWorkspaceCompose: () => {},
    replayWorkspaceSession: async (_target, token) => {
      await gateA.promise;
      if (!coord.isCurrent(token)) return { status: 'stale' };
      return { status: 'applied' };
    },
  });

  // While Back to A is pending, optimistic snapshot shows canGoForward = true.
  assert.equal(coord.getSnapshot().canGoForward, true);

  // External navigation (e.g. invalid ccem:// link) begins and cancels the Back traversal!
  coord.beginNavigation();
  assert.equal(coord.getSnapshot().canGoForward, false, 'canceling pending Back must immediately disable Forward');
  assert.equal(coord.getSnapshot().canGoBack, true);
  assert.equal(snapshots[snapshots.length - 1].canGoForward, false, 'subscribers must be notified immediately');

  gateA.resolve();
  assert.equal(await traversePromise, 'stale');
  assert.equal(coord.getSnapshot().canGoForward, false);
  unsub();
});

test('R7: background promoteHistoryToLive with preserveExplicitHistory keeps forceHistory on later focus=history node', () => {
  const sA = mod.createSessionNavEntryFromHistory(makeHistory({ id: 'sess-a' }));
  const sB = mod.createSessionNavEntryFromHistory(makeHistory({ id: 'sess-b' }));
  const explicitHistoryA = mod.createSessionNavEntryFromHistory(makeHistory({ id: 'sess-a' }), {
    forceHistory: true,
  });
  const settings = mod.createTabNavEntry('settings');

  const coord = mod.createNavigationCoordinator(sA);
  coord.recordNavigation(sB);
  coord.recordNavigation(explicitHistoryA);
  coord.recordNavigation(settings);

  // Stale continuation launched from index 0 resolves while user is on Settings:
  // index 0 is promoted to live, while index 2 (explicit focus=history) keeps forceHistory: true.
  coord.promoteHistoryToLive(
    {
      source: 'claude',
      codexIsolated: false,
      providerSessionId: 'sess-a',
      runtimeId: 'rt-r7-a',
      project: '/repo/a',
    },
    { allowPush: false, preserveExplicitHistory: true },
  );

  const entries = coord.getState().entries;
  assert.equal(entries[0].target.runtimeId, 'rt-r7-a');
  assert.equal(entries[0].target.forceHistory, undefined, 'origin node promoted to live');
  assert.equal(entries[2].target.forceHistory, true, 'explicit later focus=history node must retain forceHistory');
});

test('v3 perf: bounded conversation detail LRU cache enforces 20-entry cap, separates Codex shared/isolated, and clears on invalidateHistoryCache', () => {
  mod.invalidateHistoryCache();
  assert.equal(mod.getConversationDetailCacheSize(), 0);

  // Strict Codex shared vs isolated separation in detail LRU cache.
  const shared = { id: 'same-id', source: 'codex', codexIsolated: false };
  const isolated = { id: 'same-id', source: 'codex', codexIsolated: true };
  mod.setCachedConversationDetail(shared, {
    messages: [{ msgType: 'user', content: 'shared-msg', segmentIndex: 0, isCompactBoundary: false }],
    segments: [],
    toolResultsMerged: false,
    warnings: [],
  });
  mod.setCachedConversationDetail(isolated, {
    messages: [{ msgType: 'user', content: 'isolated-msg', segmentIndex: 0, isCompactBoundary: false }],
    segments: [],
    toolResultsMerged: false,
    warnings: [],
  });
  assert.equal(mod.getCachedConversationDetail(shared)?.messages[0]?.content, 'shared-msg');
  assert.equal(mod.getCachedConversationDetail(isolated)?.messages[0]?.content, 'isolated-msg');

  // Eviction bound: inserting 25 distinct sessions caps cache at 20 and preserves MRU order.
  for (let i = 0; i < 25; i += 1) {
    mod.setCachedConversationDetail(
      { id: `lru-${i}`, source: 'claude' },
      {
        messages: [{ msgType: 'user', content: `msg-${i}`, segmentIndex: 0, isCompactBoundary: false }],
        segments: [],
        toolResultsMerged: false,
        warnings: [],
      },
    );
  }
  assert.equal(mod.getConversationDetailCacheSize(), 20, 'detail LRU cache must stay bounded at 20');
  assert.equal(mod.getCachedConversationDetail({ id: 'lru-0', source: 'claude' }), null, 'oldest entry evicted');
  assert.equal(mod.getCachedConversationDetail({ id: 'lru-24', source: 'claude' })?.messages[0]?.content, 'msg-24');

  mod.invalidateHistoryCache();
  assert.equal(mod.getConversationDetailCacheSize(), 0);
});

test('v3 perf: coordinator optimistic sync replay switches without awaiting IPC and runs background SWR safely', async () => {
  const sA = mod.createSessionNavEntryFromHistory(makeHistory({ id: 'sess-a' }));
  const sB = mod.createSessionNavEntryFromHistory(makeHistory({ id: 'sess-b' }));
  const coord = mod.createNavigationCoordinator(sA);
  coord.recordNavigation(sB);

  // Snapshot identity must stay referentially stable for React useSyncExternalStore.
  const snap1 = coord.getSnapshot();
  const snap2 = coord.getSnapshot();
  assert.equal(snap1, snap2, 'getSnapshot must return stable object reference when unchanged');

  const verifyGate = deferred();
  const appliedSync = [];
  let asyncReplayCalled = 0;

  // Trigger Back WITHOUT awaiting — optimistic switch commits in the exact synchronous turn!
  const traversePromise = coord.traverse('back', {
    activateTab: () => {},
    activateWorkspaceCompose: () => {},
    replayWorkspaceSessionSync: (target) => {
      appliedSync.push(target.sessionId);
      return {
        status: 'applied',
        backgroundVerify: async () => {
          await verifyGate.promise;
          return { status: 'applied' };
        },
      };
    },
    replayWorkspaceSession: async () => {
      asyncReplayCalled += 1;
      return { status: 'applied' };
    },
  });

  // Synchronously before verifyGate resolves: UI switched AND cursor committed!
  assert.deepEqual(appliedSync, ['sess-a']);
  assert.equal(asyncReplayCalled, 0, 'optimistic hit must not block on async replayWorkspaceSession');
  assert.equal(coord.getState().index, 0);
  assert.equal(coord.getSnapshot().canGoForward, true);
  assert.equal(coord.getSnapshot().canGoBack, false);

  verifyGate.resolve();
  assert.equal(await traversePromise, 'applied');
});

test('An older detail response cannot evict a newer cached transcript', async () => {
  mod.invalidateHistoryCache();
  const session = makeHistory();
  const slow = deferred();
  globalThis.__unitInvoke = () => slow.promise;
  const earlier = mod.fetchConversationDetail(session);
  globalThis.__unitInvoke = async () => ({ messages: [{ content: 'latest' }], segments: [] });
  await mod.fetchConversationDetail(session);
  slow.resolve({ messages: [], segments: [] });
  await earlier;
  assert.equal(mod.getCachedConversationDetail(session)?.messages[0]?.content, 'latest');
  delete globalThis.__unitInvoke;
});
