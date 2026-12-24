import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { LeadAvatar } from '@/components/lead/LeadAvatar';
import { LEAD_QUIET_BUTTON } from '@/components/lead/leadStyles';
import {
  boardTasks,
  countTasks,
  isTeamOpen,
  openInputs,
  sessionActivity,
  taskSession,
  teamCheers,
} from '@/components/team/teamModel';
import { SwarmHive } from '@/components/team/SwarmHive';
import { TeamBench } from '@/components/team/TeamBench';
import { TeamCritter } from '@/components/team/TeamCritter';
import { critterFor } from '@/components/team/critters';
import { Button } from '@/components/ui/button';
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Circle,
  Lock,
  Pause,
  XCircle,
} from '@/lib/lucide-react';
import { closeTeam, forgetTeam, getTeams, resumeSwarm } from '@/lib/team-ipc';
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
  const [over, setOver] = useState<TeamTask | null>(null);
  const done = countTasks(team, 'done');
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
      <header className="team-room relative shrink-0 overflow-hidden" data-mode={team.mode}>
        <div className="pointer-events-none absolute inset-x-5 top-4 z-10 flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-[15px] font-semibold leading-5 text-foreground" title={team.name}>{team.name}</h3>
            <p className="truncate text-[12px] leading-5 tabular-nums text-foreground/60">
              {over ? `${over.title} · ${t(`team.task_${over.status}`)}` : facts}
            </p>
          </div>
          {total > 0 && (
            <p aria-label={t('team.progress', { done, total })} className="shrink-0 text-[34px] font-semibold leading-none tracking-[-0.04em] tabular-nums text-foreground">
              {done}<span className="ml-0.5 text-[15px] font-medium tracking-normal text-foreground/45">/{total}</span>
            </p>
          )}
        </div>
        {team.mode === 'swarm' ? (
          <SwarmHive
            tasks={team.tasks}
            shape="comb"
            onHover={setOver}
            canPick={(task) => Boolean(taskSession(team, task)?.link)}
            onPick={(task) => onOpenSessionLink(taskSession(team, task)!.link)}
            className="mt-[46px] h-[236px] w-full"
          />
        ) : <Room team={team} onOpen={onOpenSessionLink} t={t} />}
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
      <Actions team={team} t={t} />
    </>
  );
}

/** Everyone at one desk, as wide as the team is. */
function Room({ team, onOpen, t }: { team: TeamView; onOpen: (link: string) => void; t: Translate }) {
  const unit = Math.min(1.42, Math.max(0.5, 400 / (Math.max(1, team.members.length) * 90)));
  const cheering = teamCheers(team);
  return (
    <TeamBench tasks={team.tasks} className="pt-[52px]">
      <div className="flex h-[116px] items-end justify-center">
        {team.members.map((member, seat) => {
          const activity = sessionActivity(member.session);
          return (
            <button
              key={member.name}
              type="button"
              data-testid="team-member"
              data-seat={member.name}
              title={t('team.openSession', { name: member.name })}
              aria-label={`${member.name} · ${t(`team.activity_${activity}`)}`}
              disabled={!member.session.link}
              onClick={() => onOpen(member.session.link)}
              className="team-seat relative rounded-t-xl outline-none focus-visible:ring-1 focus-visible:ring-primary/40"
            >
              <TeamCritter avatar={critterFor(team.id, seat)} session={member.session} activity={activity} unit={unit} seat={seat} cheering={cheering} className="mx-auto" />
            </button>
          );
        })}
      </div>
      <div className="team-desk flex justify-center py-2.5">
        {team.members.map((member) => {
          const activity = sessionActivity(member.session);
          return (
            <span key={member.name} aria-hidden className="flex flex-col items-center px-1" style={{ width: 84 * unit }}>
              <span className="max-w-full truncate text-[12px] font-semibold leading-4 text-foreground">{member.name}</span>
              <span className={cn('max-w-full truncate text-[11px] leading-4', activity === 'approval'
                ? 'font-medium text-[var(--ccem-sys-approval-text)]' : activity === 'error' ? 'text-destructive' : 'text-foreground/55')}>
                {t(`team.activity_${activity}`)}
              </span>
            </span>
          );
        })}
      </div>
    </TeamBench>
  );
}

function TaskIcon({ task }: { task: TeamTask }) {
  const size = 'h-4 w-4 shrink-0';
  switch (task.status) {
    case 'running':
      return (
        <span className={cn(size, 'flex items-center justify-center rounded-full border-[1.5px] border-primary')}>
          <span className="h-1.5 w-1.5 rounded-full bg-primary" />
        </span>
      );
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
  const ownerSeat = team.members.findIndex((member) => member.name === task.owner);
  const waiting = task.worker !== null && sessionActivity(task.worker) === 'approval';
  const hint = waiting
    ? t('team.activity_approval')
    : task.blocked
      ? waitText(openInputs(team, task), t)
      : ownerSeat < 0 ? task.owner ?? '' : '';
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
          {ownerSeat >= 0 && <LeadAvatar avatar={critterFor(team.id, ownerSeat)} label={task.owner ?? undefined} className="h-5 w-5" />}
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
