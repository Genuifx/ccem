import type { CronTask, CronTaskRun } from '@/store';
import { runTime } from './cronFormat';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const HALF_WINDOW = 12 * HOUR;
export const ECHO_DAYS = 5;

export interface TrackMark {
  key: string;
  task: CronTask;
  start: number;
  /** Percent of the track. */
  left: number;
  width: number;
  run?: CronTaskRun;
  /** 0 is on the track; n is the same time of day, n days earlier. */
  daysAgo: number;
}

export const trackPosition = (time: number, now: number) => ((time - now + HALF_WINDOW) / (2 * HALF_WINDOW)) * 100;

/** Same wall-clock time `days` later, so that a DST change does not shift the traces. */
function shiftDays(time: number, days: number) {
  const date = new Date(time);
  date.setDate(date.getDate() + days);
  return date.getTime();
}

/** What is on the track (twelve hours either side of now), and the traces earlier days left under it. */
export function buildTrack(tasks: CronTask[], runs: Record<string, CronTaskRun[]>, nextRuns: Record<string, string[]>, now: number) {
  const marks: TrackMark[] = [];
  const echoes: TrackMark[] = [];
  for (const task of tasks) {
    for (const run of runs[task.id] ?? []) {
      const start = runTime(run);
      if (!(start <= now)) continue;
      const end = run.finishedAt ? new Date(run.finishedAt).getTime() : run.status === 'running' ? now : start;
      if (end > now - HALF_WINDOW) {
        const left = Math.max(0, trackPosition(start, now));
        marks.push({ key: run.id, task, run, start, left, width: Math.max(0, trackPosition(Math.min(end, now), now) - left), daysAgo: 0 });
        continue;
      }
      const daysAgo = Math.ceil((now - HALF_WINDOW - start) / DAY);
      if (daysAgo > ECHO_DAYS) continue;
      const left = Math.min(100, Math.max(0, trackPosition(shiftDays(start, daysAgo), now)));
      echoes.push({ key: run.id, task, run, start, left, width: Math.min(100 - left, ((end - start) / (2 * HALF_WINDOW)) * 100), daysAgo });
    }
    let previous = -Infinity;
    for (const iso of task.enabled ? nextRuns[task.id] ?? [] : []) {
      const start = new Date(iso).getTime();
      const left = trackPosition(start, now);
      // Frequent tasks collapse into evenly spaced marks instead of a solid smear.
      if (start <= now || left > 99.5 || left - previous < 1) continue;
      previous = left;
      marks.push({ key: `${task.id}:${start}`, task, start, left, width: 0, daysAgo: 0 });
    }
  }
  marks.sort((a, b) => a.start - b.start);
  return { marks, echoes };
}

export interface TrackLabel {
  mark: TrackMark;
  lane: number;
  width: number;
  /** Reads toward the stem from its left, where the right side is crowded. */
  flipped: boolean;
}

const MAX_LANES = 5;
/** Space right of the track, so names near its end stay readable. */
export const LABEL_GUTTER = 72;
const MIN_LABEL = 56;
const LABEL_GAP = 12;
const FREQUENT = 4;

const textWidth = (text: string) => [...text].reduce((sum, char) => sum + (char.charCodeAt(0) > 0x2e7f ? 11.5 : 6.8), 0);

/**
 * Names stand on stems above the track. Working from the right, each name goes
 * above every stem it would run across, so a cluster steps down toward the
 * track and no stem ever cuts through a name. `marks` are in time order.
 */
export function placeLabels(marks: TrackMark[], trackWidth: number): TrackLabel[] {
  if (!trackWidth) return [];
  const perTask = new Map<string, TrackMark[]>();
  for (const mark of marks) perTask.set(mark.task.id, [...(perTask.get(mark.task.id) ?? []), mark]);
  // A task that runs all day is named once, at its live or next run.
  const named = marks.filter((mark) => {
    const own = perTask.get(mark.task.id)!;
    return own.length < FREQUENT || mark === (own.find((item) => item.run?.status === 'running') ?? own.find((item) => !item.run) ?? own[own.length - 1]);
  });
  const placed: (TrackLabel & { edge: number })[] = [];
  const stems = named.map((mark) => (mark.left / 100) * trackWidth);
  for (let index = named.length - 1; index >= 0; index -= 1) {
    const mark = named[index];
    const x = stems[index];
    const wanted = Math.min(180, textWidth(mark.task.name) + 4);
    let best: { lane: number; room: number } | null = null;
    for (let lane = 0; lane < MAX_LANES; lane += 1) {
      const room = Math.min(trackWidth + LABEL_GUTTER - x, ...placed.filter((item) => item.lane >= lane).map((item) => item.edge - x - LABEL_GAP));
      if (!best || room > best.room) best = { lane, room };
      if (room >= wanted) break;
    }
    if (best && best.room >= Math.min(wanted, MIN_LABEL)) {
      placed.push({ mark, edge: x, lane: best.lane, width: Math.min(wanted, best.room), flipped: false });
    } else if (x - wanted - LABEL_GAP > (stems[index - 1] ?? 0)) {
      placed.push({ mark, edge: x - wanted, lane: 0, width: wanted, flipped: true });
    }
  }
  return placed;
}
