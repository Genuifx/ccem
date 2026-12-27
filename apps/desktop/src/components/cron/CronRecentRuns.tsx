import { useMemo, useState } from 'react';
import type { CronTask, CronTaskRun } from '@/store';
import { useLocale } from '@/locales';
import { ExternalLink } from '@/lib/lucide-react';
import { cn } from '@/lib/utils';
import { getCronRunSessionAvailability } from './cronSessionLink';
import { failureExcerpt, formatClock, formatDay, formatDuration, isFailedRun, runTime } from './cronFormat';
import { RunStatusIcon, runStatusKey } from './CronRunStatus';

type Range = 'today' | '7d' | 'all';
const PAGE = 30;
const RANGES: [Range, string][] = [['today', 'cron.runsToday'], ['7d', 'cron.runs7d'], ['all', 'cron.runsAll']];

export function CronRecentRuns({ tasks, runs, now, onViewRun, onOpenSession }: {
  tasks: CronTask[];
  runs: Record<string, CronTaskRun[]>;
  now: number;
  onViewRun: (taskId: string, runId: string) => void;
  onOpenSession: (task: CronTask, run: CronTaskRun) => void;
}) {
  const { t, lang } = useLocale();
  const [range, setRange] = useState<Range>('today');
  const [failedOnly, setFailedOnly] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const today = new Date(now).setHours(0, 0, 0, 0);

  const inRange = useMemo(() => {
    const since = range === 'today' ? today : range === '7d' ? today - 6 * 86_400_000 : 0;
    return tasks
      .flatMap((task) => (runs[task.id] ?? []).map((run) => ({ task, run })))
      .filter(({ run }) => run.status !== 'running' && runTime(run) >= since)
      .sort((a, b) => runTime(b.run) - runTime(a.run));
  }, [tasks, runs, range, today]);
  const failedCount = inRange.filter(({ run }) => isFailedRun(run)).length;
  // A filter with nothing left to show must not hide the list.
  const filtering = failedOnly && failedCount > 0;
  const visible = filtering ? inRange.filter(({ run }) => isFailedRun(run)) : inRange;
  let previousDay = '';

  return (
    <section aria-label={t('cron.recentRuns')} className="min-w-0">
      <div className="mb-2 flex h-7 items-center gap-2 px-1">
        <h3 className="text-[13px] font-semibold text-foreground">{t('cron.recentRuns')}</h3>
        {failedCount > 0 && (
          <button
            type="button"
            aria-pressed={filtering}
            onClick={() => setFailedOnly(!filtering)}
            className={cn(
              'rounded-full px-2 py-0.5 text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              filtering ? 'bg-destructive text-destructive-foreground' : 'bg-destructive/10 text-destructive hover:bg-destructive/15',
            )}
          >
            {t('cron.pastFailed', { n: failedCount })}
          </button>
        )}
        <div role="group" aria-label={t('cron.recentRuns')} className="ml-auto flex gap-0.5 rounded-lg bg-foreground/[0.05] p-0.5">
          {RANGES.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={range === key}
              onClick={() => { setRange(key); setLimit(PAGE); }}
              className={cn(
                'h-6 whitespace-nowrap rounded-md px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                range === key ? 'bg-surface-raised font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t(label)}
            </button>
          ))}
        </div>
      </div>

      <div className="glass-card glass-noise overflow-hidden rounded-xl p-1.5">
        {visible.length === 0 && (
          <p className="px-2.5 py-3 text-xs text-muted-foreground">{t(range === 'today' ? 'cron.noRunsToday' : 'cron.noRuns')}</p>
        )}
        {visible.slice(0, limit).map(({ task, run }) => {
          const day = formatDay(run.startedAt, now, t, lang);
          const heading = range !== 'today' && day !== previousDay ? day : null;
          previousDay = day;
          const session = getCronRunSessionAvailability({ ...run, workingDir: run.workingDir ?? task.workingDir });
          const excerpt = failureExcerpt(run);
          return (
            <div key={run.id}>
              {heading && <p className="px-2.5 pb-1 pt-2 text-xs text-muted-foreground">{heading}</p>}
              <div data-cron-motion-run data-cron-run-id={run.id} className="flex items-center rounded-lg transition-colors hover:bg-foreground/[0.04]">
                <button type="button" onClick={() => onViewRun(task.id, run.id)} className="flex min-w-0 flex-1 items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <RunStatusIcon status={run.status} className="mt-[3px]" />
                  <span className="sr-only">{t(runStatusKey(run.status))}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-foreground">{task.name}</span>
                    {excerpt && <span className="mt-0.5 block truncate text-xs text-destructive" title={excerpt}>{excerpt}</span>}
                  </span>
                  <span className="mt-px shrink-0 text-xs text-muted-foreground tabular-nums">{formatDuration(run.durationMs)}</span>
                  <span className="mt-px w-9 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{formatClock(run.startedAt)}</span>
                </button>
                {session.canOpen ? (
                  <button type="button" onClick={() => onOpenSession(task, run)} aria-label={t('cron.openSession')} title={t('cron.openSession')} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <ExternalLink className="h-3.5 w-3.5" />
                  </button>
                ) : <span className="w-7 shrink-0" />}
              </div>
            </div>
          );
        })}
        {visible.length > limit && (
          <button type="button" onClick={() => setLimit((value) => value + PAGE)} className="w-full rounded-lg py-2 text-xs text-primary hover:bg-foreground/[0.04]">
            {t('cron.showMoreRuns', { n: visible.length - limit })}
          </button>
        )}
      </div>
    </section>
  );
}
