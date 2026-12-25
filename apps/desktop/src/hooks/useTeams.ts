import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTeamOpen } from '@/components/team/teamModel';
import { getTeams } from '@/lib/team-ipc';
import { TEAM_CHANGED_EVENT, type TeamView } from '@/types/team';

const OPEN_REFRESH_MS = 3_000;
const NO_TEAMS: TeamView[] = [];

/** Every agent team and swarm, newest first, kept in step with the backend. */
export function useTeams(): TeamView[] {
  const [teams, setTeams] = useState<TeamView[]>(NO_TEAMS);
  const refreshRef = useRef(() => {});

  useEffect(() => {
    let disposed = false;
    // A swarm settles tasks in bursts: an older answer must not win.
    let latest = 0;
    let shown = '[]';
    const refresh = () => {
      latest += 1;
      const request = latest;
      getTeams()
        .then((next) => {
          if (disposed || request !== latest) return;
          // The whole workspace hangs off this list: hand on changes only.
          const text = JSON.stringify(next);
          if (text === shown) return;
          shown = text;
          setTeams(next);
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

  // Members start, finish and wait for approvals without a team event.
  const someOpen = teams.some(isTeamOpen);
  useEffect(() => {
    if (!someOpen) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refreshRef.current();
    }, OPEN_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [someOpen]);

  return teams;
}
