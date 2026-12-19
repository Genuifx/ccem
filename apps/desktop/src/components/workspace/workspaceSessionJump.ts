import type { HistorySessionItem } from '@/features/conversations/types';
import type { NativeSessionSummary } from '@/lib/tauri-ipc';
import type { CcemSessionLinkSource } from './sessionLinks';

export interface HistorySessionMatchTarget {
  runtimeId: string;
  providerSessionId?: string | null;
  source?: CcemSessionLinkSource | null;
  /** Codex isolation profile (`true` isolated, `false` shared) when known. */
  codexIsolated?: boolean | null;
  /** Expected project working directory when known. */
  projectDir?: string | null;
}

export function normalizeSessionProjectPath(project: string | null | undefined): string {
  return (project ?? '').replace(/\\/g, '/').replace(/\/+$/, '').trim();
}

export function matchesHistorySessionTarget(
  session: Pick<HistorySessionItem, 'id' | 'source' | 'codexIsolated' | 'project'>,
  target: HistorySessionMatchTarget,
): boolean {
  if (target.source && session.source !== target.source) {
    return false;
  }
  if (
    session.source === 'codex'
    && target.codexIsolated != null
    && Boolean(session.codexIsolated) !== Boolean(target.codexIsolated)
  ) {
    return false;
  }
  const expectedProject = normalizeSessionProjectPath(target.projectDir);
  const actualProject = normalizeSessionProjectPath(session.project);
  if (expectedProject && actualProject && expectedProject !== actualProject) {
    return false;
  }
  if (session.id === target.runtimeId) {
    return true;
  }
  if (target.providerSessionId && session.id === target.providerSessionId) {
    return true;
  }
  return false;
}

/**
 * Constructs a fallback `HistorySessionItem` from a stopped native runtime
 * record when no matching entry exists in sidebar, archive, or uncapped history.
 *
 * Preserves the real `provider_session_id` and `codex_isolated` profile when
 * available so continuation targets the actual provider session. When no valid
 * provider session ID exists, marks the item `nativeOnlyReadOnly: true` so the
 * Workspace opens it in read-only mode instead of sending a runtime ID as a
 * provider session ID.
 */
export function buildNativeFallbackHistorySession(
  nativeSession: Pick<
    NativeSessionSummary,
    | 'runtime_id'
    | 'provider_session_id'
    | 'codex_isolated'
    | 'display_title'
    | 'initial_user_prompt'
    | 'updated_at'
    | 'created_at'
    | 'project_dir'
    | 'env_name'
  >,
  source: CcemSessionLinkSource,
  projectName: string,
): HistorySessionItem {
  const providerSessionId = nativeSession.provider_session_id?.trim() || null;
  const hasProviderIdentity = Boolean(providerSessionId);
  const timestamp = Date.parse(nativeSession.updated_at || nativeSession.created_at) || Date.now();
  return {
    id: providerSessionId ?? nativeSession.runtime_id,
    source,
    codexIsolated: source === 'codex' ? Boolean(nativeSession.codex_isolated) : undefined,
    display: nativeSession.display_title?.trim()
      || nativeSession.initial_user_prompt?.trim()
      || nativeSession.runtime_id,
    timestamp,
    project: nativeSession.project_dir,
    projectName,
    envName: nativeSession.env_name,
    configSource: hasProviderIdentity ? 'ccem' : 'native',
    nativeOnlyReadOnly: hasProviderIdentity ? undefined : true,
  };
}

/**
 * Whether a selected history session supports inline continuation in Workspace.
 * OpenCode, DSH, and native-only fallback sessions without a valid provider
 * session ID are read-only in the inline composer.
 */
export function canContinueWorkspaceHistorySession(
  session: Pick<HistorySessionItem, 'source' | 'nativeOnlyReadOnly'> | null | undefined,
): boolean {
  if (!session) {
    return false;
  }
  if (session.source === 'opencode' || session.source === 'dsh') {
    return false;
  }
  if (session.nativeOnlyReadOnly) {
    return false;
  }
  return true;
}

export interface FallbackHistorySessionLookupDeps {
  sidebarSessions: HistorySessionItem[];
  refreshSidebarSessions: () => Promise<HistorySessionItem[] | null | undefined>;
  loadArchivedSessions: () => Promise<HistorySessionItem[]>;
  loadUncappedHistorySessions: () => Promise<HistorySessionItem[]>;
}

export interface FallbackHistorySessionMatch {
  session: HistorySessionItem;
  fromArchiveOrUncapped: boolean;
}

/**
 * Resolves a non-live source session across:
 *   1. Current sidebar sessions (up to 240 non-archived)
 *   2. Refreshed sidebar snapshot
 *   3. Archived sessions (`get_archived_sessions`)
 *   4. Isolated uncapped workspace snapshot (beyond the 240-session cap)
 */
export async function resolveFallbackHistorySession(
  target: HistorySessionMatchTarget,
  deps: FallbackHistorySessionLookupDeps,
): Promise<FallbackHistorySessionMatch | null> {
  const sidebarMatch = deps.sidebarSessions.find((session) =>
    matchesHistorySessionTarget(session, target),
  );
  if (sidebarMatch) {
    return { session: sidebarMatch, fromArchiveOrUncapped: false };
  }

  const refreshed = await deps.refreshSidebarSessions().catch(() => null);
  const refreshedMatch = refreshed?.find((session) =>
    matchesHistorySessionTarget(session, target),
  );
  if (refreshedMatch) {
    return { session: refreshedMatch, fromArchiveOrUncapped: false };
  }

  const archived = await deps.loadArchivedSessions().catch(() => [] as HistorySessionItem[]);
  const archivedMatch = archived.find((session) =>
    matchesHistorySessionTarget(session, target),
  );
  if (archivedMatch) {
    return { session: archivedMatch, fromArchiveOrUncapped: true };
  }

  const uncapped = await deps.loadUncappedHistorySessions().catch(() => [] as HistorySessionItem[]);
  const uncappedMatch = uncapped.find((session) =>
    matchesHistorySessionTarget(session, target),
  );
  if (uncappedMatch) {
    return { session: uncappedMatch, fromArchiveOrUncapped: true };
  }

  return null;
}
