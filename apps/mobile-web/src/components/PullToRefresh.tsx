import { useEffect, useRef, useState, type ReactNode } from 'react';
import { LoaderCircle } from '@/lib/lucide-react';
import { cn } from '../lib/utils';

const TRIGGER_PX = 64;
const MAX_PX = 96;

/**
 * Pull down at the top of the list to reconnect and reload. The scroll
 * container is #root (the app is pinned to the visual viewport).
 */
export function PullToRefresh({ onRefresh, children }: { onRefresh: () => Promise<unknown>; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;

  useEffect(() => {
    const el = ref.current;
    const scroller = document.getElementById('root');
    if (!el || !scroller) return undefined;
    let startY: number | null = null;
    let distance = 0;
    let busy = false;

    const onStart = (event: TouchEvent) => {
      startY = !busy && scroller.scrollTop <= 0 ? event.touches[0]!.clientY : null;
      distance = 0;
    };
    const onMove = (event: TouchEvent) => {
      if (startY == null) return;
      const dy = event.touches[0]!.clientY - startY;
      if (dy <= 0 || scroller.scrollTop > 0) {
        distance = 0;
        setPull(0);
        return;
      }
      event.preventDefault(); // we own this gesture: no rubber band
      distance = Math.min(MAX_PX, dy * 0.5);
      setPull(distance);
    };
    const onEnd = () => {
      if (startY == null) return;
      startY = null;
      if (distance < TRIGGER_PX) {
        setPull(0);
        return;
      }
      busy = true;
      setRefreshing(true);
      setPull(TRIGGER_PX * 0.75);
      void refreshRef.current().finally(() => {
        busy = false;
        setRefreshing(false);
        setPull(0);
      });
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
  }, []);

  const armed = pull >= TRIGGER_PX || refreshing;
  return (
    <div ref={ref} className="relative" data-testid="pull-to-refresh">
      <div
        className="pointer-events-none absolute inset-x-0 top-0 flex justify-center"
        style={{ height: pull, opacity: pull > 8 ? 1 : 0 }}
      >
        <LoaderCircle
          className={cn('mt-auto mb-2 h-5 w-5 text-muted-foreground', refreshing && 'animate-spin', armed && 'text-primary')}
          style={refreshing ? undefined : { transform: `rotate(${pull * 4}deg)` }}
        />
      </div>
      <div style={{ transform: `translateY(${pull}px)`, transition: startTransition(pull, refreshing) }}>{children}</div>
    </div>
  );
}

// Follow the finger while dragging; ease back on release.
function startTransition(pull: number, refreshing: boolean) {
  return pull === 0 || refreshing ? 'transform 200ms ease-out' : 'none';
}
