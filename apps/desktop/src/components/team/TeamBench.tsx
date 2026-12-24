import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { gsap, shouldReduceMotion } from '@/lib/gsapMotion';
import { cn } from '@/lib/utils';
import type { TeamTask } from '@/types/team';
import { handoffs } from './teamModel';

/** Heads turn to a pointer within this many pixels. */
const REACH = 220;

/**
 * Holds a team's critters: they turn to the pointer, and work that is done
 * flies as a paper plane to whoever was waiting for it.
 * Children carry `data-seat="<member name>"`.
 */
export function TeamBench({ tasks, className, children }: { tasks: TeamTask[]; className?: string; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const before = useRef(tasks);

  useEffect(() => {
    if (shouldReduceMotion()) return undefined;
    let frame = 0;
    let pointer = { x: -9999, y: -9999 };
    const turn = () => {
      frame = 0;
      root.current?.querySelectorAll<HTMLElement>('[data-part=lean]').forEach((head) => {
        const box = head.closest('.team-critter')!.getBoundingClientRect();
        const dx = pointer.x - (box.left + box.width / 2);
        const near = Math.max(0, 1 - Math.hypot(dx, pointer.y - (box.top + box.height / 2)) / REACH);
        const pull = gsap.utils.clamp(-1, 1, dx / 70) * Math.sqrt(near);
        gsap.to(head, { rotation: pull * 11, x: pull * box.width * 0.05, duration: 0.55, ease: 'power3.out', overwrite: 'auto' });
      });
    };
    const move = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY };
      frame ||= requestAnimationFrame(turn);
    };
    window.addEventListener('pointermove', move, { passive: true });
    return () => {
      window.removeEventListener('pointermove', move);
      cancelAnimationFrame(frame);
    };
  }, []);

  useLayoutEffect(() => {
    const flights = handoffs(before.current, tasks);
    before.current = tasks;
    const bench = root.current;
    if (!bench || flights.length === 0 || shouldReduceMotion()) return;
    const home = bench.getBoundingClientRect();
    const seatOf = (name: string | null) => {
      const box = name ? bench.querySelector(`[data-seat="${CSS.escape(name)}"] .team-critter`)?.getBoundingClientRect() : null;
      return box ? { x: box.left - home.left + box.width / 2, y: box.top - home.top + box.height * 0.3 } : null;
    };
    flights.slice(0, 6).forEach(({ from, to }, at) => {
      const start = seatOf(from);
      if (!start) return;
      // Nobody waits for it: it goes to the lead, up into the conversation.
      const end = seatOf(to) ?? { x: start.x + 46, y: -70 };
      const plane = document.createElement('div');
      plane.className = 'team-plane';
      plane.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M2.5 11.2 21.5 3 16 20.5l-5-6z" fill="#fff" stroke="#3b3a38" stroke-width="1.3" stroke-linejoin="round"/><path d="M21.5 3 11 14.5v5l2.6-3.3" fill="#dfe6f2" stroke="#3b3a38" stroke-width="1.3" stroke-linejoin="round"/></svg>';
      bench.append(plane);
      const lift = Math.min(64, 26 + Math.abs(end.x - start.x) * 0.16);
      const spot = (t: number) => ({
        x: start.x + (end.x - start.x) * t,
        y: start.y + (end.y - start.y) * t - lift * 4 * t * (1 - t),
      });
      const path = { t: 0 };
      gsap.timeline({ delay: 0.15 + at * 0.18, onComplete: () => plane.remove() })
        .fromTo(plane, { opacity: 0, scale: 0.3 }, { opacity: 1, scale: 1, duration: 0.22, ease: 'back.out(2)' }, 0)
        .to(path, {
          t: 1,
          duration: 1.15,
          ease: 'power1.inOut',
          onUpdate: () => {
            const here = spot(path.t);
            const next = spot(path.t + 0.02);
            gsap.set(plane, { x: here.x - 10, y: here.y - 10, rotation: (Math.atan2(next.y - here.y, next.x - here.x) * 180) / Math.PI + 32 });
          },
        }, 0)
        .to(plane, { opacity: 0, scale: 0.4, duration: 0.18 }, 1.0);
    });
  }, [tasks]);

  return <div ref={root} className={cn('relative', className)}>{children}</div>;
}
