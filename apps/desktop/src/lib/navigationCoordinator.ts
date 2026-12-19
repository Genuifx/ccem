import { buildNativeFallbackHistorySession } from '@/components/workspace/workspaceSessionJump';
import type { HistoryCommandError } from '@/features/conversations/historyData';
import type { HistorySessionItem } from '@/features/conversations/types';
import { toSessionKey } from '@/features/conversations/types';
import type { NativeSessionSummary } from '@/lib/tauri-ipc';
import {
  BoundedSessionIdentityMap,
  MAX_NAV_HISTORY_ENTRIES,
  buildWorkspaceSessionKey,
  canGoBack,
  canGoForward,
  clearSessionArchivedFlag,
  collapseAdjacentDuplicates,
  createNavigationHistory,
  enrichSessionIdentity,
  isCodexIsolated,
  promoteHistorySessionToLive,
  providerToHistorySource,
  pushNavEntry,
  removeNavEntryAt,
  replaceCurrentNavEntry,
  type NavEntry,
  type NavigationDirection,
  type NavigationHistoryState,
  type NonWorkspaceTab,
  type SessionIdentityPatch,
  type WorkspaceComposeTarget,
  type WorkspaceSessionTarget,
} from './navigationHistory';

export type WorkspaceSessionReplayOutcome =
  | { status: 'applied'; enrichedEntry?: NavEntry }
  | { status: 'stale' }
  | { status: 'not_found' }
  | { status: 'error'; error: HistoryCommandError };

export interface OptimisticWorkspaceReplayResult {
  status: 'applied';
  enrichedEntry?: NavEntry;
  /**
   * Non-blocking background authoritative verification (Stale-While-Revalidate).
   * Runs strictly after the optimistic switch and cursor commit, guarded by
   * `isCurrent(token)`.
   */
  backgroundVerify?: () => Promise<WorkspaceSessionReplayOutcome>;
  rollback?: () => void;
}

export interface NavigationReplayAdapter {
  activateTab: (tab: NonWorkspaceTab) => void;
  activateWorkspaceCompose: (target: WorkspaceComposeTarget, token: number) => void;
  /**
   * Optional synchronous optimistic switch for targets already known in
   * frontend memory (active live entry, split pane, or loaded history session).
   * Return `null` on cache miss to fall through to async `replayWorkspaceSession`.
   */
  replayWorkspaceSessionSync?: (
    target: WorkspaceSessionTarget,
    token: number,
    preTraversalState: NavigationHistoryState,
  ) => OptimisticWorkspaceReplayResult | null;
  replayWorkspaceSession: (
    target: WorkspaceSessionTarget,
    token: number,
  ) => Promise<WorkspaceSessionReplayOutcome>;
  onSkippedMissing?: (entry: NavEntry) => void;
  onReplayError?: (entry: NavEntry, error: HistoryCommandError) => void;
}

export interface NavigationCoordinatorSnapshot {
  state: NavigationHistoryState;
  canGoBack: boolean;
  canGoForward: boolean;
  isTraversing: boolean;
}

export type NavigationCoordinatorListener = (snapshot: NavigationCoordinatorSnapshot) => void;

export interface NavigationCoordinator {
  getSnapshot: () => NavigationCoordinatorSnapshot;
  getState: () => NavigationHistoryState;
  subscribe: (listener: NavigationCoordinatorListener) => () => void;
  /** Monotonic token incremented by every new navigation or replay. */
  currentGeneration: () => number;
  beginNavigation: () => number;
  isCurrent: (token: number) => boolean;
  /** Record a user-driven navigation (pushes to history & invalidates in-flight ops). */
  recordNavigation: (entry: NavEntry, token?: number) => number;
  /** Replace current entry in-place (e.g. cold-start hydration) only if token is still current. */
  replaceCurrent: (entry: NavEntry, expectedToken?: number) => boolean;
  /** Restore a prior stack snapshot (used when a background SWR downgrade is canceled). */
  restoreState: (snapshotState: NavigationHistoryState) => void;
  /** Enrich runtime/provider identity across stack entries and bounded cache. */
  observeNativeSummaries: (
    summaries: readonly Pick<
      NativeSessionSummary,
      'runtime_id' | 'provider' | 'codex_isolated' | 'provider_session_id' | 'project_dir'
    >[],
  ) => void;
  observeSessionIdentity: (patch: SessionIdentityPatch) => void;
  promoteHistoryToLive: (
    promotion: {
      source: WorkspaceSessionTarget['source'];
      codexIsolated: boolean;
      providerSessionId: string;
      runtimeId: string;
      project?: string | null;
    },
    options?: { allowPush?: boolean; preserveExplicitHistory?: boolean },
  ) => void;
  observeSessionUnarchived: (session: {
    source: WorkspaceSessionTarget['source'];
    codexIsolated: boolean;
    sessionId: string;
  }) => void;
  getIdentityCache: () => BoundedSessionIdentityMap;
  traverse: (
    direction: NavigationDirection,
    adapter: NavigationReplayAdapter,
  ) => Promise<'applied' | 'noop' | 'stale' | 'exhausted' | 'error'>;
}

export function createNavigationCoordinator(
  initialEntry: NavEntry,
  options?: { maxEntries?: number; maxIdentityCacheSize?: number },
): NavigationCoordinator {
  const maxEntries = options?.maxEntries ?? MAX_NAV_HISTORY_ENTRIES;
  const identityCache = new BoundedSessionIdentityMap(options?.maxIdentityCacheSize);
  let state = createNavigationHistory(initialEntry);
  let generation = 0;
  let activeTraversalToken: number | null = null;
  let pendingTargetIndex: number | null = null;
  // Mutable view of the in-flight traversal's working stack so identities
  // observed during async replay are preserved instead of overwritten on commit.
  let activeTraversalState: NavigationHistoryState | null = null;
  const listeners = new Set<NavigationCoordinatorListener>();

  const buildSnapshot = (): NavigationCoordinatorSnapshot => {
    const effectiveState = pendingTargetIndex !== null
      ? {
          entries: (activeTraversalState ?? state).entries,
          index: Math.max(0, Math.min(pendingTargetIndex, (activeTraversalState ?? state).entries.length - 1)),
        }
      : state;
    return {
      state,
      canGoBack: canGoBack(effectiveState),
      canGoForward: canGoForward(effectiveState),
      isTraversing: activeTraversalToken !== null,
    };
  };

  // Referentially stable snapshot for React 18 `useSyncExternalStore`.
  let cachedSnapshot: NavigationCoordinatorSnapshot = buildSnapshot();

  const emit = () => {
    cachedSnapshot = buildSnapshot();
    for (const listener of listeners) {
      listener(cachedSnapshot);
    }
  };

  const setState = (next: NavigationHistoryState) => {
    if (next === state) return;
    state = next;
    emit();
  };

  const advanceGeneration = (options?: { preservePendingTarget?: boolean }): number => {
    generation += 1;
    if (!options?.preservePendingTarget) {
      const hadPendingTraversal =
        activeTraversalToken !== null
        || pendingTargetIndex !== null
        || activeTraversalState !== null;
      activeTraversalToken = null;
      pendingTargetIndex = null;
      activeTraversalState = null;
      if (hadPendingTraversal) {
        emit();
      }
    }
    return generation;
  };

  const beginNavigation = (): number => advanceGeneration({ preservePendingTarget: false });

  const isCurrent = (token: number): boolean => token === generation;

  const enrichEntryFromCache = (entry: NavEntry): NavEntry => {
    if (entry.kind !== 'workspace' || entry.target.mode !== 'session') {
      return entry;
    }
    const target = entry.target;
    if (target.providerSessionId || !target.runtimeId) {
      return entry;
    }
    const providerId = identityCache.findProviderSessionId(
      target.source,
      target.codexIsolated,
      target.runtimeId,
    );
    if (!providerId) {
      return entry;
    }
    return {
      kind: 'workspace',
      target: {
        ...target,
        sessionKey: buildWorkspaceSessionKey(target.source, providerId, target.codexIsolated),
        sessionId: providerId,
        providerSessionId: providerId,
      },
    };
  };

  const applyIdentityPatchToBothStates = (patch: SessionIdentityPatch) => {
    const nextState = enrichSessionIdentity(state, patch);
    if (activeTraversalState) {
      const enrichedAnchor = enrichSessionIdentity(activeTraversalState, patch);
      const enrichedTarget = pendingTargetIndex !== null
        ? enrichSessionIdentity({ entries: activeTraversalState.entries, index: pendingTargetIndex }, patch)
        : null;
      activeTraversalState = enrichedAnchor;
      if (enrichedTarget) {
        pendingTargetIndex = enrichedTarget.index;
      }
    }
    setState(nextState);
  };

  const coordinator: NavigationCoordinator = {
    getSnapshot: () => cachedSnapshot,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    currentGeneration: () => generation,
    beginNavigation,
    isCurrent,
    recordNavigation(entry, providedToken) {
      const token = providedToken ?? beginNavigation();
      if (providedToken !== undefined && !isCurrent(providedToken)) {
        return token;
      }
      pendingTargetIndex = null;
      activeTraversalToken = null;
      activeTraversalState = null;
      const enriched = enrichEntryFromCache(entry);
      const next = pushNavEntry(state, enriched, maxEntries);
      if (next !== state) {
        state = next;
        emit();
      }
      return token;
    },
    replaceCurrent(entry, expectedToken) {
      if (expectedToken !== undefined && !isCurrent(expectedToken)) {
        return false;
      }
      const enriched = enrichEntryFromCache(entry);
      const next = replaceCurrentNavEntry(state, enriched);
      if (next !== state) {
        state = next;
        emit();
      }
      return true;
    },
    restoreState(snapshotState) {
      activeTraversalToken = null;
      pendingTargetIndex = null;
      activeTraversalState = null;
      state = collapseAdjacentDuplicates(snapshotState.entries, snapshotState.index);
      emit();
    },
    observeNativeSummaries(summaries) {
      for (const summary of summaries) {
        const record = identityCache.recordNativeSummary(summary);
        if (record.providerSessionId || record.project) {
          applyIdentityPatchToBothStates({
            source: record.source,
            codexIsolated: record.codexIsolated,
            runtimeId: record.runtimeId,
            providerSessionId: record.providerSessionId,
            project: record.project,
          });
        }
      }
    },
    observeSessionIdentity(patch) {
      const record = identityCache.record(patch);
      applyIdentityPatchToBothStates({
        source: record.source,
        codexIsolated: record.codexIsolated,
        runtimeId: record.runtimeId,
        providerSessionId: record.providerSessionId,
        project: record.project,
      });
    },
    promoteHistoryToLive(promotion, options) {
      identityCache.record({
        source: promotion.source,
        codexIsolated: promotion.codexIsolated,
        runtimeId: promotion.runtimeId,
        providerSessionId: promotion.providerSessionId,
        project: promotion.project,
      });
      const nextState = promoteHistorySessionToLive(state, promotion, options);
      if (activeTraversalState) {
        const promotedAnchor = promoteHistorySessionToLive(activeTraversalState, promotion, options);
        const promotedTarget = pendingTargetIndex !== null
          ? promoteHistorySessionToLive(
            { entries: activeTraversalState.entries, index: pendingTargetIndex },
            promotion,
            options,
          )
          : null;
        activeTraversalState = promotedAnchor;
        if (promotedTarget) {
          pendingTargetIndex = promotedTarget.index;
        }
      }
      setState(nextState);
    },
    observeSessionUnarchived(session) {
      const nextState = clearSessionArchivedFlag(state, session);
      if (activeTraversalState) {
        const clearedAnchor = clearSessionArchivedFlag(activeTraversalState, session);
        const clearedTarget = pendingTargetIndex !== null
          ? clearSessionArchivedFlag(
            { entries: activeTraversalState.entries, index: pendingTargetIndex },
            session,
          )
          : null;
        activeTraversalState = clearedAnchor;
        if (clearedTarget) {
          pendingTargetIndex = clearedTarget.index;
        }
      }
      setState(nextState);
    },
    getIdentityCache: () => identityCache,
    async traverse(direction, adapter) {
      // Rapid consecutive clicks step from the currently targeted index rather
      // than stalling at the still-uncommitted `state.index`.
      const workingBase = activeTraversalState ?? state;
      const baseIndex = pendingTargetIndex ?? workingBase.index;
      const initialCandidate = direction === 'back' ? baseIndex - 1 : baseIndex + 1;
      if (initialCandidate < 0 || initialCandidate >= workingBase.entries.length) {
        return 'noop';
      }

      const token = advanceGeneration({ preservePendingTarget: true });
      activeTraversalToken = token;
      activeTraversalState = { entries: [...workingBase.entries], index: workingBase.index };
      pendingTargetIndex = initialCandidate;
      emit();

      let candidateIndex: number | null = initialCandidate;
      let skippedAnyMissing = false;

      try {
        while (candidateIndex !== null) {
          if (!isCurrent(token)) {
            return 'stale';
          }
          const currentWorking = activeTraversalState ?? state;
          const rawEntry: NavEntry | undefined = currentWorking.entries[candidateIndex];
          if (!rawEntry) {
            break;
          }
          const entry = enrichEntryFromCache(rawEntry);
          pendingTargetIndex = candidateIndex;

          if (entry.kind === 'tab') {
            adapter.activateTab(entry.tab);
            if (!isCurrent(token)) {
              return 'stale';
            }
            const latestWorking = activeTraversalState ?? currentWorking;
            const commitIdx = Math.max(0, Math.min(pendingTargetIndex ?? candidateIndex, latestWorking.entries.length - 1));
            state = collapseAdjacentDuplicates(latestWorking.entries, commitIdx);
            pendingTargetIndex = null;
            activeTraversalState = null;
            emit();
            return 'applied';
          }

          if (entry.target.mode === 'compose') {
            adapter.activateWorkspaceCompose(entry.target, token);
            if (!isCurrent(token)) {
              return 'stale';
            }
            const latestWorking = activeTraversalState ?? currentWorking;
            const commitIdx = Math.max(0, Math.min(pendingTargetIndex ?? candidateIndex, latestWorking.entries.length - 1));
            state = collapseAdjacentDuplicates(latestWorking.entries, commitIdx);
            activeTraversalToken = null;
            pendingTargetIndex = null;
            activeTraversalState = null;
            emit();
            return 'applied';
          }

          // optimistic instant-switch fast path (Stale-While-Revalidate):
          // when the target is already known in frontend memory, switch UI and
          // commit the cursor synchronously without awaiting any IPC.
          if (adapter.replayWorkspaceSessionSync) {
            const originalCandidateIndex = candidateIndex;
            const preTraversalSnapshot: NavigationHistoryState = {
              entries: [...currentWorking.entries],
              index: currentWorking.index,
            };
            const syncOutcome = adapter.replayWorkspaceSessionSync(
              entry.target,
              token,
              preTraversalSnapshot,
            );
            if (syncOutcome && syncOutcome.status === 'applied') {
              if (!isCurrent(token)) {
                return 'stale';
              }
              const latestWorking = activeTraversalState ?? currentWorking;
              const resolvedIdx = Math.max(
                0,
                Math.min(pendingTargetIndex ?? candidateIndex, latestWorking.entries.length - 1),
              );
              const nextEntries = [...latestWorking.entries];
              if (syncOutcome.enrichedEntry) {
                nextEntries[resolvedIdx] = syncOutcome.enrichedEntry;
              }
              state = collapseAdjacentDuplicates(nextEntries, resolvedIdx);
              activeTraversalToken = null;
              pendingTargetIndex = null;
              activeTraversalState = null;
              emit();

              const backgroundVerify = syncOutcome.backgroundVerify;
              if (backgroundVerify) {
                const verify = async (): Promise<WorkspaceSessionReplayOutcome> => {
                  try {
                    return await backgroundVerify();
                  } catch (error) {
                    return { status: 'error', error: { code: 'unknown', message: String(error) } };
                  }
                };
                void verify().then((verifyOutcome) => {
                  if (!isCurrent(token) || verifyOutcome.status === 'stale') {
                    return;
                  }
                  if (verifyOutcome.status === 'applied') {
                    if (verifyOutcome.enrichedEntry) {
                      const updated = [...state.entries];
                      updated[state.index] = verifyOutcome.enrichedEntry;
                      state = collapseAdjacentDuplicates(updated, state.index);
                      emit();
                    }
                    return;
                  }
                  // The cursor moved before verification. Restore the rendered
                  // origin and its cursor together, even at the end of the stack.
                  syncOutcome.rollback?.();
                  state = preTraversalSnapshot;
                  const origin = state.entries[state.index];
                  if (origin?.kind === 'tab') adapter.activateTab(origin.tab);
                  if (verifyOutcome.status === 'error') {
                    emit();
                    adapter.onReplayError?.(entry, verifyOutcome.error);
                    return;
                  }
                  adapter.onSkippedMissing?.(entry);
                  const removed = removeNavEntryAt(state, originalCandidateIndex, direction);
                  state = removed.state;
                  emit();
                  if (removed.nextCandidateIndex !== null) {
                    // Reuse the normal skip loop for any further missing entries.
                    void coordinator.traverse(direction, {
                      ...adapter, replayWorkspaceSessionSync: undefined, onSkippedMissing: undefined,
                    });
                  }
                }).catch((err) => {
                  console.error('Background navigation SWR verification failed:', err);
                });
              }
              return 'applied';
            }
          }

          const outcome = await adapter.replayWorkspaceSession(entry.target, token);
          if (!isCurrent(token) || outcome.status === 'stale') {
            return 'stale';
          }

          // Re-read `activeTraversalState` after await so identities observed
          // during async replay are preserved on commit.
          const latestWorking = activeTraversalState ?? currentWorking;
          const resolvedIdx = Math.max(
            0,
            Math.min(pendingTargetIndex ?? candidateIndex, latestWorking.entries.length - 1),
          );

          if (outcome.status === 'applied') {
            const nextEntries = [...latestWorking.entries];
            if (outcome.enrichedEntry) {
              nextEntries[resolvedIdx] = outcome.enrichedEntry;
            }
            state = collapseAdjacentDuplicates(nextEntries, resolvedIdx);
            pendingTargetIndex = null;
            activeTraversalState = null;
            emit();
            return 'applied';
          }

          if (outcome.status === 'error') {
            // Preserve the entry (including any identities learned during replay)
            // and keep cursor pinned to the still-rendered screen.
            state = collapseAdjacentDuplicates(latestWorking.entries, latestWorking.index);
            pendingTargetIndex = null;
            activeTraversalState = null;
            emit();
            adapter.onReplayError?.(entry, outcome.error);
            return 'error';
          }

          // Confirmed missing: drop this dead node and continue in the same direction.
          if (!skippedAnyMissing) {
            skippedAnyMissing = true;
            adapter.onSkippedMissing?.(entry);
          }
          const removed = removeNavEntryAt(latestWorking, resolvedIdx, direction);
          activeTraversalState = removed.state;
          candidateIndex = removed.nextCandidateIndex;
          pendingTargetIndex = candidateIndex;
        }

        if (!isCurrent(token)) {
          return 'stale';
        }
        // All candidates in `direction` were confirmed missing; persist pruned stack
        // while keeping cursor on the currently rendered entry.
        const finalWorking = activeTraversalState ?? state;
        state = collapseAdjacentDuplicates(finalWorking.entries, finalWorking.index);
        pendingTargetIndex = null;
        activeTraversalState = null;
        emit();
        return 'exhausted';
      } finally {
        if (activeTraversalToken === token) {
          activeTraversalToken = null;
          pendingTargetIndex = null;
          activeTraversalState = null;
          emit();
        }
      }
    },
  };
  return coordinator;
}

/**
 * Shared resolution logic for replaying a `WorkspaceSessionTarget` without
 * modifying Rust IPC. Executable directly in both production Workspace and
 * automated tests with delayed Promise IPC doubles.
 */
export type ResolvedWorkspaceReplayTarget =
  | { kind: 'stale' }
  | { kind: 'split_pane'; paneId: string; sessionKey: string | null }
  | { kind: 'live'; session: NativeSessionSummary }
  | {
      kind: 'history';
      session: HistorySessionItem;
      isArchived: boolean;
      readOnly: boolean;
      nativeHistorySession: NativeSessionSummary | null;
      prefetchedDetail?: {
        messages: import('@/features/conversations/types').ConversationMessageData[];
        segments: import('@/features/conversations/types').HistorySegment[];
      };
    }
  | { kind: 'not_found' }
  | { kind: 'error'; error: HistoryCommandError };

export interface WorkspaceSessionResolutionDeps {
  isCurrent: (token: number) => boolean;
  isSplitViewActive: () => boolean;
  findMatchingSplitPaneId: (target: WorkspaceSessionTarget) => { paneId: string; sessionKey: string | null } | null;
  getLiveSessions: () => readonly NativeSessionSummary[];
  canRestoreLive: (session: NativeSessionSummary) => boolean;
  getLoadedHistorySessions: () => readonly HistorySessionItem[];
  isLocallyArchived: (session: Pick<HistorySessionItem, 'source' | 'id' | 'timestamp'>) => boolean;
  isArchiveOverlayLoaded: () => boolean;
  lookupCachedProviderSessionId: (
    source: WorkspaceSessionTarget['source'],
    codexIsolated: boolean,
    runtimeId: string | null,
  ) => string | null;
  observeNativeSummaries: (summaries: readonly NativeSessionSummary[]) => void;
  listNativeSessions: () => Promise<NativeSessionSummary[]>;
  fetchFullOverviewSnapshot: () => Promise<{ sessions: HistorySessionItem[] }>;
  getArchivedSessions: () => Promise<HistorySessionItem[]>;
  fetchConversationDetail: (
    session: Pick<HistorySessionItem, 'id' | 'source' | 'codexIsolated'>,
  ) => Promise<{
    messages: import('@/features/conversations/types').ConversationMessageData[];
    segments: import('@/features/conversations/types').HistorySegment[];
  }>;
  normalizeError: (err: unknown) => HistoryCommandError;
}

export function nativeSessionMatchesTarget(
  nativeSession: Pick<
    NativeSessionSummary,
    'runtime_id' | 'provider' | 'codex_isolated' | 'provider_session_id'
  >,
  target: WorkspaceSessionTarget,
  effectiveProviderId: string | null,
): boolean {
  const source = providerToHistorySource(nativeSession.provider);
  const isolated = isCodexIsolated(source, nativeSession.codex_isolated);
  if (source !== target.source || isolated !== target.codexIsolated) {
    return false;
  }
  if (target.runtimeId && nativeSession.runtime_id === target.runtimeId) {
    return true;
  }
  if (
    effectiveProviderId
    && nativeSession.provider_session_id
    && nativeSession.provider_session_id === effectiveProviderId
  ) {
    return true;
  }
  if (nativeSession.runtime_id === target.sessionId) {
    return true;
  }
  if (nativeSession.provider_session_id && nativeSession.provider_session_id === target.sessionId) {
    return true;
  }
  return false;
}

export function historySessionMatchesTarget(
  session: Pick<HistorySessionItem, 'id' | 'source' | 'codexIsolated'>,
  target: WorkspaceSessionTarget,
  effectiveProviderId: string | null,
): boolean {
  const isolated = isCodexIsolated(session.source, session.codexIsolated);
  if (session.source !== target.source || isolated !== target.codexIsolated) {
    return false;
  }
  if (effectiveProviderId && session.id === effectiveProviderId) {
    return true;
  }
  if (session.id === target.sessionId) {
    return true;
  }
  if (target.runtimeId && session.id === target.runtimeId) {
    return true;
  }
  return false;
}

export interface OptimisticWorkspaceSessionDeps {
  isSplitViewActive: () => boolean;
  findMatchingSplitPaneId: (target: WorkspaceSessionTarget) => { paneId: string; sessionKey: string | null } | null;
  getLiveSessions: () => readonly NativeSessionSummary[];
  canRestoreLive: (session: NativeSessionSummary) => boolean;
  getLoadedHistorySessions: () => readonly HistorySessionItem[];
  getCachedConversationDetail?: (
    session: Pick<HistorySessionItem, 'id' | 'source' | 'codexIsolated'>,
  ) => {
    messages: import('@/features/conversations/types').ConversationMessageData[];
    segments: import('@/features/conversations/types').HistorySegment[];
  } | null;
  isLocallyArchived: (session: Pick<HistorySessionItem, 'source' | 'id' | 'timestamp'>) => boolean;
  isArchiveOverlayLoaded: () => boolean;
  lookupCachedProviderSessionId: (
    source: WorkspaceSessionTarget['source'],
    codexIsolated: boolean,
    runtimeId: string | null,
  ) => string | null;
}

export type OptimisticWorkspaceReplayTarget =
  | { kind: 'split_pane'; paneId: string; sessionKey: string | null }
  | { kind: 'live'; session: NativeSessionSummary }
  | {
      kind: 'history';
      session: HistorySessionItem;
      isArchived: boolean;
      readOnly: boolean;
      cachedDetail: {
        messages: import('@/features/conversations/types').ConversationMessageData[];
        segments: import('@/features/conversations/types').HistorySegment[];
      };
    };

/**
 * Pure synchronous optimistic target resolver for Back/Forward
 * replay. Returns a target immediately when already known in frontend memory,
 * or `null` to fall back to authoritative async resolution (e.g. >240 older
 * sessions or unloaded archive entries).
 */
export function resolveWorkspaceSessionOptimisticTarget(
  target: WorkspaceSessionTarget,
  deps: OptimisticWorkspaceSessionDeps,
): OptimisticWorkspaceReplayTarget | null {
  if (deps.isSplitViewActive()) {
    const splitMatch = deps.findMatchingSplitPaneId(target);
    if (splitMatch) {
      return { kind: 'split_pane', paneId: splitMatch.paneId, sessionKey: splitMatch.sessionKey };
    }
  }

  const effectiveProviderId = target.providerSessionId
    || deps.lookupCachedProviderSessionId(target.source, target.codexIsolated, target.runtimeId)
    || null;

  if (!target.forceHistory) {
    const matchingLive = deps
      .getLiveSessions()
      .filter((session) => nativeSessionMatchesTarget(session, target, effectiveProviderId))
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0] ?? null;
    if (matchingLive && deps.canRestoreLive(matchingLive)) {
      const liveArchived = deps.isLocallyArchived({
        source: target.source,
        id: effectiveProviderId || matchingLive.provider_session_id?.trim() || matchingLive.runtime_id,
        timestamp: Date.parse(matchingLive.updated_at) || 0,
      });
      if (!liveArchived) {
        return { kind: 'live', session: matchingLive };
      }
    }
  }

  const loadedMatch = deps
    .getLoadedHistorySessions()
    .find((session) => historySessionMatchesTarget(session, target, effectiveProviderId));
  if (loadedMatch && !loadedMatch.nativeOnlyReadOnly) {
    const isArchived = Boolean(
      loadedMatch.archived || target.archived || deps.isLocallyArchived(loadedMatch),
    );
    const cachedDetail = deps.getCachedConversationDetail?.(loadedMatch) ?? null;
    // A title alone is not a renderable conversation. Keep the previous
    // transcript intact on a cold miss until the normal replay can commit.
    if (!cachedDetail) return null;
    return {
      kind: 'history',
      session: isArchived ? { ...loadedMatch, archived: true } : loadedMatch,
      isArchived,
      readOnly: isArchived || !deps.isArchiveOverlayLoaded(),
      cachedDetail,
    };
  }

  return null;
}

export async function resolveWorkspaceSessionReplayTarget(
  target: WorkspaceSessionTarget,
  token: number,
  deps: WorkspaceSessionResolutionDeps,
): Promise<ResolvedWorkspaceReplayTarget> {
  if (!deps.isCurrent(token)) {
    return { kind: 'stale' };
  }

  // 1. If split view is currently shown and target matches any pane in the group
  //    (including stopped live panes and history panes), focus that pane in place.
  if (deps.isSplitViewActive()) {
    const splitMatch = deps.findMatchingSplitPaneId(target);
    if (splitMatch) {
      return { kind: 'split_pane', paneId: splitMatch.paneId, sessionKey: splitMatch.sessionKey };
    }
  }

  let effectiveProviderId = target.providerSessionId
    || deps.lookupCachedProviderSessionId(target.source, target.codexIsolated, target.runtimeId)
    || null;
  let matchedNativeSession: NativeSessionSummary | null = null;
  let queryError: HistoryCommandError | null = null;

  // 2. Always consult authoritative `listNativeSessions()` instead of trusting
  //    potentially stale in-memory active summaries — ensures runtimes ended in
  //    the background downgrade to history (D4-A) and captures provider_session_id
  //    from raw summaries before any stopped-runtime filtering.
  const inMemoryHint = deps
    .getLiveSessions()
    .find((session) => nativeSessionMatchesTarget(session, target, effectiveProviderId));
  if (inMemoryHint?.provider_session_id?.trim() && !effectiveProviderId) {
    effectiveProviderId = inMemoryHint.provider_session_id.trim();
  }

  try {
    const nativeSessions = await deps.listNativeSessions();
    if (!deps.isCurrent(token)) {
      return { kind: 'stale' };
    }
    deps.observeNativeSummaries(nativeSessions);

    const matchingNatives = nativeSessions
      .filter((session) => nativeSessionMatchesTarget(session, target, effectiveProviderId))
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
    const latestNative = matchingNatives[0] ?? null;
    if (latestNative) {
      matchedNativeSession = latestNative;
      if (latestNative.provider_session_id?.trim()) {
        effectiveProviderId = latestNative.provider_session_id.trim();
      }
      const liveArchived = deps.isLocallyArchived({
        source: target.source,
        id: effectiveProviderId || latestNative.runtime_id,
        timestamp: Date.parse(latestNative.updated_at) || 0,
      });
      if (!target.forceHistory && deps.canRestoreLive(latestNative) && !liveArchived) {
        return { kind: 'live', session: latestNative };
      }
    }
  } catch (err) {
    if (!deps.isCurrent(token)) {
      return { kind: 'stale' };
    }
    queryError = deps.normalizeError(err);
    // Claude continuation requires authoritative routing metadata.
    if (target.source === 'claude') return { kind: 'error', error: queryError };
  }

  // Re-check identity cache in case observeNativeSummaries backfilled providerSessionId.
  if (!effectiveProviderId && target.runtimeId) {
    effectiveProviderId = deps.lookupCachedProviderSessionId(
      target.source,
      target.codexIsolated,
      target.runtimeId,
    );
  }

  // A failed launch has no provider ID. Closed runtimes can have persisted
  // events even when there is no live ring reporting a last_event_seq.
  if (matchedNativeSession && target.runtimeId === matchedNativeSession.runtime_id
    && !matchedNativeSession.provider_session_id?.trim() && !effectiveProviderId
    && target.source !== 'dsh') {
    const session = buildNativeFallbackHistorySession(
      matchedNativeSession, target.source,
      matchedNativeSession.project_dir.split('/').filter(Boolean).pop() || 'unknown',
    );
    const isArchived = Boolean(target.archived || deps.isLocallyArchived(session));
    return {
      kind: 'history',
      session: isArchived ? { ...session, archived: true } : session,
      isArchived,
      readOnly: true,
      nativeHistorySession: matchedNativeSession,
    };
  }

  const hasNativeEvents = (matchedNativeSession?.last_event_seq ?? 0) > 0;

  // 3. Check currently loaded non-archived 240-session list first (fast path).
  const loadedMatch = deps
    .getLoadedHistorySessions()
    .find((session) => !session.archived && historySessionMatchesTarget(session, target, effectiveProviderId));

  if (loadedMatch && !deps.isLocallyArchived(loadedMatch) && !target.archived) {
    // Verify transcript isn't deleted on disk (empty messages -> verify full scan).
    try {
      const detail = await deps.fetchConversationDetail(loadedMatch);
      if (!deps.isCurrent(token)) {
        return { kind: 'stale' };
      }
      if (detail.messages.length > 0 || hasNativeEvents) {
        return {
          kind: 'history',
          session: loadedMatch,
          isArchived: false,
          // Conservative: if archive overlay failed to load, do not allow continuation.
          readOnly: !deps.isArchiveOverlayLoaded(),
          nativeHistorySession: matchedNativeSession,
          prefetchedDetail: detail,
        };
      }
    } catch (err) {
      if (!deps.isCurrent(token)) {
        return { kind: 'stale' };
      }
      return { kind: 'error', error: deps.normalizeError(err) };
    }
  }

  // 4. Unlimited overview scan (limit=0 -> backend scans all non-archived sessions)
  //    + archived sessions scan in parallel.
  const [fullOverviewOutcome, archivedOutcome] = await Promise.all([
    deps.fetchFullOverviewSnapshot()
      .then((snapshot) => ({ ok: true as const, sessions: snapshot.sessions }))
      .catch((err) => ({ ok: false as const, error: deps.normalizeError(err) })),
    deps.getArchivedSessions()
      .then((sessions) => ({ ok: true as const, sessions }))
      .catch((err) => ({ ok: false as const, error: deps.normalizeError(err) })),
  ]);

  if (!deps.isCurrent(token)) {
    return { kind: 'stale' };
  }

  const fullMatch = fullOverviewOutcome.ok
    ? fullOverviewOutcome.sessions.find((session) =>
      historySessionMatchesTarget(session, target, effectiveProviderId))
    : undefined;

  if (fullMatch) {
    const locallyArchived = deps.isLocallyArchived(fullMatch);
    const archivedMatch = archivedOutcome.ok
      ? archivedOutcome.sessions.find((session) =>
        historySessionMatchesTarget(session, target, effectiveProviderId))
      : undefined;
    const isArchived = Boolean(fullMatch.archived || locallyArchived || archivedMatch);
    // Conservative: if archive query failed or overlay wasn't loaded, keep readOnly=true.
    const archiveUncertain = !archivedOutcome.ok || !deps.isArchiveOverlayLoaded();
    try {
      const detail = await deps.fetchConversationDetail(fullMatch);
      if (!deps.isCurrent(token)) {
        return { kind: 'stale' };
      }
      if (detail.messages.length > 0 || hasNativeEvents) {
        return {
          kind: 'history',
          session: isArchived ? { ...fullMatch, archived: true } : fullMatch,
          isArchived,
          readOnly: isArchived || archiveUncertain,
          nativeHistorySession: matchedNativeSession,
          prefetchedDetail: detail,
        };
      }
    } catch (err) {
      if (!deps.isCurrent(token)) {
        return { kind: 'stale' };
      }
      return { kind: 'error', error: deps.normalizeError(err) };
    }
  }

  const archivedMatch = archivedOutcome.ok
    ? archivedOutcome.sessions.find((session) =>
      historySessionMatchesTarget(session, target, effectiveProviderId))
    : undefined;

  if (archivedMatch) {
    try {
      const detail = await deps.fetchConversationDetail(archivedMatch);
      if (!deps.isCurrent(token)) {
        return { kind: 'stale' };
      }
      if (detail.messages.length > 0 || hasNativeEvents) {
        return {
          kind: 'history',
          session: { ...archivedMatch, archived: true },
          isArchived: true,
          readOnly: true,
          nativeHistorySession: matchedNativeSession,
          prefetchedDetail: detail,
        };
      }
    } catch (err) {
      if (!deps.isCurrent(token)) {
        return { kind: 'stale' };
      }
      return { kind: 'error', error: deps.normalizeError(err) };
    }
  }

  // 5. Not found in full overview or archive list. If ANY authoritative query
  //    failed, we cannot confirm deletion -> surface error without dropping entry!
  if (!fullOverviewOutcome.ok) {
    return { kind: 'error', error: fullOverviewOutcome.error };
  }
  if (!archivedOutcome.ok) {
    return { kind: 'error', error: archivedOutcome.error };
  }
  if (queryError) {
    return { kind: 'error', error: queryError };
  }

  // 6. Final probe via direct conversation detail (handles ultra-old archived
  //    sessions beyond get_archived_sessions's HISTORY_LIMIT_MAX scan cap).
  const probeId = effectiveProviderId || target.sessionId;
  if (probeId) {
    try {
      const detail = await deps.fetchConversationDetail({
        id: probeId,
        source: target.source,
        codexIsolated: target.codexIsolated,
      });
      if (!deps.isCurrent(token)) {
        return { kind: 'stale' };
      }
      if (detail.messages.length > 0) {
        // Because unlimited non-archived overview did not contain it, treat conservatively as archived read-only.
        const fallbackProject = target.project ?? matchedNativeSession?.project_dir ?? '';
        const projectName = fallbackProject.split('/').filter(Boolean).pop() || 'unknown';
        const fallbackSession: HistorySessionItem = {
          id: probeId,
          source: target.source,
          codexIsolated: target.codexIsolated || undefined,
          display: probeId,
          timestamp: Date.now(),
          project: fallbackProject,
          projectName,
          archived: true,
        };
        return {
          kind: 'history',
          session: fallbackSession,
          isArchived: true,
          readOnly: true,
          nativeHistorySession: matchedNativeSession,
          prefetchedDetail: detail,
        };
      }
    } catch (err) {
      if (!deps.isCurrent(token)) {
        return { kind: 'stale' };
      }
      return { kind: 'error', error: deps.normalizeError(err) };
    }
  }

  // If a stopped native runtime record exists on disk with native events (no provider file yet),
  // keep it recoverable via native history instead of falsely treating as missing.
  if (matchedNativeSession && (matchedNativeSession.last_event_seq ?? 0) > 0) {
    const project = matchedNativeSession.project_dir;
    const projectName = project.split('/').filter(Boolean).pop() || 'unknown';
    const id = matchedNativeSession.provider_session_id?.trim() || matchedNativeSession.runtime_id;
    const fallbackSession: HistorySessionItem = {
      id,
      source: target.source,
      codexIsolated: target.codexIsolated || undefined,
      display: matchedNativeSession.display_title || matchedNativeSession.initial_user_prompt || id,
      timestamp: Date.parse(matchedNativeSession.updated_at) || Date.now(),
      project,
      projectName,
      envName: matchedNativeSession.env_name,
    };
    const isArchived = Boolean(target.archived || deps.isLocallyArchived(fallbackSession));
    return {
      kind: 'history',
      session: isArchived ? { ...fallbackSession, archived: true } : fallbackSession,
      isArchived,
      readOnly: isArchived || !deps.isArchiveOverlayLoaded(),
      nativeHistorySession: matchedNativeSession,
    };
  }

  // All authoritative sources succeeded and confirmed this session no longer exists.
  return { kind: 'not_found' };
}

export function buildSessionTargetKey(session: Pick<HistorySessionItem, 'id' | 'source' | 'codexIsolated'>): string {
  return toSessionKey(session);
}
