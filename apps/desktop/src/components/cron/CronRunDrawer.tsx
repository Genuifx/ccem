import { useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import type { CronTask, CronTaskRun } from '@/store';
import { useLocale } from '@/locales';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent } from '@/components/ui/sheet';
import { Bell, Check, Copy, ExternalLink } from '@/lib/lucide-react';
import { cn } from '@/lib/utils';
import { getCronRunSessionAvailability } from './cronSessionLink';
import { formatClock, formatDay, formatDuration, isFailedRun } from './cronFormat';
import { RunStatus } from './CronRunStatus';

function OutputBlock({ label, content, isError }: { label: string; content: string; isError?: boolean }) {
  const { t } = useLocale();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <section className="space-y-1.5">
      <div className="flex h-7 items-center justify-between">
        <h3 className="text-xs font-medium text-muted-foreground">{label}</h3>
        {content && (
          <button type="button" onClick={() => void copy()} className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? t('cron.copied') : t('cron.copyOutput')}
          </button>
        )}
      </div>
      {content ? (
        <pre className={cn(
          'whitespace-pre-wrap break-words rounded-lg p-3 font-mono text-xs leading-relaxed',
          isError ? 'bg-destructive/[0.06] text-destructive' : 'bg-foreground/[0.04] text-foreground',
        )}>{content}</pre>
      ) : <p className="text-xs text-muted-foreground">{t('cron.noOutput')}</p>}
    </section>
  );
}

export function CronRunDrawer({ open, run, task, now, onClose, onOpenSession }: {
  open: boolean;
  run: CronTaskRun | null;
  task: CronTask | null;
  now: number;
  onClose: () => void;
  onOpenSession: (run: CronTaskRun) => void;
}) {
  const { t, lang } = useLocale();
  const session = run && getCronRunSessionAvailability({ ...run, workingDir: run.workingDir ?? task?.workingDir });
  const stderr = run?.stderr && <OutputBlock key="stderr" label={t('cron.stderr')} content={run.stderr} isError={isFailedRun(run)} />;

  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <SheetContent closeLabel={t('common.close')} aria-describedby={undefined}>
        <header className="space-y-2 border-b border-border/50 px-5 py-4">
          <DialogPrimitive.Title className="truncate pr-10 text-base font-semibold text-foreground">{task?.name ?? t('cron.runDetail')}</DialogPrimitive.Title>
          <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground tabular-nums">
            {run ? <>
              <RunStatus run={run} now={now} />
              <span>{formatDay(run.startedAt, now, t, lang)} {formatClock(run.startedAt)}</span>
              {run.durationMs != null && <span>{formatDuration(run.durationMs)}</span>}
              {run.exitCode != null && run.exitCode !== 0 && <span>{t('cron.exitCode')} {run.exitCode}</span>}
              {session?.canOpen && (
                <Button size="sm" variant="secondary" className="ml-auto h-8 rounded-lg text-xs" onClick={() => onOpenSession(run)}>
                  <ExternalLink className="mr-1.5 h-3.5 w-3.5" />{t('cron.openSession')}
                </Button>
              )}
            </> : <span className="h-3 w-40 animate-pulse rounded bg-foreground/[0.06]" />}
          </div>
        </header>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {!run && <div className="h-32 animate-pulse rounded-lg bg-foreground/[0.06]" />}
          {run?.hermesNotification && (
            <div className="flex items-center gap-2 rounded-lg bg-foreground/[0.04] px-3 py-2 text-xs" role="status" data-cron-delivery-status={run.hermesNotification.status}>
              <Bell className="h-3.5 w-3.5 text-muted-foreground" />
              <span>{t('cron.hermesRecipient')} · {t(`cron.hermesDelivery_${run.hermesNotification.status}`)}</span>
            </div>
          )}
          {run && isFailedRun(run) && stderr}
          {run && (run.status === 'running' && !run.stdout
            ? <p className="text-xs text-muted-foreground">{t('cron.outputPending')}</p>
            : <OutputBlock label={t('cron.stdout')} content={run.stdout || ''} />)}
          {run && !isFailedRun(run) && stderr}
        </div>
      </SheetContent>
    </Sheet>
  );
}
