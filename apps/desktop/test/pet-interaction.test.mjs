import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');

async function importPetInteraction() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-pet-interaction-test-'));
  for (const name of ['petNotifications', 'petInteraction']) {
    const sourcePath = path.join(desktopDir, 'src', 'lib', `${name}.ts`);
    const source = (await fs.readFile(sourcePath, 'utf8')).replace(
      /from '\.\/petNotifications'/g,
      "from './petNotifications.mjs'",
    );
    const output = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022,
        isolatedModules: true,
      },
    });
    await fs.writeFile(path.join(tempDir, `${name}.mjs`), output.outputText, 'utf8');
  }
  return import(pathToFileURL(path.join(tempDir, 'petInteraction.mjs')).href);
}

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

test('clipInteractiveRect filters hidden dismiss buttons and clips overhang to overflow-hidden bubble', async () => {
  const { clipInteractiveRect, hitTestPetOverlay } = await importPetInteraction();

  const bubbleRect = { left: 12, right: 196, top: 132, bottom: 168, width: 184, height: 36 };
  const rawDismissRect = { left: 6, right: 26, top: 126, bottom: 146, width: 20, height: 20 };

  // Default idle dismiss button (`opacity: 0; pointer-events: none`) MUST be excluded completely.
  assert.equal(
    clipInteractiveRect(
      rawDismissRect,
      { opacity: '0', pointerEvents: 'none', visibility: 'visible', display: 'grid' },
      [bubbleRect],
    ),
    null,
  );

  // Even when hovered/focused (`opacity: 1; pointer-events: auto`), overhang outside overflow-hidden
  // bubble container MUST be clipped to the bubble's visible bounds.
  const clippedDismiss = clipInteractiveRect(
    rawDismissRect,
    { opacity: '1', pointerEvents: 'auto', visibility: 'visible', display: 'grid' },
    [bubbleRect],
  );
  assert.deepEqual(clippedDismiss, { left: 12, right: 26, top: 132, bottom: 146 });

  // Transparent pixel at (10, 130) (clipped negative offset outside bubble) MUST remain click-through.
  assert.deepEqual(
    hitTestPetOverlay({
      point: { x: 10, y: 130 },
      catRect: null,
      bubbleRects: [bubbleRect],
      dismissRects: clippedDismiss ? [clippedDismiss] : [],
      isDragging: false,
    }),
    { hoveringCat: false, hoveringInteractive: false },
  );
});

test('hitTestPetOverlay rejects transparent margins above bubbles and rounded corners outside cat ellipse', async () => {
  const { hitTestPetOverlay } = await importPetInteraction();

  const catRect = {
    left: 200,
    right: 286,
    top: 142.36,
    bottom: 250.36,
    width: 86,
    height: 108,
  };
  const bubbleRects = [
    { left: 12, right: 196, top: 132, bottom: 168, width: 184, height: 36 },
  ];

  // Transparent pixel 4px above the first bubble MUST stay click-through.
  assert.deepEqual(
    hitTestPetOverlay({ point: { x: 30, y: 128 }, catRect, bubbleRects, dismissRects: [], isDragging: false }),
    { hoveringCat: false, hoveringInteractive: false },
  );

  // Transparent top-left corner of cat bounding box outside border-radius:999px ellipse MUST stay click-through.
  assert.deepEqual(
    hitTestPetOverlay({ point: { x: 201, y: 145 }, catRect, bubbleRects, dismissRects: [], isDragging: false }),
    { hoveringCat: false, hoveringInteractive: false },
  );

  // Center of cat body MUST capture cursor and raise fur.
  assert.deepEqual(
    hitTestPetOverlay({ point: { x: 243, y: 196 }, catRect, bubbleRects, dismissRects: [], isDragging: false }),
    { hoveringCat: true, hoveringInteractive: true },
  );

  // Inside bubble body MUST capture cursor without raising cat fur.
  assert.deepEqual(
    hitTestPetOverlay({ point: { x: 100, y: 150 }, catRect, bubbleRects, dismissRects: [], isDragging: false }),
    { hoveringCat: false, hoveringInteractive: true },
  );
});

test('didWindowMove distinguishes click-in-place and drag failures from actual user displacement', async () => {
  const { didWindowMove } = await importPetInteraction();

  assert.equal(didWindowMove({ x: 3008, y: 1552 }, { x: 3008, y: 1552 }), false);
  assert.equal(didWindowMove({ x: 3008, y: 1552 }, { x: 3009, y: 1552 }), false);
  assert.equal(didWindowMove({ x: 3008, y: 1552 }, { x: 3012, y: 1552 }), true);
  assert.equal(didWindowMove(null, { x: 3012, y: 1552 }), false);
  assert.equal(didWindowMove({ x: 3008, y: 1552 }, null), false);
});

test('pet refresh reuses an unchanged preview and reads the next event once', async () => {
  const { hydrateNativeSessionDisplayWithGuard } = await importPetInteraction();
  const displayCache = new Map();
  const reads = [];
  const refresh = seq => hydrateNativeSessionDisplayWithGuard({
    session: { runtime_id: 'pet', created_at: '2026-01-02T00:00:00Z', last_event_seq: seq, status: 'running' },
    displayCache,
    shouldContinue: () => true,
    fetchPreview: async id => { reads.push(id); return { events: [] }; },
    fetchSummary: async () => ({ initial_user_prompt: 'Update ' + seq }),
  });
  assert.equal((await refresh(1)).title, 'Update 1');
  assert.equal((await refresh(1)).title, 'Update 1');
  assert.deepEqual(reads, ['pet']);
  assert.equal((await refresh(2)).title, 'Update 2');
  assert.equal((await refresh(2)).title, 'Update 2');
  assert.deepEqual(reads, ['pet', 'pet']);
});

test('hydrateNativeSessionDisplayWithGuard aborts summary fallback when disabled mid-preview', async () => {
  const { hydrateNativeSessionDisplayWithGuard } = await importPetInteraction();

  let enabled = true;
  let summaryCalls = 0;
  const displayCache = new Map();
  const baseSession = {
    runtime_id: 'rt-1',
    provider: 'codex',
    transport: 'native_sdk',
    provider_session_id: 'p-1',
    display_title: null,
    initial_user_prompt: null,
    project_dir: '/tmp/demo',
    env_name: 'official',
    perm_mode: 'dev',
    runtime_perm_mode: null,
    effort: null,
    status: 'running',
    created_at: '2026-12-20T00:00:00Z',
    updated_at: '2026-12-20T00:01:00Z',
    is_active: true,
    last_event_seq: 10,
    can_handoff_to_terminal: true,
    last_error: null,
  };

  await hydrateNativeSessionDisplayWithGuard({
    session: baseSession,
    displayCache,
    shouldContinue: () => enabled,
    fetchPreview: async () => {
      enabled = false;
      return { events: [] };
    },
    fetchSummary: async () => {
      summaryCalls += 1;
      return { ...baseSession, initial_user_prompt: 'should not be fetched' };
    },
  });

  assert.equal(summaryCalls, 0);
  assert.equal(displayCache.size, 0);

  enabled = true;
  const hydrated = await hydrateNativeSessionDisplayWithGuard({
    session: baseSession,
    displayCache,
    shouldContinue: () => enabled,
    fetchPreview: async () => ({ events: [] }),
    fetchSummary: async () => {
      summaryCalls += 1;
      return { ...baseSession, initial_user_prompt: 'Restored title' };
    },
  });

  assert.equal(summaryCalls, 1);
  assert.equal(hydrated.title, 'Restored title');
  assert.equal(displayCache.size, 1);
});

for (const stallStage of ['list', 'preview', 'summary']) {
  test(`createSingleFlightRefreshRunner drains queued refresh immediately after fast disable/re-enable during ${stallStage}`, async () => {
    const { createSingleFlightRefreshRunner, hydrateNativeSessionDisplayWithGuard } = await importPetInteraction();

    let enabled = true;
    let generation = 1;
    let iterationCount = 0;
    const committedTitles = [];
    const gate = deferred();
    const displayCache = new Map();

    const makeSession = (gen) => ({
      runtime_id: `rt-${gen}`,
      provider: 'codex',
      transport: 'native_sdk',
      provider_session_id: `p-${gen}`,
      display_title: null,
      initial_user_prompt: null,
      project_dir: '/tmp/demo',
      env_name: 'official',
      perm_mode: 'dev',
      runtime_perm_mode: null,
      effort: null,
      status: 'running',
      created_at: '2026-12-20T00:00:00Z',
      updated_at: `2026-12-20T00:0${gen}:00Z`,
      is_active: true,
      last_event_seq: gen,
      can_handoff_to_terminal: true,
      last_error: null,
    });

    const runner = createSingleFlightRefreshRunner({
      isEnabled: () => enabled,
      getGeneration: () => generation,
      runIteration: async (shouldContinue) => {
        iterationCount += 1;
        const myGen = generation;
        if (stallStage === 'list' && iterationCount === 1) {
          await gate.promise;
        }
        if (!shouldContinue()) {
          return;
        }
        const hydrated = await hydrateNativeSessionDisplayWithGuard({
          session: makeSession(myGen),
          displayCache,
          shouldContinue,
          fetchPreview: async () => {
            if (stallStage === 'preview' && iterationCount === 1) {
              await gate.promise;
            }
            return { events: [] };
          },
          fetchSummary: async () => {
            if (stallStage === 'summary' && iterationCount === 1) {
              await gate.promise;
            }
            return { ...makeSession(myGen), initial_user_prompt: `Title gen ${myGen}` };
          },
        });
        if (!shouldContinue()) {
          return;
        }
        committedTitles.push(hydrated.title);
      },
    });

    // Start gen-1 refresh (stalls inside list / preview / summary).
    const firstTrigger = runner.trigger();
    await Promise.resolve();

    // Rapidly disable -> re-enable -> emit native-session-updated while gen-1 is in flight!
    enabled = false;
    generation += 1; // gen 2
    runner.clearQueue();

    enabled = true;
    generation += 1; // gen 3
    void runner.trigger(); // queues behind in-flight gen-1!

    // Release gen-1 stalled RPC.
    gate.resolve();
    await firstTrigger;

    // Gen-1 MUST NOT commit stale data, and queued gen-3 MUST run immediately without waiting 10s!
    assert.equal(iterationCount, 2);
    assert.deepEqual(committedTitles, ['Title gen 3']);
  });

  test(`applyPetEnabledTransition refreshes immediately when React batches false->true during ${stallStage}`, async () => {
    const {
      applyPetEnabledTransition,
      createSingleFlightRefreshRunner,
      hydrateNativeSessionDisplayWithGuard,
    } = await importPetInteraction();

    let enabled = true;
    let generation = 1;
    let reactCommittedEnabled = true;
    let reactScheduledValues = [];
    let sessions = ['stale-bubble'];
    let iterationCount = 0;
    const gate = deferred();
    const displayCache = new Map();

    const makeSession = (gen) => ({
      runtime_id: `rt-batch-${gen}`,
      provider: 'codex',
      transport: 'native_sdk',
      provider_session_id: `p-batch-${gen}`,
      display_title: null,
      initial_user_prompt: null,
      project_dir: '/tmp/demo',
      env_name: 'official',
      perm_mode: 'dev',
      runtime_perm_mode: null,
      effort: null,
      status: 'running',
      created_at: '2026-12-20T00:00:00Z',
      updated_at: `2026-12-20T00:0${gen}:00Z`,
      is_active: true,
      last_event_seq: gen,
      can_handoff_to_terminal: true,
      last_error: null,
    });

    const runner = createSingleFlightRefreshRunner({
      isEnabled: () => enabled,
      getGeneration: () => generation,
      runIteration: async (shouldContinue) => {
        iterationCount += 1;
        const myGen = generation;
        if (stallStage === 'list' && iterationCount === 1) {
          await gate.promise;
        }
        if (!shouldContinue()) {
          return;
        }
        const hydrated = await hydrateNativeSessionDisplayWithGuard({
          session: makeSession(myGen),
          displayCache,
          shouldContinue,
          fetchPreview: async () => {
            if (stallStage === 'preview' && iterationCount === 1) {
              await gate.promise;
            }
            return { events: [] };
          },
          fetchSummary: async () => {
            if (stallStage === 'summary' && iterationCount === 1) {
              await gate.promise;
            }
            return { ...makeSession(myGen), initial_user_prompt: `Batched gen ${myGen}` };
          },
        });
        if (!shouldContinue()) {
          return;
        }
        sessions = [hydrated.title];
      },
    });

    // Gen-1 refresh stalls in-flight.
    const firstTrigger = runner.trigger();
    await Promise.resolve();

    // Deliver BOTH `false` and `true` in the SAME synchronous turn (React batches
    // setPetEnabled(false) + setPetEnabled(true) so useEffect([petEnabled]) NEVER re-runs!).
    for (const nextEnabled of [false, true]) {
      applyPetEnabledTransition({
        nextEnabled,
        listenersReady: true,
        onEnabledRefChange: (value) => {
          enabled = value;
        },
        onBumpGeneration: () => {
          generation += 1;
        },
        onDisableCleanup: () => {
          runner.clearQueue();
          sessions = [];
        },
        onTriggerRefresh: () => {
          void runner.trigger();
        },
        onScheduleReactState: (value) => {
          reactScheduledValues.push(value);
        },
      });
    }

    // Simulate React batching: final state equals previous committed state (true === true),
    // so React effect does NOT fire!
    const finalReactState = reactScheduledValues.at(-1);
    assert.equal(finalReactState, reactCommittedEnabled);
    assert.deepEqual(sessions, []);

    // Release gen-1 stalled RPC -> gen-3 MUST still execute immediately via synchronous trigger!
    gate.resolve();
    await firstTrigger;

    assert.equal(iterationCount, 2);
    assert.deepEqual(sessions, ['Batched gen 3']);
  });
}

test('createGenerationDedupedTrigger avoids duplicate refresh on normal false->true while preserving batched false->true', async () => {
  const { applyPetEnabledTransition, createGenerationDedupedTrigger } = await importPetInteraction();

  let enabled = true;
  let generation = 1;
  let triggerCount = 0;

  const deduped = createGenerationDedupedTrigger({
    getGeneration: () => generation,
    trigger: () => {
      triggerCount += 1;
    },
  });

  // Normal disable -> re-enable: event listener fires first, then React useEffect runs on same generation.
  applyPetEnabledTransition({
    nextEnabled: false,
    listenersReady: true,
    onEnabledRefChange: (v) => { enabled = v; },
    onBumpGeneration: () => { generation += 1; },
    onDisableCleanup: () => {},
    onTriggerRefresh: () => { deduped.triggerOnceForCurrentGeneration(); },
    onScheduleReactState: () => {},
  });
  applyPetEnabledTransition({
    nextEnabled: true,
    listenersReady: true,
    onEnabledRefChange: (v) => { enabled = v; },
    onBumpGeneration: () => { generation += 1; },
    onDisableCleanup: () => {},
    onTriggerRefresh: () => { deduped.triggerOnceForCurrentGeneration(); },
    onScheduleReactState: () => {},
  });
  // React effect runs after state commit for the same generation -> MUST deduplicate!
  deduped.triggerOnceForCurrentGeneration();

  assert.equal(enabled, true);
  assert.equal(triggerCount, 1);

  // Batched false -> true without React effect -> MUST still fire once!
  for (const nextEnabled of [false, true]) {
    applyPetEnabledTransition({
      nextEnabled,
      listenersReady: true,
      onEnabledRefChange: (v) => { enabled = v; },
      onBumpGeneration: () => { generation += 1; },
      onDisableCleanup: () => {},
      onTriggerRefresh: () => { deduped.triggerOnceForCurrentGeneration(); },
      onScheduleReactState: () => {},
    });
  }
  assert.equal(triggerCount, 2);
});

test('deferred drag resize resyncs cat and bubble hit regions bidirectionally (276->388 and 388->276)', async () => {
  const { hitTestPetOverlay } = await importPetInteraction();

  const idleCatRect = { left: 88, right: 174, top: 142.36, bottom: 250.36, width: 86, height: 108 };
  const expandedCatRect = { left: 200, right: 286, top: 142.36, bottom: 250.36, width: 86, height: 108 };
  const expandedBubbleRect = { left: 12, right: 196, top: 132, bottom: 168, width: 184, height: 36 };

  // Simulate frontend layout state and backend cached hit regions.
  let windowWidth = 276;
  let hasBubble = false;
  let syncedRegions = { catRect: idleCatRect, bubbleRects: [], dismissRects: [] };

  const syncRegionsFromCurrentViewport = () => {
    if (windowWidth === 388 && hasBubble) {
      syncedRegions = { catRect: expandedCatRect, bubbleRects: [expandedBubbleRect], dismissRects: [] };
    } else if (windowWidth === 276 && !hasBubble) {
      syncedRegions = { catRect: idleCatRect, bubbleRects: [], dismissRects: [] };
    } else {
      // Deferred resize has not yet resized native window -> DOM still reflects old viewport width!
      syncedRegions = {
        catRect: windowWidth === 276 ? idleCatRect : expandedCatRect,
        bubbleRects: hasBubble && windowWidth === 388 ? [expandedBubbleRect] : [],
        dismissRects: [],
      };
    }
  };

  // Direction 1: 276 -> 388 (idle drag + bubble appears -> resize deferred -> early sync sees 276).
  hasBubble = true;
  syncRegionsFromCurrentViewport();
  assert.deepEqual(syncedRegions.catRect, idleCatRect);

  // Mouse release flushes deferred resize to 388 and emits `pet-window-layout-changed` / `resize`.
  windowWidth = 388;
  syncRegionsFromCurrentViewport();
  assert.deepEqual(
    hitTestPetOverlay({ point: { x: 243, y: 196 }, ...syncedRegions, isDragging: false }),
    { hoveringCat: true, hoveringInteractive: true },
  );
  // Old idle cat transparent pixel at (131, 210) (below the single bubble at y:132..168) MUST now be click-through!
  assert.deepEqual(
    hitTestPetOverlay({ point: { x: 131, y: 210 }, ...syncedRegions, isDragging: false }),
    { hoveringCat: false, hoveringInteractive: false },
  );

  // Direction 2: 388 -> 276 (bubble disappears while dragging -> resize deferred -> early sync sees 388).
  hasBubble = false;
  syncRegionsFromCurrentViewport();
  assert.deepEqual(syncedRegions.catRect, expandedCatRect);

  // Mouse release flushes deferred resize to 276 and emits `pet-window-layout-changed` / `resize`.
  windowWidth = 276;
  syncRegionsFromCurrentViewport();
  assert.deepEqual(
    hitTestPetOverlay({ point: { x: 131, y: 196 }, ...syncedRegions, isDragging: false }),
    { hoveringCat: true, hoveringInteractive: true },
  );
  // Old expanded cat position at (243, 196) is outside the idle 276 cat silhouette -> MUST be click-through!
  assert.deepEqual(
    hitTestPetOverlay({ point: { x: 243, y: 196 }, ...syncedRegions, isDragging: false }),
    { hoveringCat: false, hoveringInteractive: false },
  );
});

test('batched false->true after cancelled pending shrink clears cached size and re-emits idle 276 resize', async () => {
  const { applyPetEnabledTransition } = await importPetInteraction();

  // Simulated frontend + backend state matching Codex P2-2:
  // Native window is currently 388x276 with 1 bubble.
  let nativeWindowSize = { width: 388, height: 276 };
  let backendDragging = true;
  let backendPendingResize = null;
  let lastPetWindowSize = { width: 388, height: 276 };
  let enabled = true;
  let generation = 1;
  let domContentSize = { width: 276, height: 276 }; // last bubble disappeared while dragging
  const resizeCalls = [];

  const invokeResize = (width, height) => {
    resizeCalls.push({ width, height });
    if (backendDragging) {
      backendPendingResize = { width, height };
      return;
    }
    nativeWindowSize = { width, height };
  };

  const syncPetWindowSize = (force = false) => {
    if (!enabled) {
      return;
    }
    const { width, height } = domContentSize;
    if (
      !force &&
      lastPetWindowSize &&
      lastPetWindowSize.width === width &&
      lastPetWindowSize.height === height
    ) {
      return;
    }
    lastPetWindowSize = { width, height };
    invokeResize(width, height);
  };

  // Step 1: While dragging, last bubble disappears -> frontend caches 276x276, backend defers it.
  syncPetWindowSize(false);
  assert.deepEqual(lastPetWindowSize, { width: 276, height: 276 });
  assert.deepEqual(backendPendingResize, { width: 276, height: 276 });
  assert.deepEqual(nativeWindowSize, { width: 388, height: 276 });

  // Step 2: Before release, rapid false -> true happens in same tick (React batches petEnabled true -> true).
  // Backend hide cancels drag & pending resize; show re-enables with native window still 388x276.
  backendDragging = false;
  backendPendingResize = null;
  let reactStateScheduled = [];
  for (const nextEnabled of [false, true]) {
    applyPetEnabledTransition({
      nextEnabled,
      listenersReady: true,
      onEnabledRefChange: (v) => { enabled = v; },
      onBumpGeneration: () => { generation += 1; },
      onDisableCleanup: () => {
        lastPetWindowSize = null;
      },
      onTriggerRefresh: () => {},
      onReenableSyncSize: () => {
        syncPetWindowSize(true);
      },
      onScheduleReactState: (v) => {
        reactStateScheduled.push(v);
      },
    });
  }

  // React saw final state `true === true` (no useEffect([petEnabled]) rerun),
  // yet synchronous cleanup + onReenableSyncSize MUST have re-emitted 276x276 and shrunk native window!
  assert.equal(reactStateScheduled.at(-1), true);
  assert.equal(generation, 3);
  assert.deepEqual(resizeCalls, [
    { width: 276, height: 276 },
    { width: 276, height: 276 },
  ]);
  assert.deepEqual(nativeWindowSize, { width: 276, height: 276 });
});

test('createMountedRafScheduler blocks orphan rAF and IPC from late resize promises after unmount', async () => {
  const { createMountedRafScheduler } = await importPetInteraction();

  let mounted = true;
  let enabled = true;
  let nextRafId = 1;
  const scheduledFrames = new Map();
  let hitSyncCalls = 0;

  const scheduler = createMountedRafScheduler({
    isMounted: () => mounted,
    canRun: () => enabled,
    run: () => {
      hitSyncCalls += 1;
    },
    requestFrame: (cb) => {
      const id = nextRafId++;
      scheduledFrames.set(id, cb);
      return id;
    },
    cancelFrame: (id) => {
      scheduledFrames.delete(id);
    },
  });

  // In-flight resize_pet_window promise resolves AFTER component unmount.
  const resizeGate = deferred();
  const resizePromise = resizeGate.promise.then(() => {
    if (!mounted) {
      return;
    }
    scheduler.schedule(true);
  });

  // Unmount while resize is still in-flight (also test cancelling an already-queued rAF).
  assert.equal(scheduler.schedule(true), true);
  assert.equal(scheduledFrames.size, 1);
  mounted = false;
  scheduler.cancel();
  assert.equal(scheduledFrames.size, 0);

  // Late resize_pet_window resolves and even a direct scheduler.schedule(true) after unmount MUST be no-op.
  resizeGate.resolve();
  await resizePromise;
  assert.equal(scheduler.schedule(true), false);
  assert.equal(scheduledFrames.size, 0);
  assert.equal(hitSyncCalls, 0);
});
