import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

// Executes the real Workspace.tsx refresh callbacks (loadConversation,
// refreshWorkspaceData, scheduleWorkspaceRefresh) with only their external
// dependencies stubbed, to pin the background-refresh retry/force contracts.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const workspacePath = path.join(desktopDir, 'src', 'pages', 'Workspace.tsx');
const sidebarPath = path.join(desktopDir, 'src', 'components', 'workspace', 'workspaceSidebarSessions.ts');

function extractVariable(tree, name) {
  let found;
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === name) found = node;
    ts.forEachChild(node, visit);
  };
  visit(tree);
  assert.ok(found, `missing ${name}`);
  return `const ${name} = ${found.initializer.getText(tree)};`;
}

function extractFunction(tree, name) {
  const node = tree.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === name);
  assert.ok(node, `missing ${name}`);
  return node.getText(tree).replace(/^export /, '');
}

async function harness({ loadedVersion = null } = {}) {
  const [workspace, sidebar] = await Promise.all([
    fs.readFile(workspacePath, 'utf8'),
    fs.readFile(sidebarPath, 'utf8'),
  ]);
  const workspaceTree = ts.createSourceFile('Workspace.tsx', workspace, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const sidebarTree = ts.createSourceFile('sidebar.ts', sidebar, ts.ScriptTarget.Latest, true);

  const state = { detailCalls: 0, overviewForces: [], messages: ['old transcript'] };
  const oldSession = { id: 'fixture', source: 'claude', timestamp: 1 };
  const newSession = { ...oldSession, timestamp: 2 };
  const timers = new Map();
  let timerId = 0;
  const noop = () => {};
  const context = {
    AbortController,
    console: { error: noop },
    useCallback: (fn) => fn,
    isActive: true,
    t: (x) => x,
    toast: { error: noop },
    WORKSPACE_HISTORY_SESSION_LIMIT: 240,
    sessionsRef: { current: [oldSession] },
    selectedKeyRef: { current: 'claude:fixture' },
    conversationRequestSeqRef: { current: 0 },
    conversationLoadAbortRef: { current: null },
    loadedConversationVersionRef: { current: loadedVersion },
    isLoadingMessagesRef: { current: false },
    refreshRequestSeqRef: { current: 0 },
    pendingRefreshRef: { current: false },
    pendingRefreshForceRef: { current: false },
    refreshTimerRef: { current: null },
    hasLoadedRef: { current: true },
    snapshotSessions: [newSession],
    setMessages: (messages) => { state.messages = messages; },
    setSegments: noop,
    setHistoryEvents: noop,
    setHistoryTranscriptBackfillState: (next) => { state.integrity = next; },
    setActiveSegment: noop,
    setIsRefreshing: noop,
    setIsLoadingSessions: noop,
    setPrecomputedProjectNodes: noop,
    replacePrecomputedProjectNodes: noop,
    workspaceModeRef: { current: 'history' },
    updateIsLoadingMessages: (loading) => { state.loading = loading; },
    navigationCoordinator: undefined,
    pendingSelectionRollbackRef: { current: null },
    activeLiveRuntimeIdRef: { current: null },
    historyDiagnosticsRef: { current: { messages: [], historyEvents: [] } },
    segmentsRef: { current: [] },
    activeSegmentRef: { current: null },
    historyRouteResolutionStatusRef: { current: 'ready' },
    historyRouteDraftRef: { current: {} },
    selectedHistoryReadOnlyRef: { current: false },
    selectedHistoryForceHistoryRef: { current: false },
    historyTranscriptBackfillStateRef: { current: 'idle' },
    openedArchivedSessionRef: { current: null },
    archivedAtBySessionKeyRef: { current: {} },
    getCachedConversationDetail: () => null,
    isHiddenByArchive: () => false,
    replaceSessions: noop,
    restoreSelection: noop,
    setSelectedHistoryReadOnly: noop,
    historySelectionRequestSeqRef: { current: 0 },
    splitRuntimeIdsRef: { current: [] },
    liveViews: [],
    window: { localStorage: {} },
    updateHistoryRouteDraftState: noop,
    updateHistoryRouteResolutionStatus: (status) => { state.route = status; },
    historyRouteDraftKey: () => 'draft',
    readHistoryRouteDraft: () => null,
    createComposerRouteDraft: () => ({}),
    resolveHistoryBrowserAgentSessionId: () => null,
    resolveHistoryRouteRestore: () => ({ kind: 'off' }),
    findLiveEntryForSession: () => null,
    findNativeHistorySessionForSession: async () => null,
    upsertLiveSessionEntry: noop,
    canRestoreWorkspaceLiveSession: (session) => session.is_active,
    markPetNotificationReadForSession: async () => {},
    primeInitialTranscriptReplay: (_runtimeId, load) => load(),
    setSelectedKey: noop,
    setSelectedHistoryNativeRuntimeId: noop,
    setComposeDir: noop,
    setSelectedWorkingDir: noop,
    setActiveLiveRuntimeId: (id) => { state.runtime = id; },
    setWorkspaceMode: (mode) => { state.mode = mode; },
    INITIAL_EVENT_REPLAY_LIMIT: 1200,
    getNativeSessionEvents: async () => ({ events: [], truncated: false }),
    buildMessagesFromEvents: (_head, _prompts, events) => events,
    loadNativeHistoryConversation: noop,
    hasNativeHistoryTranscriptMessages: (msgs) => msgs.length > 0,
    detailFailuresLeft: 0,
    setTimeout: (fn) => { const id = ++timerId; timers.set(id, fn); return id; },
    clearTimeout: (id) => timers.delete(id),
  };
  context.fetchWorkspaceOverviewSnapshot = async (_limit, force) => {
    state.overviewForces.push(force);
    return { sessions: context.snapshotSessions, projectNodes: [] };
  };
  context.fetchConversationDetail = async () => {
    state.detailCalls += 1;
    if (context.detailFailuresLeft > 0) {
      context.detailFailuresLeft -= 1;
      throw new Error('injected transient detail failure');
    }
    return { messages: ['new transcript'], segments: [] };
  };
  context.syncSessionState = (sessions) => {
    context.sessionsRef.current = sessions;
    return sessions;
  };

  const code = ts.transpileModule([
    extractFunction(sidebarTree, 'historySessionKey'),
    extractFunction(sidebarTree, 'toLoadedHistorySessionVersion'),
    extractFunction(sidebarTree, 'shouldReloadSelectedHistorySession'),
    'const toSessionKey = historySessionKey;',
    extractVariable(workspaceTree, 'loadConversation'),
    extractVariable(workspaceTree, 'handleSelect'),
    extractVariable(workspaceTree, 'refreshWorkspaceData'),
    extractVariable(workspaceTree, 'scheduleWorkspaceRefresh'),
    'globalThis.api = { handleSelect, loadConversation, refreshWorkspaceData, scheduleWorkspaceRefresh };',
  ].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(code, context);
  const flushTimers = async () => {
    const pending = [...timers.values()];
    timers.clear();
    for (const fn of pending) fn();
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };
  return { api: context.api, context, state, flushTimers };
}

test('cold rows start a preview on click even if marking read never finishes', async () => {
  const { context, api, state } = await harness();
  const entry = { session: { runtime_id: 'live', is_active: true } };
  const requests = [];
  context.findLiveEntryForSession = () => entry;
  context.findNativeHistorySessionForSession = async () => entry.session;
  context.markPetNotificationReadForSession = () => new Promise(() => {});
  context.getNativeSessionEvents = async (...args) => { requests.push(args); };
  const row = context.sessionsRef.current[0];
  const selecting = api.handleSelect(row);
  assert.equal(state.runtime, 'live');
  assert.equal(state.mode, 'live');
  assert.equal(requests.length, 1);
  assert.equal(requests[0][0], 'live');
  assert.equal(requests[0][3].preview, true);
  await selecting;
  context.liveViews.push(entry);
  await api.handleSelect(row);
  assert.equal(requests.length, 1, 'a mounted view already has its own poll');
});

test('history routing shares the native scan and ignores stale restores', async () => {
  const { context, api, state } = await harness();
  const row = context.sessionsRef.current[0];
  let scans = 0;
  let resolveFirst;
  context.findNativeHistorySessionForSession = async () => {
    if (++scans === 1) return new Promise(resolve => { resolveFirst = resolve; });
    return null;
  };
  const stale = api.handleSelect(row);
  await api.handleSelect({ ...row, id: 'next' });
  resolveFirst({ runtime_id: 'late', is_active: true });
  await stale;
  assert.equal(scans, 2);
  assert.equal(state.mode, 'history');
  assert.equal(state.runtime, undefined);
  assert.equal(state.detailCalls, 1);
  await api.handleSelect(row, { forceHistory: true, nativeHistorySession: null });
  assert.equal(scans, 2, 'a link that already resolved to history must not rescan');
});

test('unchanged snapshot after a successful load skips the transcript reload', async () => {
  const h = await harness({ loadedVersion: { key: 'claude:fixture', timestamp: 2 } });
  await h.api.refreshWorkspaceData({ force: true });
  assert.equal(h.state.detailCalls, 0);
});

test('transient transcript failure is retried by the next background refresh', async () => {
  const h = await harness({ loadedVersion: { key: 'claude:fixture', timestamp: 1 } });
  h.context.detailFailuresLeft = 1;
  await h.api.refreshWorkspaceData({ force: true });
  assert.equal(h.state.detailCalls, 1);
  assert.deepEqual(h.state.messages, ['old transcript']);
  await h.api.refreshWorkspaceData({ force: true });
  assert.equal(h.state.detailCalls, 2);
  assert.deepEqual(h.state.messages, ['new transcript']);
  await h.api.refreshWorkspaceData({ force: true });
  assert.equal(h.state.detailCalls, 2, 'settles once the new version committed');
});

test('refresh skipped by a busy transcript load is retried later', async () => {
  const h = await harness({ loadedVersion: { key: 'claude:fixture', timestamp: 1 } });
  h.context.conversationLoadAbortRef.current = { abort() {} };
  await h.api.refreshWorkspaceData({ force: true });
  assert.equal(h.state.detailCalls, 0);
  h.context.conversationLoadAbortRef.current = null;
  await h.api.refreshWorkspaceData({ force: true });
  assert.equal(h.state.detailCalls, 1);
  assert.deepEqual(h.state.messages, ['new transcript']);
});

test('coalesced refresh stays forced when focus follows a session event', async () => {
  const h = await harness();
  h.api.scheduleWorkspaceRefresh(700, true);
  h.api.scheduleWorkspaceRefresh(220, false);
  await h.flushTimers();
  assert.deepEqual(h.state.overviewForces, [true]);
});

test('coalesced refresh stays forced when a session event follows focus', async () => {
  const h = await harness();
  h.api.scheduleWorkspaceRefresh(220, false);
  h.api.scheduleWorkspaceRefresh(700, true);
  await h.flushTimers();
  assert.deepEqual(h.state.overviewForces, [true]);
});

test('focus-only refresh stays non-forced and the force flag resets after firing', async () => {
  const h = await harness();
  h.api.scheduleWorkspaceRefresh(700, true);
  await h.flushTimers();
  h.api.scheduleWorkspaceRefresh(220, false);
  await h.flushTimers();
  assert.deepEqual(h.state.overviewForces, [true, false]);
});

test('live or compose workspace mode skips background history transcript reload', async () => {
  const h = await harness({ loadedVersion: { key: 'claude:fixture', timestamp: 1 } });
  h.context.workspaceModeRef.current = 'live';
  await h.api.refreshWorkspaceData({ force: true });
  assert.equal(h.state.detailCalls, 0);
});

test('native history tail is readable before a slow replay when the provider returns no messages', async () => {
  const h = await harness();
  let finish;
  h.context.fetchConversationDetail = async () => ({ messages: [], segments: [] });
  h.context.loadNativeHistoryConversation = () => new Promise(resolve => { finish = resolve; });
  h.context.getNativeSessionEvents = async (id, after, limit, options) => {
    assert.equal(id, 'archived');
    assert.equal(after, null);
    assert.equal(limit, 1200);
    assert.equal(options.preview, true);
    return { truncated: true, events: ['recent reply'] };
  };
  const loading = h.api.loadConversation(h.context.snapshotSessions[0], {
    nativeHistorySession: { runtime_id: 'archived' },
  });
  await h.flushTimers();
  assert.equal(h.state.loading, false);
  assert.equal(h.state.integrity, 'loading');
  assert.deepEqual(h.state.messages, ['recent reply']);
  finish({ integrity: 'complete', messages: ['earlier prompt', 'recent reply'], events: [] });
  await loading;
  assert.equal(h.state.integrity, 'idle');
  assert.deepEqual(h.state.messages, ['earlier prompt', 'recent reply']);
});

test('a slow provider cannot block the first native reply or be overwritten by replay', async () => {
  for (const messages of [[], ['provider']]) {
    const h = await harness();
    let finishProvider;
    let finishNative;
    let previews = 0;
    h.context.fetchConversationDetail = () => new Promise(resolve => { finishProvider = resolve; });
    h.context.loadNativeHistoryConversation = () => new Promise(resolve => { finishNative = resolve; });
    h.context.getNativeSessionEvents = async () => {
      previews++;
      return { events: ['tail'], truncated: false };
    };
    const loading = h.api.loadConversation(h.context.snapshotSessions[0], {
      nativeHistorySession: { runtime_id: 'archived' },
    });
    assert.equal(previews, 0, 'fast provider reads need no extra IPC');
    await h.flushTimers();
    assert.deepEqual(h.state.messages, ['tail']);
    assert.equal(h.state.loading, false);
    finishProvider({ messages, segments: [] });
    await h.flushTimers();
    assert.deepEqual(h.state.messages, messages.length ? messages : ['tail']);
    assert.equal(previews, 1);
    finishNative({ integrity: 'complete', messages: ['full'], events: [] });
    await loading;
    assert.deepEqual(h.state.messages, messages.length ? messages : ['full']);
    assert.equal(h.state.integrity, 'idle');
  }
});

test('a late native preview never overwrites the authoritative transcript or a new selection', async () => {
  for (const switchSession of [false, true]) {
    const h = await harness();
    let finish;
    let preview;
    h.context.fetchConversationDetail = async () => ({ messages: [], segments: [] });
    h.context.loadNativeHistoryConversation = () => new Promise(resolve => { finish = resolve; });
    h.context.getNativeSessionEvents = () => new Promise(resolve => { preview = resolve; });
    const loading = h.api.loadConversation(h.context.snapshotSessions[0], {
      nativeHistorySession: { runtime_id: 'archived' },
    });
    await h.flushTimers();
    if (switchSession) {
      h.context.fetchConversationDetail = async () => ({ messages: ['other'], segments: [] });
      await h.api.loadConversation({ id: 'next', source: 'claude', timestamp: 3 });
    }
    finish({ integrity: 'complete', messages: ['full'], events: [] });
    await loading;
    preview({ truncated: true, events: ['late'] });
    await h.flushTimers();
    assert.deepEqual(h.state.messages, [switchSession ? 'other' : 'full']);
    assert.equal(h.state.integrity, 'idle');
  }
});
