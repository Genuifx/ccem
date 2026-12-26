import { useEffect, useState } from 'react';
import { MarkdownRenderer } from '@/components/history/MarkdownRenderer';
import { LEAD_QUIET_BUTTON, LEAD_SECTION_TITLE } from '@/components/lead/leadStyles';
import { TaskDot } from '@/components/team/TaskDot';
import { TEAM_QUIET_BUTTON, TeamActions } from '@/components/team/TeamActions';
import {
  boardGroups,
  clock,
  countTasks,
  dotState,
  openInputs,
  resultHeadline,
  taskElapsed,
  taskSession,
  teamElapsed,
} from '@/components/team/teamModel';
import { TeamScene } from '@/components/team/TeamScene';
import { Button } from '@/components/ui/button';
import { ChevronDown, ChevronRight } from '@/lib/lucide-react';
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

/** The card in the conversation shows how far the team is; this list says what each task was and what came of it. */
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
  const [now, setNow] = useState(Date.now);
  const ticking = team.status === 'active' || countTasks(team, 'running') > 0;
  useEffect(() => {
    if (!ticking) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [ticking]);
  const elapsed = teamElapsed(team, now);
  const facts = [
    t(`team.status_${team.status}`),
    total > 0 && t('team.progress', { done: countTasks(team, 'done'), total }),
    elapsed !== null && `${t('team.elapsed')} ${clock(elapsed)}`,
  ].filter(Boolean).join(' · ');
  return (
    <>
      <header className="shrink-0 border-b border-border/40 px-4 pb-3 pt-3.5">
        <h3 className="truncate text-[14px] font-medium leading-5 text-foreground" title={team.name}>{team.name}</h3>
        <p className="truncate text-[12px] leading-[18px] tabular-nums text-muted-foreground">{facts}</p>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {team.note && <p className="px-2 pb-2 pt-1 text-[12px] leading-snug text-[var(--ccem-sys-approval-text)]">{team.note}</p>}
        {boardGroups(team).map(({ status, tasks }) => (
          <section key={status ?? 'all'} className="[&+section]:mt-2">
            {status && (
              <h4 className={cn(LEAD_SECTION_TITLE, 'px-2 pb-1 pt-1.5 tabular-nums')}>
                {t(`team.task_${status}`)} {tasks.length}
              </h4>
            )}
            {tasks.map((task) => (
              <TaskRow key={task.id} team={team} task={task} now={now} onOpen={onOpenSessionLink} t={t} />
            ))}
          </section>
        ))}
        {/* No tasks to list yet: who is there. */}
        {total === 0 && (team.members.length > 0
          ? <div className="px-2 py-2"><TeamScene team={team} onOpen={onOpenSessionLink} /></div>
          : <p className="px-2 py-3 text-[12px] text-muted-foreground">{t('team.empty')}</p>)}
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t border-border/40 px-3 py-2">
        <TeamActions team={team} forgettable><span className="flex-1" /></TeamActions>
      </footer>
    </>
  );
}

const waitText = (ids: string[], t: Translate) =>
  ids.length > 2 ? t('team.waitsForMany', { count: ids.length }) : t('team.waitsFor', { tasks: ids.join(', ') });

/** One target per row: a task with a result unfolds it, any other opens its session. */
function TaskRow({
  team,
  task,
  now,
  onOpen,
  t,
}: {
  team: TeamView;
  task: TeamTask;
  now: number;
  onOpen: (link: string) => void;
  t: Translate;
}) {
  const [unfolded, setUnfolded] = useState(false);
  const link = taskSession(team, task)?.link;
  const state = dotState(team, task);
  // A retry may still carry what its last run said.
  const result = state === 'run' || state === 'ask' ? null : task.result;
  const expanded = unfolded && Boolean(result);
  const owner = task.owner === 'lead' ? t('team.lead') : task.owner;
  const said = state === 'ask'
    ? t('team.activity_approval')
    : task.blocked ? waitText(openInputs(team, task), t) : resultHeadline(result);
  const detail = [owner, !expanded && said].filter(Boolean).join(' · ');
  const elapsed = taskElapsed(task, now);
  const Mark = result ? ChevronDown : ChevronRight;
  const body = (
    <>
      <span role="img" aria-label={t(`team.task_${task.status}`)} title={t(`team.task_${task.status}`)} className="mt-0.5 inline-flex">
        <TaskDot state={state} className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span title={task.title} className={cn('block text-[13px] font-medium leading-5 text-foreground', !expanded && 'truncate')}>
          {task.title}
        </span>
        {detail && (
          <span
            className={cn(
              'line-clamp-2 break-words text-[12px] leading-[18px]',
              state === 'ask' ? 'text-[var(--ccem-sys-approval-text)]' : state === 'fail' ? 'text-destructive' : 'text-muted-foreground',
            )}
          >
            {detail}
          </span>
        )}
      </span>
      <span className="flex h-5 shrink-0 items-center gap-1.5 text-[12px] tabular-nums text-muted-foreground">
        {elapsed !== null && clock(elapsed)}
        {result || link
          ? <Mark className={cn('h-3.5 w-3.5 opacity-60 transition-transform duration-200', expanded && 'rotate-180')} />
          : <span className="w-3.5" />}
      </span>
    </>
  );
  const shape = 'flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left';
  return (
    <div data-testid="team-task" data-task-status={task.status}>
      {result || link ? (
        <button
          type="button"
          aria-expanded={result ? expanded : undefined}
          aria-label={result ? undefined : t('team.openSession', { name: task.title })}
          onClick={() => (result ? setUnfolded(!unfolded) : onOpen(link!))}
          className={cn(shape, 'outline-none transition-colors hover:bg-foreground/[0.04] focus-visible:ring-1 focus-visible:ring-primary/40')}
        >
          {body}
        </button>
      ) : <div className={shape}>{body}</div>}
      {expanded && (
        <div className="pb-2 pl-[34px] pr-2">
          <MarkdownRenderer content={result!} className="team-result" codeTone="reading" />
          {link && (
            <Button variant="ghost" size="sm" className={cn(TEAM_QUIET_BUTTON, '-ml-2.5 mt-1')} aria-label={t('team.openSession', { name: task.title })} onClick={() => onOpen(link)}>
              {t('team.fullSession')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
