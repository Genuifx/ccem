import type { CronTask, CronTaskRun } from '@/store';
import { pad2 } from './cronSchedule';

type Translate = (key: string, params?: Record<string, string | number>) => string;

const localeTag = (lang: string) => (lang === 'zh' ? 'zh-CN' : 'en-US');

export function formatDuration(ms?: number | null) {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  const parts: [number, string][] = [
    [Math.floor(seconds / 3600), 'h'],
    [Math.floor((seconds % 3600) / 60), 'm'],
    [seconds % 60, 's'],
  ];
  return parts.filter(([value]) => value > 0).slice(0, 2).map(([value, unit]) => `${value}${unit}`).join(' ');
}

/** 24-hour clock everywhere, to match cron. */
export function formatClock(time: number | string) {
  const date = new Date(time);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function formatDay(time: number | string, now: number, t: Translate, lang: string) {
  const date = new Date(time);
  const offset = Math.round((new Date(time).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  if (offset === 0) return t('cron.dayToday');
  if (offset === 1) return t('cron.dayTomorrow');
  if (offset === -1) return t('cron.dayYesterday');
  return new Intl.DateTimeFormat(localeTag(lang), {
    month: 'short', day: 'numeric', weekday: 'short',
    ...(date.getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}),
  }).format(date);
}

export function formatRelative(time: number | string, now: number, t: Translate, lang: string) {
  const minutes = Math.round((new Date(time).getTime() - now) / 60_000);
  if (Math.abs(minutes) < 1) return t(minutes < 0 || new Date(time).getTime() < now ? 'cron.relativeJustNow' : 'cron.relativeUnder1Min');
  const format = new Intl.RelativeTimeFormat(localeTag(lang), { numeric: 'always' });
  // Match the spacing between digits and Chinese used across the app.
  const relative = (value: number, unit: Intl.RelativeTimeFormatUnit) => format.format(value, unit).replace(/(\d)(?=[\u4e00-\u9fff])/, '$1 ');
  if (Math.abs(minutes) < 60) return relative(minutes, 'minute');
  if (Math.abs(minutes) < 1440) return relative(Math.round(minutes / 60), 'hour');
  return relative(Math.round(minutes / 1440), 'day');
}

export const runTime = (run: CronTaskRun) => new Date(run.startedAt).getTime();
export const isFailedRun = (run: CronTaskRun) => run.status !== 'success' && run.status !== 'running';

/** The last line a failed run printed, which usually names the cause. */
export function failureExcerpt(run: CronTaskRun): string {
  if (!isFailedRun(run)) return '';
  const lines = (run.stderr?.trim() || run.stdout?.trim() || '').split('\n').filter((line) => line.trim());
  return lines[lines.length - 1]?.trim().slice(0, 200) ?? '';
}

/** Mirrors resolve_execution_profile in cron.rs. */
const PROFILE_BUDGET = { conservative: 0.5, standard: 2, autonomous: 5 };

export function formatBudget(task: CronTask) {
  return `$${(task.maxBudgetUsd ?? PROFILE_BUDGET[task.executionProfile] ?? PROFILE_BUDGET.conservative).toFixed(2)}`;
}
