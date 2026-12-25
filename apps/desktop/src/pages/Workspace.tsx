import {
  type ComponentProps,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  Suspense,
  lazy,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isRecoveringWebcontent, registerWebcontentSessionSample } from '@/lib/webcontentRecovery';
import { useBrowserWorkspaceRecovery } from '@/components/workspace/useBrowserWorkspaceRecovery';
import { readRecoveryDraft, recoveryDraftKey } from '@/lib/recoveryDrafts';
import {
  Check,
  ChevronDown,
  FolderOpen,
  FolderSearch,
  LoaderCircle,
  Terminal,
  X,
} from '@/lib/lucide-react';
import {
  MAX_SPLIT_PANES,
  focusAfterClosingPane,
  isSplitViewShown,
  pruneSplitPanes,
  isSplitHistoryPaneId,
  retainStableKeySet,
  splitGridLayout,
  toSplitHistoryPaneId,
  toggleSplitPane,
} from '@/components/workspace/workspaceSplitView';
import {
  WorkspaceSplitHistoryPane,
  type SplitHistoryResumeControls,
} from '@/components/workspace/WorkspaceSplitHistoryPane';
import { toast } from 'sonner';
import { shallow } from 'zustand/shallow';
import { WorkspaceStatusStrip } from '@/components/workspace/WorkspaceStatusStrip';
import { RemoteAccessEntry } from '@/components/workspace/RemoteAccessEntry';
import { ProjectTree } from '@/components/workspace/ProjectTree';
import { LeadRows, type LeadRowModel } from '@/components/lead/LeadRows';
import { leadDirKeys, withoutLeadNodes, withoutLeadSessions } from '@/components/lead/leadSidebar';
import { TeamBadge } from '@/components/team/TeamBadge';
import { TeamFlow } from '@/components/team/TeamFlow';
import { TeamDraftPill, TeamMenuRows } from '@/components/team/TeamDraftControls';
import { TeamsContext, type TeamsContextValue } from '@/components/team/TeamsContext';
import { activeMembers, leadWaits, swarmWorkerKeys, teamsByLeadKey, withoutSwarmWorkers, withTeamParents } from '@/components/team/teamModel';
import { useTeams } from '@/hooks/useTeams';
import { WorkspaceGlobalSearch } from '@/components/workspace/WorkspaceGlobalSearch';
import { readPendingGuidanceQueueIds, WorkspaceNativeSessionView } from '@/components/workspace/WorkspaceNativeSessionView';
import { useWorkspaceLiveViews } from '@/components/workspace/useWorkspaceLiveViews';
import { WorkspaceHistoryErrorBoundary } from '@/components/workspace/WorkspaceHistoryErrorBoundary';
import { WorkspaceCodexModelMigrationDialog } from '@/components/workspace/WorkspaceCodexModelMigrationDialog';
import { WorkspaceSessionComposer } from '@/components/workspace/WorkspaceSessionComposer';
import { captureComposerLaunchSource } from '@/components/workspace/composerLaunchTransition';
import {
  WorkspaceForkDialog,
  getWorkspaceForkTurnPreview,
  type WorkspaceForkTarget,
} from '@/components/workspace/WorkspaceForkDialog';
import {
  createComposerRouteDraft,
  isHistoryRouteContinuationBlocked,
  isRouteDraftRowVisible,
  resolveRouterLaunchDraft,
  resolveHistoryRouteRestore,
  type ComposerRouteDraft,
  type HistoryRouteResolutionStatus,
} from '@/components/workspace/composerRouteDraft';
import {
  clearHistoryRouteDraft,
  historyRouteDraftKey,
  normalizeHistoryRouteProject,
  readHistoryRouteDraft,
  writeHistoryRouteDraft,
} from '@/components/workspace/historyRouteDraftStore';
import {
  decideWorkspaceEscape,
  hasOpenWorkspaceEscapeLayer,
  type WorkspaceEscapeCommandIdentity,
} from '@/pages/workspaceEscape';
import type { RouterLaunchDraft } from '@ccem/core/browser';
import { WorkspaceSidePanel, WorkspaceSidePanelContext, useWorkspaceSidePanelController, isFileTab, type WorkspaceSideTab } from '@/components/workspace/WorkspaceSidePanel';
import { MemoryButton, useSharedMemory } from '@/components/workspace/SharedMemoryPanel';
import { WorkspaceFileLinkContext } from '@/components/workspace/WorkspaceFileLinkContext';
import {
  WorkspaceSessionLinkContext,
  type WorkspaceSessionLinkRequest,
} from '@/components/workspace/WorkspaceSessionLinkContext';
import { BrowserPanel } from '@/components/workspace/BrowserPanel';
import { useNativeBrowserActivation } from '@/components/workspace/useNativeBrowserActivation';
import { ComposerControls } from '@/components/workspace/ComposerControls';
import type { EffortLevel } from '@/components/workspace/ComposerControls';
import type { PermissionModeName } from '@ccem/core/browser';
import { nativeCreateFailure, type ComposerSubmitResult } from '@/components/workspace/composerSubmissionResult';
import { ClaudeRuntimeRequiredDialog } from '@/components/ClaudeRuntimeSettings';
import { AgyAuthRequiredDialog } from '@/components/AgyRuntimeCard';
import { isClaudeRuntimeRequiredError } from '@/lib/claude-runtime';
import {
  checkAgyInstalled,
  isAgyAuthRequiredError,
  parseAgyTranscriptModel,
  resolveAgyEffortLevels,
} from '@/lib/agy-runtime';
import { AGY_RUNTIME_CHANGED_EVENT } from '@/hooks/useAgyRuntime';
import { useAgyModels } from '@/hooks/useAgyModels';
import { resolveCodexEffortLevels, useCodexModels } from '@/hooks/useCodexModels';
import {
  buildComposerPromptPreview,
  buildComposerPromptText,
  extractComposerImagePayloads,
  type ComposerSubmitPayload,
} from '@/components/workspace/composerAttachments';
import { WorkspaceSkeleton } from '@/components/ui/skeleton-states';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAppStore } from '@/store';
import type { InstalledSkill, LaunchClient } from '@/store';
import {
  SESSION_TITLE_UPDATED_EVENT,
  useTauriCommands,
  type SessionTitleUpdatedEventDetail,
} from '@/hooks/useTauriCommands';
import {
  useSessionInterruptedEvent,
  useSessionUpdatedEvent,
  useTaskCompletedEvent,
  useTaskErrorEvent,
  useRouterStatusEvent,
  useSessionRouterUpdatedEvent,
} from '@/hooks/useTauriEvents';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { dispatchAppZoomCommand } from '@/hooks/useZoom';
import { useLocale } from '@/locales';
import { getHistorySessionDisplay } from '@/components/history/historySession';
import { scheduleAfterFirstPaint } from '@/lib/idle';
import { useNativeSurfaceOccluded } from '@/lib/nativeSurfaceOcclusion';
import { createReentryGuard, type ReentryGuard } from '@/lib/asyncGuard';
import { cn, getProjectName, truncatePath } from '@/lib/utils';
import {
  deleteCachedConversationDetail,
  fetchConversationDetail,
  fetchUncappedWorkspaceHistorySessionsIsolated,
  fetchWorkspaceOverviewSnapshot,
  getCachedConversationDetail,
  invalidateHistoryCache,
  normalizeHistoryError,
} from '@/features/conversations/historyData';
import { mergeCcemSystemNotices } from '@/components/workspace/workspaceHistoryNoticeMerge';
import {
  buildNativeFallbackHistorySession,
  canContinueWorkspaceHistorySession,
  resolveFallbackHistorySession,
} from '@/components/workspace/workspaceSessionJump';
import {
  countProviderSeedBoundaryMessages,
  isForkableProviderMessageUuid,
} from '@/components/workspace/transcriptIdentity';
import type {
  ConversationContentBlock,
  ConversationMessageData,
  HistorySegment,
  HistorySessionItem,
  SessionStickerId,
  SessionTaskStage,
  WorkspaceProjectNode,
} from '@/features/conversations/types';
import { toSessionKey } from '@/features/conversations/types';
import {
  getArchivedSessions,
  getSessionArchiveOverlay,
  setSessionsArchived,
} from '@/features/conversations/sessionArchiveClient';
import { useWorkspaceSessionDecorations } from '@/components/workspace/useWorkspaceSessionDecorations';
import { useWorkspaceAnnotations } from '@/components/workspace/useWorkspaceAnnotations';
import type {
  NativeProvider,
  NativeSessionSummary,
  SessionEventRecord,
  SessionPromptAnnotation,
  SessionPromptImage,
  WorkspaceCommand,
  WorkspaceGitSnapshot,
} from '@/lib/tauri-ipc';

function toNativeProvider(source: string | null | undefined): NativeProvider {
  if (source === 'codex') return 'codex';
  if (source === 'agy') return 'agy';
  return 'claude';
}

import {
  EMPTY_WORKSPACE_COMMANDS,
  resolvePaneInstalledSkills,
  toSkillsContextKey,
  useSplitWorkspaceSkillCaches,
} from '@/components/workspace/useSplitWorkspaceSkillCaches';
import {
  buildLiveSessionTreeState,
  buildWorkspaceSidebarSessions,
  canRestoreWorkspaceLiveSession,
  findLiveEntryForSidebarSession,
  hasWorkspaceLiveActivityConflict,
  retainStableHistorySessions,
  retainStableLiveSessionTreeState,
  retainStableWorkspaceProjectNodes,
  type LiveSessionTreeState,
  resolveWorkspaceReviewProviderSessionId,
  selectWorkspaceLiveSessionsForRestore,
  shouldReloadSelectedHistorySession,
  toLoadedHistorySessionVersion,
  toLiveHistorySessionItem,
  liveSessionRuntimeSidebarKey,
  liveSessionSidebarKey,
  type LoadedHistorySessionVersion,
} from '@/components/workspace/workspaceSidebarSessions';
import {
  childKeysByProposalId,
  type SessionParentLink,
} from '@/components/workspace/sessionLineage';
import type { NextStepSuggestion } from '@/components/workspace/workspaceNextSteps';
import { launchWorkspaceTerminalSession } from '@/components/workspace/workspaceTerminalLaunch';
import {
  formatInteractiveSessionLaunchError,
  isInteractiveSessionTerminalOpenError,
} from '@/lib/interactiveSessionLaunch';
import {
  beginWorkspaceSessionTitleGeneration,
  cancelWorkspaceSessionTitleGeneration,
  isWorkspaceSessionTitleGenerationCurrent,
  reconcileWorkspaceLiveSessionsSnapshot,
  updateWorkspaceLiveSessionsSnapshot,
  updateWorkspaceLiveSessionDisplayTitle,
  upsertWorkspaceLiveSessionEntry,
  type WorkspaceLiveSessionEntry,
  type WorkspaceLiveSessionsByRuntimeId,
} from '@/components/workspace/workspaceLiveSessions';
import {
  SIDE_PANEL_WIDTH_STORAGE_KEY,
  calculateSidePanelWidth,
  normalizeSidePanelWidth,
} from '@/components/workspace/browserPanelLayout';
import { useSidePanelWindow } from '@/components/workspace/useSidePanelWindow';
import '@/side-panel.css';
import {
  isBrowserPanelTargetVisible,
  openDefaultBrowserPanelTarget,
  renewBrowserPanelTarget,
  matchesBrowserPanelHistorySession,
  rebindBrowserPanelTarget,
  retireBrowserPanelTargetForWorkingDirChange,
  resolveActiveBrowserAgentSessionId,
  resolveHistoryBrowserAgentSessionId,
  WORKSPACE_BROWSER_COMPOSE_SESSION_ID,
} from '@/components/workspace/browserPanelTarget';
import { createBrowserPresentationRevisionAllocator } from '@/components/workspace/browserPresentationRevision';
import type { BrowserSurfaceHostShortcutAction } from '@/lib/browserSurfaceIpc';
import {
  WORKSPACE_SIDEBAR_COLLAPSED_STORAGE_KEY,
  WORKSPACE_SIDEBAR_DEFAULT_WIDTH_PX,
  WORKSPACE_SIDEBAR_WIDTH_STORAGE_KEY,
  calculateWorkspaceSidebarWidth,
  clampWorkspaceSidebarWidth,
  readStoredWorkspaceSidebarCollapsed,
} from '@/components/workspace/workspaceSidebarLayout';
import { LazyWorkspaceReviewPopover } from '@/components/workspace/LazyWorkspaceReviewPopover';
import {
  buildWorkspaceReviewModel,
  buildWorkspaceReviewSummary,
  isHistoryReviewEvent,
} from '@/components/workspace/workspaceReview';
import {
  clampEffortToSupportedLevels,
  normalizeEffortForProvider,
  resolveHistorySessionControls,
  updateHistorySessionPreference,
  type WorkspaceHistorySessionPreference,
  type WorkspaceHistorySessionPreferences,
} from '@/components/workspace/workspaceSessionPreferences';
import { resolveComposerDispatch } from '@/components/workspace/workspaceComposerDispatch';
import {
  startAfterCodexModelMigrationGate,
  type CodexModelMigrationWarning,
} from '@/components/workspace/workspaceCodexModelMigration';
import {
  buildWorkspaceCronAgentPrompt,
  isWorkspaceCronCommand,
} from '@/components/workspace/workspaceCronCommand';
import {
  buildMessagesFromEvents,
  replayBatchCoversAvailableSequenceRange,
  selectSeedMessagesForNativeReplay,
  shouldSkipProviderSeedHydration,
} from '@/components/workspace/workspaceEventTranscript';
import {
  INITIAL_EVENT_REPLAY_LIMIT,
  NATIVE_TRANSCRIPT_REPLAY_PAGE_LIMIT,
  primeInitialTranscriptReplay,
  runTranscriptPagedBackfill,
} from '@/components/workspace/workspaceTranscriptBackfill';
import type { WorkspaceTranscriptBackfillState } from '@/components/workspace/WorkspaceTranscriptBackfillStatus';
import {
  nativeSessionMatchesCcemSessionLink,
  parseCcemSessionLink,
  shouldPreferLiveSessionForCcemLink,
} from '@/components/workspace/sessionLinks';
import { buildPetNotificationId } from '@/lib/petNotifications';
import type { PetOpenSessionRequest } from '@/types/pet';
import {
  createComposeNavEntry,
  createSessionNavEntryFromHistory,
  createSessionNavEntryFromNative,
  type NavEntry,
  type NavigationHistoryState,
  type WorkspaceComposeTarget,
  type WorkspaceSessionTarget,
} from '@/lib/navigationHistory';
import {
  historySessionMatchesTarget,
  nativeSessionMatchesTarget,
  resolveWorkspaceSessionOptimisticTarget,
  resolveWorkspaceSessionReplayTarget,
  type NavigationCoordinator,
} from '@/lib/navigationCoordinator';
import type { WorkspaceNavigationBridge } from '@/App';

const LazyHistoryDetail = lazy(async () =>
  import('@/components/workspace/WorkspaceConversationDetail').then((m) => ({
    default: m.WorkspaceConversationDetail,
  }))
);

type WorkspaceViewMode = 'compose' | 'live' | 'history';

/** Everything needed to launch a forked Claude session from a model-output turn. */
interface WorkspaceForkTurnRequest {
  /** Parent provider session (transcript to slice). */
  providerSessionId: string;
  /** Cut point: last assistant message uuid kept in the fork (inclusive). */
  forkFromMessageId: string;
  /** Transcript prefix to hydrate the forked session view. */
  seedMessages: ConversationMessageData[];
  envName?: string;
  permMode?: string;
  workingDir?: string | null;
  effort?: string | null;
}

const ACTIVE_LIVE_RUNTIME_STORAGE_KEY = 'ccem-workspace-live-runtime';
const LIVE_RUNTIME_SET_STORAGE_KEY = 'ccem-workspace-live-runtimes';
const WORKSPACE_HISTORY_SESSION_LIMIT = 240;

/** Mirrors the backend rule: archived until activity newer than archived_at. */
function isHiddenByArchive(
  archivedAtBySessionKey: ReadonlyMap<string, number>,
  session: Pick<HistorySessionItem, 'source' | 'id' | 'timestamp'>,
) {
  const archivedAt = archivedAtBySessionKey.get(`${session.source}:${session.id}`);
  return archivedAt !== undefined && session.timestamp <= archivedAt;
}

function isLiveSessionArchived(
  archivedAtBySessionKey: ReadonlyMap<string, number>,
  session: Pick<NativeSessionSummary, 'provider' | 'runtime_id' | 'provider_session_id' | 'updated_at'>,
): boolean {
  if (archivedAtBySessionKey.size === 0) return false;
  const updatedMs = Date.parse(session.updated_at);
  const ts = Number.isFinite(updatedMs) ? updatedMs : 0;
  const candidateIds = [session.provider_session_id?.trim(), session.runtime_id].filter(
    (id): id is string => Boolean(id),
  );
  for (const id of candidateIds) {
    const archivedAt = archivedAtBySessionKey.get(`${session.provider}:${id}`);
    if (archivedAt !== undefined && ts <= archivedAt) {
      return true;
    }
  }
  return false;
}
const NATIVE_ACTIVITY_CONFLICT_RETRY_MS = 3000;
const NATIVE_ACTIVITY_CONFLICT_MAX_RETRIES = 10;
const NATIVE_ACTIVITY_CONFLICT_MAX_RETRY_MS = 60_000;

function readStoredSidePanelWidth(): number {
  try {
    return normalizeSidePanelWidth(window.localStorage.getItem(SIDE_PANEL_WIDTH_STORAGE_KEY));
  } catch {
    return normalizeSidePanelWidth(null);
  }
}

function readStoredWorkspaceSidebarWidth(): number {
  try {
    return clampWorkspaceSidebarWidth(
      window.localStorage.getItem(WORKSPACE_SIDEBAR_WIDTH_STORAGE_KEY)
        ?? WORKSPACE_SIDEBAR_DEFAULT_WIDTH_PX,
    );
  } catch {
    return WORKSPACE_SIDEBAR_DEFAULT_WIDTH_PX;
  }
}

function readPersistedLiveRuntimeIds(): string[] {
  const raw = localStorage.getItem(LIVE_RUNTIME_SET_STORAGE_KEY);
  const legacyActiveRuntimeId = localStorage.getItem(ACTIVE_LIVE_RUNTIME_STORAGE_KEY);

  if (!raw) {
    return legacyActiveRuntimeId ? [legacyActiveRuntimeId] : [];
  }

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return legacyActiveRuntimeId ? [legacyActiveRuntimeId] : [];
    }

    const runtimeIds = parsed.filter((value): value is string => typeof value === 'string' && value.length > 0);
    if (legacyActiveRuntimeId && !runtimeIds.includes(legacyActiveRuntimeId)) {
      runtimeIds.push(legacyActiveRuntimeId);
    }
    return runtimeIds;
  } catch {
    return legacyActiveRuntimeId ? [legacyActiveRuntimeId] : [];
  }
}

function writePersistedLiveRuntimeIds(runtimeIds: string[]) {
  if (runtimeIds.length === 0) {
    localStorage.removeItem(LIVE_RUNTIME_SET_STORAGE_KEY);
    return;
  }

  localStorage.setItem(LIVE_RUNTIME_SET_STORAGE_KEY, JSON.stringify(runtimeIds));
}

function DetailFallback() {
  return <div className="flex-1 overflow-hidden" />;
}

function contentBlockHasRenderableContent(
  block: ConversationContentBlock,
): boolean {
  if (typeof block.text === 'string' && block.text.trim()) {
    return true;
  }
  if (block.type === 'image') {
    return true;
  }
  if (typeof block.thinking === 'string' && block.thinking.trim()) {
    return true;
  }
  if (typeof block.content === 'string' && block.content.trim()) {
    return true;
  }
  return block.type === 'tool_use' || block.type === 'tool_result';
}

function messageHasRenderableContent(content: ConversationMessageData['content']): boolean {
  if (typeof content === 'string') {
    return content.trim().length > 0;
  }
  if (Array.isArray(content)) {
    return content.some(contentBlockHasRenderableContent);
  }
  if (content && typeof content === 'object') {
    return contentBlockHasRenderableContent(content as ConversationContentBlock);
  }
  return false;
}

function hasNativeHistoryTranscriptMessages(messages: ConversationMessageData[]): boolean {
  return messages.some((message) =>
    ['user', 'human', 'assistant', 'ai'].includes(message.msgType)
    && messageHasRenderableContent(message.content)
  );
}

function nativeSessionMatchesHistorySession(
  nativeSession: NativeSessionSummary,
  session: HistorySessionItem,
  runtimeId?: string | null,
): boolean {
  if (nativeSession.provider !== session.source) {
    return false;
  }
  if (session.source === 'codex' && Boolean(nativeSession.codex_isolated) !== Boolean(session.codexIsolated)) {
    return false;
  }
  if (
    normalizeHistoryRouteProject(nativeSession.project_dir)
    !== normalizeHistoryRouteProject(session.project)
  ) {
    return false;
  }
  if (runtimeId && nativeSession.runtime_id !== runtimeId) {
    return false;
  }
  return nativeSession.runtime_id === session.id
    || nativeSession.provider_session_id === session.id;
}

function sortNativeSessionsByUpdatedAt(
  sessions: NativeSessionSummary[],
): NativeSessionSummary[] {
  return [...sessions].sort((left, right) =>
    Date.parse(right.updated_at) - Date.parse(left.updated_at)
  );
}

interface WorkspaceProps {
  isActive?: boolean;
  onNavigate: (tab: string) => void;
  onLaunchWithDir: (dir: string, client?: LaunchClient) => void;
  composeSeed?: { id: number; value: string; navToken?: number } | null;
  petOpenRequest?: (PetOpenSessionRequest & { navToken?: number }) | null;
  onPetOpenHandled?: () => void;
  sessionLinkRequest?: { id: number; link: string; navToken?: number } | null;
  onSessionLinkHandled?: () => void;
  runtimeSessionRequest?: ({ id: number; navToken: number } & WorkspaceSessionLinkRequest) | null;
  onRuntimeSessionHandled?: () => void;
  navigationCoordinator?: NavigationCoordinator;
  navigationBridgeRef?: MutableRefObject<WorkspaceNavigationBridge | null>;
  onRevealWorkspace?: () => void;
}

interface PendingSelectionSnapshot {
  workspaceMode: WorkspaceViewMode;
  selectedKey: string | null;
  activeLiveRuntimeId: string | null;
  messages: ConversationMessageData[];
  segments: HistorySegment[];
  historyEvents: SessionEventRecord[];
  activeSegment: number | null;
  historyRouteResolutionStatus: HistoryRouteResolutionStatus;
  historyRouteDraft: ComposerRouteDraft;
  selectedHistoryReadOnly: boolean;
  selectedHistoryForceHistory: boolean;
  isLoadingMessages: boolean;
  historyTranscriptBackfillState: WorkspaceTranscriptBackfillState;
  openedArchivedSession: HistorySessionItem | null;
}

// Keep tree sorting, row menus and scroll-to-selection out of the urgent
// conversation render. Defer inside the child so only the tree renders twice.
function WorkspaceProjectTree(props: ComponentProps<typeof ProjectTree>) {
  const deferred = useDeferredValue(props);
  // Resize, menu actions and updates to the current session stay immediate.
  return <ProjectTree {...(deferred.selectedKey === props.selectedKey ? props : deferred)} />;
}

export function Workspace({
  isActive = true,
  onNavigate,
  composeSeed = null,
  petOpenRequest = null,
  onPetOpenHandled,
  sessionLinkRequest = null,
  onSessionLinkHandled,
  navigationCoordinator,
  navigationBridgeRef,
  onRevealWorkspace,
  runtimeSessionRequest = null,
  onRuntimeSessionHandled,
}: WorkspaceProps) {
  const { t } = useLocale();
  const {
    isLoadingEnvs,
    isLoadingStats,
    environments,
    currentEnv,
    enabledEnvironments,
    permissionMode,
    selectedWorkingDir,
    defaultWorkingDir,
    launchClient,
    installedSkills,
    recent,
    setSelectedWorkingDir,
    setLaunchClient,
    setPermissionMode,
  } = useAppStore(
    (state) => ({
      isLoadingEnvs: state.isLoadingEnvs,
      isLoadingStats: state.isLoadingStats,
      environments: state.environments,
      currentEnv: state.currentEnv,
      enabledEnvironments: state.enabledEnvironments,
      permissionMode: state.permissionMode,
      selectedWorkingDir: state.selectedWorkingDir,
      defaultWorkingDir: state.defaultWorkingDir,
      launchClient: state.launchClient,
      installedSkills: state.installedSkills,
      recent: state.recent,
      setSelectedWorkingDir: state.setSelectedWorkingDir,
      setLaunchClient: state.setLaunchClient,
      setPermissionMode: state.setPermissionMode,
    }),
    shallow
  );
  const workspaceReviewOpen = useAppStore((state) => state.reviewPanelOpen);
  const setWorkspaceReviewOpen = useAppStore((state) => state.setReviewPanelOpen);
  const setReviewEntry = useAppStore((state) => state.setReviewEntry);
  const setSessionRouter = useAppStore((state) => state.setSessionRouter);
  const setRouterStatus = useAppStore((state) => state.setRouterStatus);

  const {
    switchEnvironment,
    openDirectoryPicker,
    recordRecentProject,
    loadCronTasks,
    loadInstalledSkills,
    loadWorkspaceSkills,
    loadWorkspaceCommands,
    checkCodexInstalled,
    checkOpenCodeInstalled,
    setSessionTitle,
    setSessionAnnotation,
    preflightCodexModelMigration,
    createNativeSession,
    listSessionParents,
    recordSessionParent,
    getNativeSessionEventPage,
    getNativeSessionEvents,
    listNativeSessions,
    loadRouterStatus,
    loadRouterSettings,
    launchOpenCodeWeb,
    launchClaudeCode,
    openInteractiveSessionInTerminal,
    searchWorkspaceFiles,
    stopNativeSession,
    generateWorkspaceSessionTitle,
    getWorkspaceGitSnapshot,
    getWorkspaceFileDiff,
    getWorkspaceMediaPreview,
    getSessionSubagents,
  } = useTauriCommands();

  const [sessions, setSessions] = useState<HistorySessionItem[]>([]);
  const sessionsRef = useRef<HistorySessionItem[]>([]);
  const [snapshotProjectNodes, setPrecomputedProjectNodes] = useState<WorkspaceProjectNode[]>([]);
  const snapshotProjectNodesRef = useRef<WorkspaceProjectNode[]>([]);
  // `source:id` -> archived_at (ms) for sessions archived in CCEM. History rows
  // are already filtered by the backend; this also hides live native rows and
  // makes archive/undo instant before the next snapshot.
  const [archivedAtBySessionKey, setArchivedAtBySessionKey] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const archivedAtBySessionKeyRef = useRef<ReadonlyMap<string, number>>(archivedAtBySessionKey);
  archivedAtBySessionKeyRef.current = archivedAtBySessionKey;
  const archiveOverlayLoadedRef = useRef(false);
  const [selectedHistoryReadOnly, setSelectedHistoryReadOnly] = useState(false);
  const selectedHistoryReadOnlyRef = useRef(false);
  selectedHistoryReadOnlyRef.current = selectedHistoryReadOnly;
  const initialComposeNavTokenRef = useRef<number>(navigationCoordinator?.currentGeneration() ?? 0);
  const [isLoadingSessions, setIsLoadingSessions] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [messages, setMessages] = useState<ConversationMessageData[]>([]);
  const [segments, setSegments] = useState<HistorySegment[]>([]);
  const segmentsRef = useRef<HistorySegment[]>(segments);
  segmentsRef.current = segments;
  const [historyEvents, setHistoryEvents] = useState<SessionEventRecord[]>([]);
  const historyDiagnosticsRef = useRef({ historyEvents, messages });
  historyDiagnosticsRef.current = { historyEvents, messages };
  useEffect(() => registerWebcontentSessionSample(() => {
    const sample = historyDiagnosticsRef.current;
    let toolResultChars = 0;
    for (const message of sample.messages) {
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (typeof block._result === 'string') toolResultChars += block._result.length;
      }
    }
    return {
      rawEventCount: sample.historyEvents.length,
      projectedMessageCount: sample.messages.length,
      toolResultChars,
    };
  }, false), []);
  const [historyTranscriptBackfillState, setHistoryTranscriptBackfillState] =
    useState<WorkspaceTranscriptBackfillState>('idle');
  const historyTranscriptBackfillStateRef = useRef<WorkspaceTranscriptBackfillState>(
    historyTranscriptBackfillState,
  );
  historyTranscriptBackfillStateRef.current = historyTranscriptBackfillState;
  const [activeSegment, setActiveSegment] = useState<number | null>(null);
  const activeSegmentRef = useRef<number | null>(activeSegment);
  activeSegmentRef.current = activeSegment;
  const pendingSelectionRollbackRef = useRef<{
    token: number;
    snapshot: PendingSelectionSnapshot;
    rollback: () => void;
  } | null>(null);
  const nativeListSnapshotSeqRef = useRef(0);
  const selectedHistoryForceHistoryRef = useRef(false);
  const composePromptEditSeqRef = useRef(0);
  const composeRouteEditSeqRef = useRef(0);
  const historyDraftEditSeqRef = useRef(0);
  const historyRouteEditSeqByKeyRef = useRef<Map<string, number>>(new Map());
  const [isLoadingMessages, setIsLoadingMessages] = useState(false);
  const isLoadingMessagesRef = useRef(false);
  const [codexInstalled, setCodexInstalled] = useState(false);
  const [agyInstalled, setAgyInstalled] = useState(false);
  const [opencodeInstalled, setOpenCodeInstalled] = useState(false);
  const {
    models: agyModels,
    defaultModel: agyDefaultModel,
    loading: agyModelsLoading,
    refresh: refreshAgyModels,
  } = useAgyModels(agyInstalled);
  const { models: codexModels } = useCodexModels(codexInstalled);
  const handleRefreshAgyModels = useCallback(() => {
    void refreshAgyModels(true);
  }, [refreshAgyModels]);
  const [composeAgyModel, setComposeAgyModel] = useState<string | null>(() => {
    try {
      return localStorage.getItem('ccem:workspace:agyModel')?.trim() || null;
    } catch {
      return null;
    }
  });
  // Codex: null = the model Codex's own config picks.
  const [composeCodexModel, setComposeCodexModel] = useState<string | null>(() => {
    try {
      return localStorage.getItem('ccem:workspace:codexModel')?.trim() || null;
    } catch {
      return null;
    }
  });
  const [historyModel, setHistoryModel] = useState<string | null>(null);
  const [agyAuthRequired, setAgyAuthRequired] = useState(false);
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceViewMode>('compose');
  const workspaceModeRef = useRef<WorkspaceViewMode>(workspaceMode);
  workspaceModeRef.current = workspaceMode;
  const [composeProvider, setComposeProvider] = useState<NativeProvider>(
    launchClient === 'codex' ? 'codex' : launchClient === 'agy' ? 'agy' : 'claude'
  );
  const [, setComposePrompt] = useState('');
  const composePromptRef = useRef('');
  const composeHasDraftRef = useRef(false);
  const [composePromptRevision, setComposePromptRevision] = useState(0);
  const [composeHasDraft, setComposeHasDraft] = useState(false);
  const [composePlanModeEnabled, setComposePlanModeEnabled] = useState(false);
  const [composeRouteDraft, setComposeRouteDraft] = useState<ComposerRouteDraft>(createComposerRouteDraft);
  const composeRouteDraftRef = useRef<ComposerRouteDraft>(composeRouteDraft);
  const [, setHistoryComposerText] = useState('');
  const historyComposerTextRef = useRef('');
  const historyHasDraftRef = useRef(false);
  const [historyComposerRevision, setHistoryComposerRevision] = useState(0);
  const [historyHasDraft, setHistoryHasDraft] = useState(false);
  const [historyPlanModeEnabled, setHistoryPlanModeEnabled] = useState(false);
  const [historyRouteDraft, setHistoryRouteDraft] = useState<ComposerRouteDraft>(createComposerRouteDraft);
  const historyRouteDraftRef = useRef<ComposerRouteDraft>(historyRouteDraft);
  const [historyRouteResolutionStatus, setHistoryRouteResolutionStatus] =
    useState<HistoryRouteResolutionStatus>('idle');
  const historyRouteResolutionStatusRef = useRef<HistoryRouteResolutionStatus>('idle');
  const historySelectionRequestSeqRef = useRef(0);
  const optimisticRouteTokenRef = useRef<number | null>(null);
  const [historyEnv, setHistoryEnv] = useState('');
  const [historyPermMode, setHistoryPermMode] = useState<PermissionModeName>(permissionMode);
  const [composeEffort, setComposeEffort] = useState<EffortLevel>('max');
  const [historyEffort, setHistoryEffort] = useState<EffortLevel>('max');
  const [historySessionPreferences, setHistorySessionPreferences] = useState<WorkspaceHistorySessionPreferences>({});
  const [composeDir, setComposeDir] = useState<string | null>(selectedWorkingDir || defaultWorkingDir || null);
  const [workspaceInstalledSkills, setWorkspaceInstalledSkills] = useState<InstalledSkill[]>([]);
  const [workspaceSkillsContextKey, setWorkspaceSkillsContextKey] = useState<string | null>(null);
  const workspaceSkillsContextKeyRef = useRef<string | null>(null);
  workspaceSkillsContextKeyRef.current = workspaceSkillsContextKey;
  const [workspaceCommands, setWorkspaceCommands] = useState<WorkspaceCommand[]>([]);
  const [workspaceCommandsContextKey, setWorkspaceCommandsContextKey] = useState<string | null>(null);
  const [liveSessionsByRuntimeId, setLiveSessionsByRuntimeId] = useState<WorkspaceLiveSessionsByRuntimeId>({});
  const liveSessionsByRuntimeIdRef = useRef<WorkspaceLiveSessionsByRuntimeId>(liveSessionsByRuntimeId);
  const nativeSessionRestoreRequestSeqRef = useRef(0);
  const [activeLiveRuntimeId, setActiveLiveRuntimeId] = useState<string | null>(null);
  const activeLiveRuntimeIdRef = useRef<string | null>(activeLiveRuntimeId);
  activeLiveRuntimeIdRef.current = activeLiveRuntimeId;
  // Runtime ids shown together in split view. The layout survives opening a
  // non-member session and comes back when a member is focused again.
  const [splitRuntimeIds, setSplitRuntimeIds] = useState<string[]>([]);
  const splitRuntimeIdsRef = useRef(splitRuntimeIds);
  splitRuntimeIdsRef.current = splitRuntimeIds;
  // Sessions without a native record sit in history panes (see
  // WorkspaceSplitHistoryPane) under a `history:` pane id.
  const [splitHistorySessions, setSplitHistorySessions] = useState<Record<string, HistorySessionItem>>({});
  const splitHistorySessionsRef = useRef(splitHistorySessions);
  splitHistorySessionsRef.current = splitHistorySessions;
  const splitGridRef = useRef<HTMLDivElement | null>(null);
  const [splitGridSize, setSplitGridSize] = useState({ width: 0, height: 0 });
  const composeViewRef = useRef<HTMLDivElement | null>(null);
  const [selectedHistoryNativeRuntimeId, setSelectedHistoryNativeRuntimeId] = useState<string | null>(null);
  const [hasAttemptedNativeSessionRestore, setHasAttemptedNativeSessionRestore] = useState(false);
  const [workspaceGitSnapshot, setWorkspaceGitSnapshot] = useState<WorkspaceGitSnapshot | null>(null);
  const [isRefreshingWorkspaceGitSnapshot, setIsRefreshingWorkspaceGitSnapshot] = useState(false);
  const workspaceGitSnapshotRequestSeqRef = useRef(0);
  const lastComposeSeedIdRef = useRef<number | null>(null);
  const [isCreatingNativeSession, setIsCreatingNativeSession] = useState(false);
  const [isLaunchingComposeTerminal, setIsLaunchingComposeTerminal] = useState(false);
  const [isResumingHistorySession, setIsResumingHistorySession] = useState(false);
  const [codexModelMigrationWarning, setCodexModelMigrationWarning] = useState<CodexModelMigrationWarning | null>(null);
  const codexModelMigrationDecisionRef = useRef<((shouldContinue: boolean) => void) | null>(null);
  const [claudeRuntimeRequired, setClaudeRuntimeRequired] = useState(false);
  const acknowledgedCodexModelWarningsRef = useRef(new Set<string>());
  const [isGlobalSearchOpen, setIsGlobalSearchOpen] = useState(false);
  const {
    ready: browserWorkspaceReady,
    targets: browserTargetBySessionId,
    targetsRef: browserTargetBySessionIdRef,
    updateTargets: updateBrowserPanelTargets,
    instanceSequenceRef: browserPanelInstanceSeqRef,
    sessionKeyRegistryRef: browserPanelSessionKeyRegistryRef,
  } = useBrowserWorkspaceRecovery();
  const browserComposeRecoveryCheckedRef = useRef(false);
  const browserPresentationRevisionAllocatorRef = useRef(
    createBrowserPresentationRevisionAllocator(),
  );
  const [sidePanelWidth, setSidePanelWidth] = useState(readStoredSidePanelWidth);
  const [workspaceSidebarWidth, setWorkspaceSidebarWidth] = useState(readStoredWorkspaceSidebarWidth);
  const [workspaceSidebarCollapsed, setWorkspaceSidebarCollapsed] = useState(readStoredWorkspaceSidebarCollapsed);
  const browserLayoutRef = useRef<HTMLDivElement>(null);
  const workspaceColumnRef = useRef<HTMLDivElement>(null);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshRequestSeqRef = useRef(0);
  const conversationRequestSeqRef = useRef(0);
  // Snapshot version of the transcript that last committed successfully.
  // Failed or skipped loads leave it behind so the next refresh retries.
  const loadedConversationVersionRef = useRef<LoadedHistorySessionVersion | null>(null);
  const conversationLoadAbortRef = useRef<AbortController | null>(null);
  const hydratingLiveRuntimeIdsRef = useRef(new Set<string>());
  const hydratedLiveRuntimeIdsRef = useRef(new Set<string>());
  const pendingRefreshRef = useRef(false);
  // A coalesced refresh is forced if any of its requesters asked for force.
  const pendingRefreshForceRef = useRef(false);
  const hasLoadedRef = useRef(false);
  const opencodeBootstrapRef = useRef(false);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const prevIsActiveRef = useRef(isActive);
  const selectedKeyRef = useRef<string | null>(null);
  const persistedGeneratedTitleKeysRef = useRef(new Set<string>());
  const titleGenerationRevisionsRef = useRef<Record<string, number>>({});
  const reviewOwnerKey = `${workspaceMode}:${selectedKey ?? ''}:${activeLiveRuntimeId ?? ''}:${composeDir ?? ''}`;
  const reviewOwnerKeyRef = useRef(reviewOwnerKey);

  const updateComposeRouteDraftState = useCallback((next: ComposerRouteDraft) => {
    composeRouteDraftRef.current = next;
    setComposeRouteDraft(next);
  }, []);

  const handleComposeRouteDraftChange = useCallback((next: ComposerRouteDraft) => {
    composeRouteEditSeqRef.current += 1;
    updateComposeRouteDraftState(next);
  }, [updateComposeRouteDraftState]);

  const updateHistoryRouteDraftState = useCallback((next: ComposerRouteDraft) => {
    historyRouteDraftRef.current = next;
    setHistoryRouteDraft(next);
  }, []);

  const updateHistoryRouteResolutionStatus = useCallback((next: HistoryRouteResolutionStatus) => {
    historyRouteResolutionStatusRef.current = next;
    setHistoryRouteResolutionStatus(next);
  }, []);

  const updateIsLoadingMessages = useCallback((next: boolean) => {
    isLoadingMessagesRef.current = next;
    setIsLoadingMessages(next);
  }, []);

  const requestCodexModelMigrationDecision = useCallback((
    warning: CodexModelMigrationWarning,
  ): Promise<boolean> => new Promise((resolve) => {
    codexModelMigrationDecisionRef.current?.(false);
    codexModelMigrationDecisionRef.current = resolve;
    setCodexModelMigrationWarning(warning);
  }), []);

  const settleCodexModelMigrationDecision = useCallback((shouldContinue: boolean) => {
    const resolve = codexModelMigrationDecisionRef.current;
    codexModelMigrationDecisionRef.current = null;
    setCodexModelMigrationWarning(null);
    resolve?.(shouldContinue);
  }, []);

  useEffect(() => () => {
    codexModelMigrationDecisionRef.current?.(false);
    codexModelMigrationDecisionRef.current = null;
    conversationLoadAbortRef.current?.abort();
  }, []);

  useLayoutEffect(() => {
    const ownerChanged = reviewOwnerKeyRef.current !== reviewOwnerKey;
    reviewOwnerKeyRef.current = reviewOwnerKey;
    if ((!isActive || ownerChanged) && workspaceReviewOpen) {
      setWorkspaceReviewOpen(false);
    }
  }, [isActive, reviewOwnerKey, setWorkspaceReviewOpen, workspaceReviewOpen]);

  const handleComposePromptChange = useCallback((value: string) => {
    composePromptEditSeqRef.current += 1;
    composePromptRef.current = value;
    const hasDraft = value.trim().length > 0;
    if (composeHasDraftRef.current !== hasDraft) {
      composeHasDraftRef.current = hasDraft;
      setComposeHasDraft(hasDraft);
    }
  }, []);

  const resetComposePrompt = useCallback((value = '') => {
    handleComposePromptChange(value);
    setComposePrompt(value);
    setComposePromptRevision((revision) => revision + 1);
  }, [handleComposePromptChange]);

  const handleHistoryComposerTextChange = useCallback((value: string) => {
    historyDraftEditSeqRef.current += 1;
    historyComposerTextRef.current = value;
    const hasDraft = value.trim().length > 0;
    if (historyHasDraftRef.current !== hasDraft) {
      historyHasDraftRef.current = hasDraft;
      setHistoryHasDraft(hasDraft);
    }
  }, []);

  const resetHistoryComposerText = useCallback((value = '') => {
    handleHistoryComposerTextChange(value);
    setHistoryComposerText(value);
    setHistoryComposerRevision((revision) => revision + 1);
  }, [handleHistoryComposerTextChange]);

  useEffect(() => {
    selectedKeyRef.current = selectedKey;
  }, [selectedKey]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDE_PANEL_WIDTH_STORAGE_KEY, String(sidePanelWidth));
    } catch {
      // Ignore private-mode storage failures; the current session width still works.
    }
  }, [sidePanelWidth]);

  useEffect(() => {
    try {
      window.localStorage.setItem(WORKSPACE_SIDEBAR_WIDTH_STORAGE_KEY, String(workspaceSidebarWidth));
    } catch {
      // Ignore private-mode storage failures; the current session width still works.
    }
  }, [workspaceSidebarWidth]);

  useEffect(() => {
    try {
      window.localStorage.setItem(WORKSPACE_SIDEBAR_COLLAPSED_STORAGE_KEY, String(workspaceSidebarCollapsed));
    } catch {
      // Ignore private-mode storage failures.
    }
  }, [workspaceSidebarCollapsed]);

  const handleBrowserPanelResizeStart = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    const layout = browserLayoutRef.current;
    if (!layout) {
      return;
    }

    event.preventDefault();

    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const updateWidth = (clientX: number) => {
      const rect = layout.getBoundingClientRect();
      setSidePanelWidth(
        calculateSidePanelWidth({
          layoutWidth: rect.width,
          layoutRight: rect.right,
          pointerClientX: clientX,
        }),
      );
    };

    const handlePointerMove = (moveEvent: PointerEvent) => {
      updateWidth(moveEvent.clientX);
    };
    const stopResize = () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopResize);
      window.removeEventListener('pointercancel', stopResize);
    };

    updateWidth(event.clientX);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopResize);
    window.addEventListener('pointercancel', stopResize);
  }, []);

  const handleWorkspaceSidebarResizeStart = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    const layout = workspaceColumnRef.current;
    if (!layout) {
      return;
    }

    event.preventDefault();

    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const updateWidth = (clientX: number) => {
      const rect = layout.getBoundingClientRect();
      setWorkspaceSidebarWidth(calculateWorkspaceSidebarWidth({
        layoutLeft: rect.left,
        pointerClientX: clientX,
      }));
    };

    const handlePointerMove = (moveEvent: PointerEvent) => updateWidth(moveEvent.clientX);
    const stopResize = () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopResize);
      window.removeEventListener('pointercancel', stopResize);
    };

    updateWidth(event.clientX);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopResize);
    window.addEventListener('pointercancel', stopResize);
  }, []);

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!browserComposeRecoveryCheckedRef.current
      && browserTargetBySessionIdRef.current[WORKSPACE_BROWSER_COMPOSE_SESSION_ID]) return;
    if (selectedWorkingDir && selectedWorkingDir !== composeDir) {
      setComposeDir(selectedWorkingDir);
    }
  }, [browserWorkspaceReady, composeDir, selectedWorkingDir]);

  useEffect(() => {
    if (!composeSeed || composeSeed.id === lastComposeSeedIdRef.current) {
      return;
    }
    lastComposeSeedIdRef.current = composeSeed.id;
    const seedToken = composeSeed.navToken;
    if (seedToken !== undefined && navigationCoordinator && !navigationCoordinator.isCurrent(seedToken)) {
      return;
    }
    const nextDir = composeDir || selectedWorkingDir || defaultWorkingDir || null;
    setWorkspaceMode('compose');
    setSelectedKey(null);
    selectedKeyRef.current = null;
    setActiveLiveRuntimeId(null);
    setSelectedHistoryReadOnly(false);
    resetComposePrompt(composeSeed.value);
    setComposePlanModeEnabled(false);
    // A seeded composer (/ccem-cron etc.) is a fresh Composer: routing opt-in
    // must not leak from a previous unsent draft.
    updateComposeRouteDraftState(createComposerRouteDraft());
    if (!composeDir && nextDir) {
      setComposeDir(nextDir);
    }
    navigationCoordinator?.recordNavigation(createComposeNavEntry(nextDir), seedToken);
  }, [composeDir, composeSeed, defaultWorkingDir, navigationCoordinator, resetComposePrompt, selectedWorkingDir, updateComposeRouteDraftState]);

  const updateLiveSessionsByRuntimeId = useCallback((
    updater: (previous: WorkspaceLiveSessionsByRuntimeId) => WorkspaceLiveSessionsByRuntimeId,
  ) => {
    return updateWorkspaceLiveSessionsSnapshot(
      liveSessionsByRuntimeIdRef,
      setLiveSessionsByRuntimeId,
      updater,
    );
  }, []);

  useEffect(() => {
    const handleSessionTitleUpdated = (event: Event) => {
      const detail = (event as CustomEvent<SessionTitleUpdatedEventDetail>).detail;
      const sessionIds = Array.from(new Set([
        detail.sessionId,
        ...detail.aliasSessionIds,
      ].filter((id) => id.trim())));
      const matchingRuntimeIds = Object.values(liveSessionsByRuntimeIdRef.current)
        .filter((entry) => (
          entry.session.provider === detail.source
          && sessionIds.some((id) => (
            entry.session.runtime_id === id
            || entry.session.provider_session_id === id
          ))
        ))
        .map((entry) => entry.session.runtime_id);

      if (detail.overwriteExisting) {
        for (const runtimeId of new Set([
          ...detail.nativeRuntimeIds,
          ...matchingRuntimeIds,
        ])) {
          cancelWorkspaceSessionTitleGeneration(
            titleGenerationRevisionsRef.current,
            runtimeId,
          );
        }
      }

      updateLiveSessionsByRuntimeId((previous) => sessionIds.reduce(
        (next, sessionId) => updateWorkspaceLiveSessionDisplayTitle(
          next,
          detail.source,
          sessionId,
          detail.title,
          detail.revision,
        ),
        previous,
      ));
    };
    window.addEventListener(SESSION_TITLE_UPDATED_EVENT, handleSessionTitleUpdated);
    return () => window.removeEventListener(SESSION_TITLE_UPDATED_EVENT, handleSessionTitleUpdated);
  }, [updateLiveSessionsByRuntimeId]);

  // If a newer navigation invalidates an in-flight history selection (e.g. user
  // switched to Settings while Claude route lookup was pending), roll back the
  // cleared intermediate UI immediately so returning to Workspace is never stuck.
  useEffect(() => {
    if (!navigationCoordinator) return;
    return navigationCoordinator.subscribe(() => {
      const pending = pendingSelectionRollbackRef.current;
      if (pending && !navigationCoordinator.isCurrent(pending.token)) {
        pendingSelectionRollbackRef.current = null;
        pending.rollback();
      }
    });
  }, [navigationCoordinator]);

  const upsertLiveSessionEntry = useCallback((
    session: NativeSessionSummary,
    options: {
      initialPrompt?: string | null;
      initialImages?: SessionPromptImage[] | null;
      initialAnnotations?: SessionPromptAnnotation[] | null;
      generatedTitle?: string | null;
      seedMessages?: ConversationMessageData[];
    } = {},
  ) => {
    // Seed per-session router state from the summary so the chip/pill reflect
    // reality immediately (covers create + restore + ccem/cron link paths).
    if (session.router) {
      setSessionRouter(session.runtime_id, session.router);
    }
    // Bump authoritative list sequence whenever a new live runtime is added so
    // any older in-flight `listNativeSessions()` response cannot prune it.
    if (!liveSessionsByRuntimeIdRef.current[session.runtime_id]) {
      nativeListSnapshotSeqRef.current += 1;
    }
    navigationCoordinator?.observeNativeSummaries([session]);
    updateLiveSessionsByRuntimeId((previous) =>
      upsertWorkspaceLiveSessionEntry(previous, session, options)
    );
  }, [navigationCoordinator, setSessionRouter, updateLiveSessionsByRuntimeId]);

  // Synchronize in-memory live summaries against an authoritative
  // `listNativeSessions()` response so stopped or removed runtimes never remain
  // stale active entries across ProjectTree clicks, deep links, or pet open.
  // Only prunes runtimes that already existed in `baselineRuntimeIds` when the
  // request began so concurrently created runtimes are never erased.
  const reconcileLiveSessionsFromAuthoritativeList = useCallback((
    nativeSessions: readonly NativeSessionSummary[],
    baselineRuntimeIds?: ReadonlySet<string>,
  ) => {
    navigationCoordinator?.observeNativeSummaries(nativeSessions);
    const byRuntimeId = new Map(nativeSessions.map((s) => [s.runtime_id, s]));
    const splitSet = new Set(splitRuntimeIdsRef.current);
    updateLiveSessionsByRuntimeId((previous) => {
      let changed = false;
      const next: WorkspaceLiveSessionsByRuntimeId = {};
      for (const [runtimeId, entry] of Object.entries(previous)) {
        const authoritative = byRuntimeId.get(runtimeId);
        if (authoritative) {
          if (
            authoritative.is_active !== entry.session.is_active
            || authoritative.status !== entry.session.status
            || authoritative.updated_at !== entry.session.updated_at
            || authoritative.provider_session_id !== entry.session.provider_session_id
            || authoritative.codex_isolated !== entry.session.codex_isolated
          ) {
            changed = true;
            next[runtimeId] = { ...entry, session: authoritative };
          } else {
            next[runtimeId] = entry;
          }
        } else if (splitSet.has(runtimeId)) {
          if (entry.session.is_active || entry.session.status !== 'stopped') {
            changed = true;
            next[runtimeId] = {
              ...entry,
              session: { ...entry.session, is_active: false, status: 'stopped' },
            };
          } else {
            next[runtimeId] = entry;
          }
        } else if (baselineRuntimeIds && !baselineRuntimeIds.has(runtimeId)) {
          // Runtime was created after this list request started; keep it intact.
          next[runtimeId] = entry;
        } else {
          // Prune runtime absent from authoritative backend list so stale
          // active summaries can never resurrect on subsequent clicks/links.
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, [navigationCoordinator, updateLiveSessionsByRuntimeId]);

  const fetchAuthoritativeNativeSessions = useCallback(async (
    shouldReconcile?: () => boolean,
  ): Promise<NativeSessionSummary[]> => {
    const requestSeq = ++nativeListSnapshotSeqRef.current;
    const baselineRuntimeIds = new Set(Object.keys(liveSessionsByRuntimeIdRef.current));
    const nativeSessions = await listNativeSessions();
    navigationCoordinator?.observeNativeSummaries(nativeSessions);
    if (
      requestSeq === nativeListSnapshotSeqRef.current
      && (shouldReconcile ? shouldReconcile() : true)
    ) {
      reconcileLiveSessionsFromAuthoritativeList(nativeSessions, baselineRuntimeIds);
    }
    return nativeSessions;
  }, [listNativeSessions, navigationCoordinator, reconcileLiveSessionsFromAuthoritativeList]);

  const restoreNativeSessions = useCallback(async ({
    restorePersistedSelection = true,
  }: {
    restorePersistedSelection?: boolean;
  } = {}) => {
    const requestSeq = ++nativeSessionRestoreRequestSeqRef.current;
    // Cold-start persisted restore must only take over while the app is STILL
    // at mount-time initial generation (0). If the user already navigated away
    // during the deferred startup window, never hijack their screen or stack.
    const restoreNavToken = initialComposeNavTokenRef.current;
    const persistedRuntimeId = localStorage.getItem(ACTIVE_LIVE_RUNTIME_STORAGE_KEY);
    const persistedRuntimeIds = readPersistedLiveRuntimeIds();
    const requestBaseline = liveSessionsByRuntimeIdRef.current;

    try {
      const nativeSessions = await listNativeSessions();
      // Always backfill runtime -> providerSessionId identities from raw summaries
      // BEFORE stopped runtimes are filtered out.
      navigationCoordinator?.observeNativeSummaries(nativeSessions);
      // Seed per-session router state from the summaries so the chip/pill render
      // correct state immediately (before any event fires or popover is opened).
      for (const ns of nativeSessions) {
        if (ns.router) setSessionRouter(ns.runtime_id, ns.router);
      }
      if (requestSeq !== nativeSessionRestoreRequestSeqRef.current) {
        return;
      }
      const restoredSessions = selectWorkspaceLiveSessionsForRestore(
        nativeSessions,
        persistedRuntimeIds,
      );
      const reconciledSessions = updateLiveSessionsByRuntimeId((previous) =>
        reconcileWorkspaceLiveSessionsSnapshot(previous, restoredSessions, requestBaseline)
      );

      if (Object.keys(reconciledSessions).length === 0) {
        localStorage.removeItem(ACTIVE_LIVE_RUNTIME_STORAGE_KEY);
        localStorage.removeItem(LIVE_RUNTIME_SET_STORAGE_KEY);
        if (
          restorePersistedSelection
          && (!navigationCoordinator || navigationCoordinator.isCurrent(restoreNavToken))
        ) {
          setActiveLiveRuntimeId(null);
        }
        return;
      }

      if (!restorePersistedSelection || !persistedRuntimeId) {
        return;
      }

      if (navigationCoordinator && !navigationCoordinator.isCurrent(restoreNavToken)) {
        return;
      }

      const target = reconciledSessions[persistedRuntimeId]?.session;
      if (!target) {
        localStorage.removeItem(ACTIVE_LIVE_RUNTIME_STORAGE_KEY);
        setActiveLiveRuntimeId(null);
        return;
      }

      setActiveLiveRuntimeId(target.runtime_id);
      setComposeDir(target.project_dir);
      setSelectedWorkingDir(target.project_dir);
      setWorkspaceMode('live');
      navigationCoordinator?.replaceCurrent(
        createSessionNavEntryFromNative(target),
        restoreNavToken,
      );
    } catch (error) {
      if (requestSeq === nativeSessionRestoreRequestSeqRef.current) {
        console.error('Failed to restore native workspace sessions:', error);
      }
    } finally {
      if (requestSeq === nativeSessionRestoreRequestSeqRef.current) {
        setHasAttemptedNativeSessionRestore(true);
      }
    }
  }, [listNativeSessions, navigationCoordinator, setSelectedWorkingDir, setSessionRouter, updateLiveSessionsByRuntimeId]);

  useEffect(() => {
    if (
      installedSkills.length === 0
      || workspaceInstalledSkills.length > 0
      || workspaceSkillsContextKeyRef.current !== null
    ) {
      return;
    }
    setWorkspaceInstalledSkills(installedSkills);
  }, [installedSkills, workspaceInstalledSkills.length]);

  useEffect(() => {
    // Restore the selected conversation alongside history. Skill discovery and
    // CLI availability checks can wait until the first frame has landed.
    void restoreNativeSessions();
    const cancelDeferred = scheduleAfterFirstPaint(() => {
      void loadCronTasks().catch(() => {});
      void loadInstalledSkills().catch(() => {});
      checkCodexInstalled().then(setCodexInstalled).catch(() => {});
      checkAgyInstalled().then(setAgyInstalled).catch(() => {});
      checkOpenCodeInstalled().then(setOpenCodeInstalled).catch(() => {});
    }, { delayMs: 220, timeoutMs: 1400 });

    const handleAgyRuntimeChanged = () => {
      checkAgyInstalled().then(setAgyInstalled).catch(() => {});
    };
    window.addEventListener(AGY_RUNTIME_CHANGED_EVENT, handleAgyRuntimeChanged);

    return () => {
      cancelDeferred();
      window.removeEventListener(AGY_RUNTIME_CHANGED_EVENT, handleAgyRuntimeChanged);
    };
  }, [checkAgyInstalled, checkCodexInstalled, checkOpenCodeInstalled, loadCronTasks, loadInstalledSkills, restoreNativeSessions]);

  // An archived session opened from the archive list is not in the history
  // snapshot. Keep it in `sessions` while it stays selected so the history
  // view can resolve it; the sidebar filters `archived` rows out.
  const openedArchivedSessionRef = useRef<HistorySessionItem | null>(null);
  const replaceSessions = useCallback((nextSessions: HistorySessionItem[]) => {
    const openedArchived = openedArchivedSessionRef.current;
    if (openedArchived) {
      const openedKey = toSessionKey(openedArchived);
      if (selectedKeyRef.current !== openedKey) {
        openedArchivedSessionRef.current = null;
      } else if (!nextSessions.some((session) => toSessionKey(session) === openedKey)) {
        nextSessions = [...nextSessions, openedArchived];
      }
    }
    const retainedSessions = retainStableHistorySessions(sessionsRef.current, nextSessions);
    sessionsRef.current = retainedSessions;
    setSessions(retainedSessions);
    return retainedSessions;
  }, []);

  const replacePrecomputedProjectNodes = useCallback((
    nextNodes: WorkspaceProjectNode[],
    retainedSessions: HistorySessionItem[] = sessionsRef.current,
  ) => {
    const retainedNodes = retainStableWorkspaceProjectNodes(
      snapshotProjectNodesRef.current,
      nextNodes,
      retainedSessions,
    );
    snapshotProjectNodesRef.current = retainedNodes;
    setPrecomputedProjectNodes(retainedNodes);
    return retainedNodes;
  }, []);

  const syncSessionState = useCallback((nextSessions: HistorySessionItem[]) => {
    const retainedSessions = replaceSessions(nextSessions);

    const currentSelectedKey = selectedKeyRef.current;
    if (!currentSelectedKey) {
      return retainedSessions;
    }

    const liveSessionsSnapshot = liveSessionsByRuntimeIdRef.current;
    const stillExists = retainedSessions.some((session) => toSessionKey(session) === currentSelectedKey)
      || Object.values(liveSessionsSnapshot).some((entry) => {
        const liveItem = toLiveHistorySessionItem(entry);
        return liveItem ? toSessionKey(liveItem) === currentSelectedKey : false;
      });
    if (!stillExists) {
      selectedKeyRef.current = null;
      setSelectedKey(null);
      setMessages([]);
      setSegments([]);
      setHistoryEvents([]);
      setActiveSegment(null);
      updateIsLoadingMessages(false);
      if (Object.keys(liveSessionsSnapshot).length === 0) {
        setWorkspaceMode('compose');
      }
    }
    return retainedSessions;
  }, [replaceSessions, updateIsLoadingMessages]);

  useEffect(() => {
    if (!hasAttemptedNativeSessionRestore) {
      return;
    }

    if (activeLiveRuntimeId && !isSplitHistoryPaneId(activeLiveRuntimeId)) {
      localStorage.setItem(ACTIVE_LIVE_RUNTIME_STORAGE_KEY, activeLiveRuntimeId);
      return;
    }
    localStorage.removeItem(ACTIVE_LIVE_RUNTIME_STORAGE_KEY);
  }, [activeLiveRuntimeId, hasAttemptedNativeSessionRestore]);

  useEffect(() => {
    if (!hasAttemptedNativeSessionRestore) {
      return;
    }

    const restorableRuntimeIds = Object.values(liveSessionsByRuntimeId)
      .filter((entry) => canRestoreWorkspaceLiveSession(entry.session))
      .map((entry) => entry.session.runtime_id);
    writePersistedLiveRuntimeIds(restorableRuntimeIds);
  }, [hasAttemptedNativeSessionRestore, liveSessionsByRuntimeId]);

  const activeLiveEntry = activeLiveRuntimeId
    ? liveSessionsByRuntimeId[activeLiveRuntimeId] ?? null
    : null;

  const statusStripEnvContext = useMemo(() => {
    if (workspaceMode === 'history') {
      return historyEnv || undefined;
    }
    if (workspaceMode === 'live') {
      return activeLiveEntry?.session.env_name || undefined;
    }
    return undefined;
  }, [workspaceMode, historyEnv, activeLiveEntry]);

  useEffect(() => {
    if (workspaceMode !== 'live') {
      return;
    }

    const providerSessionId = activeLiveEntry?.session.provider_session_id;
    if (!providerSessionId) {
      return;
    }

    const matchingSession = sessions.find((session) =>
      session.id === providerSessionId
      && session.source === activeLiveEntry.session.provider,
    );
    if (!matchingSession) {
      return;
    }

    const nextKey = toSessionKey(matchingSession);
    if (selectedKeyRef.current === nextKey) {
      return;
    }

    selectedKeyRef.current = nextKey;
    setSelectedKey(nextKey);
  }, [activeLiveEntry, sessions, workspaceMode]);

  const loadNativeHistoryConversation = useCallback(async (
    nativeSession: NativeSessionSummary,
    signal?: AbortSignal,
  ): Promise<{
    messages: ConversationMessageData[];
    segments: HistorySegment[];
    events: SessionEventRecord[];
    integrity: 'complete' | 'partial';
  } | null> => {
    const result = await runTranscriptPagedBackfill({
      loadPage: (afterSeq, snapshotNewestSeq) => getNativeSessionEventPage(
        nativeSession.runtime_id,
        afterSeq,
        snapshotNewestSeq,
        NATIVE_TRANSCRIPT_REPLAY_PAGE_LIMIT,
        Number.MAX_SAFE_INTEGER,
      ),
      isComplete: replayBatchCoversAvailableSequenceRange,
      physicalRequestKey: `${nativeSession.runtime_id}:history`,
      physicalRequestScope: nativeSession.runtime_id,
      signal,
    });
    if (result.status === 'cancelled') {
      throw new DOMException('Native history replay was cancelled', 'AbortError');
    }
    if (result.status === 'error') {
      throw result.error;
    }
    const replayBatch = result.value;
    if (result.status === 'success' && replayBatch.events.length === 0) {
      return null;
    }

    const nativeMessages = buildMessagesFromEvents(
      [],
      [],
      replayBatch.events,
      nativeSession.status === 'error' ? nativeSession.last_error : null,
    );
    return {
      messages: nativeMessages,
      segments: [],
      events: replayBatch.events.filter(isHistoryReviewEvent),
      integrity: result.status === 'partial' ? 'partial' : 'complete',
    };
  }, [getNativeSessionEventPage]);

  const loadConversation = useCallback(
    async (
      session: HistorySessionItem,
      options: {
        resetBeforeLoad?: boolean;
        showLoading?: boolean;
        nativeHistorySession?: NativeSessionSummary | null;
        preserveActiveRequest?: boolean;
        prefetchedProviderHistory?: {
          messages: ConversationMessageData[];
          segments: HistorySegment[];
        };
      } = {}
    ) => {
      const {
        resetBeforeLoad = true,
        showLoading = true,
        preserveActiveRequest = false,
      } = options;
      if (
        preserveActiveRequest
        && (conversationLoadAbortRef.current || isLoadingMessagesRef.current)
      ) {
        return;
      }
      const hasNativeHistorySessionOption = Object.prototype.hasOwnProperty.call(
        options,
        'nativeHistorySession',
      );
      const requestSeq = ++conversationRequestSeqRef.current;
      conversationLoadAbortRef.current?.abort();
      const requestController = new AbortController();
      conversationLoadAbortRef.current = requestController;

      if (resetBeforeLoad) {
        setMessages([]);
        setSegments([]);
        setHistoryTranscriptBackfillState('idle');
        if (hasNativeHistorySessionOption) {
          setHistoryEvents([]);
        }
        setActiveSegment(null);
      }

      if (showLoading) {
        updateIsLoadingMessages(true);
      }

      let failed = false;
      try {
        const nativeHistoryPromise = options.nativeHistorySession
          ? loadNativeHistoryConversation(
            options.nativeHistorySession,
            requestController.signal,
          ).then(
            (value) => ({ value, error: null as unknown }),
            (error: unknown) => ({ value: null, error }),
          )
          : null;

        // Provider history is already a semantic transcript and is normally
        // much smaller than the raw native event log. Paint it first while a
        // routed native session is paged in parallel for review/usage data.
        // This keeps time-to-first-content independent of raw event count.
        if (nativeHistoryPromise) {
          // Give the provider a head start. If parsing a large file stalls,
          // let the bounded native tail paint while both full reads continue.
          let providerHasTranscript = false;
          let previewStarted = false;
          let previewShown = false;
          const previewIsCurrent = () => !providerHasTranscript
            && !requestController.signal.aborted
            && conversationLoadAbortRef.current === requestController
            && requestSeq === conversationRequestSeqRef.current;
          const loadPreview = () => {
            if (previewStarted || !previewIsCurrent() || !options.nativeHistorySession) return;
            previewStarted = true;
            void getNativeSessionEvents(
              options.nativeHistorySession.runtime_id, null, INITIAL_EVENT_REPLAY_LIMIT, { preview: true },
            ).then((preview) => {
              if (!previewIsCurrent()) return;
              const tail = buildMessagesFromEvents([], [], preview.events);
              if (!hasNativeHistoryTranscriptMessages(tail)) return;
              previewShown = true;
              setMessages(tail);
              setSegments([]);
              setHistoryTranscriptBackfillState('loading');
              updateIsLoadingMessages(false);
            }).catch(() => { /* The authoritative requests are still in flight. */ });
          };
          const canPreview = showLoading && resetBeforeLoad;
          const previewTimer = canPreview ? setTimeout(loadPreview, 80) : undefined;
          let providerHistory = options.prefetchedProviderHistory ?? null;
          let providerHistoryError: unknown = null;
          try {
            if (!session.nativeOnlyReadOnly && !providerHistory) {
              providerHistory = await fetchConversationDetail(session);
            }
          } catch (error) {
            providerHistoryError = error;
          } finally {
            clearTimeout(previewTimer);
          }
          if (requestSeq !== conversationRequestSeqRef.current) return;

          providerHasTranscript = !!providerHistory
            && hasNativeHistoryTranscriptMessages(providerHistory.messages);
          if (providerHistory && (providerHasTranscript || !previewShown)) {
            setMessages(providerHistory.messages);
            setSegments(providerHistory.segments);
            if (providerHasTranscript && showLoading) {
              setHistoryTranscriptBackfillState('idle');
              updateIsLoadingMessages(false);
            }
          }
          if (!providerHasTranscript && canPreview) loadPreview();

          const nativeHistoryResult = await nativeHistoryPromise;
          if (requestSeq !== conversationRequestSeqRef.current) {
            return;
          }
          if (nativeHistoryResult.error && requestController.signal.aborted) {
            throw nativeHistoryResult.error;
          }
          if (nativeHistoryResult.error) {
            console.error('Failed to load native history transcript:', nativeHistoryResult.error);
            if (!providerHasTranscript) {
              setHistoryTranscriptBackfillState('error');
            }
          }
          const nativeHistory = nativeHistoryResult.value;
          setHistoryEvents(nativeHistory?.events ?? []);
          if (providerHasTranscript && providerHistory && nativeHistory?.messages.length) {
            const mergedWithNotices = mergeCcemSystemNotices(
              providerHistory.messages,
              nativeHistory.messages,
            );
            if (mergedWithNotices !== providerHistory.messages) {
              setMessages(mergedWithNotices);
            }
          }
          if (providerHasTranscript) {
            setHistoryTranscriptBackfillState('idle');
            return;
          }
          if (!nativeHistoryResult.error) {
            setHistoryTranscriptBackfillState(
              nativeHistory?.integrity === 'partial' ? 'partial' : 'idle',
            );
            if (nativeHistory && hasNativeHistoryTranscriptMessages(nativeHistory.messages)) {
              setMessages(nativeHistory.messages);
              setSegments(nativeHistory.segments);
              return;
            }
            setMessages(providerHistory?.messages ?? []);
            setSegments(providerHistory?.segments ?? []);
          }
          if (providerHistory) {
            return;
          }
          if (providerHistoryError) {
            throw providerHistoryError;
          }
          return;
        }

        if (hasNativeHistorySessionOption) {
          setHistoryEvents([]);
        }
        if (session.nativeOnlyReadOnly) return;
        const { messages: msgs, segments: segs } = await fetchConversationDetail(session);

        if (requestSeq !== conversationRequestSeqRef.current) {
          return;
        }

        setMessages(msgs);
        setSegments(segs);
        if (hasNativeHistoryTranscriptMessages(msgs)) {
          setHistoryTranscriptBackfillState('idle');
        }
      } catch (error) {
        failed = true;
        if (requestSeq !== conversationRequestSeqRef.current) {
          return;
        }
        console.error('Failed to load conversation:', error);
      } finally {
        if (!failed && requestSeq === conversationRequestSeqRef.current) {
          loadedConversationVersionRef.current = toLoadedHistorySessionVersion(session);
        }
        if (conversationLoadAbortRef.current === requestController) {
          conversationLoadAbortRef.current = null;
        }
        if (showLoading && requestSeq === conversationRequestSeqRef.current) {
          updateIsLoadingMessages(false);
        }
      }
    },
    [getNativeSessionEvents, loadNativeHistoryConversation, updateIsLoadingMessages]
  );

  const refreshWorkspaceData = useCallback(
    async (
      options: {
        force?: boolean;
        silent?: boolean;
        includeSelectedConversation?: boolean;
        /** Reload the selected transcript even if its snapshot timestamp is unchanged. */
        reloadUnchangedSelection?: boolean;
      } = {}
    ) => {
      const {
        force = true,
        silent = true,
        includeSelectedConversation = true,
        reloadUnchangedSelection = false,
      } = options;
      const requestSeq = ++refreshRequestSeqRef.current;

      if (!silent || !hasLoadedRef.current) {
        setIsRefreshing(true);
      }
      if (!hasLoadedRef.current) {
        setIsLoadingSessions(true);
      }

      try {
        const snapshot = await fetchWorkspaceOverviewSnapshot(
          WORKSPACE_HISTORY_SESSION_LIMIT,
          force,
        );

        if (requestSeq !== refreshRequestSeqRef.current) {
          return null;
        }

        const retainedSessions = syncSessionState(snapshot.sessions);
        replacePrecomputedProjectNodes(snapshot.projectNodes, retainedSessions);
        hasLoadedRef.current = true;

        if (includeSelectedConversation && workspaceModeRef.current === 'history') {
          const currentSelectedKey = selectedKeyRef.current;
          if (currentSelectedKey) {
            const selectedSession = retainedSessions.find(
              (session) => toSessionKey(session) === currentSelectedKey
            );
            if (
              selectedSession
              && (
                reloadUnchangedSelection
                || shouldReloadSelectedHistorySession(
                  loadedConversationVersionRef.current,
                  selectedSession,
                )
              )
            ) {
              await loadConversation(selectedSession, {
                resetBeforeLoad: false,
                showLoading: false,
                preserveActiveRequest: true,
              });
            }
          }
        }

        return retainedSessions;
      } catch (error) {
        if (requestSeq !== refreshRequestSeqRef.current) {
          return null;
        }

        console.error('Failed to refresh workspace history:', error);
        if (!silent) {
          toast.error(t('workspace.refreshFailed'));
        }
        return null;
      } finally {
        if (requestSeq === refreshRequestSeqRef.current) {
          setIsRefreshing((current) => (current ? false : current));
          setIsLoadingSessions(false);
          pendingRefreshRef.current = false;
        }
      }
    },
    [loadConversation, replacePrecomputedProjectNodes, syncSessionState, t]
  );

  const scheduleWorkspaceRefresh = useCallback((delayMs = 700, force = true) => {
    pendingRefreshRef.current = true;
    pendingRefreshForceRef.current = pendingRefreshForceRef.current || force;

    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
    }

    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      const pendingForce = pendingRefreshForceRef.current;
      pendingRefreshForceRef.current = false;
      if (!isActive) {
        return;
      }

      void refreshWorkspaceData({
        force: pendingForce,
        silent: true,
        includeSelectedConversation: true,
      });
    }, delayMs);
  }, [isActive, refreshWorkspaceData]);

  useEffect(() => {
    for (const entry of Object.values(liveSessionsByRuntimeId)) {
      const generatedTitle = entry.generatedTitle?.trim();
      const providerSessionId = entry.session.provider_session_id?.trim();
      if (!generatedTitle || !providerSessionId) {
        continue;
      }

      const key = `${entry.session.runtime_id}:${providerSessionId}:${generatedTitle}`;
      if (persistedGeneratedTitleKeysRef.current.has(key)) {
        continue;
      }

      persistedGeneratedTitleKeysRef.current.add(key);
      void setSessionTitle(
        entry.session.provider,
        entry.session.runtime_id,
        generatedTitle,
        [providerSessionId],
        false,
        [entry.session.runtime_id],
      )
        .then(() => {
          invalidateHistoryCache();
          scheduleWorkspaceRefresh(650);
        })
        .catch((error) => {
          persistedGeneratedTitleKeysRef.current.delete(key);
          console.error('Failed to persist generated provider session title:', error);
        });
    }
  }, [liveSessionsByRuntimeId, scheduleWorkspaceRefresh, setSessionTitle]);

  useEffect(() => {
    void refreshWorkspaceData({
      force: false,
      silent: true,
      includeSelectedConversation: false,
    });
  }, [refreshWorkspaceData]);

  // Do not hold local history behind `opencode session list`. A cold CLI may
  // bootstrap a service, or fail. Later tab activations already refresh it.
  useEffect(() => {
    if (isLoadingSessions || !isActive || opencodeBootstrapRef.current) return;
    let cancelled = false;
    const cancel = scheduleAfterFirstPaint(() => {
      opencodeBootstrapRef.current = true;
      void invoke<boolean>('refresh_workspace_opencode').then((changed) => {
        if (!cancelled && changed) scheduleWorkspaceRefresh(0);
      }).catch((error) => console.debug('OpenCode inventory unavailable:', error));
    }, { delayMs: 250, timeoutMs: 1500 });
    return () => { cancelled = true; cancel(); };
  }, [isLoadingSessions, isActive, scheduleWorkspaceRefresh]);

  useEffect(() => {
    if (!hasLoadedRef.current) {
      prevIsActiveRef.current = isActive;
      return;
    }

    const becameActive = isActive && !prevIsActiveRef.current;
    prevIsActiveRef.current = isActive;

    if (!becameActive) {
      return;
    }

    // Reuse the fresh frontend snapshot cache and defer refresh slightly off
    // the tab-switch paint frame so returning to Workspace stays instantaneous.
    scheduleWorkspaceRefresh(220, false);
  }, [isActive, scheduleWorkspaceRefresh]);

  useEffect(() => {
    if (!isActive) {
      return;
    }

    const handleWindowFocus = () => {
      // Focus is frequent; reuse the frontend snapshot cache (HISTORY_CACHE_TTL_MS).
      scheduleWorkspaceRefresh(220, false);
    };

    window.addEventListener('focus', handleWindowFocus);
    return () => {
      window.removeEventListener('focus', handleWindowFocus);
    };
  }, [isActive, scheduleWorkspaceRefresh]);

  useSessionUpdatedEvent(() => {
    scheduleWorkspaceRefresh();
  });

  useTaskCompletedEvent(() => {
    scheduleWorkspaceRefresh();
  });

  useTaskErrorEvent(() => {
    scheduleWorkspaceRefresh();
  });

  useSessionInterruptedEvent(() => {
    scheduleWorkspaceRefresh();
  });

  // Router events are the source of truth — the backend emits after every
  // successful write (IPC / external control / main-env switch). Apply directly;
  // the store dedups by revision.
  useSessionRouterUpdatedEvent((payload) => {
    setSessionRouter(payload.runtimeId, payload.router);
  });
  useRouterStatusEvent((status) => {
    setRouterStatus(status);
  });

  // Seed global router status + config once so the status-strip chip and
  // Settings reflect reality before any event fires.
  useEffect(() => {
    void loadRouterStatus().catch(() => {
      // Router may be disabled or unavailable; the chip handles the disabled state.
    });
    void loadRouterSettings().catch(() => {
      // Best-effort; Settings will re-read on open.
    });
  }, [loadRouterStatus, loadRouterSettings]);

  const selectedSession = useMemo(() => {
    if (!selectedKey) return null;
    return sessions.find((session) => toSessionKey(session) === selectedKey) ?? null;
  }, [selectedKey, sessions]);
  const historyAnnotationSessionKey = selectedSession
    ? `history:${toSessionKey(selectedSession)}`
    : null;
  const historyAnnotations = useWorkspaceAnnotations(historyAnnotationSessionKey);

  const activeBrowserSessionId = useMemo(() => {
    if (workspaceMode === 'live' && activeLiveEntry) {
      return browserPanelSessionKeyRegistryRef.current.resolveLive({
        provider: activeLiveEntry.session.provider,
        providerSessionId: activeLiveEntry.session.provider_session_id,
        runtimeId: activeLiveEntry.session.runtime_id,
      });
    }
    if (workspaceMode === 'history' && selectedSession) {
      const matchingLiveEntry = Object.values(liveSessionsByRuntimeId).find((entry) => (
        matchesBrowserPanelHistorySession(selectedSession, entry.session)
      ));
      return browserPanelSessionKeyRegistryRef.current.resolveHistory({
        provider: selectedSession.source,
        providerSessionId: selectedSession.id,
        matchingLiveSession: matchingLiveEntry
          ? {
            provider: matchingLiveEntry.session.provider,
            providerSessionId: matchingLiveEntry.session.provider_session_id,
            runtimeId: matchingLiveEntry.session.runtime_id,
          }
          : null,
      });
    }
    return WORKSPACE_BROWSER_COMPOSE_SESSION_ID;
  }, [activeLiveEntry, browserWorkspaceReady, liveSessionsByRuntimeId, selectedSession, workspaceMode]);
  const activeBrowserAgentSessionId = useMemo(() => {
    if (workspaceMode === 'live') {
      return resolveActiveBrowserAgentSessionId(activeLiveEntry?.session);
    }
    if (workspaceMode === 'history' && selectedSession) {
      const selectedHistoryNativeSession = selectedHistoryNativeRuntimeId
        ? liveSessionsByRuntimeId[selectedHistoryNativeRuntimeId]?.session
        : null;
      return resolveHistoryBrowserAgentSessionId(
        selectedSession,
        selectedHistoryNativeSession,
      );
    }
    return null;
  }, [
    activeLiveEntry,
    liveSessionsByRuntimeId,
    selectedHistoryNativeRuntimeId,
    selectedSession,
    workspaceMode,
  ]);

  const activeBrowserTarget = browserTargetBySessionId[activeBrowserSessionId] ?? null;
  const activeVisibleBrowserTarget = isBrowserPanelTargetVisible(activeBrowserTarget)
    ? activeBrowserTarget
    : null;
  const browserPanelOpen = activeVisibleBrowserTarget !== null;
  const sidePanelWorkingDir = workspaceMode === 'live'
    ? activeLiveEntry?.session.project_dir ?? ''
    : workspaceMode === 'history' ? selectedSession?.project ?? '' : composeDir || selectedWorkingDir || defaultWorkingDir || '';
  const sidePanel = useWorkspaceSidePanelController(`${activeBrowserSessionId}:${sidePanelWorkingDir}`, browserPanelOpen);
  const sidePanelOpen = sidePanel.tab !== null;
  const sidePanelDetailOpen = isActive && (isFileTab(sidePanel.tab) || sidePanel.tab === 'agents');
  const nativeSurfaceModalOccluded = useNativeSurfaceOccluded();
  const { motion: sidePanelMotion, closing: sidePanelClosing, requestClose: requestSidePanelClose } = useSidePanelWindow({
    layoutRef: browserLayoutRef,
    open: sidePanelOpen,
    ownerKey: sidePanel.ownerKey,
    revision: sidePanel.revision,
    width: sidePanelWidth,
    close: sidePanel.close,
  });
  // A native browser view cannot follow the moving window frame; show it once the frame rests.
  const browserSurfaceHidden = !isActive || sidePanel.tab !== 'browser' || sidePanelMotion !== null;
  const browserSurfaceOccluded = browserSurfaceHidden
    || isGlobalSearchOpen
    || nativeSurfaceModalOccluded;
  const presentationSurfaceSessionId = activeBrowserTarget?.surfaceSessionId
    ?? activeBrowserSessionId;
  const browserPresentationRevision = browserPresentationRevisionAllocatorRef.current.observe({
    ownerSessionId: activeBrowserSessionId,
    surfaceSessionId: presentationSurfaceSessionId,
    occluded: activeVisibleBrowserTarget ? browserSurfaceOccluded : false,
  });

  const browserActivation = useNativeBrowserActivation({
    isActive: isActive && browserWorkspaceReady,
    selectedOwner: activeBrowserSessionId,
    ownerFor: (session) => browserPanelSessionKeyRegistryRef.current.resolveLive({
      provider: session.provider,
      providerSessionId: session.provider_session_id,
      runtimeId: session.runtime_id,
    }),
    reveal: (session, ownerSessionId) => {
      const restoreSidePanel = sidePanel.revealBrowser(`${ownerSessionId}:${session.project_dir}`);
      upsertLiveSessionEntry(session);
      const previousTarget = browserTargetBySessionIdRef.current[ownerSessionId];
      const targets = updateBrowserPanelTargets((previous) => openDefaultBrowserPanelTarget(
        previous, ownerSessionId, session.project_dir,
        () => browserPanelInstanceSeqRef.current += 1,
      ));
      if (activeBrowserAgentSessionId !== session.runtime_id) {
        setActiveLiveRuntimeId(session.runtime_id);
        setComposeDir(session.project_dir);
        setSelectedWorkingDir(session.project_dir);
        setWorkspaceMode('live');
      }
      onNavigate('workspace');
      const revealedTarget = targets[ownerSessionId];
      return () => {
        restoreSidePanel();
        if (!revealedTarget || revealedTarget === previousTarget) return;
        updateBrowserPanelTargets((current) => {
          const target = current[ownerSessionId];
          // A late native cancellation cannot remove a manually reopened instance.
          if (target?.instanceId !== revealedTarget.instanceId) return current;
          const next = { ...current };
          if (previousTarget) next[ownerSessionId] = { ...target, visible: false };
          else delete next[ownerSessionId];
          return next;
        });
      };
    },
  });

  const selectActiveBrowser = useCallback((workingDir: string | null | undefined) => {
    if (!browserWorkspaceReady) return;
    if (!workingDir?.trim()) {
      toast.error(t('workspace.loginBrowserNeedsWorkspace'));
      return;
    }
    sidePanel.open('browser');
    const target = browserTargetBySessionIdRef.current[activeBrowserSessionId];
    browserActivation.reopen(activeBrowserSessionId, !target);
    updateBrowserPanelTargets((previous) => openDefaultBrowserPanelTarget(
      previous, activeBrowserSessionId, workingDir,
      () => browserPanelInstanceSeqRef.current += 1,
    ));
  }, [activeBrowserSessionId, browserActivation, browserWorkspaceReady, sidePanel.open, t, updateBrowserPanelTargets]);
  /** Ends the page; the panel stays open on its files. */
  const closeBrowserPage = useCallback((changeCount: number) => {
    sidePanel.open(changeCount > 0 ? 'changes' : 'browse');
    browserActivation.cancel(activeBrowserSessionId, true);
    updateBrowserPanelTargets((previous) => {
      const { [activeBrowserSessionId]: closed, ...rest } = previous;
      return closed ? rest : previous;
    });
  }, [activeBrowserSessionId, browserActivation, sidePanel.open, updateBrowserPanelTargets]);
  const closeSidePanel = useCallback(() => {
    browserActivation.cancel(activeBrowserSessionId, true);
    requestSidePanelClose();
  }, [activeBrowserSessionId, browserActivation, requestSidePanelClose]);
  const userSidePanel = useMemo(() => ({
    ...sidePanel,
    close: closeSidePanel,
    open: (tab: WorkspaceSideTab, filePath?: string) => {
      if (tab !== 'browser') browserActivation.cancel(activeBrowserSessionId, true);
      return sidePanel.open(tab, filePath);
    },
  }), [sidePanel, closeSidePanel, activeBrowserSessionId, browserActivation]);
  const sharedMemory = useSharedMemory(sidePanelWorkingDir, workspaceMode === 'compose');
  const fileLinkTarget = useMemo(() => ({
    workingDir: sidePanelWorkingDir,
    openFile: (path: string) => userSidePanel.open('browse', path),
    remember: sidePanelWorkingDir ? sharedMemory.open : undefined,
  }), [sidePanelWorkingDir, userSidePanel.open, sharedMemory.open]);
  // Opening the panel returns to the tab the user last had. Without one, it
  // lands on files: a browser instance is only created when explicitly chosen.
  const toggleSidePanel = useCallback((workingDir: string | null | undefined, changeCount: number) => {
    if (sidePanelOpen && !sidePanelClosing) {
      closeSidePanel();
      return;
    }
    const lastTab = sidePanel.tab ?? sidePanel.lastTab;
    if (lastTab === 'browser' && browserTargetBySessionIdRef.current[activeBrowserSessionId]) {
      selectActiveBrowser(workingDir);
      return;
    }
    userSidePanel.open(lastTab && lastTab !== 'browser' ? lastTab : changeCount > 0 ? 'changes' : 'browse');
  }, [sidePanelOpen, sidePanelClosing, closeSidePanel, sidePanel.tab, sidePanel.lastTab, activeBrowserSessionId, selectActiveBrowser, userSidePanel.open]);

  const effectiveComposeAgyModel = useMemo(() => {
    if (composeAgyModel && (agyModels.length === 0 || agyModels.some((item) => item.id === composeAgyModel))) {
      return composeAgyModel;
    }
    return agyDefaultModel ?? agyModels[0]?.id ?? composeAgyModel ?? null;
  }, [agyDefaultModel, agyModels, composeAgyModel]);

  useEffect(() => {
    if (composeProvider === 'agy') {
      const supported = resolveAgyEffortLevels(effectiveComposeAgyModel, agyModels) as EffortLevel[];
      setComposeEffort((previous) => (
        supported.length > 0
          ? clampEffortToSupportedLevels(previous, supported)
          : normalizeEffortForProvider(previous, 'agy')
      ));
    } else if (composeProvider === 'codex') {
      const supported = resolveCodexEffortLevels(composeCodexModel, codexModels) as EffortLevel[];
      setComposeEffort((previous) => clampEffortToSupportedLevels(previous, supported));
    } else {
      setComposeEffort((previous) => normalizeEffortForProvider(previous, composeProvider));
    }
    // Providers without env routing show no draft UI and must not carry a
    // stale opt-in into the next create call.
    if (composeProvider !== 'claude') {
      updateComposeRouteDraftState(createComposerRouteDraft());
    }
  }, [agyModels, codexModels, composeCodexModel, composeProvider, effectiveComposeAgyModel]);

  useEffect(() => {
    if (!selectedSession) {
      return;
    }

    const controls = resolveHistorySessionControls({
      session: selectedSession,
      preferences: historySessionPreferences,
      currentEnv,
      defaultPermMode: permissionMode,
      defaultModel: selectedSession.source === 'agy' ? effectiveComposeAgyModel : undefined,
    });

    resetHistoryComposerText(readRecoveryDraft(
      recoveryDraftKey('history', selectedSession.source, selectedSession.id),
      isRecoveringWebcontent(),
    )?.text ?? '');
    setHistoryPlanModeEnabled(false);
    setHistoryEnv(controls.envName);
    setHistoryPermMode(controls.permMode);
    setHistoryModel(controls.model ?? null);
    if (selectedSession.source === 'agy') {
      const supported = resolveAgyEffortLevels(controls.model ?? null, agyModels) as EffortLevel[];
      setHistoryEffort(
        supported.length > 0
          ? clampEffortToSupportedLevels(controls.effort, supported)
          : controls.effort,
      );
    } else if (selectedSession.source === 'codex') {
      const supported = resolveCodexEffortLevels(controls.model ?? null, codexModels) as EffortLevel[];
      setHistoryEffort(clampEffortToSupportedLevels(controls.effort, supported));
    } else {
      setHistoryEffort(controls.effort);
    }
  }, [resetHistoryComposerText, selectedKey]);

  useEffect(() => {
    if (!selectedSession || selectedSession.source !== 'agy' || messages.length === 0) {
      return;
    }
    const key = selectedKeyRef.current;
    const saved = key ? historySessionPreferences[key] : undefined;
    if (saved?.model) {
      return;
    }
    let lastModelMsg: ConversationMessageData | undefined;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]?.model?.trim()) {
        lastModelMsg = messages[index];
        break;
      }
    }
    const parsed = parseAgyTranscriptModel(lastModelMsg?.model, agyModels);
    if (!parsed) {
      return;
    }
    setHistoryModel(parsed.model);
    if (!saved?.effort && parsed.effort) {
      const supported = resolveAgyEffortLevels(parsed.model, agyModels) as EffortLevel[];
      if (supported.length > 0) {
        setHistoryEffort(clampEffortToSupportedLevels(parsed.effort, supported));
      }
    }
  }, [agyModels, historySessionPreferences, messages, selectedSession]);

  const environmentByName = useMemo(
    () => Object.fromEntries(environments.map((environment) => [environment.name, environment])),
    [environments]
  );

  const liveSessionEntries = useMemo(
    () => Object.values(liveSessionsByRuntimeId),
    [liveSessionsByRuntimeId],
  );

  useEffect(() => {
    setSplitRuntimeIds((current) => pruneSplitPanes(
      current,
      new Set([...Object.keys(liveSessionsByRuntimeId), ...Object.keys(splitHistorySessions)]),
    ));
  }, [liveSessionsByRuntimeId, splitHistorySessions]);

  const isSplitView = workspaceMode === 'live'
    && isSplitViewShown(splitRuntimeIds, activeLiveRuntimeId);
  const { views: liveViews, retainView } = useWorkspaceLiveViews(
    liveSessionEntries, activeLiveRuntimeId, splitRuntimeIds, readPendingGuidanceQueueIds,
  );
  const splitGrid = splitGridLayout(splitRuntimeIds.length, splitGridSize.width, splitGridSize.height);

  useEffect(() => {
    const element = splitGridRef.current;
    if (!isSplitView || !element) return;
    const measure = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      setSplitGridSize((current) => (
        current.width === width && current.height === height ? current : { width, height }
      ));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [isSplitView]);

  // Split view hides the side panel and review entry; close whatever was open.
  useEffect(() => {
    if (!isSplitView) return;
    if (sidePanelOpen) closeSidePanel();
    setWorkspaceReviewOpen(false);
  }, [closeSidePanel, isSplitView, setWorkspaceReviewOpen, sidePanelOpen]);

  // liveSessionsByRuntimeId changes on every live summary refresh; keep the
  // Set identity while its keys are unchanged so ProjectTree stays memoized.
  const splitSessionKeysRef = useRef<ReadonlySet<string>>(new Set());
  const splitSessionKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const runtimeId of splitRuntimeIds) {
      const historySession = splitHistorySessions[runtimeId];
      if (historySession) keys.add(toSessionKey(historySession));
      const entry = liveSessionsByRuntimeId[runtimeId];
      if (!entry) continue;
      keys.add(liveSessionSidebarKey(entry));
      keys.add(liveSessionRuntimeSidebarKey(entry));
    }
    const next = retainStableKeySet(splitSessionKeysRef.current, keys);
    splitSessionKeysRef.current = next;
    return next;
  }, [liveSessionsByRuntimeId, splitHistorySessions, splitRuntimeIds]);

  // Live summaries refresh every couple of seconds during a turn. Reuse the
  // previous rows when nothing visible changed so the sidebar and its
  // decoration poll do not redo work for all sessions on every refresh.
  const sidebarSessionsRef = useRef<HistorySessionItem[]>([]);
  const sidebarSessions = useMemo(() => {
    const merged = buildWorkspaceSidebarSessions(sessions, liveSessionEntries);
    const next = retainStableHistorySessions(
      sidebarSessionsRef.current,
      merged.filter((session) => !session.archived && !isHiddenByArchive(archivedAtBySessionKey, session)),
    );
    sidebarSessionsRef.current = next;
    return next;
  }, [archivedAtBySessionKey, liveSessionEntries, sessions]);
  // Lead sessions (current and retired) run in their lead's notebook; they
  // leave the tree for the fixed lead rows atop it (see LeadRows).
  const leads = useAppStore((state) => state.leads);
  const leadDirSignature = leads.map((lead) => lead.notebookDir ?? '').join('\n');
  // Keyed on the notebooks alone: a new ask count must not refilter the tree.
  const leadNotebookKeys = useMemo(() => leadDirKeys(leads), [leadDirSignature]);
  const teams = useTeams();
  const workerKeys = useMemo(() => swarmWorkerKeys(teams), [teams]);
  // Their lead started them, not this window: without live entries, members
  // have no rows until the next history scan.
  useEffect(() => {
    const known = liveSessionsByRuntimeIdRef.current;
    const missing = new Set(
      activeMembers(teams).map((session) => session.runtimeId).filter((id) => !known[id]),
    );
    if (missing.size === 0) return undefined;
    let disposed = false;
    listNativeSessions()
      .then((sessions) => {
        if (disposed) return;
        sessions.filter((session) => missing.has(session.runtime_id)).forEach((session) => upsertLiveSessionEntry(session));
      })
      .catch((error) => console.warn('Failed to load team sessions:', error));
    return () => {
      disposed = true;
    };
  }, [listNativeSessions, teams, upsertLiveSessionEntry]);
  const precomputedProjectNodes = useMemo(() => {
    const visibleNodes = archivedAtBySessionKey.size === 0
      ? snapshotProjectNodes
      : snapshotProjectNodes
        .map((node) => ({
          ...node,
          sessions: node.sessions.filter((session) => !isHiddenByArchive(archivedAtBySessionKey, session)),
        }))
        .filter((node) => node.sessions.length > 0);
    const nodes = withoutLeadNodes(visibleNodes, leadNotebookKeys);
    if (workerKeys.size === 0) return nodes;
    return nodes
      .map((node) => {
        const sessions = withoutSwarmWorkers(node.sessions, workerKeys, selectedKey);
        return sessions === node.sessions ? node : { ...node, sessions };
      })
      .filter((node) => node.sessions.length > 0);
  }, [archivedAtBySessionKey, leadNotebookKeys, selectedKey, snapshotProjectNodes, workerKeys]);

  useEffect(() => {
    void getSessionArchiveOverlay()
      .then((entries) => {
        archiveOverlayLoadedRef.current = true;
        setArchivedAtBySessionKey(new Map(
          entries.map((entry) => [`${entry.source}:${entry.sessionId}`, entry.archivedAt]),
        ));
      })
      .catch((error) => {
        archiveOverlayLoadedRef.current = false;
        console.error('Failed to load session archive overlay:', error);
      });
  }, []);

  // Live native sessions keep their launch dir in project_dir. When the
  // transcript moved into a worktree, review/diff surfaces must use the
  // history row's latest cwd instead.
  const historyCwdByProviderSessionId = useMemo(() => {
    const map = new Map<string, string>();
    for (const session of sessions) {
      const cwd = session.cwd?.trim();
      if (cwd) map.set(session.id, cwd);
    }
    return map;
  }, [sessions]);

  const liveSessionTreeStateRef = useRef<LiveSessionTreeState | null>(null);
  const liveSessionTreeState = useMemo(() => {
    const next = retainStableLiveSessionTreeState(
      liveSessionTreeStateRef.current,
      buildLiveSessionTreeState(liveSessionEntries),
    );
    liveSessionTreeStateRef.current = next;
    return next;
  }, [liveSessionEntries]);

  useEffect(() => {
    const currentKey = selectedKeyRef.current;
    if (!currentKey) {
      return;
    }
    const canonicalKey = liveSessionTreeState.canonicalKeyBySessionKey[currentKey] ?? currentKey;
    if (canonicalKey === currentKey) {
      return;
    }
    selectedKeyRef.current = canonicalKey;
    setSelectedKey(canonicalKey);
  }, [liveSessionTreeState.canonicalKeyBySessionKey]);

  const { decorationsBySessionKey } = useWorkspaceSessionDecorations({
    sessions: sidebarSessions,
    isActive,
  });

  const hasNativeActivityTruthConflict = useMemo(
    () => hasWorkspaceLiveActivityConflict(
      liveSessionTreeState.activeSessionKeys,
      decorationsBySessionKey,
    ),
    [decorationsBySessionKey, liveSessionTreeState.activeSessionKeys],
  );

  useEffect(() => {
    if (!isActive || !hasAttemptedNativeSessionRestore || !hasNativeActivityTruthConflict) {
      return;
    }

    let cancelled = false;
    let retryTimer: number | null = null;
    let retryCount = 0;
    const reconcileNativeActivity = async () => {
      await restoreNativeSessions({ restorePersistedSelection: false });
      if (cancelled) {
        return;
      }
      if (retryCount >= NATIVE_ACTIVITY_CONFLICT_MAX_RETRIES) {
        console.warn(
          `Native activity conflict persisted after ${NATIVE_ACTIVITY_CONFLICT_MAX_RETRIES} retries; stopping background reconciliation.`,
        );
        return;
      }
      const delay = Math.min(
        NATIVE_ACTIVITY_CONFLICT_RETRY_MS * 2 ** retryCount,
        NATIVE_ACTIVITY_CONFLICT_MAX_RETRY_MS,
      );
      retryCount++;
      retryTimer = window.setTimeout(
        () => void reconcileNativeActivity(),
        delay,
      );
    };

    void reconcileNativeActivity();
    return () => {
      cancelled = true;
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
      }
    };
  }, [
    hasAttemptedNativeSessionRestore,
    hasNativeActivityTruthConflict,
    isActive,
    restoreNativeSessions,
  ]);

  const findLiveEntryForSession = useCallback((session: HistorySessionItem) => {
    const sessionKey = toSessionKey(session);
    const runtimeId = decorationsBySessionKey[sessionKey]?.runtimeId;

    if (
      runtimeId
      && liveSessionsByRuntimeId[runtimeId]
      && nativeSessionMatchesHistorySession(
        liveSessionsByRuntimeId[runtimeId].session,
        session,
        runtimeId,
      )
    ) {
      return liveSessionsByRuntimeId[runtimeId];
    }

    const candidate = findLiveEntryForSidebarSession(liveSessionEntries, session);
    return candidate && nativeSessionMatchesHistorySession(candidate.session, session)
      ? candidate
      : null;
  }, [decorationsBySessionKey, liveSessionEntries, liveSessionsByRuntimeId]);

  const shouldHydrateLiveEntryFromHistory = useCallback((entry: WorkspaceLiveSessionEntry | null | undefined) => {
    if (!entry?.session.provider_session_id) {
      return false;
    }

    if (hydratedLiveRuntimeIdsRef.current.has(entry.session.runtime_id)) {
      return false;
    }

    if (entry.seedMessages.length > 0) {
      return false;
    }

    return true;
  }, []);

  const hydrateLiveEntryFromHistory = useCallback(async (
    session: NativeSessionSummary,
  ): Promise<ConversationMessageData[] | null> => {
    if (!session.provider_session_id) {
      return null;
    }

    if (hydratingLiveRuntimeIdsRef.current.has(session.runtime_id)) {
      return null;
    }

    hydratingLiveRuntimeIdsRef.current.add(session.runtime_id);

    try {
      // A zero boundary already rules out provider seed messages. Avoid a
      // second full anchor scan on the critical path to opening the session.
      const replayBatch = session.last_event_seq == null || session.seed_boundary_message_count === 0
        ? null
        : await getNativeSessionEvents(session.runtime_id, null, 1).catch((error) => {
          console.error('Failed to read native session prompt anchors:', error);
          return null;
        });
      const hasPersistedUserPrompt = replayBatch?.events.some((event) =>
        event.payload.type === 'user_prompt',
      ) ?? false;
      const seedBoundaryMessageCount = session.seed_boundary_message_count ?? null;

      if (session.last_event_seq != null && !hasPersistedUserPrompt) {
        hydratedLiveRuntimeIdsRef.current.add(session.runtime_id);
        return [];
      }

      if (
        shouldSkipProviderSeedHydration(replayBatch, seedBoundaryMessageCount)
      ) {
        hydratedLiveRuntimeIdsRef.current.add(session.runtime_id);
        return [];
      }

      const { messages: historyMessages } = await fetchConversationDetail({
        id: session.provider_session_id,
        source: session.provider,
        codexIsolated: session.codex_isolated ?? false,
      });
      // The persisted seed boundary remains authoritative even when a freshly
      // restarted backend has not repopulated `last_event_seq` yet. Bypassing
      // it in that window hydrates the provider's live turns as seed messages,
      // then native replay renders the same turns a second time.
      const seedMessages = selectSeedMessagesForNativeReplay(
        historyMessages,
        replayBatch,
        seedBoundaryMessageCount,
        session.runtime_id,
      );

      const current = liveSessionsByRuntimeIdRef.current[session.runtime_id];
      if (!current || current.session.provider_session_id !== session.provider_session_id) return null;
      upsertLiveSessionEntry(current.session, { seedMessages });
      hydratedLiveRuntimeIdsRef.current.add(session.runtime_id);

      return seedMessages;
    } catch (error) {
      console.error('Failed to hydrate live workspace session from history:', error);
      return null;
    } finally {
      hydratingLiveRuntimeIdsRef.current.delete(session.runtime_id);
    }
  }, [getNativeSessionEvents, upsertLiveSessionEntry]);

  const findNativeHistorySessionForSession = useCallback(async (
    session: HistorySessionItem,
    shouldReconcile?: () => boolean,
  ): Promise<NativeSessionSummary | null> => {
    const runtimeId = decorationsBySessionKey[toSessionKey(session)]?.runtimeId;
    const nativeSessions = await fetchAuthoritativeNativeSessions(shouldReconcile);
    return sortNativeSessionsByUpdatedAt(
      nativeSessions.filter((nativeSession) =>
        nativeSessionMatchesHistorySession(nativeSession, session, runtimeId)
      ),
    )[0] ?? null;
  }, [decorationsBySessionKey, fetchAuthoritativeNativeSessions]);

  const markPetNotificationReadForSession = useCallback(async (
    session: HistorySessionItem,
    liveSession?: NativeSessionSummary | null,
  ) => {
    let runtimeId = liveSession?.runtime_id;
    let provider: NativeProvider | undefined = liveSession?.provider;
    let status = liveSession?.status;

    if (!runtimeId || !provider || !status) {
      const decoration = decorationsBySessionKey[toSessionKey(session)];
      if (!decoration?.runtimeId || !decoration.client || !decoration.status) {
        return;
      }
      if (decoration.client === 'opencode') {
        return;
      }

      runtimeId = decoration.runtimeId;
      provider = decoration.client;
      status = decoration.status;
    }

    try {
      await invoke('mark_pet_notification_read', {
        notificationId: buildPetNotificationId(provider, runtimeId, status),
      });
    } catch (error) {
      console.error('Failed to mark pet notification as read from workspace selection:', error);
    }
  }, [decorationsBySessionKey]);

  useEffect(() => {
    if (!activeLiveEntry || !shouldHydrateLiveEntryFromHistory(activeLiveEntry)) {
      return;
    }

    void hydrateLiveEntryFromHistory(activeLiveEntry.session);
  }, [activeLiveEntry, hydrateLiveEntryFromHistory, shouldHydrateLiveEntryFromHistory]);

  const effectiveComposeDir = composeDir || selectedWorkingDir || defaultWorkingDir || null;
  const effectiveComposeDirRef = useRef<string | null>(effectiveComposeDir);
  effectiveComposeDirRef.current = effectiveComposeDir;

  // Cold-start Compose dir hydration: keep the initial stack entry aligned with
  // the real resolved working directory as long as no user navigation occurred.
  useEffect(() => {
    if (!navigationCoordinator || workspaceMode !== 'compose') {
      return;
    }
    if (!navigationCoordinator.isCurrent(initialComposeNavTokenRef.current)) {
      return;
    }
    // Restoring a live session can update the working directory before React
    // commits the mode change. A late Compose effect must not replace that entry.
    const { entries, index } = navigationCoordinator.getState();
    const current = entries[index];
    if (current?.kind !== 'workspace' || current.target.mode !== 'compose') return;
    navigationCoordinator.replaceCurrent(
      createComposeNavEntry(effectiveComposeDir),
      initialComposeNavTokenRef.current,
    );
  }, [effectiveComposeDir, navigationCoordinator, workspaceMode]);
  const composeRecoveryDraftKey = recoveryDraftKey('compose', composeProvider, effectiveComposeDir ?? '');
  useEffect(() => {
    const recovered = readRecoveryDraft(composeRecoveryDraftKey, isRecoveringWebcontent());
    if (recovered) resetComposePrompt(recovered.text);
  }, [composeRecoveryDraftKey, resetComposePrompt]);
  const effectiveComposeDirLabel = effectiveComposeDir ? getProjectName(effectiveComposeDir) : null;
  const recentComposeFolders = useMemo(() => recent.slice(0, 5), [recent]);
  const shouldRenderWorkspaceReview = workspaceMode !== 'live' || !activeLiveEntry;
  const workspaceReviewEvents = useMemo(
    () => workspaceMode === 'history' && selectedSession ? historyEvents : [],
    [historyEvents, selectedSession, workspaceMode],
  );
  const workspaceReviewWorkingDir = workspaceMode === 'history' && selectedSession
    ? selectedSession.cwd || selectedSession.project || null
    : effectiveComposeDir;
  const workspaceReviewProviderSessionId = workspaceMode === 'history' && selectedSession
    ? resolveWorkspaceReviewProviderSessionId(selectedSession, findLiveEntryForSession(selectedSession))
    : null;
  const workspaceReviewSession = useMemo<NativeSessionSummary>(() => {
    const provider = workspaceMode === 'history' && selectedSession
      ? toNativeProvider(selectedSession.source)
      : composeProvider;
    const envName = workspaceMode === 'history' && selectedSession
      ? historyEnv
      : currentEnv;
    const permMode = workspaceMode === 'history' && selectedSession
      ? historyPermMode
      : permissionMode;
    const effort = workspaceMode === 'history' && selectedSession
      ? historyEffort
      : composeEffort;

    return {
      runtime_id: workspaceMode === 'history' && selectedSession
        ? `history:${toSessionKey(selectedSession)}`
        : 'compose',
      provider,
      transport: 'native_sdk',
      provider_session_id: workspaceMode === 'history' && selectedSession
        ? workspaceReviewProviderSessionId
        : null,
      project_dir: workspaceReviewWorkingDir || '',
      env_name: envName || '—',
      perm_mode: permMode,
      runtime_perm_mode: null,
      effort,
      status: workspaceMode === 'history' && selectedSession ? 'history' : 'ready',
      created_at: '',
      updated_at: '',
      is_active: false,
      last_event_seq: null,
      seed_boundary_message_count: null,
      can_handoff_to_terminal: false,
      last_error: null,
    };
  }, [
    composeEffort,
    composeProvider,
    currentEnv,
    historyEffort,
    historyEnv,
    historyPermMode,
    permissionMode,
    selectedSession,
    workspaceMode,
    workspaceReviewWorkingDir,
    workspaceReviewProviderSessionId,
  ]);
  const workspaceReviewSummary = useMemo(
    () => buildWorkspaceReviewSummary({
      events: workspaceReviewEvents,
      gitSnapshot: workspaceGitSnapshot,
      workingDir: workspaceReviewWorkingDir,
    }),
    [workspaceGitSnapshot, workspaceReviewEvents, workspaceReviewWorkingDir],
  );
  const workspaceReviewModel = useMemo(
    () => {
      if ((!workspaceReviewOpen && !sidePanelDetailOpen) || !shouldRenderWorkspaceReview) {
        return null;
      }

      return buildWorkspaceReviewModel({
        session: workspaceReviewSession,
        events: workspaceReviewEvents,
        messages: workspaceMode === 'history' ? messages : [],
        gitSnapshot: workspaceGitSnapshot,
      });
    },
    [
      messages,
      shouldRenderWorkspaceReview,
      workspaceGitSnapshot,
      workspaceMode,
      workspaceReviewEvents,
      workspaceReviewOpen,
      sidePanelDetailOpen,
      workspaceReviewSession,
    ],
  );

  // Publish review summary to the status-strip entry pill while compose/history owns the view.
  useEffect(() => {
    if (!shouldRenderWorkspaceReview) {
      return;
    }
    setReviewEntry({
      envName: workspaceReviewSession.env_name,
      failedTools: workspaceReviewSummary.failedTools,
      changedFiles: workspaceReviewSummary.changedFiles,
      artifacts: workspaceReviewSummary.artifacts,
    });
  }, [
    shouldRenderWorkspaceReview,
    workspaceReviewSession.env_name,
    workspaceReviewSummary.failedTools,
    workspaceReviewSummary.changedFiles,
    workspaceReviewSummary.artifacts,
    setReviewEntry,
  ]);

  const refreshWorkspaceGitSnapshot = useCallback(async () => {
    const requestSeq = workspaceGitSnapshotRequestSeqRef.current + 1;
    workspaceGitSnapshotRequestSeqRef.current = requestSeq;
    const workingDir = workspaceReviewWorkingDir;

    if (!workingDir) {
      setWorkspaceGitSnapshot(null);
      return;
    }

    setIsRefreshingWorkspaceGitSnapshot(true);
    try {
      const snapshot = await getWorkspaceGitSnapshot(workingDir);
      if (workspaceGitSnapshotRequestSeqRef.current === requestSeq) {
        setWorkspaceGitSnapshot(snapshot);
      }
    } catch (error) {
      if (workspaceGitSnapshotRequestSeqRef.current === requestSeq) {
        setWorkspaceGitSnapshot({
          is_repo: false,
          root: null,
          branch: null,
          sha: null,
          upstream: null,
          dirty_count: 0,
          files: [],
          error: String(error),
        });
      }
    } finally {
      if (workspaceGitSnapshotRequestSeqRef.current === requestSeq) {
        setIsRefreshingWorkspaceGitSnapshot(false);
      }
    }
  }, [getWorkspaceGitSnapshot, workspaceReviewWorkingDir]);

  useEffect(() => {
    workspaceGitSnapshotRequestSeqRef.current += 1;
    setWorkspaceGitSnapshot(null);
    setIsRefreshingWorkspaceGitSnapshot(false);
  }, [workspaceReviewWorkingDir]);

  useEffect(() => {
    if (!isActive || !shouldRenderWorkspaceReview) {
      return;
    }
    const delay = workspaceReviewOpen || sidePanelDetailOpen ? 250 : 1200;
    const timeoutId = window.setTimeout(() => {
      void refreshWorkspaceGitSnapshot();
    }, delay);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [
    isActive,
    refreshWorkspaceGitSnapshot,
    shouldRenderWorkspaceReview,
    workspaceReviewOpen,
    sidePanelDetailOpen,
    workspaceReviewWorkingDir,
    workspaceMode,
  ]);

  const skillsWorkingDir = workspaceMode === 'history' && selectedSession
    ? selectedSession.project || null
    : workspaceMode === 'live' && activeLiveEntry
      ? activeLiveEntry.session.project_dir || null
      : effectiveComposeDir;
  const skillsProvider = workspaceMode === 'history' && selectedSession
    ? selectedSession.source === 'codex'
      ? 'codex'
      : selectedSession.source === 'agy'
        ? 'agy'
        : 'claude'
    : workspaceMode === 'live' && activeLiveEntry
      ? activeLiveEntry.session.provider
      : composeProvider;
  const skillsCodexIsolated = workspaceMode === 'history' && selectedSession
    ? selectedSession.source === 'codex' ? selectedSession.codexIsolated ?? false : null
    : workspaceMode === 'live' && activeLiveEntry
      ? activeLiveEntry.session.provider === 'codex' ? activeLiveEntry.session.codex_isolated ?? false : null
      : null;
  const skillsContext = useMemo(() => ({
    workingDir: skillsWorkingDir,
    provider: skillsProvider,
    codexIsolated: skillsCodexIsolated,
  }), [skillsWorkingDir, skillsProvider, skillsCodexIsolated]);

  useEffect(() => {
    if (!browserWorkspaceReady) return;
    if (!browserComposeRecoveryCheckedRef.current) {
      const restoredDraft = browserTargetBySessionIdRef.current[WORKSPACE_BROWSER_COMPOSE_SESSION_ID];
      if (restoredDraft && (composeDir !== restoredDraft.workingDir
        || selectedWorkingDir !== restoredDraft.workingDir)) {
        setComposeDir(restoredDraft.workingDir);
        setSelectedWorkingDir(restoredDraft.workingDir);
        return;
      }
      browserComposeRecoveryCheckedRef.current = true;
    }
    if (workspaceMode !== 'compose') return;
    updateBrowserPanelTargets((previous) => (
      retireBrowserPanelTargetForWorkingDirChange(
        previous,
        WORKSPACE_BROWSER_COMPOSE_SESSION_ID,
        skillsContext.workingDir,
      )
    ));
  }, [browserWorkspaceReady, composeDir, selectedWorkingDir, setSelectedWorkingDir, skillsContext.workingDir, updateBrowserPanelTargets, workspaceMode]);

  const activeSkillsContextKey = toSkillsContextKey(skillsContext);
  const activeSkillsContextKeyRef = useRef(activeSkillsContextKey);
  activeSkillsContextKeyRef.current = activeSkillsContextKey;

  useEffect(() => {
    const requestKey = toSkillsContextKey(skillsContext);
    let cancelled = false;
    void loadWorkspaceSkills({
      workingDir: skillsContext.workingDir,
      provider: skillsContext.provider,
      codexIsolated: skillsContext.codexIsolated,
    })
      .then((skills) => {
        if (cancelled) {
          return;
        }
        setWorkspaceSkillsContextKey(requestKey);
        setWorkspaceInstalledSkills(skills);
      })
      .catch(() => {
        if (!cancelled) {
          setWorkspaceSkillsContextKey(requestKey);
          setWorkspaceInstalledSkills([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [installedSkills, loadWorkspaceSkills, skillsContext]);

  useEffect(() => {
    const requestKey = toSkillsContextKey(skillsContext);
    let cancelled = false;
    void loadWorkspaceCommands({
      workingDir: skillsContext.workingDir,
      provider: skillsContext.provider,
      codexIsolated: skillsContext.codexIsolated,
    })
      .then((commands) => {
        if (!cancelled) {
          setWorkspaceCommandsContextKey(requestKey);
          setWorkspaceCommands(commands);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setWorkspaceCommandsContextKey(requestKey);
          setWorkspaceCommands([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [installedSkills, loadWorkspaceCommands, skillsContext]);

  const syncContextSkillsRef = useRef<(contextKey: string, skills: InstalledSkill[]) => void>(() => {});
  const refreshWorkspaceInstalledSkills = useCallback(async () => {
    const requestContext = {
      workingDir: skillsContext.workingDir,
      provider: skillsContext.provider,
      codexIsolated: skillsContext.codexIsolated,
    };
    const requestKey = toSkillsContextKey(requestContext);
    const skills = await loadWorkspaceSkills(requestContext);
    syncContextSkillsRef.current(requestKey, skills);
    if (activeSkillsContextKeyRef.current === requestKey) {
      setWorkspaceSkillsContextKey(requestKey);
      setWorkspaceInstalledSkills(skills);
    }
    return skills;
  }, [loadWorkspaceSkills, skillsContext]);

  const { skillsByContextKey, commandsByContextKey, syncContextSkills } = useSplitWorkspaceSkillCaches({
    isSplitView,
    splitRuntimeIds,
    liveSessionsByRuntimeId,
    activeContext: skillsContext,
    activeInstalledSkills: workspaceInstalledSkills,
    activeCommands: workspaceCommands,
    activeInstalledSkillsContextKey: workspaceSkillsContextKey,
    activeCommandsContextKey: workspaceCommandsContextKey,
    installedSkills,
    fetchSkills: loadWorkspaceSkills,
    fetchCommands: loadWorkspaceCommands,
  });
  syncContextSkillsRef.current = syncContextSkills;

  const refreshWorkspaceInstalledSkillsRef = useRef(refreshWorkspaceInstalledSkills);
  refreshWorkspaceInstalledSkillsRef.current = refreshWorkspaceInstalledSkills;
  const handleRefreshNativeSessionSkills = useCallback(
    () => refreshWorkspaceInstalledSkillsRef.current(),
    [],
  );

  const restoreSelection = useCallback((inheritedSnapshot: PendingSelectionSnapshot) => {
    conversationRequestSeqRef.current += 1;
    conversationLoadAbortRef.current?.abort();
    selectedKeyRef.current = inheritedSnapshot.selectedKey;
    workspaceModeRef.current = inheritedSnapshot.workspaceMode;
    activeLiveRuntimeIdRef.current = inheritedSnapshot.activeLiveRuntimeId;
    historyDiagnosticsRef.current = {
      historyEvents: inheritedSnapshot.historyEvents,
      messages: inheritedSnapshot.messages,
    };
    segmentsRef.current = inheritedSnapshot.segments;
    activeSegmentRef.current = inheritedSnapshot.activeSegment;
    historyTranscriptBackfillStateRef.current = inheritedSnapshot.historyTranscriptBackfillState;
    selectedHistoryReadOnlyRef.current = inheritedSnapshot.selectedHistoryReadOnly;
    selectedHistoryForceHistoryRef.current = inheritedSnapshot.selectedHistoryForceHistory;
    openedArchivedSessionRef.current = inheritedSnapshot.openedArchivedSession;
    replaceSessions(sessionsRef.current);
    setSelectedKey(inheritedSnapshot.selectedKey);
    setWorkspaceMode(inheritedSnapshot.workspaceMode);
    setActiveLiveRuntimeId(inheritedSnapshot.activeLiveRuntimeId);
    setMessages(inheritedSnapshot.messages);
    setSegments(inheritedSnapshot.segments);
    setHistoryEvents(inheritedSnapshot.historyEvents);
    setActiveSegment(inheritedSnapshot.activeSegment);
    setHistoryTranscriptBackfillState(inheritedSnapshot.historyTranscriptBackfillState);
    updateHistoryRouteResolutionStatus(inheritedSnapshot.historyRouteResolutionStatus);
    updateHistoryRouteDraftState(inheritedSnapshot.historyRouteDraft);
    setSelectedHistoryReadOnly(inheritedSnapshot.selectedHistoryReadOnly);
    updateIsLoadingMessages(inheritedSnapshot.isLoadingMessages);
  }, [replaceSessions, updateHistoryRouteDraftState, updateHistoryRouteResolutionStatus, updateIsLoadingMessages]);

  const handleSelect = useCallback(
    async (
      session: HistorySessionItem,
      options?: {
        forceHistory?: boolean;
        skipLiveCheck?: boolean;
        retainSession?: boolean;
        nativeHistorySession?: NativeSessionSummary | null;
        recordHistory?: boolean;
        navigationToken?: number;
        readOnly?: boolean;
        rollbackSnapshotOverride?: PendingSelectionSnapshot;
        onRollback?: () => void;
        prefetchedDetail?: {
          messages: ConversationMessageData[];
          segments: HistorySegment[];
        };
      },
    ) => {
      if (
        options?.navigationToken !== undefined
        && navigationCoordinator
        && !navigationCoordinator.isCurrent(options.navigationToken)
      ) {
        return;
      }

      // Preserve the last fully committed UI snapshot across consecutive
      // pending selections (A -> B pending -> C pending -> Settings) so
      // canceling C rolls back to committed A instead of B's cleared shell.
      const inheritedSnapshot: PendingSelectionSnapshot =
        options?.rollbackSnapshotOverride
        ?? pendingSelectionRollbackRef.current?.snapshot
        ?? {
          workspaceMode: workspaceModeRef.current,
          selectedKey: selectedKeyRef.current,
          activeLiveRuntimeId: activeLiveRuntimeIdRef.current,
          messages: historyDiagnosticsRef.current.messages,
          segments: segmentsRef.current,
          historyEvents: historyDiagnosticsRef.current.historyEvents,
          activeSegment: activeSegmentRef.current,
          historyRouteResolutionStatus: historyRouteResolutionStatusRef.current,
          historyRouteDraft: historyRouteDraftRef.current,
          selectedHistoryReadOnly: selectedHistoryReadOnlyRef.current,
          selectedHistoryForceHistory: selectedHistoryForceHistoryRef.current,
          isLoadingMessages: isLoadingMessagesRef.current,
          historyTranscriptBackfillState: historyTranscriptBackfillStateRef.current,
          openedArchivedSession: openedArchivedSessionRef.current,
        };
      // Detach any prior pending rollback before beginNavigation() notifies
      // subscribers so it cannot clobber refs mid-tick before we register ours.
      pendingSelectionRollbackRef.current = null;

      const shouldRecordHistory = options?.recordHistory !== false;
      const navToken = shouldRecordHistory
        ? (options?.navigationToken ?? navigationCoordinator?.beginNavigation())
        : options?.navigationToken;
      if (navToken !== undefined && navigationCoordinator && !navigationCoordinator.isCurrent(navToken)) {
        return;
      }

      const key = toSessionKey(session);
      const selectionRequestSeq = ++historySelectionRequestSeqRef.current;
      const requiresRouteResolution = session.source === 'claude';
      const rollbackPendingSelection = () => {
        if (
          historySelectionRequestSeqRef.current !== selectionRequestSeq
          || selectedKeyRef.current !== key
        ) {
          return;
        }
        restoreSelection(inheritedSnapshot);
        options?.onRollback?.();
      };
      const clearPendingRollback = () => {
        if (pendingSelectionRollbackRef.current?.token === navToken) {
          pendingSelectionRollbackRef.current = null;
        }
      };

      const cachedDetail = session.nativeOnlyReadOnly ? null : options?.prefetchedDetail ?? getCachedConversationDetail(session);
      const nextReadOnly = Boolean(
        options?.readOnly
        || session.nativeOnlyReadOnly
        || session.archived
        || isHiddenByArchive(archivedAtBySessionKeyRef.current, session),
      );
      setSelectedHistoryReadOnly(nextReadOnly);
      updateHistoryRouteResolutionStatus(requiresRouteResolution ? 'resolving' : 'ready');
      // Invalidate any transcript request started by the previously selected
      // session before awaiting native/history lookups for this one. Without
      // this, a slow A request can still overwrite B after B becomes live.
      conversationRequestSeqRef.current += 1;
      conversationLoadAbortRef.current?.abort();
      if (cachedDetail) {
        // Bounded LRU cache hit: paint immediately with zero white flash while
        // authoritative metadata/incremental refresh proceeds seamlessly.
        setMessages(cachedDetail.messages);
        setSegments(cachedDetail.segments);
        setHistoryEvents([]);
        setHistoryTranscriptBackfillState('idle');
        setActiveSegment(null);
        updateIsLoadingMessages(false);
      } else {
        // Clear A synchronously as soon as an uncached B is selected so A's
        // transcript never sits under B's title while B loads.
        setMessages([]);
        setSegments([]);
        setHistoryEvents([]);
        setHistoryTranscriptBackfillState('idle');
        setActiveSegment(null);
        updateIsLoadingMessages(true);
      }
      const selectionIsCurrent = () =>
        historySelectionRequestSeqRef.current === selectionRequestSeq
        && selectedKeyRef.current === key
        && (navToken === undefined || !navigationCoordinator || navigationCoordinator.isCurrent(navToken));
      setSelectedKey(key);
      selectedKeyRef.current = key;
      if (
        options?.retainSession
        || !sessionsRef.current.some((candidate) => toSessionKey(candidate) === key)
      ) {
        openedArchivedSessionRef.current = session;
        replaceSessions(sessionsRef.current);
      }
      setSelectedHistoryNativeRuntimeId(null);
      if (navToken !== undefined && navigationCoordinator) {
        pendingSelectionRollbackRef.current = {
          token: navToken,
          snapshot: inheritedSnapshot,
          rollback: rollbackPendingSelection,
        };
      }

      // Apply the user's unsubmitted per-history choice synchronously with
      // selection. If none exists, start off until the authoritative native
      // record lookup below proves this exact history session was routed.
      const draftKey = historyRouteDraftKey(session);
      const explicitChoice = readHistoryRouteDraft(window.localStorage, draftKey);
      updateHistoryRouteDraftState(explicitChoice ?? createComposerRouteDraft());

      // The native lookup scans all records. Reuse its authoritative result
      // (including an explicit null) for both restoration and history routing.
      const preferLive = !options?.forceHistory && !options?.skipLiveCheck;
      const known = preferLive && options?.nativeHistorySession === undefined
        ? findLiveEntryForSession(session)?.session
        : null;
      let liveSession = known && (
        canRestoreWorkspaceLiveSession(known)
        // An ended split member stays in its pane (it resumes on send).
        || splitRuntimeIdsRef.current.includes(known.runtime_id)
      ) ? known : null;
      let nativeHistoryLookupFailed = false;
      const nativeHistorySession = !liveSession && options?.nativeHistorySession === undefined
        ? await findNativeHistorySessionForSession(session, selectionIsCurrent).catch((error) => {
          nativeHistoryLookupFailed = true;
          console.error('Failed to resolve routed history state:', error);
          return null;
        })
        : options?.nativeHistorySession ?? null;
      if (!selectionIsCurrent()) {
        clearPendingRollback();
        rollbackPendingSelection();
        return;
      }
      if (preferLive && !liveSession && nativeHistorySession
        && canRestoreWorkspaceLiveSession(nativeHistorySession)) {
        liveSession = nativeHistorySession;
        upsertLiveSessionEntry(liveSession);
      }
      if (liveSession) {
        clearPendingRollback();
        selectedHistoryForceHistoryRef.current = false;
        setSelectedHistoryReadOnly(false);
        const runtimeId = liveSession.runtime_id;
        if (!liveViews.some((view) => view.session.runtime_id === runtimeId)) {
          primeInitialTranscriptReplay(runtimeId, () =>
            getNativeSessionEvents(runtimeId, null, INITIAL_EVENT_REPLAY_LIMIT, { preview: true }),
          );
        }
        updateHistoryRouteResolutionStatus('ready');
        updateIsLoadingMessages(false);
        setActiveLiveRuntimeId(runtimeId);
        setComposeDir(liveSession.project_dir);
        setSelectedWorkingDir(liveSession.project_dir);
        setWorkspaceMode('live');
        if (shouldRecordHistory) {
          navigationCoordinator?.recordNavigation(createSessionNavEntryFromNative(liveSession), navToken);
        }
        void markPetNotificationReadForSession(session, liveSession);
        // Cached runtimes paint immediately. Reuse the single authoritative
        // lookup on a downgrade instead of scanning every record a second time.
        if (known === liveSession && !splitRuntimeIdsRef.current.includes(runtimeId)) {
          void findNativeHistorySessionForSession(session, selectionIsCurrent).then((current) => {
            if (!selectionIsCurrent()) return;
            if (current?.runtime_id === runtimeId && canRestoreWorkspaceLiveSession(current)) return;
            return handleSelectRef.current(session, {
              nativeHistorySession: current,
              navigationToken: navToken,
              recordHistory: false,
            });
          }).catch((error) => console.error('Failed to verify selected live session:', error));
        }
        return;
      }

      selectedHistoryForceHistoryRef.current = Boolean(options?.forceHistory);
      void markPetNotificationReadForSession(session, known);
      const historyBrowserAgentSessionId = resolveHistoryBrowserAgentSessionId(
        session,
        nativeHistorySession,
      );
      if (historyBrowserAgentSessionId && nativeHistorySession) {
        upsertLiveSessionEntry(nativeHistorySession);
        setSelectedHistoryNativeRuntimeId(historyBrowserAgentSessionId);
      } else if (nativeHistorySession?.provider === 'agy' && nativeHistorySession.is_active
        && matchesBrowserPanelHistorySession(session, nativeHistorySession)) {
        setSelectedHistoryNativeRuntimeId(nativeHistorySession.runtime_id);
      }

      const recordHistoryNavEntry = () => {
        if (!shouldRecordHistory) return;
        navigationCoordinator?.recordNavigation(
          createSessionNavEntryFromHistory(session, {
            runtimeId: nativeHistorySession?.runtime_id ?? null,
            providerSessionId: nativeHistorySession?.provider_session_id ?? session.id,
            forceHistory: options?.forceHistory,
            archived: nextReadOnly && Boolean(session.archived || isHiddenByArchive(archivedAtBySessionKeyRef.current, session)),
          }),
          navToken,
        );
      };

      if (requiresRouteResolution && nativeHistoryLookupFailed) {
        updateHistoryRouteResolutionStatus('failed');
        setWorkspaceMode('history');
        toast.error(t('workspace.historyRouterResolveFailed'));
        await loadConversation(session, {
          resetBeforeLoad: true,
          showLoading: true,
        });
        if (selectionIsCurrent()) {
          clearPendingRollback();
          recordHistoryNavEntry();
        } else {
          clearPendingRollback();
          rollbackPendingSelection();
        }
        return;
      }

      const restored = session.source === 'claude'
        ? resolveHistoryRouteRestore(nativeHistorySession)
        : { kind: 'off' as const };
      updateHistoryRouteDraftState(
        explicitChoice
        ?? (restored.kind === 'restored' ? restored.draft : createComposerRouteDraft()),
      );

      if (
        explicitChoice === null
        && restored.kind === 'restored'
        && nativeHistorySession?.router?.defaultEnv
      ) {
        setHistoryEnv(nativeHistorySession.router.defaultEnv);
      }

      updateHistoryRouteResolutionStatus('ready');
      setWorkspaceMode('history');
      if (options?.prefetchedDetail) {
        setMessages(options.prefetchedDetail.messages);
        setSegments(options.prefetchedDetail.segments);
        loadedConversationVersionRef.current = toLoadedHistorySessionVersion(session);
        updateIsLoadingMessages(false);
        clearPendingRollback();
        recordHistoryNavEntry();
        if (nativeHistorySession) {
          // Backfill supplementary native events in the background so replay
          // commits UI and coordinator cursor atomically without a desync window.
          void loadConversation(session, {
            resetBeforeLoad: false,
            showLoading: false,
            nativeHistorySession,
            prefetchedProviderHistory: options.prefetchedDetail,
          });
        }
        return;
      }
      await loadConversation(session, {
        resetBeforeLoad: !cachedDetail,
        showLoading: !cachedDetail,
        nativeHistorySession,
      });
      if (selectionIsCurrent()) {
        clearPendingRollback();
        recordHistoryNavEntry();
      } else {
        clearPendingRollback();
        rollbackPendingSelection();
      }
    },
    [
      findLiveEntryForSession,
      findNativeHistorySessionForSession,
      liveViews,
      getNativeSessionEvents,
      loadConversation,
      markPetNotificationReadForSession,
      navigationCoordinator,
      replaceSessions,
      restoreSelection,
      setSelectedWorkingDir,
      t,
      upsertLiveSessionEntry,
      updateHistoryRouteDraftState,
      updateHistoryRouteResolutionStatus,
      updateIsLoadingMessages,
    ]
  );

  const selectNativeSessionSummary = useCallback((
    session: NativeSessionSummary,
    options?: { recordHistory?: boolean; navigationToken?: number },
  ) => {
    const shouldRecordHistory = options?.recordHistory !== false;
    const navToken = shouldRecordHistory
      ? (options?.navigationToken ?? navigationCoordinator?.beginNavigation())
      : options?.navigationToken;
    if (navToken !== undefined && navigationCoordinator && !navigationCoordinator.isCurrent(navToken)) {
      return;
    }

    const existingEntry = liveSessionsByRuntimeIdRef.current[session.runtime_id];
    upsertLiveSessionEntry(session, {
      initialPrompt: existingEntry?.initialPrompt ?? null,
      initialImages: existingEntry?.initialImages ?? null,
      initialAnnotations: existingEntry?.initialAnnotations ?? null,
      seedMessages: existingEntry?.seedMessages ?? [],
    });

    const liveItem = toLiveHistorySessionItem({
      session,
      initialPrompt: existingEntry?.initialPrompt ?? null,
      generatedTitle: existingEntry?.generatedTitle ?? null,
    });
    if (liveItem) {
      const nextKey = toSessionKey(liveItem);
      selectedKeyRef.current = nextKey;
      setSelectedKey(nextKey);
    }

    selectedHistoryForceHistoryRef.current = false;
    setSelectedHistoryReadOnly(false);
    setActiveLiveRuntimeId(session.runtime_id);
    setComposeDir(session.project_dir);
    setSelectedWorkingDir(session.project_dir);
    setWorkspaceMode('live');
    if (shouldRecordHistory) {
      navigationCoordinator?.recordNavigation(createSessionNavEntryFromNative(session), navToken);
    }
  }, [navigationCoordinator, setSelectedWorkingDir, upsertLiveSessionEntry]);

  // A session joins as a live pane when it has a native record: a restorable
  // runtime, or an ended one whose composer resumes it. Otherwise it joins as
  // a history pane (provider transcript), resumed by its first send.
  const resolveSplitPaneForSession = useCallback(async (
    session: HistorySessionItem,
  ): Promise<string | null> => {
    if (session.nativeOnlyReadOnly) return null;
    // In-memory first; then ONE native lookup (a full record scan) serves
    // both the restorable and the ended case.
    const existing = findLiveEntryForSession(session);
    if (existing) return existing.session.runtime_id;
    const record = await findNativeHistorySessionForSession(session).catch(() => null);
    if (record) {
      upsertLiveSessionEntry(record);
      void hydrateLiveEntryFromHistory(record);
      return record.runtime_id;
    }
    if (session.source !== 'claude' && session.source !== 'codex' && session.source !== 'agy') return null;
    const paneId = toSplitHistoryPaneId(toSessionKey(session));
    const nextHistoryMap = { ...splitHistorySessionsRef.current, [paneId]: session };
    splitHistorySessionsRef.current = nextHistoryMap;
    setSplitHistorySessions(nextHistoryMap);
    return paneId;
  }, [
    findLiveEntryForSession,
    findNativeHistorySessionForSession,
    hydrateLiveEntryFromHistory,
    upsertLiveSessionEntry,
  ]);

  const getNavEntryForSplitPane = useCallback((paneId: string): NavEntry | null => {
    const historySession = splitHistorySessionsRef.current[paneId];
    if (historySession) {
      return createSessionNavEntryFromHistory(historySession, {
        archived: Boolean(
          historySession.archived || isHiddenByArchive(archivedAtBySessionKeyRef.current, historySession),
        ),
      });
    }
    const liveEntry = liveSessionsByRuntimeIdRef.current[paneId];
    if (liveEntry) {
      return createSessionNavEntryFromNative(liveEntry.session);
    }
    return null;
  }, []);

  const focusSplitPane = useCallback((paneId: string) => {
    setActiveLiveRuntimeId(paneId);
    const historySession = splitHistorySessionsRef.current[paneId];
    if (historySession) {
      const key = toSessionKey(historySession);
      selectedKeyRef.current = key;
      setSelectedKey(key);
    }
  }, []);

  const focusSplitPaneWithHistory = useCallback((paneId: string) => {
    focusSplitPane(paneId);
    const entry = getNavEntryForSplitPane(paneId);
    if (entry) {
      navigationCoordinator?.recordNavigation(entry);
    }
  }, [focusSplitPane, getNavEntryForSplitPane, navigationCoordinator]);

  const handleToggleSplitSession = useCallback(async (session: HistorySessionItem) => {
    const navToken = navigationCoordinator?.beginNavigation();
    const paneId = await resolveSplitPaneForSession(session);
    if (navToken !== undefined && navigationCoordinator && !navigationCoordinator.isCurrent(navToken)) {
      return;
    }
    if (!paneId) {
      toast.info(t('workspace.historyContinueUnsupported'));
      return;
    }
    const seedId = workspaceMode === 'live' ? activeLiveRuntimeId : null;
    const result = toggleSplitPane(splitRuntimeIds, seedId, paneId);
    if (result.kind === 'full') {
      toast.info(t('workspace.splitFull', { count: MAX_SPLIT_PANES }));
      return;
    }
    // Nothing on screen to pair with: a lone history pane would never render
    // (split needs two), so just open the session the normal way.
    if (result.kind === 'added' && result.paneIds.length < 2 && isSplitHistoryPaneId(paneId)) {
      void handleSelect(session, { navigationToken: navToken });
      return;
    }
    setSplitRuntimeIds(result.paneIds);
    const nextActive = result.kind === 'added'
      ? paneId
      : focusAfterClosingPane(
        splitRuntimeIds.length > 0 ? splitRuntimeIds : result.paneIds,
        paneId,
        activeLiveRuntimeId,
      );
    if (nextActive) {
      focusSplitPane(nextActive);
      setWorkspaceMode('live');
      const nextEntry = getNavEntryForSplitPane(nextActive);
      if (nextEntry) {
        navigationCoordinator?.recordNavigation(nextEntry, navToken);
      }
    }
  }, [
    activeLiveRuntimeId,
    focusSplitPane,
    getNavEntryForSplitPane,
    handleSelect,
    navigationCoordinator,
    resolveSplitPaneForSession,
    splitRuntimeIds,
    t,
    workspaceMode,
  ]);

  const handleCloseSplitPane = useCallback((paneId: string) => {
    const nextActive = focusAfterClosingPane(splitRuntimeIds, paneId, activeLiveRuntimeId);
    if (nextActive && nextActive !== activeLiveRuntimeId) {
      focusSplitPaneWithHistory(nextActive);
    }
    setSplitRuntimeIds((current) => {
      const remaining = current.filter((id) => id !== paneId);
      return remaining.length >= 2 ? remaining : [];
    });
  }, [activeLiveRuntimeId, focusSplitPaneWithHistory, splitRuntimeIds]);

  // First send in a pane without a running runtime: resume the provider
  // session into a new runtime, then swap the pane over to it in place.
  const resumeIntoSplitPane = useCallback(async (
    paneId: string,
    target: {
      provider: NativeProvider;
      providerSessionId: string;
      envName: string;
      permMode: string;
      effort: string | null;
      model?: string | null;
      workingDir: string;
      codexIsolated: boolean;
      resumeRouterFromRuntimeId: string | null;
      seedMessages: ConversationMessageData[];
    },
    payload: ComposerSubmitPayload,
  ): Promise<ComposerSubmitResult> => {
    const { provider } = target;
    const attachments = payload.attachments ?? [];
    const prompt = buildComposerPromptText(payload.text, attachments);
    const images = extractComposerImagePayloads(attachments);
    if (!prompt && images.length === 0) return false;
    const previewPrompt = buildComposerPromptPreview(payload.displayText ?? payload.text, attachments);
    const dispatch = resolveComposerDispatch({
      provider,
      prompt,
      permissionMode: target.permMode,
      planModeEnabled: false,
    });
    const codexIsolated = provider === 'codex' ? target.codexIsolated : null;
    let createAttempted = false;
    let createAccepted = false;
    try {
      const launch = await startAfterCodexModelMigrationGate({
        provider,
        envName: target.envName,
        workingDir: target.workingDir,
        codexIsolated,
        preflight: preflightCodexModelMigration,
        confirm: requestCodexModelMigrationDecision,
        acknowledgedWarnings: acknowledgedCodexModelWarningsRef.current,
        start: async (codexMigrationProofToken) => {
          createAttempted = true;
          const summary = await createNativeSession({
            provider,
            envName: target.envName,
            permMode: dispatch.permMode,
            runtimePermMode: dispatch.runtimePermMode,
            workingDir: target.workingDir,
            initialPrompt: dispatch.prompt,
            initialDisplayPrompt: previewPrompt,
            initialImages: images.length > 0 ? images : undefined,
            initialAnnotations: payload.annotations,
            providerSessionId: target.providerSessionId,
            codexIsolated,
            model: provider === 'agy' || provider === 'codex' ? (target.model ?? null) : null,
            effort: (() => {
              if (provider === 'codex') {
                const supported = resolveCodexEffortLevels(target.model ?? null, codexModels) as EffortLevel[];
                return clampEffortToSupportedLevels(target.effort, supported);
              }
              if (provider !== 'agy') {
                return normalizeEffortForProvider(target.effort, provider);
              }
              const supported = resolveAgyEffortLevels(target.model ?? null, agyModels) as EffortLevel[];
              return supported.length > 0
                ? clampEffortToSupportedLevels(target.effort, supported)
                : null;
            })(),
            seedBoundaryMessageCount: countProviderSeedBoundaryMessages(target.seedMessages),
            routerLaunchDraft: null,
            resumeRouterFromRuntimeId: target.resumeRouterFromRuntimeId,
            codexMigrationProofToken,
          });
          createAccepted = true;
          return summary;
        },
      });
      if (!launch.started) {
        if (launch.reason === 'preflight_changed') {
          toast.error(t('workspace.codexModelMigrationChanged'));
        }
        return false;
      }
      const summary = launch.value;
      upsertLiveSessionEntry(summary, {
        initialPrompt: previewPrompt,
        initialImages: images.length > 0 ? images : null,
        initialAnnotations: payload.annotations ?? null,
        seedMessages: target.seedMessages,
      });
      setSplitRuntimeIds((current) => current.map((id) => (id === paneId ? summary.runtime_id : id)));
      setActiveLiveRuntimeId((current) => (current === paneId ? summary.runtime_id : current));
      scheduleWorkspaceRefresh(1200);
      return true;
    } catch (error) {
      console.error('Failed to resume split pane session:', error);
      if (createAccepted) return true;
      const failure = nativeCreateFailure(error);
      if (provider === 'claude' && isClaudeRuntimeRequiredError(error)) {
        setClaudeRuntimeRequired(true);
      } else if (provider === 'agy' && isAgyAuthRequiredError(error)) {
        setAgyAuthRequired(true);
      } else {
        toast.error(failure.detail || t('workspace.nativeCreateFailed'));
      }
      return createAttempted ? failure.result : false;
    }
  }, [
    agyModels,
    codexModels,
    buildComposerPromptPreview,
    buildComposerPromptText,
    createNativeSession,
    extractComposerImagePayloads,
    preflightCodexModelMigration,
    requestCodexModelMigrationDecision,
    scheduleWorkspaceRefresh,
    t,
    upsertLiveSessionEntry,
  ]);

  // Ended native pane: keep its own env/permissions/effort/routing.
  const handleResumeSplitPane = useCallback(async (
    runtimeId: string,
    payload: ComposerSubmitPayload,
  ): Promise<ComposerSubmitResult> => {
    const ended = liveSessionsByRuntimeIdRef.current[runtimeId]?.session;
    if (!ended?.provider_session_id) {
      toast.error(t('workspace.nativeCreateFailed'));
      return false;
    }
    if (isLiveSessionArchived(archivedAtBySessionKeyRef.current, ended)) {
      return false;
    }
    const seedMessages = await fetchConversationDetail({
      id: ended.provider_session_id,
      source: ended.provider,
      codexIsolated: ended.codex_isolated ?? false,
    }).then(
      (detail) => detail.messages,
      () => liveSessionsByRuntimeIdRef.current[runtimeId]?.seedMessages ?? [],
    );
    return resumeIntoSplitPane(runtimeId, {
      provider: ended.provider,
      providerSessionId: ended.provider_session_id,
      envName: ended.env_name,
      permMode: ended.perm_mode,
      effort: ended.effort ?? null,
      model: ended.model ?? null,
      workingDir: ended.project_dir,
      codexIsolated: ended.codex_isolated ?? false,
      resumeRouterFromRuntimeId: ended.provider === 'claude'
        && resolveHistoryRouteRestore(ended).kind === 'restored'
        ? ended.runtime_id
        : null,
      seedMessages,
    }, payload);
  }, [resumeIntoSplitPane, t]);

  // History pane: the pane's own env/permission/effort controls.
  const handleResumeHistoryPane = useCallback(async (
    paneId: string,
    payload: ComposerSubmitPayload,
    controls: SplitHistoryResumeControls,
    seedMessages: ConversationMessageData[],
  ): Promise<ComposerSubmitResult> => {
    const session = splitHistorySessionsRef.current[paneId];
    if (session?.nativeOnlyReadOnly) return false;
    if (
      session
      && (session.archived || isHiddenByArchive(archivedAtBySessionKeyRef.current, session))
    ) {
      return false;
    }
    if (!session || (session.source !== 'claude' && session.source !== 'codex' && session.source !== 'agy')) return false;
    return resumeIntoSplitPane(paneId, {
      provider: session.source,
      providerSessionId: session.id,
      envName: controls.envName,
      permMode: controls.permMode,
      effort: controls.effort,
      model: controls.model ?? null,
      workingDir: session.project,
      codexIsolated: session.codexIsolated ?? false,
      resumeRouterFromRuntimeId: null,
      seedMessages,
    }, payload);
  }, [resumeIntoSplitPane]);

  const handleResumeSplitPaneRef = useRef(handleResumeSplitPane);
  handleResumeSplitPaneRef.current = handleResumeSplitPane;
  const handleResumeHistoryPaneRef = useRef(handleResumeHistoryPane);
  handleResumeHistoryPaneRef.current = handleResumeHistoryPane;
  // Stable per-pane callbacks so memoized pane views do not re-render.
  const resumeSplitPaneHandlers = useMemo(() => Object.fromEntries(
    splitRuntimeIds.map((id) => [
      id,
      (payload: ComposerSubmitPayload) => handleResumeSplitPaneRef.current(id, payload),
    ]),
  ), [splitRuntimeIds]);
  // History panes start from the same controls the single history view
  // would: saved per-session preferences, then the session's env.
  const splitHistoryPaneControls = useMemo(() => Object.fromEntries(
    Object.entries(splitHistorySessions).map(([paneId, session]) => [
      paneId,
      resolveHistorySessionControls({
        session,
        preferences: historySessionPreferences,
        currentEnv,
        defaultPermMode: permissionMode,
      }),
    ]),
  ), [currentEnv, historySessionPreferences, permissionMode, splitHistorySessions]);
  const resumeHistoryPaneHandlers = useMemo(() => Object.fromEntries(
    splitRuntimeIds.map((id) => [
      id,
      (
        payload: ComposerSubmitPayload,
        controls: SplitHistoryResumeControls,
        seedMessages: ConversationMessageData[],
      ) => handleResumeHistoryPaneRef.current(id, payload, controls, seedMessages),
    ]),
  ), [splitRuntimeIds]);

  const openCcemSessionLink = useCallback(async (link: string, providedNavToken?: number) => {
    const navToken = providedNavToken ?? navigationCoordinator?.beginNavigation();
    const isLinkCurrent = () =>
      navToken === undefined || !navigationCoordinator || navigationCoordinator.isCurrent(navToken);
    if (!isLinkCurrent()) {
      return;
    }

    const parsed = parseCcemSessionLink(link);
    if (!parsed) {
      toast.error(t('workspace.sessionLinkInvalid'));
      return;
    }

    const targetRuntimeId = parsed.runtimeId || (parsed.idKind === 'runtime' ? parsed.id : null);
    const targetProviderSessionId = parsed.providerSessionId || (parsed.idKind === 'provider' ? parsed.id : null);
    const preferLiveSession = shouldPreferLiveSessionForCcemLink(parsed);
    let matchingNativeSession: NativeSessionSummary | null = null;
    let authoritativeNativeSessions: NativeSessionSummary[] = [];
    let expectedCodexIsolated: boolean | null = null;
    let cachedProviderSessionId: string | null = null;

    if (targetRuntimeId) {
      const cachedLive = liveSessionsByRuntimeIdRef.current[targetRuntimeId]?.session;
      const cachedIdentity = navigationCoordinator?.getIdentityCache().getByRuntimeId(targetRuntimeId);
      cachedProviderSessionId = cachedLive?.provider_session_id?.trim()
        || cachedIdentity?.providerSessionId?.trim()
        || null;
      if (cachedLive && parsed.source === 'codex') {
        expectedCodexIsolated = Boolean(cachedLive.codex_isolated);
      } else if (parsed.source === 'codex' && cachedIdentity && cachedIdentity.source === 'codex') {
        expectedCodexIsolated = cachedIdentity.codexIsolated;
      }
    }

    if (targetRuntimeId || targetProviderSessionId) {
      // Always consult authoritative `listNativeSessions()` rather than short-circuiting
      // on potentially stale in-memory live summaries (D4-A: background-ended runtimes
      // must downgrade to history even for focus=live / Cron links).
      const nativeSessions = await fetchAuthoritativeNativeSessions(isLinkCurrent)
        .then((list) => {
          authoritativeNativeSessions = list;
          return list;
        })
        .catch((error) => {
          console.error('Failed to list native sessions for ccem link:', error);
          return [] as NativeSessionSummary[];
        });
      if (!isLinkCurrent()) {
        return;
      }
      // When a link explicitly names a runtimeId, prioritize exact runtimeId match
      // over providerSessionId fallback so dual Codex shared/isolated runtimes with
      // the same provider_session_id never cross-match.
      const exactRuntimeMatch = targetRuntimeId
        ? nativeSessions.find((session) => (
          session.provider === parsed.source
          && session.runtime_id === targetRuntimeId
          && (
            !parsed.cwd
            || normalizeHistoryRouteProject(session.project_dir)
              === normalizeHistoryRouteProject(parsed.cwd)
          )
        )) ?? null
        : null;
      if (exactRuntimeMatch && parsed.source === 'codex') {
        expectedCodexIsolated = Boolean(exactRuntimeMatch.codex_isolated);
      }

      // Whenever `expectedCodexIsolated` is known (e.g. from exact runtime match
      // or identity cache for a vanished runtime), strictly constrain fallback
      // native candidates so an isolated runtime link never falls back to a
      // shared live runtime (or vice versa).
      matchingNativeSession = exactRuntimeMatch
        ?? sortNativeSessionsByUpdatedAt(
          nativeSessions.filter((session) => (
            nativeSessionMatchesCcemSessionLink(parsed, session)
            && (
              parsed.source !== 'codex'
              || expectedCodexIsolated === null
              || Boolean(session.codex_isolated) === expectedCodexIsolated
            )
          )),
        )[0]
        ?? null;

      const matchingNativeArchived = matchingNativeSession
        ? isHiddenByArchive(archivedAtBySessionKeyRef.current, {
          source: matchingNativeSession.provider,
          id: matchingNativeSession.provider_session_id?.trim() || matchingNativeSession.runtime_id,
          timestamp: Date.parse(matchingNativeSession.updated_at) || 0,
        })
        : false;
      if (
        preferLiveSession
        && matchingNativeSession
        && canRestoreWorkspaceLiveSession(matchingNativeSession)
        && !matchingNativeArchived
      ) {
        onRevealWorkspace?.();
        selectNativeSessionSummary(matchingNativeSession, { navigationToken: navToken });
        return;
      }
    }

    const resolvedProviderId = targetProviderSessionId
      || matchingNativeSession?.provider_session_id?.trim()
      || cachedProviderSessionId
      || null;

    const matchesParsedSession = (session: HistorySessionItem) => {
      if (session.source !== parsed.source) {
        return false;
      }
      if (
        parsed.source === 'codex'
        && expectedCodexIsolated !== null
        && Boolean(session.codexIsolated) !== expectedCodexIsolated
      ) {
        return false;
      }
      if (
        parsed.cwd
        && normalizeHistoryRouteProject(session.project)
          !== normalizeHistoryRouteProject(parsed.cwd)
      ) {
        return false;
      }
      if (session.id === parsed.id) {
        return true;
      }
      if (resolvedProviderId && session.id === resolvedProviderId) {
        return true;
      }
      if (targetRuntimeId && session.id === targetRuntimeId) {
        return true;
      }
      return false;
    };

    const pickHistoryMatch = (candidates: HistorySessionItem[] | null | undefined): HistorySessionItem | undefined => {
      if (!candidates || candidates.length === 0) return undefined;
      const matches = candidates.filter(matchesParsedSession);
      if (matches.length <= 1) return matches[0];
      if (parsed.source === 'codex' && matchingNativeSession) {
        const preferred = matches.find(
          (candidate) => Boolean(candidate.codexIsolated) === Boolean(matchingNativeSession?.codex_isolated),
        );
        if (preferred) return preferred;
      }
      return matches[0];
    };

    const openResolvedHistorySession = async (
      session: HistorySessionItem,
      isArchived = false,
    ) => {
      const targetSession: HistorySessionItem = isArchived ? { ...session, archived: true } : session;
      const pairedNativeHistory = (
        matchingNativeSession
        && (
          targetSession.source !== 'codex'
          || Boolean(matchingNativeSession.codex_isolated) === Boolean(targetSession.codexIsolated)
        )
      )
        ? matchingNativeSession
        : sortNativeSessionsByUpdatedAt(
          authoritativeNativeSessions.filter((candidate) =>
            nativeSessionMatchesHistorySession(candidate, targetSession),
          ),
        )[0] ?? null;
      onRevealWorkspace?.();
      await handleSelect(targetSession, {
        forceHistory: !preferLiveSession || isArchived,
        skipLiveCheck: true,
        retainSession: true,
        nativeHistorySession: pairedNativeHistory,
        navigationToken: navToken,
        readOnly: isArchived,
      });
    };

    // The sidebar also includes synthetic rows for running sessions. Prefer
    // persisted history before using runtime recency to disambiguate Codex.
    const matchingSession = pickHistoryMatch(sessionsRef.current) ?? pickHistoryMatch(sidebarSessions);
    if (matchingSession) {
      const isArchived = Boolean(
        matchingSession.archived || isHiddenByArchive(archivedAtBySessionKeyRef.current, matchingSession),
      );
      await openResolvedHistorySession(matchingSession, isArchived);
      return;
    }

    const refreshedSessions = await refreshWorkspaceData({
      force: true,
      silent: true,
      includeSelectedConversation: false,
    });
    if (!isLinkCurrent()) {
      return;
    }
    const refreshedMatchingSession = pickHistoryMatch(refreshedSessions);
    if (refreshedMatchingSession) {
      const isArchived = Boolean(
        refreshedMatchingSession.archived
        || isHiddenByArchive(archivedAtBySessionKeyRef.current, refreshedMatchingSession),
      );
      await openResolvedHistorySession(
        refreshedMatchingSession,
        isArchived,
      );
      return;
    }

    // Beyond the 240-session overview limit or archived: query unlimited
    // workspace snapshot (limit=0, isolated from History cache) + archive list.
    const [fullSnapshot, archivedList] = await Promise.all([
      fetchWorkspaceOverviewSnapshot(0, true).catch(() => null),
      getArchivedSessions().catch(() => null),
    ]);
    if (!isLinkCurrent()) {
      return;
    }
    const fullMatch = pickHistoryMatch(fullSnapshot?.sessions);
    if (fullMatch) {
      const isArchived = Boolean(
        fullMatch.archived || isHiddenByArchive(archivedAtBySessionKeyRef.current, fullMatch),
      );
      await openResolvedHistorySession(fullMatch, isArchived);
      return;
    }
    const archivedMatch = pickHistoryMatch(archivedList);
    if (archivedMatch) {
      await openResolvedHistorySession(archivedMatch, true);
      return;
    }

    toast.error(t('workspace.sessionLinkNotFound'));
  }, [
    fetchAuthoritativeNativeSessions,
    handleSelect,
    navigationCoordinator,
    onRevealWorkspace,
    refreshWorkspaceData,
    selectNativeSessionSummary,
    sidebarSessions,
    t,
  ]);

  const openSessionByRuntimeId = useCallback(async (target: WorkspaceSessionLinkRequest, token?: number) => {
    const targetRuntimeId = target.runtimeId.trim();
    if (!targetRuntimeId) {
      toast.error(t('workspace.sessionLinkInvalid'));
      return;
    }
    const navToken = token ?? navigationCoordinator?.beginNavigation();
    const current = () => navToken === undefined || !navigationCoordinator || navigationCoordinator.isCurrent(navToken);
    if (!current()) return;
    const revealDestination = () => {
      // A historical receipt may have more detail than the legacy one-line
      // event in a live runtime. Back should reopen the view it came from.
      if (token === undefined && workspaceModeRef.current === 'history' && navigationCoordinator) {
        const { entries, index } = navigationCoordinator.getState();
        const entry = entries[index];
        if (entry?.kind === 'workspace' && entry.target.mode === 'session'
          && entry.target.sessionKey === selectedKeyRef.current && !entry.target.forceHistory) {
          navigationCoordinator.replaceCurrent({
            kind: 'workspace', target: { ...entry.target, forceHistory: true },
          }, navToken);
        }
      }
      onRevealWorkspace?.();
    };
    // A worker may have ended since the card was rendered. Use the same
    // authoritative snapshot and cancellation fence as ccem:// navigation.
    const nativeSessions = await fetchAuthoritativeNativeSessions(current).catch(() => []);
    if (!current()) return;
    const matchingNativeSession = nativeSessions.find((session) =>
      session.runtime_id === targetRuntimeId && (!target.provider || session.provider === target.provider),
    ) ?? null;
    if (matchingNativeSession && canRestoreWorkspaceLiveSession(matchingNativeSession)
      && !isHiddenByArchive(archivedAtBySessionKeyRef.current, {
        source: matchingNativeSession.provider,
        id: matchingNativeSession.provider_session_id?.trim() || targetRuntimeId,
        timestamp: Date.parse(matchingNativeSession.updated_at) || 0,
      })) {
      revealDestination();
      selectNativeSessionSummary(matchingNativeSession, { navigationToken: navToken });
      return;
    }

    const resolvedSource = target.provider
      ?? (matchingNativeSession?.provider === 'claude'
        || matchingNativeSession?.provider === 'codex'
        || matchingNativeSession?.provider === 'agy'
        ? matchingNativeSession.provider
        : null);
    const targetProviderSessionId = matchingNativeSession?.provider_session_id?.trim() || null;
    const resolvedCodexIsolated = resolvedSource === 'codex' && matchingNativeSession
      ? Boolean(matchingNativeSession.codex_isolated)
      : null;
    const resolvedProjectDir = matchingNativeSession?.project_dir?.trim()
      || target.projectDir?.trim()
      || null;

    // A providerless runtime must never select a similarly named provider
    // session or offer continuation using its runtime ID.
    const fallbackMatch = matchingNativeSession && !targetProviderSessionId
      ? null
      : await resolveFallbackHistorySession(
          {
            runtimeId: targetRuntimeId,
            providerSessionId: targetProviderSessionId,
            source: resolvedSource,
            codexIsolated: resolvedCodexIsolated,
            projectDir: resolvedProjectDir,
          },
          {
            sidebarSessions,
            refreshSidebarSessions: () =>
              refreshWorkspaceData({
                force: true,
                silent: true,
                includeSelectedConversation: false,
              }),
            loadArchivedSessions: () => getArchivedSessions(),
            loadUncappedHistorySessions: () => fetchUncappedWorkspaceHistorySessionsIsolated(),
          },
        );

    if (!current()) return;
    const session = fallbackMatch?.session ?? (matchingNativeSession && resolvedSource
      ? buildNativeFallbackHistorySession(matchingNativeSession, resolvedSource, getProjectName(matchingNativeSession.project_dir))
      : null);
    if (!session) {
      toast.error(t('workspace.sessionLinkNotFound'));
      return;
    }
    revealDestination();
    await handleSelect(session, {
      forceHistory: true,
      skipLiveCheck: true,
      retainSession: true,
      nativeHistorySession: matchingNativeSession,
      navigationToken: navToken,
      readOnly: Boolean(session.nativeOnlyReadOnly || session.archived || isHiddenByArchive(archivedAtBySessionKeyRef.current, session)),
    });
  }, [
    fetchAuthoritativeNativeSessions,
    handleSelect,
    navigationCoordinator,
    onRevealWorkspace,
    refreshWorkspaceData,
    selectNativeSessionSummary,
    sidebarSessions,
    t,
  ]);

  const sessionLinkTarget = useMemo(
    () => ({ openSession: openSessionByRuntimeId }),
    [openSessionByRuntimeId],
  );

  useEffect(() => {
    if (!runtimeSessionRequest) return;
    onRuntimeSessionHandled?.();
    void openSessionByRuntimeId(runtimeSessionRequest, runtimeSessionRequest.navToken);
  }, [onRuntimeSessionHandled, openSessionByRuntimeId, runtimeSessionRequest]);

  useEffect(() => {
    if (!sessionLinkRequest) {
      return;
    }

    void openCcemSessionLink(sessionLinkRequest.link, sessionLinkRequest.navToken)
      .finally(() => {
        onSessionLinkHandled?.();
      });
  }, [
    onSessionLinkHandled,
    openCcemSessionLink,
    sessionLinkRequest,
  ]);

  useEffect(() => {
    if (!petOpenRequest) {
      return;
    }

    const petNavToken = petOpenRequest.navToken;
    const isPetRequestCurrent = () =>
      petNavToken === undefined || !navigationCoordinator || navigationCoordinator.isCurrent(petNavToken);

    const openFromRequest = async () => {
      if (!isPetRequestCurrent()) {
        onPetOpenHandled?.();
        return;
      }

      // Capture any known identity hints (e.g. Codex isolation) BEFORE reconciling
      // away vanished runtimes so history fallback stays strictly mode-locked.
      const cachedRuntimeHint = liveSessionsByRuntimeIdRef.current[petOpenRequest.runtimeId]?.session ?? null;
      const cachedIdentityHint = navigationCoordinator?.getIdentityCache().getByRuntimeId(petOpenRequest.runtimeId) ?? null;

      // Always consult authoritative `listNativeSessions()` rather than trusting
      // potentially stale in-memory live summaries (D4-A).
      const nativeSessions = await fetchAuthoritativeNativeSessions(isPetRequestCurrent)
        .catch(() => [] as NativeSessionSummary[]);
      if (!isPetRequestCurrent()) {
        onPetOpenHandled?.();
        return;
      }
      const matchedNative = nativeSessions.find((s) => s.runtime_id === petOpenRequest.runtimeId) ?? null;
      const matchedNativeArchived = matchedNative
        ? isHiddenByArchive(archivedAtBySessionKeyRef.current, {
          source: matchedNative.provider,
          id: matchedNative.provider_session_id?.trim() || matchedNative.runtime_id,
          timestamp: Date.parse(matchedNative.updated_at) || 0,
        })
        : false;
      if (matchedNative && canRestoreWorkspaceLiveSession(matchedNative) && !matchedNativeArchived) {
        onRevealWorkspace?.();
        selectNativeSessionSummary(matchedNative, { navigationToken: petNavToken });
        onPetOpenHandled?.();
        return;
      }

      const expectedProvider = petOpenRequest.provider?.trim().toLowerCase()
        || matchedNative?.provider
        || cachedRuntimeHint?.provider
        || cachedIdentityHint?.source
        || null;
      const expectedCodexIsolated = expectedProvider === 'codex'
        ? (
          matchedNative
            ? Boolean(matchedNative.codex_isolated)
            : cachedRuntimeHint && cachedRuntimeHint.provider === 'codex'
              ? Boolean(cachedRuntimeHint.codex_isolated)
              : cachedIdentityHint && cachedIdentityHint.source === 'codex'
                ? cachedIdentityHint.codexIsolated
                : null
        )
        : null;
      const resolvedProviderSessionId = petOpenRequest.providerSessionId
        || matchedNative?.provider_session_id
        || cachedRuntimeHint?.provider_session_id
        || cachedIdentityHint?.providerSessionId
        || null;

      const matchesPetSession = (session: HistorySessionItem) => {
        if (expectedProvider && session.source !== expectedProvider) {
          return false;
        }
        if (
          expectedCodexIsolated !== null
          && Boolean(session.codexIsolated) !== expectedCodexIsolated
        ) {
          return false;
        }
        if (session.id === petOpenRequest.runtimeId) {
          return true;
        }
        if (resolvedProviderSessionId && session.id === resolvedProviderSessionId) {
          return true;
        }
        return false;
      };

      const matchingSession = sidebarSessions.find(matchesPetSession);

      if (matchingSession) {
        const isArchived = Boolean(
          matchingSession.archived || isHiddenByArchive(archivedAtBySessionKeyRef.current, matchingSession),
        );
        onRevealWorkspace?.();
        await handleSelect(matchingSession, {
          forceHistory: isArchived,
          skipLiveCheck: true,
          nativeHistorySession: matchedNative,
          navigationToken: petNavToken,
          readOnly: isArchived,
        });
        onPetOpenHandled?.();
        return;
      }

      const refreshedSessions = await refreshWorkspaceData({
        force: true,
        silent: true,
        includeSelectedConversation: false,
      });
      if (!isPetRequestCurrent()) {
        onPetOpenHandled?.();
        return;
      }
      const refreshedMatchingSession = refreshedSessions?.find(matchesPetSession);
      if (refreshedMatchingSession) {
        onRevealWorkspace?.();
        await handleSelect(refreshedMatchingSession);
        onPetOpenHandled?.();
        return;
      }

      // Beyond the 240-session overview limit or archived: query unlimited
      // workspace snapshot (limit=0, isolated from History cache) + archive list.
      const [fullSnapshot, archivedList] = await Promise.all([
        fetchWorkspaceOverviewSnapshot(0, true).catch(() => null),
        getArchivedSessions().catch(() => null),
      ]);
      if (!isPetRequestCurrent()) {
        onPetOpenHandled?.();
        return;
      }
      const openPetOverflowSession = async (session: HistorySessionItem, isArchived: boolean) => {
        const targetSession: HistorySessionItem = isArchived ? { ...session, archived: true } : session;
        onRevealWorkspace?.();
        await handleSelect(targetSession, {
          forceHistory: isArchived,
          skipLiveCheck: true,
          retainSession: true,
          nativeHistorySession: matchedNative,
          navigationToken: petNavToken,
          readOnly: isArchived,
        });
      };
      const fullMatch = fullSnapshot?.sessions.find(matchesPetSession);
      if (fullMatch) {
        const isArchived = Boolean(
          fullMatch.archived || isHiddenByArchive(archivedAtBySessionKeyRef.current, fullMatch),
        );
        await openPetOverflowSession(fullMatch, isArchived);
        onPetOpenHandled?.();
        return;
      }
      const archivedMatch = archivedList?.find(matchesPetSession);
      if (archivedMatch) {
        await openPetOverflowSession(archivedMatch, true);
      }
      onPetOpenHandled?.();
    };

    void openFromRequest();
  }, [
    fetchAuthoritativeNativeSessions,
    handleSelect,
    navigationCoordinator,
    onPetOpenHandled,
    onRevealWorkspace,
    petOpenRequest,
    refreshWorkspaceData,
    selectNativeSessionSummary,
    sidebarSessions,
  ]);

  const openComposer = useCallback((client: NativeProvider, dir?: string | null) => {
    setComposeProvider(client);
    setLaunchClient(client);
    setWorkspaceMode('compose');
    setSelectedKey(null);
    selectedKeyRef.current = null;
    setActiveLiveRuntimeId(null);
    setSelectedHistoryReadOnly(false);
    selectedHistoryForceHistoryRef.current = false;
    // A fresh Composer always starts with Dynamic Routing opted out.
    updateComposeRouteDraftState(createComposerRouteDraft());
    const targetDir = dir ?? effectiveComposeDirRef.current;
    if (dir) {
      setComposeDir(dir);
      setSelectedWorkingDir(dir);
    }
    navigationCoordinator?.recordNavigation(createComposeNavEntry(targetDir));
  }, [navigationCoordinator, setLaunchClient, setSelectedWorkingDir, updateComposeRouteDraftState]);

  const handleNewSession = useCallback(async (client: LaunchClient = 'claude') => {
    if (client === 'opencode') {
      try {
        let targetDir = effectiveComposeDir;
        if (!targetDir) {
          targetDir = await openDirectoryPicker();
        }
        await launchOpenCodeWeb(targetDir ?? null, currentEnv || null);
      } catch (error) {
        console.error('Failed to launch OpenCode Web UI:', error);
        toast.error(t('workspace.openCodeLaunchFailed'));
      }
      return;
    }

    openComposer(client, effectiveComposeDir);
  }, [
    currentEnv,
    effectiveComposeDir,
    launchOpenCodeWeb,
    openComposer,
    openDirectoryPicker,
    t,
  ]);

  const applyComposeDir = useCallback((dir: string, expectedToken?: number) => {
    if (
      expectedToken !== undefined
      && navigationCoordinator
      && !navigationCoordinator.isCurrent(expectedToken)
    ) {
      return;
    }
    setComposeDir(dir);
    setSelectedWorkingDir(dir);
    if (isActiveRef.current && workspaceModeRef.current === 'compose') {
      const currentState = navigationCoordinator?.getState();
      const currentEntry = currentState ? currentState.entries[currentState.index] : null;
      if (
        !navigationCoordinator
        || (currentEntry?.kind === 'workspace' && currentEntry.target.mode === 'compose')
      ) {
        navigationCoordinator?.replaceCurrent(createComposeNavEntry(dir), expectedToken);
      }
    }
    void recordRecentProject(dir);
  }, [navigationCoordinator, recordRecentProject, setSelectedWorkingDir]);

  const handlePickComposeDir = useCallback(async () => {
    const pickToken = navigationCoordinator?.currentGeneration();
    try {
      const dir = await openDirectoryPicker();
      if (dir) {
        applyComposeDir(dir, pickToken);
      }
    } catch (error) {
      console.error('Failed to open directory dialog:', error);
    }
  }, [applyComposeDir, navigationCoordinator, openDirectoryPicker]);

  const showWorkspaceTerminalLaunchError = useCallback((error: unknown) => {
    if (!isInteractiveSessionTerminalOpenError(error)) {
      toast.error(t('workspace.nativeHandoffFailed'));
      return;
    }

    toast.error(
      t('workspace.terminalSessionCreatedOpenFailed').replace(
        '{error}',
        formatInteractiveSessionLaunchError(error.terminalError),
      ),
      {
        action: {
          label: t('common.retry'),
          onClick: () => {
            void openInteractiveSessionInTerminal(
              error.sessionId,
              undefined,
              { notifyOnError: false },
            )
              .then(() => toast.success(t('workspace.nativeHandoffDone')))
              .catch(() => {
                toast.error(t('workspace.nativeHandoffFailed'));
              });
          },
        },
      },
    );
  }, [openInteractiveSessionInTerminal, t]);

  const handleLaunchComposeTerminal = useCallback(async () => {
    if (isLaunchingComposeTerminal) {
      return;
    }

    setIsLaunchingComposeTerminal(true);
    try {
      const result = await launchWorkspaceTerminalSession({
        prompt: composePromptRef.current,
        provider: composeProvider,
        currentEnv,
        workingDir: effectiveComposeDir,
        pickWorkingDir: openDirectoryPicker,
        launchTerminal: launchClaudeCode,
        onWorkingDirResolved: (targetDir) => {
          setComposeDir(targetDir);
          setSelectedWorkingDir(targetDir);
        },
        scheduleRefresh: scheduleWorkspaceRefresh,
      });
      if (!result.launched) {
        return;
      }

      toast.success(t('workspace.nativeHandoffDone'));
    } catch (error) {
      console.error('Failed to launch workspace terminal session:', error);
      showWorkspaceTerminalLaunchError(error);
    } finally {
      setIsLaunchingComposeTerminal(false);
    }
  }, [
    composeProvider,
    currentEnv,
    effectiveComposeDir,
    isLaunchingComposeTerminal,
    launchClaudeCode,
    openDirectoryPicker,
    scheduleWorkspaceRefresh,
    setSelectedWorkingDir,
    showWorkspaceTerminalLaunchError,
    t,
  ]);

  const saveSelectedHistoryPreference = useCallback((patch: WorkspaceHistorySessionPreference) => {
    const key = selectedKeyRef.current;
    if (!key) {
      return;
    }

    setHistorySessionPreferences((previous) =>
      updateHistorySessionPreference(previous, key, patch),
    );
  }, []);

  const handleHistoryEnvChange = useCallback((envName: string) => {
    setHistoryEnv(envName);
    saveSelectedHistoryPreference({ envName });
  }, [saveSelectedHistoryPreference]);

  const handleHistoryPermModeChange = useCallback((mode: PermissionModeName) => {
    setHistoryPermMode(mode);
    saveSelectedHistoryPreference({ permMode: mode });
  }, [saveSelectedHistoryPreference]);

  const handleComposeAgyModelChange = useCallback((nextModel: string) => {
    const trimmed = nextModel.trim();
    if (!trimmed) return;
    setComposeAgyModel(trimmed);
    try {
      localStorage.setItem('ccem:workspace:agyModel', trimmed);
    } catch {
      // Best-effort preference persistence.
    }
    const supported = resolveAgyEffortLevels(trimmed, agyModels) as EffortLevel[];
    if (supported.length > 0) {
      setComposeEffort((previous) => clampEffortToSupportedLevels(previous, supported));
    }
  }, [agyModels]);

  const handleComposeCodexModelChange = useCallback((nextModel: string) => {
    // Empty = back to Codex's own default model.
    const picked = nextModel.trim() || null;
    setComposeCodexModel(picked);
    try {
      if (picked) localStorage.setItem('ccem:workspace:codexModel', picked);
      else localStorage.removeItem('ccem:workspace:codexModel');
    } catch {
      // Best-effort preference persistence.
    }
    const supported = resolveCodexEffortLevels(picked, codexModels) as EffortLevel[];
    setComposeEffort((previous) => clampEffortToSupportedLevels(previous, supported));
  }, [codexModels]);

  const handleHistoryEffortChange = useCallback((effort: EffortLevel) => {
    let nextEffort: EffortLevel;
    if (selectedSession?.source === 'agy') {
      const targetModel = historyModel ?? effectiveComposeAgyModel;
      const supported = resolveAgyEffortLevels(targetModel, agyModels) as EffortLevel[];
      nextEffort = supported.length > 0
        ? clampEffortToSupportedLevels(effort, supported)
        : normalizeEffortForProvider(effort, 'agy');
    } else if (selectedSession?.source === 'codex') {
      const supported = resolveCodexEffortLevels(historyModel, codexModels) as EffortLevel[];
      nextEffort = clampEffortToSupportedLevels(effort, supported);
    } else {
      nextEffort = normalizeEffortForProvider(effort, selectedSession?.source);
    }
    setHistoryEffort(nextEffort);
    saveSelectedHistoryPreference({ effort: nextEffort });
  }, [agyModels, codexModels, effectiveComposeAgyModel, historyModel, saveSelectedHistoryPreference, selectedSession?.source]);

  const handleHistoryModelChange = useCallback((nextModel: string) => {
    const trimmed = nextModel.trim();
    if (selectedSession?.source === 'codex') {
      // Empty = back to Codex's own default model.
      const picked = trimmed || null;
      const clamped = clampEffortToSupportedLevels(
        historyEffort,
        resolveCodexEffortLevels(picked, codexModels) as EffortLevel[],
      );
      setHistoryModel(picked);
      setHistoryEffort(clamped);
      saveSelectedHistoryPreference({ model: picked ?? undefined, effort: clamped });
      return;
    }
    if (!trimmed) return;
    setHistoryModel(trimmed);
    const supported = resolveAgyEffortLevels(trimmed, agyModels) as EffortLevel[];
    if (supported.length > 0) {
      const clamped = clampEffortToSupportedLevels(historyEffort, supported);
      setHistoryEffort(clamped);
      saveSelectedHistoryPreference({ model: trimmed, effort: clamped });
    } else {
      saveSelectedHistoryPreference({ model: trimmed });
    }
  }, [agyModels, codexModels, historyEffort, saveSelectedHistoryPreference, selectedSession?.source]);

  const handleCreateForProject = useCallback((projectPath: string) => {
    openComposer(composeProvider, projectPath);
  }, [composeProvider, openComposer]);

  const requestWorkspaceSessionTitle = useCallback((session: NativeSessionSummary, titleInput: string) => {
    const normalizedInput = titleInput.trim();
    if (!normalizedInput) {
      return;
    }
    const generationRevision = beginWorkspaceSessionTitleGeneration(
      titleGenerationRevisionsRef.current,
      session.runtime_id,
    );

    void generateWorkspaceSessionTitle(normalizedInput, session.env_name, session.project_dir)
      .then(async (generatedTitle) => {
        const title = generatedTitle?.trim();
        if (
          !title
          || !isWorkspaceSessionTitleGenerationCurrent(
            titleGenerationRevisionsRef.current,
            session.runtime_id,
            generationRevision,
          )
        ) {
          return;
        }

        const latestSession = liveSessionsByRuntimeIdRef.current[session.runtime_id]?.session ?? session;
        const providerSessionId = latestSession.provider_session_id?.trim();
        const result = await setSessionTitle(
          session.provider,
          session.runtime_id,
          title,
          providerSessionId ? [providerSessionId] : [],
          false,
          [session.runtime_id],
        ).catch((error) => {
          console.error('Failed to persist generated native session title:', error);
          return null;
        });
        if (
          !result?.applied
          || !isWorkspaceSessionTitleGenerationCurrent(
            titleGenerationRevisionsRef.current,
            session.runtime_id,
            generationRevision,
          )
        ) {
          return;
        }

        invalidateHistoryCache();
        scheduleWorkspaceRefresh(650);
      })
      .catch((error) => {
        console.error('Failed to generate workspace session title:', error);
      });
  }, [
    generateWorkspaceSessionTitle,
    scheduleWorkspaceRefresh,
    setSessionTitle,
  ]);

  const runCreateNativeConversation = useCallback(async (
    payload?: ComposerSubmitPayload,
    launchContext?: {
      isStillCurrent?: () => boolean;
      shouldClearDraft?: () => boolean;
      shouldClearPrompt?: () => boolean;
      shouldClearRoute?: () => boolean;
      onSummary?: (summary: NativeSessionSummary) => void;
    },
  ): Promise<ComposerSubmitResult> => {
    if (isCreatingNativeSession) {
      return false;
    }

    const rawPrompt = payload?.text ?? composePromptRef.current;
    const displayPrompt = payload?.displayText ?? rawPrompt;
    const attachments = payload?.attachments ?? [];
    const workingDir = effectiveComposeDir;
    const isCronCommand = isWorkspaceCronCommand(rawPrompt);
    const cronAgentPrompt = isCronCommand
      ? buildWorkspaceCronAgentPrompt(rawPrompt, workingDir)
      : null;
    if (isCronCommand) {
      if (attachments.length > 0) {
        toast.error(t('workspace.cronCommandInvalid'));
        return false;
      }
      if (!cronAgentPrompt) {
        toast.error(t('workspace.cronCommandInvalid'));
        return false;
      }
    }
    const prompt = cronAgentPrompt?.prompt ?? buildComposerPromptText(rawPrompt, attachments);
    const images = extractComposerImagePayloads(attachments);
    if ((!prompt && images.length === 0) || !workingDir) {
      return false;
    }
    const previewPrompt = buildComposerPromptPreview(displayPrompt, attachments);
    // Per-Composer Dynamic Routing opt-in: resolve the launch seed from the
    // CURRENT store config at submit time. Blocking codes keep the draft so the
    // user can fix the selection and retry; opted-out drafts omit the param.
    let routerLaunchDraft: RouterLaunchDraft | null = null;
    const routeDraft = composeRouteDraftRef.current;
    if (composeProvider === 'claude' && routeDraft.optIn) {
      const resolution = resolveRouterLaunchDraft(
        routeDraft,
        useAppStore.getState().routerConfig,
      );
      if (!resolution.ok) {
        if (resolution.code === 'PROFILE_MISSING') {
          toast.error(t('router.routeDraftProfileMissing'));
        } else {
          toast.error(t('router.routeDraftConfigUnavailable'));
        }
        return false;
      }
      routerLaunchDraft = resolution.value;
    }

    const dispatch = resolveComposerDispatch({
      provider: composeProvider,
      prompt,
      permissionMode,
      planModeEnabled: isCronCommand ? false : composePlanModeEnabled,
    });

    let createAttempted = false;
    let createAccepted = false;
    setIsCreatingNativeSession(true);
    try {
      const launch = await startAfterCodexModelMigrationGate({
        provider: composeProvider,
        envName: currentEnv,
        workingDir,
        preflight: preflightCodexModelMigration,
        confirm: requestCodexModelMigrationDecision,
        acknowledgedWarnings: acknowledgedCodexModelWarningsRef.current,
        start: async (codexMigrationProofToken) => {
          createAttempted = true;
          const summary = await createNativeSession({
            provider: composeProvider,
            envName: currentEnv,
            permMode: dispatch.permMode,
            runtimePermMode: dispatch.runtimePermMode,
            workingDir,
            initialPrompt: dispatch.prompt,
            initialDisplayPrompt: previewPrompt,
            useSharedMemory: !sharedMemory.skipped && !isCronCommand && !!displayPrompt.trim()
              && !displayPrompt.trimStart().startsWith('/'),
            initialImages: images.length > 0 ? images : undefined,
            initialAnnotations: payload?.annotations,
            model: composeProvider === 'agy'
              ? effectiveComposeAgyModel
              : composeProvider === 'codex' ? composeCodexModel : null,
            effort: (() => {
              if (composeProvider === 'codex') {
                const supported = resolveCodexEffortLevels(composeCodexModel, codexModels) as EffortLevel[];
                return clampEffortToSupportedLevels(composeEffort, supported);
              }
              if (composeProvider !== 'agy') {
                return normalizeEffortForProvider(composeEffort, composeProvider);
              }
              const supported = resolveAgyEffortLevels(effectiveComposeAgyModel, agyModels) as EffortLevel[];
              return supported.length > 0
                ? clampEffortToSupportedLevels(composeEffort, supported)
                : null;
            })(),
            seedBoundaryMessageCount: 0,
            routerLaunchDraft,
            codexMigrationProofToken,
          });
          createAccepted = true;
          return summary;
        },
      });
      if (!launch.started) {
        if (launch.reason === 'preflight_changed') {
          toast.error(t('workspace.codexModelMigrationChanged'));
        }
        return false;
      }
      const summary = launch.value;
      launchContext?.onSummary?.(summary);
      const keepFocus = launchContext?.isStillCurrent?.() ?? true;
      const clearPrompt = launchContext?.shouldClearPrompt?.() ?? launchContext?.shouldClearDraft?.() ?? keepFocus;
      const clearRoute = launchContext?.shouldClearRoute?.() ?? launchContext?.shouldClearDraft?.() ?? keepFocus;

      const liveBrowserSessionId = browserPanelSessionKeyRegistryRef.current.resolveLive({
        provider: summary.provider,
        providerSessionId: summary.provider_session_id,
        runtimeId: summary.runtime_id,
      });
      updateBrowserPanelTargets((previous) => (
        rebindBrowserPanelTarget(
          previous,
          WORKSPACE_BROWSER_COMPOSE_SESSION_ID,
          liveBrowserSessionId,
        )
      ));
      upsertLiveSessionEntry(summary, {
        initialPrompt: previewPrompt,
        initialImages: images.length > 0 ? images : null,
        initialAnnotations: payload?.annotations ?? null,
        seedMessages: [],
      });
      requestWorkspaceSessionTitle(summary, previewPrompt);
      if (keepFocus) {
        const liveItem = toLiveHistorySessionItem({
          session: summary,
          initialPrompt: previewPrompt,
        });
        if (liveItem) {
          const nextKey = toSessionKey(liveItem);
          selectedKeyRef.current = nextKey;
          setSelectedKey(nextKey);
        }
        captureComposerLaunchSource(composeViewRef.current, summary.runtime_id);
        setActiveLiveRuntimeId(summary.runtime_id);
        setWorkspaceMode('live');
        setSelectedWorkingDir(workingDir);
      }
      if (clearPrompt) {
        resetComposePrompt('');
        setComposePlanModeEnabled(false);
      }
      if (clearRoute) {
        // The next Composer starts opted out again; the launch just created
        // carries this draft's routing snapshot in its authoritative state.
        updateComposeRouteDraftState(createComposerRouteDraft());
      }
      scheduleWorkspaceRefresh(1200);
      return true;
    } catch (error) {
      console.error('Failed to create native workspace session:', error);
      if (createAccepted) return true;
      const failure = nativeCreateFailure(error);
      if (composeProvider === 'claude' && isClaudeRuntimeRequiredError(error)) {
        setClaudeRuntimeRequired(true);
      } else if (composeProvider === 'agy' && isAgyAuthRequiredError(error)) {
        setAgyAuthRequired(true);
      } else {
        toast.error(failure.detail || t('workspace.nativeCreateFailed'));
      }
      return createAttempted ? failure.result : false;
    } finally {
      setIsCreatingNativeSession(false);
    }
  }, [
    buildComposerPromptPreview,
    buildComposerPromptText,
    browserPanelSessionKeyRegistryRef,
    extractComposerImagePayloads,
    composeEffort,
    composeProvider,
    composePlanModeEnabled,
    agyModels,
    effectiveComposeAgyModel,
    codexModels,
    composeCodexModel,
    createNativeSession,
    currentEnv,
    effectiveComposeDir,
    sharedMemory.skipped,
    isCreatingNativeSession,
    permissionMode,
    preflightCodexModelMigration,
    requestWorkspaceSessionTitle,
    requestCodexModelMigrationDecision,
    resetComposePrompt,
    scheduleWorkspaceRefresh,
    setSelectedWorkingDir,
    updateBrowserPanelTargets,
    upsertLiveSessionEntry,
    t,
  ]);

  // Synchronous in-flight guard: React state cannot stop a second submit in
  // the SAME tick (Enter + click / double click both read `false` before the
  // setState flushes). `begin()` flips a closure flag synchronously; released
  // only in `finally` so every return path (validation, failure, success)
  // re-arms it.
  const createConversationGuardRef = useRef<ReentryGuard | null>(null);
  if (!createConversationGuardRef.current) {
    createConversationGuardRef.current = createReentryGuard();
  }
  const handleCreateNativeConversation = useCallback(async (payload?: ComposerSubmitPayload) => {
    const guard = createConversationGuardRef.current;
    if (!guard || !guard.begin()) {
      return false;
    }
    const launchToken = navigationCoordinator?.currentGeneration() ?? 0;
    const submittedPromptEditSeq = composePromptEditSeqRef.current;
    const submittedRouteEditSeq = composeRouteEditSeqRef.current;
    let createdSummary: NativeSessionSummary | null = null;
    try {
      const result = await runCreateNativeConversation(payload, {
        isStillCurrent: () => !navigationCoordinator || navigationCoordinator.isCurrent(launchToken),
        shouldClearPrompt: () => composePromptEditSeqRef.current === submittedPromptEditSeq,
        shouldClearRoute: () => composeRouteEditSeqRef.current === submittedRouteEditSeq,
        onSummary: (summary) => {
          createdSummary = summary;
        },
      });
      if (
        result === true
        && createdSummary
        && (!navigationCoordinator || navigationCoordinator.isCurrent(launchToken))
      ) {
        selectedHistoryForceHistoryRef.current = false;
        setSelectedHistoryReadOnly(false);
        navigationCoordinator?.recordNavigation(createSessionNavEntryFromNative(createdSummary));
      }
      return result;
    } finally {
      guard.end();
    }
  }, [navigationCoordinator, runCreateNativeConversation]);

  const runContinueHistorySession = useCallback(async (
    payload?: ComposerSubmitPayload,
    launchContext?: {
      isStillCurrent?: () => boolean;
      shouldClearDraft?: () => boolean;
      shouldClearPersistedRoute?: () => boolean;
      onSummary?: (summary: NativeSessionSummary) => void;
    },
  ): Promise<ComposerSubmitResult> => {
    if (isResumingHistorySession) {
      return false;
    }

    if (!selectedSession) {
      return false;
    }

    // DSH and native-only fallback sessions are read-only — never allow continuation in Workspace.
    if (selectedSession.source === 'dsh' || selectedSession.nativeOnlyReadOnly) {
      return false;
    }

    if (isHistoryRouteContinuationBlocked(
      selectedSession.source,
      historyRouteResolutionStatusRef.current,
    )) {
      const key = historyRouteResolutionStatusRef.current === 'failed'
        ? 'workspace.historyRouterResolveFailed'
        : 'workspace.historyRouterResolving';
      toast.error(t(key));
      return false;
    }

    if (selectedSession.source === 'opencode') {
      try {
        await launchOpenCodeWeb(selectedSession.project, selectedSession.envName ?? currentEnv ?? null);
      } catch (error) {
        console.error('Failed to launch OpenCode Web UI from history:', error);
        toast.error(t('workspace.openCodeLaunchFailed'));
      }
      return false;
    }

    const rawPrompt = payload?.text ?? historyComposerTextRef.current;
    const displayPrompt = payload?.displayText ?? rawPrompt;
    const attachments = payload?.attachments ?? [];
    const isCronCommand = isWorkspaceCronCommand(rawPrompt);
    const cronAgentPrompt = isCronCommand
      ? buildWorkspaceCronAgentPrompt(rawPrompt, selectedSession.project)
      : null;
    if (isCronCommand) {
      if (attachments.length > 0) {
        toast.error(t('workspace.cronCommandInvalid'));
        return false;
      }
      if (!cronAgentPrompt) {
        toast.error(t('workspace.cronCommandInvalid'));
        return false;
      }
    }
    const prompt = cronAgentPrompt?.prompt ?? buildComposerPromptText(rawPrompt, attachments);
    const images = extractComposerImagePayloads(attachments);
    if ((!prompt && images.length === 0) || !selectedSession.project) {
      return false;
    }

    const provider = selectedSession.source;
    const previewPrompt = buildComposerPromptPreview(displayPrompt, attachments);
    // History sessions without an authoritative routed record default to off;
    // an explicit opt-in resolves against the CURRENT config.
    // A RESTORED draft instead references the authoritative routed runtime:
    // the backend clones its private route/auth record and mints fresh
    // secrets — the public summary is never replayed as a launch draft.
    let routerLaunchDraft: RouterLaunchDraft | null = null;
    let resumeRouterFromRuntimeId: string | null = null;
    const routeDraft = historyRouteDraftRef.current;
    if (provider === 'claude' && routeDraft.optIn) {
      const restored = routeDraft.restoredSource;
      if (restored) {
        resumeRouterFromRuntimeId = restored.runtimeId;
      } else {
        const resolution = resolveRouterLaunchDraft(
          routeDraft,
          useAppStore.getState().routerConfig,
        );
        if (!resolution.ok) {
          if (resolution.code === 'PROFILE_MISSING') {
            toast.error(t('router.routeDraftProfileMissing'));
          } else {
            toast.error(t('router.routeDraftConfigUnavailable'));
          }
          return false;
        }
        routerLaunchDraft = resolution.value;
      }
    }
    const dispatch = resolveComposerDispatch({
      provider,
      prompt,
      permissionMode: historyPermMode,
      planModeEnabled: isCronCommand ? false : historyPlanModeEnabled,
    });
    let createAttempted = false;
    let createAccepted = false;
    setIsResumingHistorySession(true);

    try {
      const launch = await startAfterCodexModelMigrationGate({
        provider,
        envName: historyEnv,
        workingDir: selectedSession.project,
        codexIsolated: provider === 'codex' ? selectedSession.codexIsolated ?? false : null,
        preflight: preflightCodexModelMigration,
        confirm: requestCodexModelMigrationDecision,
        acknowledgedWarnings: acknowledgedCodexModelWarningsRef.current,
        start: async (codexMigrationProofToken) => {
          createAttempted = true;
          const summary = await createNativeSession({
            provider,
            envName: historyEnv,
            permMode: dispatch.permMode,
            runtimePermMode: dispatch.runtimePermMode,
            workingDir: selectedSession.project,
            initialPrompt: dispatch.prompt,
            initialDisplayPrompt: previewPrompt,
            initialImages: images.length > 0 ? images : undefined,
            initialAnnotations: payload?.annotations,
            providerSessionId: selectedSession.id,
            codexIsolated: provider === 'codex' ? selectedSession.codexIsolated ?? false : null,
            model: provider === 'agy'
              ? (historyModel ?? effectiveComposeAgyModel)
              : provider === 'codex' ? historyModel : null,
            effort: (() => {
              if (provider === 'codex') {
                const supported = resolveCodexEffortLevels(historyModel, codexModels) as EffortLevel[];
                return clampEffortToSupportedLevels(historyEffort, supported);
              }
              if (provider !== 'agy') {
                return normalizeEffortForProvider(historyEffort, provider);
              }
              const targetModel = historyModel ?? effectiveComposeAgyModel;
              const supported = resolveAgyEffortLevels(targetModel, agyModels) as EffortLevel[];
              return supported.length > 0
                ? clampEffortToSupportedLevels(historyEffort, supported)
                : null;
            })(),
            seedBoundaryMessageCount: countProviderSeedBoundaryMessages(messages),
            routerLaunchDraft,
            resumeRouterFromRuntimeId,
            codexMigrationProofToken,
          });
          createAccepted = true;
          return summary;
        },
      });
      if (!launch.started) {
        if (launch.reason === 'preflight_changed') {
          toast.error(t('workspace.codexModelMigrationChanged'));
        }
        return false;
      }
      const summary = launch.value;
      launchContext?.onSummary?.(summary);
      const keepFocus = launchContext?.isStillCurrent?.() ?? true;
      const clearDraft = launchContext?.shouldClearDraft?.() ?? keepFocus;
      const clearPersistedRoute = launchContext?.shouldClearPersistedRoute?.() ?? clearDraft;

      upsertLiveSessionEntry(summary, {
        initialPrompt: previewPrompt,
        initialImages: images.length > 0 ? images : null,
        initialAnnotations: payload?.annotations ?? null,
        seedMessages: messages,
      });
      if (keepFocus) {
        setLaunchClient(provider);
        setActiveLiveRuntimeId(summary.runtime_id);
        setWorkspaceMode('live');
        setSelectedWorkingDir(selectedSession.project);
      }
      if (clearPersistedRoute) {
        clearHistoryRouteDraft(
          window.localStorage,
          historyRouteDraftKey(selectedSession),
        );
      }
      if (clearDraft) {
        resetHistoryComposerText('');
        setHistoryPlanModeEnabled(false);
        updateHistoryRouteDraftState(createComposerRouteDraft());
      }
      scheduleWorkspaceRefresh(1200);
      return true;
    } catch (error) {
      console.error('Failed to continue workspace history session:', error);
      if (createAccepted) return true;
      const failure = nativeCreateFailure(error);
      if (provider === 'claude' && isClaudeRuntimeRequiredError(error)) {
        setClaudeRuntimeRequired(true);
      } else if (provider === 'agy' && isAgyAuthRequiredError(error)) {
        setAgyAuthRequired(true);
      } else {
        toast.error(failure.detail || t('workspace.nativeCreateFailed'));
      }
      return createAttempted ? failure.result : false;
    } finally {
      setIsResumingHistorySession(false);
    }
  }, [
    buildComposerPromptPreview,
    buildComposerPromptText,
    extractComposerImagePayloads,
    createNativeSession,
    historyEnv,
    historyPermMode,
    historyPlanModeEnabled,
    historyEffort,
    historyModel,
    agyModels,
    codexModels,
    effectiveComposeAgyModel,
    isResumingHistorySession,
    launchOpenCodeWeb,
    messages,
    preflightCodexModelMigration,
    requestCodexModelMigrationDecision,
    scheduleWorkspaceRefresh,
    selectedSession,
    setLaunchClient,
    setSelectedWorkingDir,
    resetHistoryComposerText,
    updateHistoryRouteDraftState,
    upsertLiveSessionEntry,
    t,
  ]);

  // ---- Fork session from a model-output turn (Claude only) ----
  const [forkDialog, setForkDialog] = useState<{
    request: WorkspaceForkTurnRequest;
    target: WorkspaceForkTarget;
  } | null>(null);
  const [isForkingTurn, setIsForkingTurn] = useState(false);

  const [sessionParentLinks, setSessionParentLinks] = useState<SessionParentLink[]>([]);
  const refreshSessionParentLinks = useCallback(async () => {
    try {
      setSessionParentLinks(await listSessionParents());
    } catch (error) {
      console.warn('Failed to load session parent links:', error);
    }
  }, [listSessionParents]);
  useEffect(() => {
    void refreshSessionParentLinks();
  }, [refreshSessionParentLinks]);
  const parentKeyBySessionKey = useMemo(
    () => new Map(sessionParentLinks.map((link) => [link.childKey, link.parentKey])),
    [sessionParentLinks],
  );
  const treeParentKeys = useMemo(
    () => withTeamParents(parentKeyBySessionKey, teams),
    [parentKeyBySessionKey, teams],
  );
  const startedNextStepChildKeys = useMemo(
    () => childKeysByProposalId(sessionParentLinks),
    [sessionParentLinks],
  );
  // A child is first linked by runtime key; once its provider id appears, link
  // that key too so nesting and Open survive the runtime ending.
  useEffect(() => {
    const missing: SessionParentLink[] = [];
    for (const entry of liveSessionEntries) {
      const runtimeKey = liveSessionRuntimeSidebarKey(entry);
      const providerKey = liveSessionSidebarKey(entry);
      const link = sessionParentLinks.find((candidate) => candidate.childKey === runtimeKey);
      if (link && providerKey !== runtimeKey && !parentKeyBySessionKey.has(providerKey)) {
        missing.push({ childKey: providerKey, parentKey: link.parentKey, proposalId: link.proposalId });
      }
    }
    if (missing.length === 0) return;
    void Promise.all(missing.map((link) => recordSessionParent(link.childKey, link.parentKey, link.proposalId)))
      .then(refreshSessionParentLinks)
      .catch((error) => console.warn('Failed to bind session parent provider key:', error));
  }, [liveSessionEntries, parentKeyBySessionKey, recordSessionParent, refreshSessionParentLinks, sessionParentLinks]);

  const handleStartNextStepSessionImplRef = useRef<
    (parent: NativeSessionSummary, suggestionId: string, suggestion: NextStepSuggestion) => Promise<void>
  >(async () => {});
  handleStartNextStepSessionImplRef.current = async (
    parent: NativeSessionSummary,
    suggestionId: string,
    suggestion: NextStepSuggestion,
  ) => {
    try {
      const summary = await createNativeSession({
        provider: parent.provider,
        envName: parent.env_name,
        permMode: parent.perm_mode,
        runtimePermMode: parent.runtime_perm_mode ?? null,
        workingDir: parent.project_dir,
        initialPrompt: suggestion.prompt,
        useSharedMemory: true,
        codexIsolated: parent.provider === 'codex' ? parent.codex_isolated ?? false : null,
        effort: parent.effort ?? null,
      });
      upsertLiveSessionEntry(summary, { initialPrompt: suggestion.prompt });
      await recordSessionParent(
        liveSessionRuntimeSidebarKey({ session: summary }),
        liveSessionSidebarKey({ session: parent }),
        suggestionId,
      );
      await refreshSessionParentLinks();
      scheduleWorkspaceRefresh(1200);
    } catch (error) {
      console.error('Failed to start next-step session:', error);
      toast.error(t('workspace.nativeCreateFailed'));
    }
  };
  const handleStartNextStepSession = useCallback((
    parent: NativeSessionSummary,
    suggestionId: string,
    suggestion: NextStepSuggestion,
  ) => handleStartNextStepSessionImplRef.current(parent, suggestionId, suggestion), []);

  const handleOpenSessionKeyImplRef = useRef<(sessionKeys: string[]) => void>(() => {});
  handleOpenSessionKeyImplRef.current = (sessionKeys: string[]) => {
    const keys = new Set(sessionKeys);
    const liveEntry = liveSessionEntries.find((entry) =>
      keys.has(liveSessionRuntimeSidebarKey(entry)) || keys.has(liveSessionSidebarKey(entry)));
    if (liveEntry) {
      selectNativeSessionSummary(liveEntry.session);
      return;
    }
    const target = sidebarSessions.find((session) => keys.has(toSessionKey(session)));
    if (target) {
      void handleSelect(target);
    } else {
      toast.error(t('workspace.nextStepOpenMissing'));
    }
  };
  const handleOpenSessionKey = useCallback((sessionKeys: string[]) => {
    handleOpenSessionKeyImplRef.current(sessionKeys);
  }, []);

  const openForkTurn = useCallback((
    request: WorkspaceForkTurnRequest,
    target: WorkspaceForkTarget,
  ) => {
    setForkDialog({ request, target });
  }, []);

  const closeForkTurnDialog = useCallback(() => {
    setForkDialog((current) => (isForkingTurn ? current : null));
  }, [isForkingTurn]);

  const runForkFromTurn = useCallback(async (
    firstPrompt: string,
    forkContext?: {
      isStillCurrent?: () => boolean;
      onSummary?: (summary: NativeSessionSummary) => void;
    },
  ) => {
    if (!forkDialog || isForkingTurn) {
      return;
    }
    setIsForkingTurn(true);
    const { request } = forkDialog;
    try {
      const summary = await createNativeSession({
        provider: 'claude',
        envName: request.envName,
        permMode: request.permMode,
        workingDir: request.workingDir ?? null,
        initialPrompt: firstPrompt,
        providerSessionId: request.providerSessionId,
        forkFromMessageId: request.forkFromMessageId,
        effort: request.effort ?? null,
        seedBoundaryMessageCount: countProviderSeedBoundaryMessages(request.seedMessages),
      });
      forkContext?.onSummary?.(summary);
      const keepFocus = forkContext?.isStillCurrent?.() ?? true;
      upsertLiveSessionEntry(summary, {
        initialPrompt: firstPrompt,
        initialImages: null,
        initialAnnotations: null,
        seedMessages: request.seedMessages,
      });
      if (keepFocus) {
        setLaunchClient('claude');
        setActiveLiveRuntimeId(summary.runtime_id);
        setWorkspaceMode('live');
      }
      scheduleWorkspaceRefresh(1200);
      setForkDialog(null);
    } catch (error) {
      console.error('Failed to fork session from turn:', error);
      const { detail } = nativeCreateFailure(error);
      if (isClaudeRuntimeRequiredError(error)) {
        setClaudeRuntimeRequired(true);
      } else {
        toast.error(detail || t('workspace.forkTurnCreateFailed'));
      }
    } finally {
      setIsForkingTurn(false);
    }
  }, [
    createNativeSession,
    forkDialog,
    isForkingTurn,
    scheduleWorkspaceRefresh,
    setLaunchClient,
    upsertLiveSessionEntry,
    t,
  ]);

  // History-mode fork anchor: built from current selection each render, but the
  // callback handed to memoized bubbles must stay identity-stable.
  const handleForkHistoryTurnImpl = useRef<(message: ConversationMessageData) => void>(() => {});
  handleForkHistoryTurnImpl.current = (message: ConversationMessageData) => {
    if (
      !selectedSession
      || !canContinueWorkspaceHistorySession(selectedSession)
      || selectedSession.source !== 'claude'
      || !selectedSession.project
    ) {
      return;
    }
    if (!isForkableProviderMessageUuid(message.uuid)) {
      return;
    }
    // Bubbles render merged/windowed messages; match by uuid against the raw
    // transcript array that seeds the forked session view.
    const index = messages.findIndex((candidate) => candidate.uuid === message.uuid);
    if (index < 0) {
      return;
    }
    openForkTurn({
      providerSessionId: selectedSession.id,
      forkFromMessageId: message.uuid,
      seedMessages: messages.slice(0, index + 1),
      envName: historyEnv,
      permMode: historyPermMode,
      workingDir: selectedSession.project,
      effort: normalizeEffortForProvider(historyEffort, 'claude'),
    }, {
      turnPreview: getWorkspaceForkTurnPreview(message),
    });
  };
  const handleForkHistoryTurn = useCallback((message: ConversationMessageData) => {
    handleForkHistoryTurnImpl.current(message);
  }, []);

  // All user route-draft edits for the history composer flow through here so
  // the keyed store stays in sync (A/B/A retention). UI edits never carry a
  // restored snapshot by construction; the restore path saves its own entry.
  const updateHistoryRouteDraft = useCallback((next: ComposerRouteDraft) => {
    historyDraftEditSeqRef.current += 1;
    if (selectedSession) {
      const sessionKey = toSessionKey(selectedSession);
      historyRouteEditSeqByKeyRef.current.set(
        sessionKey,
        (historyRouteEditSeqByKeyRef.current.get(sessionKey) ?? 0) + 1,
      );
      writeHistoryRouteDraft(
        window.localStorage,
        historyRouteDraftKey(selectedSession),
        next,
      );
    }
    updateHistoryRouteDraftState(next);
  }, [selectedSession, updateHistoryRouteDraftState]);

  // Same synchronous in-flight guard as the compose submit (see above).
  const resumeHistoryGuardRef = useRef<ReentryGuard | null>(null);
  if (!resumeHistoryGuardRef.current) {
    resumeHistoryGuardRef.current = createReentryGuard();
  }
  const handleContinueHistorySession = useCallback(async (payload?: ComposerSubmitPayload) => {
    const guard = resumeHistoryGuardRef.current;
    if (!guard || !guard.begin()) {
      return false;
    }
    try {
      if (
        selectedSession
        && (
          selectedSession.archived
          || isHiddenByArchive(archivedAtBySessionKeyRef.current, selectedSession)
          || selectedHistoryReadOnlyRef.current
        )
      ) {
        return false;
      }
      const launchToken = navigationCoordinator?.currentGeneration() ?? 0;
      const resumedSession = selectedSession;
      const submittedKey = resumedSession ? toSessionKey(resumedSession) : null;
      const submittedEditSeq = historyDraftEditSeqRef.current;
      const submittedRouteSeq = submittedKey
        ? (historyRouteEditSeqByKeyRef.current.get(submittedKey) ?? 0)
        : 0;
      let promotedSummary: NativeSessionSummary | null = null;
      const result = await runContinueHistorySession(payload, {
        isStillCurrent: () => !navigationCoordinator || navigationCoordinator.isCurrent(launchToken),
        shouldClearDraft: () => (
          selectedKeyRef.current === submittedKey
          && historyDraftEditSeqRef.current === submittedEditSeq
        ),
        shouldClearPersistedRoute: () => (
          !submittedKey
          || (historyRouteEditSeqByKeyRef.current.get(submittedKey) ?? 0) === submittedRouteSeq
        ),
        onSummary: (summary) => {
          promotedSummary = summary;
        },
      });
      if (result === true && resumedSession && resumedSession.source !== 'dsh' && promotedSummary) {
        const promoted: NativeSessionSummary = promotedSummary;
        const isStillCurrent = !navigationCoordinator || navigationCoordinator.isCurrent(launchToken);
        if (isStillCurrent) {
          selectedHistoryForceHistoryRef.current = false;
          setSelectedHistoryReadOnly(false);
        }
        navigationCoordinator?.promoteHistoryToLive(
          {
            source: resumedSession.source,
            codexIsolated: resumedSession.source === 'codex' && Boolean(resumedSession.codexIsolated),
            providerSessionId: promoted.provider_session_id?.trim() || resumedSession.id,
            runtimeId: promoted.runtime_id,
            project: promoted.project_dir || resumedSession.project,
          },
          { allowPush: isStillCurrent, preserveExplicitHistory: !isStillCurrent },
        );
      }
      return result;
    } finally {
      guard.end();
    }
  }, [navigationCoordinator, runContinueHistorySession, selectedSession]);

  const handleLiveSessionUpdate = useCallback((session: NativeSessionSummary) => {
    upsertLiveSessionEntry(session);
  }, [upsertLiveSessionEntry]);

  const handleLiveStartNew = useCallback(() => {
    setWorkspaceMode('compose');
    setSelectedKey(null);
    selectedKeyRef.current = null;
    setActiveLiveRuntimeId(null);
    setSelectedHistoryReadOnly(false);
    selectedHistoryForceHistoryRef.current = false;
    // A fresh Composer must not inherit an unsent session's routing opt-in.
    updateComposeRouteDraftState(createComposerRouteDraft());
    navigationCoordinator?.recordNavigation(createComposeNavEntry(effectiveComposeDirRef.current));
  }, [navigationCoordinator, updateComposeRouteDraftState]);

  const handleNavigateEnvironments = useCallback(() => {
    onNavigate('environments');
  }, [onNavigate]);

  const handleNavigateChatApp = useCallback(() => {
    onNavigate('chat-app');
  }, [onNavigate]);

  const isSelectedHistoryArchived = Boolean(selectedSession?.archived)
    || Boolean(selectedSession && isHiddenByArchive(archivedAtBySessionKey, selectedSession));
  const isSelectedHistoryReadOnly = isSelectedHistoryArchived || selectedHistoryReadOnly;
  const selectedHistorySupportsInline = canContinueWorkspaceHistorySession(selectedSession) && !isSelectedHistoryReadOnly;

  useEffect(() => {
    if (workspaceMode !== 'live' || !activeLiveEntry) {
      return;
    }

    const liveItem = toLiveHistorySessionItem(activeLiveEntry);
    if (!liveItem) {
      return;
    }

    const nextKey = toSessionKey(liveItem);
    if (selectedKeyRef.current === nextKey) {
      return;
    }

    selectedKeyRef.current = nextKey;
    setSelectedKey(nextKey);
  }, [activeLiveEntry, workspaceMode]);

  const handleOpenSearchShortcut = useCallback(() => {
    setIsGlobalSearchOpen(true);
  }, []);

  const handleOpenProjectShortcut = useCallback(() => {
    void handlePickComposeDir();
  }, [handlePickComposeDir]);

  const handleWorkspaceSubmitShortcut = useCallback(() => {
    // Use the same rich-draft capture, admission guard and recovery journal as
    // the visible send button. Hidden composers and stop actions are excluded.
    // In split view several composers are visible; the focused pane wins.
    const root = workspaceColumnRef.current?.querySelector<HTMLElement>('[data-ccem-split-pane-focused="true"]')
      ?? workspaceColumnRef.current;
    const button = Array.from(root?.querySelectorAll<HTMLButtonElement>(
      '[data-workspace-composer-submit]',
    ) ?? []).find((candidate) => candidate.getClientRects().length > 0);
    button?.click();
  }, []);

  const shortcuts = useMemo(
    () => ({
      'meta+k': handleOpenSearchShortcut,
      'meta+o': handleOpenProjectShortcut,
      'meta+enter': handleWorkspaceSubmitShortcut,
    }),
    [handleOpenProjectShortcut, handleOpenSearchShortcut, handleWorkspaceSubmitShortcut],
  );
  useKeyboardShortcuts(isActive ? shortcuts : {});

  // Cmd/Ctrl+B toggles the conversation list, like the left column in Finder,
  // Xcode or VS Code. Unlike the shortcuts above it also fires while typing in
  // the composer (which runs with markdown shortcuts off), since that is where
  // focus usually is.
  useEffect(() => {
    if (!isActive) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== 'b' || event.defaultPrevented) return;
      event.preventDefault();
      setWorkspaceSidebarCollapsed((prev) => !prev);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isActive]);

  // Escape is owned by the currently visible coordinator command only. Keep
  // the last identity outside the effect so key repeat and rerenders cannot
  // send duplicate interrupt requests for the same command.
  const lastWorkspaceEscapeCommandRef = useRef<WorkspaceEscapeCommandIdentity | null>(null);
  const activeLiveStoppingId = activeLiveEntry?.session.runtime_id ?? null;
  const activeLiveProvider = activeLiveEntry?.session.provider;
  const activeLiveProviderProcessing = activeLiveEntry?.session.status === 'initializing'
    || activeLiveEntry?.session.status === 'processing';
  const activeLiveCommandId = activeLiveEntry?.session.lifecycle?.active_command_id ?? null;
  const activeLiveSessionIsActive = (activeLiveEntry?.session.is_active ?? false)
    || activeLiveCommandId != null;
  const isActiveLiveSessionVisible = workspaceMode === 'live' && activeLiveEntry != null;

  const handleWorkspaceEscapeShortcut = useCallback((event?: KeyboardEvent) => {
    const decision = decideWorkspaceEscape({
      key: event?.key ?? 'Escape',
      isComposing: event?.isComposing,
      keyCode: event?.keyCode,
      repeat: event?.repeat,
      defaultPrevented: event?.defaultPrevented,
      target: event?.target ?? null,
      isWorkspaceActive: isActive,
      isLiveSessionVisible: isActiveLiveSessionVisible,
      isSessionActive: activeLiveSessionIsActive,
      runtimeId: activeLiveStoppingId,
      activeCommandId: activeLiveCommandId,
      provider: activeLiveProvider,
      isProviderProcessing: activeLiveProviderProcessing,
      lastRequestedCommand: lastWorkspaceEscapeCommandRef.current,
      hasOpenInteractionLayer: hasOpenWorkspaceEscapeLayer(document),
    });
    if (decision.kind !== 'stop') return;

    lastWorkspaceEscapeCommandRef.current = decision;
    event?.preventDefault();
    void stopNativeSession(
      decision.runtimeId,
      'workspace_escape',
      decision.commandId,
    );
  }, [
    activeLiveCommandId,
    activeLiveProvider,
    activeLiveProviderProcessing,
    activeLiveSessionIsActive,
    activeLiveStoppingId,
    isActive,
    isActiveLiveSessionVisible,
    stopNativeSession,
  ]);

  const handleBrowserSurfaceHostShortcut = useCallback((
    action: BrowserSurfaceHostShortcutAction,
  ) => {
    if (!isActive) return;
    switch (action) {
      case 'open_search':
        handleOpenSearchShortcut();
        break;
      case 'open_project':
        handleOpenProjectShortcut();
        break;
      case 'submit':
        handleWorkspaceSubmitShortcut();
        break;
      case 'escape':
        handleWorkspaceEscapeShortcut();
        break;
      case 'zoom_in':
      case 'zoom_out':
      case 'zoom_reset':
        dispatchAppZoomCommand(action);
        break;
    }
  }, [
    handleOpenProjectShortcut,
    handleOpenSearchShortcut,
    handleWorkspaceEscapeShortcut,
    handleWorkspaceSubmitShortcut,
    isActive,
  ]);

  useEffect(() => {
    if (!isActive || !isActiveLiveSessionVisible) return;

    const handler = (e: KeyboardEvent) => {
      handleWorkspaceEscapeShortcut(e);
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [handleWorkspaceEscapeShortcut, isActive, isActiveLiveSessionVisible]);

  const renderSplitPaneHeader = (paneId: string, title: string, hint: string, isFocusedPane: boolean) => (
    <div className="workspace-split-pane-header flex h-9 shrink-0 items-center gap-2 pl-3.5 pr-1.5">
      <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium" title={hint}>
        {title}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={cn(
          'h-6 w-6 shrink-0 rounded-md text-muted-foreground transition-opacity duration-150 hover:text-foreground',
          'opacity-0 focus-visible:opacity-100 group-hover/split-pane:opacity-100',
          isFocusedPane && 'opacity-100',
        )}
        aria-label={t('workspace.splitClosePane')}
        title={t('workspace.splitClosePane')}
        onClick={(event) => {
          event.stopPropagation();
          handleCloseSplitPane(paneId);
        }}
      >
        <X className="h-3.5 w-3.5" />
      </Button>
    </div>
  );

  const renderComposeView = () => (
    <div ref={composeViewRef} className="flex h-full min-h-0 flex-col items-center px-4 sm:px-6 lg:px-8">
      <div className="flex flex-1 flex-col items-center justify-end">
        <div data-compose-heading className="mb-6 flex max-w-full flex-wrap items-center justify-center gap-x-3 gap-y-2 text-center">
          <h2 className="shrink-0 whitespace-nowrap text-2xl font-semibold tracking-tight text-foreground">
            {t('workspace.composeTitle')}
          </h2>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="inline-flex min-w-0 max-w-full items-center justify-center gap-1.5 text-2xl font-semibold tracking-tight text-muted-foreground transition-colors hover:text-foreground"
              >
                <FolderOpen className="h-4 w-4 shrink-0" />
                <span className="min-w-0 max-w-[300px] truncate">
                  {effectiveComposeDirLabel || t('workspace.composeSelectFolder')}
                </span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" side="bottom" className="min-w-[260px]">
              {recentComposeFolders.length > 0 && (
                <>
                  <DropdownMenuLabel className="px-2.5 py-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    {t('workspace.composeRecentFolders')}
                  </DropdownMenuLabel>
                  {recentComposeFolders.map((project) => (
                    <DropdownMenuItem
                      key={project.path}
                      onSelect={() => applyComposeDir(project.path)}
                    >
                      <FolderOpen className="mr-2 h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-sm">{getProjectName(project.path)}</span>
                        <span className="truncate text-xs text-muted-foreground">
                          {truncatePath(project.path)}
                        </span>
                      </span>
                      {effectiveComposeDir === project.path && (
                        <Check className="ml-2 h-4 w-4 shrink-0 text-foreground" />
                      )}
                    </DropdownMenuItem>
                  ))}
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuItem onSelect={() => void handlePickComposeDir()}>
                <FolderSearch className="mr-2 h-4 w-4 shrink-0 text-muted-foreground" />
                <span>{t('workspace.composeBrowseFolders')}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="w-full max-w-3xl">
        <WorkspaceSessionComposer
          hero
          value={composePromptRef.current}
          valueRevision={composePromptRevision}
          onValueChange={handleComposePromptChange}
          recoveryDraftKey={composeRecoveryDraftKey}
          onSubmit={handleCreateNativeConversation}
          placeholder={t('workspace.composePlaceholder')}
          canSubmit={composeHasDraft && !!effectiveComposeDir && !isCreatingNativeSession}
          isSubmitting={isCreatingNativeSession}
          submitLabel={t('workspace.composeSend')}
          loadingLabel={t('common.loading')}
          provider={composeProvider}
          installedSkills={workspaceInstalledSkills}
          onRefreshSkills={refreshWorkspaceInstalledSkills}
          workspaceCommands={workspaceCommands}
          workingDir={effectiveComposeDir}
          searchWorkspaceFiles={searchWorkspaceFiles}
          planModeEnabled={composePlanModeEnabled}
          onPlanModeEnabledChange={setComposePlanModeEnabled}
          routeDraft={composeRouteDraft}
          onRouteDraftChange={handleComposeRouteDraftChange}
          codexInstalled={codexInstalled}
          agyInstalled={agyInstalled}
          opencodeInstalled={opencodeInstalled}
          onLaunchNewSession={handleNewSession}
          secondaryActions={(
            <>
              <MemoryButton memory={sharedMemory} disabled={!effectiveComposeDir || isCreatingNativeSession} />
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex">
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8 rounded-full"
                      aria-label={t('workspace.nativeOpenTerminal')}
                      disabled={isLaunchingComposeTerminal}
                      onClick={() => void handleLaunchComposeTerminal()}
                    >
                      {isLaunchingComposeTerminal ? (
                        <LoaderCircle className="h-4 w-4 animate-spin" />
                      ) : (
                        <Terminal className="h-4 w-4" />
                      )}
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top">{t('workspace.nativeOpenTerminal')}</TooltipContent>
              </Tooltip>
            </>
          )}
          controls={(
            <ComposerControls
              provider={composeProvider}
              envName={currentEnv}
              permMode={permissionMode}
              effort={composeEffort}
              model={composeProvider === 'agy'
                ? effectiveComposeAgyModel
                : composeProvider === 'codex' ? composeCodexModel : null}
              agyModels={agyModels}
              agyModelsLoading={agyModelsLoading}
              environments={environments}
              enabledEnvironments={enabledEnvironments}
              onEnvChange={(value) => void switchEnvironment(value)}
              onPermModeChange={setPermissionMode}
              onEffortChange={setComposeEffort}
              onModelChange={composeProvider === 'codex' ? handleComposeCodexModelChange : handleComposeAgyModelChange}
              onRefreshAgyModels={handleRefreshAgyModels}
            />
          )}
        />
      </div>
      <div className="flex-1" />
    </div>
  );

  const renderHistoryView = () => {
    if (!selectedSession) {
      return null;
    }

    // DSH sessions should never appear in Workspace (backend legacy-only loader + frontend filter).
    // Guard defensively for type narrowing.
    if (selectedSession.source === 'dsh') {
      return null;
    }

    const historyProvider = toNativeProvider(selectedSession.source);
    const historyRouteDraftAvailable = selectedHistorySupportsInline
      && isRouteDraftRowVisible(selectedSession.source);
    const historyRouteResolutionBlocked = isHistoryRouteContinuationBlocked(
      selectedSession.source,
      historyRouteResolutionStatus,
    );

    return (
      <div className="flex h-full min-h-0 flex-col">
        <Suspense fallback={<DetailFallback />}>
          <WorkspaceHistoryErrorBoundary
            key={toSessionKey(selectedSession)}
            message={t('workspace.historyRenderFailed')}
            retryLabel={t('common.retry')}
          >
            <LazyHistoryDetail
              selectedSession={selectedSession}
              quotaRuntimeId={isActive && selectedSession.source === 'agy' ? selectedHistoryNativeRuntimeId : null}
              messages={messages}
              segments={segments}
              activeSegment={activeSegment}
              onActiveSegmentChange={setActiveSegment}
              isLoadingMessages={isLoadingMessages}
              transcriptBackfillState={historyTranscriptBackfillState}
              onTranscriptRetry={() => {
                void handleSelect(selectedSession, { forceHistory: true, readOnly: isSelectedHistoryReadOnly, recordHistory: false });
              }}
              canAddAnnotation={selectedHistorySupportsInline && historyAnnotations.canAddAnnotation}
              annotations={historyAnnotations.annotations}
              onAddAnnotation={selectedHistorySupportsInline ? historyAnnotations.addAnnotation : undefined}
              onUpdateAnnotation={selectedHistorySupportsInline ? historyAnnotations.updateAnnotation : undefined}
              onRemoveAnnotation={selectedHistorySupportsInline ? historyAnnotations.removeAnnotation : undefined}
              onForkTurn={selectedHistorySupportsInline && selectedSession.source === 'claude' ? handleForkHistoryTurn : undefined}
            />
          </WorkspaceHistoryErrorBoundary>
        </Suspense>

        {isSelectedHistoryReadOnly ? (
          <div
            data-ccem-archived-readonly="true"
            className="shrink-0 border-t border-border/40 bg-muted/20 px-4 py-2.5 text-center text-xs text-muted-foreground"
          >
            {t(selectedSession.nativeOnlyReadOnly ? 'navigation.nativeReadOnlyHint' : 'navigation.archivedReadOnlyHint')}
          </div>
        ) : (
        <WorkspaceSessionComposer
          value={historyComposerTextRef.current}
          valueRevision={historyComposerRevision}
          onValueChange={handleHistoryComposerTextChange}
          recoveryDraftKey={recoveryDraftKey('history', selectedSession.source, selectedSession.id)}
          teamSessionKey={toSessionKey(selectedSession)}
          onSubmit={handleContinueHistorySession}
          placeholder={
            historyRouteResolutionStatus === 'resolving'
              ? t('workspace.historyRouterResolving')
              : historyRouteResolutionStatus === 'failed'
                ? t('workspace.historyRouterResolveFailed')
                : selectedHistorySupportsInline
              ? t('workspace.composePlaceholder')
              : t('workspace.historyContinueUnsupported')
          }
          disabled={!selectedHistorySupportsInline || historyRouteResolutionBlocked}
          canSubmit={
            selectedHistorySupportsInline
            && !historyRouteResolutionBlocked
            && historyHasDraft
            && !isResumingHistorySession
          }
          isSubmitting={isResumingHistorySession}
          submitLabel={
            selectedHistorySupportsInline
              ? t('workspace.composeSend')
              : selectedSession.source === 'opencode'
                ? t('workspace.openCodeWeb')
                : t('workspace.composeSend')
          }
          loadingLabel={t('common.loading')}
          provider={historyProvider}
          installedSkills={workspaceInstalledSkills}
          onRefreshSkills={refreshWorkspaceInstalledSkills}
          workspaceCommands={workspaceCommands}
          workingDir={selectedSession.project || null}
          searchWorkspaceFiles={searchWorkspaceFiles}
          planModeEnabled={historyPlanModeEnabled}
          onPlanModeEnabledChange={selectedHistorySupportsInline ? setHistoryPlanModeEnabled : undefined}
          planModeAvailable={selectedHistorySupportsInline}
          routeDraft={historyRouteDraftAvailable ? historyRouteDraft : null}
          onRouteDraftChange={historyRouteDraftAvailable ? updateHistoryRouteDraft : undefined}
          codexInstalled={codexInstalled}
          agyInstalled={agyInstalled}
          opencodeInstalled={opencodeInstalled}
          onLaunchNewSession={handleNewSession}
          annotations={historyAnnotations.pendingAnnotations}
          onUpdateAnnotation={historyAnnotations.updateAnnotation}
          onRemoveAnnotation={historyAnnotations.removeAnnotation}
          onClearAnnotations={historyAnnotations.clearPendingAnnotations}
          onAnnotationsSent={historyAnnotations.markAllSent}
          onAnnotationsRestore={historyAnnotations.restoreAnnotations}
          controls={(
            <ComposerControls
              provider={historyProvider}
              envName={historyEnv}
              permMode={historyPermMode}
              effort={historyEffort}
              model={historyProvider === 'agy'
                ? (historyModel ?? effectiveComposeAgyModel)
                : historyProvider === 'codex' ? historyModel : null}
              agyModels={agyModels}
              agyModelsLoading={agyModelsLoading}
              environments={environments}
              enabledEnvironments={enabledEnvironments}
              environmentLocked={Boolean(historyRouteDraft.restoredSource)}
              onEnvChange={handleHistoryEnvChange}
              onPermModeChange={handleHistoryPermModeChange}
              onEffortChange={handleHistoryEffortChange}
              onModelChange={handleHistoryModelChange}
              onRefreshAgyModels={handleRefreshAgyModels}
            />
          )}
          secondaryActions={(
            <>
              {selectedHistorySupportsInline ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex">
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8 rounded-full"
                        aria-label={t('workspace.nativeOpenTerminal')}
                        onClick={() => {
                          void launchClaudeCode(
                            selectedSession.project || undefined,
                            selectedSession.id,
                            historyProvider as LaunchClient,
                            historyEnv,
                            undefined,
                            historyProvider === 'codex' ? selectedSession.codexIsolated ?? false : null,
                          )
                            .then(() => toast.success(t('workspace.nativeHandoffDone')))
                            .catch(showWorkspaceTerminalLaunchError);
                        }}
                      >
                        <Terminal className="h-4 w-4" />
                      </Button>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="top">{t('workspace.nativeOpenTerminal')}</TooltipContent>
                </Tooltip>
              ) : null}
            </>
          )}
        />
        )}
      </div>
    );
  };

  // handleSelect closes over live session state that changes on every summary
  // refresh; the tree only needs to call the latest one when a row is clicked.
  const handleSelectRef = useRef(handleSelect);
  useLayoutEffect(() => {
    handleSelectRef.current = handleSelect;
  }, [handleSelect]);
  // Leaving for another tab cancels verification. A menu return can reveal
  // the cached transcript again without traversing the stack.
  useEffect(() => {
    const token = optimisticRouteTokenRef.current;
    if (!isActive || workspaceMode !== 'history' || !selectedSession
      || historyRouteResolutionStatus !== 'resolving' || pendingSelectionRollbackRef.current
      || token === null || !navigationCoordinator || navigationCoordinator.isCurrent(token)) return;
    optimisticRouteTokenRef.current = null;
    void handleSelectRef.current(selectedSession, {
      forceHistory: selectedHistoryForceHistoryRef.current,
      readOnly: selectedHistoryReadOnlyRef.current,
      recordHistory: false,
      navigationToken: navigationCoordinator.currentGeneration(),
    });
  }, [isActive, workspaceMode, selectedSession, historyRouteResolutionStatus, navigationCoordinator]);

  const handleProjectTreeSelect = useCallback(
    (...args: Parameters<typeof handleSelect>) => {
      // A session shown in a history pane is focused there, not reopened alone.
      const historyPaneId = toSplitHistoryPaneId(toSessionKey(args[0]));
      if (splitRuntimeIdsRef.current.includes(historyPaneId)) {
        focusSplitPaneWithHistory(historyPaneId);
        setWorkspaceMode('live');
        return Promise.resolve();
      }
      return handleSelectRef.current(...args);
    },
    [focusSplitPaneWithHistory],
  );

  // The leads are fixed rows atop the tree, keeping the live status and
  // selection of a session row; decorations still cover their sessions.
  const treeSessions = useMemo(
    () => withoutSwarmWorkers(withoutLeadSessions(sidebarSessions, leadNotebookKeys), workerKeys, selectedKey),
    [leadNotebookKeys, selectedKey, sidebarSessions, workerKeys],
  );
  const openLeadLink = useCallback((link: string) => {
    void openCcemSessionLink(link);
  }, [openCcemSessionLink]);
  const teamsContext = useMemo<TeamsContextValue>(() => ({
    teams,
    onOpenSessionLink: openLeadLink,
    Flow: TeamFlow,
    composer: { DraftPill: TeamDraftPill, MenuRows: TeamMenuRows },
  }), [openLeadLink, teams]);
  const teamsByLead = useMemo(() => teamsByLeadKey(teams), [teams]);
  const renderTeamBadge = useCallback((sessionKey: string) => {
    const own = teamsByLead.get(sessionKey);
    return own ? <TeamBadge teams={own} onOpenSessionLink={openLeadLink} /> : null;
  }, [openLeadLink, teamsByLead]);
  const canonicalSessionKeys = liveSessionTreeState.canonicalKeyBySessionKey;
  const leadRows = useMemo<LeadRowModel[]>(() => {
    const selected = selectedKey === null ? null : (canonicalSessionKeys[selectedKey] ?? selectedKey);
    return leads.map((lead) => {
      const live = lead.runtimeId ? liveSessionsByRuntimeId[lead.runtimeId] : undefined;
      // A live lead is always merged into sidebarSessions; reusing that row keeps
      // its identity stable across live refreshes, so ProjectTree stays memoized.
      const liveKey = live ? liveSessionSidebarKey(live) : null;
      const session = liveKey
        ? sidebarSessions.find((item) => toSessionKey(item) === liveKey) ?? null
        : null;
      const key = session ? toSessionKey(session) : null;
      return {
        lead,
        session,
        decoration: key ? decorationsBySessionKey[key] : undefined,
        selected: key !== null && (canonicalSessionKeys[key] ?? key) === selected,
        teamBadge: key ? renderTeamBadge(key) : undefined,
      };
    });
  }, [canonicalSessionKeys, decorationsBySessionKey, leads, liveSessionsByRuntimeId, renderTeamBadge, selectedKey, sidebarSessions]);
  const openLeadSession = useCallback(({ lead, session }: LeadRowModel) => {
    if (session) void handleProjectTreeSelect(session);
    else if (lead.link) void openCcemSessionLink(lead.link);
  }, [handleProjectTreeSelect, openCcemSessionLink]);
  // Memoized: ProjectTree is memo'd and re-renders on every new element.
  const leadSidebar = useMemo(() => (
    <LeadRows rows={leadRows} onOpen={openLeadSession} onOpenSessionLink={openLeadLink} />
  ), [leadRows, openLeadLink, openLeadSession]);

  const handleToggleSplitSessionRef = useRef(handleToggleSplitSession);
  handleToggleSplitSessionRef.current = handleToggleSplitSession;
  const handleProjectTreeToggleSplit = useCallback((session: HistorySessionItem) => {
    void handleToggleSplitSessionRef.current(session);
  }, []);

  const remoteAccessEntry = useMemo(() => <RemoteAccessEntry />, []);

  const handleProjectTreeRefresh = useCallback(() => {
    void Promise.all([
      refreshWorkspaceData({
        force: true,
        silent: false,
        includeSelectedConversation: true,
        reloadUnchangedSelection: true,
      }),
      restoreNativeSessions({ restorePersistedSelection: false }),
    ]);
  }, [refreshWorkspaceData, restoreNativeSessions]);

  const handleProjectTreeSaveTitle = useCallback(async (
    session: HistorySessionItem,
    title: string,
  ) => {
    const liveEntries = Object.values(liveSessionsByRuntimeIdRef.current).filter((entry) => (
      entry.session.provider === session.source
      && (
        entry.session.runtime_id === session.id
        || entry.session.provider_session_id === session.id
      )
    ));
    const aliasSessionIds = Array.from(new Set(
      liveEntries
        .flatMap((entry) => [entry.session.runtime_id, entry.session.provider_session_id])
        .filter((id): id is string => Boolean(id?.trim()) && id !== session.id),
    ));
    for (const entry of liveEntries) {
      cancelWorkspaceSessionTitleGeneration(
        titleGenerationRevisionsRef.current,
        entry.session.runtime_id,
      );
    }

    const { revision: displayTitleRevision } = await setSessionTitle(
      session.source,
      session.id,
      title,
      aliasSessionIds,
      true,
      liveEntries.map((entry) => entry.session.runtime_id),
    );
    updateLiveSessionsByRuntimeId((previous) =>
      updateWorkspaceLiveSessionDisplayTitle(
        previous,
        session.source,
        session.id,
        title,
        displayTitleRevision,
      )
    );
  }, [setSessionTitle, updateLiveSessionsByRuntimeId]);

  const handleProjectTreeSaveAnnotation = useCallback(async (
    session: HistorySessionItem,
    annotation: {
      stage?: SessionTaskStage;
      sticker?: SessionStickerId;
      label?: string;
    },
  ) => {
    await setSessionAnnotation(session.source, session.id, annotation);
    invalidateHistoryCache();
    const updateSession = (currentSession: HistorySessionItem): HistorySessionItem =>
        currentSession.source === session.source && currentSession.id === session.id
          ? {
              ...currentSession,
              taskStage: annotation.stage,
              taskSticker: annotation.sticker,
              taskLabel: annotation.label?.trim() || undefined,
            }
          : currentSession;
    replaceSessions(
      sessionsRef.current.map(updateSession)
    );
    setPrecomputedProjectNodes((nodes) => {
      const next = nodes.map((node) => ({
        ...node,
        sessions: node.sessions.map(updateSession),
      }));
      snapshotProjectNodesRef.current = next;
      return next;
    });
  }, [replaceSessions, setSessionAnnotation]);

  const handleProjectTreeSessionsChanged = useCallback(async () => {
    invalidateHistoryCache();
    const snapshot = await fetchWorkspaceOverviewSnapshot(
      WORKSPACE_HISTORY_SESSION_LIMIT,
      true,
    );
    const retained = syncSessionState(snapshot.sessions);
    replacePrecomputedProjectNodes(snapshot.projectNodes, retained);
  }, [replacePrecomputedProjectNodes, syncSessionState]);

  const updateArchivedAt = useCallback((
    targets: HistorySessionItem[],
    archivedAt: number | null,
  ) => {
    setArchivedAtBySessionKey((previous) => {
      const next = new Map(previous);
      for (const session of targets) {
        const key = `${session.source}:${session.id}`;
        if (archivedAt === null) next.delete(key);
        else next.set(key, archivedAt);
      }
      return next;
    });
  }, []);

  const handleArchiveSessions = useCallback(async (targets: HistorySessionItem[]) => {
    if (targets.length === 0) return;
    try {
      await setSessionsArchived(targets, true);
    } catch (error) {
      console.error('Failed to archive sessions:', error);
      toast.error(t('workspace.archiveFailed'));
      return;
    }
    invalidateHistoryCache();
    updateArchivedAt(targets, Date.now());
    toast(t('workspace.archivedCount').replace('{count}', String(targets.length)), {
      duration: 8000,
      action: {
        label: t('workspace.archiveUndo'),
        onClick: () => {
          void setSessionsArchived(targets, null)
            .then(() => {
              updateArchivedAt(targets, null);
              for (const target of targets) {
                navigationCoordinator?.observeSessionUnarchived({
                  source: target.source,
                  codexIsolated: target.source === 'codex' && Boolean(target.codexIsolated),
                  sessionId: target.id,
                });
                if (selectedKeyRef.current === toSessionKey(target)) {
                  setSelectedHistoryReadOnly(false);
                  selectedHistoryForceHistoryRef.current = false;
                }
              }
              return handleProjectTreeSessionsChanged();
            })
            .catch((error) => {
              console.error('Failed to undo archive:', error);
              toast.error(t('workspace.archiveFailed'));
            });
        },
      },
    });
  }, [handleProjectTreeSessionsChanged, navigationCoordinator, t, updateArchivedAt]);

  const handleUnarchiveSession = useCallback(async (session: HistorySessionItem) => {
    await setSessionsArchived([session], false);
    updateArchivedAt([session], null);
    navigationCoordinator?.observeSessionUnarchived({
      source: session.source,
      codexIsolated: session.source === 'codex' && Boolean(session.codexIsolated),
      sessionId: session.id,
    });
    const unarchivedKey = toSessionKey(session);
    if (openedArchivedSessionRef.current && toSessionKey(openedArchivedSessionRef.current) === unarchivedKey) {
      openedArchivedSessionRef.current = { ...openedArchivedSessionRef.current, archived: false };
      replaceSessions(sessionsRef.current.map((candidate) => (
        toSessionKey(candidate) === unarchivedKey
          ? { ...candidate, archived: false }
          : candidate
      )));
    }
    if (selectedKeyRef.current === unarchivedKey) {
      setSelectedHistoryReadOnly(false);
      selectedHistoryForceHistoryRef.current = false;
    }
    await handleProjectTreeSessionsChanged();
  }, [handleProjectTreeSessionsChanged, navigationCoordinator, replaceSessions, updateArchivedAt]);

  const handleOpenArchivedSession = useCallback((session: HistorySessionItem) => {
    const archivedSession: HistorySessionItem = { ...session, archived: true };
    void handleSelectRef.current(archivedSession, {
      forceHistory: true,
      readOnly: true,
      retainSession: true,
    });
  }, []);

  // Register navigation replay bridge so AppLayout's Back/Forward controls can
  // inspect and replay Workspace Compose, Live, History, Archived, and Split targets.
  useEffect(() => {
    if (!navigationBridgeRef) {
      return;
    }

    const findMatchingSplitPane = (target: WorkspaceSessionTarget) => {
      const currentSplitIds = splitRuntimeIdsRef.current;
      const effectiveProviderId = target.providerSessionId
        || navigationCoordinator?.getIdentityCache().findProviderSessionId(
          target.source,
          target.codexIsolated,
          target.runtimeId,
        )
        || null;

      for (const paneId of currentSplitIds) {
        if (isSplitHistoryPaneId(paneId)) {
          const historySession = splitHistorySessionsRef.current[paneId];
          if (historySession && historySessionMatchesTarget(historySession, target, effectiveProviderId)) {
            return { paneId, sessionKey: toSessionKey(historySession) };
          }
          continue;
        }
        // Live pane (including stopped runtime panes still mounted in split view).
        const liveEntry = liveSessionsByRuntimeIdRef.current[paneId];
        if (liveEntry && nativeSessionMatchesTarget(liveEntry.session, target, effectiveProviderId)) {
          const liveItem = toLiveHistorySessionItem(liveEntry);
          return { paneId, sessionKey: liveItem ? toSessionKey(liveItem) : null };
        }
      }
      return null;
    };

    const bridge: WorkspaceNavigationBridge = {
      getCurrentEntry: () => {
        if (workspaceModeRef.current === 'live') {
          const activeId = activeLiveRuntimeIdRef.current;
          if (activeId) {
            const paneEntry = getNavEntryForSplitPane(activeId);
            if (paneEntry) {
              return paneEntry;
            }
          }
        }
        if (workspaceModeRef.current === 'history' && selectedKeyRef.current) {
          const currentSession = sessionsRef.current.find(
            (item) => toSessionKey(item) === selectedKeyRef.current,
          );
          if (currentSession) {
            return createSessionNavEntryFromHistory(currentSession, {
              forceHistory: selectedHistoryForceHistoryRef.current || undefined,
              archived: Boolean(
                currentSession.archived
                || isHiddenByArchive(archivedAtBySessionKeyRef.current, currentSession),
              ),
            });
          }
        }
        return createComposeNavEntry(effectiveComposeDirRef.current);
      },
      activateCompose: (target: WorkspaceComposeTarget, _token: number) => {
        if (splitRuntimeIdsRef.current.length > 0) {
          setSplitRuntimeIds([]);
        }
        onRevealWorkspace?.();
        setWorkspaceMode('compose');
        setSelectedKey(null);
        selectedKeyRef.current = null;
        setActiveLiveRuntimeId(null);
        setSelectedHistoryReadOnly(false);
        selectedHistoryForceHistoryRef.current = false;
        // Preserve existing composePrompt & composeRouteDraft when navigating back/forward to Compose.
        // Explicitly restore `null` workingDir as well so returning to an empty-directory
        // cold-start Compose does not retain a later session's project directory.
        setComposeDir(target.workingDir ?? null);
        setSelectedWorkingDir(target.workingDir ?? null);
      },
      replaySessionSync: (
        target: WorkspaceSessionTarget,
        token: number,
        preTraversalState: NavigationHistoryState,
      ) => {
        if (!navigationCoordinator) {
          return null;
        }
        const optimistic = resolveWorkspaceSessionOptimisticTarget(target, {
          isSplitViewActive: () => isSplitViewShown(
            splitRuntimeIdsRef.current,
            activeLiveRuntimeIdRef.current,
          ),
          findMatchingSplitPaneId: findMatchingSplitPane,
          getLiveSessions: () => Object.values(liveSessionsByRuntimeIdRef.current).map((e) => e.session),
          canRestoreLive: canRestoreWorkspaceLiveSession,
          getLoadedHistorySessions: () => sessionsRef.current,
          getCachedConversationDetail,
          isLocallyArchived: (session) => isHiddenByArchive(archivedAtBySessionKeyRef.current, session),
          isArchiveOverlayLoaded: () => archiveOverlayLoadedRef.current,
          lookupCachedProviderSessionId: (source, codexIsolated, runtimeId) =>
            navigationCoordinator.getIdentityCache().findProviderSessionId(source, codexIsolated, runtimeId),
        });
        if (!optimistic) {
          return null;
        }

        // Capture pre-traversal UI snapshot synchronously before mutating UI
        // so any canceled background SWR downgrade cleanly restores the prior view.
        const preOptimisticSnapshot: PendingSelectionSnapshot = {
          workspaceMode: workspaceModeRef.current,
          selectedKey: selectedKeyRef.current,
          activeLiveRuntimeId: activeLiveRuntimeIdRef.current,
          messages: historyDiagnosticsRef.current.messages,
          segments: segmentsRef.current,
          historyEvents: historyDiagnosticsRef.current.historyEvents,
          activeSegment: activeSegmentRef.current,
          historyRouteResolutionStatus: historyRouteResolutionStatusRef.current,
          historyRouteDraft: historyRouteDraftRef.current,
          selectedHistoryReadOnly: selectedHistoryReadOnlyRef.current,
          selectedHistoryForceHistory: selectedHistoryForceHistoryRef.current,
          isLoadingMessages: isLoadingMessagesRef.current,
          historyTranscriptBackfillState: historyTranscriptBackfillStateRef.current,
          openedArchivedSession: openedArchivedSessionRef.current,
        };

        const previousSplit = splitRuntimeIdsRef.current;
        const rollback = () => {
          restoreSelection(preOptimisticSnapshot);
          if (previousSplit.length) setSplitRuntimeIds(previousSplit);
        };
        const runAuthoritativeRevalidate = async () => {
          const resolved = await resolveWorkspaceSessionReplayTarget(target, token, {
            isCurrent: (t) => navigationCoordinator.isCurrent(t),
            isSplitViewActive: () => isSplitViewShown(
              splitRuntimeIdsRef.current,
              activeLiveRuntimeIdRef.current,
            ),
            findMatchingSplitPaneId: findMatchingSplitPane,
            getLiveSessions: () => Object.values(liveSessionsByRuntimeIdRef.current).map((e) => e.session),
            canRestoreLive: canRestoreWorkspaceLiveSession,
            getLoadedHistorySessions: () => sessionsRef.current,
            isLocallyArchived: (session) => isHiddenByArchive(archivedAtBySessionKeyRef.current, session),
            isArchiveOverlayLoaded: () => archiveOverlayLoadedRef.current,
            lookupCachedProviderSessionId: (source, codexIsolated, runtimeId) =>
              navigationCoordinator.getIdentityCache().findProviderSessionId(source, codexIsolated, runtimeId),
            observeNativeSummaries: (summaries) => navigationCoordinator.observeNativeSummaries(summaries),
            listNativeSessions: () => fetchAuthoritativeNativeSessions(() => navigationCoordinator.isCurrent(token)),
            fetchFullOverviewSnapshot: () => fetchWorkspaceOverviewSnapshot(0, true),
            getArchivedSessions,
            fetchConversationDetail,
            normalizeError: normalizeHistoryError,
          });
          if (resolved.kind === 'stale' || !navigationCoordinator.isCurrent(token)) {
            return { status: 'stale' as const };
          }
          if (resolved.kind === 'not_found') {
            if (optimistic.kind === 'history') {
              deleteCachedConversationDetail(optimistic.session);
            }
            return { status: 'not_found' as const };
          }
          if (resolved.kind === 'error') {
            return { status: 'error' as const, error: resolved.error };
          }
          if (resolved.kind === 'split_pane') {
            return { status: 'applied' as const };
          }
          if (resolved.kind === 'live') {
            if (
              optimistic.kind !== 'live'
              || optimistic.session.runtime_id !== resolved.session.runtime_id
            ) {
              onRevealWorkspace?.();
              if (splitRuntimeIdsRef.current.length > 0) {
                setSplitRuntimeIds([]);
              }
              selectNativeSessionSummary(resolved.session, { recordHistory: false, navigationToken: token });
            }
            return {
              status: 'applied' as const,
              enrichedEntry: createSessionNavEntryFromNative(resolved.session),
            };
          }

          // Commit the verified route, browser runtime and event backfill
          // through the same selection path as a direct history click.
          await handleSelectRef.current(resolved.session, {
            forceHistory: Boolean(target.forceHistory || resolved.isArchived),
            skipLiveCheck: true,
            retainSession: true,
            nativeHistorySession: resolved.nativeHistorySession,
            recordHistory: false,
            navigationToken: token,
            readOnly: resolved.readOnly,
            prefetchedDetail: resolved.prefetchedDetail,
            rollbackSnapshotOverride: preOptimisticSnapshot,
            onRollback: () => {
              navigationCoordinator.restoreState(preTraversalState);
            },
          });
          if (!navigationCoordinator.isCurrent(token)) {
            return { status: 'stale' as const };
          }
          return {
            status: 'applied' as const,
            enrichedEntry: createSessionNavEntryFromHistory(resolved.session, {
              runtimeId: resolved.nativeHistorySession?.runtime_id ?? null,
              providerSessionId: resolved.nativeHistorySession?.provider_session_id ?? resolved.session.id,
              forceHistory: target.forceHistory || resolved.isArchived ? true : undefined,
              archived: resolved.isArchived,
            }),
          };
        };

        if (optimistic.kind === 'split_pane') {
          onRevealWorkspace?.();
          focusSplitPane(optimistic.paneId);
          setWorkspaceMode('live');
          return { status: 'applied' as const };
        }

        if (optimistic.kind === 'live') {
          onRevealWorkspace?.();
          if (splitRuntimeIdsRef.current.length > 0) {
            setSplitRuntimeIds([]);
          }
          selectNativeSessionSummary(optimistic.session, { recordHistory: false, navigationToken: token });
          return {
            status: 'applied' as const,
            enrichedEntry: createSessionNavEntryFromNative(optimistic.session),
            rollback,
            backgroundVerify: runAuthoritativeRevalidate,
          };
        }

        // Render the cached transcript before starting background verification.
        onRevealWorkspace?.();
        if (splitRuntimeIdsRef.current.length > 0) {
          setSplitRuntimeIds([]);
        }
        const historyKey = toSessionKey(optimistic.session);
        conversationRequestSeqRef.current += 1;
        conversationLoadAbortRef.current?.abort();
        historySelectionRequestSeqRef.current += 1;
        pendingSelectionRollbackRef.current = null;
        selectedKeyRef.current = historyKey;
        setSelectedKey(historyKey);
        if (
          optimistic.isArchived
          || !sessionsRef.current.some((candidate) => toSessionKey(candidate) === historyKey)
        ) {
          openedArchivedSessionRef.current = optimistic.session;
          replaceSessions(sessionsRef.current);
        }
        setSelectedHistoryNativeRuntimeId(null);
        setSelectedHistoryReadOnly(optimistic.readOnly);
        selectedHistoryForceHistoryRef.current = Boolean(target.forceHistory || optimistic.isArchived);
        optimisticRouteTokenRef.current = token;
        updateHistoryRouteResolutionStatus(optimistic.session.source === 'claude' ? 'resolving' : 'ready');
        const explicitChoice = readHistoryRouteDraft(
          window.localStorage,
          historyRouteDraftKey(optimistic.session),
        );
        updateHistoryRouteDraftState(explicitChoice ?? createComposerRouteDraft());
        setWorkspaceMode('history');
        setMessages(optimistic.cachedDetail.messages);
        setSegments(optimistic.cachedDetail.segments);
        setHistoryEvents([]);
        setHistoryTranscriptBackfillState('idle');
        setActiveSegment(null);
        loadedConversationVersionRef.current = toLoadedHistorySessionVersion(optimistic.session);
        updateIsLoadingMessages(false);

        return {
          status: 'applied' as const,
          enrichedEntry: createSessionNavEntryFromHistory(optimistic.session, {
            runtimeId: target.runtimeId,
            providerSessionId: optimistic.session.id,
            forceHistory: target.forceHistory || optimistic.isArchived ? true : undefined,
            archived: optimistic.isArchived,
          }),
          rollback,
          backgroundVerify: runAuthoritativeRevalidate,
        };
      },
      replaySession: async (target: WorkspaceSessionTarget, token: number) => {
        if (!navigationCoordinator) {
          return { status: 'not_found' };
        }
        const resolved = await resolveWorkspaceSessionReplayTarget(target, token, {
          isCurrent: (t) => navigationCoordinator.isCurrent(t),
          isSplitViewActive: () => isSplitViewShown(
            splitRuntimeIdsRef.current,
            activeLiveRuntimeIdRef.current,
          ),
          findMatchingSplitPaneId: findMatchingSplitPane,
          getLiveSessions: () => Object.values(liveSessionsByRuntimeIdRef.current).map((e) => e.session),
          canRestoreLive: canRestoreWorkspaceLiveSession,
          getLoadedHistorySessions: () => sessionsRef.current,
          isLocallyArchived: (session) => isHiddenByArchive(archivedAtBySessionKeyRef.current, session),
          isArchiveOverlayLoaded: () => archiveOverlayLoadedRef.current,
          lookupCachedProviderSessionId: (source, codexIsolated, runtimeId) =>
            navigationCoordinator.getIdentityCache().findProviderSessionId(source, codexIsolated, runtimeId),
          observeNativeSummaries: (summaries) => navigationCoordinator.observeNativeSummaries(summaries),
          listNativeSessions: () => fetchAuthoritativeNativeSessions(() => navigationCoordinator.isCurrent(token)),
          fetchFullOverviewSnapshot: () => fetchWorkspaceOverviewSnapshot(0, true),
          getArchivedSessions,
          fetchConversationDetail,
          normalizeError: normalizeHistoryError,
        });

        if (resolved.kind === 'stale' || !navigationCoordinator.isCurrent(token)) {
          return { status: 'stale' };
        }
        if (resolved.kind === 'not_found') {
          return { status: 'not_found' };
        }
        if (resolved.kind === 'error') {
          return { status: 'error', error: resolved.error };
        }

        if (resolved.kind === 'split_pane') {
          onRevealWorkspace?.();
          focusSplitPane(resolved.paneId);
          setWorkspaceMode('live');
          return { status: 'applied' };
        }

        if (resolved.kind === 'live') {
          onRevealWorkspace?.();
          if (splitRuntimeIdsRef.current.length > 0) {
            setSplitRuntimeIds([]);
          }
          selectNativeSessionSummary(resolved.session, { recordHistory: false, navigationToken: token });
          return {
            status: 'applied',
            enrichedEntry: createSessionNavEntryFromNative(resolved.session),
          };
        }

        // resolved.kind === 'history' (covers normal, >240 older, and archived read-only sessions)
        onRevealWorkspace?.();
        if (splitRuntimeIdsRef.current.length > 0) {
          setSplitRuntimeIds([]);
        }
        await handleSelectRef.current(resolved.session, {
          forceHistory: Boolean(target.forceHistory || resolved.isArchived),
          skipLiveCheck: true,
          retainSession: true,
          nativeHistorySession: resolved.nativeHistorySession,
          recordHistory: false,
          navigationToken: token,
          readOnly: resolved.readOnly,
          prefetchedDetail: resolved.prefetchedDetail,
        });
        if (!navigationCoordinator.isCurrent(token)) {
          return { status: 'stale' };
        }
        return {
          status: 'applied',
          enrichedEntry: createSessionNavEntryFromHistory(resolved.session, {
            runtimeId: resolved.nativeHistorySession?.runtime_id ?? null,
            providerSessionId: resolved.nativeHistorySession?.provider_session_id ?? resolved.session.id,
            forceHistory: target.forceHistory || resolved.isArchived ? true : undefined,
            archived: resolved.isArchived,
          }),
        };
      },
    };

    navigationBridgeRef.current = bridge;
    return () => {
      if (navigationBridgeRef.current === bridge) {
        navigationBridgeRef.current = null;
      }
    };
  }, [
    fetchAuthoritativeNativeSessions,
    focusSplitPane,
    getNavEntryForSplitPane,
    loadConversation,
    navigationBridgeRef,
    navigationCoordinator,
    onRevealWorkspace,
    replaceSessions,
    restoreSelection,
    selectNativeSessionSummary,
    setSelectedWorkingDir,
    updateHistoryRouteDraftState,
    updateHistoryRouteResolutionStatus,
    updateIsLoadingMessages,
  ]);

  const handleProjectTreeNewSession = useCallback(() => {
    void handleNewSession(launchClient);
  }, [handleNewSession, launchClient]);

  const handleToggleSidebar = useCallback(() => {
    setWorkspaceSidebarCollapsed((prev) => !prev);
  }, []);

  const handleGlobalSearchSelectSession = useCallback(
    (...args: Parameters<typeof handleSelect>) => handleSelectRef.current(...args),
    [],
  );

  if (isLoadingEnvs || isLoadingStats) {
    return <WorkspaceSkeleton />;
  }

  return (
    <WorkspaceSidePanelContext.Provider value={userSidePanel}>
    <WorkspaceFileLinkContext.Provider value={fileLinkTarget}>
    <WorkspaceSessionLinkContext.Provider value={sessionLinkTarget}>
    <TeamsContext.Provider value={teamsContext}>
    <div className="flex h-full flex-col">
      <div
        ref={browserLayoutRef}
        data-ccem-workspace-browser-layout={sidePanelOpen ? 'shell-browser-split' : 'workspace'}
        className="flex min-h-0 flex-1 overflow-hidden"
      >
        <div
          ref={workspaceColumnRef}
          data-ccem-workspace-column="true"
          className="mx-3 mb-3 flex min-h-0 min-w-0 flex-1 flex-col"
          style={sidePanelMotion ? { flex: `0 0 ${sidePanelMotion.column}px` } : undefined}
        >
          <WorkspaceStatusStrip
            onNavigate={onNavigate}
            onOpenSearch={handleOpenSearchShortcut}
            browserOpen={sidePanelOpen && !sidePanelClosing}
            onToggleBrowser={browserWorkspaceReady && !isSplitView ? () => toggleSidePanel(skillsContext.workingDir, workspaceReviewModel?.changedFiles.length ?? 0) : undefined}
            hideReview={isSplitView}
            envContext={statusStripEnvContext}
            activeRuntimeId={
              workspaceMode === 'live' && activeLiveEntry?.session.provider === 'claude'
                ? activeLiveRuntimeId
                : null
            }
            onNavigateEnvironments={handleNavigateEnvironments}
            sidebarCollapsed={workspaceSidebarCollapsed}
            onToggleSidebar={handleToggleSidebar}
            onNewSession={handleProjectTreeNewSession}
            remoteAccessEntry={remoteAccessEntry}
          />

          <div
            data-ccem-workspace-shell="true"
            className="workspace-main-container flex min-h-0 min-w-0 flex-1 overflow-hidden"
          >
            <WorkspaceProjectTree
              sessions={treeSessions}
              headerEntry={leadSidebar}
              focusedProjectPath={skillsWorkingDir}
              precomputedProjectNodes={precomputedProjectNodes}
              environmentByName={environmentByName}
              decorationsBySessionKey={decorationsBySessionKey}
              canonicalKeyBySessionKey={liveSessionTreeState.canonicalKeyBySessionKey}
              activeSessionKeys={liveSessionTreeState.activeSessionKeys}
              parentKeyBySessionKey={treeParentKeys}
              renderSessionBadge={renderTeamBadge}
              isLoading={isLoadingSessions}
              isRefreshing={isRefreshing}
              selectedKey={selectedKey}
              onSelect={handleProjectTreeSelect}
              splitSessionKeys={splitSessionKeys}
              onToggleSplit={handleProjectTreeToggleSplit}
              onRefresh={handleProjectTreeRefresh}
              onSaveTitle={handleProjectTreeSaveTitle}
              onSaveAnnotation={handleProjectTreeSaveAnnotation}
              onArchiveSessions={handleArchiveSessions}
              onLoadArchivedSessions={getArchivedSessions}
              onUnarchiveSession={handleUnarchiveSession}
              onOpenArchivedSession={handleOpenArchivedSession}
              onSessionsChanged={handleProjectTreeSessionsChanged}
              onCreateForProject={handleCreateForProject}
              onNewSession={handleProjectTreeNewSession}
              width={workspaceSidebarWidth}
              collapsed={workspaceSidebarCollapsed}
              onResizeStart={handleWorkspaceSidebarResizeStart}
            />

            <div className="workspace-reading-surface relative flex min-w-0 flex-1 flex-col overflow-hidden">
              {shouldRenderWorkspaceReview && (workspaceReviewOpen || sidePanelDetailOpen) && workspaceReviewModel ? (
                <Suspense fallback={null}>
                  <LazyWorkspaceReviewPopover
                    key={`${workspaceReviewSession.runtime_id}:${workspaceReviewSession.project_dir}`}
                    session={workspaceReviewSession}
                    model={workspaceReviewModel}
                    gitSnapshot={workspaceGitSnapshot}
                    isOpen={workspaceReviewOpen}
                    isRefreshingGit={isRefreshingWorkspaceGitSnapshot}
                    onOpenChange={setWorkspaceReviewOpen}
                    onRefreshGit={() => void refreshWorkspaceGitSnapshot()}
                    onLoadDiff={(filePath, options) => getWorkspaceFileDiff(workspaceReviewWorkingDir || '', filePath, options?.committed)}
                    onLoadMediaPreview={(filePath) => getWorkspaceMediaPreview(workspaceReviewWorkingDir || '', filePath)}
                    isLive={workspaceMode !== 'history'}
                    onLoadSubagents={
                      (workspaceReviewSession.provider === 'claude' || workspaceReviewSession.provider === 'agy')
                      && workspaceReviewSession.provider_session_id
                        ? (detailAgentId) =>
                            getSessionSubagents(
                              workspaceReviewSession.provider_session_id!,
                              workspaceReviewSession.provider,
                              detailAgentId,
                            )
                        : undefined
                    }
                  />
                </Suspense>
              ) : null}

              {workspaceMode === 'history' && selectedSession
                ? renderHistoryView()
                : workspaceMode === 'compose' || (workspaceMode === 'live' && !activeLiveEntry && !isSplitView)
                  ? renderComposeView()
                  : null}

              {liveViews.length > 0 || isSplitView ? (
                <div
                  ref={splitGridRef}
                  data-ccem-split-view={isSplitView ? splitRuntimeIds.length : undefined}
                  style={isSplitView ? {
                    gridTemplateColumns: `repeat(${splitGrid.columns}, minmax(0, 1fr))`,
                    gridTemplateRows: `repeat(${splitGrid.rows}, minmax(0, 1fr))`,
                  } : undefined}
                  className={cn(
                    'relative min-h-0 flex-1 overflow-hidden',
                    isSplitView ? 'workspace-split-grid grid' : workspaceMode === 'live' && activeLiveEntry ? 'block' : 'hidden',
                  )}
                >
                  {liveViews.map((entry) => {
                    const runtimeId = entry.session.runtime_id;
                    const isActiveLiveEntry = workspaceMode === 'live'
                      && activeLiveEntry?.session.runtime_id === runtimeId;
                    const splitIndex = isSplitView ? splitRuntimeIds.indexOf(runtimeId) : -1;
                    const isSplitPane = splitIndex >= 0;
                    const entrySkillsContextKey = toSkillsContextKey({
                      workingDir: entry.session.project_dir || null,
                      provider: entry.session.provider,
                      codexIsolated: entry.session.provider === 'codex' ? entry.session.codex_isolated ?? false : null,
                    });
                    const entryInstalledSkills = resolvePaneInstalledSkills(
                      isSplitPane,
                      skillsByContextKey,
                      entrySkillsContextKey,
                      activeSkillsContextKey,
                      workspaceInstalledSkills,
                      workspaceSkillsContextKey,
                    );
                    const entryWorkspaceCommands = (isSplitPane ? commandsByContextKey[entrySkillsContextKey] : undefined)
                      ?? (entrySkillsContextKey === activeSkillsContextKey
                        && (workspaceCommandsContextKey === null
                          || workspaceCommandsContextKey === entrySkillsContextKey)
                        ? workspaceCommands
                        : EMPTY_WORKSPACE_COMMANDS);
                    const isEntryArchived = isLiveSessionArchived(archivedAtBySessionKey, entry.session);
                    // Keep one stable element tree per entry so switching
                    // between single and split layouts never remounts a view.
                    return (
                      <div
                        key={runtimeId}
                        data-ccem-split-pane={isSplitPane ? runtimeId : undefined}
                        data-ccem-split-pane-focused={isSplitPane && isActiveLiveEntry ? 'true' : undefined}
                        style={isSplitPane ? { order: splitIndex } : undefined}
                        onPointerDownCapture={isSplitPane && !isActiveLiveEntry
                          ? (event) => {
                              if (event.button !== 0) return;
                              focusSplitPaneWithHistory(runtimeId);
                            }
                          : undefined}
                        onFocusCapture={isSplitPane && !isActiveLiveEntry
                          ? () => focusSplitPaneWithHistory(runtimeId)
                          : undefined}
                        className={cn(
                          'min-h-0',
                          isSplitPane
                            ? 'workspace-split-pane group/split-pane relative flex min-w-0 flex-col overflow-hidden'
                            : cn('absolute inset-0', isActiveLiveEntry ? 'flex flex-col' : 'hidden'),
                        )}
                      >
                        {isSplitPane
                          ? renderSplitPaneHeader(
                            runtimeId,
                            toLiveHistorySessionItem(entry)?.display
                              || entry.session.display_title
                              || entry.session.project_dir,
                            entry.session.project_dir,
                            isActiveLiveEntry,
                          )
                          : null}
                        <div className="relative min-h-0 flex-1">
                        <WorkspaceNativeSessionView
                          session={entry.session}
                          initialPrompt={entry.initialPrompt}
                          initialImages={entry.initialImages}
                          initialAnnotations={entry.initialAnnotations}
                          seedMessages={entry.seedMessages}
                          installedSkills={entryInstalledSkills}
                          onRefreshSkills={handleRefreshNativeSessionSkills}
                          workspaceCommands={entryWorkspaceCommands}
                          isVisible={isActive && (isActiveLiveEntry || isSplitPane)}
                          isFocused={isActive && isActiveLiveEntry}
                          compact={isSplitPane}
                          readOnly={isEntryArchived}
                          onResumeTerminal={isSplitPane && !isEntryArchived ? resumeSplitPaneHandlers[runtimeId] : undefined}
                          onSessionUpdate={handleLiveSessionUpdate}
                          onRetainView={retainView}
                          codexInstalled={codexInstalled}
                          agyInstalled={agyInstalled}
                          opencodeInstalled={opencodeInstalled}
                          agyModels={agyModels}
                          agyModelsLoading={agyModelsLoading}
                          onRefreshAgyModels={handleRefreshAgyModels}
                          onLaunchNewSession={handleNewSession}
                          onForkTurnRequest={openForkTurn}
                          waitsForTeam={leadWaits(teams, `${entry.session.provider}:${runtimeId}`)}
                          startedNextStepChildKeys={startedNextStepChildKeys}
                          onStartNextStepSession={handleStartNextStepSession}
                          onOpenSessionKey={handleOpenSessionKey}
                          onNavigateEnvironments={handleNavigateEnvironments}
                          onNavigateChatApp={handleNavigateChatApp}
                          onStartNew={handleLiveStartNew}
                          reviewWorkingDir={
                            historyCwdByProviderSessionId.get(entry.session.provider_session_id ?? '')
                              || entry.session.project_dir
                          }
                      />
                        </div>
                      </div>
                    );
                  })}
                  {isSplitView ? splitRuntimeIds.map((paneId, index) => {
                    const historySession = isSplitHistoryPaneId(paneId) ? splitHistorySessions[paneId] : null;
                    if (!historySession) return null;
                    const isFocusedPane = activeLiveRuntimeId === paneId;
                    return (
                      <div
                        key={paneId}
                        data-ccem-split-pane={paneId}
                        data-ccem-split-pane-focused={isFocusedPane ? 'true' : undefined}
                        style={{ order: index }}
                        onPointerDownCapture={isFocusedPane ? undefined : (event) => {
                          if (event.button !== 0) return;
                          focusSplitPaneWithHistory(paneId);
                        }}
                        onFocusCapture={isFocusedPane ? undefined : () => focusSplitPaneWithHistory(paneId)}
                        className="workspace-split-pane group/split-pane relative flex min-h-0 min-w-0 flex-col overflow-hidden"
                      >
                        {renderSplitPaneHeader(
                          paneId,
                          getHistorySessionDisplay(historySession, t('history.untitledSession')),
                          historySession.project,
                          isFocusedPane,
                        )}
                        <div className="relative min-h-0 flex-1">
                          <WorkspaceSplitHistoryPane
                            session={historySession}
                            initialControls={splitHistoryPaneControls[paneId]}
                            readOnly={Boolean(historySession.nativeOnlyReadOnly || historySession.archived) || isHiddenByArchive(archivedAtBySessionKey, historySession)}
                            agyModels={agyModels}
                            agyModelsLoading={agyModelsLoading}
                            onRefreshAgyModels={handleRefreshAgyModels}
                            onResume={resumeHistoryPaneHandlers[paneId]}
                          />
                        </div>
                      </div>
                    );
                  }) : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>

        <WorkspaceSidePanel
          controller={userSidePanel}
          width={sidePanelWidth}
          motion={sidePanelMotion}
          onResizeStart={handleBrowserPanelResizeStart}
          onSelectBrowser={() => selectActiveBrowser(skillsContext.workingDir)}
          onCloseBrowser={browserPanelOpen ? () => closeBrowserPage(workspaceReviewModel?.changedFiles.length ?? 0) : undefined}
          changeCount={workspaceReviewModel?.changedFiles.length}
        >
        {Object.entries(browserTargetBySessionId).map(([sessionId, target]) => {
          if (!target) return null;
          const isPanelActive = sessionId === activeBrowserSessionId
            && isBrowserPanelTargetVisible(target)
            && sidePanel.tab === 'browser';
          const panelAgentSessionId = sessionId === activeBrowserSessionId
            ? activeBrowserAgentSessionId ?? undefined
            : undefined;
          const panelKey = String(target.instanceId);
          const panelProps = {
            sessionId: target.surfaceSessionId,
            defaultUrl: target.initialUrl,
            presentationRevision: browserPresentationRevision,
            isActiveSurface: isPanelActive,
            surfaceOccluded: browserSurfaceOccluded || !isPanelActive,
            surfaceHidden: browserSurfaceHidden || !isPanelActive,
            className: 'h-full w-full',
            onResizeStart: handleBrowserPanelResizeStart,
            onHostShortcut: handleBrowserSurfaceHostShortcut,
            onReopen: (url: string | null) => {
              updateBrowserPanelTargets((previous) => renewBrowserPanelTarget(
                previous, sessionId, url, () => browserPanelInstanceSeqRef.current += 1,
              ));
            },
          };

          return (
            <div
              key={panelKey}
              data-ccem-browser-panel-owner={sessionId}
              data-ccem-browser-panel-instance={target.instanceId}
              className={cn(
                'min-h-0 flex-1 flex-col',
                isPanelActive ? 'flex' : 'hidden',
              )}

            >
              <BrowserPanel
                key={panelKey}
                {...target}
                {...panelProps}
                agentSessionId={panelAgentSessionId}
                onAgentStatus={(status) => browserActivation.status(sessionId, status)}
              />
            </div>
          );
        })}
        </WorkspaceSidePanel>
      </div>

      {sharedMemory.dialog}
      <WorkspaceForkDialog
        open={forkDialog !== null}
        target={forkDialog?.target ?? null}
        submitting={isForkingTurn}
        onOpenChange={(next) => {
          if (!next) {
            closeForkTurnDialog();
          }
        }}
        onSubmit={(firstPrompt) => {
          const forkToken = navigationCoordinator?.currentGeneration() ?? 0;
          let createdSummary: NativeSessionSummary | null = null;
          void runForkFromTurn(firstPrompt, {
            isStillCurrent: () => !navigationCoordinator || navigationCoordinator.isCurrent(forkToken),
            onSummary: (summary) => { createdSummary = summary; },
          }).then(() => {
            if (
              createdSummary
              && (!navigationCoordinator || navigationCoordinator.isCurrent(forkToken))
            ) {
              setSelectedHistoryReadOnly(false);
              navigationCoordinator?.recordNavigation(createSessionNavEntryFromNative(createdSummary));
            }
          });
        }}
      />

      <WorkspaceGlobalSearch
        sessions={sessions}
        isOpen={isGlobalSearchOpen}
        onOpenChange={setIsGlobalSearchOpen}
        onSelectSession={handleGlobalSearchSelectSession}
        onSelectProject={handleCreateForProject}
      />

      <WorkspaceCodexModelMigrationDialog
        open={codexModelMigrationWarning !== null}
        warning={codexModelMigrationWarning}
        onCancel={() => settleCodexModelMigrationDecision(false)}
        onContinue={() => settleCodexModelMigrationDecision(true)}
      />
      <ClaudeRuntimeRequiredDialog open={claudeRuntimeRequired} onOpenChange={setClaudeRuntimeRequired} />
      <AgyAuthRequiredDialog open={agyAuthRequired} onOpenChange={setAgyAuthRequired} />
    </div>
    </TeamsContext.Provider>
    </WorkspaceSessionLinkContext.Provider>
    </WorkspaceFileLinkContext.Provider>
    </WorkspaceSidePanelContext.Provider>
  );
}
