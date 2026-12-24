import type { CSSProperties } from 'react';
import type { DotState } from '@/components/team/teamModel';
import { cn } from '@/lib/utils';

interface TaskDotProps {
  state: DotState;
  /** One of many: waiting shrinks to a speck, done drops its tick. */
  mini?: boolean;
  /** Holds back a change, so tasks that settle together still land one by one. */
  lag?: number;
  className?: string;
}

/**
 * One task. Dashed ring: waiting. Turning arc: under way. Filled: done.
 * All shapes are always there, so a new state morphs out of the old one.
 */
export function TaskDot({ state, mini, lag = 0, className }: TaskDotProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden
      data-state={state}
      data-mini={mini || undefined}
      className={cn('task-dot', className)}
      style={lag ? { '--dot-lag': `${lag}ms` } as CSSProperties : undefined}
    >
      <circle className="task-dot-wait" cx="8" cy="8" r={mini ? 1.7 : 6.4} />
      <circle className="task-dot-track" cx="8" cy="8" r="6.4" />
      <circle className="task-dot-arc" cx="8" cy="8" r="6.4" />
      <circle className="task-dot-fill" cx="8" cy="8" r="7.2" />
      <path className="task-dot-tick" d="M5 8.3l2.1 2.1L11.1 6" />
    </svg>
  );
}
