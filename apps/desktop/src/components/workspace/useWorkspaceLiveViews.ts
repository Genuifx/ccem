import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { WorkspaceLiveSessionEntry } from './workspaceLiveSessions';

// Keep the current conversation and two recent switches instant. Open split
// panes and views carrying local work have independent lifetimes.
const RECENT_VIEW_LIMIT = 3;

export function useWorkspaceLiveViews(
  entries: WorkspaceLiveSessionEntry[],
  activeId: string | null,
  splitIds: string[],
  readPendingQueues: () => Set<string>,
) {
  const [pinned, setPinned] = useState(readPendingQueues);
  const previous = useRef<string[]>([]);
  const recent = useMemo(() => {
    const ids = new Set(entries.map((entry) => entry.session.runtime_id));
    const next = previous.current.filter((id) => id !== activeId && ids.has(id));
    if (activeId && ids.has(activeId)) next.unshift(activeId);
    return next.slice(0, RECENT_VIEW_LIMIT);
  }, [entries, activeId]);
  // Only remember committed selections. A new selection mounts in the same
  // render, even when React abandons an earlier navigation.
  useLayoutEffect(() => { previous.current = recent; }, [recent]);

  const retainView = useCallback((id: string, retain: boolean) => {
    setPinned((current) => {
      if (current.has(id) === retain) return current;
      const next = new Set(current);
      if (retain) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const views = useMemo(() => {
    const mounted = new Set([...recent, ...splitIds, ...pinned]);
    return entries.filter(({ session }) => mounted.has(session.runtime_id));
  }, [entries, recent, splitIds, pinned]);
  return { views, retainView };
}
