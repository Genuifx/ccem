import { describe, expect, it } from 'vitest';
import type { SessionEventRecord } from '@/lib/tauri-ipc';
import { buildMessagesFromEvents } from '@/components/workspace/workspaceEventTranscript';
import { extractAttentionState } from '@/components/workspace/workspaceNativeAttention';
import { applyPage, earlierRange, emptyWindow, initialAfterSeq, mergeEvents } from '../src/lib/events';
import { isTransportFailure } from '../src/lib/connection';
import { groupSessions } from '../src/screens/SessionListScreen';

const ev = (seq: number, payload: Record<string, unknown>): SessionEventRecord => ({
  seq,
  runtime_id: 'r1',
  occurred_at: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
  payload,
} as unknown as SessionEventRecord);

const page = (events: SessionEventRecord[], next_cursor: number | null, has_more = false) => ({
  events,
  next_cursor,
  has_more,
  gap_detected: false,
});

describe('event window', () => {
  it('merges pages and pushes without duplicates, in seq order', () => {
    let window = applyPage(emptyWindow(), page([ev(1, { type: 'x' }), ev(2, { type: 'x' })], 2));
    // A push that overlaps what we already have (reconnect resubscribe race).
    window = applyPage(window, page([ev(2, { type: 'x' }), ev(3, { type: 'x' })], 3));
    window = applyPage(window, page([ev(5, { type: 'x' }), ev(4, { type: 'x' })], 5));
    expect(window.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(window.cursor).toBe(5);
    expect(window.firstSeq).toBe(1);
  });

  it('never moves the cursor backwards', () => {
    const window = applyPage({ ...emptyWindow(), cursor: 10 }, page([], 3));
    expect(window.cursor).toBe(10);
  });

  it('keeps the same array when nothing new arrives (no re-render churn)', () => {
    const events = [ev(1, { type: 'x' })];
    expect(mergeEvents(events, [ev(1, { type: 'x' })])).toBe(events);
  });

  it('catches up after a disconnect from the stored cursor', () => {
    let window = applyPage(emptyWindow(), page([ev(1, { type: 'x' }), ev(2, { type: 'x' })], 2));
    const resumeFrom = window.cursor;
    // While offline the desktop produced 3..6; first page after reconnect has_more.
    window = applyPage(window, page([ev(3, { type: 'x' }), ev(4, { type: 'x' })], 4, true));
    window = applyPage(window, page([ev(5, { type: 'x' }), ev(6, { type: 'x' })], 6));
    expect(resumeFrom).toBe(2);
    expect(window.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('opens long sessions at the tail and pages earlier on demand', () => {
    expect(initialAfterSeq(null)).toBe(0);
    expect(initialAfterSeq(120)).toBe(0);
    expect(initialAfterSeq(1000)).toBe(700);
    expect(earlierRange(701)).toEqual({ afterSeq: 400, snapshotNewestSeq: 700 });
    expect(earlierRange(1)).toBeNull();
    expect(earlierRange(null)).toBeNull();
  });
});

describe('desktop reducer reuse', () => {
  it('builds the same messages and attention the desktop sees', () => {
    const events = [
      ev(1, { type: 'user_prompt', text: 'hi from phone', image_count: 0, origin: 'iPhone' }),
      ev(2, { type: 'assistant_chunk', text: 'hello' }),
      ev(3, { type: 'permission_required', request_id: 'req-1', tool_name: 'Bash', input_summary: 'ls' }),
    ];
    const messages = buildMessagesFromEvents([], [], events);
    const user = messages.find((m) => m.msgType === 'user');
    expect(user?.remoteOrigin).toBe('iPhone');
    expect(messages.some((m) => m.msgType === 'assistant')).toBe(true);
    const attention = extractAttentionState(events);
    expect(attention.permissions[0]?.requestId).toBe('req-1');
    const resolved = extractAttentionState([...events, ev(4, { type: 'permission_responded', request_id: 'req-1', approved: true, responder: 'x' })]);
    expect(resolved.permissions).toHaveLength(0);
  });
});

describe('connection helpers', () => {
  it('retries only transport failures, never JSON-RPC errors', () => {
    expect(isTransportFailure({ code: 'TIMEOUT' })).toBe(true);
    expect(isTransportFailure({ code: 'NOT_READY' })).toBe(true);
    expect(isTransportFailure({ code: 4404 })).toBe(true);
    expect(isTransportFailure({ code: -32000 })).toBe(false);
    expect(isTransportFailure({ code: -32601 })).toBe(false);
  });

  it('groups sessions into needs-you / running / recent', () => {
    const base = { provider: 'claude', projectDir: '/p', updatedAt: '', permMode: 'dev', envName: 'x' };
    const groups = groupSessions([
      { ...base, runtimeId: 'a', status: 'ready', isActive: true, attentionKind: 'permission' },
      { ...base, runtimeId: 'b', status: 'processing', isActive: true },
      { ...base, runtimeId: 'c', status: 'ready', isActive: true },
      { ...base, runtimeId: 'd', status: 'stopped', isActive: false },
    ]);
    expect(groups.attention.map((s) => s.runtimeId)).toEqual(['a']);
    expect(groups.running.map((s) => s.runtimeId)).toEqual(['b']);
    expect(groups.recent.map((s) => s.runtimeId)).toEqual(['c', 'd']);
  });
});
