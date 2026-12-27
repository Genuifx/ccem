import { useMemo, useState } from 'react';
import type { CronTask, CronTaskRun } from '@/store';
import { useLocale } from '@/locales';
import { cn } from '@/lib/utils';
import { formatClock, formatDay, formatDuration, formatRelative, isFailedRun, runTime } from './cronFormat';
import { runStatusFill, runStatusKey } from './CronRunStatus';

const HOUR = 3_600_000;
const HALF_WINDOW = 12 * HOUR;
const MAX_LANES = 3;
const LANE_HEIGHT = 13;

interface Mark {
  key: string;
  task: CronTask;
  start: number;
  left: number;
  width: number;
  lane: number;
  run?: CronTaskRun;
}

/** Twelve hours either side of now: what happened, and what is coming. */
export function CronTimeline({ tasks, runs, nextRuns, now, highlightTaskId, onHighlight, onSelectRun, onSelectTask }: {
  tasks: CronTask[];
  runs: Record<string, CronTaskRun[]>;
  nextRuns: Record<string, string[]>;
  now: number;
  highlightTaskId: string | null;
  onHighlight: (taskId: string | null) => void;
  onSelectRun: (taskId: string, runId: string) => void;
  onSelectTask: (taskId: string) => void;
}) {
  const { t, lang } = useLocale();
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const position = (time: number) => ((time - now + HALF_WINDOW) / (2 * HALF_WINDOW)) * 100;

  const { marks, laneCount } = useMemo(() => {
    const toPercent = (time: number) => ((time - now + HALF_WINDOW) / (2 * HALF_WINDOW)) * 100;
    const found: Mark[] = [];
    for (const task of tasks) {
      for (const run of runs[task.id] ?? []) {
        const start = runTime(run);
        const end = run.finishedAt ? new Date(run.finishedAt).getTime() : run.status === 'running' ? now : start;
        if (!(end > now - HALF_WINDOW) || start > now) continue;
        const left = Math.max(0, toPercent(start));
        found.push({ key: run.id, task, run, start, left, width: Math.max(0, toPercent(Math.min(end, now)) - left), lane: 0 });
      }
      let previous = -Infinity;
      for (const iso of task.enabled ? nextRuns[task.id] ?? [] : []) {
        const start = new Date(iso).getTime();
        const left = toPercent(start);
        // Frequent tasks collapse into evenly spaced marks instead of a solid smear.
        if (start <= now || left > 99.5 || left - previous < 1) continue;
        previous = left;
        found.push({ key: `${task.id}:${start}`, task, start, left, width: 0, lane: 0 });
      }
    }
    found.sort((a, b) => a.left - b.left);
    const laneEnds: number[] = [];
    for (const mark of found) {
      let lane = laneEnds.findIndex((end) => mark.left >= end);
      if (lane === -1) lane = laneEnds.length < MAX_LANES ? laneEnds.length : laneEnds.indexOf(Math.min(...laneEnds));
      mark.lane = lane;
      laneEnds[lane] = mark.left + Math.max(mark.width, 0.6) + 0.5;
    }
    return { marks: found, laneCount: Math.max(1, laneEnds.length) };
  }, [tasks, runs, nextRuns, now]);

  const ticks = useMemo(() => {
    const first = new Date(now - HALF_WINDOW);
    first.setMinutes(0, 0, 0);
    const result: { time: number; label: string; midnight: boolean }[] = [];
    for (let time = first.getTime() + HOUR; time < now + HALF_WINDOW; time += HOUR) {
      const hour = new Date(time).getHours();
      if (hour % 3 !== 0) continue;
      result.push({ time, midnight: hour === 0, label: hour === 0 ? formatDay(time, now, t, lang) : formatClock(time) });
    }
    return result;
  }, [now, t, lang]);

  const active = marks.find((mark) => mark.key === activeKey);
  const finished = marks.filter((mark) => mark.run && mark.run.status !== 'running');
  const failed = finished.filter((mark) => mark.run && isFailedRun(mark.run)).length;
  const next = marks.find((mark) => !mark.run);

  const describe = (mark: Mark) => [
    formatClock(mark.start),
    mark.task.name,
    mark.run ? t(runStatusKey(mark.run.status)) : formatRelative(mark.start, now, t, lang),
    mark.run?.durationMs != null ? formatDuration(mark.run.durationMs) : null,
  ].filter(Boolean).join(' · ');

  return (
    <section aria-label={t('cron.timelineLabel')} className="glass-card glass-noise rounded-xl px-4 pb-2.5 pt-3">
      <div className="flex h-5 items-center justify-between gap-4 text-xs">
        {active ? (
          <span className="truncate font-medium text-foreground tabular-nums">{describe(active)}</span>
        ) : (
          <>
            <span className="shrink-0 text-muted-foreground">
              {finished.length === 0 ? t('cron.pastNone') : t('cron.pastRuns', { n: finished.length })}
              {failed > 0 && <span className="ml-2 font-medium text-destructive">{t('cron.pastFailed', { n: failed })}</span>}
            </span>
            {next && (
              <span className="min-w-0 truncate text-muted-foreground">
                {t('cron.nextRunLabel')} <span className="font-medium text-foreground tabular-nums">{formatClock(next.start)} {next.task.name}</span>
              </span>
            )}
          </>
        )}
      </div>

      <div className="relative mt-2" style={{ height: Math.max(36, laneCount * LANE_HEIGHT + 12) }}>
        <div className="absolute inset-0 overflow-hidden rounded-lg bg-foreground/[0.035]">
          <div className="absolute inset-y-0 left-0 w-1/2 bg-foreground/[0.025]" />
          {ticks.map((tick) => (
            <span
              key={tick.time}
              className={cn('absolute inset-y-0 w-px', tick.midnight ? 'bg-foreground/20' : 'bg-foreground/[0.06]')}
              style={{ left: `${position(tick.time)}%` }}
            />
          ))}
        </div>
        <span className="pointer-events-none absolute -inset-y-1 left-1/2 w-0.5 -translate-x-1/2 rounded-full bg-primary" />
        {marks.map((mark) => {
          const dimmed = highlightTaskId !== null && highlightTaskId !== mark.task.id;
          return (
            <button
              key={mark.key}
              type="button"
              aria-label={describe(mark)}
              onClick={() => (mark.run ? onSelectRun(mark.task.id, mark.run.id) : onSelectTask(mark.task.id))}
              onMouseEnter={() => { setActiveKey(mark.key); onHighlight(mark.task.id); }}
              onMouseLeave={() => { setActiveKey(null); onHighlight(null); }}
              onFocus={() => { setActiveKey(mark.key); onHighlight(mark.task.id); }}
              onBlur={() => { setActiveKey(null); onHighlight(null); }}
              // The padding widens the hit area without widening the mark.
              className={cn(
                'group/mark absolute flex h-[13px] -translate-x-[3px] items-center px-[3px] outline-none transition-opacity duration-150 hover:z-10 focus-visible:z-10',
                dimmed && 'opacity-20',
              )}
              style={{
                left: `${mark.left}%`,
                width: `calc(max(${mark.width}%, 6px) + 6px)`,
                top: `calc(50% + ${(mark.lane - laneCount / 2) * LANE_HEIGHT}px)`,
              }}
            >
              <span className={cn(
                'h-[9px] w-full rounded-full transition-transform duration-150 group-hover/mark:scale-y-125 group-focus-visible/mark:ring-2 group-focus-visible/mark:ring-ring',
                mark.run ? runStatusFill(mark.run.status) : 'border-[1.5px] border-primary/55 bg-transparent group-hover/mark:bg-primary/20',
                mark.run?.status === 'running' && 'animate-pulse',
              )} />
            </button>
          );
        })}
      </div>

      <div className="relative mt-1.5 h-4 select-none text-2xs text-muted-foreground tabular-nums">
        {ticks.map((tick) => {
          const left = position(tick.time);
          // Leave room for the panel edges and the current time in the middle.
          if (left < 3 || left > 97 || Math.abs(left - 50) < 6) return null;
          return (
            <span key={tick.time} className={cn('absolute -translate-x-1/2 whitespace-nowrap', tick.midnight && 'font-medium text-foreground')} style={{ left: `${left}%` }}>
              {tick.label}
            </span>
          );
        })}
        <span className="absolute left-1/2 -translate-x-1/2 font-semibold text-primary">{formatClock(now)}</span>
      </div>
    </section>
  );
}
