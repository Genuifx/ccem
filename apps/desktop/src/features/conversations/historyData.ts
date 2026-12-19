import { invoke } from '@tauri-apps/api/core';
import type {
  ConversationDetailPayload,
  ConversationMessageList,
  HistorySessionItem,
  HistorySource,
  HistorySourceFilter,
  WorkspaceOverviewSnapshot,
  WorkspaceOverviewSnapshotPayload,
} from './types';
import { isResumableHistorySource, toSessionKey } from './types';

const HISTORY_CACHE_TTL_MS = 60_000;
const MAX_CONVERSATION_DETAIL_CACHE_ENTRIES = 20;

export interface CachedConversationDetail {
  messages: ConversationMessageList;
  segments: ConversationDetailPayload['segments'];
  toolResultsMerged: boolean;
  warnings: unknown[];
  fetchedAt: number;
}

/** Diagnostic from a partial source failure (e.g. DSH in source=all). */
export interface SourceDiagnostic {
  source: string;
  code: string;
  message: string;
}

/** Structured error from backend history commands. */
export interface HistoryCommandError {
  code: string;
  message: string;
}

/** Backend envelope for list/search results. */
interface HistoryListResult {
  sessions: HistorySessionItem[];
  diagnostics: SourceDiagnostic[];
}

/** Result including diagnostics for the caller to surface. */
export interface HistoryFetchResult {
  sessions: HistorySessionItem[];
  diagnostics: SourceDiagnostic[];
}

/**
 * Normalize a backend error into a HistoryCommandError.
 * Tauri serializes structured errors as objects; legacy strings become generic errors.
 */
export function normalizeHistoryError(err: unknown): HistoryCommandError {
  if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
    return { code: String((err as any).code), message: String((err as any).message) };
  }
  if (typeof err === 'string') {
    return { code: 'unknown', message: err };
  }
  if (err instanceof Error) {
    return { code: 'unknown', message: err.message };
  }
  return { code: 'unknown', message: String(err) };
}

interface HistorySessionCacheEntry {
  data: HistorySessionItem[];
  diagnostics: SourceDiagnostic[];
  fetchedAt: number;
  promise?: Promise<HistoryFetchResult>;
}

interface WorkspaceOverviewCacheEntry {
  data: WorkspaceOverviewSnapshot;
  fetchedAt: number;
  promise?: Promise<WorkspaceOverviewSnapshot>;
}

interface FetchHistorySessionsOptions {
  limit?: number;
}

const historySessionCache = new Map<string, HistorySessionCacheEntry>();
const workspaceOverviewCache = new Map<string, WorkspaceOverviewCacheEntry>();
const conversationDetailCache = new Map<string, CachedConversationDetail>();
// Only the latest request for each identity may populate or evict its cache.
const pendingDetailRequests = new Map<string, symbol>();
let historyCacheGeneration = 0;

export function getCachedConversationDetail(
  session: Pick<HistorySessionItem, 'id' | 'source' | 'codexIsolated'>,
): CachedConversationDetail | null {
  const key = toSessionKey(session);
  const existing = conversationDetailCache.get(key);
  if (!existing) {
    return null;
  }
  // Refresh LRU recency in O(1) via Map insertion order.
  conversationDetailCache.delete(key);
  conversationDetailCache.set(key, existing);
  return existing;
}

export function setCachedConversationDetail(
  session: Pick<HistorySessionItem, 'id' | 'source' | 'codexIsolated'>,
  detail: Omit<CachedConversationDetail, 'fetchedAt'>,
): void {
  const key = toSessionKey(session);
  conversationDetailCache.delete(key);
  conversationDetailCache.set(key, {
    ...detail,
    fetchedAt: Date.now(),
  });
  while (conversationDetailCache.size > MAX_CONVERSATION_DETAIL_CACHE_ENTRIES) {
    const oldestKey = conversationDetailCache.keys().next().value;
    if (oldestKey === undefined) break;
    conversationDetailCache.delete(oldestKey);
  }
}

export function deleteCachedConversationDetail(
  session: Pick<HistorySessionItem, 'id' | 'source' | 'codexIsolated'>,
): void {
  pendingDetailRequests.delete(toSessionKey(session));
  conversationDetailCache.delete(toSessionKey(session));
}

export function getConversationDetailCacheSize(): number {
  return conversationDetailCache.size;
}

function historySessionCacheKey(
  sourceFilter: HistorySourceFilter,
  options: FetchHistorySessionsOptions = {},
): string {
  return options.limit && options.limit > 0
    ? `${sourceFilter}:limit:${options.limit}`
    : `${sourceFilter}:full`;
}

export function normalizeHistorySource(value: unknown): HistorySource | null {
  if (typeof value !== 'string') return null;
  switch (value.toLowerCase()) {
    case 'claude':
      return 'claude';
    case 'codex':
      return 'codex';
    case 'opencode':
      return 'opencode';
    case 'agy':
      return 'agy';
    case 'dsh':
      return 'dsh';
    default:
      // Unknown source — never fallback to claude.
      return null;
  }
}

export function normalizeHistorySessions(data: HistorySessionItem[]): HistorySessionItem[] {
  return data
    .map((session) => {
      const source = normalizeHistorySource(session.source);
      if (source === null) return null; // Drop sessions with unknown source
      return { ...session, source };
    })
    .filter((session): session is HistorySessionItem => session !== null);
}

export function normalizeWorkspaceOverviewSnapshot(
  data: WorkspaceOverviewSnapshotPayload,
): WorkspaceOverviewSnapshot {
  // Workspace never shows DSH — filter at normalization as a second defense line.
  const sessions = normalizeHistorySessions(data.sessions).filter(
    (session) => isResumableHistorySource(session.source),
  );
  const sessionByKey = new Map(sessions.map((session) => [toSessionKey(session), session]));
  const projectNodes = data.projectNodes.map((node) => ({
    project: node.project,
    projectName: node.projectName,
    latestTimestamp: node.latestTimestamp,
    sessions: node.sessionKeys
      ? node.sessionKeys
          .map((sessionKey) => sessionByKey.get(sessionKey))
          .filter((session): session is HistorySessionItem => Boolean(session))
      : normalizeHistorySessions(node.sessions ?? [])
          .filter((session) => isResumableHistorySource(session.source))
          .map((session) =>
            sessionByKey.get(toSessionKey(session)) ?? session
          ),
  }));

  return {
    ...data,
    sessions,
    projectNodes,
  };
}

export function getCachedHistorySessions(
  sourceFilter: HistorySourceFilter,
  options: FetchHistorySessionsOptions = {},
): HistorySessionItem[] | null {
  return historySessionCache.get(historySessionCacheKey(sourceFilter, options))?.data ?? null;
}

export function getCachedDiagnostics(
  sourceFilter: HistorySourceFilter,
  options: FetchHistorySessionsOptions = {},
): SourceDiagnostic[] {
  return historySessionCache.get(historySessionCacheKey(sourceFilter, options))?.diagnostics ?? [];
}

export function isHistoryCacheFresh(
  sourceFilter: HistorySourceFilter,
  options: FetchHistorySessionsOptions = {},
): boolean {
  const entry = historySessionCache.get(historySessionCacheKey(sourceFilter, options));
  return !!entry && Date.now() - entry.fetchedAt < HISTORY_CACHE_TTL_MS;
}

export async function fetchHistorySessions(
  sourceFilter: HistorySourceFilter,
  force = false,
  options: FetchHistorySessionsOptions = {},
): Promise<HistorySessionItem[]> {
  const result = await fetchHistorySessionsWithDiagnostics(sourceFilter, force, options);
  return result.sessions;
}

export async function fetchHistorySessionsWithDiagnostics(
  sourceFilter: HistorySourceFilter,
  force = false,
  options: FetchHistorySessionsOptions = {},
): Promise<HistoryFetchResult> {
  const cacheKey = historySessionCacheKey(sourceFilter, options);
  const cached = historySessionCache.get(cacheKey);
  const generation = historyCacheGeneration;

  if (!force && cached?.data && isHistoryCacheFresh(sourceFilter, options)) {
    return { sessions: cached.data, diagnostics: cached.diagnostics };
  }

  if (!force && cached?.promise) {
    return cached.promise;
  }

  const request = invoke<HistoryListResult>('get_conversation_history', {
    source: sourceFilter === 'all' ? null : sourceFilter,
    limit: options.limit ?? null,
  })
    .then((result) => {
      const normalized = normalizeHistorySessions(result.sessions);
      const diagnostics = result.diagnostics ?? [];
      if (generation !== historyCacheGeneration) return { sessions: normalized, diagnostics };
      historySessionCache.set(cacheKey, {
        data: normalized,
        diagnostics,
        fetchedAt: Date.now(),
      });
      return { sessions: normalized, diagnostics };
    })
    .catch((err) => {
      if (generation !== historyCacheGeneration) throw err;
      if (cached?.data) {
        historySessionCache.set(cacheKey, cached);
      } else {
        historySessionCache.delete(cacheKey);
      }
      throw err;
    });

  historySessionCache.set(cacheKey, {
    data: cached?.data ?? [],
    diagnostics: cached?.diagnostics ?? [],
    fetchedAt: cached?.fetchedAt ?? 0,
    promise: request,
  });

  return request;
}

export async function fetchWorkspaceOverviewSnapshot(
  limit: number,
  force = false,
): Promise<WorkspaceOverviewSnapshot> {
  const options = { limit };
  const cacheKey = historySessionCacheKey('all', options);
  const cached = workspaceOverviewCache.get(cacheKey);
  const generation = historyCacheGeneration;

  if (!force && cached?.data && Date.now() - cached.fetchedAt < HISTORY_CACHE_TTL_MS) {
    return cached.data;
  }

  if (!force && cached?.promise) {
    return cached.promise;
  }

  // Only the cold start uses the local inventory. TTL expiry and explicit
  // refreshes still reconcile the provider even if the page stayed open.
  const cachedOpencode = !force && !cached;
  const request: Promise<WorkspaceOverviewSnapshot> = invoke<WorkspaceOverviewSnapshotPayload>('get_workspace_overview_snapshot', {
    limit,
    cachedOpencode,
  })
    .then(normalizeWorkspaceOverviewSnapshot)
    .then((snapshot) => {
      if (generation !== historyCacheGeneration || workspaceOverviewCache.get(cacheKey)?.promise !== request) {
        return snapshot;
      }
      workspaceOverviewCache.set(cacheKey, {
        data: snapshot,
        fetchedAt: Date.now(),
      });
      // Local-only and full workspace snapshots both omit History sources and diagnostics.
      if (!cachedOpencode && limit > 0) {
        historySessionCache.set(cacheKey, {
          data: snapshot.sessions,
          diagnostics: [],
          fetchedAt: Date.now(),
        });
      }
      return snapshot;
    })
    .catch((err) => {
      if (generation !== historyCacheGeneration || workspaceOverviewCache.get(cacheKey)?.promise !== request) {
        throw err;
      }
      if (cached?.fetchedAt) {
        workspaceOverviewCache.set(cacheKey, { data: cached.data, fetchedAt: cached.fetchedAt });
      } else {
        workspaceOverviewCache.delete(cacheKey);
      }
      throw err;
    });

  workspaceOverviewCache.set(cacheKey, {
    data: cached?.data ?? {
      sessions: [],
      projectNodes: [],
      totalSessions: 0,
      totalProjects: 0,
    },
    fetchedAt: cached?.fetchedAt ?? 0,
    promise: request,
  });

  return request;
}

export async function searchHistorySessions(
  query: string,
  sourceFilter: HistorySourceFilter = 'all',
  limit = 120,
): Promise<HistorySessionItem[]> {
  const result = await searchHistorySessionsWithDiagnostics(query, sourceFilter, limit);
  return result.sessions;
}

export async function searchHistorySessionsWithDiagnostics(
  query: string,
  sourceFilter: HistorySourceFilter = 'all',
  limit = 120,
): Promise<HistoryFetchResult> {
  const result = await invoke<HistoryListResult>('search_conversation_history', {
    query,
    source: sourceFilter === 'all' ? null : sourceFilter,
    limit,
  });
  return {
    sessions: normalizeHistorySessions(result.sessions),
    diagnostics: result.diagnostics ?? [],
  };
}

export async function fetchConversationDetail(session: Pick<HistorySessionItem, 'id' | 'source' | 'codexIsolated'>) {
  const key = toSessionKey(session);
  const request = Symbol();
  pendingDetailRequests.set(key, request);
  let detail: ConversationDetailPayload;
  let current = false;
  try {
    detail = await invoke<ConversationDetailPayload>('get_conversation_detail', {
      sessionId: session.id,
      source: session.source,
      codexIsolated: session.source === 'codex' ? session.codexIsolated ?? false : null,
    });
  } finally {
    current = pendingDetailRequests.get(key) === request;
    if (current) pendingDetailRequests.delete(key);
  }
  const messages = detail.messages as ConversationMessageList;
  if (detail.toolResultsMerged) {
    messages.toolResultsMerged = true;
  }

  const normalized = {
    messages,
    segments: detail.segments,
    toolResultsMerged: detail.toolResultsMerged === true,
    warnings: (detail as any).warnings ?? [],
  };
  if (current) {
    if (messages.length > 0) {
      setCachedConversationDetail(session, normalized);
    } else {
      deleteCachedConversationDetail(session);
    }
  }
  return normalized;
}

export function primeHistoryPage() {
  void fetchHistorySessions('all').catch(() => {});
}

export function invalidateHistoryCache() {
  historyCacheGeneration += 1;
  historySessionCache.clear();
  workspaceOverviewCache.clear();
  pendingDetailRequests.clear();
  conversationDetailCache.clear();
}

/**
 * Isolated uncapped lookup for non-DSH workspace history sessions (beyond the
 * sidebar's 240-session cap). Deliberately bypasses both `historySessionCache`
 * and `workspaceOverviewCache` so deep-link / receipt jumps never pollute the
 * History page's cached list.
 */
export async function fetchUncappedWorkspaceHistorySessionsIsolated(): Promise<HistorySessionItem[]> {
  const snapshot = await invoke<WorkspaceOverviewSnapshotPayload>('get_workspace_overview_snapshot', {
    limit: null,
  });
  return normalizeWorkspaceOverviewSnapshot(snapshot).sessions;
}
