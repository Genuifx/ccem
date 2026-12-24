import type { HistorySessionItem } from '@/features/conversations/types';
import type { TeamSession, TeamTask, TeamTaskStatus, TeamView } from '@/types/team';

type SessionIdentity = Pick<TeamSession, 'provider' | 'runtimeId' | 'providerSessionId' | 'codexIsolated'>;

/** A session's sidebar keys: its runtime's, then its provider's once it has one. */
export function teamSessionKeys(session: SessionIdentity): string[] {
  const isolated = session.provider === 'codex' && session.codexIsolated ? 'isolated:' : '';
  return [session.runtimeId, session.providerSessionId]
    .filter((id): id is string => Boolean(id))
    .map((id) => `${session.provider}:${isolated}${id}`);
}

const lastKey = (session: SessionIdentity) => teamSessionKeys(session).pop();

const startedSessions = (team: TeamView): TeamSession[] => [
  ...team.members.map((member) => member.session),
  ...team.tasks.flatMap((task) => (task.worker ? [task.worker] : [])),
];

/** Members whose agent process is up. */
export const activeMembers = (teams: readonly TeamView[]) =>
  teams.flatMap((team) => team.members.map((member) => member.session)).filter((session) => session.isActive);

/** child key -> lead key: members sit under their lead in the sidebar tree. */
export function withTeamParents(
  parents: ReadonlyMap<string, string>,
  teams: readonly TeamView[],
): ReadonlyMap<string, string> {
  if (teams.length === 0) return parents;
  const merged = new Map(parents);
  for (const team of teams) {
    const parent = lastKey(team.lead);
    if (!parent) continue;
    for (const key of startedSessions(team).flatMap(teamSessionKeys)) merged.set(key, parent);
  }
  return merged;
}

/** Swarm workers live on their swarm's board: sixty of them would bury the tree. */
export function swarmWorkerKeys(teams: readonly TeamView[]): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const team of teams) {
    for (const task of team.tasks) {
      for (const session of [...(task.worker ? [task.worker] : []), ...(task.pastSessions ?? [])]) {
        teamSessionKeys(session).forEach((key) => keys.add(key));
      }
    }
  }
  return keys;
}

const itemKey = (session: Pick<HistorySessionItem, 'id' | 'source' | 'codexIsolated'>) =>
  `${session.source}:${session.source === 'codex' && session.codexIsolated ? 'isolated:' : ''}${session.id}`;

/** The open worker keeps its row. Returns the same array when nothing is dropped. */
export function withoutSwarmWorkers<T extends Pick<HistorySessionItem, 'id' | 'source' | 'codexIsolated'>>(
  sessions: T[],
  workerKeys: ReadonlySet<string>,
  selectedKey: string | null,
): T[] {
  if (workerKeys.size === 0) return sessions;
  const kept = sessions.filter((session) => {
    const key = itemKey(session);
    return key === selectedKey || !workerKeys.has(key);
  });
  return kept.length === sessions.length ? sessions : kept;
}

/** Any of the lead's keys -> its teams, newest first. */
export function teamsByLeadKey(teams: readonly TeamView[]): ReadonlyMap<string, TeamView[]> {
  const map = new Map<string, TeamView[]>();
  for (const team of teams) {
    for (const key of teamSessionKeys(team.lead)) {
      const list = map.get(key);
      if (list) list.push(team);
      else map.set(key, [team]);
    }
  }
  return map;
}

export const isTeamOpen = (team: Pick<TeamView, 'status'>) =>
  team.status === 'active' || team.status === 'paused';

export const countTasks = (team: Pick<TeamView, 'tasks'>, ...statuses: TeamTaskStatus[]) =>
  team.tasks.filter((task) => statuses.includes(task.status)).length;

/** The team a row's badge speaks for: the newest open one, else the newest. */
export const badgeTeam = (teams: readonly TeamView[]): TeamView | undefined =>
  teams.find(isTeamOpen) ?? teams[0];

/** "2/4" once there are tasks; a team without a board shows its size. */
export function badgeCount(team: Pick<TeamView, 'tasks' | 'members'>): string {
  return team.tasks.length > 0
    ? `${countTasks(team, 'done')}/${team.tasks.length}`
    : String(team.members.length);
}

const SWARM_ORDER: Record<TeamTaskStatus, number> = {
  running: 0,
  failed: 1,
  interrupted: 2,
  pending: 3,
  skipped: 4,
  cancelled: 5,
  done: 6,
};

/** A swarm leads with what is moving or broken; a team's board keeps its order. */
export function boardTasks(team: Pick<TeamView, 'mode' | 'tasks'>): TeamTask[] {
  if (team.mode === 'team') return team.tasks;
  return team.tasks
    .map((task, index) => ({ task, index }))
    .sort((a, b) => SWARM_ORDER[a.task.status] - SWARM_ORDER[b.task.status] || a.index - b.index)
    .map(({ task }) => task);
}

/** The session behind a task: its worker, or its owner. */
export function taskSession(team: Pick<TeamView, 'members' | 'lead'>, task: TeamTask): TeamSession | null {
  if (task.worker) return task.worker;
  if (!task.owner) return null;
  if (task.owner === 'lead') return team.lead;
  return team.members.find((member) => member.name === task.owner)?.session ?? null;
}

export type SessionActivity = 'working' | 'approval' | 'error' | 'idle' | 'gone';

export function sessionActivity(session: Pick<TeamSession, 'status' | 'isActive'>): SessionActivity {
  switch (session.status) {
    case null:
      return 'gone';
    case 'processing':
    case 'initializing':
      return 'working';
    case 'waiting_permission':
      return 'approval';
    case 'error':
      return 'error';
    default:
      return 'idle';
  }
}

/** Someone in the team waits for an approval only the user can give. */
export const teamNeedsUser = (team: TeamView) =>
  startedSessions(team).some((session) => sessionActivity(session) === 'approval');

/** The lead has ended its turn and a member's or worker's result will wake it. */
export const leadWaits = (teams: readonly TeamView[], sessionKey: string) =>
  teams.some((team) => team.status === 'active'
    && teamSessionKeys(team.lead).includes(sessionKey)
    && (countTasks(team, 'running') > 0
      || team.members.some((member) => ['working', 'approval'].includes(sessionActivity(member.session)))));

/** The ids a blocked task still waits for. */
export const openInputs = (team: Pick<TeamView, 'tasks'>, task: TeamTask) =>
  (task.after ?? []).filter((id) => team.tasks.find((item) => item.id === id)?.status !== 'done');

export interface DockSeat {
  team: TeamView;
  /** The session's own place: 'lead', a member's name or a swarm task's id. */
  self: string;
}

/**
 * The team a conversation shows over its composer. A member or worker always
 * finds its way back to the lead; a lead sees the newest team still open.
 */
export function dockSeat(teams: readonly TeamView[], sessionKey: string): DockSeat | null {
  const holds = (session: SessionIdentity | null | undefined) =>
    Boolean(session) && teamSessionKeys(session!).includes(sessionKey);
  for (const team of teams) {
    const member = team.members.find((item) => holds(item.session));
    if (member) return { team, self: member.name };
    const task = team.tasks.find((item) => holds(item.worker) || item.pastSessions?.some(holds));
    if (task) return { team, self: task.id };
  }
  const led = teams.find((team) => isTeamOpen(team) && holds(team.lead));
  return led ? { team: led, self: 'lead' } : null;
}

/** Tasks that just got done: who finished each, and the member whose work waited for it. */
export function handoffs(before: readonly TeamTask[], now: readonly TeamTask[]): Array<{ from: string; to: string | null }> {
  const settled = now.filter((task) => task.status === 'done' && task.owner
    && before.some((old) => old.id === task.id && old.status !== 'done'));
  return settled.flatMap((task): Array<{ from: string; to: string | null }> => {
    const next = new Set(now
      .filter((other) => other.after?.includes(task.id) && other.owner && other.owner !== task.owner)
      .map((other) => other.owner!));
    return next.size > 0
      ? [...next].map((to) => ({ from: task.owner!, to }))
      : [{ from: task.owner!, to: null }];
  });
}

/** It ended with every task done. */
export const teamCheers = (team: Pick<TeamView, 'status' | 'tasks'>) =>
  !isTeamOpen(team) && team.tasks.length > 0 && countTasks(team, 'done') === team.tasks.length;
