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
