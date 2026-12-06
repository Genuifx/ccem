import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const workspaceDir = path.join(desktopDir, 'src', 'components', 'workspace');

async function importModules() {
  const names = [
    'workspaceEventSubsetFold',
    'workspaceEventTranscript',
    'transcriptIdentity',
    'workspaceNativeAttention',
    'workspaceNativeCheckpoints',
    'workspaceBackgroundTasks',
    'workspaceTodos',
    'workspaceTranscriptBackfill',
  ];
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-event-subset-fold-'));
  for (const name of names) {
    const source = await fs.readFile(path.join(workspaceDir, `${name}.ts`), 'utf8');
    let output = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022,
        isolatedModules: true,
      },
    }).outputText;
    for (const dep of names) {
      output = output.replaceAll(`from './${dep}'`, `from './${dep}.mjs'`);
    }
    await fs.writeFile(path.join(tempDir, `${name}.mjs`), output, 'utf8');
  }
  const load = (name) => import(pathToFileURL(path.join(tempDir, `${name}.mjs`)).href);
  return {
    fold: await load('workspaceEventSubsetFold'),
    transcript: await load('workspaceEventTranscript'),
    attention: await load('workspaceNativeAttention'),
    checkpoints: await load('workspaceNativeCheckpoints'),
    background: await load('workspaceBackgroundTasks'),
    todos: await load('workspaceTodos'),
    backfill: await load('workspaceTranscriptBackfill'),
    tempDir,
  };
}

function event(seq, payload, runtimeId = 'runtime-1') {
  return {
    runtime_id: runtimeId,
    seq,
    occurred_at: `2026-10-18T00:00:${String(seq % 60).padStart(2, '0')}.000Z`,
    payload,
  };
}

const delta = (seq) => event(seq, { type: 'assistant_delta', text: `chunk ${seq}` });
const permission = (seq, id, runtimeId) => event(seq, {
  type: 'permission_required',
  request_id: id,
  tool_name: 'Bash',
}, runtimeId);

test('subset fold keeps identity across appends of unrelated events', async () => {
  const { fold } = await importModules();
  const isPermission = (e) => e.payload.type === 'permission_required';
  const initial = [delta(1), permission(2, 'p1'), delta(3)];
  const first = fold.foldEventSubset(null, initial, isPermission);
  assert.deepEqual(first.relevant.map((e) => e.seq), [2]);

  const appendedNoise = [...initial, delta(4), delta(5)];
  const second = fold.foldEventSubset(first, appendedNoise, isPermission);
  assert.equal(second.relevant, first.relevant, 'unrelated appends keep array identity');
  assert.equal(second.consumedSeq, 5);
  assert.equal(second.consumedCount, 5);

  const idle = fold.foldEventSubset(second, appendedNoise, isPermission);
  assert.equal(idle, second, 'unchanged events return the same fold');

  const appendedRelevant = [...appendedNoise, permission(6, 'p2')];
  const third = fold.foldEventSubset(second, appendedRelevant, isPermission);
  assert.notEqual(third.relevant, second.relevant);
  assert.deepEqual(third.relevant.map((e) => e.seq), [2, 6]);
});

test('subset fold refilters on replacement and head refill', async () => {
  const { fold } = await importModules();
  const isPermission = (e) => e.payload.type === 'permission_required';
  const tail = [delta(10), permission(11, 'p1')];
  const first = fold.foldEventSubset(null, tail, isPermission);

  // Backfill inserted older events before the consumed marker => reset.
  const refilled = [permission(5, 'old'), ...tail];
  const second = fold.foldEventSubset(first, refilled, isPermission);
  assert.deepEqual(second.relevant.map((e) => e.seq), [5, 11]);

  // Different runtime => reset.
  const other = [permission(1, 'x', 'runtime-2')];
  const third = fold.foldEventSubset(second, other, isPermission);
  assert.deepEqual(third.relevant.map((e) => e.payload.request_id), ['x']);
  assert.equal(third.runtimeId, 'runtime-2');
});

test('derivations over relevant subsets match full-event derivations', async () => {
  const { fold, attention, checkpoints, background } = await importModules();
  const events = [];
  let seq = 0;
  const push = (payload) => events.push(event(++seq, payload));
  push({ type: 'user_prompt', text: 'hi' });
  push({ type: 'assistant_delta', text: 'a' });
  push({ type: 'permission_required', request_id: 'r1', tool_name: 'Bash' });
  push({ type: 'tool_use_started', tool_use_id: 't0', raw_name: 'Read', needs_response: false });
  push({
    type: 'checkpoint_created',
    provider: 'claude',
    source: 'claude-file-checkpoint',
    checkpoint_id: 'c1',
    provider_session_id: 's',
    prompt_summary: 'first',
  });
  push({
    type: 'checkpoint_created',
    provider: 'claude',
    source: 'claude-file-checkpoint',
    checkpoint_id: 'c2',
    provider_session_id: 's',
    prompt_summary: 'second',
  });
  push({ type: 'files_rewound', checkpoint_id: 'c1' });
  push({
    type: 'background_task_updated',
    task: {
      task_id: 'b1',
      description: 'build',
      status: 'running',
      started_at: '2026-10-18T00:00:00.000Z',
      updated_at: '2026-10-18T00:00:01.000Z',
    },
  });
  for (let i = 0; i < 20; i += 1) push({ type: 'assistant_delta', text: `n${i}` });

  const attentionSubset = fold.foldEventSubset(null, events, attention.isAttentionRelevantEvent).relevant;
  const checkpointSubset = fold.foldEventSubset(null, events, checkpoints.isFileCheckpointEvent).relevant;
  const backgroundSubset = fold.foldEventSubset(null, events, background.isBackgroundTaskEvent).relevant;

  assert.ok(attentionSubset.length < events.length);
  assert.deepEqual(
    attention.extractAttentionState(attentionSubset),
    attention.extractAttentionState(events),
  );
  const fullCheckpoints = checkpoints.deriveNativeFileCheckpoints(events);
  assert.deepEqual(checkpoints.deriveNativeFileCheckpoints(checkpointSubset), fullCheckpoints);
  assert.deepEqual(fullCheckpoints.map((c) => [c.checkpointId, c.turnIndex, c.status]), [
    ['c2', 2, 'available'],
    ['c1', 1, 'rewound'],
  ]);
  const summary = { background_tasks: undefined, last_event_seq: null };
  const fullBackground = background.deriveWorkspaceBackgroundTasks(summary, events);
  assert.deepEqual(background.deriveWorkspaceBackgroundTasks(summary, backgroundSubset), fullBackground);
  assert.deepEqual(fullBackground.active.map((t) => t.task_id), ['b1']);
});

test('background task derivation still orders unsorted input by seq', async () => {
  const { background } = await importModules();
  const running = {
    task_id: 'b1',
    description: 'build',
    status: 'running',
    started_at: '2026-10-18T00:00:00.000Z',
    updated_at: '2026-10-18T00:00:01.000Z',
  };
  const done = { ...running, status: 'completed', updated_at: '2026-10-18T00:00:05.000Z' };
  const unsorted = [
    event(5, { type: 'background_task_updated', task: done }),
    event(2, { type: 'background_task_updated', task: running }),
  ];
  const result = background.deriveWorkspaceBackgroundTasks(
    { background_tasks: undefined, last_event_seq: null },
    unsorted,
  );
  assert.deepEqual(result.active, []);
  assert.deepEqual(result.recent.map((t) => t.status), ['completed']);
  assert.equal(unsorted[0].seq, 5, 'input array is not mutated');
});

test('subset fold rebuilds todos when mergeWorkspaceReplayEvents replaces same-count events from sqlite', async () => {
  const { fold, todos } = await importModules();
  const cached = [event(1, { type: 'assistant_delta', text: 'cached placeholder' })];
  const fold1 = fold.foldEventSubset(null, cached, todos.isTodoRelevantEvent);
  assert.equal(todos.buildWorkspaceTodos(fold1.relevant).source, 'unavailable');

  const sqliteReplay = [
    event(1, {
      type: 'tool_use_completed',
      tool_use_id: 'todo-1',
      raw_name: 'TodoWrite',
      result_summary: 'done',
      success: true,
      todo_snapshot: {
        version: 1,
        provider: 'claude',
        source: 'TodoWrite',
        revision: 1,
        items: [{ id: 'done-1', text: 'Recovered from sqlite', status: 'completed' }],
      },
    }),
  ];
  const merged = todos.mergeWorkspaceReplayEvents(cached, sqliteReplay);
  assert.equal(merged.length, cached.length);
  assert.equal(merged[0].seq, cached[0].seq);

  const fold2 = fold.foldEventSubset(fold1, merged, todos.isTodoRelevantEvent);
  const resolved = todos.buildWorkspaceTodos(fold2.relevant);
  assert.equal(resolved.source, 'structured');
  assert.equal(resolved.completed, 1);
  assert.deepEqual(resolved.items.map((item) => [item.id, item.status]), [['done-1', 'completed']]);
});

test('subset fold appends in O(appended) without rescanning 5000 historical events', async () => {
  const { fold, transcript, background, todos, tempDir } = await importModules();
  try {
    const history = Array.from({ length: 5000 }, (_, i) => delta(i + 1));
    let checks = 0;
    const countedFilter = (e) => {
      checks += 1;
      return todos.isTodoRelevantEvent(e);
    };

    const fold1 = fold.foldEventSubset(null, history, countedFilter);
    assert.equal(checks, 5000);

    checks = 0;
    const appended = transcript.appendSessionEvents(history, [delta(5001)]);
    const fold2 = fold.foldEventSubset(fold1, appended, countedFilter);
    assert.equal(checks, 1, 'ordinary streaming append must only inspect newly appended event');
    assert.equal(fold2.relevant, fold1.relevant);

    // Even when a replay replacement updates an interior event with identical count & seq,
    // foldEventSubset still detects it via the replay generation marker in O(1).
    const replacementTodo = event(2500, {
      type: 'tool_use_completed',
      tool_use_id: 'todo-mid',
      raw_name: 'TodoWrite',
      result_summary: 'done',
      success: true,
      todo_snapshot: {
        version: 1,
        provider: 'claude',
        source: 'TodoWrite',
        revision: 2,
        items: [{ id: 'mid-1', text: 'Replaced interior event', status: 'completed' }],
      },
    });
    const replaced = todos.mergeWorkspaceReplayEvents(appended, [replacementTodo]);
    assert.equal(replaced.length, appended.length);
    const fold3 = fold.foldEventSubset(fold2, replaced, todos.isTodoRelevantEvent);
    assert.equal(todos.buildWorkspaceTodos(fold3.relevant).completed, 1);

    // Also verify deriveWorkspaceBackgroundTasks preserves Stopping if an earlier snapshot carries Running.
    const stoppingSummary = {
      background_tasks: [
        {
          task_id: 'bg-stop',
          description: 'build',
          status: 'stopping',
          stop_request_id: 'req-1',
          started_at: '2026-10-18T00:00:00.000Z',
          updated_at: '2026-10-18T00:00:02.000Z',
        },
      ],
      last_event_seq: 1,
    };
    const staleRunningEvent = event(2, {
      type: 'background_tasks_changed',
      tasks: [
        {
          task_id: 'bg-stop',
          description: 'build',
          status: 'running',
          started_at: '2026-10-18T00:00:00.000Z',
          updated_at: '2026-10-18T00:00:03.000Z',
        },
      ],
    });
    const derived = background.deriveWorkspaceBackgroundTasks(stoppingSummary, [staleRunningEvent]);
    assert.equal(derived.active[0]?.status, 'stopping', 'replaying running snapshot must not overwrite stopping');
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('prefix pruning via pruneRawEventTail preserves completed background tasks across fold and subsequent appends', async () => {
  const { fold, transcript, background, backfill: replayMod, tempDir } = await importModules();
  try {
    const completedTask = {
      task_id: 'bg-done-1',
      tool_use_id: 'tool-bg-done-1',
      task_type: 'bash',
      description: 'long test run',
      status: 'completed',
      started_at: '2026-10-18T00:00:00.000Z',
      updated_at: '2026-10-18T00:00:05.000Z',
    };
    const initial = [
      event(1, { type: 'background_task_updated', task: completedTask }),
    ];
    let events = initial;
    let foldState = fold.foldEventSubset(null, events, background.isBackgroundTaskEvent);
    assert.equal(foldState.relevant.length, 1);

    // Append 5,512 deltas so total reaches 5,513 (> RAW_TAIL_LIMIT=5000).
    const tailDeltas = Array.from({ length: 5512 }, (_, index) => delta(index + 2));
    events = transcript.appendSessionEvents(events, tailDeltas);
    let checks = 0;
    const countedBgFilter = (entry) => {
      checks += 1;
      return background.isBackgroundTaskEvent(entry);
    };
    foldState = fold.foldEventSubset(foldState, events, countedBgFilter);
    assert.equal(checks, 5512);
    assert.equal(foldState.relevant.length, 1);

    // Prune head to RAW_TAIL_LIMIT (5,000), which drops seq=1 from the raw array.
    const pruned = transcript.pruneRawEventTail(events, transcript.RAW_TAIL_LIMIT);
    assert.equal(pruned.events.length, 5000);
    assert.equal(pruned.events[0].seq, 514);

    checks = 0;
    const prunedFold = fold.foldEventSubset(foldState, pruned.events, countedBgFilter);
    assert.equal(checks, 0, 'pruning already-folded head must not refilter surviving tail');
    assert.equal(prunedFold.relevant.length, 1, 'completed background task must survive head pruning');

    const derivedAfterPrune = background.deriveWorkspaceBackgroundTasks(
      { background_tasks: undefined, last_event_seq: null },
      prunedFold.relevant,
    );
    assert.deepEqual(derivedAfterPrune.recent.map((task) => [task.task_id, task.status]), [
      ['bg-done-1', 'completed'],
    ]);

    // Subsequent streaming append after prune must stay O(|appended|) and retain history.
    checks = 0;
    const afterPruneAppend = transcript.appendSessionEvents(pruned.events, [delta(5514)]);
    const appendedFold = fold.foldEventSubset(prunedFold, afterPruneAppend, countedBgFilter);
    assert.equal(checks, 1);
    assert.equal(appendedFold.relevant.length, 1);

    // Combining prune + append in a single step before fold runs must also preserve history.
    const batchedAfterPrune = transcript.appendSessionEvents(pruned.events, [delta(5515)]);
    const directBatchFold = fold.foldEventSubset(foldState, batchedAfterPrune, countedBgFilter);
    assert.equal(directBatchFold.relevant.length, 1);

    // Partial readable-tail fallback when persisted SQLite history is unavailable
    // must keep already-folded completed background tasks whose seq < fallback[0].seq.
    const fallback500 = Array.from({ length: 500 }, (_, index) => delta(5015 + index));
    const partialFallback = replayMod.resolveTranscriptBackfillReplay(
      'partial',
      {
        source_available: false,
        gap_detected: false,
        truncated: true,
        unloaded_gap_starts: [],
        oldest_available_seq: 5015,
        newest_available_seq: 5514,
        events: fallback500,
      },
      pruned.events,
    );
    const partialFold = fold.foldEventSubset(appendedFold, partialFallback.events, background.isBackgroundTaskEvent);
    const derivedAfterFallback = background.deriveWorkspaceBackgroundTasks(
      { background_tasks: undefined, last_event_seq: null },
      partialFold.relevant,
    );
    assert.deepEqual(
      derivedAfterFallback.recent.map((task) => [task.task_id, task.status]),
      [['bg-done-1', 'completed']],
      'partial readable fallback after pruning must still keep completed background tasks',
    );

    // Authoritative replay replacement still bumps generation and resets fold cleanly.
    const replayedTail = transcript.appendSessionEvents([], [delta(5515)], true);
    const replayFold = fold.foldEventSubset(partialFold, replayedTail, background.isBackgroundTaskEvent);
    assert.equal(replayFold.relevant.length, 0);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
