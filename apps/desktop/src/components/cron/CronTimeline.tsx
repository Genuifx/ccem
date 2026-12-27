import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { CronTask, CronTaskRun } from '@/store';
import { useLocale } from '@/locales';
import { cn } from '@/lib/utils';
import { formatClock, formatDay, formatDuration, formatRelative, isFailedRun } from './cronFormat';
import { runStatusFill, runStatusKey } from './CronRunStatus';
import { buildTrack, HALF_WINDOW, LABEL_GUTTER, placeLabels, trackPosition, type TrackMark } from './cronTrack';

const HOUR = 3_600_000;
const LANE_HEIGHT = 17;
const TRACK_HEIGHT = 12;
const ECHO_HEIGHT = 6;
const ENTRANCE_MS = 700;

const fill = (mark: TrackMark) => (mark.run?.status === 'success' ? 'cron-done' : runStatusFill(mark.run?.status ?? ''));
/** Trouble and live runs lie on top of whatever they overlap. */
const depth = (mark: TrackMark) => (mark.run?.status === 'running' ? 3 : mark.run && isFailedRun(mark.run) ? 2 : 1);
/** Stems meet the middle of a ring, or the rounded start of a run. */
const stemOffset = (mark: TrackMark) => (mark.run ? 2.5 : TRACK_HEIGHT / 2);

/** One track, twelve hours either side of now, over the traces of the last days. */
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
  const [entered, setEntered] = useState(false);
  const [trackWidth, setTrackWidth] = useState(0);
  const plotRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const plot = plotRef.current;
    if (!plot) return;
    const measure = () => setTrackWidth(plot.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(plot);
    // Only the first paint sweeps in; later marks appear at once.
    const timer = window.setTimeout(() => setEntered(true), ENTRANCE_MS * 2);
    return () => { observer.disconnect(); window.clearTimeout(timer); };
  }, []);

  const { marks, echoes } = useMemo(() => buildTrack(tasks, runs, nextRuns, now), [tasks, runs, nextRuns, now]);
  const labels = useMemo(() => placeLabels(marks, trackWidth), [marks, trackWidth]);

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

  const active = marks.find((mark) => mark.key === activeKey) ?? echoes.find((mark) => mark.key === activeKey);
  const finished = marks.filter((mark) => mark.run && mark.run.status !== 'running');
  const failed = finished.filter((mark) => mark.run && isFailedRun(mark.run)).length;
  const next = marks.find((mark) => !mark.run);

  const lanes = labels.reduce((most, label) => Math.max(most, label.lane + 1), 1);
  const trackTop = lanes * LANE_HEIGHT + 5;
  const echoTop = trackTop + TRACK_HEIGHT + 5;
  const echoRows = echoes.reduce((most, mark) => Math.max(most, mark.daysAgo), 0);
  const height = echoTop + echoRows * ECHO_HEIGHT;

  const describe = (mark: TrackMark) => [
    `${mark.daysAgo > 0 ? `${formatDay(mark.start, now, t, lang)} ` : ''}${formatClock(mark.start)}`,
    mark.run ? t(runStatusKey(mark.run.status)) : formatRelative(mark.start, now, t, lang),
    mark.run?.durationMs != null ? formatDuration(mark.run.durationMs) : null,
  ].filter(Boolean).join(' · ');

  const enter = (mark: TrackMark) => { setActiveKey(mark.key); onHighlight(mark.task.id); };
  const leave = () => { setActiveKey(null); onHighlight(null); };
  const open = (mark: TrackMark) => (mark.run ? onSelectRun(mark.task.id, mark.run.id) : onSelectTask(mark.task.id));
  const pointer = (mark: TrackMark) => ({
    type: 'button' as const,
    onClick: () => open(mark),
    onMouseEnter: () => enter(mark),
    onMouseLeave: leave,
  });
  const dim = (mark: TrackMark) => highlightTaskId !== null && highlightTaskId !== mark.task.id;
  const lit = (mark: TrackMark) => highlightTaskId === mark.task.id;
  const lag = (mark: TrackMark, extra = 0) => ({ '--cron-lag': entered ? '0ms' : `${Math.round((mark.left / 100) * ENTRANCE_MS + extra)}ms` }) as CSSProperties;

  return (
    <section aria-label={t('cron.timelineLabel')} className="glass-card glass-noise rounded-xl px-4 pb-2.5 pt-3">
      <div className="h-5 text-xs">
        {active ? (
          <div key={active.key} className="cron-focus-in flex h-full min-w-0 items-center gap-2 tabular-nums">
            <span className={cn('h-2 w-2 shrink-0 rounded-full', active.run ? fill(active) : 'border-[1.5px] border-primary')} />
            <span className="truncate font-medium text-foreground">{active.task.name}</span>
            <span className="shrink-0 text-muted-foreground">{describe(active)}</span>
          </div>
        ) : (
          <div key="summary" className="cron-focus-in flex h-full items-center justify-between gap-4">
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {finished.length === 0 ? t('cron.pastNone') : t('cron.pastRuns', { n: finished.length })}
              {failed > 0 && <span className="ml-2 font-medium text-destructive">{t('cron.pastFailed', { n: failed })}</span>}
            </span>
            {next && (
              <span className="min-w-0 truncate text-muted-foreground">
                {t('cron.nextRunLabel')} <span className="font-medium text-foreground tabular-nums">{formatClock(next.start)} {next.task.name}</span>
              </span>
            )}
          </div>
        )}
      </div>

      <div ref={plotRef} className="relative mt-3" style={{ height, marginRight: LABEL_GUTTER }}>
        {ticks.map((tick) => (
          <span
            key={tick.time}
            className={cn('cron-drift pointer-events-none absolute w-px', tick.midnight ? 'bg-foreground/15' : 'bg-foreground/[0.05]')}
            style={{ left: `${trackPosition(tick.time, now)}%`, top: trackTop, bottom: 0 }}
          />
        ))}
        <span className="absolute inset-x-0 rounded-full bg-foreground/[0.05]" style={{ top: trackTop, height: TRACK_HEIGHT }} />

        {echoes.map((mark) => (
          <button
            key={mark.key}
            {...pointer(mark)}
            // Mouse only: the same runs are listed under each task.
            tabIndex={-1}
            aria-hidden
            className={cn('cron-drift absolute flex -translate-x-px items-center px-px transition-opacity duration-200', dim(mark) && 'opacity-20')}
            style={{ left: `${mark.left}%`, width: `calc(max(${mark.width}%, 5px) + 2px)`, top: echoTop + (mark.daysAgo - 1) * ECHO_HEIGHT, height: ECHO_HEIGHT }}
          >
            <span className="cron-grow flex h-full w-full items-center" style={lag(mark, mark.daysAgo * 60)}>
              <span
                className={cn(
                  'h-[3px] w-full rounded-full transition-[transform,background-color,opacity] duration-200 ease-out',
                  mark.run && isFailedRun(mark.run) ? runStatusFill(mark.run.status) : lit(mark) ? 'bg-primary' : 'bg-foreground',
                  lit(mark) && 'scale-y-[1.35]',
                )}
                style={{
                  opacity: lit(mark) ? 0.9 : (mark.run && isFailedRun(mark.run) ? 0.75 : 0.34) * (1 - (mark.daysAgo - 1) * 0.14),
                  transitionDelay: lit(mark) ? `${mark.daysAgo * 28}ms` : '0ms',
                }}
              />
            </span>
          </button>
        ))}

        {labels.map(({ mark, lane, width, flipped }) => {
          const top = (lanes - 1 - lane) * LANE_HEIGHT;
          return (
            <span key={mark.key} className={cn('cron-drift absolute transition-opacity duration-200', dim(mark) && 'opacity-20')} style={{ left: `calc(${mark.left}% + ${stemOffset(mark)}px)`, top }}>
              <span
                className={cn('cron-stem absolute left-0 w-px transition-colors duration-200', lit(mark) ? 'bg-primary/70' : 'bg-foreground/20')}
                style={{ top: 3, height: trackTop - top - 3, ...lag(mark, 80) }}
              />
              <button
                {...pointer(mark)}
                tabIndex={-1}
                aria-hidden
                className={cn(
                  'cron-focus-in absolute top-0 truncate text-[11px] leading-[15px] transition-colors duration-200',
                  flipped ? 'right-0 pr-[5px] text-right' : 'left-0 pl-[5px] text-left',
                  lit(mark) ? 'text-foreground'
                    : mark.run?.status === 'running' ? 'font-medium text-primary'
                    : mark.run && isFailedRun(mark.run) ? 'text-destructive'
                    : mark.run ? 'text-muted-foreground' : 'text-foreground/80',
                )}
                style={{ width: width + 5, ...lag(mark, 160) }}
              >
                {mark.task.name}
              </button>
            </span>
          );
        })}

        {marks.map((mark) => {
          const running = mark.run?.status === 'running';
          return (
            <button
              key={mark.key}
              {...pointer(mark)}
              aria-label={`${mark.task.name} · ${describe(mark)}`}
              onFocus={() => enter(mark)}
              onBlur={leave}
              className={cn('group/mark cron-drift absolute outline-none before:absolute before:-inset-x-[3px] before:-inset-y-1 transition-opacity duration-200', dim(mark) && 'opacity-20')}
              style={{ left: `${mark.left}%`, width: mark.run ? `max(${mark.width}%, 5px)` : TRACK_HEIGHT, top: trackTop, height: TRACK_HEIGHT, zIndex: mark.key === activeKey ? 10 : depth(mark) }}
            >
              <span className={cn('block h-full w-full', mark.run ? 'cron-grow' : 'cron-pop')} style={lag(mark)}>
                <span className={cn(
                  'relative block h-full w-full overflow-hidden rounded-full transition-[transform,background-color,border-color] duration-200 ease-out',
                  mark.run ? 'group-hover/mark:scale-y-[1.25]' : 'group-hover/mark:scale-125',
                  'group-focus-visible/mark:ring-2 group-focus-visible/mark:ring-ring',
                  // The outline keeps overlapping runs apart.
                  mark.run
                    ? cn(fill(mark), 'shadow-[0_0_0_1.5px_hsl(var(--surface-raised))]')
                    : cn('border-[1.5px] bg-surface-raised', lit(mark) || mark === next ? 'border-primary' : 'border-primary/50'),
                )}>
                  {running && <span className="cron-sheen absolute inset-y-0 left-0 w-full" />}
                </span>
              </span>
            </button>
          );
        })}

        <span className="cron-now pointer-events-none absolute left-1/2 z-20" style={{ top: trackTop - 5, bottom: 0 }}>
          <span className="absolute inset-y-0 left-0 w-0.5 -translate-x-1/2 rounded-full bg-primary" />
          {marks.some((mark) => mark.run?.status === 'running') && (
            <span className="cron-live absolute left-0 h-2 w-2 rounded-full bg-primary" style={{ top: 5 + TRACK_HEIGHT / 2 - 4, marginLeft: -4 }} />
          )}
        </span>
      </div>

      <div className="relative mt-1.5 h-4 select-none text-2xs text-muted-foreground tabular-nums" style={{ marginRight: LABEL_GUTTER }}>
        {ticks.map((tick) => {
          const left = trackPosition(tick.time, now);
          // Leave room for the panel edges and the current time in the middle.
          if (left < 3 || left > 97 || Math.abs(left - 50) < 6) return null;
          return (
            <span key={tick.time} className={cn('cron-drift absolute -translate-x-1/2 whitespace-nowrap', tick.midnight && 'font-medium text-foreground')} style={{ left: `${left}%` }}>
              {tick.label}
            </span>
          );
        })}
        <span className="absolute left-1/2 -translate-x-1/2 font-semibold text-primary">{formatClock(now)}</span>
      </div>
    </section>
  );
}
