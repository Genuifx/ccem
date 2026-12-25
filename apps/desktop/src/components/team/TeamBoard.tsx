import { useEffect, useState } from 'react';
import { LEAD_QUIET_BUTTON } from '@/components/lead/leadStyles';
import { TaskDot } from '@/components/team/TaskDot';
import { TeamActions } from '@/components/team/TeamActions';
import {
  boardTasks,
  countTasks,
  dotState,
  openInputs,
  sessionActivity,
  taskSession,
} from '@/components/team/teamModel';
import { TeamScene } from '@/components/team/TeamScene';
import { ChevronRight } from '@/lib/lucide-react';
import { getTeams } from '@/lib/team-ipc';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import type { TeamTask, TeamView } from '@/types/team';

/** Members work without a team event: an open board looks for itself. */
const REFRESH_MS = 2_000;

interface TeamBoardProps {
  teams: TeamView[];
  initialTeamId: string;
  onOpenSessionLink: (link: string) => void;
}

export function TeamBoard({ teams, initialTeamId, onOpenSessionLink }: TeamBoardProps) {
  const { t } = useLocale();
  const [teamId, setTeamId] = useState(initialTeamId);
  const [fresh, setFresh] = useState<TeamView[] | null>(null);

  // A new list from the backend event is newer than the last poll.
  useEffect(() => setFresh(null), [teams]);
  useEffect(() => {
    let disposed = false;
    const refresh = () => {
      getTeams().then((next) => !disposed && setFresh(next)).catch(() => {});
    };
    refresh();
    const timer = window.setInterval(refresh, REFRESH_MS);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, []);

  const own = teams.map((team) => fresh?.find((item) => item.id === team.id) ?? team);
  const team = own.find((item) => item.id === teamId) ?? own[0];
  if (!team) return null;

  return (
    <>
      {own.length > 1 && (
        <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-border/40 px-2 py-1.5">
          {own.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={item.id === team.id}
              onClick={() => setTeamId(item.id)}
              className={cn(
                'max-w-[140px] shrink-0 truncate rounded-lg px-2 py-1 text-[12px] transition-colors',
                item.id === team.id
                  ? 'bg-foreground/[0.07] font-medium text-foreground'
                  : LEAD_QUIET_BUTTON,
              )}
            >
              {item.name}
            </button>
          ))}
        </div>
      )}
      <Board key={team.id} team={team} onOpenSessionLink={onOpenSessionLink} t={t} />
    </>
  );
}

type Translate = ReturnType<typeof useLocale>['t'];

function Board({
  team,
  onOpenSessionLink,
  t,
}: {
  team: TeamView;
  onOpenSessionLink: (link: string) => void;
  t: Translate;
}) {
  const total = team.tasks.length;
  const facts = [
    t(`team.status_${team.status}`),
    ...(['running', 'failed', 'skipped'] as const)
      .map((status) => [status, countTasks(team, status)] as const)
      .filter(([, count]) => count > 0)
      .map(([status, count]) => `${t(`team.task_${status}`)} ${count}`),
  ].join(' · ');
  return (
    <>
      <header className="shrink-0 border-b border-border/40 px-4 pb-4 pt-3.5">
        <h3 className="truncate text-[14px] font-medium leading-5 text-foreground" title={team.name}>{team.name}</h3>
        <p className="mb-4 truncate text-[12px] leading-[18px] tabular-nums text-muted-foreground">{facts}</p>
        <TeamScene team={team} onOpen={onOpenSessionLink} />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {team.note && <p className="px-2 pb-2 pt-1 text-[12px] leading-snug text-[var(--ccem-sys-approval-text)]">{team.note}</p>}
        {boardTasks(team).map((task) => (
          <TaskRow key={task.id} team={team} task={task} onOpen={onOpenSessionLink} t={t} />
        ))}
        {total === 0 && team.members.length === 0 && (
          <p className="px-2 py-3 text-[12px] text-muted-foreground">{t('team.empty')}</p>
        )}
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t border-border/40 px-3 py-2">
        <TeamActions team={team} forgettable><span className="flex-1" /></TeamActions>
      </footer>
    </>
  );
}

const waitText = (ids: string[], t: Translate) =>
  ids.length > 2 ? t('team.waitsForMany', { count: ids.length }) : t('team.waitsFor', { tasks: ids.join(', ') });

function TaskRow({
  team,
  task,
  onOpen,
  t,
}: {
  team: TeamView;
  task: TeamTask;
  onOpen: (link: string) => void;
  t: Translate;
}) {
  const [expanded, setExpanded] = useState(false);
  const session = taskSession(team, task);
  const waiting = task.worker !== null && sessionActivity(task.worker) === 'approval';
  const hint = waiting
    ? t('team.activity_approval')
    : task.blocked
      ? waitText(openInputs(team, task), t)
      : task.owner === 'lead' ? t('team.lead') : task.owner ?? '';
  const settledQuietly = task.status === 'done' || task.status === 'skipped' || task.status === 'cancelled';
  return (
    <div data-testid="team-task" data-task-status={task.status} className="group/task rounded-lg transition-colors hover:bg-foreground/[0.04]">
      <div className="flex min-h-8 items-center gap-1 pl-2 pr-1">
        <button
          type="button"
          aria-expanded={task.result ? expanded : undefined}
          onClick={() => task.result && setExpanded(!expanded)}
          className={cn('flex min-w-0 flex-1 items-center gap-2.5 py-1 text-left', !task.result && 'cursor-default')}
        >
          <span role="img" aria-label={t(`team.task_${task.status}`)} title={t(`team.task_${task.status}`)} className="inline-flex">
            <TaskDot state={dotState(team, task)} className="h-4 w-4" />
          </span>
          <span
            title={task.title}
            className={cn(
              'min-w-0 flex-1 text-[13px] leading-snug',
              expanded ? 'whitespace-normal' : 'truncate',
              settledQuietly ? 'text-muted-foreground' : 'text-foreground',
            )}
          >
            {task.title}
          </span>
          {hint && (
            <span className={cn('max-w-[110px] shrink-0 truncate text-[11px]', waiting ? 'font-medium text-[var(--ccem-sys-approval-text)]' : 'text-muted-foreground')}>
              {hint}
            </span>
          )}
        </button>
        {session?.link ? (
          <button
            type="button"
            aria-label={t('team.openSession', { name: task.title })}
            title={t('team.openSession', { name: task.title })}
            onClick={() => onOpen(session.link)}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground/60 transition-colors hover:bg-foreground/[0.07] hover:text-foreground"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        ) : (
          <span className="w-6 shrink-0" />
        )}
      </div>
      {expanded && task.result && (
        <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words pb-2 pl-[34px] pr-3 text-[12px] leading-relaxed text-muted-foreground">
          {task.result}
        </p>
      )}
    </div>
  );
}
