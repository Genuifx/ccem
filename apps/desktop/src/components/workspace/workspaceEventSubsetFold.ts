import type { SessionEventRecord } from '@/lib/tauri-ipc';
import { selectEventAppendRange } from './workspaceEventTranscript';

/**
 * Incrementally maintained subset of the events a derivation cares about.
 * Follows the same append/reset/idle contract as the usage and review folds:
 * appended events are filtered on arrival, a non-suffix change refilters the
 * whole list, and `relevant` keeps its identity when nothing relevant arrived
 * so downstream memos can skip recomputation during fast polling.
 */
export interface EventSubsetFold {
  runtimeId: string | null;
  consumedSeq: number | null;
  consumedCount: number;
  relevant: SessionEventRecord[];
  lastEvents: SessionEventRecord[] | null;
  consumedObjects: WeakSet<SessionEventRecord>;
}

function prefixObjectsMatch(
  events: SessionEventRecord[],
  prefixLength: number,
  consumedObjects: WeakSet<SessionEventRecord>,
): boolean {
  for (let index = 0; index < prefixLength; index += 1) {
    if (!consumedObjects.has(events[index]!)) {
      return false;
    }
  }
  return true;
}

export function foldEventSubset(
  previous: EventSubsetFold | null,
  events: SessionEventRecord[],
  isRelevant: (event: SessionEventRecord) => boolean,
): EventSubsetFold {
  if (previous && previous.lastEvents === events) {
    return previous;
  }
  const consumedSeq = events[events.length - 1]?.seq ?? null;
  if (previous) {
    const selection = selectEventAppendRange(
      events,
      previous.consumedSeq,
      previous.consumedCount,
      previous.runtimeId,
    );
    if (
      selection.mode === 'idle'
      && prefixObjectsMatch(events, events.length, previous.consumedObjects)
    ) {
      return {
        ...previous,
        lastEvents: events,
      };
    }
    if (selection.mode === 'append') {
      const prefixLength = events.length - selection.appended.length;
      if (prefixObjectsMatch(events, prefixLength, previous.consumedObjects)) {
        for (const appendedEvent of selection.appended) {
          previous.consumedObjects.add(appendedEvent);
        }
        const added = selection.appended.filter(isRelevant);
        return {
          runtimeId: previous.runtimeId ?? selection.appended[0]?.runtime_id ?? null,
          consumedSeq,
          consumedCount: previous.consumedCount + selection.appended.length,
          relevant: added.length ? [...previous.relevant, ...added] : previous.relevant,
          lastEvents: events,
          consumedObjects: previous.consumedObjects,
        };
      }
    }
  }
  const consumedObjects = new WeakSet<SessionEventRecord>();
  for (const event of events) {
    consumedObjects.add(event);
  }
  return {
    runtimeId: events[0]?.runtime_id ?? null,
    consumedSeq,
    consumedCount: events.length,
    relevant: events.filter(isRelevant),
    lastEvents: events,
    consumedObjects,
  };
}
