import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { LEAD_QUIET_BUTTON } from '@/components/lead/leadStyles';
import { countTasks, isTeamOpen } from '@/components/team/teamModel';
import { Button } from '@/components/ui/button';
import { closeTeam, forgetTeam, resumeSwarm } from '@/lib/team-ipc';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import type { TeamView } from '@/types/team';

export const TEAM_QUIET_BUTTON = cn('h-7 rounded-lg px-2.5 text-[12px]', LEAD_QUIET_BUTTON);
const PRIMARY = 'h-7 rounded-lg px-3 text-[12px]';

/** What the user can do to a team. `children` sits between the way out and the way on. */
export function TeamActions({ team, forgettable, children }: { team: TeamView; forgettable?: boolean; children?: ReactNode }) {
  const { t } = useLocale();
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

  if (confirming) {
    return (
      <>
        <span className="min-w-0 flex-1 text-[12px] text-foreground">{t('team.stopConfirm')}</span>
        <Button variant="ghost" size="sm" className={TEAM_QUIET_BUTTON} disabled={busy} onClick={() => setConfirming(false)}>
          {t('team.keep')}
        </Button>
        <Button variant="destructive" size="sm" className={PRIMARY} disabled={busy} onClick={() => run(() => closeTeam(team.id))}>
          {t('team.stop')}
        </Button>
      </>
    );
  }
  return (
    <>
      {isTeamOpen(team) ? (
        <Button variant="ghost" size="sm" className={TEAM_QUIET_BUTTON} onClick={() => setConfirming(true)}>
          {t(team.mode === 'swarm' ? 'team.stopSwarm' : 'team.stopTeam')}
        </Button>
      ) : forgettable ? (
        <Button variant="ghost" size="sm" className={TEAM_QUIET_BUTTON} disabled={busy} onClick={() => run(() => forgetTeam(team.id))}>
          {t('team.forget')}
        </Button>
      ) : null}
      {children}
      {team.mode === 'swarm' && retry > 0 && (team.status === 'paused' || team.status === 'finished') && (
        <Button
          variant={waiting > 0 ? 'ghost' : 'default'}
          size="sm"
          className={waiting > 0 ? TEAM_QUIET_BUTTON : PRIMARY}
          disabled={busy}
          onClick={() => run(() => resumeSwarm(team.id, true))}
        >
          {t('team.retry', { count: retry })}
        </Button>
      )}
      {team.status === 'paused' && waiting > 0 && (
        <Button size="sm" className={PRIMARY} data-testid="team-resume" disabled={busy} onClick={() => run(() => resumeSwarm(team.id, false))}>
          {t('team.resume', { count: waiting })}
        </Button>
      )}
    </>
  );
}
