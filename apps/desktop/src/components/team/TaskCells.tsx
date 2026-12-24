import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import type { TeamTask, TeamTaskStatus } from '@/types/team';

const TONE: Record<TeamTaskStatus, string> = {
  pending: 'bg-foreground/[0.14]',
  running: 'bg-primary',
  done: 'bg-success',
  failed: 'bg-destructive',
  interrupted: 'bg-warning',
  skipped: 'bg-foreground/20',
  cancelled: 'bg-foreground/20',
};

/** Height is the state: waiting lies low, running stands up, settled rests between. */
const RISE: Record<TeamTaskStatus, string> = {
  pending: 'scale-y-[0.28]',
  running: 'scale-y-100',
  done: 'scale-y-[0.55]',
  failed: 'scale-y-[0.8]',
  interrupted: 'scale-y-[0.8]',
  skipped: 'scale-y-[0.28]',
  cancelled: 'scale-y-[0.28]',
};

interface TaskCellsProps {
  tasks: TeamTask[];
  className?: string;
  /** Share the whole width, however few there are. */
  fill?: boolean;
  /** The task whose conversation is open. */
  currentId?: string;
  /** Makes the cells buttons where there is a session to open. */
  linkOf?: (task: TeamTask) => string | undefined;
  onOpen?: (link: string) => void;
}

/** One bar per task in board order: the wave of standing bars is the work moving through. */
export function TaskCells({ tasks, className, fill, currentId, linkOf, onOpen }: TaskCellsProps) {
  const { t } = useLocale();
  const gap = tasks.length > 80 ? '' : tasks.length > 40 ? 'px-[0.5px]' : 'px-[1.5px]';
  return (
    <div className={cn('flex min-w-0 items-stretch', className)} aria-hidden={onOpen ? undefined : true}>
      {tasks.map((task) => {
        const bar = (
          <span
            className={cn(
              'block h-full w-full origin-center',
              gap && 'rounded-[2px]',
              'transition-[transform,background-color,opacity] duration-500 ease-[cubic-bezier(0.34,1.56,0.64,1)] motion-reduce:transition-none',
              TONE[task.status], RISE[task.status],
              currentId && currentId !== task.id && 'opacity-40',
            )}
          />
        );
        const link = linkOf?.(task);
        const cell = cn('min-w-0 flex-1', !fill && 'max-w-[22px]', gap);
        const label = `${task.title} · ${t(`team.task_${task.status}`)}`;
        return link && onOpen ? (
          <button
            key={task.id}
            type="button"
            data-testid="team-cell"
            // The board lists the same sessions for the keyboard.
            tabIndex={-1}
            title={label}
            aria-label={label}
            onClick={() => onOpen(link)}
            className={cn(cell, 'outline-none transition-opacity hover:opacity-70')}
          >
            {bar}
          </button>
        ) : (
          <span key={task.id} title={onOpen ? label : undefined} className={cell}>{bar}</span>
        );
      })}
    </div>
  );
}
