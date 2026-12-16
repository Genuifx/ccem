import { normalizeProjectPath } from '@/components/workspace/workspaceProjectTreeModel';
import type { HistorySessionItem } from '@/features/conversations/types';
import type { LeadEntry } from '@/store';
import type { LeadOverview, LeadView } from '@/types/lead';

export function leadEntryFromView(view: LeadView): LeadEntry {
  return {
    id: view.id,
    name: view.name,
    avatar: view.avatar,
    runtimeId: view.lead?.runtimeId ?? null,
    link: view.lead?.link ?? null,
    notebookDir: view.notebookDir || null,
    openAsks: view.asks.length,
  };
}

export function leadEntriesFromOverview(overview: LeadOverview): LeadEntry[] {
  return overview.leads.map(leadEntryFromView);
}

/** macOS transcripts may record `/tmp` as `/private/tmp`; compare both as one. */
export function leadDirKey(path: string | null | undefined): string | null {
  if (!path?.trim()) return null;
  return normalizeProjectPath(path).toLowerCase().replace(/^\/private(?=\/(?:tmp|var)(?:\/|$))/, '');
}

/** The notebooks of every lead, compared as `leadDirKey`s. */
export function leadDirKeys(leads: ReadonlyArray<Pick<LeadEntry, 'notebookDir'>>): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const lead of leads) {
    const key = leadDirKey(lead.notebookDir);
    if (key) keys.add(key);
  }
  return keys;
}

/** Each lead, current or retired, runs in its notebook: those rows belong to the lead rows. */
export function isLeadSession(session: Pick<HistorySessionItem, 'project'>, notebookKeys: ReadonlySet<string>): boolean {
  const key = leadDirKey(session.project);
  return key !== null && notebookKeys.has(key);
}

/** Returns the same array when nothing is dropped, so memoized consumers keep their identity. */
export function withoutLeadSessions<T extends Pick<HistorySessionItem, 'project'>>(
  sessions: T[],
  notebookKeys: ReadonlySet<string>,
): T[] {
  if (notebookKeys.size === 0) return sessions;
  const kept = sessions.filter((session) => !isLeadSession(session, notebookKeys));
  return kept.length === sessions.length ? sessions : kept;
}

export function withoutLeadNodes<N extends { sessions: HistorySessionItem[] }>(
  nodes: N[],
  notebookKeys: ReadonlySet<string>,
): N[] {
  if (notebookKeys.size === 0) return nodes;
  let changed = false;
  const kept: N[] = [];
  for (const node of nodes) {
    const sessions = withoutLeadSessions(node.sessions, notebookKeys);
    if (sessions === node.sessions) {
      kept.push(node);
      continue;
    }
    changed = true;
    if (sessions.length > 0) kept.push({ ...node, sessions });
  }
  return changed ? kept : nodes;
}
