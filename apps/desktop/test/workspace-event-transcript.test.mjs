import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');

async function importWorkspaceEventTranscript() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-workspace-event-test-'));
  const outputPath = path.join(tempDir, 'workspaceEventTranscript.mjs');
  await build({
    entryPoints: [path.join(desktopDir, 'src', 'components', 'workspace', 'workspaceEventTranscript.ts')],
    outfile: outputPath,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    logLevel: 'silent',
  });
  return import(pathToFileURL(outputPath).href);
}

function event(seq, payload) {
  return eventAt(seq, payload, `2026-05-01T00:00:${String(seq).padStart(2, '0')}.000Z`);
}

function eventAt(seq, payload, occurredAt) {
  return {
    runtime_id: 'runtime-1',
    seq,
    occurred_at: occurredAt,
    payload,
  };
}

test('turn speed belongs to its execution across late results, streaming append, and replay', async () => {
  const { deriveTranscriptReset, deriveTranscriptAppend, finalizeTranscriptMessages,
    stabilizeMessageRefs } = await importWorkspaceEventTranscript();
  const operation = (id, stage) => ({ type: 'input_operation', operation_id: id,
    client_message_ids: [id], provider: 'claude', stage, detail: '' });
  const events = [
    event(1, operation('a', 'started')),
    event(2, { type: 'assistant_chunk', text: 'First reply' }),
    event(3, operation('a', 'completed')),
    event(4, { type: 'lifecycle', stage: 'turn_completed', detail: '' }),
    event(5, operation('b', 'started')),
    event(6, { type: 'assistant_chunk', text: 'Second reply' }),
    event(7, { type: 'turn_metrics', provider: 'claude', operation_id: 'a', output_tokens: 120, elapsed_ms: 2000 }),
    event(8, { type: 'token_usage', provider: 'claude', operation_id: 'a', output_tokens: 120,
      input_tokens: 50, cache_read_tokens: 10, cache_creation_tokens: 0, scope: 'turn_total' }),
    event(9, operation('b', 'completed')),
    event(10, { type: 'turn_metrics', provider: 'claude', operation_id: 'b', output_tokens: 40, elapsed_ms: 1000,
      generation_ms: 400 }),
    event(11, { type: 'lifecycle', stage: 'turn_completed', detail: '' }),
    // A duplicate must not change the already persisted value.
    event(12, { type: 'turn_metrics', provider: 'claude', operation_id: 'a', output_tokens: 999, elapsed_ms: 1 }),
  ];
  const streaming = deriveTranscriptReset([], [], events.slice(0, 6));
  const before = finalizeTranscriptMessages(streaming);
  assert.ok(before.every((message) => !message.turnMetrics));
  const incremental = finalizeTranscriptMessages(deriveTranscriptAppend(streaming, events.slice(6)));
  assert.deepEqual(incremental.map((message) => message.turnMetrics), [
    { outputTokens: 120, elapsedMs: 2000 }, { outputTokens: 40, elapsedMs: 1000, generationMs: 400 },
  ]);
  assert.equal(incremental[0].outputTokens, 120);
  assert.equal(incremental[1].outputTokens, undefined, 'late usage must not overwrite the next turn');
  assert.deepEqual(finalizeTranscriptMessages(deriveTranscriptReset([], [], events)), incremental);
  assert.notEqual(stabilizeMessageRefs(incremental, before)[0], before[0], 'metric arrival rerenders the reply');
  assert.ok(finalizeTranscriptMessages(streaming).every((message) => !message.turnMetrics), 'append preserves prior state');
});

test('legacy, interrupted, unmatched and invalid usage never invent turn speed', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();
  const messages = buildMessagesFromEvents([], [], [
    event(1, { type: 'assistant_chunk', text: 'Legacy reply' }),
    event(2, { type: 'token_usage', provider: 'claude', input_tokens: 999, output_tokens: 50,
      cache_read_tokens: 200, cache_creation_tokens: 10, scope: 'turn_total' }),
    event(3, { type: 'turn_metrics', provider: 'claude', operation_id: 'unmatched', output_tokens: 50, elapsed_ms: 1000 }),
    event(4, { type: 'lifecycle', stage: 'turn_interrupted', detail: '' }),
    event(5, { type: 'input_operation', operation_id: 'next', client_message_ids: ['next'], provider: 'codex', stage: 'started', detail: '' }),
    event(6, { type: 'assistant_chunk', text: 'Next reply' }),
    event(7, { type: 'turn_metrics', provider: 'codex', operation_id: 'next', output_tokens: 50, elapsed_ms: 0 }),
  ]);
  assert.ok(messages.every((message) => !message.turnMetrics));
});

test('a transcript gap cannot lend an earlier execution identity to later replies', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();
  const messages = buildMessagesFromEvents([], [], [
    event(1, { type: 'input_operation', operation_id: 'a', client_message_ids: ['a'], provider: 'claude', stage: 'started', detail: '' }),
    event(2, { type: 'assistant_chunk', text: 'First reply' }),
    event(10, { type: 'assistant_chunk', text: 'Reply after a missing turn boundary' }),
    event(11, { type: 'turn_metrics', provider: 'claude', operation_id: 'a', output_tokens: 120, elapsed_ms: 2000 }),
  ]);
  assert.deepEqual(messages[0].turnMetrics, { outputTokens: 120, elapsedMs: 2000 });
  assert.equal(messages.at(-1).turnOperationId, undefined);
  assert.equal(messages.at(-1).turnMetrics, undefined);
});

test('optimistic annotation prompts converge to the persisted replay snapshot', async () => {
  const {
    buildMessagesFromEvents,
    filterConfirmedLocalUserPrompts,
  } = await importWorkspaceEventTranscript();
  const optimisticAnnotations = [{
    quote: 'const value = before',
    note: 'keep the sent annotation visible',
  }];
  const optimisticPrompts = [{
    id: 'optimistic-user-1',
    text: 'Please update this',
    annotations: optimisticAnnotations,
  }];

  const optimisticMessages = buildMessagesFromEvents([], optimisticPrompts, []);
  assert.deepEqual(optimisticMessages[0].annotations, optimisticAnnotations);

  const persistedAnnotations = [{
    quote: 'const value = before',
    note: 'keep the sent annotation visible',
  }];
  const persistedEvents = [event(1, {
    type: 'user_prompt',
    text: 'Please update this',
    image_count: 0,
    annotations: persistedAnnotations,
  })];
  const remainingOptimistic = filterConfirmedLocalUserPrompts(
    optimisticPrompts,
    persistedEvents,
  );
  const replayedMessages = buildMessagesFromEvents([], remainingOptimistic, persistedEvents);

  assert.equal(remainingOptimistic.length, 0);
  assert.equal(replayedMessages.length, 1);
  assert.equal(replayedMessages[0].uuid, 'user-prompt-1');
  assert.deepEqual(replayedMessages[0].annotations, persistedAnnotations);
});

test('initial prompt reconstruction restores annotations after a session reset', async () => {
  const { createInitialLocalUserPrompts } = await importWorkspaceEventTranscript();
  const annotations = [{
    quote: 'selected history text',
    note: 'restore this snapshot after switching sessions',
  }];

  const initial = createInitialLocalUserPrompts(
    'Continue the history session',
    null,
    annotations,
  );
  const reset = createInitialLocalUserPrompts(
    'Continue the history session',
    null,
    annotations,
  );

  assert.deepEqual(initial, [{
    id: 'initial-user',
    text: 'Continue the history session',
    images: undefined,
    annotations,
  }]);
  assert.deepEqual(reset, initial);
});

test('live transcript preserves thinking, tool, and text event order in assistant content', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();

  const messages = buildMessagesFromEvents(
    [{ msgType: 'user', uuid: 'user-1', content: '开始', segmentIndex: 0, isCompactBoundary: false }],
    [],
    [
      event(1, { type: 'lifecycle', stage: 'turn_started', detail: '' }),
      event(2, { type: 'assistant_chunk', text: '先说一句。' }),
      event(3, { type: 'tool_use_started', tool_use_id: 'tool-1', raw_name: 'Read', input_summary: 'src/a.ts', needs_response: false, category: { category: 'file_op', raw_name: 'Read' } }),
      event(4, { type: 'tool_use_completed', tool_use_id: 'tool-1', raw_name: 'Read', result_summary: 'ok', success: true }),
      event(5, { type: 'system_message', message: '再思考一下' }),
      event(6, { type: 'assistant_chunk', text: '最后回答。' }),
      event(7, { type: 'lifecycle', stage: 'turn_completed', detail: '' }),
    ],
  );

  assert.deepEqual(messages[1].content, [
    { type: 'text', text: '先说一句。' },
    {
      type: 'tool_use',
      id: 'tool-1',
      name: 'Read',
      input: { summary: 'src/a.ts' },
      _startedAt: Date.parse('2026-05-01T00:00:03.000Z'),
      _result: 'ok',
      _resultError: false,
      _completedAt: Date.parse('2026-05-01T00:00:04.000Z'),
    },
    {
      type: 'thinking',
      thinking: '再思考一下',
      _startedAt: Date.parse('2026-05-01T00:00:05.000Z'),
      _completedAt: Date.parse('2026-05-01T00:00:05.000Z'),
    },
    { type: 'text', text: '最后回答。' },
  ]);
});

test('live transcript attaches full subagent result content when available', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();
  const fullResult = '# Review\n\n- finding one\n- finding two\n\n```ts\nconst ok = true;\n```';

  const messages = buildMessagesFromEvents(
    [{ msgType: 'user', uuid: 'user-1', content: '审一下', segmentIndex: 0, isCompactBoundary: false }],
    [],
    [
      event(1, { type: 'lifecycle', stage: 'turn_started', detail: '' }),
      event(2, { type: 'tool_use_started', tool_use_id: 'tool-agent', raw_name: 'Agent', input_summary: 'review drawer', needs_response: false, category: { category: 'task_mgmt', raw_name: 'Agent' } }),
      event(3, {
        type: 'tool_use_completed',
        tool_use_id: 'tool-agent',
        raw_name: 'Agent',
        result_summary: '# Review...',
        result_content: fullResult,
        success: true,
      }),
      event(4, { type: 'lifecycle', stage: 'turn_completed', detail: '' }),
    ],
  );

  assert.deepEqual(messages[1].content, [
    {
      type: 'tool_use',
      id: 'tool-agent',
      name: 'Agent',
      input: { summary: 'review drawer' },
      _startedAt: Date.parse('2026-05-01T00:00:02.000Z'),
      _result: fullResult,
      _resultError: false,
      _completedAt: Date.parse('2026-05-01T00:00:03.000Z'),
    },
  ]);
});

test('orphaned background tool completions stay out of the top-level transcript', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();
  const base = [
    { msgType: 'user', uuid: 'user-1', content: 'start background work', segmentIndex: 0, isCompactBoundary: false },
  ];
  const task = (taskId, toolUseId, status) => ({
    task_id: taskId,
    tool_use_id: toolUseId,
    task_type: 'bash',
    description: taskId,
    status,
    started_at: '2026-05-01T00:00:00.000Z',
    updated_at: '2026-05-01T00:01:00.000Z',
  });

  const messages = buildMessagesFromEvents(base, [], [
    event(1, { type: 'background_task_updated', task: task('task-ok', 'tool-ok', 'completed') }),
    event(2, { type: 'tool_use_completed', tool_use_id: 'tool-ok', raw_name: 'Bash', result_summary: 'done', success: true }),
    event(3, { type: 'background_task_updated', task: task('task-failed', 'tool-failed', 'failed') }),
    event(4, { type: 'tool_use_completed', tool_use_id: 'tool-failed', raw_name: 'Bash', result_summary: 'failed', success: false }),
  ]);

  assert.deepEqual(messages, base);
});

test('live transcript appends streaming thinking deltas without inserting paragraph breaks', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();

  const messages = buildMessagesFromEvents(
    [{ msgType: 'user', uuid: 'user-1', content: 'hello', segmentIndex: 0, isCompactBoundary: false }],
    [],
    [
      event(1, { type: 'lifecycle', stage: 'turn_started', detail: '' }),
      event(2, { type: 'system_message', message: 'The' }),
      event(3, { type: 'system_message', message: ' user' }),
      event(4, { type: 'system_message', message: ' is' }),
      event(5, { type: 'system_message', message: ' greeting' }),
      event(6, { type: 'lifecycle', stage: 'turn_completed', detail: '' }),
    ],
  );

  assert.deepEqual(messages[1].content, [
    {
      type: 'thinking',
      thinking: 'The user is greeting',
      _startedAt: Date.parse('2026-05-01T00:00:02.000Z'),
      _completedAt: Date.parse('2026-05-01T00:00:05.000Z'),
    },
  ]);
});

test('live transcript renders context compaction progress and replaces it with a boundary', async () => {
  const {
    buildMessagesFromEvents,
    COMPACTING_SUMMARY_TOKEN,
  } = await importWorkspaceEventTranscript();

  const base = [
    { msgType: 'user', uuid: 'user-1', content: 'long task', segmentIndex: 0, isCompactBoundary: false },
  ];
  const compacting = buildMessagesFromEvents(base, [], [
    event(1, { type: 'lifecycle', stage: 'turn_started', detail: '' }),
    event(2, { type: 'assistant_chunk', text: 'Working before compact.' }),
    event(3, { type: 'lifecycle', stage: 'compacting', detail: 'Claude is compacting the context.' }),
  ]);

  assert.equal(compacting.length, 3, 'expect the prompt, assistant output and compaction status');
  assert.equal(compacting[1].msgType, 'assistant');
  assert.equal(compacting[2].msgType, 'summary');
  assert.equal(compacting[2].summary, COMPACTING_SUMMARY_TOKEN);

  const completed = buildMessagesFromEvents(base, [], [
    event(1, { type: 'lifecycle', stage: 'turn_started', detail: '' }),
    event(2, { type: 'assistant_chunk', text: 'Working before compact.' }),
    event(3, { type: 'lifecycle', stage: 'compacting', detail: 'Claude is compacting the context.' }),
    event(4, { type: 'lifecycle', stage: 'compact_completed', detail: 'Claude compacted the context.' }),
  ]);

  assert.equal(completed[2].msgType, 'compact_boundary');
  assert.equal(completed[2].isCompactBoundary, true);
  assert.equal(completed.some((message) => message.summary === COMPACTING_SUMMARY_TOKEN), false);
});

test('live transcript records process timing metadata for duration display', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();

  const messages = buildMessagesFromEvents(
    [{ msgType: 'user', uuid: 'user-1', content: 'run', segmentIndex: 0, isCompactBoundary: false }],
    [],
    [
      event(1, { type: 'lifecycle', stage: 'turn_started', detail: '' }),
      event(2, { type: 'system_message', message: 'Thinking' }),
      event(3, { type: 'tool_use_started', tool_use_id: 'tool-1', raw_name: 'Bash', input_summary: 'pnpm test', needs_response: false, category: { category: 'shell', raw_name: 'Bash' } }),
      event(5, { type: 'tool_use_completed', tool_use_id: 'tool-1', raw_name: 'Bash', result_summary: 'ok', success: true }),
      event(6, { type: 'lifecycle', stage: 'turn_completed', detail: '' }),
    ],
  );

  const [thinkingBlock, toolBlock] = messages[1].content;
  assert.equal(thinkingBlock._startedAt, Date.parse('2026-05-01T00:00:02.000Z'));
  assert.equal(thinkingBlock._completedAt, Date.parse('2026-05-01T00:00:02.000Z'));
  assert.equal(toolBlock._startedAt, Date.parse('2026-05-01T00:00:03.000Z'));
  assert.equal(toolBlock._completedAt, Date.parse('2026-05-01T00:00:05.000Z'));
});

test('live transcript attaches token usage to the completed assistant turn', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();

  const messages = buildMessagesFromEvents(
    [{ msgType: 'user', uuid: 'user-1', content: 'run', segmentIndex: 0, isCompactBoundary: false }],
    [],
    [
      event(1, { type: 'lifecycle', stage: 'turn_started', detail: '' }),
      event(2, { type: 'assistant_chunk', text: 'Done.' }),
      event(3, { type: 'lifecycle', stage: 'turn_completed', detail: '' }),
      event(4, {
        type: 'token_usage',
        provider: 'codex',
        input_tokens: 100,
        output_tokens: 348,
        cache_read_tokens: 0,
        cache_creation_tokens: 0,
      }),
    ],
  );

  assert.equal(messages[1].msgType, 'assistant');
  assert.equal(messages[1].inputTokens, 100);
  assert.equal(messages[1].outputTokens, 348);
});

test('renders unmatched failed tool results as visible assistant errors', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();

  const messages = buildMessagesFromEvents(
    [],
    [],
    [
      event(1, { type: 'user_prompt', text: '用不存在的 Skill: CC', image_count: 0 }),
      event(2, {
        type: 'tool_use_completed',
        tool_use_id: 'missing-skill',
        raw_name: 'Skill',
        result_summary: 'Skill not found: CC',
        success: false,
      }),
    ],
  );

  assert.deepEqual(
    messages.map((message) => [message.msgType, message.content]),
    [
      ['user', '用不存在的 Skill: CC'],
      ['assistant', 'Skill not found: CC'],
    ],
  );
});

test('renders completed turns with only lifecycle detail as visible feedback', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();

  const messages = buildMessagesFromEvents(
    [],
    [],
    [
      event(1, { type: 'user_prompt', text: '/lightweight-dev-mode 继续', image_count: 0 }),
      event(2, { type: 'lifecycle', stage: 'runtime_resume', detail: 'Reconnected native runtime helper.' }),
      event(3, { type: 'lifecycle', stage: 'processing', detail: 'Claude is processing a turn.' }),
      event(4, {
        type: 'token_usage',
        provider: 'claude',
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_creation_tokens: 0,
        scope: 'turn_total',
      }),
      event(5, { type: 'lifecycle', stage: 'turn_completed', detail: 'Unknown skill: lightweight-dev-mode' }),
      event(6, { type: 'lifecycle', stage: 'ready', detail: 'Ready for the next prompt.' }),
    ],
  );

  assert.deepEqual(
    messages.map((message) => [message.msgType, message.content]),
    [
      ['user', '/lightweight-dev-mode 继续'],
      ['assistant', 'Unknown skill: lightweight-dev-mode'],
    ],
  );
});

test('keeps native runtime diagnostics out of visible chat turns', async () => {
  const {
    buildMessagesFromEvents,
    shouldTreatNativeSessionAsProcessing,
  } = await importWorkspaceEventTranscript();

  const diagnosticEvents = [
    event(1, { type: 'user_prompt', text: 'continue', image_count: 0 }),
    event(2, { type: 'lifecycle', stage: 'prompt_send_requested', detail: 'chars=8 images=0' }),
    event(3, { type: 'lifecycle', stage: 'prompt_send_written', detail: 'helper accepted prompt command' }),
    event(4, { type: 'lifecycle', stage: 'stop_requested', detail: 'Desktop workspace requested native runtime stop.' }),
    event(5, { type: 'lifecycle', stage: 'stop_written', detail: 'Native helper accepted stop command.' }),
    event(6, { type: 'lifecycle', stage: 'interrupt_requested', detail: 'Claude interrupt requested by desktop workspace.' }),
    event(7, { type: 'lifecycle', stage: 'interrupt_timeout', detail: 'Claude interrupt timed out after 40ms' }),
    event(8, { type: 'lifecycle', stage: 'stop_force_killed', detail: 'Removed stale helper handle.' }),
    event(9, { type: 'lifecycle', stage: 'handoff_requested', detail: 'Terminal handoff requested.' }),
    event(10, { type: 'lifecycle', stage: 'handoff_failed', detail: 'Terminal handoff failed.' }),
    event(11, { type: 'lifecycle', stage: 'idle_stop', detail: 'Idle helper stopped after completion.' }),
    event(12, { type: 'lifecycle', stage: 'closed_idle', detail: 'Claude runtime stopped after completed turn.' }),
  ];

  const messages = buildMessagesFromEvents([], [], diagnosticEvents);

  assert.deepEqual(
    messages.map((message) => [message.msgType, message.content]),
    [['user', 'continue']],
  );
  assert.equal(
    shouldTreatNativeSessionAsProcessing('processing', diagnosticEvents),
    false,
  );
});

test('live transcript renders user prompt images from native events', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();

  const messages = buildMessagesFromEvents(
    [],
    [],
    [
      event(1, {
        type: 'user_prompt',
        text: '看一下这个时间\n\nImages attached: 1',
        image_count: 1,
        images: [{
          mediaType: 'image/png',
          base64Data: 'iVBORw0KGgo=',
          placeholder: '[Image #1]',
        }],
      }),
    ],
  );

  assert.deepEqual(messages, [{
    msgType: 'user',
    uuid: 'user-prompt-1',
    content: [
      { type: 'text', text: '看一下这个时间' },
      {
        type: 'image',
        mediaType: 'image/png',
        base64Data: 'iVBORw0KGgo=',
        placeholder: '[Image #1]',
      },
    ],
    timestamp: Date.parse('2026-05-01T00:00:01.000Z'),
    segmentIndex: 0,
    isCompactBoundary: false,
  }]);
});

test('live transcript renders stored user prompt image refs from native events', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();

  const messages = buildMessagesFromEvents(
    [],
    [],
    [
      event(1, {
        type: 'user_prompt',
        text: '看一下这个时间\n\nImages attached: 1',
        image_count: 1,
        images: [{
          mediaType: 'image/png',
          storagePath: 'abc123.png',
          sha256: 'abc123',
          byteSize: 8,
          placeholder: '[Image #1]',
        }],
      }),
    ],
  );

  assert.deepEqual(messages[0].content, [
    { type: 'text', text: '看一下这个时间' },
    {
      type: 'image',
      mediaType: 'image/png',
      storagePath: 'abc123.png',
      sha256: 'abc123',
      byteSize: 8,
      placeholder: '[Image #1]',
    },
  ]);
});

test('legacy image-only native events keep an attachment count fallback', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();

  const messages = buildMessagesFromEvents(
    [],
    [],
    [event(1, { type: 'user_prompt', text: '', image_count: 2 })],
  );

  assert.equal(messages[0].content, 'Images attached: 2');
});

test('session summary refresh treats runtime error events as boundary events', async () => {
  const { sessionEventsNeedSummaryRefresh } = await importWorkspaceEventTranscript();

  assert.equal(sessionEventsNeedSummaryRefresh([
    event(1, { type: 'assistant_chunk', text: 'still streaming' }),
  ]), false);
  assert.equal(sessionEventsNeedSummaryRefresh([
    event(2, { type: 'stderr_line', line: 'Skill not found: CC' }),
  ]), true);
  assert.equal(sessionEventsNeedSummaryRefresh([
    event(3, { type: 'lifecycle', stage: 'error', detail: 'Native runtime failed' }),
  ]), true);
  assert.equal(sessionEventsNeedSummaryRefresh([
    event(4, { type: 'lifecycle', stage: 'turn_interrupted', detail: 'Turn interrupted.' }),
  ]), true);
  assert.equal(sessionEventsNeedSummaryRefresh([
    event(5, {
      type: 'tool_use_completed',
      tool_use_id: 'missing-skill',
      raw_name: 'Skill',
      result_summary: 'Skill not found: CC',
      success: false,
    }),
  ]), true);
  assert.equal(sessionEventsNeedSummaryRefresh([
    event(6, { type: 'background_tasks_changed', tasks: [] }),
  ]), true);
  assert.equal(sessionEventsNeedSummaryRefresh([
    event(7, {
      type: 'background_task_updated',
      task: { task_id: 'task-1', status: 'completed' },
    }),
  ]), true);
});

test('background task events and empty turn boundaries stay out of the top-level transcript', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();

  const messages = buildMessagesFromEvents(
    [],
    [],
    [
      event(1, { type: 'user_prompt', text: '继续当前工作', image_count: 0 }),
      event(2, { type: 'lifecycle', stage: 'turn_started', detail: '' }),
      event(3, {
        type: 'background_tasks_changed',
        tasks: [{ task_id: 'task-1', status: 'running', description: '后台 Bash' }],
      }),
      event(4, {
        type: 'background_task_updated',
        task: {
          task_id: 'task-1',
          status: 'completed',
          terminal_summary: 'background output',
        },
      }),
      event(5, { type: 'lifecycle', stage: 'turn_completed', detail: '' }),
      event(6, { type: 'lifecycle', stage: 'ready', detail: '' }),
    ],
  );

  assert.equal(messages.length, 1);
  assert.equal(messages[0].msgType, 'user');
  assert.equal(messages[0].content, '继续当前工作');
  assert.equal(
    JSON.stringify(messages).includes('Claude turn completed.'),
    false,
  );
  assert.equal(JSON.stringify(messages).includes('background output'), false);
});

test('native processing state falls back to event boundaries when the summary is stale', async () => {
  const { shouldTreatNativeSessionAsProcessing } = await importWorkspaceEventTranscript();

  assert.equal(shouldTreatNativeSessionAsProcessing('processing', [
    event(1, { type: 'user_prompt', text: 'continue', image_count: 0 }),
    event(2, { type: 'lifecycle', stage: 'processing', detail: 'Claude is processing a turn.' }),
    event(3, { type: 'assistant_chunk', text: 'done' }),
    event(4, { type: 'lifecycle', stage: 'turn_completed', detail: 'Claude turn completed.' }),
    event(5, { type: 'lifecycle', stage: 'ready', detail: 'Ready for the next prompt.' }),
  ]), false);

  assert.equal(shouldTreatNativeSessionAsProcessing('processing', [
    event(1, { type: 'user_prompt', text: 'continue', image_count: 0 }),
    event(2, { type: 'lifecycle', stage: 'turn_started', detail: 'Claude is processing a turn.' }),
    event(3, { type: 'system_message', message: 'thinking' }),
  ], Date.parse('2026-05-01T00:00:04.000Z')), true);

  assert.equal(shouldTreatNativeSessionAsProcessing('processing', [
    event(1, { type: 'lifecycle', stage: 'turn_started', detail: 'Claude is processing a turn.' }),
  ], Date.parse('2026-05-01T00:11:02.000Z')), false);

  assert.equal(shouldTreatNativeSessionAsProcessing('processing', [
    event(1, { type: 'lifecycle', stage: 'turn_started', detail: 'Claude is processing a turn.' }),
  ], Date.parse('2026-05-01T00:02:00.000Z')), true);

  for (const stage of ['interrupt_requested', 'stop_requested', 'stop_written']) {
    assert.equal(shouldTreatNativeSessionAsProcessing('processing', [
      event(1, { type: 'lifecycle', stage: 'turn_started', detail: 'Claude is processing a turn.' }),
      event(2, { type: 'lifecycle', stage, detail: 'Interrupt is still in flight.' }),
    ], Date.parse('2026-05-01T00:00:03.000Z')), true, stage);
  }

  assert.equal(shouldTreatNativeSessionAsProcessing('processing', [
    event(1, { type: 'lifecycle', stage: 'interrupt_requested', detail: 'Interrupt is still in flight.' }),
    event(2, { type: 'lifecycle', stage: 'turn_interrupted', detail: 'Interrupted.' }),
  ], Date.parse('2026-05-01T00:00:03.000Z')), false);

  assert.equal(shouldTreatNativeSessionAsProcessing('processing', []), true);
  assert.equal(shouldTreatNativeSessionAsProcessing('ready', [
    event(1, { type: 'lifecycle', stage: 'turn_started', detail: 'Claude is processing a turn.' }),
  ]), false);
});

test('dedupes live events linearly while preserving first-seen order', async () => {
  const { dedupeEvents } = await importWorkspaceEventTranscript();

  const events = [
    event(1, { type: 'assistant_chunk', text: 'a' }),
    event(2, { type: 'assistant_chunk', text: 'b' }),
    event(1, { type: 'assistant_chunk', text: 'duplicate' }),
    { ...event(1, { type: 'assistant_chunk', text: 'other runtime' }), runtime_id: 'runtime-2' },
  ];

  assert.deepEqual(
    dedupeEvents(events).map((item) => `${item.runtime_id}:${item.seq}:${item.payload.text}`),
    ['runtime-1:1:a', 'runtime-1:2:b', 'runtime-2:1:other runtime'],
  );
});

test('appends monotonic live events without reallocating on duplicate-only batches', async () => {
  const { appendSessionEvents } = await importWorkspaceEventTranscript();

  const previous = [
    event(1, { type: 'assistant_chunk', text: 'a' }),
    event(2, { type: 'assistant_chunk', text: 'b' }),
  ];
  const appended = appendSessionEvents(previous, [
    event(3, { type: 'assistant_chunk', text: 'c' }),
  ]);
  assert.deepEqual(appended.map((item) => item.seq), [1, 2, 3]);

  const dedupedIncoming = appendSessionEvents(previous, [
    event(3, { type: 'assistant_chunk', text: 'c' }),
    event(3, { type: 'assistant_chunk', text: 'duplicate' }),
  ]);
  assert.deepEqual(dedupedIncoming.map((item) => `${item.seq}:${item.payload.text}`), [
    '1:a',
    '2:b',
    '3:c',
  ]);

  const unchanged = appendSessionEvents(appended, [
    event(2, { type: 'assistant_chunk', text: 'duplicate' }),
  ]);
  assert.equal(unchanged, appended);

  const reset = appendSessionEvents(appended, [
    event(10, { type: 'assistant_chunk', text: 'reset' }),
  ], true);
  assert.deepEqual(reset.map((item) => item.seq), [10]);
});

test('live transcript marks retained-anchor sequence gaps as unloaded transcript', async () => {
  const {
    buildMessagesFromEvents,
    TRANSCRIPT_GAP_SUMMARY_TOKEN,
  } = await importWorkspaceEventTranscript();

  const messages = buildMessagesFromEvents(
    [],
    [],
    [
      event(1, { type: 'lifecycle', stage: 'runtime_boot', detail: 'Starting claude native runtime.' }),
      event(2, { type: 'user_prompt', text: 'initial prompt', image_count: 0 }),
      event(474, { type: 'user_prompt', text: '对，就是启用环境（推荐）', image_count: 0 }),
      event(1853, { type: 'assistant_chunk', text: 'tail content' }),
    ],
  );

  assert.deepEqual(
    messages.map((message) => [message.msgType, message.summary ?? message.content]),
    [
      ['user', 'initial prompt'],
      ['summary', TRANSCRIPT_GAP_SUMMARY_TOKEN],
      ['user', '对，就是启用环境（推荐）'],
      ['summary', TRANSCRIPT_GAP_SUMMARY_TOKEN],
      ['assistant', 'tail content'],
    ],
  );
});

test('turn_interrupted flushes the active assistant turn before later prompts', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();

  const messages = buildMessagesFromEvents(
    [],
    [],
    [
      event(1, { type: 'user_prompt', text: 'first prompt', image_count: 0 }),
      event(2, { type: 'assistant_chunk', text: 'partial reply' }),
      event(3, { type: 'lifecycle', stage: 'turn_interrupted', detail: 'Turn interrupted.' }),
      event(4, { type: 'user_prompt', text: 'second prompt', image_count: 0 }),
      event(5, { type: 'assistant_chunk', text: 'second reply' }),
    ],
  );

  assert.deepEqual(
    messages.map((message) => [message.msgType, message.content]),
    [
      ['user', 'first prompt'],
      ['assistant', 'partial reply'],
      ['user', 'second prompt'],
      ['assistant', 'second reply'],
    ],
  );
});

test('keeps partial Claude text visible beside one incomplete-response error before the recovered turn', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();
  const incompleteReason = 'Claude response ended before a final result. Partial output was preserved; send the next prompt to retry.';

  const messages = buildMessagesFromEvents(
    [],
    [],
    [
      event(1, { type: 'user_prompt', text: 'first prompt', image_count: 0 }),
      event(2, { type: 'assistant_chunk', text: 'partial reply' }),
      event(3, { type: 'session_completed', reason: incompleteReason }),
      event(4, { type: 'user_prompt', text: 'second prompt', image_count: 0 }),
      event(5, { type: 'assistant_chunk', text: 'recovered reply' }),
      event(6, { type: 'lifecycle', stage: 'turn_completed', detail: 'done' }),
    ],
  );

  assert.deepEqual(
    messages.map((message) => [message.msgType, message.content]),
    [
      ['user', 'first prompt'],
      ['assistant', 'partial reply'],
      ['assistant', incompleteReason],
      ['user', 'second prompt'],
      ['assistant', 'recovered reply'],
    ],
  );
});

test('renders persisted native user prompts as turn boundaries without lifecycle markers', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();

  const messages = buildMessagesFromEvents(
    [],
    [],
    [
      event(1, { type: 'user_prompt', text: 'first prompt', image_count: 0 }),
      event(2, { type: 'assistant_chunk', text: 'first reply' }),
      event(3, { type: 'user_prompt', text: 'second prompt', image_count: 0 }),
      event(4, { type: 'assistant_chunk', text: 'second reply' }),
    ],
  );

  assert.deepEqual(
    messages.map((message) => [message.msgType, message.content]),
    [
      ['user', 'first prompt'],
      ['assistant', 'first reply'],
      ['user', 'second prompt'],
      ['assistant', 'second reply'],
    ],
  );
});

test('anchors optimistic interactive replies before later assistant events', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();

  const messages = buildMessagesFromEvents(
    [],
    [
      {
        id: 'ask-reply',
        text: '改 Moonshot 用品牌色 + 去掉 needsContrastBg',
        afterEventSeq: 3,
      },
    ],
    [
      event(1, { type: 'assistant_chunk', text: 'Before asking. ' }),
      event(2, { type: 'lifecycle', stage: 'turn_completed', detail: '' }),
      event(3, { type: 'tool_use_started', tool_use_id: 'tool-1', raw_name: 'AskUserQuestion', input_summary: 'question', needs_response: true, category: { category: 'user_input', kind: 'question', raw_name: 'AskUserQuestion' } }),
      event(4, { type: 'system_message', message: 'Now continuing after the answer.' }),
      event(5, { type: 'assistant_chunk', text: 'Done.' }),
    ],
  );

  assert.deepEqual(
    messages.map((message) => [message.msgType, message.content]),
    [
      ['assistant', 'Before asking. '],
      ['user', '改 Moonshot 用品牌色 + 去掉 needsContrastBg'],
      ['assistant', [
        {
          type: 'thinking',
          thinking: 'Now continuing after the answer.',
          _startedAt: Date.parse('2026-05-01T00:00:04.000Z'),
          _completedAt: Date.parse('2026-05-01T00:00:04.000Z'),
        },
        { type: 'text', text: 'Done.' },
      ]],
    ],
  );
});

test('filters optimistic native prompts already confirmed by the event log', async () => {
  const { filterConfirmedLocalUserPrompts } = await importWorkspaceEventTranscript();

  const pending = filterConfirmedLocalUserPrompts(
    [
      { id: 'first', text: 'repeat me' },
      { id: 'second', text: 'repeat me' },
      { id: 'third', text: 'still local' },
    ],
    [
      event(1, { type: 'user_prompt', text: 'repeat me', image_count: 0 }),
    ],
  );

  assert.deepEqual(
    pending.map((prompt) => prompt.id),
    ['second', 'third'],
  );
});

test('matches persisted prompts by client message id before falling back to repeated text', async () => {
  const { filterConfirmedLocalUserPrompts } = await importWorkspaceEventTranscript();
  const prompts = [
    { id: 'client-first', text: 'same follow up', afterEventSeq: 1 },
    { id: 'client-second', text: 'same follow up', afterEventSeq: 1 },
  ];

  const pending = filterConfirmedLocalUserPrompts(
    prompts,
    [
      event(2, {
        type: 'user_prompt',
        text: 'same follow up',
        image_count: 0,
        client_message_id: 'client-second',
      }),
    ],
  );

  assert.deepEqual(
    pending.map((prompt) => prompt.id),
    ['client-first'],
  );
});

test('exact client message identity beats a newer optimistic sequence fence', async () => {
  const { filterConfirmedLocalUserPrompts } = await importWorkspaceEventTranscript();
  const pending = filterConfirmedLocalUserPrompts(
    [{ id: 'stable-client-id', text: 'queued text', afterEventSeq: 20 }],
    [event(10, {
      type: 'user_prompt',
      text: 'queued text',
      image_count: 0,
      client_message_id: 'stable-client-id',
    })],
  );

  assert.deepEqual(pending, []);
});

test('preserves optimistic prompt identity while unrelated replay events stream', async () => {
  const { filterConfirmedLocalUserPrompts } = await importWorkspaceEventTranscript();
  const prompts = [
    { id: 'client-pending', text: 'not confirmed yet', afterEventSeq: 10 },
  ];

  const pending = filterConfirmedLocalUserPrompts(
    prompts,
    [
      event(2, { type: 'user_prompt', text: 'older prompt', image_count: 0 }),
      event(11, { type: 'assistant_chunk', text: 'still streaming' }),
    ],
  );

  assert.equal(pending, prompts);
});

test('keeps optimistic prompts when matching persisted events predate their anchor', async () => {
  const { filterConfirmedLocalUserPrompts } = await importWorkspaceEventTranscript();

  const pending = filterConfirmedLocalUserPrompts(
    [
      { id: 'new-repeat', text: '继续', afterEventSeq: 10 },
    ],
    [
      event(2, { type: 'user_prompt', text: '继续', image_count: 0 }),
    ],
  );

  assert.deepEqual(
    pending.map((prompt) => prompt.id),
    ['new-repeat'],
  );
});

test('does not consume anchored optimistic prompts with older persisted user events', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();

  const messages = buildMessagesFromEvents(
    [],
    [
      { id: 'new-repeat', text: '继续', afterEventSeq: 10 },
    ],
    [
      event(2, { type: 'user_prompt', text: '继续', image_count: 0 }),
      event(3, { type: 'assistant_chunk', text: 'old answer' }),
      event(4, { type: 'lifecycle', stage: 'turn_completed', detail: '' }),
    ],
  );

  assert.deepEqual(
    messages.map((message) => message.uuid),
    ['user-prompt-2', 'assistant-turn-3', 'new-repeat'],
  );
});

test('keeps optimistic prompts when only whitespace-stripped identity matches', async () => {
  const { filterConfirmedLocalUserPrompts } = await importWorkspaceEventTranscript();

  const pending = filterConfirmedLocalUserPrompts(
    [
      { id: 'space-sensitive', text: 'ab' },
    ],
    [
      event(1, { type: 'user_prompt', text: 'a b', image_count: 0 }),
    ],
  );

  assert.deepEqual(
    pending.map((prompt) => prompt.id),
    ['space-sensitive'],
  );
});

test('keeps optimistic continuation prompts after persisted transcript events', async () => {
  const {
    buildBaseMessages,
    buildMessagesFromEvents,
    splitLocalUserPromptsForReplay,
  } = await importWorkspaceEventTranscript();
  const split = splitLocalUserPromptsForReplay([
    { id: 'new-message', text: 'second prompt' },
  ]);

  const messages = buildMessagesFromEvents(
    buildBaseMessages([], split.initialPrompt),
    split.remainingPrompts,
    [
      event(1, { type: 'user_prompt', text: 'first prompt', image_count: 0 }),
      event(2, { type: 'assistant_chunk', text: 'first reply' }),
    ],
  );

  assert.deepEqual(
    messages.map((message) => [message.msgType, message.content]),
    [
      ['user', 'first prompt'],
      ['assistant', 'first reply'],
      ['user', 'second prompt'],
    ],
  );
});

test('keeps the unconfirmed initial prompt before legacy event streams', async () => {
  const {
    buildBaseMessages,
    buildMessagesFromEvents,
    splitLocalUserPromptsForReplay,
  } = await importWorkspaceEventTranscript();
  const split = splitLocalUserPromptsForReplay([
    { id: 'initial-user', text: 'initial prompt' },
  ]);

  const messages = buildMessagesFromEvents(
    buildBaseMessages([], split.initialPrompt),
    split.remainingPrompts,
    [
      event(1, { type: 'assistant_chunk', text: 'legacy reply without prompt event' }),
    ],
  );

  assert.deepEqual(
    messages.map((message) => [message.msgType, message.content]),
    [
      ['user', 'initial prompt'],
      ['assistant', 'legacy reply without prompt event'],
    ],
  );
});

test('trims hydrated history before the first persisted native prompt', async () => {
  const { trimSeedMessagesBeforeFirstUserPrompt } = await importWorkspaceEventTranscript();
  const seedMessages = [
    { msgType: 'user', uuid: 'old-user', content: 'old prompt', segmentIndex: 0, isCompactBoundary: false },
    { msgType: 'assistant', uuid: 'old-assistant', content: 'old reply', segmentIndex: 0, isCompactBoundary: false },
    { msgType: 'user', uuid: 'live-user', content: 'resume prompt', segmentIndex: 0, isCompactBoundary: false },
    { msgType: 'assistant', uuid: 'live-assistant', content: 'resume reply', segmentIndex: 0, isCompactBoundary: false },
  ];

  const trimmed = trimSeedMessagesBeforeFirstUserPrompt(
    seedMessages,
    [
      event(1, { type: 'user_prompt', text: 'resume prompt', image_count: 0 }),
      event(2, { type: 'assistant_chunk', text: 'resume reply' }),
    ],
  );

  assert.deepEqual(
    trimmed.map((message) => message.uuid),
    ['old-user', 'old-assistant'],
  );
});

test('trims hydrated history when the provider prompt wraps the visible prompt', async () => {
  const { trimSeedMessagesBeforeFirstUserPrompt } = await importWorkspaceEventTranscript();
  const seedMessages = [
    { msgType: 'user', uuid: 'old-user', content: 'old prompt', segmentIndex: 0, isCompactBoundary: false },
    {
      msgType: 'user',
      uuid: 'wrapped-live-user',
      content: [
        {
          type: 'text',
          text: [
            'Stay in planning mode for this reply.',
            '',
            'resume prompt from composer',
          ].join('\n'),
        },
      ],
      segmentIndex: 0,
      isCompactBoundary: false,
    },
  ];

  const trimmed = trimSeedMessagesBeforeFirstUserPrompt(
    seedMessages,
    [
      event(1, { type: 'user_prompt', text: 'resume prompt from composer', image_count: 0 }),
    ],
  );

  assert.deepEqual(
    trimmed.map((message) => message.uuid),
    ['old-user'],
  );
});

test('trims hydrated skill prompt history when the native prompt has image attachments', async () => {
  const { trimSeedMessagesBeforeFirstUserPrompt } = await importWorkspaceEventTranscript();
  const seedMessages = [
    { msgType: 'user', uuid: 'old-user', content: 'old prompt', segmentIndex: 0, isCompactBoundary: false },
    {
      msgType: 'user',
      uuid: 'skill-image-user',
      content: [
        {
          type: 'text',
          text: [
            '<selected_skills>',
            '<skill name="lightweight-dev-mode" path="/Users/wzt/.claude/skills/lightweight-dev-mode/SKILL.md">',
            '<description>快速响应用户的软件开发需求</description>',
            '</skill>',
            '</selected_skills>',
            '',
            '<user_request>',
            '/lightweight-dev-mode transcript 展示的图片应该支持点击查看大图',
          ].join('\n'),
        },
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: 'image/png',
            data: 'iVBORw0KGgo=',
          },
        },
        { type: 'text', text: '</user_request>' },
      ],
      segmentIndex: 0,
      isCompactBoundary: false,
    },
  ];

  const trimmed = trimSeedMessagesBeforeFirstUserPrompt(
    seedMessages,
    [
      event(1, {
        type: 'user_prompt',
        text: '/lightweight-dev-mode transcript 展示的图片应该支持点击查看大图[Image #1]\n\nImages attached: 1',
        image_count: 1,
        images: [{
          mediaType: 'image/png',
          storagePath: 'prompt-image.png',
          placeholder: '[Image #1]',
        }],
      }),
    ],
  );

  assert.deepEqual(
    trimmed.map((message) => message.uuid),
    ['old-user'],
  );
});

test('trims hydrated multimodal skill prompts across CJK image boundaries without preserving artificial whitespace', async () => {
  const { trimSeedMessagesBeforeFirstUserPrompt } = await importWorkspaceEventTranscript();
  const promptTime = Date.parse('2026-05-01T00:00:01.000Z');
  const seedMessages = [
    { msgType: 'user', uuid: 'old-user', content: 'old prompt', timestamp: promptTime - 60_000, segmentIndex: 0, isCompactBoundary: false },
    {
      msgType: 'user',
      uuid: 'cjk-image-user',
      timestamp: promptTime,
      content: [
        {
          type: 'text',
          text: [
            '<selected_skills>',
            '<skill name="lightweight-dev-mode" path="/Users/wzt/.claude/skills/lightweight-dev-mode/SKILL.md">',
            '<description>快速响应用户的软件开发需求</description>',
            '</skill>',
            '</selected_skills>',
            '',
            '<user_request>',
            '/lightweight-dev-mode 我想给我们这个审查的面板',
          ].join('\n'),
        },
        {
          type: 'image',
          placeholder: '[Image #1]',
          source: {
            type: 'base64',
            media_type: 'image/png',
            data: 'iVBORw0KGgo=',
          },
        },
        { type: 'text', text: '新增todo模块</user_request>' },
      ],
      segmentIndex: 0,
      isCompactBoundary: false,
    },
  ];

  const trimmed = trimSeedMessagesBeforeFirstUserPrompt(
    seedMessages,
    [
      eventAt(1, {
        type: 'user_prompt',
        text: '/lightweight-dev-mode 我想给我们这个审查的面板[Image #1]新增todo模块\n\nImages attached: 1',
        image_count: 1,
        images: [{
          mediaType: 'image/png',
          storagePath: 'prompt-image.png',
          placeholder: '[Image #1]',
        }],
      }, '2026-05-01T00:00:01.000Z'),
    ],
  );

  assert.deepEqual(
    trimmed.map((message) => message.uuid),
    ['old-user'],
  );
});

test('trims hydrated history at the latest timestamp-compatible prompt match instead of the first substring hit', async () => {
  const { trimSeedMessagesBeforeFirstUserPrompt } = await importWorkspaceEventTranscript();
  const seedMessages = [
    { msgType: 'user', uuid: 'old-user', content: 'old prompt', timestamp: Date.parse('2026-05-01T00:00:00.000Z'), segmentIndex: 0, isCompactBoundary: false },
    { msgType: 'assistant', uuid: 'old-assistant', content: 'old reply', timestamp: Date.parse('2026-05-01T00:00:01.000Z'), segmentIndex: 0, isCompactBoundary: false },
    {
      msgType: 'user',
      uuid: 'old-substring-user',
      content: '请继续处理这个审查面板 todo 模块的设计方案',
      timestamp: Date.parse('2026-05-01T00:01:00.000Z'),
      segmentIndex: 0,
      isCompactBoundary: false,
    },
    { msgType: 'assistant', uuid: 'old-substring-assistant', content: 'old related reply', timestamp: Date.parse('2026-05-01T00:01:02.000Z'), segmentIndex: 0, isCompactBoundary: false },
    {
      msgType: 'user',
      uuid: 'live-user',
      content: '继续处理这个审查面板 todo 模块',
      timestamp: Date.parse('2026-05-01T00:20:00.000Z'),
      segmentIndex: 0,
      isCompactBoundary: false,
    },
    { msgType: 'assistant', uuid: 'live-assistant', content: 'provider live reply', timestamp: Date.parse('2026-05-01T00:20:02.000Z'), segmentIndex: 0, isCompactBoundary: false },
  ];

  const trimmed = trimSeedMessagesBeforeFirstUserPrompt(
    seedMessages,
    [
      eventAt(1, {
        type: 'user_prompt',
        text: '继续处理这个审查面板 todo 模块',
        image_count: 0,
      }, '2026-05-01T00:20:00.000Z'),
    ],
  );

  assert.deepEqual(
    trimmed.map((message) => message.uuid),
    ['old-user', 'old-assistant', 'old-substring-user', 'old-substring-assistant'],
  );
});

test('selects provider seed by persisted boundary count before text matching', async () => {
  const { selectSeedMessagesForNativeReplay } = await importWorkspaceEventTranscript();
  const seedMessages = [
    { msgType: 'user', uuid: 'seed-user-1', content: 'first history prompt', segmentIndex: 0, isCompactBoundary: false },
    { msgType: 'assistant', uuid: 'seed-assistant-1', content: 'first history reply', segmentIndex: 0, isCompactBoundary: false },
    { msgType: 'user', uuid: 'repeated-live-user', content: '继续处理这个审查面板 todo 模块', segmentIndex: 0, isCompactBoundary: false },
    { msgType: 'assistant', uuid: 'provider-live-reply', content: 'provider live reply', segmentIndex: 0, isCompactBoundary: false },
  ];

  const selected = selectSeedMessagesForNativeReplay(
    seedMessages,
    {
      gap_detected: false,
      oldest_available_seq: 1,
      newest_available_seq: 3,
      events: [
        event(1, { type: 'lifecycle', stage: 'runtime_boot', detail: 'Starting claude native runtime.' }),
        event(2, { type: 'user_prompt', text: 'different hook-rewritten prompt', image_count: 0 }),
        event(3, { type: 'assistant_chunk', text: 'native live reply' }),
      ],
    },
    2,
  );

  assert.deepEqual(
    selected.map((message) => message.uuid),
    ['seed-user-1', 'seed-assistant-1'],
  );
});

test('keeps the persisted seed boundary when replay metadata is temporarily unavailable', async () => {
  const { selectSeedMessagesForNativeReplay } = await importWorkspaceEventTranscript();
  const providerHistory = [
    { msgType: 'user', uuid: 'live-user', content: 'queued prompt', segmentIndex: 0, isCompactBoundary: false },
    { msgType: 'assistant', uuid: 'live-assistant', content: 'queued answer', segmentIndex: 0, isCompactBoundary: false },
  ];

  assert.deepEqual(
    selectSeedMessagesForNativeReplay(providerHistory, null, 0),
    [],
  );
  assert.deepEqual(
    selectSeedMessagesForNativeReplay(providerHistory, null, 1).map((message) => message.uuid),
    ['live-user'],
  );
});

test('selects no provider seed when native replay covers the runtime start', async () => {
  const { selectSeedMessagesForNativeReplay } = await importWorkspaceEventTranscript();
  const seedMessages = [
    { msgType: 'user', uuid: 'provider-user', content: '<selected_skills>wrapped</selected_skills>', segmentIndex: 0, isCompactBoundary: false },
    { msgType: 'assistant', uuid: 'provider-assistant', content: 'provider answer', segmentIndex: 0, isCompactBoundary: false },
  ];

  const selected = selectSeedMessagesForNativeReplay(
    seedMessages,
    {
      gap_detected: false,
      oldest_available_seq: 1,
      newest_available_seq: 4,
      events: [
        event(1, { type: 'lifecycle', stage: 'runtime_boot', detail: 'Starting claude native runtime.' }),
        event(2, { type: 'user_prompt', text: '/lightweight-dev-mode 真实 prompt', image_count: 0 }),
        event(3, { type: 'assistant_chunk', text: 'native replay answer' }),
        event(4, { type: 'lifecycle', stage: 'turn_completed', detail: '' }),
      ],
    },
    null,
  );

  assert.deepEqual(selected, []);
});

test('keeps provider seed when native replay has retained anchors but missing event ranges', async () => {
  const { selectSeedMessagesForNativeReplay } = await importWorkspaceEventTranscript();
  const seedMessages = [
    { msgType: 'user', uuid: 'provider-user', content: 'original prompt', segmentIndex: 0, isCompactBoundary: false },
    { msgType: 'assistant', uuid: 'provider-assistant', content: 'provider answer', segmentIndex: 0, isCompactBoundary: false },
  ];

  const selected = selectSeedMessagesForNativeReplay(
    seedMessages,
    {
      gap_detected: false,
      truncated: true,
      oldest_available_seq: 1,
      newest_available_seq: 10,
      events: [
        event(1, { type: 'lifecycle', stage: 'runtime_boot', detail: 'Starting claude native runtime.' }),
        event(2, { type: 'user_prompt', text: 'native prompt', image_count: 0 }),
        event(10, { type: 'assistant_chunk', text: 'tail answer' }),
      ],
    },
    null,
  );

  assert.deepEqual(
    selected.map((message) => message.uuid),
    ['provider-user', 'provider-assistant'],
  );
});

test('skips provider seed hydration when the native boundary proves replay ownership', async () => {
  const { shouldSkipProviderSeedHydration } = await importWorkspaceEventTranscript();
  const runtimeStartReplay = {
    gap_detected: false,
    oldest_available_seq: 1,
    newest_available_seq: 4,
    events: [
      event(1, { type: 'lifecycle', stage: 'runtime_boot', detail: 'Starting claude native runtime.' }),
      event(2, { type: 'user_prompt', text: '/lightweight-dev-mode 真实 prompt', image_count: 0 }),
      event(3, { type: 'assistant_chunk', text: 'native replay answer' }),
      event(4, { type: 'lifecycle', stage: 'turn_completed', detail: '' }),
    ],
  };

  assert.equal(shouldSkipProviderSeedHydration(runtimeStartReplay, 0), true);
  assert.equal(shouldSkipProviderSeedHydration(runtimeStartReplay, null), true);
  assert.equal(shouldSkipProviderSeedHydration(runtimeStartReplay, 2), false);
  assert.equal(shouldSkipProviderSeedHydration({ ...runtimeStartReplay, oldest_available_seq: 2 }, null), false);
  assert.equal(shouldSkipProviderSeedHydration({ ...runtimeStartReplay, truncated: true }, null), false);
  assert.equal(shouldSkipProviderSeedHydration(null, 0), true);
  assert.equal(shouldSkipProviderSeedHydration(null, 2), false);
});

test('joined historical text preserves IDs, thinking times, prompt order and real sequence gaps', async () => {
  const {
    buildMessagesFromEvents, replayBatchCoversAvailableSequenceRange, eventSequenceGapStarts,
  } = await importWorkspaceEventTranscript();
  const thought = (seq, message) => event(seq, { type: 'system_message', message });
  const chunk = (seq, text) => event(seq, { type: 'assistant_chunk', text });
  const span = (first, last) => ({
    ...last, delta_start_seq: first.seq, delta_started_at: first.occurred_at,
  });
  const raw = [
    thought(1, '想'), thought(2, '法'), thought(3, '。'), chunk(4, 'a'), chunk(5, 'b'),
    chunk(6, 'c'), chunk(7, 'd'), chunk(8, 'e'),
  ];
  const projected = [
    span(raw[0], thought(2, '想法')), raw[2], span(raw[3], chunk(5, 'ab')),
    span(raw[5], chunk(7, 'cd')), raw[7],
  ];
  const complete = events => replayBatchCoversAvailableSequenceRange({
    oldest_available_seq: 1, newest_available_seq: 8, events,
  });
  assert.equal(complete(projected), true);
  assert.deepEqual(eventSequenceGapStarts(projected), []);
  for (const prompts of [[], [{ id: 'send', text: 'next', afterEventSeq: 5 }]]) {
    assert.deepEqual(buildMessagesFromEvents([], prompts, projected), buildMessagesFromEvents([], prompts, raw));
  }
  const withoutThird = projected.filter(row => row.seq !== 3);
  assert.equal(complete(withoutThird), false);
  assert.deepEqual(buildMessagesFromEvents([], [], withoutThird),
    buildMessagesFromEvents([], [], raw.filter(row => row.seq !== 3)));
  assert.equal(complete([{ ...projected[0], delta_start_seq: 2 }, ...projected.slice(1)]), false);
  assert.equal(complete([{ ...projected[0], payload: { type: 'user_prompt', text: 'x' } }, ...projected.slice(1)]), false);
});

test('detects whether a replay batch continuously covers its available sequence range', async () => {
  const { replayBatchCoversAvailableSequenceRange } = await importWorkspaceEventTranscript();
  const completeReplay = {
    gap_detected: false,
    oldest_available_seq: 1,
    newest_available_seq: 3,
    events: [
      event(1, { type: 'lifecycle', stage: 'runtime_boot', detail: '' }),
      event(2, { type: 'user_prompt', text: 'prompt', image_count: 0 }),
      event(3, { type: 'assistant_chunk', text: 'answer' }),
    ],
  };

  assert.equal(replayBatchCoversAvailableSequenceRange(completeReplay), true);
  assert.equal(replayBatchCoversAvailableSequenceRange({
    ...completeReplay,
    events: [completeReplay.events[0], completeReplay.events[2]],
  }), false);
  assert.equal(replayBatchCoversAvailableSequenceRange({
    ...completeReplay,
    truncated: true,
  }), false);
  assert.equal(replayBatchCoversAvailableSequenceRange({
    source_available: false,
    gap_detected: false,
    truncated: false,
    oldest_available_seq: null,
    newest_available_seq: null,
    events: [],
  }), false);
});

test('live transcript trims duplicated hydrated skill prompt before replaying native events', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();
  const seedMessages = [
    {
      msgType: 'user',
      uuid: 'skill-image-user',
      content: [
        {
          type: 'text',
          text: [
            '<selected_skills>',
            '<skill name="lightweight-dev-mode" path="/Users/wzt/.claude/skills/lightweight-dev-mode/SKILL.md">',
            '<description>快速响应用户的软件开发需求</description>',
            '</skill>',
            '</selected_skills>',
            '',
            '<user_request>',
            '/lightweight-dev-mode transcript 展示的图片应该支持点击查看大图',
          ].join('\n'),
        },
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: 'image/png',
            data: 'iVBORw0KGgo=',
          },
        },
        { type: 'text', text: '</user_request>' },
      ],
      segmentIndex: 0,
      isCompactBoundary: false,
    },
    {
      msgType: 'assistant',
      uuid: 'hydrated-assistant',
      content: 'provider history answer',
      segmentIndex: 0,
      isCompactBoundary: false,
    },
  ];

  const messages = buildMessagesFromEvents(
    seedMessages,
    [],
    [
      event(1, {
        type: 'user_prompt',
        text: '/lightweight-dev-mode transcript 展示的图片应该支持点击查看大图[Image #1]\n\nImages attached: 1',
        image_count: 1,
        images: [{
          mediaType: 'image/png',
          storagePath: 'prompt-image.png',
          placeholder: '[Image #1]',
        }],
      }),
      event(2, { type: 'assistant_chunk', text: 'native replay answer' }),
      event(3, { type: 'lifecycle', stage: 'turn_completed', detail: '' }),
    ],
  );

  assert.deepEqual(
    messages.map((message) => message.uuid),
    ['user-prompt-1', 'assistant-turn-2'],
  );
  assert.equal(messages[0].content[0].text, '/lightweight-dev-mode transcript 展示的图片应该支持点击查看大图');
  assert.equal(messages[0].content[1].type, 'image');
  assert.match(JSON.stringify(messages[1].content), /native replay answer/);
});

test('local optimistic prompts are confirmed with the same identity normalization as persisted user prompts', async () => {
  const { filterConfirmedLocalUserPrompts } = await importWorkspaceEventTranscript();

  const pending = filterConfirmedLocalUserPrompts(
    [
      {
        id: 'local-cjk-image',
        text: '/lightweight-dev-mode 我想给我们这个审查的面板[Image #1]新增todo模块',
        images: [{ mediaType: 'image/png', storagePath: 'prompt-image.png', placeholder: '[Image #1]' }],
      },
      { id: 'still-pending', text: 'another prompt' },
    ],
    [
      event(1, {
        type: 'user_prompt',
        text: '/lightweight-dev-mode 我想给我们这个审查的面板新增todo模块\n\nImages attached: 1',
        image_count: 1,
        images: [{ mediaType: 'image/png', storagePath: 'prompt-image.png', placeholder: '[Image #1]' }],
      }),
    ],
  );

  assert.deepEqual(
    pending.map((prompt) => prompt.id),
    ['still-pending'],
  );
});

test('stabilizes unchanged message references but updates visible tool metadata changes', async () => {
  const {
    buildMessagesFromEvents,
    stabilizeMessageRefs,
  } = await importWorkspaceEventTranscript();

  const base = [
    { msgType: 'user', uuid: 'user-1', content: 'run', segmentIndex: 0, isCompactBoundary: false },
  ];
  const first = buildMessagesFromEvents(base, [], [
    event(1, { type: 'lifecycle', stage: 'turn_started', detail: '' }),
    event(2, { type: 'tool_use_started', tool_use_id: 'tool-1', raw_name: 'Bash', input_summary: 'pnpm test', needs_response: false, category: { category: 'execution', raw_name: 'Bash' } }),
    event(3, { type: 'tool_use_completed', tool_use_id: 'tool-1', raw_name: 'Bash', result_summary: 'ok', success: true }),
  ]);
  const same = buildMessagesFromEvents(base, [], [
    event(1, { type: 'lifecycle', stage: 'turn_started', detail: '' }),
    event(2, { type: 'tool_use_started', tool_use_id: 'tool-1', raw_name: 'Bash', input_summary: 'pnpm test', needs_response: false, category: { category: 'execution', raw_name: 'Bash' } }),
    event(3, { type: 'tool_use_completed', tool_use_id: 'tool-1', raw_name: 'Bash', result_summary: 'ok', success: true }),
  ]);
  const stabilized = stabilizeMessageRefs(same, first);
  assert.equal(stabilized[1], first[1]);

  const changedInput = buildMessagesFromEvents(base, [], [
    event(1, { type: 'lifecycle', stage: 'turn_started', detail: '' }),
    event(2, { type: 'tool_use_started', tool_use_id: 'tool-1', raw_name: 'Bash', input_summary: 'pnpm build', needs_response: false, category: { category: 'execution', raw_name: 'Bash' } }),
    event(3, { type: 'tool_use_completed', tool_use_id: 'tool-1', raw_name: 'Bash', result_summary: 'ok', success: true }),
  ]);
  const changedStabilized = stabilizeMessageRefs(changedInput, first);
  assert.notEqual(changedStabilized[1], first[1]);

  const changedTiming = buildMessagesFromEvents(base, [], [
    event(1, { type: 'lifecycle', stage: 'turn_started', detail: '' }),
    event(4, { type: 'tool_use_started', tool_use_id: 'tool-1', raw_name: 'Bash', input_summary: 'pnpm test', needs_response: false, category: { category: 'execution', raw_name: 'Bash' } }),
    event(5, { type: 'tool_use_completed', tool_use_id: 'tool-1', raw_name: 'Bash', result_summary: 'ok', success: true }),
  ]);
  const timingStabilized = stabilizeMessageRefs(changedTiming, first);
  assert.notEqual(timingStabilized[1], first[1]);
});

test('turn_completed assistant_message_uuid replaces the synthetic turn uuid', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();
  const messages = buildMessagesFromEvents([], [], [
    event(1, { type: 'lifecycle', stage: 'turn_started', detail: '' }),
    event(2, { type: 'assistant_chunk', text: 'First reply part.' }),
    event(3, { type: 'assistant_chunk', text: ' Second reply part.' }),
    event(4, { type: 'lifecycle', stage: 'turn_completed', detail: '', assistant_message_uuid: 'provider-assistant-uuid-1' }),
  ]);

  const assistant = messages.find((message) => message.msgType === 'assistant');
  assert.ok(assistant, 'assistant turn should be flushed');
  assert.equal(assistant?.uuid, 'provider-assistant-uuid-1');
  assert.notEqual(assistant?.uuid, 'assistant-turn-2');
});

test('turn_completed without assistant_message_uuid keeps the synthetic uuid', async () => {
  const { buildMessagesFromEvents } = await importWorkspaceEventTranscript();
  const messages = buildMessagesFromEvents([], [], [
    event(1, { type: 'lifecycle', stage: 'turn_started', detail: '' }),
    event(2, { type: 'assistant_chunk', text: 'Legacy reply.' }),
    event(3, { type: 'lifecycle', stage: 'turn_completed', detail: '' }),
  ]);

  const assistant = messages.find((message) => message.msgType === 'assistant');
  assert.ok(assistant);
  assert.match(String(assistant?.uuid), /^assistant-turn-/);
});

test('live turn progress follows only the active operation and clears at its terminal', async () => {
  const { deriveTranscriptReset, deriveTranscriptAppend } = await importWorkspaceEventTranscript();
  const operation = (id, stage) => ({ type: 'input_operation', operation_id: id,
    client_message_ids: [id], provider: 'claude', stage, detail: '' });
  const progressEvent = (seq, id, tokens, generation) => event(seq, { type: 'turn_progress', provider: 'claude',
    operation_id: id, output_tokens: tokens, ...(generation ? { generation_ms: generation } : {}) });
  let state = deriveTranscriptReset([], [], [event(1, operation('a', 'started')), progressEvent(2, 'a', 12)]);
  assert.deepEqual(state.liveProgress, { operationId: 'a', outputTokens: 12 });
  state = deriveTranscriptAppend(state, [progressEvent(3, 'stale', 999, 10), progressEvent(4, 'a', 40, 800)]);
  assert.deepEqual(state.liveProgress, { operationId: 'a', outputTokens: 40, generationMs: 800 });
  state = deriveTranscriptAppend(state, [event(5, operation('a', 'completed'))]);
  assert.equal(state.liveProgress, undefined);
  state = deriveTranscriptAppend(state, [progressEvent(6, 'a', 41)]);
  assert.equal(state.liveProgress, undefined, 'late progress never revives a finished turn');
  state = deriveTranscriptAppend(state, [event(7, operation('b', 'started')), progressEvent(8, 'b', -1)]);
  assert.equal(state.liveProgress, undefined, 'invalid counts are ignored');
});

test('mid-turn steer renders one prompt and keeps both assistant segments on the root operation', async () => {
  const { deriveTranscriptReset, deriveTranscriptAppend, finalizeTranscriptMessages,
    buildMessagesFromEvents } = await importWorkspaceEventTranscript();
  const operation = (stage) => ({ type: 'input_operation', operation_id: 'root-operation',
    client_message_ids: ['root-client', 'steer-client'], provider: 'claude', stage,
    command_id: 'root-command', detail: '' });
  const local = [{ id: 'steer-client', text: '请在本轮确认 STEER_ACK', afterEventSeq: 4,
    deferUntilPersisted: true, queuedBehindTurn: true, queuedDeliveryState: 'dispatching' }];
  const events = [
    event(1, { type: 'user_prompt', text: '继续读取文件', image_count: 0, client_message_id: 'root-client' }),
    event(2, operation('started')),
    event(3, { type: 'assistant_chunk', text: '读取中。' }),
    event(4, { type: 'tool_use_started', tool_use_id: 'root-tool', raw_name: 'Read', input_summary: 'file.txt',
      needs_response: false, category: { category: 'file_op', raw_name: 'Read' } }),
    event(5, { type: 'user_prompt', text: local[0].text, image_count: 0, client_message_id: 'steer-client' }),
    event(6, { type: 'lifecycle', stage: 'steer_admitted', command_id: 'steer-command', detail: 'root-command', query_generation: 1 }),
    event(7, { type: 'lifecycle', stage: 'steer_command_state', command_id: 'steer-command', detail: 'started', query_generation: 1 }),
    event(8, { type: 'tool_use_completed', tool_use_id: 'root-tool', raw_name: 'Read', result_summary: 'file read', success: true }),
    event(9, { type: 'assistant_chunk', text: '已收到引导：STEER_ACK。' }),
    event(10, { type: 'lifecycle', stage: 'steer_command_state', command_id: 'steer-command', detail: 'completed', query_generation: 1 }),
    event(11, { type: 'turn_progress', provider: 'claude', operation_id: 'root-operation', output_tokens: 9 }),
    event(12, operation('completed')),
    event(13, { type: 'turn_metrics', provider: 'claude', operation_id: 'root-operation', output_tokens: 9, elapsed_ms: 1000 }),
    event(14, { type: 'lifecycle', stage: 'turn_completed', command_id: 'root-command', detail: '',
      assistant_message_uuid: 'root-final-assistant', query_generation: 1 }),
  ];
  // The composer partition keeps queued optimistic rows out of transcript
  // input; the persisted user_prompt is their first transcript appearance.
  const beforeSteer = deriveTranscriptReset([], [], events.slice(0, 4));
  assert.equal(finalizeTranscriptMessages(beforeSteer).filter((message) => message.content === local[0].text).length, 0);
  const inFlight = deriveTranscriptAppend(beforeSteer, events.slice(4, 11));
  assert.equal(inFlight.activeOperationId, 'root-operation');
  assert.deepEqual(inFlight.liveProgress, { operationId: 'root-operation', outputTokens: 9 });
  const runningMessages = finalizeTranscriptMessages(inFlight);
  assert.equal(runningMessages.filter((message) => message.content === local[0].text).length, 1);
  const assistants = runningMessages.filter((message) => message.msgType === 'assistant');
  assert.equal(assistants.length, 2);
  assert.ok(assistants.every((message) => message.turnOperationId === 'root-operation'));
  assert.equal(assistants[0].content.find((block) => block.id === 'root-tool')._result, 'file read',
    'tool completion still attaches across the inserted user prompt');

  const completed = deriveTranscriptAppend(inFlight, events.slice(11));
  assert.equal(completed.activeOperationId, undefined);
  const messages = finalizeTranscriptMessages(completed);
  const finalAssistant = messages.at(-1);
  assert.equal(finalAssistant.uuid, 'root-final-assistant');
  assert.deepEqual(finalAssistant.turnMetrics, { outputTokens: 9, elapsedMs: 1000 });
  assert.equal(messages.filter((message) => message.content === local[0].text).length, 1);
  assert.deepEqual(buildMessagesFromEvents([], local, events), messages, 'history replay agrees with streaming append');
});

test('steer_failed renders an error while the original operation and processing state continue', async () => {
  const { deriveTranscriptReset, deriveTranscriptAppend, finalizeTranscriptMessages,
    shouldTreatNativeSessionAsProcessing } = await importWorkspaceEventTranscript();
  const detail = 'Claude steer steer-command was refused; the input was not replayed.';
  const events = [
    event(1, { type: 'input_operation', operation_id: 'root-operation', client_message_ids: ['root-client'],
      provider: 'claude', stage: 'started', command_id: 'root-command', detail: '' }),
    event(2, { type: 'lifecycle', stage: 'turn_started', command_id: 'root-command', detail: '' }),
    event(3, { type: 'assistant_chunk', text: '仍在处理原任务。' }),
    event(4, { type: 'lifecycle', stage: 'steer_failed', command_id: 'steer-command', query_generation: 1, detail }),
    event(5, { type: 'turn_progress', provider: 'claude', operation_id: 'root-operation', output_tokens: 12 }),
    event(6, { type: 'assistant_chunk', text: '原任务继续完成。' }),
    event(7, { type: 'lifecycle', stage: 'steer_failed', command_id: 'steer-command', query_generation: 1, detail }),
  ];
  const beforeFailure = deriveTranscriptReset([], [], events.slice(0, 3));
  const afterFailure = deriveTranscriptAppend(beforeFailure, events.slice(3));
  const messages = finalizeTranscriptMessages(afterFailure);
  assert.equal(messages.filter((message) => message.content === detail).length, 1, 'a repeated failure observation is displayed once');
  assert.equal(afterFailure.activeOperationId, 'root-operation');
  assert.deepEqual(afterFailure.liveProgress, { operationId: 'root-operation', outputTokens: 12 });
  const continuation = messages.find((message) => message.content === '原任务继续完成。'
    || (Array.isArray(message.content)
      && message.content.some((block) => block.type === 'text' && block.text === '原任务继续完成。')));
  assert.equal(continuation?.turnOperationId, 'root-operation');
  assert.equal(shouldTreatNativeSessionAsProcessing('processing', events,
    Date.parse('2026-05-01T00:00:08.000Z')), true, 'a failed attached input is not a root terminal');
});

test('agy turn_progress and turn_metrics preserve ttftMs across streaming append, replay, and ref stabilization', async () => {
  const { deriveTranscriptReset, deriveTranscriptAppend, finalizeTranscriptMessages,
    stabilizeMessageRefs } = await importWorkspaceEventTranscript();
  const events = [
    event(1, { type: 'input_operation', operation_id: 'agy-op', client_message_ids: ['u1'],
      provider: 'agy', stage: 'started', detail: '' }),
    event(2, { type: 'turn_progress', provider: 'agy', operation_id: 'agy-op',
      output_tokens: 18, generation_ms: 600, ttft_ms: 1450 }),
    event(3, { type: 'assistant_chunk', text: 'Agy response' }),
    event(4, { type: 'input_operation', operation_id: 'agy-op', client_message_ids: ['u1'],
      provider: 'agy', stage: 'completed', detail: '' }),
    event(5, { type: 'turn_metrics', provider: 'agy', operation_id: 'agy-op',
      output_tokens: 450, elapsed_ms: 6500, generation_ms: 2500, ttft_ms: 1450 }),
  ];

  const live = deriveTranscriptReset([], [], events.slice(0, 3));
  assert.deepEqual(live.liveProgress, {
    operationId: 'agy-op', outputTokens: 18, generationMs: 600, ttftMs: 1450,
  });
  const beforeMetrics = finalizeTranscriptMessages(live);

  const done = deriveTranscriptAppend(live, events.slice(3));
  assert.equal(done.liveProgress, undefined);
  const afterMetrics = finalizeTranscriptMessages(done);
  assert.deepEqual(afterMetrics[0].turnMetrics, {
    outputTokens: 450, elapsedMs: 6500, generationMs: 2500, ttftMs: 1450,
  });
  assert.notEqual(stabilizeMessageRefs(afterMetrics, beforeMetrics)[0], beforeMetrics[0]);
  assert.deepEqual(finalizeTranscriptMessages(deriveTranscriptReset([], [], events)), afterMetrics);
});

test('dense text replay matches individual live deltas across timestamps, gaps and local prompts', async () => {
  const { deriveTranscriptReset, deriveTranscriptAppend, finalizeTranscriptMessages } =
    await importWorkspaceEventTranscript();
  const thought = (message) => ({ type: 'system_message', message });
  const answer = (text) => ({ type: 'assistant_chunk', text });
  const events = [
    eventAt(1, thought('一'), ''), event(2, thought('二')), event(3, thought('三')),
    eventAt(4, thought('四'), 'bad'), event(5, thought('')),
    event(6, answer('a')), event(7, answer('b')), event(9, answer('c')),
    event(10, thought('新')), event(11, thought('思考')), event(12, answer('done')),
    eventAt(13, answer('!'), 'bad'),
  ];
  for (const prompts of [[], [{ id: 'local', text: '插入', afterEventSeq: 2 }]]) {
    const full = deriveTranscriptReset([], prompts, events);
    const incremental = events.reduce((state, row) => deriveTranscriptAppend(state, [row]),
      deriveTranscriptReset([], prompts, []));
    assert.deepEqual(finalizeTranscriptMessages(full), finalizeTranscriptMessages(incremental));
    assert.equal(full.consumedCount, events.length);
    assert.equal(full.consumedSeq, 13);
    assert.deepEqual(full.pendingTurn, incremental.pendingTurn);
  }
});
