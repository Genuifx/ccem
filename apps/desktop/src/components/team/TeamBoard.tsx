import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { LEAD_QUIET_BUTTON, LEAD_SECTION_TITLE } from '@/components/lead/leadStyles';
import {
  boardTasks,
  countTasks,
  isTeamOpen,
  sessionActivity,
  taskSession,
  type SessionActivity,
} from '@/components/team/teamModel';
import { Button } from '@/components/ui/button';
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Circle,
  Loader2,
  Lock,
  Pause,
  XCircle,
} from '@/lib/lucide-react';
import { closeTeam, forgetTeam, getTeams, resumeSwarm } from '@/lib/team-ipc';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import type { TeamMember, TeamTask, TeamTaskStatus, TeamView } from '@/types/team';

/** Members work without a team event: an open board looks for itself. */
const REFRESH_MS = 2_000;

const TASK_TONE: Record<TeamTaskStatus, string> = {
  pending: 'bg-foreground/[0.09]',
  running: 'bg-primary animate-pulse motion-reduce:animate-none',
  done: 'bg-success',
  failed: 'bg-destructive',
  interrupted: 'bg-warning',
  skipped: 'bg-foreground/20',
  cancelled: 'bg-foreground/20',
};

const ACTIVITY_TONE: Record<SessionActivity, string> = {
  working: 'bg-primary animate-pulse motion-reduce:animate-none',
  approval: 'bg-warning',
  error: 'bg-destructive',
  idle: 'bg-foreground/25',
  gone: 'bg-foreground/10',
};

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
  const done = countTasks(team, 'done');
  const total = team.tasks.length;
  return (
    <>
      <header className="shrink-0 px-4 pb-3 pt-3.5">
        <div className="flex items-baseline gap-2">
          <h3 className="min-w-0 flex-1 truncate text-[14px] font-semibold text-foreground" title={team.name}>
            {team.name}
          </h3>
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {t(`team.mode_${team.mode}`)} · {t(`team.status_${team.status}`)}
          </span>
        </div>
        {total > 0 && (
          <>
            <TaskStrip tasks={team.tasks} />
            <p className="mt-1.5 text-[11px] tabular-nums text-muted-foreground">
              {[
                t('team.progress', { done, total }),
                ...(['running', 'failed', 'skipped'] as const)
                  .map((status) => [status, countTasks(team, status)] as const)
                  .filter(([, count]) => count > 0)
                  .map(([status, count]) => `${t(`team.task_${status}`)} ${count}`),
              ].join(' · ')}
            </p>
          </>
        )}
        {team.note && <p className="mt-2 text-[12px] leading-snug text-[var(--ccem-sys-approval-text)]">{team.note}</p>}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {team.members.length > 0 && (
          <section>
            <h4 className={cn(LEAD_SECTION_TITLE, 'px-2 pb-1')}>{t('team.members')}</h4>
            {team.members.map((member) => (
              <MemberRow key={member.name} member={member} onOpen={onOpenSessionLink} t={t} />
            ))}
          </section>
        )}
        {total > 0 && (
          <section className={cn(team.members.length > 0 && 'mt-2')}>
            {team.members.length > 0 && (
              <h4 className={cn(LEAD_SECTION_TITLE, 'px-2 pb-1')}>{t('team.tasks')}</h4>
            )}
            {boardTasks(team).map((task) => (
              <TaskRow key={task.id} team={team} task={task} onOpen={onOpenSessionLink} t={t} />
            ))}
          </section>
        )}
        {total === 0 && team.members.length === 0 && (
          <p className="px-2 py-3 text-[12px] text-muted-foreground">{t('team.empty')}</p>
        )}
      </div>
      <Actions team={team} t={t} />
    </>
  );
}

/** One cell per task in board order, so a long swarm still reads as one shape. */
function TaskStrip({ tasks }: { tasks: TeamTask[] }) {
  return (
    <div aria-hidden className={cn('mt-2.5 flex h-1.5 overflow-hidden rounded-full', tasks.length <= 40 && 'gap-[2px]')}>
      {tasks.map((task) => (
        <span key={task.id} className={cn('min-w-0 flex-1 transition-colors duration-300', TASK_TONE[task.status])} />
      ))}
    </div>
  );
}

function MemberRow({ member, onOpen, t }: { member: TeamMember; onOpen: (link: string) => void; t: Translate }) {
  const activity = sessionActivity(member.session);
  const model = member.session.model ?? member.session.envName ?? member.session.provider;
  return (
    <button
      type="button"
      data-testid="team-member"
      onClick={() => onOpen(member.session.link)}
      disabled={!member.session.link}
      className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2 text-left transition-colors hover:bg-foreground/[0.05] disabled:pointer-events-none"
    >
      <span aria-hidden className="flex h-4 w-4 shrink-0 items-center justify-center">
        <span className={cn('h-2 w-2 rounded-full', ACTIVITY_TONE[activity])} />
      </span>
      <span className="min-w-0 shrink truncate text-[13px] font-medium text-foreground">{member.name}</span>
      <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{model}</span>
      <span className={cn('shrink-0 text-[11px]', activity === 'approval' ? 'font-medium text-[var(--ccem-sys-approval-text)]' : 'text-muted-foreground')}>
        {t(`team.activity_${activity}`)}
      </span>
    </button>
  );
}

function TaskIcon({ task }: { task: TeamTask }) {
  const size = 'h-4 w-4 shrink-0';
  switch (task.status) {
    case 'running':
      return <Loader2 className={cn(size, 'animate-spin text-primary motion-reduce:animate-none')} />;
    case 'done':
      return <CheckCircle2 className={cn(size, 'text-success')} />;
    case 'failed':
      return <AlertCircle className={cn(size, 'text-destructive')} />;
    case 'interrupted':
      return <Pause className={cn(size, 'text-warning')} />;
    case 'skipped':
    case 'cancelled':
      return <XCircle className={cn(size, 'text-muted-foreground/60')} />;
    default:
      return task.blocked
        ? <Lock className={cn(size, 'text-muted-foreground/60')} />
        : <Circle className={cn(size, 'text-muted-foreground/60')} />;
  }
}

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
      ? t('team.waitsFor', { tasks: (task.after ?? []).join(', ') })
      : task.owner ?? '';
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
            <TaskIcon task={task} />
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

function Actions({ team, t }: { team: TeamView; t: Translate }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = (action: () => Promise<void>) => {
    setBusy(true);
    action()
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        setBusy(false);
        setConfirming(false);
      });
  };
  const retry = countTasks(team, 'failed', 'skipped');
  const waiting = countTasks(team, 'pending', 'interrupted');
  const quiet = cn('h-7 rounded-lg px-2.5 text-[12px]', LEAD_QUIET_BUTTON);
  const primary = 'h-7 rounded-lg px-3 text-[12px]';

  if (confirming) {
    return (
      <footer className="flex shrink-0 items-center gap-2 border-t border-border/40 px-3 py-2">
        <span className="min-w-0 flex-1 text-[12px] text-foreground">{t('team.stopConfirm')}</span>
        <Button variant="ghost" size="sm" className={quiet} disabled={busy} onClick={() => setConfirming(false)}>
          {t('team.keep')}
        </Button>
        <Button variant="destructive" size="sm" className={primary} disabled={busy} onClick={() => run(() => closeTeam(team.id))}>
          {t('team.stop')}
        </Button>
      </footer>
    );
  }
  return (
    <footer className="flex shrink-0 items-center gap-2 border-t border-border/40 px-3 py-2">
      {isTeamOpen(team) ? (
        <Button variant="ghost" size="sm" className={quiet} onClick={() => setConfirming(true)}>
          {t(team.mode === 'swarm' ? 'team.stopSwarm' : 'team.stopTeam')}
        </Button>
      ) : (
        <Button variant="ghost" size="sm" className={quiet} disabled={busy} onClick={() => run(() => forgetTeam(team.id))}>
          {t('team.forget')}
        </Button>
      )}
      <span className="flex-1" />
      {team.mode === 'swarm' && retry > 0 && (team.status === 'paused' || team.status === 'finished') && (
        <Button
          variant={waiting > 0 ? 'ghost' : 'default'}
          size="sm"
          className={waiting > 0 ? quiet : primary}
          disabled={busy}
          onClick={() => run(() => resumeSwarm(team.id, true))}
        >
          {t('team.retry', { count: retry })}
        </Button>
      )}
      {team.status === 'paused' && waiting > 0 && (
        <Button size="sm" className={primary} disabled={busy} onClick={() => run(() => resumeSwarm(team.id, false))}>
          {t('team.resume', { count: waiting })}
        </Button>
      )}
    </footer>
  );
}
