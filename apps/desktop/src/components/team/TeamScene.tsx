import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ModelIcon, resolveIcon } from '@/components/history/ModelIcon';
import {
  countTasks,
  crewRows,
  dotState,
  latestDone,
  sessionActivity,
  taskSession,
  type CrewRow,
  type DotState,
} from '@/components/team/teamModel';
import { resolveEnvironmentIconHint } from '@/components/workspace/sessionTreeIcons';
import { shouldReduceMotion } from '@/lib/gsapMotion';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import { useAppStore } from '@/store';
import type { TeamSession, TeamTask, TeamView } from '@/types/team';
import { SettleText } from './SettleText';
import { TaskDot } from './TaskDot';

const PLATFORM_ICON: Record<TeamSession['provider'], string> = { agy: 'antigravity', codex: 'codex', claude: 'claude' };

/** Whose model a session runs, as an icon hint. */
function useModelHint(session: TeamSession | null): string | undefined {
  const environment = useAppStore((state) =>
    session?.provider === 'claude' ? state.environments.find((item) => item.name === session.envName) : undefined);
  if (!session) return undefined;
  return [session.model, environment && resolveEnvironmentIconHint(environment), session.provider === 'claude' ? session.envName : null]
    .find((value): value is string => Boolean(value && resolveIcon(value))) ?? PLATFORM_ICON[session.provider];
}

const LAG_STEP_MS = 70;
const LAG_MAX_MS = 1_400;

/** The backend reports in batches: gives each dot that changed its own moment. */
function useLags(tasks: TeamTask[], states: DotState[]): ReadonlyMap<string, number> {
  const before = useRef<ReadonlyMap<string, DotState> | null>(null);
  const signature = states.join();
  const lags = useMemo(() => {
    const changed = before.current
      ? tasks.filter((task, index) => before.current!.has(task.id) && before.current!.get(task.id) !== states[index])
      : [];
    const step = Math.min(LAG_STEP_MS, LAG_MAX_MS / Math.max(1, changed.length));
    return new Map(changed.map((task, index) => [task.id, Math.round(index * step)]));
    // The signature stands for both arrays: polls hand over equal copies.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
  useEffect(() => {
    before.current = new Map(tasks.map((task, index) => [task.id, states[index]!]));
  });
  return lags;
}

/** One wave over the dots at the moment the last task gets done. */
function useFinale(allDone: boolean, columns: () => number) {
  const ref = useRef<HTMLDivElement>(null);
  const was = useRef(allDone);
  useEffect(() => {
    const now = allDone && !was.current;
    was.current = allDone;
    if (!now || shouldReduceMotion()) return;
    const across = columns();
    ref.current!.querySelectorAll('.task-dot').forEach((dot, index) => {
      dot.animate([{ transform: 'none' }, { transform: 'scale(1.28)' }, { transform: 'none' }], {
        duration: 460,
        delay: 500 + (index % across + Math.floor(index / across) * 2) * 24,
        easing: 'ease-in-out',
      });
    });
  }, [allDone, columns]);
  return ref;
}

interface TeamSceneProps {
  team: TeamView;
  /** Just formed: its parts arrive one after another. */
  fresh?: boolean;
  onOpen: (link: string) => void;
}

/** How many tasks are done, beside a dot for every one of them. */
export function TeamScene({ team, fresh, onOpen }: TeamSceneProps) {
  const { t } = useLocale();
  const total = team.tasks.length;
  const count = String(total > 0 ? countTasks(team, 'done') : team.members.length);
  const empty = total === 0 && team.members.length === 0;
  return (
    <div className="team-scene" data-mode={team.mode}>
      <div className="team-scene-count">
        <p aria-hidden className="team-numeral" data-digits={count.length}>
          {[...count].map((digit, at) => (
            <SettleText key={count.length - at} text={digit} rise={0.16} duration={380} className="inline-block" />
          ))}
        </p>
        <p className="mt-3 text-[12px] leading-4 text-muted-foreground">
          <span className="sr-only">{total > 0 ? t('team.progress', { done: count, total }) : ''}</span>
          <span aria-hidden={total > 0}>{total > 0 ? t('team.ofTasks', { count: total }) : t('team.membersCount')}</span>
        </p>
      </div>
      {empty ? (
        <div className="team-enter flex h-9 min-w-0 flex-1 items-center gap-2 text-[13px] text-foreground">
          <TaskDot state="run" className="h-4 w-4" />
          <span className="team-glint">{t('team.forming')}</span>
        </div>
      ) : team.mode === 'swarm'
        ? <Matrix team={team} fresh={fresh} onOpen={onOpen} />
        : <Crew team={team} fresh={fresh} onOpen={onOpen} />}
    </div>
  );
}

const MAX_ROW_DOTS = 10;
const oneAcross = () => MAX_ROW_DOTS;

function Crew({ team, fresh, onOpen }: TeamSceneProps) {
  const rows = crewRows(team);
  const states = team.tasks.map((task) => dotState(team, task));
  const lags = useLags(team.tasks, states);
  const ref = useFinale(states.length > 0 && states.every((state) => state === 'done'), oneAcross);
  // A row that joins later arrives on its own; a row read back from history is just there.
  const seen = useRef(false);
  useEffect(() => {
    seen.current = true;
  }, []);
  return (
    <div ref={ref} className="min-w-0 flex-1">
      {rows.map((row, at) => (
        <Mate key={row.name} team={team} row={row} at={at} arrives={Boolean(fresh) || seen.current} lags={lags} onOpen={onOpen} />
      ))}
    </div>
  );
}

function Mate({ team, row, at, arrives, lags, onOpen }: {
  team: TeamView;
  row: CrewRow;
  at: number;
  arrives: boolean;
  lags: ReadonlyMap<string, number>;
  onOpen: (link: string) => void;
}) {
  const { t } = useLocale();
  const hint = useModelHint(row.session);
  // Whether it arrives is settled once: a later render must not replay it.
  const [enter] = useState(arrives);
  const activity = row.session ? sessionActivity(row.session) : null;
  const current = row.tasks.find((task) => task.status === 'running');
  const waiting = row.tasks.find((task) => task.status === 'pending');
  const last = latestDone(row.tasks);
  const name = row.isLead ? t('team.lead') : row.name;
  const asks = !row.isLead && activity === 'approval';
  const works = Boolean(current) || (!row.isLead && activity === 'working');
  const words = asks
    ? t('team.activity_approval')
    : activity === 'error' ? t('team.activity_error')
      : current ? current.title
        : works ? t('team.activity_working')
          : waiting ? (waiting.blocked ? t('team.nextWaits', { task: waiting.title }) : t('team.next', { task: waiting.title }))
            : last ? last.title : row.isLead ? '' : activity ? t(`team.activity_${activity}`) : t('team.notStarted');
  const from = Math.max(0, Math.min(row.tasks.length - MAX_ROW_DOTS, row.tasks.findIndex((task) => task.status !== 'done') - 4));
  const dots = row.tasks.length > MAX_ROW_DOTS ? row.tasks.slice(from, from + MAX_ROW_DOTS) : row.tasks;
  const link = row.isLead ? null : row.session?.link;
  const body = (
    <>
      <span className="team-mate-mark">
        {row.session ? <ModelIcon model={hint} size={12} disableContrastBg /> : null}
      </span>
      <span className={cn('max-w-[45%] shrink-0 truncate font-medium', activity ? 'text-foreground' : 'text-muted-foreground')}>{name}</span>
      <SettleText
        text={words}
        className={cn(
          'min-w-0 truncate',
          asks ? 'font-medium text-[var(--ccem-sys-approval-text)]'
            : activity === 'error' ? 'text-destructive'
              : works ? 'team-glint text-foreground' : 'text-muted-foreground',
        )}
      />
      <span className="ml-auto flex shrink-0 gap-1.5 pl-2">
        {dots.map((task) => (
          <span key={task.id} title={`${task.title} · ${t(`team.task_${task.status}`)}`} className="inline-flex">
            <TaskDot state={dotState(team, task)} lag={lags.get(task.id)} className="h-4 w-4" />
          </span>
        ))}
      </span>
    </>
  );
  const shape = cn('team-mate', enter && 'team-enter');
  const style = { '--enter-lag': `${enter ? at * 85 : 0}ms` } as CSSProperties;
  if (!link) return <div data-testid="team-mate" data-seat={row.name} data-lead={row.isLead || undefined} className={shape} style={style}>{body}</div>;
  return (
    <button
      type="button"
      data-testid="team-mate"
      data-seat={row.name}
      data-activity={activity}
      aria-label={`${t('team.openSession', { name })} · ${words}`}
      onClick={() => onOpen(link)}
      className={cn(shape, 'outline-none')}
      style={style}
    >
      {body}
    </button>
  );
}

function Matrix({ team, fresh, onOpen }: TeamSceneProps) {
  const { t } = useLocale();
  const [over, setOver] = useState<string | null>(null);
  const [enter] = useState(Boolean(fresh));
  const states = team.tasks.map((task) => dotState(team, task));
  const lags = useLags(team.tasks, states);
  const grid = useRef<HTMLDivElement>(null);
  const [columns] = useState(() => () =>
    Math.max(1, grid.current ? getComputedStyle(grid.current).gridTemplateColumns.split(' ').length : 1));
  const ref = useFinale(states.length > 0 && states.every((state) => state === 'done'), columns);

  const pointed = team.tasks.find((task) => task.id === over);
  const asking = team.tasks.find((_, index) => states[index] === 'ask');
  const told = pointed ?? asking ?? team.tasks.find((task) => task.status === 'failed' && team.status !== 'closed') ?? latestDone(team.tasks);
  const toldState = told ? states[team.tasks.indexOf(told)]! : null;
  const toldLink = told && taskSession(team, told)?.link;
  const words = told
    ? `${told.title} · ${toldState === 'ask' ? t('team.activity_approval') : t(`team.task_${told.status}`)}`
    : t('team.firstResult');
  const tone = toldState === 'ask' ? 'font-medium text-[var(--ccem-sys-approval-text)]' : toldState === 'fail' ? 'text-destructive' : 'text-muted-foreground';
  return (
    <div ref={ref} className="min-w-0 flex-1">
      <div
        ref={grid}
        role="group"
        aria-label={t('team.progress', { done: countTasks(team, 'done'), total: team.tasks.length })}
        className="team-matrix"
        data-few={team.tasks.length <= 24 || undefined}
        onMouseLeave={() => setOver(null)}
      >
        {team.tasks.map((task, index) => {
          const link = taskSession(team, task)?.link;
          return (
            <button
              key={task.id}
              type="button"
              // Two hundred tab stops help nobody: the task list opens the same sessions.
              tabIndex={-1}
              data-testid="team-dot"
              data-task-status={task.status}
              aria-label={`${task.title} · ${t(`team.task_${task.status}`)}`}
              onMouseEnter={() => setOver(task.id)}
              onClick={() => link && onOpen(link)}
              className={cn('team-matrix-cell', enter && 'team-enter', !link && 'cursor-default')}
              style={{ '--enter-lag': `${enter ? (index % 20 + Math.floor(index / 20) * 2) * 14 : 0}ms` } as CSSProperties}
            >
              <TaskDot state={states[index]!} mini lag={lags.get(task.id)} />
            </button>
          );
        })}
      </div>
      {!pointed && toldLink && (toldState === 'ask' || toldState === 'fail') ? (
        <button
          type="button"
          data-testid="team-asking"
          onClick={() => onOpen(toldLink)}
          className={cn('mt-2.5 block max-w-full truncate rounded text-left text-[12px] leading-[18px] outline-none hover:underline focus-visible:ring-1 focus-visible:ring-primary/40', tone)}
        >
          {words}
        </button>
      ) : (
        <p className="mt-2.5 truncate text-[12px] leading-[18px]"><SettleText key={over ? 'over' : 'last'} text={words} className={tone} /></p>
      )}
    </div>
  );
}
