import { useId, useState, type ReactNode } from 'react';
import type { CronTask, CronTaskRun } from '@/store';
import { useLocale } from '@/locales';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { ChevronDown, ExternalLink, Pencil, Play, Trash2 } from '@/lib/lucide-react';
import { cn } from '@/lib/utils';
import { getCronRunSessionAvailability } from './cronSessionLink';
import { describeCron } from './cronSchedule';
import { formatBudget, formatClock, formatDay, formatDuration, formatRelative } from './cronFormat';
import { RunStatus, runStatusFill } from './CronRunStatus';

const STRIP_LENGTH = 10;
const HISTORY_LENGTH = 6;

/** Recent outcomes, oldest to newest. */
function RunStrip({ runs }: { runs: CronTaskRun[] }) {
  return (
    <span aria-hidden className="hidden items-center gap-[3px] md:flex lg:hidden xl:flex">
      {runs.slice(-STRIP_LENGTH).map((run) => (
        <span key={run.id} className={cn('h-3 w-[3px] rounded-full', run.status === 'success' ? 'bg-foreground/15' : runStatusFill(run.status))} />
      ))}
    </span>
  );
}

function Fact({ label, title, children }: { label: string; title?: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 gap-3">
      <dt className="w-16 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-foreground" title={title}>{children}</dd>
    </div>
  );
}

export function CronTaskRow({
  task, runs, nextRun, now, expanded, highlighted, onHighlight, onToggleExpand, onEdit, onDelete,
  onToggleEnabled, onRunNow, onViewRun, onOpenSession,
}: {
  task: CronTask;
  runs: CronTaskRun[];
  nextRun?: string;
  now: number;
  expanded: boolean;
  highlighted: boolean;
  onHighlight: (taskId: string | null) => void;
  onToggleExpand: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onToggleEnabled: () => Promise<void>;
  onRunNow: () => Promise<void>;
  onViewRun: (runId: string) => void;
  onOpenSession: (run: CronTaskRun) => void;
}) {
  const { t, lang } = useLocale();
  const detailId = useId();
  const [busy, setBusy] = useState<'run' | 'toggle' | null>(null);
  const [fullPrompt, setFullPrompt] = useState(false);
  const [allRuns, setAllRuns] = useState(false);
  const lastRun = runs[runs.length - 1] as CronTaskRun | undefined;
  const running = lastRun?.status === 'running';
  const history = [...runs].reverse();
  const longPrompt = task.prompt.length > 160 || task.prompt.split('\n').length > 3;

  const act = async (kind: 'run' | 'toggle', action: () => Promise<void>) => {
    setBusy(kind);
    try { await action(); } finally { setBusy(null); }
  };

  return (
    <div
      data-cron-motion-card
      data-cron-task-id={task.id}
      onMouseEnter={() => onHighlight(task.id)}
      onMouseLeave={() => onHighlight(null)}
      className={cn(
        'border-t border-border/50 transition-colors duration-150 first:border-t-0',
        (highlighted || expanded) && 'bg-foreground/[0.025]',
      )}
    >
      <div className="flex items-center gap-1 pr-3">
        <button
          type="button"
          onClick={onToggleExpand}
          aria-expanded={expanded}
          aria-controls={detailId}
          className="flex min-w-0 flex-1 items-center gap-4 rounded-lg py-2.5 pl-4 pr-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className={cn('w-12 shrink-0 text-[15px] font-semibold tabular-nums', nextRun ? 'text-foreground' : 'text-muted-foreground/60')}>
            {nextRun ? formatClock(nextRun) : '—'}
          </span>
          <span className="min-w-0 flex-1">
            <span className={cn('block truncate text-sm font-medium', task.enabled ? 'text-foreground' : 'text-muted-foreground')}>{task.name}</span>
            <span className="mt-0.5 block truncate text-xs text-muted-foreground tabular-nums">
              {describeCron(task.cronExpression, t)}
              {nextRun && ` · ${formatRelative(nextRun, now, t, lang)}`}
            </span>
          </span>
          <RunStrip runs={runs} />
          <span className="flex w-[6.5rem] shrink-0">
            {lastRun ? <RunStatus run={lastRun} now={now} /> : <span className="text-xs text-muted-foreground/70">{t('cron.neverRan')}</span>}
          </span>
          <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted-foreground/50 transition-transform duration-200', expanded && 'rotate-180')} />
        </button>
        <button
          type="button"
          onClick={() => void act('run', onRunNow)}
          disabled={running || busy !== null}
          aria-label={`${t('cron.retry')} ${task.name}`}
          title={running ? t('cron.statusRunning') : t('cron.retry')}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30"
        >
          <Play className="h-3.5 w-3.5" />
        </button>
        <Switch
          checked={task.enabled}
          disabled={busy !== null}
          onCheckedChange={() => void act('toggle', onToggleEnabled)}
          aria-label={`${t('cron.enable')} ${task.name}`}
          className="ml-1"
        />
      </div>

      <div
        id={detailId}
        className={cn(
          'grid transition-[grid-template-rows,visibility] duration-200 ease-out',
          expanded ? 'visible grid-rows-[1fr]' : 'invisible grid-rows-[0fr]',
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="space-y-4 pb-4 pl-4 pr-4 pt-1 sm:pl-20">
            <div>
              <p className={cn('whitespace-pre-wrap break-words text-[13px] leading-relaxed text-foreground/85', !fullPrompt && 'line-clamp-3')}>{task.prompt}</p>
              {longPrompt && (
                <button type="button" onClick={() => setFullPrompt((value) => !value)} className="mt-1 text-xs text-primary hover:underline">
                  {fullPrompt ? t('cron.showLessRuns') : t('cron.showFullPrompt')}
                </button>
              )}
            </div>

            <dl className="grid grid-cols-1 gap-x-8 gap-y-1.5 text-xs sm:grid-cols-2">
              <Fact label={t('cron.workingDir')} title={task.workingDir}>{task.workingDir.replace(/^\/(Users|home)\/[^/]+/, '~')}</Fact>
              <Fact label={t('cron.environment')}>{task.envName || t('cron.envDefault')}</Fact>
              <Fact label={t('cron.executionProfile')}>{t(`cron.profile${task.executionProfile === 'standard' ? 'Standard' : task.executionProfile === 'autonomous' ? 'Autonomous' : 'Conservative'}`)}</Fact>
              <Fact label={t('cron.limits')}><span className="tabular-nums">{formatBudget(task)} · {formatDuration(task.timeoutSecs * 1000)}</span></Fact>
            </dl>

            {history.length > 0 && (
              <div className="-mx-2">
                {(allRuns ? history : history.slice(0, HISTORY_LENGTH)).map((run) => {
                  const session = getCronRunSessionAvailability({ ...run, workingDir: run.workingDir ?? task.workingDir });
                  return (
                    <div key={run.id} className="flex items-center rounded-lg transition-colors hover:bg-foreground/[0.04]">
                      <button type="button" onClick={() => onViewRun(run.id)} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        <span className="w-28 shrink-0"><RunStatus run={run} now={now} /></span>
                        <span className="min-w-0 flex-1 truncate">{formatDay(run.startedAt, now, t, lang)} {formatClock(run.startedAt)}</span>
                        <span className="shrink-0">{run.status === 'running' ? '' : formatDuration(run.durationMs)}</span>
                      </button>
                      {session.canOpen ? (
                        <button type="button" onClick={() => onOpenSession(run)} aria-label={t('cron.openSession')} title={t('cron.openSession')} className="mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                          <ExternalLink className="h-3.5 w-3.5" />
                        </button>
                      ) : <span className="mr-1 w-7 shrink-0" />}
                    </div>
                  );
                })}
                {history.length > HISTORY_LENGTH && (
                  <button type="button" onClick={() => setAllRuns((value) => !value)} className="ml-2 mt-1 text-xs text-primary hover:underline">
                    {allRuns ? t('cron.showLessRuns') : t('cron.viewAllRunsCount', { n: history.length })}
                  </button>
                )}
              </div>
            )}

            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" className="h-8 rounded-lg text-xs" onClick={onEdit}>
                <Pencil className="mr-1.5 h-3.5 w-3.5" />{t('common.edit')}
              </Button>
              <Button variant="ghost" size="sm" className="h-8 rounded-lg text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive" onClick={onDelete}>
                <Trash2 className="mr-1.5 h-3.5 w-3.5" />{t('common.delete')}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
