/** Mirrors `apps/desktop/src-tauri/src/team.rs` (camelCase serde). */

export type TeamMode = 'team' | 'swarm';
export type TeamStatus = 'active' | 'paused' | 'finished' | 'closed';
export type TeamTaskStatus =
  | 'pending'
  | 'running'
  | 'done'
  | 'failed'
  | 'interrupted'
  | 'skipped'
  | 'cancelled';

export interface TeamSession {
  runtimeId: string;
  provider: 'claude' | 'codex' | 'agy';
  providerSessionId?: string | null;
  codexIsolated: boolean;
  link: string;
  /** Missing once CCEM no longer has the session's runtime. */
  status: string | null;
  isActive: boolean;
  model: string | null;
  envName: string | null;
}

export interface TeamMember {
  name: string;
  session: TeamSession;
}

export interface TeamTask {
  id: string;
  title: string;
  after?: string[];
  owner?: string | null;
  status: TeamTaskStatus;
  result?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  /** Pending, and something it waits for is not done yet. */
  blocked: boolean;
  /** Swarm only. */
  worker: TeamSession | null;
  /** Workers of earlier attempts. */
  pastSessions?: Array<Pick<TeamSession, 'runtimeId' | 'provider' | 'providerSessionId' | 'codexIsolated'>>;
}

export interface TeamView {
  id: string;
  name: string;
  mode: TeamMode;
  status: TeamStatus;
  lead: TeamSession;
  members: TeamMember[];
  tasks: TeamTask[];
  concurrency: number | null;
  note: string | null;
  createdAt: string;
}

export const TEAM_CHANGED_EVENT = 'team-changed';
