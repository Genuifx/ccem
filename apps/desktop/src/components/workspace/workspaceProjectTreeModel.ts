import type { HistorySessionItem } from '@/features/conversations/types';

/** Fixed sidebar groups for sessions that do not belong to a project. */
export type SidebarGroupId = 'chat' | 'agent' | 'scheduled' | 'temporary';

export interface ProjectNode {
  project: string;
  projectName: string;
  sessions: HistorySessionItem[];
  latestTimestamp: number;
  /** Project directory or fixed group; plain path nodes leave this unset. */
  kind?: 'project' | 'group';
  groupId?: SidebarGroupId;
  /** Directory for new sessions; unset for groups and repositories without a known checkout. */
  createPath?: string;
}

// Align overflow budget with the UI page size so auto-expansion for active
// sessions feels like one extra "Load more" click rather than an unbounded list.
const PRIORITY_OVERFLOW_BUDGET = 6;

export function normalizeProjectPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').trim();
}

export function projectBasename(path: string): string {
  const normalized = normalizeProjectPath(path);
  return normalized.split('/').filter(Boolean).pop() || 'unknown';
}

export function buildProjectNodes(sessions: HistorySessionItem[]): ProjectNode[] {
  const map = new Map<string, ProjectNode>();
  for (const session of sessions) {
    let node = map.get(session.project);
    if (!node) {
      node = {
        project: session.project,
        projectName: session.projectName,
        sessions: [],
        latestTimestamp: 0,
      };
      map.set(session.project, node);
    }
    node.sessions.push(session);
    if (session.timestamp > node.latestTimestamp) {
      node.latestTimestamp = session.timestamp;
    }
  }

  const nodes = Array.from(map.values());
  nodes.sort((left, right) => right.latestTimestamp - left.latestTimestamp);
  for (const node of nodes) {
    node.sessions.sort((left, right) => right.timestamp - left.timestamp);
  }
  return nodes;
}

function projectSessionKey(session: Pick<HistorySessionItem, 'id' | 'source' | 'codexIsolated'>): string {
  return `${session.source}:${session.source === 'codex' && session.codexIsolated ? 'isolated:' : ''}${session.id}`;
}

export type ProjectSessionCanonicalKeyMap = Readonly<Record<string, string | undefined>>;

function canonicalProjectSessionKey(
  session: Pick<HistorySessionItem, 'id' | 'source' | 'codexIsolated'>,
  canonicalKeyBySessionKey: ProjectSessionCanonicalKeyMap,
): string {
  const key = projectSessionKey(session);
  return canonicalKeyBySessionKey[key] ?? key;
}

export interface StabilizeProjectNodeSessionOptions {
  canonicalKeyBySessionKey?: ProjectSessionCanonicalKeyMap;
}

export function stabilizeProjectNodeSessions(
  previousNodes: ProjectNode[],
  nextNodes: ProjectNode[],
  options: StabilizeProjectNodeSessionOptions = {},
): ProjectNode[] {
  if (previousNodes.length === 0 || nextNodes.length === 0) {
    return nextNodes;
  }

  const previousByProject = new Map(previousNodes.map((node) => [node.project, node]));
  const canonicalKeyBySessionKey = options.canonicalKeyBySessionKey ?? {};

  return nextNodes.map((node) => {
    const previousNode = previousByProject.get(node.project);
    if (!previousNode || previousNode.sessions.length === 0 || node.sessions.length <= 1) {
      return node;
    }

    const nextSessionByKey = new Map<string, HistorySessionItem>();
    for (const session of node.sessions) {
      const canonicalKey = canonicalProjectSessionKey(session, canonicalKeyBySessionKey);
      const existing = nextSessionByKey.get(canonicalKey);
      const currentKey = projectSessionKey(session);
      if (!existing || currentKey === canonicalKey) {
        nextSessionByKey.set(canonicalKey, session);
      }
    }
    const retainedSessions: HistorySessionItem[] = [];
    const retainedKeys = new Set<string>();

    for (const previousSession of previousNode.sessions) {
      const key = canonicalProjectSessionKey(previousSession, canonicalKeyBySessionKey);
      const nextSession = nextSessionByKey.get(key);
      if (!nextSession || retainedKeys.has(key)) {
        continue;
      }
      // A newer activity timestamp is an explicit reorder signal.
      if (nextSession.timestamp > previousSession.timestamp) {
        return {
          ...node,
          sessions: [...node.sessions].sort((left, right) => right.timestamp - left.timestamp),
        };
      }
      retainedSessions.push(nextSession);
      retainedKeys.add(key);
    }

    if (retainedSessions.length === 0) {
      return node;
    }

    const newSessions: HistorySessionItem[] = [];
    const seenNewKeys = new Set<string>();
    for (const session of node.sessions) {
      const key = canonicalProjectSessionKey(session, canonicalKeyBySessionKey);
      if (retainedKeys.has(key) || seenNewKeys.has(key)) {
        continue;
      }
      seenNewKeys.add(key);
      newSessions.push(nextSessionByKey.get(key) ?? session);
    }
    if (newSessions.length === 0) {
      const alreadyStable = retainedSessions.every((session, index) => session === node.sessions[index]);
      return alreadyStable ? node : { ...node, sessions: retainedSessions };
    }

    const newestRetainedTimestamp = retainedSessions.reduce(
      (newest, session) => Math.max(newest, session.timestamp),
      Number.NEGATIVE_INFINITY
    );
    const oldestRetainedTimestamp = retainedSessions.reduce(
      (oldest, session) => Math.min(oldest, session.timestamp),
      Number.POSITIVE_INFINITY
    );
    const freshSessions: HistorySessionItem[] = [];
    const restoredSessions: HistorySessionItem[] = [];
    const backfilledSessions: HistorySessionItem[] = [];
    for (const session of newSessions) {
      if (session.timestamp >= newestRetainedTimestamp) {
        freshSessions.push(session);
      } else if (session.timestamp > oldestRetainedTimestamp) {
        // Inside the retained time range: a returning row (e.g. an undone
        // archive), not pagination backfill. Put it back where it was.
        restoredSessions.push(session);
      } else {
        backfilledSessions.push(session);
      }
    }

    const middle = [...retainedSessions];
    for (const session of restoredSessions) {
      const index = middle.findIndex((item) => item.timestamp < session.timestamp);
      middle.splice(index === -1 ? middle.length : index, 0, session);
    }

    return {
      ...node,
      sessions: [...freshSessions, ...middle, ...backfilledSessions],
    };
  });
}

/**
 * Build the rendered page while preserving the canonical stable order.
 * Priority (active/selected) rows are guaranteed visible, but they stay in
 * their original position instead of jumping to the top. The first
 * `visibleCount` rows are shown as the base window; any priority row beyond
 * that window is appended without displacing earlier rows, up to one extra
 * page budget so the list cannot auto-expand without bound.
 */
export function selectVisibleProjectSessions(
  sessions: HistorySessionItem[],
  visibleCount: number,
  prioritySessionKeys: ReadonlySet<string>,
  canonicalKeyBySessionKey: ProjectSessionCanonicalKeyMap = {},
): HistorySessionItem[] {
  const canonicalPriorityKeys = new Set<string>();
  for (const key of prioritySessionKeys) {
    canonicalPriorityKeys.add(canonicalKeyBySessionKey[key] ?? key);
  }

  const pageBudget = Number.isFinite(visibleCount)
    ? Math.max(0, Math.floor(visibleCount))
    : 0;
  const maxVisible = pageBudget + PRIORITY_OVERFLOW_BUDGET;

  const visible: HistorySessionItem[] = [];
  const seenKeys = new Set<string>();
  let count = 0;

  for (const session of sessions) {
    const key = canonicalProjectSessionKey(session, canonicalKeyBySessionKey);
    if (seenKeys.has(key)) {
      continue;
    }
    seenKeys.add(key);

    const isPriority = canonicalPriorityKeys.has(key);
    if (count < pageBudget || (isPriority && count < maxVisible)) {
      visible.push(session);
      count++;
    }
  }

  return visible;
}

/**
 * Local native entries and runtime decorations are sampled independently, so
 * visibility is the union of affirmative activity signals. An explicit
 * decoration `false` suppresses that decoration's visual fallback, but cannot
 * hide a live entry that may have reconnected after the decoration poll.
 */
export function buildProjectPrioritySessionKeys(
  activeSessionKeys: ReadonlySet<string>,
  decorationsBySessionKey: Readonly<Record<string, {
    visualState?: string;
    isActive?: boolean;
  } | undefined>>,
  canonicalKeyBySessionKey: ProjectSessionCanonicalKeyMap = {},
): Set<string> {
  const priorities = new Set<string>();
  for (const key of activeSessionKeys) {
    priorities.add(canonicalKeyBySessionKey[key] ?? key);
  }
  for (const [key, decoration] of Object.entries(decorationsBySessionKey)) {
    const canonicalKey = canonicalKeyBySessionKey[key] ?? key;
    if (decoration?.isActive === true) {
      priorities.add(canonicalKey);
      continue;
    }
    if (decoration?.isActive === false) {
      continue;
    }
    if (decoration?.visualState !== 'processing' && decoration?.visualState !== 'attention') {
      continue;
    }
    priorities.add(canonicalKey);
  }
  return priorities;
}

export type RecentSessionBucketId = 'running' | 'today' | 'yesterday' | 'week' | 'older';

export interface RecentSessionBucket {
  id: RecentSessionBucketId;
  sessions: HistorySessionItem[];
}

function startOfDay(timestamp: number): number {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * Group a time-descending session list into calendar buckets for the flat
 * "recent" sidebar mode: running sessions first (pulled out of time buckets
 * so they never appear twice), then today / yesterday / previous 7 days /
 * older. Empty buckets are skipped. Day boundaries use local midnight.
 */
export function bucketRecentSessions(
  sessions: HistorySessionItem[],
  runningKeys: ReadonlySet<string>,
  options: {
    now?: number;
    keyOf?: (session: HistorySessionItem) => string;
  } = {},
): RecentSessionBucket[] {
  const now = options.now ?? Date.now();
  const keyOf = options.keyOf ?? projectSessionKey;
  const day = 86_400_000;
  const startToday = startOfDay(now);
  const startYesterday = startOfDay(startToday - 1);
  const startWeek = startOfDay(startToday - 7 * day);

  const running: HistorySessionItem[] = [];
  const today: HistorySessionItem[] = [];
  const yesterday: HistorySessionItem[] = [];
  const week: HistorySessionItem[] = [];
  const older: HistorySessionItem[] = [];

  for (const session of sessions) {
    if (runningKeys.has(keyOf(session))) {
      running.push(session);
      continue;
    }
    if (session.timestamp >= startToday) {
      today.push(session);
    } else if (session.timestamp >= startYesterday) {
      yesterday.push(session);
    } else if (session.timestamp >= startWeek) {
      week.push(session);
    } else {
      older.push(session);
    }
  }

  const buckets: RecentSessionBucket[] = [
    { id: 'running', sessions: running },
    { id: 'today', sessions: today },
    { id: 'yesterday', sessions: yesterday },
    { id: 'week', sessions: week },
    { id: 'older', sessions: older },
  ];
  return buckets.filter((bucket) => bucket.sessions.length > 0);
}

export function reconcileProjectOrder(
  previousOrder: string[],
  projectsByPreferredAppendOrder: string[],
): string[] {
  const projectSet = new Set(projectsByPreferredAppendOrder);
  const retained = previousOrder.filter((project) => projectSet.has(project));
  const retainedSet = new Set(retained);
  const appended = projectsByPreferredAppendOrder.filter((project) => !retainedSet.has(project));
  return [...retained, ...appended];
}

export function sortProjectNodesByOrder(nodes: ProjectNode[], projectOrder: string[]): ProjectNode[] {
  if (nodes.length <= 1) {
    return nodes;
  }

  const order = new Map(projectOrder.map((project, index) => [project, index]));
  return [...nodes].sort((left, right) => {
    const leftOrder = order.get(left.project);
    const rightOrder = order.get(right.project);
    if (leftOrder !== undefined && rightOrder !== undefined) {
      return leftOrder - rightOrder;
    }
    if (leftOrder !== undefined) {
      return -1;
    }
    if (rightOrder !== undefined) {
      return 1;
    }
    return right.latestTimestamp - left.latestTimestamp;
  });
}

export const BACKGROUND_SIDEBAR_GROUP_IDS: ReadonlySet<SidebarGroupId> = new Set([
  'agent',
  'scheduled',
  'temporary',
]);

export function isBackgroundSidebarGroup(groupId?: SidebarGroupId): boolean {
  return groupId !== undefined && BACKGROUND_SIDEBAR_GROUP_IDS.has(groupId);
}

export const COLD_PROJECT_RECENCY_WINDOW_MS = 7 * 86_400_000;

export function computeDefaultExpandedProjects(options: {
  projectNodes: readonly ProjectNode[];
  focusedProject?: string | null;
  selectedProject?: string | null;
}): Set<string> {
  const { projectNodes, focusedProject, selectedProject } = options;
  if (projectNodes.length === 0) {
    return new Set();
  }
  const knownProjects = new Set(projectNodes.map((node) => node.project));
  const primaryFocus = (selectedProject && knownProjects.has(selectedProject))
    ? selectedProject
    : (focusedProject && knownProjects.has(focusedProject))
      ? focusedProject
      : null;

  if (primaryFocus) {
    return new Set([primaryFocus]);
  }

  // Fallback when no workspace focus is supplied: expand the newest project,
  // plus at most one second project if it was active within 7 days of the newest.
  const expanded = new Set<string>([projectNodes[0].project]);
  const anchorTimestamp = projectNodes[0].latestTimestamp;
  if (
    projectNodes.length > 1
    && anchorTimestamp - projectNodes[1].latestTimestamp <= COLD_PROJECT_RECENCY_WINDOW_MS
  ) {
    expanded.add(projectNodes[1].project);
  }
  return expanded;
}

export const RECENT_OLDER_AUTO_COLLAPSE_THRESHOLD = 6;

export function shouldAutoCollapseOlderBucket(
  buckets: ReadonlyArray<RecentSessionBucket>,
  selectedKey: string | null,
  keyOf: (session: HistorySessionItem) => string = projectSessionKey,
): boolean {
  const olderBucket = buckets.find((bucket) => bucket.id === 'older');
  if (!olderBucket || olderBucket.sessions.length === 0) {
    return false;
  }
  const recentCount = buckets
    .filter((bucket) => bucket.id !== 'older')
    .reduce((sum, bucket) => sum + bucket.sessions.length, 0);
  if (recentCount < RECENT_OLDER_AUTO_COLLAPSE_THRESHOLD) {
    return false;
  }
  if (selectedKey && olderBucket.sessions.some((session) => keyOf(session) === selectedKey)) {
    return false;
  }
  return true;
}
