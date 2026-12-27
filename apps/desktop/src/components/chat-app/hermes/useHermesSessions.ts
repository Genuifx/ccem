import { useCallback, useEffect, useRef, useState } from 'react';
import { getHermesSessions, type HermesBotSession } from '@/lib/hermes-ipc';

const REFRESH_MS = 5000;

/** Null until the first successful read, so "no sessions" is never shown by mistake. */
export function useHermesSessions(enabled: boolean): { sessions: HermesBotSession[] | null; refresh: () => void } {
  const [sessions, setSessions] = useState<HermesBotSession[] | null>(null);
  const pending = useRef(false);
  const mounted = useRef(false);

  const refresh = useCallback(() => {
    if (pending.current) return;
    pending.current = true;
    getHermesSessions()
      .then((next) => { if (mounted.current && Array.isArray(next)) setSessions(next); })
      // The last good list stays; connection problems are already reported by the status read.
      .catch((error) => console.error('Failed to read bot sessions:', error))
      .finally(() => { pending.current = false; });
  }, []);

  useEffect(() => {
    mounted.current = true;
    if (!enabled) return () => { mounted.current = false; };
    refresh();
    const interval = window.setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_MS);
    return () => { mounted.current = false; window.clearInterval(interval); };
  }, [enabled, refresh]);

  return { sessions, refresh };
}
