import { useLayoutEffect, useRef } from 'react';
import { shouldReduceMotion } from '@/lib/gsapMotion';

/** Text that comes into focus when it changes, and never on its first look. */
export function SettleText({ text, className, rise = 0, duration = 260 }: {
  text: string;
  className?: string;
  /** How far below its place new text starts, in em. */
  rise?: number;
  duration?: number;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(text);
  useLayoutEffect(() => {
    if (shown.current === text) return undefined;
    shown.current = text;
    if (shouldReduceMotion()) return undefined;
    const focus = ref.current!.animate(
      [
        { opacity: 0, filter: 'blur(5px)', transform: `translateY(${rise}em)` },
        { opacity: 1, filter: 'blur(0)', transform: 'none' },
      ],
      { duration, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
    );
    return () => focus.cancel();
  }, [duration, rise, text]);
  return <span ref={ref} className={className}>{text}</span>;
}
