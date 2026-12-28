import { useEffect, useState } from 'react';
import { useLocale } from '@/locales';
import { useTauriCommands } from '@/hooks/useTauriCommands';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { formatCronSchedule, pad2, parseCronSchedule, type CronSchedule } from './cronSchedule';
import { formatClock, formatDay } from './cronFormat';

type Kind = CronSchedule['kind'];

const KINDS: Kind[] = ['interval', 'hourly', 'daily', 'weekly', 'monthly'];
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

function NumberSelect({ label, value, options, format = String, onChange }: {
  label: string;
  value: number;
  options: number[];
  format?: (value: number) => string;
  onChange: (value: number) => void;
}) {
  const choices = options.includes(value) ? options : [...options, value].sort((a, b) => a - b);
  return (
    <Select value={String(value)} onValueChange={(next) => onChange(Number(next))}>
      <SelectTrigger aria-label={label} variant="plain" className="h-8 w-[68px] gap-1 rounded-md border border-solid border-input bg-background px-2.5 text-foreground tabular-nums"><SelectValue /></SelectTrigger>
      <SelectContent className="!z-[160] max-h-60 min-w-[68px]">
        {choices.map((choice) => <SelectItem key={choice} value={String(choice)} className="py-1.5 pl-2.5 tabular-nums">{format(choice)}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

/** Fully controlled: every control is derived from the expression, so it cannot drift from it. */
export function CronEditor({ value, onChange }: { value: string; onChange: (expression: string) => void }) {
  const { t, lang } = useLocale();
  const { getCronNextRuns } = useTauriCommands();
  const schedule = parseCronSchedule(value);
  const [custom, setCustom] = useState(schedule === null);
  const [preview, setPreview] = useState<{ runs: string[]; error: string } | null>(null);
  const visual = custom ? null : schedule;

  useEffect(() => {
    setPreview(null);
    if (value.trim().split(/\s+/).length !== 5) return;
    let current = true;
    const timer = setTimeout(() => {
      getCronNextRuns(value.trim(), 3)
        .then((runs) => { if (current) setPreview({ runs, error: '' }); })
        .catch((error) => { if (current) setPreview({ runs: [], error: String(error) }); });
    }, 200);
    return () => { current = false; clearTimeout(timer); };
  }, [value, getCronNextRuns]);

  const update = (next: CronSchedule) => onChange(formatCronSchedule(next));

  const selectKind = (kind: Kind) => {
    setCustom(false);
    if (schedule?.kind === kind) return;
    // Carry the chosen time over when switching between frequencies.
    const minute = schedule && 'minute' in schedule ? schedule.minute : 0;
    const hour = schedule && 'hour' in schedule ? schedule.hour : 9;
    if (kind === 'interval') update({ kind, every: 30 });
    else if (kind === 'hourly') update({ kind, every: 1, minute });
    else if (kind === 'daily') update({ kind, hour, minute });
    else if (kind === 'weekly') update({ kind, hour, minute, days: [1, 2, 3, 4, 5] });
    else update({ kind, hour, minute, day: 1 });
  };

  const chip = (selected: boolean) => cn(
    'h-7 rounded-md px-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
    selected ? 'bg-surface-raised font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
  );
  const now = Date.now();

  return (
    <div className="space-y-3" data-cron-editor>
      <div role="group" aria-label={t('cron.schedule')} className="inline-flex max-w-full flex-wrap gap-0.5 rounded-lg bg-foreground/[0.05] p-0.5">
        {KINDS.map((kind) => (
          <button key={kind} type="button" aria-pressed={visual?.kind === kind} onClick={() => selectKind(kind)} className={chip(visual?.kind === kind)}>
            {t(`cron.kind_${kind}`)}
          </button>
        ))}
        <button type="button" aria-pressed={!visual} onClick={() => setCustom(true)} className={chip(!visual)}>{t('cron.kind_custom')}</button>
      </div>

      {visual ? (
        <div className="flex min-h-8 flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {visual.kind === 'interval' && <>
            {t('cron.editEvery')}
            <NumberSelect label={t('cron.editMinutes')} value={visual.every} options={[1, 2, 5, 10, 15, 20, 30]} onChange={(every) => update({ ...visual, every })} />
            {t('cron.editMinutes')}
          </>}
          {visual.kind === 'hourly' && <>
            {t('cron.editEvery')}
            <NumberSelect label={t('cron.editHours')} value={visual.every} options={[1, 2, 3, 4, 6, 8, 12]} onChange={(every) => update({ ...visual, every })} />
            {visual.every === 1 ? t('cron.editHourAt') : t('cron.editHoursAt')}
            <NumberSelect label={t('cron.minuteLabel')} value={visual.minute} options={range(0, 59)} format={pad2} onChange={(minute) => update({ ...visual, minute })} />
            {lang === 'zh' && t('cron.minuteLabel')}
          </>}
          {visual.kind === 'monthly' && <>
            {t('cron.editMonthDay')}
            <NumberSelect label={t('cron.dayOfMonth')} value={visual.day} options={range(1, 31)} onChange={(day) => update({ ...visual, day })} />
            {t('cron.editMonthDaySuffix')}
          </>}
          {visual.kind === 'weekly' && (
            <div role="group" aria-label={t('cron.weekday')} className="mr-1 flex gap-1">
              {WEEK.map((day) => {
                const selected = visual.days.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      const days = selected ? visual.days.filter((item) => item !== day) : [...visual.days, day];
                      if (days.length > 0) update({ ...visual, days });
                    }}
                    className={cn(
                      'h-8 min-w-8 rounded-lg px-1.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      selected ? 'bg-primary font-medium text-primary-foreground' : 'bg-foreground/[0.05] text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {t(`cron.weekday_${day}`)}
                  </button>
                );
              })}
            </div>
          )}
          {'hour' in visual && (
            <span className="flex items-center gap-1.5">
              <NumberSelect label={t('cron.hour')} value={visual.hour} options={range(0, 23)} format={pad2} onChange={(hour) => update({ ...visual, hour })} />
              <span aria-hidden>:</span>
              <NumberSelect label={t('cron.minuteLabel')} value={visual.minute} options={range(0, 59)} format={pad2} onChange={(minute) => update({ ...visual, minute })} />
            </span>
          )}
        </div>
      ) : (
        <Input value={value} onChange={(event) => onChange(event.target.value)} aria-label={t('cron.cronExpression')} placeholder="0 9 * * 1-5" spellCheck={false} className="font-mono" />
      )}

      <p className={cn('min-h-4 text-xs tabular-nums', preview?.error ? 'break-words text-destructive' : 'text-muted-foreground')} role={preview?.error ? 'alert' : undefined}>
        {preview?.error
          || (preview && (preview.runs.length > 0
            ? `${t('cron.nextRuns')} ${preview.runs.map((run) => `${formatDay(run, now, t, lang)} ${formatClock(run)}`).join(' · ')}`
            : t('cron.neverRuns')))}
      </p>
    </div>
  );
}
