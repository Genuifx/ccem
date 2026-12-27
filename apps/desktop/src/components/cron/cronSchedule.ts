/** The schedules the visual editor can express. Anything else stays a raw cron expression. */
export type CronSchedule =
  | { kind: 'interval'; every: number }
  | { kind: 'hourly'; every: number; minute: number }
  | { kind: 'daily'; hour: number; minute: number }
  | { kind: 'weekly'; hour: number; minute: number; days: number[] }
  | { kind: 'monthly'; hour: number; minute: number; day: number };

type Translate = (key: string, params?: Record<string, string | number>) => string;

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

function parseInteger(field: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(field)) return null;
  const value = Number(field);
  return value >= min && value <= max ? value : null;
}

/** `*` is every 1, `*\/n` is every n. */
function parseStep(field: string, max: number): number | null {
  if (field === '*') return 1;
  return field.startsWith('*/') ? parseInteger(field.slice(2), 1, max) : null;
}

function parseWeekdays(field: string): number[] | null {
  const days = new Set<number>();
  for (const part of field.split(',')) {
    const bounds = part.split('-');
    const from = parseInteger(bounds[0], 0, 6);
    const to = bounds.length === 1 ? from : parseInteger(bounds[1], 0, 6);
    if (from === null || to === null || bounds.length > 2 || from > to) return null;
    for (let day = from; day <= to; day += 1) days.add(day);
  }
  return [...days].sort((a, b) => a - b);
}

export function parseCronSchedule(expression: string): CronSchedule | null {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minuteField, hourField, dayField, monthField, weekdayField] = fields;
  // The editor has no month control, so a month restriction must stay raw.
  if (monthField !== '*') return null;
  const everyDay = dayField === '*' && weekdayField === '*';

  if (hourField === '*' && everyDay) {
    const every = parseStep(minuteField, 59);
    if (every !== null) return { kind: 'interval', every };
  }
  const minute = parseInteger(minuteField, 0, 59);
  if (minute === null) return null;
  if (everyDay) {
    const every = parseStep(hourField, 23);
    if (every !== null) return { kind: 'hourly', every, minute };
  }
  const hour = parseInteger(hourField, 0, 23);
  if (hour === null) return null;
  if (everyDay) return { kind: 'daily', hour, minute };
  if (dayField === '*') {
    const days = parseWeekdays(weekdayField);
    return days && { kind: 'weekly', hour, minute, days };
  }
  if (weekdayField !== '*') return null;
  const day = parseInteger(dayField, 1, 31);
  return day === null ? null : { kind: 'monthly', hour, minute, day };
}

function formatWeekdays(days: number[]): string {
  const parts: string[] = [];
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  for (let start = 0; start < sorted.length;) {
    let end = start;
    while (sorted[end + 1] === sorted[end] + 1) end += 1;
    if (end - start >= 2) parts.push(`${sorted[start]}-${sorted[end]}`);
    else parts.push(...sorted.slice(start, end + 1).map(String));
    start = end + 1;
  }
  return parts.join(',');
}

const step = (every: number) => (every === 1 ? '*' : `*/${every}`);

export function formatCronSchedule(schedule: CronSchedule): string {
  switch (schedule.kind) {
    case 'interval': return `${step(schedule.every)} * * * *`;
    case 'hourly': return `${schedule.minute} ${step(schedule.every)} * * *`;
    case 'daily': return `${schedule.minute} ${schedule.hour} * * *`;
    case 'weekly': return `${schedule.minute} ${schedule.hour} * * ${formatWeekdays(schedule.days)}`;
    case 'monthly': return `${schedule.minute} ${schedule.hour} ${schedule.day} * *`;
  }
}

export const pad2 = (value: number) => String(value).padStart(2, '0');

/** Plain-language schedule, falling back to the expression itself. */
export function describeCron(expression: string, t: Translate): string {
  const schedule = parseCronSchedule(expression);
  if (!schedule) return expression;
  if (schedule.kind === 'interval') {
    return schedule.every === 1 ? t('cron.schedEveryMinute') : t('cron.schedEveryMinutes', { n: schedule.every });
  }
  if (schedule.kind === 'hourly') {
    const minute = pad2(schedule.minute);
    return schedule.every === 1 ? t('cron.schedHourly', { minute }) : t('cron.schedEveryHours', { n: schedule.every, minute });
  }
  const time = `${pad2(schedule.hour)}:${pad2(schedule.minute)}`;
  if (schedule.kind === 'daily') return t('cron.schedDaily', { time });
  if (schedule.kind === 'monthly') return t('cron.schedMonthly', { day: schedule.day, time });
  const days = schedule.days.join(',');
  if (days === ALL_DAYS.join(',')) return t('cron.schedDaily', { time });
  if (days === '1,2,3,4,5') return t('cron.schedWeekdays', { time });
  if (days === '0,6') return t('cron.schedWeekends', { time });
  // Read Monday first, Sunday last.
  const names = [...schedule.days].sort((a, b) => (a || 7) - (b || 7)).map((day) => t(`cron.weekday_${day}`));
  return t('cron.schedWeekly', { days: names.join(t('cron.listSeparator')), time });
}

/**
 * How many upcoming runs cover the next 12 hours. Kept tight because the
 * backend finds them by scanning minute by minute.
 */
export function upcomingRunCount(expression: string): number {
  const [minuteField = '', hourField = ''] = expression.trim().split(/\s+/);
  if (!/^\d+$/.test(minuteField)) return 144;
  return /^\d+$/.test(hourField) ? 1 : 13;
}
