import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { SessionMark } from '@/components/team/SessionMark';
import { TaskCells } from '@/components/team/TaskCells';
import { TeamBoardPopover } from '@/components/team/TeamBoardPopover';
import { useTeamsContext } from '@/components/team/TeamsContext';
import {
  countTasks,
  dockSeat,
  isTeamOpen,
  sessionActivity,
  taskSession,
  type DockSeat,
} from '@/components/team/teamModel';
import { ArrowLeft, ChevronUp, Users, Workflow } from '@/lib/lucide-react';
import { resumeSwarm } from '@/lib/team-ipc';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import type { TeamSession, TeamView } from '@/types/team';

/** How long a finished team stays, so its last state can be read. */
const FAREWELL_MS = 6_000;
const LEAVE_MS = 260;
const AMBER = 'bg-[var(--ccem-sys-approval-soft)] text-[var(--ccem-sys-approval-text)]';
const QUIET = 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground';
const BUTTON = 'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[12px] leading-none outline-none transition-colors duration-150 focus-visible:ring-1 focus-visible:ring-primary/40';

/** Keeps a team that has just ended in view for a moment, then lets it leave. */
function useDockPresence(teams: TeamView[], sessionKey: string, reading: boolean): { seat: DockSeat | null; leaving: boolean } {
  const live = dockSeat(teams, sessionKey);
  const lastRef = useRef<{ key: string; seat: DockSeat } | null>(null);
  const [goneId, setGoneId] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (live) lastRef.current = { key: sessionKey, seat: live };
  });

  const last = lastRef.current?.key === sessionKey ? lastRef.current.seat : null;
  const ended = !live && last ? teams.find((team) => team.id === last.team.id) ?? last.team : null;
  const endedId = ended && ended.id !== goneId ? ended.id : null;
  const wait = ended?.status === 'finished' ? FAREWELL_MS : 0;
  useEffect(() => {
    // Its open board hangs off the strip: stay while it is being read.
    if (!endedId || reading) {
      setLeaving(false);
      return undefined;
    }
    const leave = window.setTimeout(() => setLeaving(true), wait);
    const drop = window.setTimeout(() => setGoneId(endedId), wait + LEAVE_MS);
    return () => {
      window.clearTimeout(leave);
      window.clearTimeout(drop);
    };
  }, [endedId, reading, wait]);

  if (live) return { seat: live, leaving: false };
  return { seat: endedId && ended && last ? { team: ended, self: last.self } : null, leaving };
}

/**
 * The team of the open conversation, tucked behind the composer: who is in it,
 * how each stands, and a click to any of them. Leads, members and workers see
 * the same strip, so it is also how you move between them.
 */
export function TeamDock({ sessionKey, compact }: { sessionKey: string; compact?: boolean }) {
  const context = useTeamsContext();
  if (!context) return null;
  return <Dock key={sessionKey} sessionKey={sessionKey} compact={compact} {...context} />;
}

function Dock({
  sessionKey,
  compact,
  teams,
  onOpenSessionLink,
}: {
  sessionKey: string;
  compact?: boolean;
  teams: TeamView[];
  onOpenSessionLink: (link: string) => void;
}) {
  const { t } = useLocale();
  const [reading, setReading] = useState(false);
  const { seat, leaving } = useDockPresence(teams, sessionKey, reading);
  if (!seat) return null;
  const { team, self } = seat;
  const swarm = team.mode === 'swarm';
  const Icon = swarm ? Workflow : Users;
  const board = t(swarm ? 'team.openSwarm' : 'team.openTeam', { name: team.name });

  return (
    <div className="team-dock relative z-10" data-testid="team-dock" data-team-id={team.id} data-leaving={leaving || undefined}>
      <div className="min-h-0 overflow-hidden">
        <div className="mx-auto flex h-[54px] w-[95%] items-start rounded-t-[18px] border-x border-t border-border/40 bg-surface-raised px-2 pt-1.5">
          <div className="flex h-6 min-w-0 flex-1 items-center gap-2">
            {self === 'lead' ? (
              <span className={cn('flex min-w-0 items-center gap-1.5 pl-1.5 text-[12px] font-medium text-foreground', swarm ? 'max-w-[34%]' : 'max-w-[28%] shrink-0')}>
                <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                {!compact && <span className="truncate" title={team.name}>{team.name}</span>}
              </span>
            ) : (
              <button
                type="button"
                data-testid="team-dock-lead"
                disabled={!team.lead.link}
                title={t('team.backToLead')}
                onClick={() => onOpenSessionLink(team.lead.link)}
                className={cn(BUTTON, QUIET)}
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                {t('team.lead')}
              </button>
            )}
            <span aria-hidden className="h-3.5 w-px shrink-0 bg-border/60" />
            {swarm
              ? <SwarmBody team={team} self={self} onOpen={onOpenSessionLink} />
              : <Mates team={team} self={self} onOpen={onOpenSessionLink} />}
          </div>
          <div className="ml-2 flex h-6 shrink-0 items-center gap-1">
            <DockStatus team={team} />
            <TeamBoardPopover teams={[team]} teamId={team.id} onOpenSessionLink={onOpenSessionLink} onOpenChange={setReading} side="top" align="end" sideOffset={10}>
              <button type="button" data-testid="team-dock-board" aria-label={board} title={board} className={cn(BUTTON, QUIET, 'group tabular-nums')}>
                {team.tasks.length > 0 && `${countTasks(team, 'done')}/${team.tasks.length}`}
                <ChevronUp className="h-3.5 w-3.5 transition-transform duration-200 group-data-[state=open]:rotate-180" />
              </button>
            </TeamBoardPopover>
          </div>
        </div>
      </div>
    </div>
  );
}

function Mates({ team, self, onOpen }: { team: TeamView; self: string; onOpen: (link: string) => void }) {
  const { t } = useLocale();
  return (
    <div className="flex [scrollbar-width:none] min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
      {team.members.map((member) => (
        <SessionChip
          key={member.name}
          name={member.name}
          session={member.session}
          doing={team.tasks.find((task) => task.owner === member.name && task.status === 'running')?.title}
          current={member.name === self}
          onOpen={onOpen}
        />
      ))}
      {team.members.length === 0 && <span className="text-[12px] text-muted-foreground">{t('team.noMembersYet')}</span>}
    </div>
  );
}

function SessionChip({ name, session, doing, current, onOpen }: {
  name: string;
  session: TeamSession;
  /** The task in hand. */
  doing?: string;
  current: boolean;
  onOpen: (link: string) => void;
}) {
  const { t } = useLocale();
  const activity = sessionActivity(session);
  const waiting = activity === 'approval';
  const shownTask = activity === 'working' ? doing : undefined;
  const label = [name, t(`team.activity_${activity}`), shownTask].filter(Boolean).join(' · ');
  return (
    <button
      type="button"
      data-testid="team-dock-member"
      data-activity={activity}
      aria-current={current ? 'true' : undefined}
      aria-label={label}
      title={label}
      disabled={!session.link}
      onClick={() => !current && onOpen(session.link)}
      className={cn(
        BUTTON,
        'max-w-[260px]',
        waiting ? AMBER : current ? 'cursor-default bg-foreground/[0.06] font-medium text-foreground' : QUIET,
      )}
    >
      <SessionMark session={session} />
      <span className={cn('min-w-0 truncate', shownTask && 'shrink-0 text-foreground')}>{name}</span>
      {shownTask && <span className="min-w-0 truncate text-muted-foreground">{shownTask}</span>}
      {waiting && <span className="shrink-0 font-medium">{t('team.activity_approval')}</span>}
    </button>
  );
}

function SwarmBody({ team, self, onOpen }: { team: TeamView; self: string; onOpen: (link: string) => void }) {
  const { t } = useLocale();
  const own = team.tasks.find((task) => task.id === self);
  const waiting = team.tasks.filter((task) => task.worker && sessionActivity(task.worker) === 'approval');
  return (
    <>
      {own && <span className="max-w-[40%] truncate text-[12px] font-medium text-foreground" title={own.title}>{own.title}</span>}
      <TaskCells
        tasks={team.tasks}
        className="h-3.5 flex-1"
        currentId={own?.id}
        linkOf={(task) => taskSession(team, task)?.link}
        onOpen={onOpen}
      />
      {waiting[0]?.worker && waiting[0].id !== self && (
        <button
          type="button"
          data-testid="team-dock-waiting"
          onClick={() => onOpen(waiting[0]!.worker!.link)}
          className={cn(BUTTON, AMBER, 'max-w-[180px] font-medium')}
        >
          <span className="truncate">{waiting[0].title}</span>
          <span className="shrink-0">{t('team.activity_approval')}</span>
        </button>
      )}
    </>
  );
}

/** What the count alone does not say: paused, over, or something failed. */
function DockStatus({ team }: { team: TeamView }) {
  const { t } = useLocale();
  const [busy, setBusy] = useState(false);
  const failed = countTasks(team, 'failed');
  const waiting = countTasks(team, 'pending', 'interrupted');
  if (team.status === 'paused') {
    return (
      <>
        <span className="text-[12px] font-medium text-[var(--ccem-sys-approval-text)]" title={team.note ?? undefined}>
          {t('team.status_paused')}
        </span>
        {waiting > 0 && (
          <button
            type="button"
            data-testid="team-dock-resume"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              resumeSwarm(team.id, false)
                .catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)))
                .finally(() => setBusy(false));
            }}
            className={cn(BUTTON, 'bg-primary/10 px-2 font-medium text-primary hover:bg-primary/[0.16] disabled:opacity-50')}
          >
            {t('team.resume', { count: waiting })}
          </button>
        )}
      </>
    );
  }
  if (failed > 0) {
    return <span className="text-[12px] tabular-nums text-destructive">{t('team.task_failed')} {failed}</span>;
  }
  return isTeamOpen(team) ? null : <span className="text-[12px] text-muted-foreground">{t(`team.status_${team.status}`)}</span>;
}
