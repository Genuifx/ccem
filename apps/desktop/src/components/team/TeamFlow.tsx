import { useEffect, useState } from 'react';
import { TeamBoardPopover } from '@/components/team/TeamBoardPopover';
import { clock, countTasks, crewRows, dotState, isTeamOpen, sessionActivity, teamElapsed } from '@/components/team/teamModel';
import { ChevronDown } from '@/lib/lucide-react';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import type { TeamView } from '@/types/team';
import { SettleText } from './SettleText';
import { TaskDot } from './TaskDot';
import { TeamActions, TEAM_QUIET_BUTTON } from './TeamActions';
import { TeamScene } from './TeamScene';

/** Older than this it is history, and simply there. */
const FRESH_MS = 15_000;
/** The transcript unmounts far rows: what was folded stays folded. */
const folded = new Set<string>();

/** A team in the conversation that formed it: alive while it runs, its record afterwards. */
export function TeamFlow({ team, onOpenSessionLink }: { team: TeamView; onOpenSessionLink: (link: string) => void }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(() => !folded.has(team.id));
  const [fresh] = useState(() => Date.now() - Date.parse(team.createdAt) < FRESH_MS);
  const swarm = team.mode === 'swarm';
  const toggle = () => {
    if (open) folded.add(team.id);
    else folded.delete(team.id);
    setOpen(!open);
  };
  return (
    <section
      data-testid="team-flow"
      data-team-id={team.id}
      data-open={open}
      aria-label={t(swarm ? 'team.openSwarm' : 'team.openTeam', { name: team.name })}
      className={cn('team-flow', fresh && 'team-enter')}
    >
      <button type="button" aria-expanded={open} data-testid="team-flow-toggle" onClick={toggle} className="team-flow-head">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium leading-5 text-foreground">{team.name}</span>
          <SettleText
            className="block truncate text-[12px] leading-[18px] text-muted-foreground"
            text={swarm
              ? t('team.swarmSize', { workers: team.concurrency ?? 1, tasks: team.tasks.length })
              : t('team.teamSize', { count: crewRows(team).length - 1 })}
          />
        </span>
        <State team={team} folded={!open} />
        <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-300', !open && '-rotate-90')} />
      </button>
      <div className="team-flow-body" {...(open ? {} : { inert: '' })}>
        <div className="min-h-0 overflow-hidden">
          <div className="border-t border-border/40 px-4 pb-4 pt-[18px]">
            <TeamScene team={team} fresh={fresh} onOpen={onOpenSessionLink} />
            {team.note && <p className="mt-3 text-[12px] leading-snug text-[var(--ccem-sys-approval-text)]">{team.note}</p>}
          </div>
          <footer className="flex min-h-[52px] flex-wrap items-center justify-end gap-x-2 gap-y-1 border-t border-border/40 px-4 py-2">
            <Elapsed team={team} />
            <TeamActions team={team}>
              {team.tasks.length > 0 && (
                <TeamBoardPopover teams={[team]} teamId={team.id} onOpenSessionLink={onOpenSessionLink} side="top" align="end" sideOffset={8}>
                  <button type="button" data-testid="team-flow-tasks" className={cn(TEAM_QUIET_BUTTON, 'shrink-0 whitespace-nowrap font-medium outline-none focus-visible:ring-1 focus-visible:ring-primary/40')}>
                    {t('team.taskList')}
                  </button>
                </TeamBoardPopover>
              )}
            </TeamActions>
          </footer>
        </div>
      </div>
    </section>
  );
}

/** The one thing to know: who needs the user, what broke, who is working. */
function State({ team, folded: tucked }: { team: TeamView; folded: boolean }) {
  const { t } = useLocale();
  const total = team.tasks.length;
  const done = countTasks(team, 'done');
  const failed = countTasks(team, 'failed');
  const activities = team.members.map((member) => sessionActivity(member.session));
  const asking = team.mode === 'swarm'
    ? team.tasks.filter((task) => dotState(team, task) === 'ask').length
    : activities.filter((activity) => activity === 'approval').length;
  const working = team.mode === 'swarm'
    ? countTasks(team, 'running') - asking
    : activities.filter((activity) => activity === 'working').length;
  const running = team.status === 'active' && working > 0;
  const [tone, text] = isTeamOpen(team) && asking > 0
    ? ['ask', t('team.askingCount', { count: asking })] as const
    : team.status === 'paused' ? ['ask', t('team.status_paused')] as const
      : running ? ['work', tucked && total > 0 ? `${done} / ${total}` : t('team.workingCount', { count: working })] as const
        : team.status === 'active' ? ['quiet', total > 0 ? `${done} / ${total}` : t('team.status_active')] as const
          : failed > 0 ? ['fail', t('team.failedCount', { count: failed })] as const
            : ['quiet', total > 0 && done === total ? t('team.task_done') : t(`team.status_${team.status}`)] as const;
  return (
    <span className="team-state" data-tone={tone}>
      {tone === 'work' && <TaskDot state="run" className="h-3 w-3" />}
      <SettleText text={text} />
    </span>
  );
}

function Elapsed({ team }: { team: TeamView }) {
  const { t } = useLocale();
  const [now, setNow] = useState(Date.now);
  const ticking = team.status === 'active';
  useEffect(() => {
    if (!ticking) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [ticking]);
  const elapsed = teamElapsed(team, now);
  if (elapsed === null) return null;
  return (
    <span className="mr-auto shrink-0 whitespace-nowrap text-[12px] tabular-nums text-muted-foreground">
      {t('team.elapsed')} <span className="text-foreground">{clock(elapsed)}</span>
    </span>
  );
}
