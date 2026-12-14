// Pure helpers for cursor-based event windows. A page and a pushed
// `ccem.events` notification are merged the same way: dedupe by seq,
// keep order, and advance the cursor to the page's next_cursor.
import type { NativeEventReplayPage, SessionEventRecord } from '@/lib/tauri-ipc';

export interface EventWindow {
  events: SessionEventRecord[];
  /** Raw cursor: everything with seq <= cursor has been requested. */
  cursor: number;
  /** Lowest seq loaded so far (for "load earlier"). */
  firstSeq: number | null;
  gapDetected: boolean;
}

export const emptyWindow = (): EventWindow => ({ events: [], cursor: 0, firstSeq: null, gapDetected: false });

export const mergeEvents = (current: SessionEventRecord[], incoming: SessionEventRecord[]) => {
  if (!incoming.length) return current;
  const bySeq = new Map<number, SessionEventRecord>();
  for (const event of current) bySeq.set(event.seq, event);
  let changed = false;
  for (const event of incoming) {
    if (!bySeq.has(event.seq)) changed = true;
    bySeq.set(event.seq, event);
  }
  if (!changed) return current;
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
};

export const applyPage = (window: EventWindow, page: Pick<NativeEventReplayPage, 'events' | 'next_cursor' | 'gap_detected'>): EventWindow => {
  const events = mergeEvents(window.events, page.events);
  const lastSeq = page.events.at(-1)?.seq ?? window.cursor;
  const cursor = Math.max(window.cursor, page.next_cursor ?? lastSeq);
  const firstSeq = events.length ? events[0]!.seq : window.firstSeq;
  return { events, cursor, firstSeq, gapDetected: window.gapDetected || page.gap_detected };
};

/** Where to start the first fetch so a long session opens at its tail. */
export const initialAfterSeq = (lastEventSeq: number | null | undefined, tail = 300) =>
  Math.max(0, (lastEventSeq ?? 0) - tail);

/** Window for "load earlier": the `span` seqs before the first loaded one. */
export const earlierRange = (firstSeq: number | null, span = 300) => {
  if (!firstSeq || firstSeq <= 1) return null;
  const afterSeq = Math.max(0, firstSeq - 1 - span);
  return { afterSeq, snapshotNewestSeq: firstSeq - 1 };
};
