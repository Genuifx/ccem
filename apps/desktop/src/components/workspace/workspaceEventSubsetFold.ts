import type { SessionEventRecord } from '@/lib/tauri-ipc';
import {
  isEventPartialFallback,
  isEventPrefixPruned,
  readReplayReplacementGeneration,
} from './transcriptIdentity';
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
  replacementGeneration: number;
  firstEvent: SessionEventRecord | null;
  lastConsumedEvent: SessionEventRecord | null;
}

export function foldEventSubset(
  previous: EventSubsetFold | null,
  events: SessionEventRecord[],
  isRelevant: (event: SessionEventRecord) => boolean,
): EventSubsetFold {
  if (previous && previous.lastEvents === events) {
    return previous;
  }
  const replacementGeneration = readReplayReplacementGeneration(events);
  const prefixPruned = isEventPrefixPruned(events);
  const consumedSeq = events[events.length - 1]?.seq ?? null;
  const firstEvent = events[0] ?? null;
  const lastEvent = events[events.length - 1] ?? null;

  if (previous && previous.replacementGeneration === replacementGeneration) {
    const selection = selectEventAppendRange(
      events,
      previous.consumedSeq,
      previous.consumedCount,
      previous.runtimeId,
    );
    const prefixHeadMatches = firstEvent === previous.firstEvent || prefixPruned;
    if (
      selection.mode === 'idle'
      && (events.length === 0
        || (prefixHeadMatches && lastEvent === previous.lastConsumedEvent))
    ) {
      return {
        ...previous,
        consumedCount: events.length,
        firstEvent,
        lastEvents: events,
      };
    }
    if (selection.mode === 'append') {
      const prefixLength = events.length - selection.appended.length;
      const prefixBoundaryValid = prefixLength === 0
        || (prefixHeadMatches
          && events[prefixLength - 1] === previous.lastConsumedEvent);
      if (prefixBoundaryValid) {
        const added = selection.appended.filter(isRelevant);
        return {
          runtimeId: previous.runtimeId ?? selection.appended[0]?.runtime_id ?? null,
          consumedSeq,
          consumedCount: prefixLength + selection.appended.length,
          relevant: added.length ? [...previous.relevant, ...added] : previous.relevant,
          lastEvents: events,
          replacementGeneration,
          firstEvent,
          lastConsumedEvent: lastEvent,
        };
      }
    }
  }

  const runtimeId = events[0]?.runtime_id ?? null;
  const filtered = events.filter(isRelevant);
  // Partial readable-tail fallback cannot reload pruned SQLite history; keep
  // already-folded relevant entries strictly below `firstEvent.seq` until an
  // authoritative replay replaces the full timeline.
  const retainedPreHead = isEventPartialFallback(events)
    && previous
    && runtimeId != null
    && previous.runtimeId === runtimeId
    && firstEvent != null
    ? previous.relevant.filter(
      (entry) => entry.runtime_id === runtimeId && entry.seq < firstEvent.seq,
    )
    : [];
  const relevant = retainedPreHead.length > 0
    ? [...retainedPreHead, ...filtered]
    : filtered;

  return {
    runtimeId,
    consumedSeq,
    consumedCount: events.length,
    relevant,
    lastEvents: events,
    replacementGeneration,
    firstEvent,
    lastConsumedEvent: lastEvent,
  };
}
