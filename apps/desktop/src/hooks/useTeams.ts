import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { teamNeedsUser } from '@/components/team/teamModel';
import { getTeams } from '@/lib/team-ipc';
import { TEAM_CHANGED_EVENT, type TeamView } from '@/types/team';

const APPROVAL_REFRESH_MS = 3_000;
const NO_TEAMS: TeamView[] = [];

/** Every agent team and swarm, newest first, kept in step with the backend. */
export function useTeams(): TeamView[] {
  const [teams, setTeams] = useState<TeamView[]>(NO_TEAMS);
  const refreshRef = useRef(() => {});

  useEffect(() => {
    let disposed = false;
    // A swarm settles tasks in bursts: an older answer must not win.
    let latest = 0;
    const refresh = () => {
      latest += 1;
      const request = latest;
      getTeams()
        .then((next) => {
          if (disposed || request !== latest) return;
          setTeams((current) => (current.length === 0 && next.length === 0 ? current : next));
        })
        .catch((error) => console.warn('Failed to load teams:', error));
    };
    refreshRef.current = refresh;
    refresh();
    const unlisten = listen(TEAM_CHANGED_EVENT, refresh);
    return () => {
      disposed = true;
      void unlisten.then((stop) => stop());
    };
  }, []);

  // An answered approval sends no team event: look again until it is gone.
  const needsUser = teams.some(teamNeedsUser);
  useEffect(() => {
    if (!needsUser) return undefined;
    const timer = window.setInterval(() => refreshRef.current(), APPROVAL_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [needsUser]);

  return teams;
}
