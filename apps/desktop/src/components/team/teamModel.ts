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

/** A swarm's list under one label per status; a team's board stays one list. */
export function boardGroups(team: Pick<TeamView, 'mode' | 'tasks'>): Array<{ status: TeamTaskStatus | null; tasks: TeamTask[] }> {
  const tasks = boardTasks(team);
  const statuses = [...new Set(tasks.map((task) => task.status))];
  if (team.mode === 'team' || statuses.length < 2) return tasks.length > 0 ? [{ status: null, tasks }] : [];
  return statuses.map((status) => ({ status, tasks: tasks.filter((task) => task.status === status) }));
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

/** A member or worker cannot lead a team of its own. */
export const leadsOnly = (teams: readonly TeamView[], sessionKey: string) => !teams.some((team) =>
  [...startedSessions(team), ...team.tasks.flatMap((task) => task.pastSessions ?? [])]
    .some((session) => teamSessionKeys(session).includes(sessionKey)));

/** What a task's dot shows. */
export type DotState = 'wait' | 'run' | 'ask' | 'done' | 'fail' | 'hold' | 'off';

export function dotState(team: Pick<TeamView, 'members' | 'lead'>, task: TeamTask): DotState {
  switch (task.status) {
    case 'running': {
      const session = taskSession(team, task);
      return session && sessionActivity(session) === 'approval' ? 'ask' : 'run';
    }
    case 'done':
      return 'done';
    case 'failed':
      return 'fail';
    case 'interrupted':
      return 'hold';
    case 'skipped':
    case 'cancelled':
      return 'off';
    default:
      return 'wait';
  }
}

export interface CrewRow {
  name: string;
  isLead: boolean;
  /** Null while a named owner has not been started yet. */
  session: TeamSession | null;
  tasks: TeamTask[];
}

/** The lead, its members, then owners the board already names. Unowned tasks are the lead's to hand out. */
export function crewRows(team: Pick<TeamView, 'lead' | 'members' | 'tasks'>): CrewRow[] {
  const joined = new Set(team.members.map((member) => member.name));
  const named = team.tasks.map((task) => task.owner).filter((name): name is string => Boolean(name) && name !== 'lead' && !joined.has(name!));
  const of = (name: string) => team.tasks.filter((task) => task.owner === name);
  return [
    { name: 'lead', isLead: true, session: team.lead, tasks: team.tasks.filter((task) => !task.owner || task.owner === 'lead') },
    ...team.members.map((member) => ({ name: member.name, isLead: false, session: member.session, tasks: of(member.name) })),
    ...[...new Set(named)].map((name) => ({ name, isLead: false, session: null, tasks: of(name) })),
  ];
}

/** How long the team has run, or ran, in ms. Null when its end is unknown. */
export function teamElapsed(team: Pick<TeamView, 'status' | 'tasks' | 'createdAt'>, now: number): number | null {
  const start = Date.parse(team.createdAt);
  const ends = team.tasks.map((task) => Date.parse(task.finishedAt ?? '')).filter(Number.isFinite);
  const end = team.status === 'active' ? now : ends.length > 0 ? Math.max(...ends) : NaN;
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : null;
}

/** How long a task has run, or ran, in ms. Null before it starts. */
export function taskElapsed(task: Pick<TeamTask, 'status' | 'startedAt' | 'finishedAt'>, now: number): number | null {
  const start = Date.parse(task.startedAt ?? '');
  const end = task.status === 'running' ? now : Date.parse(task.finishedAt ?? '');
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : null;
}

/** The first sentence-bearing line of a Markdown result, as plain text. A heading or a "here is what I found:" only when there is nothing else. */
export function resultHeadline(result: string | null | undefined): string {
  let fallback = '';
  let fenced = false;
  for (const raw of (result ?? '').split('\n')) {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    // Rules, tables and code say nothing on one line.
    if (fenced || !line || /^([-*_=]\s*){3,}$/.test(line) || line.startsWith('|')) continue;
    const text = line
      .replace(/^(?:>\s*|#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)+/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\*\*|__|`/g, '')
      .trim();
    if (!text) continue;
    if (!/^#{1,6}\s/.test(line) && !/[:：]$/.test(text)) return text;
    fallback ||= text;
  }
  return fallback;
}

/** "4:20", or "1:04:20" past an hour. */
export function clock(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}` : `${minutes}:${pad(seconds % 60)}`;
}

/** The task that got done last. */
export const latestDone = (tasks: readonly TeamTask[]) => tasks
  .filter((task) => task.status === 'done')
  .reduce<TeamTask | null>((last, task) => (!last || (task.finishedAt ?? '') >= (last.finishedAt ?? '') ? task : last), null);
