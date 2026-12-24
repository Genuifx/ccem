import { invoke } from '@tauri-apps/api/core';
import type { TeamView } from '@/types/team';

/** Newest first. */
export const getTeams = () => invoke<TeamView[]>('team_overview');

/** Stops what the team is still running and ends it. */
export const closeTeam = (teamId: string) => invoke<void>('team_close', { teamId });

export const resumeSwarm = (teamId: string, retryFailed: boolean) =>
  invoke<void>('team_resume', { teamId, retryFailed });

/** Drops an ended team's record; its sessions stay. */
export const forgetTeam = (teamId: string) => invoke<void>('team_forget', { teamId });
