import { AlertTriangle, CheckCircle2, XCircle } from '@/lib/lucide-react';
import type { CronTaskRun } from '@/store';
import { useLocale } from '@/locales';
import { cn } from '@/lib/utils';
import { formatDuration, runTime } from './cronFormat';

const STATUS_KEY: Record<string, string> = {
  running: 'cron.statusRunning',
  success: 'cron.statusSuccess',
  timeout: 'cron.statusTimeout',
};

export const runStatusKey = (status: string) => STATUS_KEY[status] ?? 'cron.statusFailed';

export function runStatusFill(status: string) {
  if (status === 'success') return 'bg-success/70';
  if (status === 'running') return 'bg-primary';
  if (status === 'timeout') return 'bg-warning';
  return 'bg-destructive';
}

export function RunStatusIcon({ status, className }: { status: string; className?: string }) {
  if (status === 'running') {
    return (
      <span className={cn('inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center', className)}>
        <span className="h-2 w-2 animate-pulse rounded-full bg-primary" />
      </span>
    );
  }
  const [Icon, color] = status === 'success' ? [CheckCircle2, 'text-success'] as const
    : status === 'timeout' ? [AlertTriangle, 'text-warning'] as const
    : [XCircle, 'text-destructive'] as const;
  return <Icon className={cn('h-3.5 w-3.5 shrink-0', color, className)} />;
}

/** Success stays quiet so that failures and live runs stand out. */
export function RunStatus({ run, now, className }: { run: CronTaskRun; now: number; className?: string }) {
  const { t } = useLocale();
  return (
    <span className={cn(
      'inline-flex items-center gap-1.5 whitespace-nowrap text-xs',
      run.status === 'success' ? 'text-muted-foreground'
        : run.status === 'running' ? 'font-medium text-primary'
        : run.status === 'timeout' ? 'font-medium text-warning'
        : 'font-medium text-destructive',
      className,
    )}>
      <RunStatusIcon status={run.status} />
      {t(runStatusKey(run.status))}
      {run.status === 'running' && now - runTime(run) >= 60_000 && (
        <span className="font-normal tabular-nums">{formatDuration(Math.floor((now - runTime(run)) / 60_000) * 60_000)}</span>
      )}
    </span>
  );
}
