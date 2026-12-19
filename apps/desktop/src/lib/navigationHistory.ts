import type { HistorySessionItem, HistorySource } from '@/features/conversations/types';
import type { NativeProvider, NativeSessionSummary } from '@/lib/tauri-ipc';

export type AppTab =
  | 'workspace'
  | 'sessions'
  | 'environments'
  | 'skills'
  | 'history'
  | 'cron'
  | 'chat-app'
  | 'analytics'
  | 'proxy-debug'
  | 'settings';

export type NonWorkspaceTab = Exclude<AppTab, 'workspace'>;

export interface WorkspaceComposeTarget {
  mode: 'compose';
  workingDir: string | null;
}

export interface WorkspaceSessionTarget {
  mode: 'session';
  /** Canonical key: `${source}:${source === 'codex' && codexIsolated ? 'isolated:' : ''}${sessionId}` */
  sessionKey: string;
  source: HistorySource;
  sessionId: string;
  /** True only for isolated Codex sessions; false for shared Codex and all other sources. */
  codexIsolated: boolean;
  runtimeId: string | null;
  providerSessionId: string | null;
  project: string | null;
  /** Set when explicitly opened as pure history/archived; cleared on promotion to live. */
  forceHistory?: boolean;
  /** True when the session was known to be archived at record time. */
  archived?: boolean;
}

export type WorkspaceNavTarget = WorkspaceComposeTarget | WorkspaceSessionTarget;

export type NavEntry =
  | { kind: 'tab'; tab: NonWorkspaceTab }
  | { kind: 'workspace'; target: WorkspaceNavTarget };

export interface NavigationHistoryState {
  entries: NavEntry[];
  index: number;
}

export type NavigationDirection = 'back' | 'forward';

export const MAX_NAV_HISTORY_ENTRIES = 50;
export const MAX_SESSION_IDENTITY_CACHE_SIZE = 200;

export interface SessionIdentityPatch {
  source: HistorySource;
  codexIsolated: boolean;
  runtimeId: string;
  providerSessionId: string | null;
  project?: string | null;
}

export interface SessionIdentityRecord {
  source: HistorySource;
  codexIsolated: boolean;
  runtimeId: string;
  providerSessionId: string | null;
  project: string | null;
}

export function normalizeNavDir(dir: string | null | undefined): string | null {
  if (!dir) return null;
  const trimmed = dir.trim();
  if (!trimmed) return null;
  const normalized = trimmed.replace(/\\/g, '/').replace(/\/+$/, '');
  return normalized || '/';
}

export function providerToHistorySource(provider: NativeProvider | HistorySource): HistorySource {
  if (provider === 'codex') return 'codex';
  if (provider === 'agy') return 'agy';
  if (provider === 'opencode') return 'opencode';
  if (provider === 'dsh') return 'dsh';
  return 'claude';
}

export function isCodexIsolated(source: HistorySource, codexIsolated?: boolean | null): boolean {
  return source === 'codex' && Boolean(codexIsolated);
}

export function buildWorkspaceSessionKey(
  source: HistorySource,
  id: string,
  codexIsolated?: boolean | null,
): string {
  const isolated = isCodexIsolated(source, codexIsolated);
  return `${source}:${isolated ? 'isolated:' : ''}${id}`;
}

export function createComposeNavEntry(workingDir?: string | null): NavEntry {
  return {
    kind: 'workspace',
    target: {
      mode: 'compose',
      workingDir: normalizeNavDir(workingDir),
    },
  };
}

export function createTabNavEntry(tab: NonWorkspaceTab): NavEntry {
  return { kind: 'tab', tab };
}

export function createSessionNavEntryFromHistory(
  session: Pick<HistorySessionItem, 'id' | 'source' | 'codexIsolated' | 'project' | 'archived' | 'nativeOnlyReadOnly'>,
  options?: {
    runtimeId?: string | null;
    providerSessionId?: string | null;
    forceHistory?: boolean;
    archived?: boolean;
  },
): NavEntry {
  const isolated = isCodexIsolated(session.source, session.codexIsolated);
  const providerSessionId = session.nativeOnlyReadOnly ? null : options?.providerSessionId?.trim() || session.id;
  const sessionId = providerSessionId || session.id;
  const target: WorkspaceSessionTarget = {
    mode: 'session',
    sessionKey: buildWorkspaceSessionKey(session.source, sessionId, isolated),
    source: session.source,
    sessionId,
    codexIsolated: isolated,
    runtimeId: options?.runtimeId?.trim() || null,
    providerSessionId: providerSessionId || null,
    project: normalizeNavDir(session.project),
  };
  if (options?.forceHistory) {
    target.forceHistory = true;
  }
  if (options?.archived || session.archived) {
    target.archived = true;
  }
  return { kind: 'workspace', target };
}

export function createSessionNavEntryFromNative(
  session: Pick<
    NativeSessionSummary,
    'runtime_id' | 'provider' | 'codex_isolated' | 'provider_session_id' | 'project_dir'
  >,
): NavEntry {
  const source = providerToHistorySource(session.provider);
  const isolated = isCodexIsolated(source, session.codex_isolated);
  const providerSessionId = session.provider_session_id?.trim() || null;
  const sessionId = providerSessionId || session.runtime_id;
  return {
    kind: 'workspace',
    target: {
      mode: 'session',
      sessionKey: buildWorkspaceSessionKey(source, sessionId, isolated),
      source,
      sessionId,
      codexIsolated: isolated,
      runtimeId: session.runtime_id,
      providerSessionId,
      project: normalizeNavDir(session.project_dir),
    },
  };
}

export function areWorkspaceTargetsEquivalent(
  left: WorkspaceNavTarget,
  right: WorkspaceNavTarget,
): boolean {
  if (left.mode !== right.mode) {
    return false;
  }
  if (left.mode === 'compose' && right.mode === 'compose') {
    return normalizeNavDir(left.workingDir) === normalizeNavDir(right.workingDir);
  }
  if (left.mode !== 'session' || right.mode !== 'session') {
    return false;
  }
  // Strict Codex shared vs isolated separation.
  if (left.source !== right.source || left.codexIsolated !== right.codexIsolated) {
    return false;
  }
  if (left.sessionKey === right.sessionKey) {
    return true;
  }
  if (left.runtimeId && right.runtimeId && left.runtimeId === right.runtimeId) {
    return true;
  }
  if (
    left.providerSessionId
    && right.providerSessionId
    && left.providerSessionId === right.providerSessionId
  ) {
    return true;
  }
  if (left.providerSessionId && left.providerSessionId === right.sessionId) {
    return true;
  }
  if (right.providerSessionId && right.providerSessionId === left.sessionId) {
    return true;
  }
  if (left.runtimeId && left.runtimeId === right.sessionId) {
    return true;
  }
  if (right.runtimeId && right.runtimeId === left.sessionId) {
    return true;
  }
  return false;
}

export function areNavEntriesEquivalent(left: NavEntry | undefined, right: NavEntry | undefined): boolean {
  if (!left || !right) return false;
  if (left.kind !== right.kind) return false;
  if (left.kind === 'tab' && right.kind === 'tab') {
    return left.tab === right.tab;
  }
  if (left.kind === 'workspace' && right.kind === 'workspace') {
    return areWorkspaceTargetsEquivalent(left.target, right.target);
  }
  return false;
}

function mergeSessionTargets(
  older: WorkspaceSessionTarget,
  newer: WorkspaceSessionTarget,
): WorkspaceSessionTarget {
  const providerSessionId = newer.providerSessionId || older.providerSessionId || null;
  const runtimeId = newer.runtimeId || older.runtimeId || null;
  const sessionId = providerSessionId || newer.sessionId || older.sessionId;
  const merged: WorkspaceSessionTarget = {
    mode: 'session',
    sessionKey: buildWorkspaceSessionKey(newer.source, sessionId, newer.codexIsolated),
    source: newer.source,
    sessionId,
    codexIsolated: newer.codexIsolated,
    runtimeId,
    providerSessionId,
    project: newer.project ?? older.project ?? null,
  };
  // Live/newer target clears forceHistory unless explicitly requested on newer.
  const keepForceHistory = newer.forceHistory === true
    || (newer.forceHistory === undefined && older.forceHistory === true && !newer.runtimeId);
  if (keepForceHistory) {
    merged.forceHistory = true;
  }
  if (newer.archived || (older.archived && newer.archived !== false && !newer.runtimeId)) {
    merged.archived = true;
  }
  return merged;
}

function mergeEquivalentEntries(older: NavEntry, newer: NavEntry): NavEntry {
  if (
    older.kind === 'workspace'
    && newer.kind === 'workspace'
    && older.target.mode === 'session'
    && newer.target.mode === 'session'
  ) {
    return {
      kind: 'workspace',
      target: mergeSessionTargets(older.target, newer.target),
    };
  }
  return newer;
}

/**
 * Collapses consecutive equivalent entries and remaps `index` to the surviving
 * entry that corresponds to the previous cursor position.
 */
export function collapseAdjacentDuplicates(
  entries: readonly NavEntry[],
  index: number,
): NavigationHistoryState {
  if (entries.length === 0) {
    return { entries: [], index: -1 };
  }
  const clampedIndex = Math.max(0, Math.min(index, entries.length - 1));
  const collapsed: NavEntry[] = [];
  let nextIndex = 0;

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const previous = collapsed[collapsed.length - 1];
    if (previous && areNavEntriesEquivalent(previous, entry)) {
      collapsed[collapsed.length - 1] = mergeEquivalentEntries(previous, entry);
      if (i === clampedIndex) {
        nextIndex = collapsed.length - 1;
      }
    } else {
      collapsed.push(entry);
      if (i === clampedIndex) {
        nextIndex = collapsed.length - 1;
      }
    }
  }

  return {
    entries: collapsed,
    index: Math.max(0, Math.min(nextIndex, collapsed.length - 1)),
  };
}

export function createNavigationHistory(initialEntry: NavEntry): NavigationHistoryState {
  return {
    entries: [initialEntry],
    index: 0,
  };
}

export function canGoBack(state: NavigationHistoryState): boolean {
  return state.index > 0;
}

export function canGoForward(state: NavigationHistoryState): boolean {
  return state.index >= 0 && state.index < state.entries.length - 1;
}

export function currentNavEntry(state: NavigationHistoryState): NavEntry | null {
  if (state.index < 0 || state.index >= state.entries.length) {
    return null;
  }
  return state.entries[state.index] ?? null;
}

export function pushNavEntry(
  state: NavigationHistoryState,
  entry: NavEntry,
  maxEntries: number = MAX_NAV_HISTORY_ENTRIES,
): NavigationHistoryState {
  const current = currentNavEntry(state);
  if (current && areNavEntriesEquivalent(current, entry)) {
    const merged = mergeEquivalentEntries(current, entry);
    if (merged === current) {
      return state;
    }
    const nextEntries = [...state.entries];
    nextEntries[state.index] = merged;
    return collapseAdjacentDuplicates(nextEntries, state.index);
  }

  const prefix = state.index >= 0 ? state.entries.slice(0, state.index + 1) : [];
  let nextEntries = [...prefix, entry];
  let nextIndex = nextEntries.length - 1;
  if (nextEntries.length > maxEntries) {
    const trimCount = nextEntries.length - maxEntries;
    nextEntries = nextEntries.slice(trimCount);
    nextIndex = Math.max(0, nextIndex - trimCount);
  }
  return collapseAdjacentDuplicates(nextEntries, nextIndex);
}

export function replaceCurrentNavEntry(
  state: NavigationHistoryState,
  entry: NavEntry,
): NavigationHistoryState {
  if (state.entries.length === 0 || state.index < 0) {
    return createNavigationHistory(entry);
  }
  const nextEntries = [...state.entries];
  nextEntries[state.index] = entry;
  return collapseAdjacentDuplicates(nextEntries, state.index);
}

export function stepNavHistory(
  state: NavigationHistoryState,
  direction: NavigationDirection,
): { state: NavigationHistoryState; entry: NavEntry } | null {
  const nextIndex = direction === 'back' ? state.index - 1 : state.index + 1;
  if (nextIndex < 0 || nextIndex >= state.entries.length) {
    return null;
  }
  const entry = state.entries[nextIndex];
  if (!entry) {
    return null;
  }
  return {
    state: {
      entries: state.entries,
      index: nextIndex,
    },
    entry,
  };
}

/**
 * Removes an invalid entry at `removeIndex`, collapses any newly adjacent
 * duplicates, and returns the updated stack plus the next candidate index to
 * probe in `direction` (or null if none exists).
 */
export function removeNavEntryAt(
  state: NavigationHistoryState,
  removeIndex: number,
  direction: NavigationDirection,
): { state: NavigationHistoryState; nextCandidateIndex: number | null } {
  if (removeIndex < 0 || removeIndex >= state.entries.length) {
    return { state, nextCandidateIndex: null };
  }

  const remaining = state.entries.filter((_, idx) => idx !== removeIndex);
  if (remaining.length === 0) {
    return { state: { entries: [], index: -1 }, nextCandidateIndex: null };
  }

  const adjustedCursor = state.index > removeIndex
    ? state.index - 1
    : Math.min(state.index, remaining.length - 1);

  // Track which element in `remaining` should be the next probe target before collapsing.
  const rawCandidate = direction === 'back' ? removeIndex - 1 : removeIndex;
  const candidateInBounds = rawCandidate >= 0 && rawCandidate < remaining.length;

  const collapsed: NavEntry[] = [];
  let nextCursor = 0;
  let mappedCandidate: number | null = null;

  for (let i = 0; i < remaining.length; i += 1) {
    const entry = remaining[i];
    const previous = collapsed[collapsed.length - 1];
    if (previous && areNavEntriesEquivalent(previous, entry)) {
      collapsed[collapsed.length - 1] = mergeEquivalentEntries(previous, entry);
      if (i === adjustedCursor) {
        nextCursor = collapsed.length - 1;
      }
      if (candidateInBounds && i === rawCandidate) {
        mappedCandidate = collapsed.length - 1;
      }
    } else {
      collapsed.push(entry);
      if (i === adjustedCursor) {
        nextCursor = collapsed.length - 1;
      }
      if (candidateInBounds && i === rawCandidate) {
        mappedCandidate = collapsed.length - 1;
      }
    }
  }

  // If collapsing folded the candidate onto the current cursor, step past it.
  if (mappedCandidate === nextCursor) {
    const stepped = direction === 'back' ? nextCursor - 1 : nextCursor + 1;
    mappedCandidate = stepped >= 0 && stepped < collapsed.length ? stepped : null;
  }

  return {
    state: {
      entries: collapsed,
      index: Math.max(0, Math.min(nextCursor, collapsed.length - 1)),
    },
    nextCandidateIndex: mappedCandidate,
  };
}

function targetMatchesIdentityPatch(
  target: WorkspaceSessionTarget,
  patch: SessionIdentityPatch,
): boolean {
  if (target.source !== patch.source || target.codexIsolated !== patch.codexIsolated) {
    return false;
  }
  if (target.runtimeId === patch.runtimeId || target.sessionId === patch.runtimeId) {
    return true;
  }
  if (
    patch.providerSessionId
    && (target.providerSessionId === patch.providerSessionId || target.sessionId === patch.providerSessionId)
  ) {
    return true;
  }
  return false;
}

/**
 * Enriches matching session entries with a newly observed `providerSessionId`
 * / `project` (for example once a live runtime reports its provider session ID),
 * then collapses any newly adjacent duplicates and remaps the cursor.
 */
export function enrichSessionIdentity(
  state: NavigationHistoryState,
  patch: SessionIdentityPatch,
): NavigationHistoryState {
  const providerSessionId = patch.providerSessionId?.trim() || null;
  const project = normalizeNavDir(patch.project);
  let changed = false;

  const nextEntries = state.entries.map((entry) => {
    if (entry.kind !== 'workspace' || entry.target.mode !== 'session') {
      return entry;
    }
    const target = entry.target;
    if (!targetMatchesIdentityPatch(target, patch)) {
      return entry;
    }
    const nextProviderId = providerSessionId || target.providerSessionId;
    const nextSessionId = nextProviderId || target.sessionId;
    const nextSessionKey = buildWorkspaceSessionKey(target.source, nextSessionId, target.codexIsolated);
    const nextProject = target.project ?? project;
    const nextRuntimeId = target.runtimeId ?? patch.runtimeId;
    if (
      target.providerSessionId === nextProviderId
      && target.sessionId === nextSessionId
      && target.sessionKey === nextSessionKey
      && target.project === nextProject
      && target.runtimeId === nextRuntimeId
    ) {
      return entry;
    }
    changed = true;
    const nextTarget: WorkspaceSessionTarget = {
      ...target,
      sessionKey: nextSessionKey,
      sessionId: nextSessionId,
      runtimeId: nextRuntimeId,
      providerSessionId: nextProviderId,
      project: nextProject,
    };
    return { kind: 'workspace' as const, target: nextTarget };
  });

  if (!changed) {
    return state;
  }
  return collapseAdjacentDuplicates(nextEntries, state.index);
}

/**
 * Promotes matching history session entries to a live runtime after sending a
 * continuation prompt: merges ONLY matching `(source, codexIsolated, providerSessionId)`
 * nodes, clears `forceHistory` & `archived`, and collapses adjacent duplicates.
 */
export function promoteHistorySessionToLive(
  state: NavigationHistoryState,
  promotion: {
    source: HistorySource;
    codexIsolated: boolean;
    providerSessionId: string;
    runtimeId: string;
    project?: string | null;
  },
  options?: { allowPush?: boolean; preserveExplicitHistory?: boolean },
): NavigationHistoryState {
  const isolated = isCodexIsolated(promotion.source, promotion.codexIsolated);
  const canonicalKey = buildWorkspaceSessionKey(promotion.source, promotion.providerSessionId, isolated);
  const project = normalizeNavDir(promotion.project);
  let matchedAny = false;

  const nextEntries = state.entries.map((entry, idx) => {
    if (entry.kind !== 'workspace' || entry.target.mode !== 'session') {
      return entry;
    }
    const target = entry.target;
    if (target.source !== promotion.source || target.codexIsolated !== isolated) {
      return entry;
    }
    const matches = target.providerSessionId === promotion.providerSessionId
      || target.sessionId === promotion.providerSessionId
      || target.sessionKey === canonicalKey
      || target.runtimeId === promotion.runtimeId;
    if (!matches) {
      return entry;
    }
    matchedAny = true;
    // When a background continuation resolves after the user navigated away
    // (`preserveExplicitHistory: true`), never strip `forceHistory: true` from
    // a later node that the user explicitly opened via `focus=history`.
    const keepExplicitHistory = Boolean(
      target.forceHistory
      && !target.archived
      && (options?.preserveExplicitHistory || idx !== state.index),
    );
    const nextTarget: WorkspaceSessionTarget = {
      mode: 'session',
      sessionKey: canonicalKey,
      source: promotion.source,
      sessionId: promotion.providerSessionId,
      codexIsolated: isolated,
      runtimeId: promotion.runtimeId,
      providerSessionId: promotion.providerSessionId,
      project: project ?? target.project,
      ...(keepExplicitHistory ? { forceHistory: true } : {}),
    };
    return { kind: 'workspace' as const, target: nextTarget };
  });

  if (!matchedAny) {
    if (!options?.allowPush) {
      return state;
    }
    return pushNavEntry(state, {
      kind: 'workspace',
      target: {
        mode: 'session',
        sessionKey: canonicalKey,
        source: promotion.source,
        sessionId: promotion.providerSessionId,
        codexIsolated: isolated,
        runtimeId: promotion.runtimeId,
        providerSessionId: promotion.providerSessionId,
        project,
      },
    });
  }

  return collapseAdjacentDuplicates(nextEntries, state.index);
}

/**
 * Clears archived/read-only history markers on matching entries after a
 * session is explicitly unarchived so subsequent replays open it editable.
 */
export function clearSessionArchivedFlag(
  state: NavigationHistoryState,
  session: {
    source: HistorySource;
    codexIsolated: boolean;
    sessionId: string;
  },
): NavigationHistoryState {
  const isolated = isCodexIsolated(session.source, session.codexIsolated);
  const canonicalKey = buildWorkspaceSessionKey(session.source, session.sessionId, isolated);
  let changed = false;

  const nextEntries = state.entries.map((entry) => {
    if (entry.kind !== 'workspace' || entry.target.mode !== 'session') {
      return entry;
    }
    const target = entry.target;
    if (target.source !== session.source || target.codexIsolated !== isolated) {
      return entry;
    }
    const matches = target.sessionKey === canonicalKey
      || target.sessionId === session.sessionId
      || target.providerSessionId === session.sessionId;
    if (!matches || !target.archived) {
      return entry;
    }
    changed = true;
    const nextTarget: WorkspaceSessionTarget = { ...target };
    delete nextTarget.archived;
    if (nextTarget.forceHistory) {
      delete nextTarget.forceHistory;
    }
    return { kind: 'workspace' as const, target: nextTarget };
  });

  if (!changed) {
    return state;
  }
  return collapseAdjacentDuplicates(nextEntries, state.index);
}

/**
 * Bounded LRU-like cache of runtimeId -> session identity so stopped runtimes
 * still remember their providerSessionId without unbounded memory growth.
 */
export class BoundedSessionIdentityMap {
  private readonly maxSize: number;
  private readonly byRuntimeId = new Map<string, SessionIdentityRecord>();

  constructor(maxSize: number = MAX_SESSION_IDENTITY_CACHE_SIZE) {
    this.maxSize = Math.max(1, maxSize);
  }

  get size(): number {
    return this.byRuntimeId.size;
  }

  record(patch: SessionIdentityPatch): SessionIdentityRecord {
    const isolated = isCodexIsolated(patch.source, patch.codexIsolated);
    const existing = this.byRuntimeId.get(patch.runtimeId);
    const next: SessionIdentityRecord = {
      source: patch.source,
      codexIsolated: isolated,
      runtimeId: patch.runtimeId,
      providerSessionId: patch.providerSessionId?.trim() || existing?.providerSessionId || null,
      project: normalizeNavDir(patch.project) ?? existing?.project ?? null,
    };
    // Refresh insertion order for LRU eviction.
    if (this.byRuntimeId.has(patch.runtimeId)) {
      this.byRuntimeId.delete(patch.runtimeId);
    }
    this.byRuntimeId.set(patch.runtimeId, next);
    while (this.byRuntimeId.size > this.maxSize) {
      const oldestKey = this.byRuntimeId.keys().next().value;
      if (oldestKey === undefined) break;
      this.byRuntimeId.delete(oldestKey);
    }
    return next;
  }

  recordNativeSummary(
    summary: Pick<
      NativeSessionSummary,
      'runtime_id' | 'provider' | 'codex_isolated' | 'provider_session_id' | 'project_dir'
    >,
  ): SessionIdentityRecord {
    const source = providerToHistorySource(summary.provider);
    return this.record({
      source,
      codexIsolated: isCodexIsolated(source, summary.codex_isolated),
      runtimeId: summary.runtime_id,
      providerSessionId: summary.provider_session_id ?? null,
      project: summary.project_dir ?? null,
    });
  }

  getByRuntimeId(runtimeId: string): SessionIdentityRecord | null {
    const record = this.byRuntimeId.get(runtimeId);
    if (!record) return null;
    this.byRuntimeId.delete(runtimeId);
    this.byRuntimeId.set(runtimeId, record);
    return record;
  }

  findProviderSessionId(
    source: HistorySource,
    codexIsolated: boolean,
    runtimeId: string | null,
  ): string | null {
    if (!runtimeId) return null;
    const record = this.getByRuntimeId(runtimeId);
    if (!record) return null;
    if (record.source !== source || record.codexIsolated !== isCodexIsolated(source, codexIsolated)) {
      return null;
    }
    return record.providerSessionId;
  }

  clear(): void {
    this.byRuntimeId.clear();
  }
}
