import type { BrowserSurfaceProfileSelection } from '@/lib/browserSurfaceIpc';
import type { NativeSessionSummary } from '@/lib/tauri-ipc';

const TERMINAL_BROWSER_AGENT_RUNTIME_STATUSES = new Set([
  'stopped',
  'error',
  'handoff',
  'handoff_closing',
  'app_closing',
  'interrupted',
  'closed_idle',
  'permission_quarantined',
]);

/**
 * A compose draft has no provider session yet, so keep it visibly separate
 * from real CCEM sessions instead of accidentally sharing the legacy
 * workspace-wide browser slot.
 */
export const WORKSPACE_BROWSER_COMPOSE_SESSION_ID = 'draft:workspace';

/**
 * Semantic ownership and native surface lifetime are independent. Every new
 * instance gets a distinct native id, so a late release can never target a
 * reopened BrowserPanel for the same semantic session.
 */
export function createBrowserPanelSurfaceSessionId(
  ownerSessionId: string,
  instanceId: number,
): string {
  return `${ownerSessionId}:${instanceId}`;
}

export interface BrowserPanelLiveSessionIdentity {
  provider: string;
  providerSessionId?: string | null;
  runtimeId: string;
}

export interface BrowserPanelSessionKeys {
  runtime: Array<[string, string]>;
  provider: Array<[string, string]>;
}

/**
 * Prefer the provider's durable session id so a history entry and its restored
 * live runtime address the same BrowserPanel. A runtime-only session still gets
 * an explicit namespace until it receives a provider session id.
 */
export function resolveLiveBrowserPanelSessionKey({
  provider,
  providerSessionId,
  runtimeId,
}: BrowserPanelLiveSessionIdentity): string {
  const stableProviderSessionId = providerSessionId?.trim();
  if (stableProviderSessionId) {
    return `${provider}:${stableProviderSessionId}`;
  }
  return `runtime:${runtimeId}`;
}

/**
 * Keeps a live panel's instance key fixed when a provider session id arrives
 * after the runtime starts. History resolves through that same entry while the
 * runtime is alive, rather than remounting and closing its native surface.
 */
export function createBrowserPanelSessionKeyRegistry(restored?: BrowserPanelSessionKeys) {
  const keyByRuntimeId = new Map<string, string>(restored?.runtime);
  const keyByProviderSessionId = new Map<string, string>(restored?.provider);

  const providerSessionKey = (
    provider: string,
    providerSessionId?: string | null,
  ): string | null => {
    const stableProviderSessionId = providerSessionId?.trim();
    return stableProviderSessionId ? `${provider}:${stableProviderSessionId}` : null;
  };

  const resolveLive = (identity: BrowserPanelLiveSessionIdentity): string => {
    const providerKey = providerSessionKey(identity.provider, identity.providerSessionId);
    const key = keyByRuntimeId.get(identity.runtimeId)
      ?? (providerKey ? keyByProviderSessionId.get(providerKey) : undefined)
      ?? resolveLiveBrowserPanelSessionKey(identity);
    keyByRuntimeId.set(identity.runtimeId, key);
    if (providerKey) keyByProviderSessionId.set(providerKey, key);
    return key;
  };

  return {
    snapshot(): BrowserPanelSessionKeys {
      return {
        runtime: [...keyByRuntimeId],
        provider: [...keyByProviderSessionId],
      };
    },
    resolveLive,
    resolveHistory({
      provider,
      providerSessionId,
      matchingLiveSession,
    }: {
      provider: string;
      providerSessionId: string;
      matchingLiveSession?: BrowserPanelLiveSessionIdentity | null;
    }): string {
      if (
        matchingLiveSession
        && matchingLiveSession.provider === provider
        && (
          matchingLiveSession.providerSessionId?.trim() === providerSessionId
          || matchingLiveSession.runtimeId === providerSessionId
        )
      ) {
        return resolveLive(matchingLiveSession);
      }
      return keyByProviderSessionId.get(`${provider}:${providerSessionId}`)
        ?? `${provider}:${providerSessionId}`;
    },
  };
}

interface BrowserPanelTargetBase {
  /** Changes only when a closed panel starts a new native instance. */
  instanceId: number;
  /** Immutable native handle; semantic session ownership may be rebound. */
  surfaceSessionId: string;
  initialUrl?: string | null;
  /** Hidden panels retain their mounted React component and native lease. */
  visible?: boolean;
}

export type BrowserPanelTarget = BrowserPanelTargetBase & {
  backend: 'login';
  workingDir: string;
} & BrowserSurfaceProfileSelection;

export function resolveActiveBrowserAgentSessionId(
  session: Pick<
    NativeSessionSummary,
    'provider' | 'runtime_id' | 'status' | 'is_active'
  > | null | undefined,
): string | null {
  if (
    session?.provider !== 'claude'
    || !session.is_active
    || TERMINAL_BROWSER_AGENT_RUNTIME_STATUSES.has(session.status)
  ) {
    return null;
  }
  return session.runtime_id.trim() || null;
}

export interface BrowserPanelHistorySessionIdentity {
  source: string;
  id: string;
  project: string;
  codexIsolated?: boolean;
}

function normalizeBrowserAgentProject(project: string): string {
  return project.trim().replace(/\\/g, '/').replace(/\/+$/, '');
}

export function matchesBrowserPanelHistorySession(
  historySession: BrowserPanelHistorySessionIdentity | null | undefined,
  nativeSession: Pick<
    NativeSessionSummary,
    'provider' | 'provider_session_id' | 'project_dir' | 'runtime_id' | 'codex_isolated'
  > | null | undefined,
): boolean {
  return Boolean(
    historySession
    && nativeSession
    && nativeSession.provider === historySession.source
    && (historySession.source !== 'codex'
      || Boolean(nativeSession.codex_isolated) === Boolean(historySession.codexIsolated))
    && (
      nativeSession.provider_session_id === historySession.id
      || nativeSession.runtime_id === historySession.id
    )
    && normalizeBrowserAgentProject(nativeSession.project_dir)
      === normalizeBrowserAgentProject(historySession.project),
  );
}

/**
 * A history view may still have one active native runtime behind it. Bind the
 * browser only when that authoritative runtime belongs to the exact provider
 * conversation and working directory currently selected.
 */
export function resolveHistoryBrowserAgentSessionId(
  historySession: BrowserPanelHistorySessionIdentity | null | undefined,
  nativeSession: Pick<
    NativeSessionSummary,
    | 'provider'
    | 'provider_session_id'
    | 'project_dir'
    | 'runtime_id'
    | 'status'
    | 'is_active'
  > | null | undefined,
): string | null {
  if (!nativeSession || !matchesBrowserPanelHistorySession(historySession, nativeSession)) {
    return null;
  }
  return resolveActiveBrowserAgentSessionId(nativeSession);
}

export function isBrowserPanelTargetVisible(
  target: BrowserPanelTarget | null | undefined,
): boolean {
  return Boolean(target && target.visible !== false);
}

export function setBrowserPanelTargetVisible(
  target: BrowserPanelTarget,
  visible: boolean,
): BrowserPanelTarget {
  return target.visible === visible ? target : { ...target, visible };
}

/**
 * The Browser button has one behavior: retain and toggle the current Mode 2
 * instance, or create the default shared-profile instance when none exists.
 */
export function toggleDefaultBrowserPanelTarget(
  targets: Record<string, BrowserPanelTarget | undefined>,
  ownerSessionId: string,
  workingDir: string,
  allocateInstanceId: () => number,
): Record<string, BrowserPanelTarget | undefined> {
  const normalizedWorkingDir = workingDir.trim();
  if (!normalizedWorkingDir) return targets;

  const existing = targets[ownerSessionId];
  if (existing) {
    // Workspace retires a compose target before its working directory changes.
    // Refuse to repurpose the old lease if a click races that retirement effect.
    if (existing.workingDir.trim() !== normalizedWorkingDir) return targets;
    return {
      ...targets,
      [ownerSessionId]: setBrowserPanelTargetVisible(
        existing,
        !isBrowserPanelTargetVisible(existing),
      ),
    };
  }

  const instanceId = allocateInstanceId();
  return {
    ...targets,
    [ownerSessionId]: {
      backend: 'login',
      instanceId,
      surfaceSessionId: createBrowserPanelSurfaceSessionId(ownerSessionId, instanceId),
      visible: true,
      workingDir: normalizedWorkingDir,
      profileMode: 'default',
    },
  };
}

/** Agent requests reveal once; duplicate notifications must never toggle or recreate a panel. */
export function openDefaultBrowserPanelTarget(
  targets: Record<string, BrowserPanelTarget | undefined>,
  ownerSessionId: string,
  workingDir: string,
  allocateInstanceId: () => number,
): Record<string, BrowserPanelTarget | undefined> {
  const existing = targets[ownerSessionId];
  if (existing && existing.workingDir.trim() === workingDir.trim()) {
    if (isBrowserPanelTargetVisible(existing)) return targets;
    return { ...targets, [ownerSessionId]: setBrowserPanelTargetVisible(existing, true) };
  }
  return toggleDefaultBrowserPanelTarget(targets, ownerSessionId, workingDir, allocateInstanceId);
}

/**
 * Replaces a dead page. The native side forgets a surface id once it is closed,
 * so the replacement needs a new instance rather than another acquire.
 */
export function renewBrowserPanelTarget(
  targets: Record<string, BrowserPanelTarget | undefined>,
  ownerSessionId: string,
  initialUrl: string | null | undefined,
  allocateInstanceId: () => number,
): Record<string, BrowserPanelTarget | undefined> {
  const existing = targets[ownerSessionId];
  if (!existing) return targets;
  const instanceId = allocateInstanceId();
  return {
    ...targets,
    [ownerSessionId]: {
      ...existing,
      instanceId,
      surfaceSessionId: createBrowserPanelSurfaceSessionId(ownerSessionId, instanceId),
      initialUrl: initialUrl ?? existing.initialUrl,
    },
  };
}

/**
 * A compose draft has a stable semantic owner id. Retire its mounted Mode 2
 * target when the selected folder changes so the old native lease cannot be
 * reused under a different workspace identity.
 */
export function retireBrowserPanelTargetForWorkingDirChange(
  targets: Record<string, BrowserPanelTarget | undefined>,
  ownerSessionId: string,
  workingDir: string | null | undefined,
): Record<string, BrowserPanelTarget | undefined> {
  const existing = targets[ownerSessionId];
  if (!existing || existing.workingDir.trim() === workingDir?.trim()) return targets;
  const next = { ...targets };
  delete next[ownerSessionId];
  return next;
}

/**
 * Reassigns a still-mounted panel from a compose draft to its newly-created
 * live session. The target object and native surface id deliberately stay
 * unchanged, so React can retain the instance while ownership changes.
 */
export function rebindBrowserPanelTarget(
  targets: Record<string, BrowserPanelTarget | undefined>,
  fromSessionId: string,
  toSessionId: string,
): Record<string, BrowserPanelTarget | undefined> {
  if (fromSessionId === toSessionId || !targets[fromSessionId]) {
    return targets;
  }

  const next = { ...targets };
  const target = next[fromSessionId]!;
  delete next[fromSessionId];
  if (!next[toSessionId]) {
    next[toSessionId] = target;
  }
  return next;
}
