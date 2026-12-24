import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { SwarmHive } from '@/components/team/SwarmHive';
import { TeamBench } from '@/components/team/TeamBench';
import { TeamBoardPopover } from '@/components/team/TeamBoardPopover';
import { CRITTER_WIDTH, TeamCritter } from '@/components/team/TeamCritter';
import { critterFor, LEAD_SEAT } from '@/components/team/critters';
import { useTeamsContext } from '@/components/team/TeamsContext';
import {
  countTasks,
  dockSeat,
  isTeamOpen,
  sessionActivity,
  taskSession,
  teamCheers,
  type DockSeat,
} from '@/components/team/teamModel';
import { ArrowLeft, ChevronUp } from '@/lib/lucide-react';
import { resumeSwarm } from '@/lib/team-ipc';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import type { TeamSession, TeamTask, TeamView } from '@/types/team';

/** How long a finished team stays, so its last state can be read. */
const FAREWELL_MS = 6_000;
const LEAVE_MS = 260;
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
 * The team of the open conversation, sitting on the composer's edge: members
 * at their laptops, or a swarm's comb with its bees. Leads, members and
 * workers see the same scene, so it is also how you move between them.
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
  const board = t(swarm ? 'team.openSwarm' : 'team.openTeam', { name: team.name });

  return (
    <div className="team-dock relative z-10" data-testid="team-dock" data-team-id={team.id} data-leaving={leaving || undefined}>
      <div className="min-h-0 min-w-0">
        <div className={cn('flex items-end', compact ? 'h-[52px] gap-2 px-3' : 'h-[74px] gap-4 px-6')}>
          {swarm
            ? <Swarm team={team} self={self} compact={compact} onOpen={onOpenSessionLink} />
            : <Mates team={team} self={self} compact={compact} onOpen={onOpenSessionLink} />}
          <div className="flex h-6 shrink-0 items-center gap-1 self-end mb-2.5">
            <DockStatus team={team} />
            <TeamBoardPopover teams={[team]} teamId={team.id} onOpenSessionLink={onOpenSessionLink} onOpenChange={setReading} side="top" align="end" sideOffset={10}>
              <button type="button" data-testid="team-dock-board" aria-label={board} title={board} className={cn(BUTTON, QUIET, 'group font-medium tabular-nums')}>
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

interface SceneProps {
  team: TeamView;
  self: string;
  compact?: boolean;
  onOpen: (link: string) => void;
}

/** Grid units of a critter on the composer, and the seat width that also fits its words. */
const UNIT = 0.94;
const COMPACT_UNIT = 0.66;
const WORDY_SEAT = 142;

/** How much of the edge each seat gets: a crowd sits closer and says less. */
function useSeating(seats: number, compact?: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const bench = ref.current!;
    const measure = () => setWidth(bench.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bench);
    return () => observer.disconnect();
  }, []);
  const share = width / Math.max(1, seats);
  return {
    ref,
    bare: share < WORDY_SEAT,
    unit: Math.max(0.3, Math.min(compact ? COMPACT_UNIT : UNIT, (share - 4) / CRITTER_WIDTH)),
  };
}

function Mates({ team, self, compact, onOpen }: SceneProps) {
  const { t } = useLocale();
  const cheering = teamCheers(team);
  const { ref, bare, unit } = useSeating(team.members.length + (self === 'lead' ? 0 : 1), compact);
  return (
    <TeamBench tasks={team.tasks} className="min-w-0 flex-1">
      <div ref={ref} className={cn('flex min-w-0 items-end', bare ? 'gap-1' : 'gap-2')}>
        {self !== 'lead' && (
          <Mate
            name={t('team.lead')}
            title={t('team.backToLead')}
            testId="team-dock-lead"
            session={team.lead}
            seat={LEAD_SEAT}
            team={team}
            bare={bare}
            unit={unit}
            cheering={cheering}
            onOpen={onOpen}
          />
        )}
        {team.members.map((member, seat) => (
          <Mate
            key={member.name}
            name={member.name}
            session={member.session}
            seat={seat}
            team={team}
            doing={team.tasks.find((task) => task.owner === member.name && task.status === 'running')?.title}
            current={member.name === self}
            bare={bare}
            unit={unit}
            cheering={cheering}
            onOpen={onOpen}
          />
        ))}
        {team.members.length === 0 && <span className="pb-2.5 text-[12px] text-muted-foreground">{t('team.noMembersYet')}</span>}
      </div>
    </TeamBench>
  );
}

function Mate({ name, title, testId = 'team-dock-member', session, seat, team, doing, current, bare, unit, cheering, onOpen }: {
  name: string;
  title?: string;
  testId?: string;
  session: TeamSession;
  seat: number;
  team: TeamView;
  /** The task in hand. */
  doing?: string;
  current?: boolean;
  /** No room for words. */
  bare?: boolean;
  unit: number;
  cheering: boolean;
  onOpen: (link: string) => void;
}) {
  const { t } = useLocale();
  const activity = sessionActivity(session);
  const state = activity === 'working' && doing ? doing : t(`team.activity_${activity}`);
  const label = title ?? `${name} · ${state}`;
  return (
    <button
      type="button"
      data-testid={testId}
      data-seat={name}
      data-activity={activity}
      aria-current={current ? 'true' : undefined}
      aria-label={label}
      title={label}
      disabled={!session.link}
      onClick={() => !current && onOpen(session.link)}
      className={cn(
        'group/mate flex min-w-0 items-end gap-1 rounded-t-lg text-left outline-none focus-visible:ring-1 focus-visible:ring-primary/40',
        current ? 'cursor-default' : 'cursor-pointer',
        bare && 'shrink',
      )}
    >
      <TeamCritter
        avatar={critterFor(team.id, seat)}
        session={session}
        crowned={seat === LEAD_SEAT}
        activity={activity}
        unit={unit}
        seat={seat === LEAD_SEAT ? 0 : seat}
        cheering={cheering}
      />
      {!bare && (
        <span className="flex min-w-0 max-w-[150px] flex-col items-start pb-3 pr-2 leading-none">
          <span className={cn(
            'max-w-full truncate text-[12px] font-semibold leading-4 transition-colors',
            current ? 'text-primary' : 'text-foreground/85 group-hover/mate:text-foreground',
          )}>
            {name}
          </span>
          {seat !== LEAD_SEAT && (
            <span className={cn(
              'max-w-full truncate text-[11px] leading-4',
              activity === 'approval' ? 'font-medium text-[var(--ccem-sys-approval-text)]'
                : activity === 'error' ? 'text-destructive' : 'text-muted-foreground',
            )}>
              {state}
            </span>
          )}
        </span>
      )}
    </button>
  );
}

function Swarm({ team, self, compact, onOpen }: SceneProps) {
  const { t } = useLocale();
  const [over, setOver] = useState<TeamTask | null>(null);
  const own = team.tasks.find((task) => task.id === self);
  const asking = team.tasks.find((task) => task.id !== self && task.worker && sessionActivity(task.worker) === 'approval');
  const told = over ?? own;
  const running = countTasks(team, 'running');
  return (
    <>
      <div className={cn('flex shrink-0 flex-col items-start pb-3', compact ? 'max-w-[90px]' : 'w-[132px]')}>
        {self === 'lead' ? (
          <span className="max-w-full truncate text-[12px] font-semibold leading-4 text-foreground/85" title={team.name}>{team.name}</span>
        ) : (
          <button
            type="button"
            data-testid="team-dock-lead"
            disabled={!team.lead.link}
            title={t('team.backToLead')}
            onClick={() => onOpen(team.lead.link)}
            className="-ml-1 inline-flex h-4 items-center gap-1 rounded px-1 text-[12px] font-semibold text-foreground/85 outline-none transition-colors hover:text-primary focus-visible:ring-1 focus-visible:ring-primary/40"
          >
            <ArrowLeft className="h-3 w-3" />
            {t('team.lead')}
          </button>
        )}
        {asking?.worker && !over ? (
          <button
            type="button"
            data-testid="team-dock-waiting"
            title={asking.title}
            onClick={() => onOpen(asking.worker!.link)}
            className="max-w-full truncate rounded text-left text-[11px] font-medium leading-4 text-[var(--ccem-sys-approval-text)] outline-none hover:underline focus-visible:ring-1 focus-visible:ring-primary/40"
          >
            {t('team.activity_approval')} · {asking.title}
          </button>
        ) : (
          <span className="max-w-full truncate text-[11px] leading-4 tabular-nums text-muted-foreground" title={told?.title}>
            {told ? told.title : running > 0 ? t('team.beesOut', { count: running }) : t(`team.status_${team.status}`)}
          </span>
        )}
      </div>
      <SwarmHive
        tasks={team.tasks}
        shape="strip"
        currentId={own?.id}
        onHover={setOver}
        canPick={(task) => task.id !== self && Boolean(taskSession(team, task)?.link)}
        onPick={(task) => onOpen(taskSession(team, task)!.link)}
        className={cn('w-0 min-w-0 flex-1', compact ? 'h-[52px]' : 'h-[74px]')}
      />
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
