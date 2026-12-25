import { isForkableProviderMessageUuid } from './transcriptIdentity';
import {
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Undo2,
  Check,
  ClipboardList,
  Layers3,
  LoaderCircle,
  MessageSquareQuote,
  Share2,
  ShieldAlert,
  Square,
  SquarePen,
  Terminal,
} from '@/lib/lucide-react';
import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  memo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { toast } from 'sonner';
import { isRecoveringWebcontent, registerWebcontentSessionSample } from '@/lib/webcontentRecovery';
import { isAgyAuthRequiredError, loginAgyAccount } from '@/lib/agy-runtime';
import { resolveCodexEffortLevels, useCodexModels } from '@/hooks/useCodexModels';
import { readRecoveryDraft, recoveryDraftKey } from '@/lib/recoveryDrafts';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useTauriCommands } from '@/hooks/useTauriCommands';
import type {
  InteractivePromptAnnotation,
  InteractiveToolPrompt,
  NativePromptImageInput,
  NativeSessionSummary,
  ReplayBatch,
  SessionEventRecord,
  SessionPromptAnnotation,
  SessionPromptImage,
  WorkspaceCommand,
  WorkspaceGitSnapshot,
  WorkspaceRecentFile,
  ToolQuestionPrompt,
} from '@/lib/tauri-ipc';
import { cn } from '@/lib/utils';
import { scheduleAfterFirstPaint } from '@/lib/idle';
import { MarkdownRenderer } from '@/components/history/MarkdownRenderer';
import { ccemMotion, clearMotionProps, gsap, shouldReduceMotion, useGSAP } from '@/lib/gsapMotion';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useLocale } from '@/locales';
import { useAppStore } from '@/store';
import type { InstalledSkill, LaunchClient } from '@/store';
import type { PermissionModeName } from '@ccem/core/browser';

/** Keyboard keys whose default action scrolls the transcript upward. */
const SCROLL_UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home']);

function isNearBottom(container: HTMLElement): boolean {
  return container.scrollHeight - container.clientHeight - container.scrollTop <= 48;
}

function scrollToLatest(container: HTMLElement) {
  container.scrollTo({ top: container.scrollHeight, left: 0 });
}
import type {
  ConversationMessageData,
} from '@/features/conversations/types';
import {
  buildComposerPromptPreview,
  buildComposerPromptText,
  extractComposerImagePayloads,
  type ComposerAttachment,
  type ComposerSubmitPayload,
} from './composerAttachments';
import { WorkspaceTranscriptList } from './WorkspaceTranscriptList';
import { useScrollLayerSwapGuard } from './useScrollLayerSwapGuard';
import {
  attachTranscriptResizeCompensator,
  isTranscriptUserScrollIntervention,
} from './workspaceTranscriptScrollControl';
import { COMPOSER_DELIVERY_UNCERTAIN_TOAST_ID, nativeComposerFailureResult, type ComposerSubmitResult } from './composerSubmissionResult';
import { getWorkspaceForkTurnPreview } from './WorkspaceForkDialog';
import { shouldPreserveRestoredReadingPosition } from './workspaceTranscriptTopWindowing';
import {
  WorkspaceSessionComposer,
  type ComposerQueuedMessage,
} from './WorkspaceSessionComposer';
import { playComposerLaunchTransition } from './composerLaunchTransition';
import {
  ComposerControls,
  normalizePermissionModeName,
  providerDisplayName,
} from './ComposerControls';
import type { EffortLevel } from './ComposerControls';
import {
  extractAttentionState,
  isAttentionRelevantEvent,
  getPlanExitPrimaryReply,
  isPlanExitApprovalText,
  type NativeSessionAttentionState,
} from './workspaceNativeAttention';
import {
  selectNativeSessionProcessing,
  supportsManagedInputQueue,
} from './workspaceNativeSessionProjection';
import {
  partitionNativeQueuedPromptPresentation,
  reconcileNativeQueuedPrompts,
} from './workspaceNativeQueueProjection';
import {
  clampEffortToSupportedLevels,
  normalizeEffortForProvider,
} from './workspaceSessionPreferences';
import {
  resolveAgyEffortLevels,
  resolveAgyModelsForControl,
  type AgyModelCatalogItem,
} from '@/lib/agy-runtime';
import { resolveWorkspaceRuntimePlanMode } from './workspaceRuntimePlanMode';
import {
  deriveNativeFileCheckpoints,
  isUserPromptCheckpointEvent,
  mapCheckpointsToUserPromptMessages,
  type NativeFileCheckpoint,
} from './workspaceNativeCheckpoints';
import {
  buildWorkspaceCronAgentPrompt,
  isWorkspaceCronCommand,
} from './workspaceCronCommand';
import {
  appendSessionEvents,
  buildBaseMessages,
  createInitialLocalUserPrompts,
  deriveTranscriptAppend,
  deriveTranscriptReset,
  finalizeTranscriptMessages,
  filterConfirmedLocalUserPrompts,
  RAW_TAIL_LIMIT,
  rebaseTranscriptHead,
  pruneRawEventTail,
  replayBatchCoversAvailableSequenceRange,
  selectEventAppendRange,
  selectTranscriptAppendEvents,
  sessionEventsNeedSummaryRefresh,
  shouldTreatNativeSessionAsProcessing,
  splitLocalUserPromptsForReplay,
  stabilizeMessageRefs,
  type LocalUserPrompt,
  type TranscriptDerivationState,
} from './workspaceEventTranscript';
import { memoizeReplayUpdater, usePruneConfirmedLocalUserPrompts } from './workspaceReplayState';
import { createTranscriptCommitRecovery } from './workspaceTranscriptCommitRecovery';
import {
  createTranscriptBackfillEventUpdate,
  deriveTranscriptBackfillHideDisposition,
  includePendingTranscriptPartialObservation,
  inspectIncrementalTranscriptReplay,
  markTranscriptPartialObservation,
  transcriptBackfillIntegrity,
  resolveTranscriptBackfillPresentation,
  resolveCommittedReplayCursor,
  replayBatchCoversSequenceAfter,
  runTranscriptBackfillWithRetry,
  runTranscriptPagedBackfill,
  transcriptBackfillCommitMatches,
  INITIAL_EVENT_REPLAY_LIMIT,
  NATIVE_TRANSCRIPT_REPLAY_PAGE_LIMIT,
  type PendingTranscriptPartialObservation,
  type TranscriptBackfillCommitIdentity,
  type TranscriptPartialObservation,
} from './workspaceTranscriptBackfill';
import { recordPerfMark } from '@/lib/perf-log';
import {
  WorkspaceTranscriptBackfillStatus,
  type WorkspaceTranscriptBackfillState,
} from './WorkspaceTranscriptBackfillStatus';
import { ContextWindowIndicator } from './ContextWindowIndicator';
import { WorkspaceBackgroundTasksPopover } from './WorkspaceBackgroundTasksPopover';
import { deriveWorkspaceBackgroundTasks, isBackgroundTaskEvent } from './workspaceBackgroundTasks';
import { foldEventSubset, type EventSubsetFold } from './workspaceEventSubsetFold';
import {
  buildSessionUsageState,
  foldSessionUsageEvents,
  type SessionUsageFold,
} from './workspaceUsage';
import { WorkspaceSidePanelContext, useWorkspaceSidePanel, isFileTab } from './WorkspaceSidePanel';
import { WorkspaceFileLinkContext, useWorkspaceFileLinks } from './WorkspaceFileLinkContext';
import { LazyWorkspaceReviewPopover } from './LazyWorkspaceReviewPopover';
import {
  buildWorkspaceReviewModel,
  buildWorkspaceReviewSummaryFromFold,
  foldWorkspaceReviewEvents,
  type WorkspaceReviewEventFold,
} from './workspaceReview';
import {
  areWorkspaceTodosEqual,
  buildWorkspaceTodos,
  isTodoRelevantEvent,
  mergeWorkspaceReplayEvents,
  selectCachedWorkspaceEvents,
  type WorkspaceTodos,
} from './workspaceTodos';
import { WorkspaceQuotaResumeCard } from './WorkspaceQuotaResumeCard';
import type { NextStepActions } from './WorkspaceNextStepsCard';
import { useWorkspaceNextSteps } from './useWorkspaceNextSteps';
import type { NextStepSuggestion } from './workspaceNextSteps';
import { WorkspaceWecomBindDialog } from './WorkspaceWecomBindDialog';
import { WorkspaceHermesBindDialog, WorkspaceHermesSessionBadge } from './WorkspaceHermesBindDialog';
import { Bot as HermesBotIcon } from '@/lib/lucide-react';
import { WorkspaceTranscriptSelection } from './WorkspaceAnnotations';
import { useWorkspaceAnnotations } from './useWorkspaceAnnotations';
import {
  mergeWorkspacePromptAnnotationBatches,
  parseWorkspacePromptAnnotations,
} from './workspaceAnnotationModel';

function ProcessingActionIcon({ stopping = false }: { stopping?: boolean }) {
  return (
    <span className="relative inline-flex h-4 w-4 items-center justify-center">
      <LoaderCircle className="h-4 w-4 animate-spin opacity-80" />
      <Square
        className={cn(
          'absolute h-2.5 w-2.5',
          stopping ? 'opacity-0' : 'fill-current stroke-[2.5]'
        )}
      />
    </span>
  );
}

interface InteractivePromptAnswer {
  selectedOptions: string[];
  customSelected: boolean;
  customText: string;
}

interface InteractivePromptState {
  currentQuestionIndex: number;
  answers: Record<number, InteractivePromptAnswer>;
}

type InteractivePromptReplyPayload =
  | {
      kind: 'text';
      text: string;
      displayText?: string;
      attachments?: ComposerAttachment[];
      annotations?: SessionPromptAnnotation[];
    }
  | {
      kind: 'ask_user_question';
      toolUseId: string;
      attentionSeq: number;
      text: string;
      answers: Record<string, string>;
      annotations?: Record<string, InteractivePromptAnnotation>;
    }
  | {
      kind: 'plan_exit';
      toolUseId: string;
      attentionSeq: number;
      text: string;
      requestText?: string;
      approved: boolean;
      annotations?: SessionPromptAnnotation[];
    };

type QueuedGuidanceMessage = {
  id: string;
  text: string;
  displayText?: string;
  planMode: boolean;
  attachments: ComposerAttachment[];
  annotations: SessionPromptAnnotation[];
};

type QueuedGuidanceState = {
  runtimeId: string;
  messages: QueuedGuidanceMessage[];
};

type QueuedGuidanceMessagesUpdate =
  | QueuedGuidanceMessage[]
  | ((previous: QueuedGuidanceMessage[]) => QueuedGuidanceMessage[]);

type PendingBackgroundTaskRiskAction =
  | { kind: 'environment'; envName: string }
  | { kind: 'effort'; effort: EffortLevel }
  | { kind: 'handoff' };

interface WorkspaceNativeSessionViewProps {
  session: NativeSessionSummary;
  initialPrompt?: string | null;
  initialImages?: SessionPromptImage[] | null;
  initialAnnotations?: SessionPromptAnnotation[] | null;
  seedMessages?: ConversationMessageData[];
  installedSkills?: InstalledSkill[];
  onRefreshSkills?: () => Promise<InstalledSkill[]>;
  workspaceCommands?: WorkspaceCommand[];
  isVisible?: boolean;
  /**
   * Owns workspace-wide surfaces (side panel, file links, review popover,
   * text annotations). Defaults to `isVisible`; in split view several panes
   * are visible but only the focused one owns these.
   */
  isFocused?: boolean;
  /** Split-view pane: tighter transcript gutters and a compact composer. */
  compact?: boolean;
  /** Archived session: transcript remains readable, continuation/resume is blocked. */
  readOnly?: boolean;
  /**
   * When set, an ended session keeps a working composer: sending resumes the
   * provider session into a new runtime (split-view panes).
   */
  onResumeTerminal?: (payload: ComposerSubmitPayload) => Promise<ComposerSubmitResult>;
  onSessionUpdate: (session: NativeSessionSummary) => void;
  onRetainView?: (runtimeId: string, retain: boolean) => void;
  onStartNew: () => void;
  codexInstalled?: boolean;
  agyInstalled?: boolean;
  opencodeInstalled?: boolean;
  agyModels?: AgyModelCatalogItem[];
  agyModelsLoading?: boolean;
  onRefreshAgyModels?: () => void;
  onLaunchNewSession?: (client: LaunchClient) => void;
  /** Its team is at work and will wake it: too early to suggest what comes next. */
  waitsForTeam?: boolean;
  /** suggestion id -> child session keys, for next-step cards. */
  startedNextStepChildKeys?: Map<string, string[]>;
  onStartNextStepSession?: (
    parent: NativeSessionSummary,
    suggestionId: string,
    suggestion: NextStepSuggestion,
  ) => Promise<void>;
  onOpenSessionKey?: (sessionKeys: string[]) => void;
  /** Opens the fork-from-turn dialog (Claude sessions with a provider session id). */
  onForkTurnRequest?: (
    request: {
      providerSessionId: string;
      forkFromMessageId: string;
      seedMessages: ConversationMessageData[];
      envName?: string;
      permMode?: string;
      workingDir?: string | null;
      effort?: string | null;
    },
    target: { turnPreview: string },
  ) => void;
  onNavigateEnvironments?: () => void;
  onNavigateChatApp?: () => void;
  /** Actual working directory for review/diff (worktree-aware for history-backed live sessions). */
  reviewWorkingDir?: string | null;
}

const PARTIAL_REPLAY_RETRY_BASE_MS = 2_000;
const PARTIAL_REPLAY_RETRY_MAX_MS = 60_000;
const ACTIVE_POLL_INTERVAL_MS = 140;
const IDLE_POLL_INTERVAL_MS = 700;
const TERMINAL_POLL_INTERVAL_MS = 1100;
const FAILED_POLL_INTERVAL_MS = 5000;
// Visible but unfocused split-view panes: still live, at a fraction of the cost.
const BACKGROUND_PANE_POLL_INTERVAL_MS = { active: 700, idle: 2000, terminal: 3000 } as const;
const SUMMARY_REFRESH_COOLDOWN_MS = 5000;
// Streaming flushes of the sessionStorage mirror are trailing-edge and at
// most one per interval; idle/terminal/switch/unmount flush immediately. The
// mirror only survives remounts within a session — backend replay refills it.
const CACHE_FLUSH_MAX_INTERVAL_MS = 10_000;
const FILE_REWIND_TIMEOUT_MS = 30_000;
const NATIVE_EVENT_CACHE_KEY_PREFIX = 'ccem-workspace-native-events:';
const NATIVE_EVENT_CACHE_LIMIT = 1500;
// Prune hysteresis: only prune once the raw tail exceeds the limit by this
// margin, so a session hovering at the boundary does not thrash setEvents.
const RAW_TAIL_PRUNE_MARGIN = 512;
const GUIDANCE_QUEUE_STORAGE_PREFIX = 'ccem:workspace-native-guidance-queue:v1:';

// Legacy queued guidance drains in the view, unlike native queues owned by
// the runtime. Restore just those owners even if they have never been opened.
export function readPendingGuidanceQueueIds(): Set<string> {
  const ids = new Set<string>();
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(GUIDANCE_QUEUE_STORAGE_PREFIX)) {
        ids.add(key.slice(GUIDANCE_QUEUE_STORAGE_PREFIX.length));
      }
    }
  } catch { /* Session storage is optional. */ }
  return ids;
}

class PromptAnnotationLimitError extends Error {}

function collectQueuedPromptAnnotations(
  messages: QueuedGuidanceMessage[],
): SessionPromptAnnotation[] | null {
  return mergeWorkspacePromptAnnotationBatches(
    messages.map((message) => message.annotations),
  );
}

function guidanceQueueStorageKey(runtimeId: string): string {
  return `${GUIDANCE_QUEUE_STORAGE_PREFIX}${runtimeId}`;
}

function makePersistableAttachment(attachment: ComposerAttachment): ComposerAttachment {
  if (attachment.kind !== 'image') {
    return attachment;
  }

  return {
    ...attachment,
    objectUrl: null,
  };
}

function makePersistableGuidanceMessage(message: QueuedGuidanceMessage): QueuedGuidanceMessage {
  return {
    ...message,
    attachments: message.attachments.map(makePersistableAttachment),
  };
}

function isStoredComposerAttachment(value: unknown): value is ComposerAttachment {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const attachment = value as Record<string, unknown>;
  if (
    typeof attachment.id !== 'string'
    || typeof attachment.name !== 'string'
    || typeof attachment.source !== 'string'
  ) {
    return false;
  }

  if (attachment.kind === 'file') {
    return typeof attachment.absolutePath === 'string'
      && (typeof attachment.relativePath === 'string' || attachment.relativePath === null)
      && typeof attachment.displayPath === 'string'
      && typeof attachment.isOutsideWorkspace === 'boolean';
  }

  if (attachment.kind === 'text') {
    return typeof attachment.content === 'string'
      && typeof attachment.lineCount === 'number'
      && typeof attachment.charCount === 'number';
  }

  if (attachment.kind === 'image') {
    return typeof attachment.placeholder === 'string'
      && typeof attachment.mediaType === 'string'
      && typeof attachment.base64Data === 'string'
      && typeof attachment.byteSize === 'number';
  }

  return false;
}

function normalizeStoredGuidanceQueue(value: unknown): QueuedGuidanceMessage[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') {
      return [];
    }

    const candidate = item as Partial<QueuedGuidanceMessage>;
    if (
      typeof candidate.id !== 'string'
      || typeof candidate.text !== 'string'
      || typeof candidate.planMode !== 'boolean'
      || !Array.isArray(candidate.attachments)
    ) {
      return [];
    }
    const annotations = candidate.annotations == null
      ? []
      : parseWorkspacePromptAnnotations(candidate.annotations);
    if (annotations == null) {
      return [];
    }

    return [{
      id: candidate.id,
      text: candidate.text,
      displayText: typeof candidate.displayText === 'string' ? candidate.displayText : undefined,
      planMode: candidate.planMode,
      attachments: candidate.attachments
        .filter(isStoredComposerAttachment)
        .map(makePersistableAttachment),
      annotations,
    }];
  });
}

function readStoredGuidanceQueue(runtimeId: string): QueuedGuidanceMessage[] {
  try {
    const stored = window.sessionStorage.getItem(guidanceQueueStorageKey(runtimeId));
    if (!stored) {
      return [];
    }

    return normalizeStoredGuidanceQueue(JSON.parse(stored));
  } catch (error) {
    console.warn('Failed to read native guidance queue:', error);
    return [];
  }
}

function writeStoredGuidanceQueue(runtimeId: string, messages: QueuedGuidanceMessage[]) {
  try {
    const key = guidanceQueueStorageKey(runtimeId);
    if (messages.length === 0) {
      window.sessionStorage.removeItem(key);
      return;
    }

    window.sessionStorage.setItem(
      key,
      JSON.stringify(messages.map(makePersistableGuidanceMessage)),
    );
  } catch (error) {
    console.warn('Failed to persist native guidance queue:', error);
  }
}

function resolveGuidanceMessagesUpdate(
  update: QueuedGuidanceMessagesUpdate,
  previous: QueuedGuidanceMessage[],
): QueuedGuidanceMessage[] {
  return typeof update === 'function' ? update(previous) : update;
}

function isTerminalStatus(status: string) {
  return status === 'stopped'
    || status === 'error'
    || status === 'handoff'
    || status.startsWith('handoff_');
}

function nativeSessionRuntimePermMode(session: NativeSessionSummary) {
  return session.runtime_perm_mode || session.perm_mode;
}

function isNativeSessionPlanRuntime(session: NativeSessionSummary) {
  return nativeSessionRuntimePermMode(session) === 'plan';
}

function latestEventSeq(events: SessionEventRecord[]): number | null {
  return events[events.length - 1]?.seq ?? null;
}

function addObservedUserPromptClientMessageIds(
  target: Set<string>,
  events: SessionEventRecord[],
) {
  for (const event of events) {
    if (event.payload.type !== 'user_prompt') {
      continue;
    }
    const clientMessageId = event.payload.client_message_id?.trim();
    if (clientMessageId) {
      target.add(clientMessageId);
    }
  }
}

function observedUserPromptClientMessageIds(events: SessionEventRecord[]): Set<string> {
  const observed = new Set<string>();
  addObservedUserPromptClientMessageIds(observed, events);
  return observed;
}

function hasImmediateAttentionEvent(events: SessionEventRecord[], hasActiveAttention = false) {
  let batchHasInteractiveToolStart = false;
  for (const event of events) {
    if (event.payload.type === 'tool_use_started' && event.payload.needs_response === true) {
      batchHasInteractiveToolStart = true;
      break;
    }
  }
  return events.some((event) => {
    switch (event.payload.type) {
      case 'permission_required':
      case 'permission_responded':
      case 'terminal_prompt_required':
      case 'terminal_prompt_resolved':
        return true;
      case 'tool_use_started':
        return event.payload.needs_response === true;
      case 'tool_use_completed':
        return hasActiveAttention || batchHasInteractiveToolStart;
      default:
        return false;
    }
  });
}

function nativeEventCacheKey(runtimeId: string) {
  return `${NATIVE_EVENT_CACHE_KEY_PREFIX}${runtimeId}`;
}

/**
 * Cache payload: the retained event window plus the seqs where a seq jump is
 * a known prune/anchor seam (not a real gap), so a remount derivation does
 * not paint spurious transcript-gap chips. Legacy entries are bare arrays.
 */
interface NativeEventCacheRead {
  events: SessionEventRecord[];
  seams: number[];
}

function readCachedNativeEvents(runtimeId: string): NativeEventCacheRead {
  try {
    if (typeof sessionStorage === 'undefined') {
      return { events: [], seams: [] };
    }

    const raw = sessionStorage.getItem(nativeEventCacheKey(runtimeId));
    if (!raw) {
      return { events: [], seams: [] };
    }

    const parsed: unknown = JSON.parse(raw);
    const candidate = Array.isArray(parsed)
      ? parsed
      : (parsed as { events?: unknown } | null)?.events;
    if (!Array.isArray(candidate)) {
      return { events: [], seams: [] };
    }

    const seamsSource = Array.isArray(parsed)
      ? []
      : (parsed as { seams?: unknown }).seams;
    const seams = Array.isArray(seamsSource)
      ? seamsSource.filter((seq): seq is number => Number.isFinite(seq))
      : [];

    const events = candidate.filter((event): event is SessionEventRecord =>
      event
      && typeof event === 'object'
      && event.runtime_id === runtimeId
      && typeof event.seq === 'number'
      && typeof event.occurred_at === 'string'
      && event.payload
      && typeof event.payload === 'object',
    );
    return { events, seams };
  } catch {
    return { events: [], seams: [] };
  }
}

function writeCachedNativeEvents(
  runtimeId: string,
  events: SessionEventRecord[],
  seams: number[] = [],
) {
  try {
    if (typeof sessionStorage === 'undefined') {
      return;
    }

    const key = nativeEventCacheKey(runtimeId);
    for (const limit of [NATIVE_EVENT_CACHE_LIMIT, 1000, 500]) {
      try {
        const cached = selectCachedWorkspaceEvents(events, limit);
        // Seams only matter for seqs present in the retained window. A
        // length of limit + 1 means selectCachedWorkspaceEvents prepended the
        // structured-snapshot event outside the tail — that jump is benign
        // too, everything else in the window keeps its real gap semantics.
        const cachedSeqs = new Set(cached.map((event) => event.seq));
        const cacheSeams = seams.filter((seq) => cachedSeqs.has(seq));
        if (cached.length === limit + 1 && !cacheSeams.includes(cached[1]!.seq)) {
          cacheSeams.push(cached[1]!.seq);
        }
        sessionStorage.setItem(key, JSON.stringify({ events: cached, seams: cacheSeams }));
        return;
      } catch {
        // Try a smaller retained window before giving up.
      }
    }
  } catch {
    // Losing the UI-side cache should never break the live session itself.
  }
}

function promptPanelTitle(prompt: InteractiveToolPrompt, t: (key: string) => string) {
  switch (prompt.prompt_type) {
    case 'ask_user_question':
      return t('workspace.nativeInputNeeded');
    case 'plan_exit':
      return t('workspace.nativePlanReviewNeeded');
    case 'plan_entry':
      return t('workspace.nativePlanModeActive');
    default:
      return t('workspace.nativeInputNeeded');
  }
}

function promptPanelBody(prompt: InteractiveToolPrompt): string[] {
  switch (prompt.prompt_type) {
    case 'ask_user_question': {
      const firstQuestion = prompt.questions[0];
      if (!firstQuestion) {
        return [];
      }
      return [
        firstQuestion.header?.trim(),
        firstQuestion.question.trim(),
      ].filter((value): value is string => Boolean(value));
    }
    case 'plan_exit':
      return prompt.plan_summary?.trim()
        ? [prompt.plan_summary.trim()]
        : [];
    case 'plan_entry':
      return [];
    default:
      return [];
  }
}

function promptQuickReplies(prompt: InteractiveToolPrompt): string[] {
  switch (prompt.prompt_type) {
    case 'ask_user_question': {
      const firstQuestion = prompt.questions[0];
      if (!firstQuestion) {
        return [];
      }
      return firstQuestion.options
        .map((option) => option.preview?.trim() || option.label.trim())
        .filter(Boolean);
    }
    case 'plan_exit': {
      const reply = getPlanExitPrimaryReply(prompt);
      return reply ? [reply] : [];
    }
    default:
      return [];
  }
}

function isSyntheticPlanExitPrompt(prompt: InteractiveToolPrompt) {
  return prompt.prompt_type === 'plan_exit'
    && /^Claude is ready to run\b/.test((prompt.plan_summary ?? '').trim());
}

function questionDisplayLabel(question: {
  header?: string | null;
  question: string;
}) {
  return question.header?.trim() || question.question.trim();
}

function createEmptyPromptAnswer(): InteractivePromptAnswer {
  return {
    selectedOptions: [],
    customSelected: false,
    customText: '',
  };
}

function getPromptAnswerState(
  question: ToolQuestionPrompt,
  answer?: InteractivePromptAnswer | null,
) {
  const selectedLabels = new Set(answer?.selectedOptions ?? []);
  const selectedOptions = question.options.filter((option) => selectedLabels.has(option.label));
  const trimmedCustomText = answer?.customText.trim() ?? '';

  return {
    selectedOptions,
    selectedLabels: selectedOptions.map((option) => option.label),
    selectedPreviews: selectedOptions
      .map((option) => option.preview?.trim())
      .filter((value): value is string => Boolean(value)),
    customSelected: Boolean(answer?.customSelected),
    customText: answer?.customText ?? '',
    trimmedCustomText,
  };
}

function questionHasPromptAnswer(
  question: ToolQuestionPrompt,
  answer?: InteractivePromptAnswer | null,
) {
  const answerState = getPromptAnswerState(question, answer);
  if (answerState.customSelected && !answerState.trimmedCustomText) {
    return false;
  }

  return answerState.selectedLabels.length > 0 || answerState.customSelected;
}

function buildAskUserQuestionResponse(
  questions: ToolQuestionPrompt[],
  answers: Record<number, InteractivePromptAnswer>,
) {
  const collectedAnswers: Record<string, string> = {};
  const annotations: Record<string, InteractivePromptAnnotation> = {};
  const summaryLines: string[] = [];

  for (const [index, question] of questions.entries()) {
    const answer = answers[index];
    const answerState = getPromptAnswerState(question, answer);
    if (!questionHasPromptAnswer(question, answer)) {
      return null;
    }

    const answerParts = [...answerState.selectedLabels];
    if (answerState.customSelected && answerState.trimmedCustomText) {
      answerParts.push(answerState.trimmedCustomText);
    }
    const answerValue = answerParts.join(', ');
    collectedAnswers[question.question] = answerValue;
    summaryLines.push(
      questions.length === 1
        ? answerValue
        : `${index + 1}. ${questionDisplayLabel(question)}: ${answerValue}`,
    );

    const preview = answerState.selectedPreviews.join('\n\n').trim();
    const notes = answerState.customSelected ? answerState.trimmedCustomText : undefined;

    if (preview || notes) {
      annotations[question.question] = {
        ...(preview ? { preview } : {}),
        ...(notes ? { notes } : {}),
      };
    }
  }

  return {
    text: summaryLines.join('\n'),
    answers: collectedAnswers,
    annotations: Object.keys(annotations).length > 0 ? annotations : undefined,
  };
}

function WorkspaceAttentionPanel({
  provider,
  attentionState,
  backgroundTasks,
  respondingRequestId,
  isSubmittingPrompt,
  onPermission,
  onSubmitPromptReply,
}: {
  provider: string;
  attentionState: NativeSessionAttentionState;
  backgroundTasks: ReactNode;
  respondingRequestId: string | null;
  isSubmittingPrompt: boolean;
  onPermission: (requestId: string, approved: boolean) => void;
  onSubmitPromptReply: (payload: InteractivePromptReplyPayload) => Promise<ComposerSubmitResult>;
}) {
  const { t } = useLocale();
  const [promptStates, setPromptStates] = useState<Record<string, InteractivePromptState>>({});
  const [collapsedPromptIds, setCollapsedPromptIds] = useState<Set<string>>(new Set());
  const attentionPanelRef = useRef<HTMLDivElement | null>(null);
  const hasBackgroundTasks = Boolean(backgroundTasks);
  const attentionMotionKey = useMemo(() => [
    attentionState.permissions.map((request) => request.requestId).join('|'),
    attentionState.prompts.map((prompt) => `${prompt.toolUseId}:${prompt.eventSeq}`).join('|'),
    attentionState.terminalPrompt ? 'terminal' : 'no-terminal',
    hasBackgroundTasks ? 'background-tasks' : 'no-background-tasks',
  ].join('::'), [
    attentionState.permissions,
    attentionState.prompts,
    attentionState.terminalPrompt,
    hasBackgroundTasks,
  ]);

  useEffect(() => {
    const activePromptIds = new Set(
      attentionState.prompts.map((prompt) => `${prompt.toolUseId}:${prompt.eventSeq}`),
    );
    setPromptStates((previous) => {
      const nextEntries = Object.entries(previous)
        .filter(([toolUseId]) => activePromptIds.has(toolUseId));

      if (
        nextEntries.length === Object.keys(previous).length
        && nextEntries.every(([toolUseId]) => toolUseId in previous)
      ) {
        return previous;
      }

      return Object.fromEntries(nextEntries);
    });
    setCollapsedPromptIds((previous) => {
      let changed = false;
      const next = new Set<string>();
      previous.forEach((toolUseId) => {
        if (activePromptIds.has(toolUseId)) {
          next.add(toolUseId);
        } else {
          changed = true;
        }
      });
      return changed || next.size !== previous.size ? next : previous;
    });
  }, [attentionState.prompts]);

  const togglePromptCollapsed = useCallback((toolUseId: string) => {
    setCollapsedPromptIds((previous) => {
      const next = new Set(previous);
      if (next.has(toolUseId)) {
        next.delete(toolUseId);
      } else {
        next.add(toolUseId);
      }
      return next;
    });
  }, []);

  useGSAP(() => {
    const panel = attentionPanelRef.current;
    if (!panel) {
      return;
    }

    const cards = gsap.utils.toArray<HTMLElement>('[data-native-attention-card]', panel);
    if (cards.length === 0) {
      return;
    }

    if (shouldReduceMotion()) {
      clearMotionProps(cards);
      return;
    }

    gsap.fromTo(
      cards,
      { autoAlpha: 0, y: 8, scale: 0.985 },
      {
        autoAlpha: 1,
        y: 0,
        scale: 1,
        duration: ccemMotion.duration.base,
        ease: ccemMotion.ease.standard,
        stagger: 0.035,
        clearProps: 'opacity,visibility,transform',
      },
    );
  }, { dependencies: [attentionMotionKey], scope: attentionPanelRef, revertOnUpdate: true });

  const updatePromptState = useCallback((
    toolUseId: string,
    updater: (current: InteractivePromptState) => InteractivePromptState,
  ) => {
    setPromptStates((previous) => {
      const current = previous[toolUseId] ?? {
        currentQuestionIndex: 0,
        answers: {},
      };

      return {
        ...previous,
        [toolUseId]: updater(current),
      };
    });
  }, []);

  if (
    attentionState.permissions.length === 0
    && attentionState.prompts.length === 0
    && !attentionState.terminalPrompt
    && !hasBackgroundTasks
  ) {
    return null;
  }

  return (
    <div ref={attentionPanelRef} className="space-y-2">
      {attentionState.permissions.map((request) => (
        <div
          key={request.requestId}
          data-native-attention-card
          className="flex items-center gap-2.5 rounded-xl bg-muted/35 px-3 py-2.5 transition-colors duration-300"
        >
          <div className="rounded-md bg-muted/60 p-1.5">
            <ShieldAlert className="h-4 w-4 text-foreground" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold leading-snug text-foreground">
              {t('workspace.nativeApprovalNeeded')}
            </p>
            <p className="mt-0.5 truncate font-mono text-[12px] text-muted-foreground">
              {request.toolName}
            </p>
            {request.inputSummary ? (
              <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground/80">
                {request.inputSummary}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 rounded-lg border-border/60 px-3 text-[12px] font-medium hover:bg-background/80"
              disabled={respondingRequestId === request.requestId}
              onClick={() => onPermission(request.requestId, false)}
            >
              {t('sessions.headlessDeny')}
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-7 rounded-lg px-3 text-[12px] font-medium shadow-sm"
              disabled={respondingRequestId === request.requestId}
              onClick={() => onPermission(request.requestId, true)}
            >
              {t('sessions.headlessApprove')}
            </Button>
          </div>
        </div>
      ))}

      {attentionState.prompts.map((entry) => {
        const promptOccurrenceId = `${entry.toolUseId}:${entry.eventSeq}`;
        const bodyLines = promptPanelBody(entry.prompt);
        const quickReplies = promptQuickReplies(entry.prompt);
        const questionPrompt = entry.prompt.prompt_type === 'ask_user_question'
          ? entry.prompt
          : null;
        const isPlanExitPrompt = entry.prompt.prompt_type === 'plan_exit';
        const primaryPlanExitReply = getPlanExitPrimaryReply(entry.prompt);

        if (questionPrompt?.questions.length) {
          const providerName = providerDisplayName(provider);
          const customOptionLabel = t('workspace.nativePromptAdjust')
            .replace('{provider}', providerName);
          const promptState = promptStates[promptOccurrenceId] ?? {
            currentQuestionIndex: 0,
            answers: {},
          };
          const questionIndex = Math.min(
            promptState.currentQuestionIndex,
            questionPrompt.questions.length - 1,
          );
          const currentQuestion = questionPrompt.questions[questionIndex]!;
          const currentAnswer = promptState.answers[questionIndex];
          const currentAnswerState = getPromptAnswerState(currentQuestion, currentAnswer);
          const questionOptions = [
            ...currentQuestion.options.map((option) => ({
              ...option,
              optionKind: 'option' as const,
            })),
            {
              label: customOptionLabel,
              description: t('workspace.nativePromptAdjustHint'),
              preview: undefined,
              optionKind: 'custom' as const,
            },
          ];
          const selectedPreview = currentAnswerState.selectedPreviews.join('\n\n').trim();
          const selectedSummary = [
            ...currentAnswerState.selectedLabels,
            ...(currentAnswerState.customSelected && currentAnswerState.trimmedCustomText
              ? [currentAnswerState.trimmedCustomText]
              : []),
          ].join(', ');
          const selectedCount = currentAnswerState.selectedLabels.length
            + (currentAnswerState.customSelected && currentAnswerState.trimmedCustomText ? 1 : 0);
          const isLastQuestion = questionIndex === questionPrompt.questions.length - 1;
          const canAdvance = isLastQuestion
            ? questionPrompt.questions.every((question, index) =>
              questionHasPromptAnswer(question, promptState.answers[index]))
            : questionHasPromptAnswer(currentQuestion, currentAnswer);
          const progressLabel = t('workspace.nativePromptProgress')
            .replace('{current}', String(questionIndex + 1))
            .replace('{total}', String(questionPrompt.questions.length));

          const isCollapsed = collapsedPromptIds.has(promptOccurrenceId);
          const collapseToggleLabel = isCollapsed
            ? t('workspace.nativePromptExpand')
            : t('workspace.nativePromptCollapse');

          return (
            <div
              key={promptOccurrenceId}
              data-native-attention-card
              data-collapsed={isCollapsed ? 'true' : 'false'}
              className={cn(
                'rounded-xl bg-muted/30 px-3.5 transition-[padding] duration-200',
                isCollapsed ? 'py-2' : 'py-3',
              )}
            >
              <div className="flex items-start gap-2">
                <button
                  type="button"
                  className="min-w-0 flex-1 rounded-md text-left outline-none transition-colors hover:bg-muted/25 focus-visible:ring-2 focus-visible:ring-ring/30"
                  aria-expanded={!isCollapsed}
                  aria-controls={`ask-user-body-${promptOccurrenceId}`}
                  onClick={() => togglePromptCollapsed(promptOccurrenceId)}
                >
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground/80">
                    <span>{progressLabel}</span>
                    {currentQuestion.header ? (
                      <>
                        <span aria-hidden="true" className="text-muted-foreground/40">·</span>
                        <span className="truncate text-muted-foreground/85">
                          {currentQuestion.header}
                        </span>
                      </>
                    ) : null}
                    {isCollapsed && selectedCount > 0 ? (
                      <>
                        <span aria-hidden="true" className="text-muted-foreground/40">·</span>
                        <span className="truncate text-muted-foreground/75">
                          {t('workspace.nativePromptSelectedCount').replace('{count}', String(selectedCount))}
                        </span>
                      </>
                    ) : null}
                  </div>
                  <h3 className={cn(
                    'mt-1 text-[14px] font-semibold leading-snug text-foreground',
                    isCollapsed && 'line-clamp-2',
                  )}>
                    {currentQuestion.question}
                  </h3>
                  {!isCollapsed && currentQuestion.multiSelect ? (
                    <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground/80">
                      {t('workspace.nativePromptMultiSelectHint')}
                    </p>
                  ) : null}
                  {!isCollapsed && currentQuestion.multiSelect && selectedCount > 0 ? (
                    <p className="mt-1 text-[11px] font-medium text-muted-foreground/75">
                      {t('workspace.nativePromptSelectedCount').replace('{count}', String(selectedCount))}
                    </p>
                  ) : null}
                </button>
                <div className="flex shrink-0 items-center gap-1">
                  <span className="rounded-md bg-muted/50 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground/80">
                    {entry.rawName}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 rounded-md text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                    aria-label={collapseToggleLabel}
                    title={collapseToggleLabel}
                    aria-expanded={!isCollapsed}
                    aria-controls={`ask-user-body-${promptOccurrenceId}`}
                    onClick={() => togglePromptCollapsed(promptOccurrenceId)}
                  >
                    {isCollapsed ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronUp className="h-3.5 w-3.5" />
                    )}
                  </Button>
                </div>
              </div>

              {!isCollapsed ? (
                <div id={`ask-user-body-${promptOccurrenceId}`}>
                  {selectedSummary || selectedPreview ? (
                    <div className="mt-2.5 rounded-md bg-muted/40 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                      {selectedSummary ? (
                        <p className="whitespace-pre-wrap text-foreground/90">
                          {selectedSummary}
                        </p>
                      ) : null}
                      {selectedPreview ? (
                        <p className={cn(
                          'whitespace-pre-wrap',
                          selectedSummary ? 'mt-1 text-muted-foreground' : 'text-muted-foreground',
                        )}>
                          {selectedPreview.split('\n').slice(0, 6).join('\n')}
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="mt-2.5 space-y-1">
                    {questionOptions.map((option, index) => {
                      const isSelected = option.optionKind === 'custom'
                        ? currentAnswerState.customSelected
                        : currentAnswerState.selectedLabels.includes(option.label);
                      return (
                        <button
                          key={`${promptOccurrenceId}-${option.label}`}
                          type="button"
                          className={cn(
                            'group relative w-full rounded-lg px-3 py-2 text-left transition-all',
                            isSelected
                              ? 'bg-muted/60'
                              : 'bg-muted/20 hover:bg-muted/40',
                          )}
                          onClick={() => {
                            const emptyAnswer = createEmptyPromptAnswer();
                            updatePromptState(promptOccurrenceId, (current) => ({
                              ...current,
                              answers: {
                                ...current.answers,
                                [questionIndex]: (() => {
                                  const answerForQuestion = current.answers[questionIndex] ?? emptyAnswer;
                                  if (option.optionKind === 'custom') {
                                    return currentQuestion.multiSelect
                                      ? {
                                        ...answerForQuestion,
                                        customSelected: !answerForQuestion.customSelected,
                                      }
                                      : {
                                        ...answerForQuestion,
                                        selectedOptions: [],
                                        customSelected: true,
                                      };
                                  }

                                  if (!currentQuestion.multiSelect) {
                                    return {
                                      ...answerForQuestion,
                                      selectedOptions: [option.label],
                                      customSelected: false,
                                    };
                                  }

                                  const nextSelectedOptions = answerForQuestion.selectedOptions.includes(option.label)
                                    ? answerForQuestion.selectedOptions.filter((value) => value !== option.label)
                                    : [...answerForQuestion.selectedOptions, option.label];

                                  return {
                                    ...answerForQuestion,
                                    selectedOptions: nextSelectedOptions,
                                  };
                                })(),
                              },
                            }));
                          }}
                        >
                          <div className="flex items-start gap-2.5">
                            <span className={cn(
                              'mt-0.5 flex h-4 w-4 items-center justify-center rounded border text-[10px] transition-colors',
                              isSelected
                                ? 'border-foreground/60 bg-foreground/10 text-foreground'
                                : 'border-border/70 text-muted-foreground/60',
                            )}>
                              {isSelected ? <Check className="h-3 w-3" /> : index + 1}
                            </span>
                            <div className="flex-1">
                              <p className="text-[13px] leading-relaxed text-foreground">
                                {option.label}
                              </p>
                              {option.description ? (
                                <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground/75">
                                  {option.description}
                                </p>
                              ) : null}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {currentAnswerState.customSelected ? (
                    <div className="mt-2.5 space-y-1">
                      <label
                        htmlFor={`ask-user-custom-${promptOccurrenceId}-${questionIndex}`}
                        className="text-[11px] font-medium text-muted-foreground/80"
                      >
                        {t('workspace.nativePromptCustomLabel')}
                      </label>
                      <textarea
                        id={`ask-user-custom-${promptOccurrenceId}-${questionIndex}`}
                        value={currentAnswerState.customText}
                        onChange={(event) => {
                          const value = event.target.value;
                          updatePromptState(promptOccurrenceId, (current) => ({
                            ...current,
                            answers: {
                              ...current.answers,
                              [questionIndex]: {
                                ...(current.answers[questionIndex] ?? createEmptyPromptAnswer()),
                                customSelected: true,
                                customText: value,
                              },
                            },
                          }));
                        }}
                        rows={3}
                        placeholder={t('workspace.nativePromptCustomPlaceholder')}
                        className="min-h-[80px] w-full resize-y rounded-lg border border-border/60 bg-background/70 px-2.5 py-1.5 text-[13px] leading-relaxed text-foreground outline-none transition focus:border-ring focus:ring-2 focus:ring-ring/30"
                      />
                    </div>
                  ) : null}

                  <div className="mt-2.5 flex items-center justify-end gap-1.5">
                    {questionIndex > 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-7 px-3 text-[12px]"
                        disabled={isSubmittingPrompt}
                        onClick={() => {
                          updatePromptState(promptOccurrenceId, (current) => ({
                            ...current,
                            currentQuestionIndex: Math.max(0, current.currentQuestionIndex - 1),
                          }));
                        }}
                      >
                        {t('workspace.nativePromptBack')}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      className="h-7 rounded-lg bg-foreground px-3.5 text-[12px] font-medium text-background hover:bg-foreground/90"
                      disabled={!canAdvance || isSubmittingPrompt}
                      onClick={async () => {
                        if (!canAdvance) {
                          return;
                        }

                        if (!isLastQuestion) {
                          updatePromptState(promptOccurrenceId, (current) => ({
                            ...current,
                            currentQuestionIndex: Math.min(
                              questionPrompt.questions.length - 1,
                              current.currentQuestionIndex + 1,
                            ),
                          }));
                          return;
                        }

                        const reply = buildAskUserQuestionResponse(
                          questionPrompt.questions,
                          promptState.answers,
                        );
                        if (!reply) {
                          return;
                        }

                        await onSubmitPromptReply({
                          kind: 'ask_user_question',
                          toolUseId: entry.toolUseId,
                          attentionSeq: entry.eventSeq,
                          text: reply.text,
                          answers: reply.answers,
                          annotations: reply.annotations,
                        });
                      }}
                    >
                      {isLastQuestion ? t('common.submit') : t('workspace.nativePromptContinue')}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          );
        }

        const Icon = isPlanExitPrompt ? ClipboardList : MessageSquareQuote;
        const isCollapsed = isPlanExitPrompt && collapsedPromptIds.has(promptOccurrenceId);

        return (
          <div
            key={promptOccurrenceId}
            data-native-attention-card
            className="rounded-xl bg-surface-raised/60 px-3 py-2.5 backdrop-blur-sm"
          >
            <div className="flex items-center gap-2">
              <div className="rounded-md bg-muted/60 p-1">
                <Icon className="h-3 w-3 text-muted-foreground" />
              </div>
              <p className="min-w-0 flex-1 truncate text-[12px] font-semibold text-foreground">
                {promptPanelTitle(entry.prompt, t)}
              </p>
              {primaryPlanExitReply ? (
                <Button
                  type="button"
                  size="sm"
                  className="h-7 shrink-0 rounded-lg px-3 text-[12px] font-medium shadow-sm"
                  disabled={isSubmittingPrompt}
                  onClick={() => {
                    void onSubmitPromptReply({
                      kind: 'plan_exit',
                      toolUseId: entry.toolUseId,
                      attentionSeq: entry.eventSeq,
                      text: primaryPlanExitReply,
                      approved: true,
                    });
                  }}
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>{primaryPlanExitReply}</span>
                </Button>
              ) : null}
              <span className="shrink-0 rounded-md bg-muted/50 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground/80">
                {entry.rawName}
              </span>
              {isPlanExitPrompt ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 shrink-0 rounded-md text-muted-foreground"
                  aria-label={t(isCollapsed ? 'workspace.nativePromptExpand' : 'workspace.nativePromptCollapse')}
                  aria-expanded={!isCollapsed}
                  aria-controls={`plan-exit-body-${promptOccurrenceId}`}
                  onClick={() => togglePromptCollapsed(promptOccurrenceId)}
                >
                  {isCollapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
                </Button>
              ) : null}
            </div>
            <div id={`plan-exit-body-${promptOccurrenceId}`} hidden={isCollapsed}>
              {bodyLines.length > 0 ? (
                isPlanExitPrompt ? (
                  <div className="mt-1.5 text-foreground/90">
                    <MarkdownRenderer content={bodyLines[0]!} className="text-[12px] leading-relaxed" />
                  </div>
                ) : (
                  <div className="mt-1.5 space-y-1 text-[12px] leading-relaxed text-foreground/90">
                    {bodyLines.map((line, index) => (
                      <p key={`${promptOccurrenceId}-line-${index}`}>{line}</p>
                    ))}
                  </div>
                )
              ) : (
                <p className="mt-1.5 text-[11px] text-muted-foreground/75">
                  {t('workspace.nativeReplyHint')}
                </p>
              )}
            </div>
            {quickReplies.length > 0 && !primaryPlanExitReply ? (
              <div className={cn(
                'mt-2 flex flex-wrap gap-1.5',
                isPlanExitPrompt && 'justify-end'
              )}>
                {quickReplies.map((reply) => (
                  <Button
                    key={`${promptOccurrenceId}-${reply}`}
                    type="button"
                    size="sm"
                    variant={isPlanExitPrompt ? 'default' : 'outline'}
                    className={cn(
                      'h-7 rounded-lg px-3 text-[12px]',
                      isPlanExitPrompt
                        ? 'min-w-24 gap-1.5 shadow-sm'
                        : 'border-border/60 hover:bg-muted/50'
                    )}
                    disabled={isSubmittingPrompt}
                    onClick={() => {
                      if (isPlanExitPrompt && !isSyntheticPlanExitPrompt(entry.prompt)) {
                        void onSubmitPromptReply({
                          kind: 'plan_exit',
                          toolUseId: entry.toolUseId,
                          attentionSeq: entry.eventSeq,
                          text: reply,
                          approved: true,
                        });
                        return;
                      }

                      void onSubmitPromptReply({
                        kind: 'text',
                        text: reply,
                      });
                    }}
                  >
                    {isPlanExitPrompt ? <Check className="h-3.5 w-3.5" /> : null}
                    <span>{reply}</span>
                  </Button>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}

      {attentionState.terminalPrompt ? (
        <div data-native-attention-card className="rounded-xl bg-surface-raised/60 px-3 py-2.5 backdrop-blur-sm">
          <div className="flex items-center gap-2">
            <div className="rounded-md bg-muted/60 p-1">
              <Terminal className="h-3 w-3 text-muted-foreground" />
            </div>
            <p className="text-[12px] font-semibold text-foreground">
              {t('workspace.nativeTerminalPrompt')}
            </p>
          </div>
          <p className="mt-1.5 whitespace-pre-wrap text-[12px] leading-relaxed text-foreground/90">
            {attentionState.terminalPrompt.promptText}
          </p>
        </div>
      ) : null}

      {backgroundTasks}
    </div>
  );
}

export const WorkspaceNativeSessionView = memo(function WorkspaceNativeSessionView({ session, ...props }: WorkspaceNativeSessionViewProps) {
  const sidePanel = useWorkspaceSidePanel();
  const fileLinks = useWorkspaceFileLinks();
  // Workspace's contexts follow the selected owner. Keep those updates outside
  // hidden transcripts; memo alone cannot stop a context subscription. Revealing
  // a session supplies the current owner and callbacks in the same render.
  // Split-view panes (compact) never own the side panel: it is hidden there.
  const ownsSidePanel = (props.isFocused ?? props.isVisible !== false) && !props.compact;
  return (
    <WorkspaceSidePanelContext.Provider value={ownsSidePanel ? sidePanel : null}>
      <WorkspaceFileLinkContext.Provider value={ownsSidePanel ? fileLinks : null}>
        <WorkspaceNativeSessionViewContent {...props} session={session} />
      </WorkspaceFileLinkContext.Provider>
    </WorkspaceSidePanelContext.Provider>
  );
});

const WorkspaceNativeSessionViewContent = memo(function WorkspaceNativeSessionViewContent({
  session,
  initialPrompt,
  initialImages,
  initialAnnotations,
  seedMessages = [],
  installedSkills = [],
  onRefreshSkills,
  workspaceCommands = [],
  isVisible = true,
  isFocused = isVisible,
  compact = false,
  readOnly = false,
  onResumeTerminal,
  onSessionUpdate,
  onRetainView,
  onStartNew,
  codexInstalled = false,
  agyInstalled = false,
  opencodeInstalled = false,
  agyModels,
  agyModelsLoading = false,
  onRefreshAgyModels,
  onLaunchNewSession,
  onForkTurnRequest,
  onNavigateEnvironments,
  onNavigateChatApp,
  reviewWorkingDir,
  waitsForTeam = false,
  startedNextStepChildKeys,
  onStartNextStepSession,
  onOpenSessionKey,
}: WorkspaceNativeSessionViewProps) {
  const { t } = useLocale();
  const reviewSession = useMemo<NativeSessionSummary>(() => (
    reviewWorkingDir && reviewWorkingDir !== session.project_dir
      ? { ...session, project_dir: reviewWorkingDir }
      : session
  ), [reviewWorkingDir, session]);
  const environments = useAppStore((state) => state.environments);
  const enabledEnvironments = useAppStore((state) => state.enabledEnvironments);
  const defaultPermissionMode = useAppStore((state) => state.permissionMode);
  const {
    getNativeSessionEvents,
    getNativeSessionEventPage,
    suggestWorkspaceNextSteps,
    sendNativeSessionInput,
    flushNativeSessionInputQueue,
    steerNativeSessionInputQueue,
    getNativeSessionInputQueue,
    cancelNativeSessionQueuedInput,
    respondNativeSessionPermission,
    respondNativeSessionPrompt,
    rewindNativeSessionFiles,
    queryNativeSessionUsage,
    stopNativeSession,
    stopNativeBackgroundTask,
    updateNativeSessionSettings,
    setNativeSessionRuntimePermMode,
    handoffNativeSessionToTerminal,
    getWorkspaceGitSnapshot,
    getWorkspaceRecentFiles,
    getWorkspaceFileDiff,
    getWorkspaceMediaPreview,
    getSessionSubagents,
    getNativeSessionSummary,
    searchWorkspaceFiles,
  } = useTauriCommands();
  const [sessionEnv, setSessionEnv] = useState(session.env_name);
  const [sessionRuntimePermMode, setSessionRuntimePermMode] = useState(
    () => nativeSessionRuntimePermMode(session),
  );
  const [sessionDisplayPermMode, setSessionDisplayPermMode] = useState(
    () => normalizePermissionModeName(session.perm_mode, defaultPermissionMode),
  );
  const sessionPermMode = sessionDisplayPermMode;
  const [sessionEffort, setSessionEffort] = useState<EffortLevel>(
    () => normalizeEffortForProvider(session.effort, session.provider),
  );
  const [sessionModel, setSessionModel] = useState<string | null>(
    () => session.model ?? session.config_options?.current_model ?? null,
  );
  const { models: codexModels } = useCodexModels(session.provider === 'codex');
  const composerTextRef = useRef('');
  const composerHasDraftRef = useRef(false);
  const pendingEnvironmentUpdateRef = useRef<Promise<boolean> | null>(null);
  const environmentUpdateRequestSeqRef = useRef(0);
  const [composerDraftRevision, setComposerDraftRevision] = useState(0);
  const [composerHasDraft, setComposerHasDraft] = useState(false);
  const sessionAnnotations = useWorkspaceAnnotations(`live:${session.runtime_id}`);
  const [composerPlanModeEnabled, setComposerPlanModeEnabled] = useState(
    () => isNativeSessionPlanRuntime(session),
  );
  // The first render and runtime reset share one parse of the storage mirror.
  // Release it after the reset so this ref cannot retain the old raw tail.
  const initialCacheRef = useRef<NativeEventCacheRead | null>(null);
  const [events, setEvents] = useState<SessionEventRecord[]>(() => {
    const cached = readCachedNativeEvents(session.runtime_id);
    initialCacheRef.current = cached;
    return cached.events;
  });
  const observedUserPromptClientMessageIdsRef = useRef<Set<string>>(new Set());
  const [transcriptBackfillView, setTranscriptBackfillView] = useState<{
    runtimeId: string;
    state: WorkspaceTranscriptBackfillState;
  }>(() => ({ runtimeId: session.runtime_id, state: 'idle' }));
  const [transcriptPollFailure, setTranscriptPollFailure] = useState<{
    runtimeId: string;
    generation: number;
    attemptId: number;
  } | null>(null);
  const transcriptPollAttemptRef = useRef(0);
  const [transcriptBackfillCommitMarker, setTranscriptBackfillCommitMarker] = useState<{
    runtimeId: string;
    generation: number;
    commitId: number;
    acknowledgedSeq: number | null;
    resetLastSeen: boolean;
    startedWithSeq: number | null;
    resultStatus: 'success' | 'partial';
    partialVersionAtStart: number;
    clearProvisionalGaps: boolean;
    rawTailSettled: boolean;
  } | null>(null);
  const [pollReplayCommitMarker, setPollReplayCommitMarker] = useState<(
    TranscriptBackfillCommitIdentity & {
      attemptId: number;
      isInitialReplay: boolean;
      acknowledgedSeq: number | null;
      resetLastSeen: boolean;
      rawTailSettled: boolean;
      clearRawTailSeams: boolean;
      initialUnloadedGapStarts: number[];
      partial: boolean;
    }
  ) | null>(null);
  const [localUserPrompts, setLocalUserPrompts] = useState<LocalUserPrompt[]>(() =>
    createInitialLocalUserPrompts(initialPrompt, initialImages, initialAnnotations)
  );
  const [isSending, setIsSending] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [isHandingOff, setIsHandingOff] = useState(false);
  const [pendingBackgroundTaskRiskAction, setPendingBackgroundTaskRiskAction] =
    useState<PendingBackgroundTaskRiskAction | null>(null);
  const [isApplyingBackgroundTaskRiskAction, setIsApplyingBackgroundTaskRiskAction] =
    useState(false);
  const [isWecomBindDialogOpen, setIsWecomBindDialogOpen] = useState(false);
  const [isHermesBindDialogOpen, setIsHermesBindDialogOpen] = useState(false);
  const [isExternalActionsOpen, setIsExternalActionsOpen] = useState(false);
  const [selectedFileCheckpoint, setSelectedFileCheckpoint] = useState<NativeFileCheckpoint | null>(null);
  const [isRestoreDialogOpen, setIsRestoreDialogOpen] = useState(false);
  const [isRewindingFiles, setIsRewindingFiles] = useState(false);
  const reviewPanelOpen = useAppStore((state) => state.reviewPanelOpen);
  const setReviewPanelOpen = useAppStore((state) => state.setReviewPanelOpen);
  const setReviewEntry = useAppStore((state) => state.setReviewEntry);
  const isReviewPopoverOpen = isFocused && !compact && reviewPanelOpen;
  const sidePanel = useWorkspaceSidePanel();
  const isReviewDetailOpen = isFocused && !compact && (isFileTab(sidePanel?.tab ?? null) || sidePanel?.tab === 'agents');
  const [gitSnapshot, setGitSnapshot] = useState<WorkspaceGitSnapshot | null>(null);
  const [recentFiles, setRecentFiles] = useState<WorkspaceRecentFile[] | null>(null);
  const recentFilesRequestSeqRef = useRef(0);
  const [isRefreshingGitSnapshot, setIsRefreshingGitSnapshot] = useState(false);
  const [respondingRequestId, setRespondingRequestId] = useState<string | null>(null);
  const [queuedState, setQueuedState] = useState<QueuedGuidanceState>(() => ({
    runtimeId: session.runtime_id,
    messages: readStoredGuidanceQueue(session.runtime_id),
  }));
  const queueSnapshotRequestSeqRef = useRef(0);
  const cancellingNativeQueuedPromptIdsRef = useRef<Set<string>>(new Set());
  const pendingQueuedSendPromisesRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const queuedMessages = queuedState.runtimeId === session.runtime_id ? queuedState.messages : [];
  const queuedStateRef = useRef(queuedState);
  const queuedFlushLeaseRef = useRef<{
    runtimeId: string;
    promise: Promise<boolean>;
  } | null>(null);
  const setQueuedMessages = useCallback((update: QueuedGuidanceMessagesUpdate) => {
    const previousState = queuedStateRef.current;
    const previousMessages = previousState.runtimeId === session.runtime_id
      ? previousState.messages
      : readStoredGuidanceQueue(session.runtime_id);
    const nextState = {
      runtimeId: session.runtime_id,
      messages: resolveGuidanceMessagesUpdate(update, previousMessages),
    };
    queuedStateRef.current = nextState;
    setQueuedState(nextState);
  }, [session.runtime_id]);
  const isHandoffPending = session.status === 'handoff_pending';
  const lastSeenSeqRef = useRef<number | null>(latestEventSeq(events));
  const latestEventsRef = useRef<SessionEventRecord[]>(events);
  const previousMessagesRef = useRef<ConversationMessageData[]>([]);
  useEffect(() => registerWebcontentSessionSample(() => {
    let toolResultChars = 0;
    for (const message of previousMessagesRef.current) {
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (typeof block._result === 'string') toolResultChars += block._result.length;
      }
    }
    return {
      rawEventCount: latestEventsRef.current.length,
      projectedMessageCount: previousMessagesRef.current.length,
      toolResultChars,
    };
  }), [session.runtime_id]);
  // Incremental derivation state (plan 022): transcript messages, usage totals
  // and review evidence fold only appended events; a reset refolds from
  // scratch when the event list is not a suffix extension of what was folded.
  const transcriptDerivationRef = useRef<TranscriptDerivationState | null>(null);
  const transcriptDerivationBackfillMarkerRef = useRef<TranscriptBackfillCommitIdentity | null>(null);
  const sessionUsageDerivationRef = useRef<{
    runtimeId: string | null;
    consumedSeq: number | null;
    consumedCount: number;
    fold: SessionUsageFold;
  } | null>(null);
  const reviewFoldRef = useRef<{
    runtimeId: string | null;
    consumedSeq: number | null;
    consumedCount: number;
    fold: WorkspaceReviewEventFold;
  } | null>(null);
  // Relevant-event subsets for attention, checkpoints and background tasks:
  // fast ACTIVE polling appends mostly unrelated events, so these derivations
  // rerun only when an event they actually read arrives.
  const attentionEventsFoldRef = useRef<EventSubsetFold | null>(null);
  const checkpointEventsFoldRef = useRef<EventSubsetFold | null>(null);
  const backgroundTaskEventsFoldRef = useRef<EventSubsetFold | null>(null);
  const todoEventsFoldRef = useRef<EventSubsetFold | null>(null);
  const previousTodosRef = useRef<WorkspaceTodos | null>(null);
  const hasActiveAttentionRef = useRef(false);
  // Seqs where a jump in the CURRENT events array is a prune/anchor seam, not
  // a real gap. Set by cache reads and pruning; consumed by reset derivations.
  const rawTailSeamsRef = useRef<number[]>(initialCacheRef.current?.seams ?? []);
  // Exact seq boundaries omitted by the backend's limited replay. Unlike a
  // raw seq jump, each entry is proven to have persisted rows behind it.
  const initialReplayUnloadedGapStartsRef = useRef<number[]>([]);
  // Raw-tail pruning waits until the initial replay/backfill settled for this
  // runtime so it never prunes history the backend has not re-delivered yet.
  const rawTailSettledRef = useRef(false);
  const activeCacheRuntimeRef = useRef<string | null>(null);
  const cacheFlushTimerRef = useRef<number | null>(null);
  const cacheFlushIdleCancelRef = useRef<(() => void) | null>(null);
  const cacheFlushPendingRef = useRef(false);
  const lastSummaryRefreshTimestampRef = useRef(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  useScrollLayerSwapGuard(containerRef, contentRef);
  const programmaticScrollRef = useRef(false);
  const autoScrollDetachedRef = useRef(false);
  /**
   * Exact scrollTop value the last programmatic pin assigned (post-clamp). A
   * scroll event materially below/above this value while the programmatic flag
   * is up can only come from user input (scrollbar drag, touch, keyboard).
   */
  const lastProgrammaticScrollTopRef = useRef(0);
  const pendingBackfillScrollAnchorRef = useRef<{
    commit: TranscriptBackfillCommitIdentity;
    key: string | null;
    viewportTopOffset: number;
    scrollTop: number;
    scrollHeight: number;
  } | null>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const scrollSettleTimeoutRef = useRef<number | null>(null);
  const externalActionsCloseTimerRef = useRef<number | null>(null);
  const fileRewindTimeoutRef = useRef<number | null>(null);
  const pendingRewindCheckpointIdRef = useRef<string | null>(null);
  const pendingRewindStartSeqRef = useRef(0);
  const prevEventCountRef = useRef(0);
  const wasVisibleForAutoScrollRef = useRef(isVisible);
  const tickInFlightRef = useRef(false);
  const initialReplayRuntimeRef = useRef<string | null>(null);
  const runtimeRequestScopeRef = useRef({
    runtimeId: session.runtime_id,
    generation: 0,
  });
  const partialReplayRetryRef = useRef({ attempts: 0, nextAt: 0 });
  const transcriptCommitRecoveryRef = useRef<ReturnType<typeof createTranscriptCommitRecovery> | null>(null);
  if (!transcriptCommitRecoveryRef.current) {
    transcriptCommitRecoveryRef.current = createTranscriptCommitRecovery({
      isCurrent: (identity) => {
        const scope = runtimeRequestScopeRef.current;
        return identity.runtimeId === scope.runtimeId && identity.generation === scope.generation;
      },
      isSameRuntime: (identity) => runtimeRequestScopeRef.current.runtimeId === identity.runtimeId,
      onRecover: (identity, kind) => recordPerfMark('nativeTranscript.commit-recovery', { ...identity, kind }),
    });
  }
  const transcriptCommitRecovery = transcriptCommitRecoveryRef.current;
  const transcriptBackfillRequestRef = useRef<{
    runtimeId: string;
    generation: number;
    controller: AbortController;
    startedWithSeq: number | null;
    partialVersionAtStart: number;
  } | null>(null);
  const incrementalReplayAbortRef = useRef<AbortController | null>(null);
  const pollEventsInFlightRef = useRef<{
    runtimeId: string;
    promise: Promise<boolean>;
  } | null>(null);
  const transcriptBackfillCommitSequenceRef = useRef(0);
  const transcriptBackfillCommitPendingRef = useRef<TranscriptBackfillCommitIdentity | null>(null);
  const pendingTranscriptPartialObservationRef =
    useRef<PendingTranscriptPartialObservation | null>(null);
  const transcriptPartialObservationRef = useRef<TranscriptPartialObservation>({
    version: 0,
    throughSeq: null,
    unknownRange: false,
  });
  const gitSnapshotRequestSeqRef = useRef(0);

  useLayoutEffect(() => {
    const previousScope = runtimeRequestScopeRef.current;
    if (previousScope.runtimeId === session.runtime_id) {
      return;
    }

    runtimeRequestScopeRef.current = {
      runtimeId: session.runtime_id,
      generation: previousScope.generation + 1,
    };
    transcriptCommitRecovery.cancel();
    transcriptBackfillRequestRef.current?.controller.abort();
    transcriptBackfillRequestRef.current = null;
    incrementalReplayAbortRef.current?.abort();
    incrementalReplayAbortRef.current = null;
    transcriptBackfillCommitPendingRef.current = null;
    pendingTranscriptPartialObservationRef.current = null;
  }, [session.runtime_id]);

  useEffect(() => () => {
    const previousScope = runtimeRequestScopeRef.current;
    runtimeRequestScopeRef.current = {
      runtimeId: previousScope.runtimeId,
      generation: previousScope.generation + 1,
    };
    transcriptCommitRecovery.cancel();
    transcriptBackfillRequestRef.current?.controller.abort();
    transcriptBackfillRequestRef.current = null;
    incrementalReplayAbortRef.current?.abort();
    incrementalReplayAbortRef.current = null;
    transcriptBackfillCommitPendingRef.current = null;
    pendingTranscriptPartialObservationRef.current = null;
  }, []);

  // Workspace keeps recent inactive views mounted. Stop historical pagination
  // as soon as this view is hidden so opening several long sessions cannot
  // leave several background readers competing for SQLite and the WebView.
  // An interrupted view restarts from a fresh bounded snapshot when shown;
  // an already committed view keeps its cursor and only resumes the live tail.
  useLayoutEffect(() => {
    if (isVisible) {
      return;
    }
    const previousScope = runtimeRequestScopeRef.current;
    if (previousScope.runtimeId === session.runtime_id) {
      runtimeRequestScopeRef.current = {
        runtimeId: previousScope.runtimeId,
        generation: previousScope.generation + 1,
      };
    }
    transcriptCommitRecovery.cancel();
    const activeRequest = transcriptBackfillRequestRef.current;
    if (activeRequest?.runtimeId === session.runtime_id) {
      activeRequest.controller.abort();
      transcriptBackfillRequestRef.current = null;
    }
    incrementalReplayAbortRef.current?.abort();
    incrementalReplayAbortRef.current = null;
    pendingTranscriptPartialObservationRef.current = null;
    const pendingCommit = transcriptBackfillCommitPendingRef.current;
    const { pendingCommitLanded, mustRestartInitialReplay } =
      deriveTranscriptBackfillHideDisposition({
        runtimeId: session.runtime_id,
        activeRequestRuntimeId: activeRequest?.runtimeId ?? null,
        pendingCommit,
        committedMarker: transcriptBackfillCommitMarker,
        rawTailSettled: rawTailSettledRef.current,
      });
    if (pendingCommitLanded) {
      transcriptBackfillCommitPendingRef.current = null;
    }
    if (mustRestartInitialReplay) {
      initialReplayRuntimeRef.current = null;
      rawTailSettledRef.current = false;
    }
    if (pendingCommit && !pendingCommitLanded) {
      transcriptBackfillCommitPendingRef.current = null;
    }
    pendingBackfillScrollAnchorRef.current = null;
    setTranscriptBackfillView((current) => (
      current.runtimeId === session.runtime_id && current.state === 'loading'
        ? { runtimeId: session.runtime_id, state: 'idle' }
        : current
    ));
  }, [
    isVisible,
    session.runtime_id,
    transcriptBackfillCommitMarker,
  ]);

  useLayoutEffect(() => {
    const pendingCommit = transcriptBackfillCommitPendingRef.current;
    if (transcriptBackfillCommitMarker
      && transcriptBackfillCommitMatches(pendingCommit, transcriptBackfillCommitMarker)) {
      const marker = transcriptBackfillCommitMarker;
      transcriptCommitRecovery.acknowledge('backfill', marker);
      const presentation = resolveTranscriptBackfillPresentation(
        marker.resultStatus, marker.acknowledgedSeq, marker.partialVersionAtStart,
        includePendingTranscriptPartialObservation(
          transcriptPartialObservationRef.current, pendingTranscriptPartialObservationRef.current, marker,
        ),
      );
      transcriptPartialObservationRef.current = presentation.partialObservation;
      if (presentation.state === 'idle') {
        pendingTranscriptPartialObservationRef.current = null;
        partialReplayRetryRef.current = { attempts: 0, nextAt: 0 };
      }
      if (marker.clearProvisionalGaps) {
        rawTailSeamsRef.current = [];
        initialReplayUnloadedGapStartsRef.current = [];
      }
      rawTailSettledRef.current = marker.rawTailSettled;
      setTranscriptBackfillView({ runtimeId: marker.runtimeId, state: presentation.state });
      transcriptBackfillCommitPendingRef.current = null;
      initialReplayRuntimeRef.current = session.runtime_id;
      lastSeenSeqRef.current = resolveCommittedReplayCursor(
        lastSeenSeqRef.current,
        transcriptBackfillCommitMarker.acknowledgedSeq,
        transcriptBackfillCommitMarker.resetLastSeen
          && lastSeenSeqRef.current === transcriptBackfillCommitMarker.startedWithSeq,
      );
    }
  }, [session.runtime_id, transcriptBackfillCommitMarker]);

  useLayoutEffect(() => {
    const marker = pollReplayCommitMarker;
    const currentScope = runtimeRequestScopeRef.current;
    if (
      !marker
      || marker.runtimeId !== currentScope.runtimeId
      || marker.generation !== currentScope.generation
    ) {
      return;
    }

    transcriptCommitRecovery.acknowledge('poll', marker);
    if (marker.isInitialReplay) {
      initialReplayRuntimeRef.current = marker.runtimeId;
      if (!rawTailSettledRef.current) {
        initialReplayUnloadedGapStartsRef.current = marker.initialUnloadedGapStarts;
      }
      if (marker.resetLastSeen) {
        lastSeenSeqRef.current = resolveCommittedReplayCursor(
          lastSeenSeqRef.current,
          marker.acknowledgedSeq,
          true,
        );
      }
      if (marker.clearRawTailSeams) {
        rawTailSeamsRef.current = [];
      }
      if (marker.rawTailSettled) {
        rawTailSettledRef.current = true;
        initialReplayUnloadedGapStartsRef.current = [];
      }
    }
    if (!marker.resetLastSeen && marker.acknowledgedSeq != null) {
      lastSeenSeqRef.current = resolveCommittedReplayCursor(
        lastSeenSeqRef.current,
        marker.acknowledgedSeq,
        false,
      );
    }
    if (marker.partial) {
      const pendingPartial = pendingTranscriptPartialObservationRef.current;
      if (transcriptBackfillCommitMatches(pendingPartial, marker)) {
        pendingTranscriptPartialObservationRef.current = null;
      }
    }
  }, [pollReplayCommitMarker]);

  const isRuntimeRequestCurrent = useCallback((scope: {
    runtimeId: string;
    generation: number;
  }) => {
    const currentScope = runtimeRequestScopeRef.current;
    return currentScope.runtimeId === scope.runtimeId
      && currentScope.generation === scope.generation;
  }, []);

  useLayoutEffect(() => {
    if (!pollReplayCommitMarker || !isRuntimeRequestCurrent(pollReplayCommitMarker)) {
      return;
    }
    const marker = pollReplayCommitMarker;
    recordPerfMark('nativeTranscript.poll-commit', {
      runtimeId: marker.runtimeId,
      generation: marker.generation,
      attemptId: marker.attemptId,
      acknowledgedSeq: marker.acknowledgedSeq,
    });
    // Clear a read failure only after its replacement has actually committed.
    // An older queued transition must not hide a newer failure.
    setTranscriptPollFailure((current) => (
      current?.runtimeId === marker.runtimeId
      && current.generation <= marker.generation
      && current.attemptId <= marker.attemptId
        ? null
        : current
    ));
  }, [isRuntimeRequestCurrent, pollReplayCommitMarker]);

  const captureBackfillReadingAnchor = useCallback((
    commit: TranscriptBackfillCommitIdentity,
  ) => {
    const container = containerRef.current;
    if (!container || !autoScrollDetachedRef.current) {
      pendingBackfillScrollAnchorRef.current = null;
      return;
    }
    const containerRect = container.getBoundingClientRect();
    const items = container.querySelectorAll<HTMLElement>('[data-transcript-item-key]');
    const firstVisible = Array.from(items).find((item) => {
      const rect = item.getBoundingClientRect();
      return rect.bottom > containerRect.top && rect.top < containerRect.bottom;
    });
    pendingBackfillScrollAnchorRef.current = {
      commit,
      key: firstVisible?.dataset.transcriptItemKey ?? null,
      viewportTopOffset: firstVisible
        ? firstVisible.getBoundingClientRect().top - containerRect.top
        : 0,
      scrollTop: container.scrollTop,
      scrollHeight: container.scrollHeight,
    };
  }, []);

  const handleComposerTextChange = useCallback((value: string) => {
    composerTextRef.current = value;
    const hasDraft = value.trim().length > 0;
    if (composerHasDraftRef.current !== hasDraft) {
      composerHasDraftRef.current = hasDraft;
      setComposerHasDraft(hasDraft);
    }
  }, []);

  const clearComposerDraft = useCallback(() => {
    handleComposerTextChange('');
    setComposerDraftRevision((revision) => revision + 1);
  }, [handleComposerTextChange]);

  const sessionUsage = useMemo(() => {
    const previous = sessionUsageDerivationRef.current;
    if (!previous) {
      const fold = foldSessionUsageEvents(null, events);
      sessionUsageDerivationRef.current = {
        runtimeId: events.length ? events[0]!.runtime_id : null,
        consumedSeq: latestEventSeq(events),
        consumedCount: events.length,
        fold,
      };
      return buildSessionUsageState(fold);
    }
    const selection = selectEventAppendRange(
      events,
      previous.consumedSeq,
      previous.consumedCount,
      previous.runtimeId,
    );
    if (selection.mode === 'reset') {
      const fold = foldSessionUsageEvents(null, events);
      sessionUsageDerivationRef.current = {
        runtimeId: events.length ? events[0]!.runtime_id : null,
        consumedSeq: latestEventSeq(events),
        consumedCount: events.length,
        fold,
      };
      return buildSessionUsageState(fold);
    }
    if (selection.mode === 'append') {
      const fold = foldSessionUsageEvents(previous.fold, selection.appended);
      sessionUsageDerivationRef.current = {
        runtimeId: previous.runtimeId,
        consumedSeq: latestEventSeq(events),
        consumedCount: previous.consumedCount + selection.appended.length,
        fold,
      };
      return buildSessionUsageState(fold);
    }
    // Idle: events unchanged for this fold (or pruned from the head — the
    // running totals already account for pruned events).
    return buildSessionUsageState(previous.fold);
  }, [events]);
  const backgroundTaskEvents = useMemo(() => {
    const fold = foldEventSubset(backgroundTaskEventsFoldRef.current, events, isBackgroundTaskEvent);
    backgroundTaskEventsFoldRef.current = fold;
    return fold.relevant;
  }, [events]);
  const backgroundTaskModel = useMemo(
    () => deriveWorkspaceBackgroundTasks(session, backgroundTaskEvents),
    [backgroundTaskEvents, session.background_tasks, session.last_event_seq],
  );
  const activeBackgroundTaskCount = backgroundTaskModel.active.length;
  const [bgTasksDismissed, setBgTasksDismissed] = useState(false);
  useEffect(() => {
    if (backgroundTaskModel.active.length > 0) setBgTasksDismissed(false);
  }, [backgroundTaskModel.active.length]);

  const refreshSessionUsage = useCallback(() => {
    if (session.provider !== 'claude') return;
    void queryNativeSessionUsage(session.runtime_id).catch((error) => {
      console.debug('Failed to query native session usage:', error);
    });
  }, [queryNativeSessionUsage, session.provider, session.runtime_id]);
  const checkpointEvents = useMemo(() => {
    const fold = foldEventSubset(checkpointEventsFoldRef.current, events, isUserPromptCheckpointEvent);
    checkpointEventsFoldRef.current = fold;
    return fold.relevant;
  }, [events]);
  const fileCheckpoints = useMemo(
    () => deriveNativeFileCheckpoints(checkpointEvents),
    [checkpointEvents],
  );
  const checkpointByMessageId = useMemo(
    () => mapCheckpointsToUserPromptMessages(checkpointEvents),
    [checkpointEvents],
  );

  const clearFileRewindTimeout = useCallback(() => {
    if (fileRewindTimeoutRef.current !== null) {
      window.clearTimeout(fileRewindTimeoutRef.current);
      fileRewindTimeoutRef.current = null;
    }
  }, []);

  useEffect(() => clearFileRewindTimeout, [clearFileRewindTimeout]);

  useEffect(() => {
    if (!selectedFileCheckpoint) {
      return;
    }

    const nextSelected = fileCheckpoints.find(
      (checkpoint) => checkpoint.checkpointId === selectedFileCheckpoint.checkpointId,
    );
    if (nextSelected) {
      setSelectedFileCheckpoint(nextSelected);
      return;
    }

    setSelectedFileCheckpoint(null);
    setIsRestoreDialogOpen(false);
  }, [fileCheckpoints, selectedFileCheckpoint]);

  const clearExternalActionsCloseTimer = useCallback(() => {
    if (externalActionsCloseTimerRef.current !== null) {
      window.clearTimeout(externalActionsCloseTimerRef.current);
      externalActionsCloseTimerRef.current = null;
    }
  }, []);

  const openExternalActionsMenu = useCallback(() => {
    clearExternalActionsCloseTimer();
    setIsExternalActionsOpen(true);
  }, [clearExternalActionsCloseTimer]);

  const closeExternalActionsMenu = useCallback(() => {
    clearExternalActionsCloseTimer();
    setIsExternalActionsOpen(false);
  }, [clearExternalActionsCloseTimer]);

  const scheduleExternalActionsClose = useCallback(() => {
    clearExternalActionsCloseTimer();
    externalActionsCloseTimerRef.current = window.setTimeout(() => {
      closeExternalActionsMenu();
    }, 180);
  }, [clearExternalActionsCloseTimer, closeExternalActionsMenu]);

  const handleExternalActionsOpenChange = useCallback((open: boolean) => {
    if (open) {
      openExternalActionsMenu();
      return;
    }

    closeExternalActionsMenu();
  }, [closeExternalActionsMenu, openExternalActionsMenu]);

  useEffect(() => {
    return () => {
      clearExternalActionsCloseTimer();
    };
  }, [clearExternalActionsCloseTimer]);

  const refreshGitSnapshot = useCallback(async () => {
    const requestSeq = gitSnapshotRequestSeqRef.current + 1;
    gitSnapshotRequestSeqRef.current = requestSeq;
    const projectDir = reviewSession.project_dir;

    if (!projectDir) {
      setGitSnapshot(null);
      return;
    }

    setIsRefreshingGitSnapshot(true);
    try {
      const snapshot = await getWorkspaceGitSnapshot(projectDir);
      if (gitSnapshotRequestSeqRef.current === requestSeq) {
        setGitSnapshot(snapshot);
      }
    } catch (error) {
      if (gitSnapshotRequestSeqRef.current === requestSeq) {
        setGitSnapshot({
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
      if (gitSnapshotRequestSeqRef.current === requestSeq) {
        setIsRefreshingGitSnapshot(false);
      }
    }
  }, [getWorkspaceGitSnapshot, reviewSession.project_dir]);

  // Filesystem truth for the 会话写入 list: files modified at/after session
  // start, regardless of which tool (Write, bash redirection, script) produced
  // them. Errors degrade to event-derived detection only.
  const refreshRecentFiles = useCallback(async () => {
    const requestSeq = recentFilesRequestSeqRef.current + 1;
    recentFilesRequestSeqRef.current = requestSeq;
    const projectDir = reviewSession.project_dir;
    const sinceMs = Date.parse(session.created_at);

    if (!projectDir || !Number.isFinite(sinceMs) || sinceMs <= 0) {
      setRecentFiles(null);
      return;
    }

    try {
      const files = await getWorkspaceRecentFiles(projectDir, sinceMs);
      if (recentFilesRequestSeqRef.current === requestSeq) {
        setRecentFiles(files);
      }
    } catch {
      if (recentFilesRequestSeqRef.current === requestSeq) {
        setRecentFiles(null);
      }
    }
  }, [getWorkspaceRecentFiles, session.created_at, reviewSession.project_dir]);

  useEffect(() => {
    // Flush the outgoing runtime's mirror immediately on session switch
    // (under its own runtime id — latestEventsRef still holds its events).
    if (
      activeCacheRuntimeRef.current
      && activeCacheRuntimeRef.current !== session.runtime_id
      && latestEventsRef.current.length > 0
    ) {
      writeCachedNativeEvents(
        activeCacheRuntimeRef.current,
        latestEventsRef.current,
        rawTailSeamsRef.current,
      );
    }
    activeCacheRuntimeRef.current = session.runtime_id;

    const cached = initialCacheRef.current ?? readCachedNativeEvents(session.runtime_id);
    initialCacheRef.current = null;
    const cachedEvents = cached.events;
    const initialPrompts = createInitialLocalUserPrompts(
      initialPrompt,
      initialImages,
      initialAnnotations,
    );

    lastSeenSeqRef.current = latestEventSeq(cachedEvents);
    latestEventsRef.current = cachedEvents;
    observedUserPromptClientMessageIdsRef.current = observedUserPromptClientMessageIds(cachedEvents);
    previousMessagesRef.current = [];
    transcriptDerivationRef.current = null;
    sessionUsageDerivationRef.current = null;
    reviewFoldRef.current = null;
    attentionEventsFoldRef.current = null;
    checkpointEventsFoldRef.current = null;
    backgroundTaskEventsFoldRef.current = null;
    todoEventsFoldRef.current = null;
    previousTodosRef.current = null;
    rawTailSeamsRef.current = cached.seams;
    initialReplayUnloadedGapStartsRef.current = [];
    rawTailSettledRef.current = false;
    partialReplayRetryRef.current = { attempts: 0, nextAt: 0 };
    transcriptPartialObservationRef.current = {
      version: 0,
      throughSeq: null,
      unknownRange: false,
    };
    lastSummaryRefreshTimestampRef.current = 0;
    autoScrollDetachedRef.current = false;
    prevEventCountRef.current = 0;
    setEvents(cachedEvents);
    setTranscriptBackfillView({ runtimeId: session.runtime_id, state: 'idle' });
    const recoveredDraft = readRecoveryDraft(
      recoveryDraftKey('live', session.runtime_id), isRecoveringWebcontent(),
    );
    if (recoveredDraft) {
      handleComposerTextChange(recoveredDraft.text);
      setComposerDraftRevision((revision) => revision + 1);
    } else {
      clearComposerDraft();
    }
    setComposerPlanModeEnabled(isNativeSessionPlanRuntime(session));
    setLocalUserPrompts(initialPrompts);
    setSelectedFileCheckpoint(null);
    setIsRestoreDialogOpen(false);
    setIsRewindingFiles(false);
    clearFileRewindTimeout();
    pendingRewindCheckpointIdRef.current = null;
    pendingRewindStartSeqRef.current = 0;
    setReviewPanelOpen(false);
    gitSnapshotRequestSeqRef.current += 1;
    setGitSnapshot(null);
    setIsRefreshingGitSnapshot(false);
    cancellingNativeQueuedPromptIdsRef.current.clear();
    pendingQueuedSendPromisesRef.current.clear();
    recentFilesRequestSeqRef.current += 1;
    setRecentFiles(null);
  }, [
    clearComposerDraft,
    handleComposerTextChange,
    clearFileRewindTimeout,
    initialAnnotations,
    initialImages,
    initialPrompt,
    session.runtime_id,
  ]);

  useEffect(() => {
    environmentUpdateRequestSeqRef.current += 1;
    pendingEnvironmentUpdateRef.current = null;
    initialReplayRuntimeRef.current = null;
  }, [session.runtime_id]);

  useEffect(() => {
    gitSnapshotRequestSeqRef.current += 1;
    setGitSnapshot(null);
    setIsRefreshingGitSnapshot(false);
    recentFilesRequestSeqRef.current += 1;
    setRecentFiles(null);
  }, [session.project_dir]);

  const latestConfigOptions = session.config_options ?? null;
  const latestConfigOptionsKey = useMemo(
    () => (latestConfigOptions ? JSON.stringify(latestConfigOptions) : ''),
    [latestConfigOptions],
  );
  const latestConfigOptionsRef = useRef(latestConfigOptions);
  latestConfigOptionsRef.current = latestConfigOptions;

  useEffect(() => {
    const configOptions = latestConfigOptionsRef.current;
    const nextRuntimePermMode = nativeSessionRuntimePermMode(session);
    const nextDisplayPermMode = normalizePermissionModeName(session.perm_mode, defaultPermissionMode);
    setSessionEnv((prev) => (prev === session.env_name ? prev : session.env_name));
    setSessionRuntimePermMode((prev) => (prev === nextRuntimePermMode ? prev : nextRuntimePermMode));
    setSessionDisplayPermMode((prev) => (prev === nextDisplayPermMode ? prev : nextDisplayPermMode));
    const authoritativeModel = session.model ?? configOptions?.current_model ?? null;
    setSessionModel((prev) => (prev === authoritativeModel ? prev : authoritativeModel));
    const authoritativeEffort = session.effort ?? (configOptions?.supports_effort
      ? configOptions.current_effort
      : null);
    const supportedLevels = session.provider === 'agy'
      ? (resolveAgyEffortLevels(
          authoritativeModel,
          resolveAgyModelsForControl({ catalog: agyModels ?? [], liveConfigOptions: configOptions }),
          configOptions,
        ) as EffortLevel[])
      : null;
    const nextEffort = supportedLevels && supportedLevels.length > 0
      ? clampEffortToSupportedLevels(authoritativeEffort, supportedLevels)
      : normalizeEffortForProvider(authoritativeEffort, session.provider);
    setSessionEffort((prev) => (prev === nextEffort ? prev : nextEffort));
  }, [
    agyModels,
    defaultPermissionMode,
    latestConfigOptionsKey,
    session.effort,
    session.env_name,
    session.model,
    session.perm_mode,
    session.provider,
    session.runtime_id,
    session.runtime_perm_mode,
  ]);

  const unconfirmedLocalUserPrompts = useMemo(
    () => filterConfirmedLocalUserPrompts(localUserPrompts, events),
    [events, localUserPrompts],
  );

  usePruneConfirmedLocalUserPrompts(
    events,
    localUserPrompts,
    unconfirmedLocalUserPrompts,
    setLocalUserPrompts,
  );

  const nativeQueuedPromptPresentation = useMemo(
    () => partitionNativeQueuedPromptPresentation(unconfirmedLocalUserPrompts),
    [unconfirmedLocalUserPrompts],
  );

  const composerQueuedMessages = useMemo<ComposerQueuedMessage[]>(
    () => [
      ...nativeQueuedPromptPresentation.composerQueuedMessages,
      ...queuedMessages,
    ],
    [nativeQueuedPromptPresentation.composerQueuedMessages, queuedMessages],
  );

  const replayLocalPrompts = useMemo(
    () => splitLocalUserPromptsForReplay(nativeQueuedPromptPresentation.transcriptPrompts),
    [nativeQueuedPromptPresentation.transcriptPrompts],
  );

  const transcriptTerminalError = session.status === 'error'
    ? session.last_error ?? null
    : null;

  const transcriptDerivation = useMemo(() => {
    const baseMessages = buildBaseMessages(seedMessages, replayLocalPrompts.initialPrompt);
    const tokens = { seedMessages, prompts: replayLocalPrompts };
    const scope = runtimeRequestScopeRef.current;
    const authoritativeReplay = transcriptBackfillCommitMarker?.runtimeId === scope.runtimeId
      && transcriptBackfillCommitMarker.generation === scope.generation
      && transcriptBackfillCommitMarker.clearProvisionalGaps
      && !transcriptBackfillCommitMatches(transcriptDerivationBackfillMarkerRef.current, transcriptBackfillCommitMarker)
      ? transcriptBackfillCommitMarker : null;
    // Cache/prune seams are proven presentation-only boundaries. While the
    // initial limited replay is still being recovered, its sparse anchors are
    // presentation-only too: show one recovery status instead of inserting a
    // transcript message for every temporary sequence jump.
    const suppressedGapStarts = () => {
      const knownSeams = authoritativeReplay ? [] : rawTailSeamsRef.current;
      // The poll marker and events render together, before the layout effect
      // copies the marker into refs. Reading only the refs here would fold an
      // unloaded seam into a gap message that incremental appends then retain.
      const scope = runtimeRequestScopeRef.current;
      const initialReplayMarker = pollReplayCommitMarker?.isInitialReplay
        && pollReplayCommitMarker.runtimeId === scope.runtimeId
        && pollReplayCommitMarker.generation === scope.generation
        && !(transcriptBackfillCommitMarker?.runtimeId === scope.runtimeId
          && transcriptBackfillCommitMarker.generation === scope.generation
          && transcriptBackfillCommitMarker.commitId > pollReplayCommitMarker.commitId)
        ? pollReplayCommitMarker
        : null;
      const unloadedGapStarts = authoritativeReplay ? [] : initialReplayMarker
        ? initialReplayMarker.initialUnloadedGapStarts
        : (!rawTailSettledRef.current ? initialReplayUnloadedGapStartsRef.current : []);
      const suppressed = new Set([
        ...knownSeams,
        ...unloadedGapStarts,
      ]);
      return suppressed.size > 0 ? suppressed : undefined;
    };
    const resetState = () => deriveTranscriptReset(
      baseMessages,
      replayLocalPrompts.remainingPrompts,
      events,
      transcriptTerminalError,
      { tokens, suppressGapBeforeSeqs: suppressedGapStarts() },
    );

    const previousState = transcriptDerivationRef.current;
    let state: TranscriptDerivationState;
    if (!previousState) {
      state = resetState();
    } else if (authoritativeReplay
      && !transcriptBackfillCommitMatches(transcriptDerivationBackfillMarkerRef.current, authoritativeReplay)) {
      // A full snapshot can confirm that a cached seam is a real hole, even
      // when its last seq/count match the cache. Refold with its own metadata.
      state = resetState();
    } else if (
      previousState.seedMessages !== seedMessages
      || previousState.prompts !== replayLocalPrompts
    ) {
      // Seed/prompt inputs changed: rebuild only the head and refresh the
      // prompt queue; every event-derived message keeps its identity.
      state = rebaseTranscriptHead(
        previousState,
        baseMessages,
        events,
        replayLocalPrompts.remainingPrompts,
        tokens,
        suppressedGapStarts(),
      );
    } else {
      const selection = selectTranscriptAppendEvents(events, previousState);
      if (selection.mode === 'reset') {
        state = resetState();
      } else if (selection.mode === 'append') {
        state = deriveTranscriptAppend(
          previousState,
          selection.appended,
          suppressedGapStarts(),
        );
      } else {
        state = previousState;
      }
    }
    // Terminal error is a finalize-only input; never refold for it.
    if (state.terminalError !== transcriptTerminalError) {
      state = { ...state, terminalError: transcriptTerminalError };
    }
    return state;
  }, [events, pollReplayCommitMarker, replayLocalPrompts, seedMessages, transcriptBackfillCommitMarker, transcriptTerminalError]);

  useLayoutEffect(() => {
    transcriptDerivationRef.current = transcriptDerivation;
    transcriptDerivationBackfillMarkerRef.current = transcriptBackfillCommitMarker;
  }, [transcriptDerivation, transcriptBackfillCommitMarker]);
  const rawMessages = useMemo(() => finalizeTranscriptMessages(transcriptDerivation), [transcriptDerivation]);

  const messages = useMemo(
    () => stabilizeMessageRefs(rawMessages, previousMessagesRef.current),
    [rawMessages],
  );

  // Fork-from-turn anchor: rebuilt every render from the latest session and
  // transcript, but the callback handed to memoized bubbles stays stable.
  const forkTurnImplRef = useRef<(message: ConversationMessageData) => void>(() => {});
  forkTurnImplRef.current = (message: ConversationMessageData) => {
    if (readOnly || !onForkTurnRequest) {
      return;
    }
    if (session.provider !== 'claude' || !session.provider_session_id?.trim()) {
      return;
    }
    if (!isForkableProviderMessageUuid(message.uuid)) {
      return;
    }
    const index = messages.findIndex((candidate) => candidate.uuid === message.uuid);
    if (index < 0) {
      return;
    }
    onForkTurnRequest(
      {
        providerSessionId: session.provider_session_id,
        forkFromMessageId: message.uuid,
        seedMessages: messages.slice(0, index + 1),
        envName: session.env_name,
        permMode: session.perm_mode,
        workingDir: session.project_dir,
        effort: session.effort ?? null,
      },
      {
        turnPreview: getWorkspaceForkTurnPreview(message),
      },
    );
  };
  const handleForkTurn = useCallback((message: ConversationMessageData) => {
    forkTurnImplRef.current(message);
  }, []);

  const todoEvents = useMemo(() => {
    const fold = foldEventSubset(todoEventsFoldRef.current, events, isTodoRelevantEvent);
    todoEventsFoldRef.current = fold;
    return fold.relevant;
  }, [events]);
  const sessionTodos = useMemo(() => {
    const next = buildWorkspaceTodos(todoEvents, messages);
    if (areWorkspaceTodosEqual(previousTodosRef.current, next)) {
      return previousTodosRef.current!;
    }
    previousTodosRef.current = next;
    return next;
  }, [messages, todoEvents]);
  const reviewSummary = useMemo(() => {
    const previous = reviewFoldRef.current;
    if (!previous) {
      const fold = foldWorkspaceReviewEvents(null, events);
      reviewFoldRef.current = {
        runtimeId: events.length ? events[0]!.runtime_id : null,
        consumedSeq: latestEventSeq(events),
        consumedCount: events.length,
        fold,
      };
      return buildWorkspaceReviewSummaryFromFold(fold, gitSnapshot, reviewSession.project_dir, recentFiles);
    }
    const selection = selectEventAppendRange(
      events,
      previous.consumedSeq,
      previous.consumedCount,
      previous.runtimeId,
    );
    let fold = previous.fold;
    if (selection.mode === 'reset') {
      fold = foldWorkspaceReviewEvents(null, events);
      reviewFoldRef.current = {
        runtimeId: events.length ? events[0]!.runtime_id : null,
        consumedSeq: latestEventSeq(events),
        consumedCount: events.length,
        fold,
      };
    } else if (selection.mode === 'append') {
      fold = foldWorkspaceReviewEvents(previous.fold, selection.appended);
      reviewFoldRef.current = {
        runtimeId: previous.runtimeId,
        consumedSeq: latestEventSeq(events),
        consumedCount: previous.consumedCount + selection.appended.length,
        fold,
      };
    }
    // Idle: reuse the fold (pruned head is already accounted for). The git
    // snapshot and recent-file scan only participate in assembly, so their
    // refreshes never refold.
    return buildWorkspaceReviewSummaryFromFold(fold, gitSnapshot, reviewSession.project_dir, recentFiles);
  }, [events, gitSnapshot, recentFiles, reviewSession.project_dir]);
  const reviewModel = useMemo(
    () => {
      if (!isReviewPopoverOpen && !isReviewDetailOpen) {
        return null;
      }

      return buildWorkspaceReviewModel({
        session: reviewSession,
        events,
        messages,
        gitSnapshot,
        eventFold: reviewFoldRef.current?.fold,
        recentFiles,
      });
    },
    [events, gitSnapshot, recentFiles, isReviewPopoverOpen, isReviewDetailOpen, messages, reviewSession],
  );

  // Publish review summary to the status-strip entry pill while this live session owns the view.
  useEffect(() => {
    if (!isFocused || compact) {
      return;
    }
    setReviewEntry({
      envName: session.env_name,
      failedTools: reviewSummary.failedTools,
      changedFiles: reviewSummary.changedFiles,
      artifacts: reviewSummary.artifacts,
    });
  }, [
    compact,
    isFocused,
    session.env_name,
    reviewSummary.failedTools,
    reviewSummary.changedFiles,
    reviewSummary.artifacts,
    setReviewEntry,
  ]);

  useEffect(() => {
    previousMessagesRef.current = messages;
  }, [messages]);

  const flushCachedEvents = useCallback((options: { immediate?: boolean } = {}) => {
    cacheFlushPendingRef.current = false;
    if (cacheFlushIdleCancelRef.current) {
      cacheFlushIdleCancelRef.current();
      cacheFlushIdleCancelRef.current = null;
    }

    const write = () => {
      writeCachedNativeEvents(session.runtime_id, latestEventsRef.current, rawTailSeamsRef.current);
    };

    if (options.immediate) {
      write();
      return;
    }

    cacheFlushIdleCancelRef.current = scheduleAfterFirstPaint(() => {
      cacheFlushIdleCancelRef.current = null;
      write();
    }, { delayMs: 0, timeoutMs: 800 });
  }, [session.runtime_id]);

  const scheduleCacheFlush = useCallback(() => {
    cacheFlushPendingRef.current = true;
    if (cacheFlushTimerRef.current !== null) {
      return;
    }

    cacheFlushTimerRef.current = window.setTimeout(() => {
      cacheFlushTimerRef.current = null;
      if (cacheFlushPendingRef.current) {
        flushCachedEvents();
      }
    }, CACHE_FLUSH_MAX_INTERVAL_MS);
  }, [flushCachedEvents]);

  useLayoutEffect(() => {
    latestEventsRef.current = events;
  }, [events]);

  useEffect(() => {
    if (events.length > 0) {
      scheduleCacheFlush();
    }
  }, [events, scheduleCacheFlush]);

  // Bound the in-memory raw tail. Only at idle (never mid-send), only after
  // the initial replay/backfill settled for this runtime, and only past a
  // hysteresis margin over RAW_TAIL_LIMIT. Derivations fold incrementally, so
  // pruning never re-derives anything: append selections stay valid because
  // the newest events (the consumed marker) are always retained.
  useEffect(() => {
    if (
      !rawTailSettledRef.current
      || isSending
      || events.length <= RAW_TAIL_LIMIT + RAW_TAIL_PRUNE_MARGIN
    ) {
      return;
    }
    const pruned = pruneRawEventTail(events, RAW_TAIL_LIMIT);
    if (!pruned.prunedCount) {
      return;
    }
    rawTailSeamsRef.current = pruned.seams;
    setEvents(pruned.events);
  }, [events, isSending]);

  useEffect(() => () => {
    if (cacheFlushTimerRef.current !== null) {
      window.clearTimeout(cacheFlushTimerRef.current);
      cacheFlushTimerRef.current = null;
    }
    if (cacheFlushIdleCancelRef.current) {
      cacheFlushIdleCancelRef.current();
      cacheFlushIdleCancelRef.current = null;
    }
    if (latestEventsRef.current.length > 0) {
      flushCachedEvents({ immediate: true });
    }
  }, [flushCachedEvents]);

  // Idle/terminal sessions flush the mirror on idle; only while streaming
  // (processing/initializing) does the 10s trailing timer govern.
  useEffect(() => {
    if (
      session.status !== 'processing'
      && session.status !== 'initializing'
      && latestEventsRef.current.length > 0
    ) {
      flushCachedEvents();
    }
  }, [flushCachedEvents, session.status]);

  useEffect(() => {
    if (!isVisible || compact) {
      return;
    }

    const delay = isReviewPopoverOpen || isReviewDetailOpen ? 250 : 1200;
    const timeoutId = window.setTimeout(() => {
      void refreshGitSnapshot();
      void refreshRecentFiles();
    }, delay);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [
    compact,
    events.length,
    isReviewPopoverOpen,
    isReviewDetailOpen,
    isVisible,
    refreshGitSnapshot,
    refreshRecentFiles,
    session.status,
  ]);

  const refreshSummary = useCallback(async (options: { force?: boolean } = {}) => {
    const requestScope = {
      runtimeId: session.runtime_id,
      generation: runtimeRequestScopeRef.current.generation,
    };
    const now = Date.now();
    if (!options.force && now - lastSummaryRefreshTimestampRef.current < SUMMARY_REFRESH_COOLDOWN_MS) {
      return;
    }
    lastSummaryRefreshTimestampRef.current = now;
    const next = await getNativeSessionSummary(session.runtime_id);
    if (next && isRuntimeRequestCurrent(requestScope)) {
      onSessionUpdate(next);
    }
  }, [getNativeSessionSummary, isRuntimeRequestCurrent, onSessionUpdate, session.runtime_id]);

  const backfillInitialReplay = useCallback(async (automatic = false, previewEnd?: number | null) => {
    const requestScope = {
      runtimeId: session.runtime_id,
      generation: runtimeRequestScopeRef.current.generation,
    };
    if (!isVisible || !isRuntimeRequestCurrent(requestScope)) {
      return;
    }
    if (transcriptCommitRecovery.hasPending('backfill')) return;
    const activeRequest = transcriptBackfillRequestRef.current;
    if (activeRequest?.runtimeId === requestScope.runtimeId) {
      return;
    }
    activeRequest?.controller.abort();

    const request = {
      ...requestScope,
      controller: new AbortController(),
      startedWithSeq: latestEventSeq(latestEventsRef.current),
      partialVersionAtStart: transcriptPartialObservationRef.current.version,
    };
    transcriptBackfillRequestRef.current = request;
    rawTailSettledRef.current = false;
    if (!automatic) setTranscriptBackfillView({ runtimeId: requestScope.runtimeId, state: 'loading' });

    // The preview and live drain retain exact events. Only coalesce old text
    // before the raw tail and before any outstanding local prompt's anchor.
    const end = request.startedWithSeq ?? previewEnd ?? 0;
    const foldThrough = localUserPrompts.reduce(
      (cutoff, prompt) => Math.min(cutoff, prompt.afterEventSeq ?? cutoff),
      Math.max(0, end - RAW_TAIL_LIMIT - RAW_TAIL_PRUNE_MARGIN),
    );
    const result = await runTranscriptPagedBackfill({
      loadPage: (afterSeq, snapshotNewestSeq) => getNativeSessionEventPage(
        requestScope.runtimeId,
        afterSeq,
        snapshotNewestSeq,
        NATIVE_TRANSCRIPT_REPLAY_PAGE_LIMIT,
        foldThrough || undefined,
      ),
      isComplete: replayBatchCoversAvailableSequenceRange,
      physicalRequestKey: `${requestScope.runtimeId}:display:${foldThrough}`,
      physicalRequestScope: requestScope.runtimeId,
      signal: request.controller.signal,
    });

    if (
      !isRuntimeRequestCurrent(requestScope)
      || transcriptBackfillRequestRef.current !== request
    ) {
      return;
    }
    transcriptBackfillRequestRef.current = null;

    const retry = partialReplayRetryRef.current;
    retry.nextAt = performance.now() + Math.min(
      PARTIAL_REPLAY_RETRY_MAX_MS, PARTIAL_REPLAY_RETRY_BASE_MS * 2 ** Math.min(retry.attempts, 5),
    );
    retry.attempts += 1;
    if (result.status === 'cancelled') {
      return;
    }
    if (result.status === 'error') {
      console.error('Failed to backfill native session transcript:', result.error);
      setTranscriptBackfillView({ runtimeId: requestScope.runtimeId, state: 'error' });
      return;
    }

    const fullBatch = result.value;
    const resolution = transcriptBackfillIntegrity(result.status, fullBatch);
    const replayCursor = fullBatch.newest_available_seq ?? latestEventSeq(fullBatch.events);

    const presentationAtCommit = () => resolveTranscriptBackfillPresentation(
      result.status, replayCursor, request.partialVersionAtStart,
      includePendingTranscriptPartialObservation(
        transcriptPartialObservationRef.current, pendingTranscriptPartialObservationRef.current, requestScope,
      ),
    );
    const updateEvents = memoizeReplayUpdater(createTranscriptBackfillEventUpdate(
      result.status,
      fullBatch,
      request.startedWithSeq,
    ));
    const commitMarker = {
      ...requestScope,
      commitId: transcriptBackfillCommitSequenceRef.current + 1,
      acknowledgedSeq: replayCursor,
      resultStatus: result.status,
      partialVersionAtStart: request.partialVersionAtStart,
      clearProvisionalGaps: resolution.clearProvisionalGaps,
      rawTailSettled: resolution.rawTailSettled,
      startedWithSeq: request.startedWithSeq,
      resetLastSeen: replayCursor == null
        && result.status === 'success'
        && lastSeenSeqRef.current === request.startedWithSeq,
    };
    transcriptBackfillCommitSequenceRef.current = commitMarker.commitId;
    transcriptBackfillCommitPendingRef.current = commitMarker;
    captureBackfillReadingAnchor(commitMarker);
    transcriptCommitRecovery.enqueue('backfill', commitMarker, (isOwned, canReplayEvents) => {
      setEvents((previous) => (
        canReplayEvents() ? updateEvents(previous) : previous
      ));
      setTranscriptBackfillView((current) => (
        isOwned()
          ? { runtimeId: requestScope.runtimeId, state: presentationAtCommit().state }
          : current
      ));
      setTranscriptBackfillCommitMarker((current) => (
        isOwned() ? commitMarker : current
      ));
    });

    if (sessionEventsNeedSummaryRefresh(fullBatch.events)) {
      void refreshSummary({ force: true });
    }
  }, [
    getNativeSessionEventPage,
    captureBackfillReadingAnchor,
    localUserPrompts,
    isRuntimeRequestCurrent,
    isVisible,
    refreshSummary,
    session.runtime_id,
  ]);

  const runPollEvents = useCallback(async () => {
    const requestScope = {
      runtimeId: session.runtime_id,
      generation: runtimeRequestScopeRef.current.generation,
    };
    const isInitialReplay = initialReplayRuntimeRef.current !== session.runtime_id;
    const sinceSeq = isInitialReplay ? null : lastSeenSeqRef.current;
    if (!isVisible || !isRuntimeRequestCurrent(requestScope)) {
      return false;
    }
    const partial = transcriptPartialObservationRef.current;
    if ((partial.throughSeq != null || partial.unknownRange)
      && performance.now() >= partialReplayRetryRef.current.nextAt) {
      void backfillInitialReplay(true);
    }
    if (transcriptCommitRecovery.hasPending('poll')) return false;
    const attemptId = ++transcriptPollAttemptRef.current;
    const startedAt = Date.now();
    const controller = new AbortController();
    incrementalReplayAbortRef.current?.abort();
    incrementalReplayAbortRef.current = controller;
    let batch: ReplayBatch;
    let replayPartial = false;
    try {
      const result = isInitialReplay
        ? await runTranscriptBackfillWithRetry({
          load: () => getNativeSessionEvents(
            session.runtime_id,
            null,
            INITIAL_EVENT_REPLAY_LIMIT,
            { preview: true },
          ),
          isComplete: () => true,
          physicalRequestKey: `${session.runtime_id}:initial`,
          physicalRequestScope: session.runtime_id,
          signal: controller.signal,
        })
        : await runTranscriptPagedBackfill({
          initialAfterSeq: sinceSeq,
          loadPage: (afterSeq, snapshotNewestSeq) => getNativeSessionEventPage(
            session.runtime_id,
            afterSeq,
            snapshotNewestSeq,
            NATIVE_TRANSCRIPT_REPLAY_PAGE_LIMIT,
          ),
          isComplete: (replay) => replayBatchCoversSequenceAfter(replay, sinceSeq),
          physicalRequestKey: `${session.runtime_id}:incremental`,
          physicalRequestScope: session.runtime_id,
          signal: controller.signal,
        });
      if (result.status === 'cancelled') {
        return false;
      }
      if (result.status === 'error') {
        if (isRuntimeRequestCurrent(requestScope)) {
          setTranscriptPollFailure({ ...requestScope, attemptId });
          recordPerfMark('nativeTranscript.poll-error', {
            ...requestScope,
            attemptId,
            afterSeq: sinceSeq,
            elapsedMs: Date.now() - startedAt,
            errorKind: result.error instanceof Error ? result.error.name : 'unknown',
          });
        }
        throw result.error;
      }
      batch = result.value;
      replayPartial = result.status === 'partial';
    } finally {
      if (incrementalReplayAbortRef.current === controller) {
        incrementalReplayAbortRef.current = null;
      }
    }
    if (!isRuntimeRequestCurrent(requestScope)) {
      return false;
    }
    const incrementalReplay = isInitialReplay
      ? null
      : inspectIncrementalTranscriptReplay(batch, replayPartial);
    addObservedUserPromptClientMessageIds(
      observedUserPromptClientMessageIdsRef.current,
      batch.events,
    );
    const initialReplayComplete = isInitialReplay
      && replayBatchCoversAvailableSequenceRange(batch);
    const acknowledgedSeq = incrementalReplay?.acknowledgedSeq ?? latestEventSeq(batch.events);
    const shouldCommit = isInitialReplay
      || batch.events.length > 0
      || incrementalReplay?.state === 'partial';

    if (shouldCommit) {
      recordPerfMark('nativeTranscript.poll-response', {
        ...requestScope,
        attemptId,
        afterSeq: sinceSeq,
        receivedMaxSeq: latestEventSeq(batch.events),
        eventCount: batch.events.length,
        elapsedMs: Date.now() - startedAt,
      });
      const commitMarker = {
        ...requestScope,
        attemptId,
        commitId: transcriptBackfillCommitSequenceRef.current + 1,
        isInitialReplay,
        acknowledgedSeq,
        resetLastSeen: Boolean(initialReplayComplete && batch.events.length === 0),
        rawTailSettled: Boolean(initialReplayComplete),
        clearRawTailSeams: Boolean(initialReplayComplete && batch.events.length === 0),
        initialUnloadedGapStarts: isInitialReplay && !initialReplayComplete
          ? batch.unloaded_gap_starts ?? []
          : [],
        partial: incrementalReplay?.state === 'partial',
      };
      transcriptBackfillCommitSequenceRef.current = commitMarker.commitId;
      if (commitMarker.partial) {
        const previousPartial = transcriptPartialObservationRef.current;
        if (previousPartial.throughSeq == null && !previousPartial.unknownRange) {
          partialReplayRetryRef.current = { attempts: 0, nextAt: performance.now() + PARTIAL_REPLAY_RETRY_BASE_MS };
        }
        const partialObservation = includePendingTranscriptPartialObservation(
          transcriptPartialObservationRef.current,
          pendingTranscriptPartialObservationRef.current,
          requestScope,
        );
        pendingTranscriptPartialObservationRef.current = {
          ...commitMarker,
          observation: markTranscriptPartialObservation(
            partialObservation,
            commitMarker.acknowledgedSeq,
          ),
        };
        // Integrity is accepted synchronously once this response is proven to
        // belong to the current runtime generation. The React marker still
        // gates cursor advancement, but must never be able to re-add a partial
        // warning after a newer authoritative full snapshot has covered it.
        transcriptPartialObservationRef.current =
          pendingTranscriptPartialObservationRef.current.observation;
      }

      // Shared by the transition commit and its flushSync recovery.
      const replayBatch = memoizeReplayUpdater((previous: SessionEventRecord[]) => {
        if (isInitialReplay && batch.events.length === 0) {
          return [];
        }
        return isInitialReplay
          ? mergeWorkspaceReplayEvents(previous, batch.events)
          : appendSessionEvents(previous, batch.events);
      });
      const commitPollReplay = (isOwned: () => boolean, canReplayEvents: () => boolean) => {
        if (batch.events.length > 0 || (isInitialReplay && initialReplayComplete)) {
          setEvents((previous) => (canReplayEvents() ? replayBatch(previous) : previous));
        }
        if (initialReplayComplete || incrementalReplay?.state === 'partial') {
          setTranscriptBackfillView((current) => {
            if (!isOwned()) {
              return current;
            }
            if (
              incrementalReplay?.state === 'partial'
              && !transcriptBackfillCommitMatches(
                pendingTranscriptPartialObservationRef.current,
                commitMarker,
              )
            ) {
              return current;
            }
            return {
              runtimeId: requestScope.runtimeId,
              state: incrementalReplay?.state === 'partial' ? 'partial' : 'idle',
            };
          });
        }
        setPollReplayCommitMarker((current) => (
          isOwned() ? commitMarker : current
        ));
      };

      transcriptCommitRecovery.enqueue(
        'poll',
        commitMarker,
        commitPollReplay,
        hasImmediateAttentionEvent(batch.events, hasActiveAttentionRef.current),
      );
    } else if (!transcriptBackfillCommitPendingRef.current) {
      // A successful empty page also confirms the live cursor is caught up.
      setTranscriptPollFailure((current) => (
        current?.runtimeId === requestScope.runtimeId
        && current.generation <= requestScope.generation
        && current.attemptId <= attemptId
          ? null
          : current
      ));
    }

    if (isInitialReplay && !initialReplayComplete) {
      void backfillInitialReplay(false, latestEventSeq(batch.events));
    }

    return sessionEventsNeedSummaryRefresh(batch.events);
  }, [
    backfillInitialReplay,
    getNativeSessionEventPage,
    getNativeSessionEvents,
    isRuntimeRequestCurrent,
    isVisible,
    session.runtime_id,
  ]);

  // Timer ticks and direct post-action refreshes share one whole-drain lease.
  // Page-level request de-duplication alone cannot stop two callers from
  // committing different snapshots out of order.
  const pollEvents = useCallback((): Promise<boolean> => {
    const inFlight = pollEventsInFlightRef.current;
    if (inFlight?.runtimeId === session.runtime_id) {
      return inFlight.promise;
    }

    const promise = runPollEvents();
    const lease = { runtimeId: session.runtime_id, promise };
    pollEventsInFlightRef.current = lease;
    void promise.finally(() => {
      if (pollEventsInFlightRef.current === lease) {
        pollEventsInFlightRef.current = null;
      }
    }).catch(() => {});
    return promise;
  }, [runPollEvents, session.runtime_id]);

  const attentionEvents = useMemo(() => {
    const fold = foldEventSubset(attentionEventsFoldRef.current, events, isAttentionRelevantEvent);
    attentionEventsFoldRef.current = fold;
    return fold.relevant;
  }, [events]);
  const attentionState = useMemo(
    () => extractAttentionState(attentionEvents),
    [attentionEvents],
  );
  hasActiveAttentionRef.current = Boolean(
    attentionState.permissions.length
    || attentionState.prompts.length
    || attentionState.terminalPrompt,
  );

  const pollActivity = isSending
    || session.status === 'initializing'
    || session.status === 'processing'
    ? 'active'
    : isTerminalStatus(session.status)
      ? 'terminal'
      : 'idle';
  const pollIntervalMs = transcriptPollFailure?.runtimeId === session.runtime_id
    ? FAILED_POLL_INTERVAL_MS
    : !isFocused
      ? BACKGROUND_PANE_POLL_INTERVAL_MS[pollActivity]
      : pollActivity === 'active'
        ? ACTIVE_POLL_INTERVAL_MS
        : pollActivity === 'terminal'
          ? TERMINAL_POLL_INTERVAL_MS
          : IDLE_POLL_INTERVAL_MS;

  useEffect(() => {
    if (!isVisible) {
      return;
    }

    let cancelled = false;
    let timeoutId: number | null = null;

    const scheduleNextTick = () => {
      if (cancelled) {
        return;
      }

      timeoutId = window.setTimeout(() => {
        void tick();
      }, pollIntervalMs);
    };

    const tick = async () => {
      if (cancelled) {
        return;
      }

      // Backpressure: the cursor only advances once the previous batch has
      // committed, so polling now would re-read the same events and the extra
      // update would keep interrupting that commit on a busy machine.
      if (tickInFlightRef.current || transcriptCommitRecovery.hasPending('poll')) {
        scheduleNextTick();
        return;
      }

      tickInFlightRef.current = true;
      try {
        const forceSummary = await pollEvents();
        if (cancelled) {
          return;
        }
        await refreshSummary({ force: forceSummary });
      } catch (error) {
        if (!cancelled) {
          console.error('Failed to poll native session:', error);
        }
      } finally {
        tickInFlightRef.current = false;
        scheduleNextTick();
      }
    };

    void tick();

    return () => {
      cancelled = true;
      if (timeoutId != null) {
        window.clearTimeout(timeoutId);
      }
    };
  }, [isVisible, pollEvents, pollIntervalMs, refreshSummary]);

  const cancelPendingAutoScroll = useCallback(() => {
    if (scrollFrameRef.current !== null) {
      cancelAnimationFrame(scrollFrameRef.current);
      scrollFrameRef.current = null;
    }
    if (scrollSettleTimeoutRef.current !== null) {
      window.clearTimeout(scrollSettleTimeoutRef.current);
      scrollSettleTimeoutRef.current = null;
    }
    programmaticScrollRef.current = false;
  }, []);

  // Detect user scroll-away to suppress auto-scroll
  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const handleScroll = () => {
      // `display:none` live-session panes can emit a scroll event while their
      // geometry and scrollTop collapse to zero. That is not a user gesture:
      // treating it as one can clear the detached reading state, so the
      // parent auto-scroll races the transcript's switch-back restoration.
      if (!isVisible || container.clientWidth <= 0 || container.clientHeight <= 0) {
        return;
      }
      if (programmaticScrollRef.current) {
        // The scroll position materially differs from the exact value the
        // programmatic pin assigned → the user intervened mid-sequence
        // (scrollbar drag, touch pan). Cancel the pin immediately instead of
        // waiting for the wheel event, which never fires for those gestures.
        const distanceFromBottom = container.scrollHeight - container.clientHeight - container.scrollTop;
        if (isTranscriptUserScrollIntervention({
          programmaticTarget: lastProgrammaticScrollTopRef.current,
          currentScrollTop: container.scrollTop,
          distanceFromBottom,
        })) {
          cancelPendingAutoScroll();
          autoScrollDetachedRef.current = true;
        } else {
          // A shrink clamp moved us while staying at the tail: later checks in
          // this sequence compare against where we actually are now.
          lastProgrammaticScrollTopRef.current = container.scrollTop;
        }
        return;
      }
      autoScrollDetachedRef.current = !isNearBottom(container);
    };
    const handleWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) {
        cancelPendingAutoScroll();
        autoScrollDetachedRef.current = true;
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!SCROLL_UP_KEYS.has(event.key)) {
        return;
      }
      // Keyboard scroll-away must cancel the pin before the browser scrolls:
      // the scroll event alone would only detach after the position moved.
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) {
        return;
      }
      cancelPendingAutoScroll();
      autoScrollDetachedRef.current = true;
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    container.addEventListener('wheel', handleWheel, { passive: true });
    container.addEventListener('keydown', handleKeyDown);
    return () => {
      container.removeEventListener('scroll', handleScroll);
      container.removeEventListener('wheel', handleWheel);
      container.removeEventListener('keydown', handleKeyDown);
    };
  }, [cancelPendingAutoScroll, isVisible, session.runtime_id]);

  // Unified content-resize scroll control (diagnosis candidate 1): tool digest
  // auto expand/collapse, markdown image loads and the lazy code-highlighter
  // swap change content height AFTER the event-count-driven pin ladder above
  // has finished its fixed passes. In follow mode a resize re-pins to the
  // bottom; in reading mode the first visible item (captured at the last real
  // scroll, i.e. before the resize) is re-applied, so late growth above the
  // viewport can no longer move the reading position.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !isVisible) {
      return;
    }
    const pinToBottomAfterResize = (target: HTMLElement) => {
      programmaticScrollRef.current = true;
      scrollToLatest(target);
      lastProgrammaticScrollTopRef.current = target.scrollTop;
      requestAnimationFrame(() => {
        scrollToLatest(target);
        lastProgrammaticScrollTopRef.current = target.scrollTop;
        // The event-count ladder owns the flag while it is still settling;
        // otherwise this two-pass pin is complete.
        if (scrollFrameRef.current === null && scrollSettleTimeoutRef.current === null) {
          programmaticScrollRef.current = false;
        }
      });
    };
    const controller = attachTranscriptResizeCompensator({
      container,
      getContentElement: () => contentRef.current,
      isFollowMode: () => !autoScrollDetachedRef.current,
      scrollToBottom: pinToBottomAfterResize,
    });
    return () => {
      controller.dispose();
    };
  }, [isVisible, session.runtime_id]);

  // Clean up any pending scroll animation frame on unmount
  useEffect(() => () => {
    cancelPendingAutoScroll();
  }, [cancelPendingAutoScroll]);

  // A full backfill prepends history. Restore the detached reader only when
  // that exact transition commits; an intervening live append must not consume
  // the saved anchor early.
  useLayoutEffect(() => {
    const anchor = pendingBackfillScrollAnchorRef.current;
    if (
      !anchor
      || !isVisible
      || !transcriptBackfillCommitMatches(anchor.commit, transcriptBackfillCommitMarker)
    ) {
      return;
    }
    pendingBackfillScrollAnchorRef.current = null;
    const container = containerRef.current;
    if (!container) {
      return;
    }

    if (anchor.key) {
      const item = Array.from(
        container.querySelectorAll<HTMLElement>('[data-transcript-item-key]'),
      ).find((candidate) => candidate.dataset.transcriptItemKey === anchor.key);
      if (item) {
        const delta = item.getBoundingClientRect().top
          - container.getBoundingClientRect().top
          - anchor.viewportTopOffset;
        if (Math.abs(delta) >= 1) {
          container.scrollTop += delta;
        }
        return;
      }
    }

    const heightDelta = container.scrollHeight - anchor.scrollHeight;
    if (Math.abs(heightDelta) >= 1) {
      container.scrollTop = anchor.scrollTop + heightDelta;
    }
  }, [isVisible, transcriptBackfillCommitMarker]);

  // Auto-scroll to bottom when new events arrive, unless the user has scrolled up.
  // We watch events.length (not messages.length) because streaming deltas grow
  // existing message content without increasing the message count.
  useLayoutEffect(() => {
    const wasVisible = wasVisibleForAutoScrollRef.current;
    wasVisibleForAutoScrollRef.current = isVisible;
    if (!isVisible || !containerRef.current) {
      return;
    }

    const container = containerRef.current;
    const prevCount = prevEventCountRef.current;
    prevEventCountRef.current = events.length;
    const becameVisible = !wasVisible;

    // Nothing to scroll to
    if (messages.length === 0) {
      return;
    }

    // The transcript child restores its saved scrollTop during its layout
    // effect before this parent effect runs. On a hidden -> visible return,
    // treat that restored non-bottom position as authoritative even if a
    // hidden zero-geometry scroll event previously disturbed the detached
    // flag. This check is transition-only: applying it on every append would
    // mistake newly grown streaming content for a user scroll-away.
    if (shouldPreserveRestoredReadingPosition({
      becameVisible,
      previousEventCount: prevCount,
      isNearBottom: isNearBottom(container),
    })) {
      autoScrollDetachedRef.current = true;
      return;
    }

    // User scrolled up to read earlier content — don't yank the scrollbar
    if (autoScrollDetachedRef.current && prevCount > 0) {
      return;
    }

    if (scrollFrameRef.current !== null) {
      cancelAnimationFrame(scrollFrameRef.current);
      scrollFrameRef.current = null;
    }
    if (scrollSettleTimeoutRef.current !== null) {
      window.clearTimeout(scrollSettleTimeoutRef.current);
      scrollSettleTimeoutRef.current = null;
    }

    programmaticScrollRef.current = true;
    const scrollToLatestTracked = (target: HTMLDivElement) => {
      scrollToLatest(target);
      lastProgrammaticScrollTopRef.current = target.scrollTop;
    };
    scrollToLatestTracked(container);
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollToLatestTracked(container);
      scrollFrameRef.current = requestAnimationFrame(() => {
        scrollFrameRef.current = null;
        scrollSettleTimeoutRef.current = window.setTimeout(() => {
          scrollToLatestTracked(container);
          programmaticScrollRef.current = false;
          autoScrollDetachedRef.current = !isNearBottom(container);
          scrollSettleTimeoutRef.current = null;
        }, 120);
      });
    });
  }, [events.length, isVisible, messages.length]);

  // Managed queue ownership replaces status heuristics for queue-managed
  // providers; other providers keep their own runtime processing contract.
  const isProcessingTurn = selectNativeSessionProcessing(
    session.lifecycle,
    () => shouldTreatNativeSessionAsProcessing(session.status, events),
    session.provider,
  );
  const legacyFlushRevisionRef = useRef<string | null>(null);
  useEffect(() => {
    const lifecycle = session.lifecycle;
    if (
      !isVisible
      || isRecoveringWebcontent()
      || lifecycle?.adapter !== 'legacy_serial'
      || lifecycle.active_command_id != null
      || (lifecycle.queue_count ?? 0) === 0
    ) {
      return;
    }
    const flushKey = `${session.runtime_id}:${lifecycle.state_revision}`;
    if (legacyFlushRevisionRef.current === flushKey) {
      return;
    }
    legacyFlushRevisionRef.current = flushKey;
    void flushNativeSessionInputQueue(session.runtime_id).catch((error) => {
      console.error('Failed to flush visible legacy native queue:', error);
    });
  }, [
    flushNativeSessionInputQueue,
    isVisible,
    session.lifecycle,
    session.runtime_id,
  ]);
  const isAwaitingResponse = isSending || isProcessingTurn;
  const teamSessionKey = `${session.provider}:${session.provider === 'codex' && session.codex_isolated ? 'isolated:' : ''}${session.runtime_id}`;
  const hasAskUserQuestionPrompt = attentionState.prompts.some(
    (entry) => entry.prompt.prompt_type === 'ask_user_question',
  );
  const hasQuickReplyPrompt = attentionState.prompts.some(
    (entry) => entry.prompt.prompt_type !== 'ask_user_question',
  );
  const planExitApprovalPrompt = useMemo(
    () => attentionState.prompts.find((entry) =>
      entry.prompt.prompt_type === 'plan_exit' && !isSyntheticPlanExitPrompt(entry.prompt)
    ) ?? null,
    [attentionState.prompts],
  );
  const hasPlanExitPrompt = attentionState.prompts.some(
    (entry) => entry.prompt.prompt_type === 'plan_exit',
  );
  const hasHardBlockingAttention = attentionState.permissions.some(
    (request) => !request.backgroundTaskId,
  )
    || Boolean(attentionState.terminalPrompt)
    || hasAskUserQuestionPrompt;
  const hasBlockingAttention = hasHardBlockingAttention || hasQuickReplyPrompt;
  const hasBackgroundTaskPanel = session.provider === 'claude'
    && (backgroundTaskModel.active.length > 0 || backgroundTaskModel.recent.length > 0)
    && !bgTasksDismissed;
  const hasAttentionPanel = attentionState.permissions.length > 0
    || Boolean(attentionState.terminalPrompt)
    || attentionState.prompts.some((entry) => entry.prompt.prompt_type !== 'plan_exit')
    || hasBackgroundTaskPanel;
  const isQueueManagedProvider = supportsManagedInputQueue(session.provider);
  const canStopForeground = session.lifecycle?.active_command_id != null
    || (!isQueueManagedProvider && isProcessingTurn);
  const canResumeTerminal = onResumeTerminal != null
    && isTerminalStatus(session.status)
    && session.lifecycle?.active_command_id == null;
  // Ended and not resumable here: the composer turns into "new session".
  const isTerminalLocked = isTerminalStatus(session.status) && !canResumeTerminal;
  const canSend = !isSending
    && !(!isQueueManagedProvider && isProcessingTurn)
    && !isTerminalLocked
    && (composerHasDraft || sessionAnnotations.pendingAnnotations.length > 0);
  const canUseFileRestorePoints = session.provider === 'claude'
    && !isTerminalStatus(session.status)
    && !isProcessingTurn
    && !hasBlockingAttention
    && activeBackgroundTaskCount === 0
    && !isRewindingFiles;
  const fileRestoreDisabledReason = canUseFileRestorePoints
    ? null
    : isRewindingFiles
      ? t('common.loading')
      : activeBackgroundTaskCount > 0
        ? t('workspace.nativeRestoreBackgroundBusy')
      : hasBlockingAttention
        ? t('workspace.nativeRestoreBlocked')
        : isProcessingTurn
          ? t('workspace.nativeRestoreBusy')
          : isTerminalStatus(session.status)
            ? t('workspace.nativeRestoreUnavailable')
            : null;
  const rewindableMessageIds = useMemo(
    () => (session.provider === 'claude' ? new Set(checkpointByMessageId.keys()) : undefined),
    [checkpointByMessageId, session.provider],
  );
  // Read by the stable message-action callback: transcript bubbles memoize on
  // message identity and ignore callback identity.
  const fileRewindEntryRef = useRef({ checkpointByMessageId, fileRestoreDisabledReason });
  fileRewindEntryRef.current = { checkpointByMessageId, fileRestoreDisabledReason };
  const handleRewindFilesFromMessage = useCallback((message: ConversationMessageData) => {
    const { checkpointByMessageId: byMessageId, fileRestoreDisabledReason: disabledReason } = fileRewindEntryRef.current;
    const checkpoint = message.uuid ? byMessageId.get(message.uuid) : undefined;
    if (!checkpoint) {
      return;
    }
    if (disabledReason) {
      toast.info(disabledReason);
      return;
    }
    setSelectedFileCheckpoint(checkpoint);
    setIsRestoreDialogOpen(true);
  }, []);

  const buildDispatchText = useCallback((text: string, planModeEnabled: boolean) => {
    const trimmedText = text.trim();
    if (!trimmedText) {
      return '';
    }

    if (!planModeEnabled) {
      return trimmedText;
    }

    if (session.provider === 'codex') {
      return trimmedText.startsWith('/plan')
        ? trimmedText
        : `/plan ${trimmedText}`;
    }

    if (sessionRuntimePermMode === 'plan') {
      return trimmedText;
    }

    return [
      'Stay in planning mode for this reply.',
      'Outline the plan only and wait for confirmation before executing changes.',
      '',
      trimmedText,
    ].join('\n');
  }, [session.provider, sessionRuntimePermMode]);

  const buildQueuedBatchText = useCallback((items: Array<{ text: string; planMode: boolean; attachments: ComposerAttachment[] }>) => {
    if (items.length === 1) {
      return buildDispatchText(
        buildComposerPromptText(items[0]!.text, items[0]!.attachments),
        items[0]!.planMode,
      );
    }

    const [firstItem, ...restItems] = items;
    const firstText = buildDispatchText(
      buildComposerPromptText(firstItem!.text, firstItem!.attachments),
      firstItem!.planMode,
    );
    const remainingText = restItems
      .map((item, index) => `${index + 2}. ${buildDispatchText(
        buildComposerPromptText(item.text, item.attachments),
        item.planMode,
      )}`)
      .join('\n\n');

    return [
      firstText,
      '',
      '另外还有这些后续消息，请按顺序继续处理：',
      remainingText,
    ].join('\n');
  }, [buildDispatchText]);

  const sendPromptBatch = useCallback(async (
    prompts: QueuedGuidanceMessage[],
    options?: { queuedBehindTurn?: boolean },
  ) => {
    const allAttachments = prompts.flatMap((p) => p.attachments);
    const images = extractComposerImagePayloads(allAttachments);
    const annotations = collectQueuedPromptAnnotations(prompts);
    if (annotations == null) {
      throw new PromptAnnotationLimitError();
    }
    const payload = buildQueuedBatchText(prompts.map((prompt) => ({
      text: prompt.text,
      planMode: prompt.planMode,
      attachments: prompt.attachments,
    })));
    if (!payload && images.length === 0) {
      return;
    }

    const previewText = prompts.length === 1
      ? buildComposerPromptPreview(prompts[0]!.displayText ?? prompts[0]!.text, prompts[0]!.attachments)
      : [
          buildComposerPromptPreview(prompts[0]!.displayText ?? prompts[0]!.text, prompts[0]!.attachments),
          '',
          '另外还有这些后续消息，请按顺序继续处理：',
          ...prompts.slice(1).map((prompt, index) =>
            `${index + 2}. ${buildComposerPromptPreview(prompt.displayText ?? prompt.text, prompt.attachments)}`,
          ),
        ].join('\n');

    const clientMessageId = prompts.length === 1
      ? prompts[0]!.id
      : `queue-batch-${prompts.map((prompt) => prompt.id).join('-')}`;
    const promptEntry: LocalUserPrompt = {
      id: clientMessageId,
      text: previewText,
      images: images.length > 0 ? images : undefined,
      annotations: annotations.length > 0 ? annotations : undefined,
      timestamp: Date.now(),
      afterEventSeq: latestEventSeq(latestEventsRef.current) ?? undefined,
      deferUntilPersisted: true,
      ...(options?.queuedBehindTurn
        ? { queuedBehindTurn: true, queuedDeliveryState: 'pending' as const }
        : {}),
    };

    setIsSending(true);
    let resolveQueuedSend: (sent: boolean) => void = () => {};
    const queuedSendPromise = options?.queuedBehindTurn
      ? new Promise<boolean>((resolve) => {
          resolveQueuedSend = resolve;
        })
      : null;
    if (options?.queuedBehindTurn && queuedSendPromise) {
      // A snapshot started before this submit cannot authoritatively classify
      // the newly-created optimistic row, and cancelling or steering must wait
      // until the IPC enqueue settles.
      queueSnapshotRequestSeqRef.current += 1;
      pendingQueuedSendPromisesRef.current.set(clientMessageId, queuedSendPromise);
    }
    setLocalUserPrompts((previous) => [...previous, promptEntry]);

    try {
      await sendNativeSessionInput(
        session.runtime_id,
        payload ?? '',
        images.length > 0 ? images : undefined,
        promptEntry.text,
        annotations.length > 0 ? annotations : undefined,
        clientMessageId,
      );
      resolveQueuedSend(true);
    } catch (error) {
      console.error('Failed to send native session input:', error);
      setLocalUserPrompts((previous) =>
        previous.filter((prompt) => prompt.id !== promptEntry.id),
      );
      resolveQueuedSend(false);
      throw error;
    } finally {
      if (
        queuedSendPromise
        && pendingQueuedSendPromisesRef.current.get(clientMessageId) === queuedSendPromise
      ) {
        pendingQueuedSendPromisesRef.current.delete(clientMessageId);
      }
      // Submission is complete once the backend accepts or rejects it. The
      // projection refresh below is best-effort and must not keep the composer
      // locked or turn an accepted queue item into a retried duplicate.
      setIsSending(false);
    }

    // Re-arm the composer submit guard as soon as the authoritative enqueue
    // ACK arrives. A slow replay refresh must not swallow the user's next
    // message while the current turn is still running.
    void Promise.allSettled([
      Promise.resolve().then(() => pollEvents()),
      Promise.resolve().then(() => refreshSummary({ force: true })),
    ]).then((refreshResults) => {
      for (const result of refreshResults) {
        if (result.status === 'rejected') {
          console.error('Failed to refresh after accepted native input:', result.reason);
        }
      }
    });
  }, [buildQueuedBatchText, pollEvents, refreshSummary, sendNativeSessionInput, session.runtime_id]);

  const applyRuntimePlanModeChange = useCallback(async (
    enabled: boolean,
    options?: {
      refreshSummaryAfterChange?: boolean;
      attention?: {
        toolUseId: string;
        expectedAttentionSeq: number;
      };
    },
  ) => {
    if (session.provider !== 'claude' && session.provider !== 'agy') {
      setComposerPlanModeEnabled(enabled);
      return true;
    }

    const previousRuntimeMode = sessionRuntimePermMode;
    const previousPlanMode = composerPlanModeEnabled;
    const nextRuntimePermMode = resolveWorkspaceRuntimePlanMode(session.provider, enabled);
    const nextSessionRuntimeMode = nextRuntimePermMode ?? sessionDisplayPermMode;

    setComposerPlanModeEnabled(enabled);
    setSessionRuntimePermMode(nextSessionRuntimeMode);

    try {
      await setNativeSessionRuntimePermMode(
        session.runtime_id,
        nextRuntimePermMode,
        options?.attention,
      );
      if (options?.refreshSummaryAfterChange ?? true) {
        await refreshSummary({ force: true });
      }
      return true;
    } catch (error) {
      console.error('Failed to update native session plan mode:', error);
      setComposerPlanModeEnabled(previousPlanMode);
      setSessionRuntimePermMode(previousRuntimeMode);
      toast.error(t('workspace.nativeSettingsFailed'));
      return false;
    }
  }, [
    composerPlanModeEnabled,
    refreshSummary,
    session.provider,
    session.runtime_id,
    sessionDisplayPermMode,
    sessionRuntimePermMode,
    setNativeSessionRuntimePermMode,
    t,
  ]);

  const sendInteractivePromptReply = useCallback(async (
    payload: InteractivePromptReplyPayload,
  ): Promise<ComposerSubmitResult> => {
    let requestText = '';
    let requestImages: NativePromptImageInput[] | undefined;
    if (payload.kind === 'text') {
      requestText = buildComposerPromptText(payload.text, payload.attachments ?? []);
      const images = extractComposerImagePayloads(payload.attachments ?? []);
      requestImages = images.length > 0 ? images : undefined;
      if (!requestText.trim() && !requestImages) {
        return false;
      }
    }

    const promptEntry: LocalUserPrompt = {
      id: `user-${Date.now()}`,
      text: payload.kind === 'ask_user_question'
        ? payload.text
        : payload.kind === 'plan_exit'
          ? payload.text
          : buildComposerPromptPreview(payload.displayText ?? payload.text, payload.attachments ?? []),
      images: payload.kind === 'text' ? requestImages : undefined,
      annotations: payload.kind === 'text' || payload.kind === 'plan_exit'
        ? payload.annotations
        : undefined,
      timestamp: Date.now(),
      afterEventSeq: latestEventSeq(latestEventsRef.current) ?? undefined,
      deferUntilPersisted: true,
    };

    const exitsPlanModeForPrompt = (
      payload.kind === 'plan_exit'
      && payload.approved
      && hasPlanExitPrompt
      && session.provider === 'claude'
    );

    setIsSending(true);
    setLocalUserPrompts((previous) => [...previous, promptEntry]);
    if (payload.kind === 'text' || payload.kind === 'plan_exit') {
      setComposerPlanModeEnabled(sessionRuntimePermMode === 'plan');
    }

    try {
      if (payload.kind === 'ask_user_question') {
        await respondNativeSessionPrompt(session.runtime_id, {
          toolUseId: payload.toolUseId,
          expectedAttentionSeq: payload.attentionSeq,
          promptType: 'ask_user_question',
          displayText: payload.text,
          answers: payload.answers,
          annotations: payload.annotations,
        });
      } else if (payload.kind === 'plan_exit') {
        await respondNativeSessionPrompt(session.runtime_id, {
          toolUseId: payload.toolUseId,
          expectedAttentionSeq: payload.attentionSeq,
          promptType: 'plan_exit',
          displayText: payload.text,
          answers: payload.approved
            ? {
                decision: 'approve',
                approval: payload.requestText ?? payload.text,
              }
            : {
                decision: 'revise',
                feedback: payload.requestText ?? payload.text,
              },
          promptAnnotations: payload.annotations,
        });
      } else {
        await sendNativeSessionInput(
          session.runtime_id,
          requestText,
          requestImages,
          promptEntry.text,
          payload.annotations,
          promptEntry.id,
        );
      }
      if (exitsPlanModeForPrompt) {
        setComposerPlanModeEnabled(false);
        setSessionRuntimePermMode(sessionDisplayPermMode);
      }
      // Refresh failure cannot turn an accepted attention reply into a retry.
      await Promise.allSettled([pollEvents(), refreshSummary({ force: true })]);
      return true;
    } catch (error) {
      console.error('Failed to send interactive prompt reply:', error);
      setLocalUserPrompts((previous) =>
        previous.filter((prompt) => prompt.id !== promptEntry.id),
      );
      try {
        await pollEvents();
        await refreshSummary({ force: true });
      } catch (refreshError) {
        console.error('Failed to refresh native session after interactive reply error:', refreshError);
      }
      const result = nativeComposerFailureResult(error);
      if (result === false) toast.error(t('workspace.nativeSendFailed'));
      else toast.warning(t('workspace.composerDeliveryUncertain'), { id: COMPOSER_DELIVERY_UNCERTAIN_TOAST_ID });
      return result;
    } finally {
      setIsSending(false);
    }
  }, [
    pollEvents,
    refreshSummary,
    respondNativeSessionPrompt,
    sendNativeSessionInput,
    hasPlanExitPrompt,
    session.provider,
    sessionDisplayPermMode,
    sessionRuntimePermMode,
    session.runtime_id,
    t,
  ]);

  const waitForPendingEnvironmentUpdate = useCallback(async () => {
    while (pendingEnvironmentUpdateRef.current) {
      const pendingUpdate = pendingEnvironmentUpdateRef.current;
      const succeeded = await pendingUpdate;
      if (!succeeded) {
        return false;
      }
      if (pendingEnvironmentUpdateRef.current === pendingUpdate) {
        return true;
      }
    }
    return true;
  }, []);

  const performEnvChange = useCallback((envName: string) => {
    const runtimeId = session.runtime_id;
    const requestSeq = environmentUpdateRequestSeqRef.current + 1;
    const previousUpdate = pendingEnvironmentUpdateRef.current;
    environmentUpdateRequestSeqRef.current = requestSeq;
    let updatePromise: Promise<boolean>;
    updatePromise = (async () => {
      if (previousUpdate) {
        await previousUpdate;
      }
      try {
        await updateNativeSessionSettings(
          runtimeId,
          envName,
          undefined,
          undefined,
          true,
        );
        if (environmentUpdateRequestSeqRef.current === requestSeq) {
          await refreshSummary({ force: true });
        }
        return true;
      } catch (error) {
        console.error('Failed to update native session environment:', error);
        if (environmentUpdateRequestSeqRef.current === requestSeq) {
          toast.error(t('workspace.nativeSettingsFailed'));
        }
        return false;
      }
    })().finally(() => {
      if (pendingEnvironmentUpdateRef.current === updatePromise) {
        pendingEnvironmentUpdateRef.current = null;
      }
    });
    pendingEnvironmentUpdateRef.current = updatePromise;
    return updatePromise;
  }, [refreshSummary, session.runtime_id, t, updateNativeSessionSettings]);

  const handleEnvChange = useCallback((envName: string) => {
    if (activeBackgroundTaskCount > 0) {
      setPendingBackgroundTaskRiskAction({ kind: 'environment', envName });
      return;
    }
    performEnvChange(envName);
  }, [activeBackgroundTaskCount, performEnvChange]);

  const handlePermModeChange = useCallback((mode: PermissionModeName) => {
    const previousRuntimeMode = sessionRuntimePermMode;
    const previousDisplayMode = sessionDisplayPermMode;
    setSessionRuntimePermMode(mode);
    setSessionDisplayPermMode(mode);
    setComposerPlanModeEnabled(false);
    void updateNativeSessionSettings(session.runtime_id, undefined, mode)
      .then(() => refreshSummary({ force: true }))
      .catch((error) => {
        console.error('Failed to update native session permission mode:', error);
        setSessionRuntimePermMode(previousRuntimeMode);
        setSessionDisplayPermMode(previousDisplayMode);
        setComposerPlanModeEnabled(previousRuntimeMode === 'plan');
        toast.error(t('workspace.nativeSettingsFailed'));
      });
  }, [
    refreshSummary,
    session.runtime_id,
    sessionDisplayPermMode,
    sessionRuntimePermMode,
    t,
    updateNativeSessionSettings,
  ]);

  const handlePlanModeEnabledChange = useCallback((enabled: boolean) => {
    void applyRuntimePlanModeChange(enabled);
  }, [applyRuntimePlanModeChange]);

  const performEffortChange = useCallback((effort: EffortLevel, forceRestart = false) => {
    const previousEffort = sessionEffort;
    let nextEffort: EffortLevel;
    if (session.provider === 'agy') {
      const effectiveModels = resolveAgyModelsForControl({
        catalog: agyModels ?? [],
        liveConfigOptions: latestConfigOptions,
      });
      const supportedLevels = resolveAgyEffortLevels(
        sessionModel,
        effectiveModels,
        latestConfigOptions,
      ) as EffortLevel[];
      nextEffort = supportedLevels.length > 0
        ? clampEffortToSupportedLevels(effort, supportedLevels)
        : normalizeEffortForProvider(effort, session.provider);
    } else if (session.provider === 'codex') {
      nextEffort = clampEffortToSupportedLevels(
        effort,
        resolveCodexEffortLevels(sessionModel, codexModels) as EffortLevel[],
      );
    } else {
      nextEffort = normalizeEffortForProvider(effort, session.provider);
    }
    setSessionEffort(nextEffort);
    return updateNativeSessionSettings(
      session.runtime_id,
      undefined,
      undefined,
      nextEffort,
      forceRestart,
    )
      .then(async () => {
        await refreshSummary({ force: true });
        return true;
      })
      .catch((error) => {
        console.error('Failed to update native session effort:', error);
        setSessionEffort(previousEffort);
        toast.error(t('workspace.nativeSettingsFailed'));
        return false;
      });
  }, [
    agyModels,
    codexModels,
    latestConfigOptions,
    refreshSummary,
    session.provider,
    session.runtime_id,
    sessionEffort,
    sessionModel,
    t,
    updateNativeSessionSettings,
  ]);

  const handleEffortChange = useCallback((effort: EffortLevel) => {
    if (activeBackgroundTaskCount > 0) {
      setPendingBackgroundTaskRiskAction({ kind: 'effort', effort });
      return;
    }
    performEffortChange(effort);
  }, [activeBackgroundTaskCount, performEffortChange]);

  const handleModelChange = useCallback((nextModel: string) => {
    const trimmed = nextModel.trim();
    if (!trimmed || trimmed === sessionModel) {
      return;
    }
    const previousModel = sessionModel;
    const previousEffort = sessionEffort;
    const effectiveModels = resolveAgyModelsForControl({
      catalog: agyModels ?? [],
      liveConfigOptions: latestConfigOptions,
    });
    const nextSupportedEfforts = (session.provider === 'codex'
      ? resolveCodexEffortLevels(trimmed, codexModels)
      : resolveAgyEffortLevels(trimmed, effectiveModels, null)) as EffortLevel[];
    const nextClampedEffort = nextSupportedEfforts.length > 0
      ? clampEffortToSupportedLevels(previousEffort, nextSupportedEfforts)
      : undefined;

    setSessionModel(trimmed);
    if (nextClampedEffort) {
      setSessionEffort(nextClampedEffort);
    }

    void updateNativeSessionSettings(
      session.runtime_id,
      undefined,
      undefined,
      nextClampedEffort,
      false,
      trimmed,
    )
      .then(async () => {
        await refreshSummary({ force: true });
      })
      .catch((error) => {
        console.error('Failed to update native session model:', error);
        setSessionModel(previousModel);
        setSessionEffort(previousEffort);
        toast.error(t('workspace.nativeSettingsFailed'));
      });
  }, [
    agyModels,
    codexModels,
    latestConfigOptions,
    refreshSummary,
    session.provider,
    session.runtime_id,
    sessionEffort,
    sessionModel,
    t,
    updateNativeSessionSettings,
  ]);

  const flushQueuedMessages = useCallback((explicitRecoverySend = false): Promise<boolean> => {
    // A new prompt is not consent to replay old input with an unknown ACK.
    // Only the queue's explicit send action may release it after recovery.
    if (isRecoveringWebcontent() && !explicitRecoverySend) {
      return Promise.resolve(false);
    }
    const runtimeId = session.runtime_id;
    const existingLease = queuedFlushLeaseRef.current;
    if (existingLease?.runtimeId === runtimeId) {
      return existingLease.promise;
    }

    const currentState = queuedStateRef.current;
    const currentMessages = currentState.runtimeId === runtimeId
      ? currentState.messages
      : readStoredGuidanceQueue(runtimeId);
    if (currentMessages.length === 0) {
      return Promise.resolve(true);
    }
    if (isSending || isTerminalStatus(session.status)) {
      return Promise.resolve(false);
    }

    const promise = (async () => {
      let pendingBatch: QueuedGuidanceMessage[] | null = null;
      try {
        if (!await waitForPendingEnvironmentUpdate()) {
          return false;
        }

        const liveState = queuedStateRef.current;
        const liveMessages = liveState.runtimeId === runtimeId
          ? liveState.messages
          : readStoredGuidanceQueue(runtimeId);
        if (liveMessages.length === 0) {
          return true;
        }
        if (collectQueuedPromptAnnotations(liveMessages) == null) {
          toast.error(t('workspace.messageAnnotationsBatchLimit'));
          return false;
        }

        pendingBatch = liveMessages;
        setQueuedMessages([]);
        await sendPromptBatch(pendingBatch, { queuedBehindTurn: true });
        return true;
      } catch (error) {
        if (pendingBatch) {
          setQueuedMessages((previous) => {
            const existingIds = new Set(previous.map((message) => message.id));
            return [
              ...pendingBatch!.filter((message) => !existingIds.has(message.id)),
              ...previous,
            ];
          });
        }
        toast.error(t(
          error instanceof PromptAnnotationLimitError
            ? 'workspace.messageAnnotationsBatchLimit'
            : 'workspace.nativeSendFailed',
        ));
        return false;
      }
    })();
    const lease = { runtimeId, promise };
    queuedFlushLeaseRef.current = lease;
    void promise.finally(() => {
      if (queuedFlushLeaseRef.current === lease) {
        queuedFlushLeaseRef.current = null;
      }
    }).catch(() => {});
    return promise;
  }, [
    isSending,
    sendPromptBatch,
    session.runtime_id,
    session.status,
    setQueuedMessages,
    t,
    waitForPendingEnvironmentUpdate,
  ]);

  const handleSend = useCallback(async (payload?: ComposerSubmitPayload): Promise<ComposerSubmitResult> => {
    if (isSending || (!isQueueManagedProvider && isProcessingTurn)) {
      return false;
    }

    const text = payload?.text ?? composerTextRef.current.trim();
    const displayText = payload?.displayText ?? text;
    const attachments = payload?.attachments ?? [];
    const annotations = payload?.annotations == null
      ? []
      : parseWorkspacePromptAnnotations(payload.annotations);
    if (annotations == null) {
      toast.error(t('workspace.messageAnnotationsInvalid'));
      return false;
    }
    if (!text && attachments.length === 0) {
      return false;
    }
    if (!await waitForPendingEnvironmentUpdate()) {
      return false;
    }
    const isCronCommand = isWorkspaceCronCommand(text);
    const cronAgentPrompt = isCronCommand
      ? buildWorkspaceCronAgentPrompt(text, session.project_dir)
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
    const promptText = cronAgentPrompt?.prompt ?? text;
    const promptDisplayText = cronAgentPrompt?.displayPrompt ?? displayText;

    const nextPrompt = makePersistableGuidanceMessage({
      id: `user-${Date.now()}`,
      text: promptText,
      displayText: promptDisplayText,
      planMode: isCronCommand ? false : composerPlanModeEnabled,
      attachments: isCronCommand ? [] : attachments,
      annotations: isCronCommand ? [] : annotations,
    });

    // A real Plan attention waits inside the active command. Answer that
    // occurrence before the busy queue, whose drain waits for this very reply.
    if (!isCronCommand && planExitApprovalPrompt && attachments.length === 0 && !hasHardBlockingAttention) {
      return sendInteractivePromptReply({
        kind: 'plan_exit',
        toolUseId: planExitApprovalPrompt.toolUseId,
        attentionSeq: planExitApprovalPrompt.eventSeq,
        text: displayText,
        requestText: text,
        approved: isPlanExitApprovalText(displayText, promptQuickReplies(planExitApprovalPrompt.prompt)),
        annotations,
      });
    }

    if (!isCronCommand && hasQuickReplyPrompt && !isProcessingTurn && !hasHardBlockingAttention) {
      return sendInteractivePromptReply({
        kind: 'text',
        text,
        displayText,
        attachments,
        annotations,
      });
    }

    if (isProcessingTurn || hasHardBlockingAttention) {
      if (collectQueuedPromptAnnotations([nextPrompt]) == null) {
        toast.error(t('workspace.messageAnnotationsBatchLimit'));
        return false;
      }
      try {
        if (!isRecoveringWebcontent() && !await flushQueuedMessages()) {
          return false;
        }
        setComposerPlanModeEnabled(sessionRuntimePermMode === 'plan');
        await sendPromptBatch([nextPrompt], { queuedBehindTurn: true });
        return true;
      } catch (error) {
        const result = error instanceof PromptAnnotationLimitError ? false : nativeComposerFailureResult(error);
        if (result === false) toast.error(t(
          error instanceof PromptAnnotationLimitError
            ? 'workspace.messageAnnotationsBatchLimit'
            : 'workspace.nativeSendFailed',
        ));
        return result;
      }
    }

    const liveQueuedState = queuedStateRef.current;
    const legacyQueueMigrationPending = (
      liveQueuedState.runtimeId === session.runtime_id
      && liveQueuedState.messages.length > 0
    ) || queuedFlushLeaseRef.current?.runtimeId === session.runtime_id;
    if (!isRecoveringWebcontent() && legacyQueueMigrationPending && !hasBlockingAttention) {
      if (!await flushQueuedMessages()) {
        return false;
      }
      try {
        await sendPromptBatch([nextPrompt], { queuedBehindTurn: true });
        setComposerPlanModeEnabled(sessionRuntimePermMode === 'plan');
        return true;
      } catch (error) {
        const result = error instanceof PromptAnnotationLimitError ? false : nativeComposerFailureResult(error);
        if (result === false) toast.error(t(
          error instanceof PromptAnnotationLimitError
            ? 'workspace.messageAnnotationsBatchLimit'
            : 'workspace.nativeSendFailed',
        ));
        return result;
      }
    }

    try {
      await sendPromptBatch([nextPrompt]);
      setComposerPlanModeEnabled(sessionRuntimePermMode === 'plan');
      return true;
    } catch (error) {
      const result = error instanceof PromptAnnotationLimitError ? false : nativeComposerFailureResult(error);
      if (result === false) toast.error(t(
        error instanceof PromptAnnotationLimitError
          ? 'workspace.messageAnnotationsBatchLimit'
          : 'workspace.nativeSendFailed',
      ));
      return result;
    }
  }, [
    composerPlanModeEnabled,
    hasHardBlockingAttention,
    hasBlockingAttention,
    hasQuickReplyPrompt,
    flushQueuedMessages,
    isProcessingTurn,
    isQueueManagedProvider,
    isSending,
    planExitApprovalPrompt,
    sendPromptBatch,
    sendInteractivePromptReply,
    session.project_dir,
    session.runtime_id,
    sessionRuntimePermMode,
    t,
    waitForPendingEnvironmentUpdate,
  ]);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const visibleNextSteps = useWorkspaceNextSteps({
    session, events, messages, todos: sessionTodos,
    awaiting: isAwaitingResponse,
    visible: isVisible,
    blocked: waitsForTeam || hasBlockingAttention || composerQueuedMessages.length > 0
      || sessionAnnotations.pendingAnnotations.length > 0,
    hasDraft: composerHasDraft,
    enabled: !isRecoveringWebcontent(),
    suggest: suggestWorkspaceNextSteps,
  });
  const suggestedPrompt = useMemo(() => {
    const prompt = visibleNextSteps?.composerPrompt?.trim();
    return visibleNextSteps && prompt ? { anchorKey: visibleNextSteps.anchorKey, prompt } : null;
  }, [visibleNextSteps]);
  const nextStepActions = useMemo<NextStepActions | undefined>(() => {
    if (!onOpenSessionKey || !onStartNextStepSession || isTerminalStatus(session.status)) return undefined;
    return {
      startedChildKeys: startedNextStepChildKeys ?? new Map(),
      onStartSession: (id, suggestion) => onStartNextStepSession(sessionRef.current, id, suggestion),
      onDoHere: async (suggestion) => {
        await handleSend({ text: suggestion.prompt, attachments: [] });
      },
      onOpen: onOpenSessionKey,
    };
  }, [handleSend, onOpenSessionKey, onStartNextStepSession, session.status, startedNextStepChildKeys]);

  useEffect(() => {
    if (queuedStateRef.current.runtimeId === session.runtime_id) {
      return;
    }
    const nextState = {
      runtimeId: session.runtime_id,
      messages: readStoredGuidanceQueue(session.runtime_id),
    };
    queuedStateRef.current = nextState;
    setQueuedState(nextState);
  }, [session.runtime_id]);

  useEffect(() => {
    if (queuedState.runtimeId !== session.runtime_id) {
      return;
    }

    writeStoredGuidanceQueue(queuedState.runtimeId, queuedState.messages);
  }, [queuedState, session.runtime_id]);

  // Reconcile optimistic rows with the backend-owned queue. Lifecycle-driven
  // refreshes make admission, cancellation and uncertain delivery converge
  // instead of leaving a stale queued badge after the queue changes.
  useEffect(() => {
    if (!isQueueManagedProvider) {
      return;
    }
    const requestSeq = queueSnapshotRequestSeqRef.current + 1;
    queueSnapshotRequestSeqRef.current = requestSeq;
    let cancelled = false;
    void (async () => {
      try {
        const snapshotEventFence = latestEventSeq(latestEventsRef.current) ?? undefined;
        const items = await getNativeSessionInputQueue(session.runtime_id);
        if (cancelled || queueSnapshotRequestSeqRef.current !== requestSeq) {
          return;
        }
        // Synchronize the backend event boundary before treating snapshot
        // absence as cancellation. runPollEvents records client ids before its
        // low-priority React commit, preventing a dequeue -> transcript gap.
        const joinedExistingPoll =
          pollEventsInFlightRef.current?.runtimeId === session.runtime_id;
        await pollEvents();
        // A poll that started before this snapshot may also predate the
        // persisted user_prompt. Queue one fresh drain behind that lease.
        if (joinedExistingPoll) {
          await pollEvents();
        }
        if (cancelled || queueSnapshotRequestSeqRef.current !== requestSeq) {
          return;
        }
        setLocalUserPrompts((previous) => filterConfirmedLocalUserPrompts(
          reconcileNativeQueuedPrompts(previous, items, {
            activeCommandId: session.lifecycle?.active_command_id,
            afterEventSeq: snapshotEventFence,
            expectedQueueCount: session.lifecycle?.queue_count,
            isTerminal: isTerminalStatus(session.status),
            observedClientMessageIds: observedUserPromptClientMessageIdsRef.current,
          }),
          latestEventsRef.current,
        ));
      } catch (error) {
        console.error('Failed to load native input queue snapshot:', error);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    getNativeSessionInputQueue,
    isQueueManagedProvider,
    pollEvents,
    session.lifecycle?.active_command_id,
    session.lifecycle?.queue_count,
    session.lifecycle?.state_revision,
    session.runtime_id,
    session.status,
  ]);

  const handleRemoveQueuedMessage = useCallback((clientMessageId: string) => {
    const nativeMessage = nativeQueuedPromptPresentation.composerQueuedMessages.find(
      (message) => message.id === clientMessageId,
    );
    if (!nativeMessage) {
      setQueuedMessages((previous) => previous.filter(
        (message) => message.id !== clientMessageId,
      ));
      return;
    }
    if (
      !nativeMessage.removable
      || cancellingNativeQueuedPromptIdsRef.current.has(clientMessageId)
    ) {
      return;
    }

    const targetRuntimeId = session.runtime_id;
    cancellingNativeQueuedPromptIdsRef.current.add(clientMessageId);
    void (async () => {
      const pendingSend = pendingQueuedSendPromisesRef.current.get(clientMessageId);
      if (pendingSend) {
        const enqueued = await pendingSend;
        if (!enqueued) {
          cancellingNativeQueuedPromptIdsRef.current.delete(clientMessageId);
          return;
        }
      }
      try {
        await cancelNativeSessionQueuedInput(targetRuntimeId, clientMessageId);
      } catch (error) {
        console.error('Failed to cancel native queued prompt:', error);
        toast.error(t('workspace.composerCancelQueuedFailed'));
        void pollEvents().catch((pollError) => {
          console.error('Failed to refresh events after rejected queue cancellation:', pollError);
        });
        void refreshSummary({ force: true }).catch((refreshError) => {
          console.error('Failed to refresh summary after rejected queue cancellation:', refreshError);
        });
        cancellingNativeQueuedPromptIdsRef.current.delete(clientMessageId);
        return;
      }

      try {
        // Invalidate any snapshot that began before the backend cancellation;
        // only a successful atomic cancel may hide the row optimistically.
        queueSnapshotRequestSeqRef.current += 1;
        setLocalUserPrompts((previous) => previous.filter(
          (prompt) => prompt.id !== clientMessageId,
        ));
        const refreshResults = await Promise.allSettled([
          pollEvents(),
          refreshSummary({ force: true }),
        ]);
        for (const result of refreshResults) {
          if (result.status === 'rejected') {
            console.error('Failed to refresh after successful queue cancellation:', result.reason);
          }
        }
      } finally {
        cancellingNativeQueuedPromptIdsRef.current.delete(clientMessageId);
      }
    })();
  }, [
    cancelNativeSessionQueuedInput,
    nativeQueuedPromptPresentation.composerQueuedMessages,
    pollEvents,
    refreshSummary,
    session.runtime_id,
    setQueuedMessages,
    t,
  ]);

  const handlePermission = useCallback(async (requestId: string, approved: boolean) => {
    setRespondingRequestId(requestId);
    try {
      await respondNativeSessionPermission(session.runtime_id, requestId, approved);
      await pollEvents();
      await refreshSummary({ force: true });
    } catch (error) {
      console.error('Failed to respond to native permission:', error);
      toast.error(t('workspace.nativePermissionFailed'));
    } finally {
      setRespondingRequestId(null);
    }
  }, [pollEvents, refreshSummary, respondNativeSessionPermission, session.runtime_id, t]);

  const steeringRef = useRef(false);
  const [isSteering, setIsSteering] = useState(false);
  const latestActiveCommandIdRef = useRef<string | null>(session.lifecycle?.active_command_id ?? null);
  latestActiveCommandIdRef.current = session.lifecycle?.active_command_id ?? null;
  const handleStop = useCallback(async (source = 'native_session_stop_button') => {
    setIsStopping(true);
    try {
      await stopNativeSession(
        session.runtime_id,
        source,
        session.lifecycle?.active_command_id ?? null,
      );
      await refreshSummary({ force: true });
    } catch (error) {
      console.error('Failed to stop native session:', error);
      toast.error(t('workspace.nativeStopFailed'));
    } finally {
      setIsStopping(false);
    }
  }, [refreshSummary, session.lifecycle?.active_command_id, session.runtime_id, stopNativeSession, t]);

  const handleSteerQueuedMessages = useCallback(async () => {
    if (steeringRef.current) return;
    steeringRef.current = true;
    setIsSteering(true);
    // Capture the clicked turn. A delayed rejection must never stop its successor.
    const clickedCommandId = session.lifecycle?.active_command_id ?? null;
    try {
      if (pendingQueuedSendPromisesRef.current.size > 0) {
        await Promise.allSettled([...pendingQueuedSendPromisesRef.current.values()]);
      }
      const expectedCommandId = clickedCommandId ?? latestActiveCommandIdRef.current;
      const outcome = isQueueManagedProvider && expectedCommandId
        ? await steerNativeSessionInputQueue(session.runtime_id, expectedCommandId)
        : 'fallback';
      if (outcome === 'fallback') {
        await stopNativeSession(session.runtime_id, 'composer_queue_steer', expectedCommandId ?? null);
      }
      await pollEvents();
      await refreshSummary({ force: true });
    } catch (error) {
      console.error('Failed to steer queued native input:', error);
      toast.error(t('workspace.composerQueuedSteerFailed'));
      await refreshSummary({ force: true });
    } finally {
      steeringRef.current = false;
      setIsSteering(false);
    }
  }, [pollEvents, refreshSummary, session.lifecycle?.active_command_id, isQueueManagedProvider,
    session.runtime_id, steerNativeSessionInputQueue, stopNativeSession, t]);

  const handleStopBackgroundTask = useCallback(async (taskId: string) => {
    await stopNativeBackgroundTask(session.runtime_id, taskId);
    await pollEvents();
    await refreshSummary({ force: true });
  }, [pollEvents, refreshSummary, session.runtime_id, stopNativeBackgroundTask]);

  const performHandoff = useCallback(async (allowBackgroundTaskTermination = false) => {
    setIsHandingOff(true);
    try {
      const result = await handoffNativeSessionToTerminal(
        session.runtime_id,
        undefined,
        allowBackgroundTaskTermination,
      );
      await refreshSummary({ force: true });
      toast.success(
        t(result.status === 'pending'
          ? 'workspace.nativeHandoffPending'
          : 'workspace.nativeHandoffDone'),
      );
      return true;
    } catch (error) {
      console.error('Failed to handoff native session:', error);
      toast.error(t('workspace.nativeHandoffFailed'));
      return false;
    } finally {
      setIsHandingOff(false);
    }
  }, [handoffNativeSessionToTerminal, refreshSummary, session.runtime_id, t]);

  const handleHandoff = useCallback(() => {
    if (activeBackgroundTaskCount > 0) {
      setPendingBackgroundTaskRiskAction({ kind: 'handoff' });
      return;
    }
    void performHandoff();
  }, [activeBackgroundTaskCount, performHandoff]);

  const applyPendingBackgroundTaskRiskAction = useCallback(async (force: boolean) => {
    const action = pendingBackgroundTaskRiskAction;
    if (!action || isApplyingBackgroundTaskRiskAction) {
      return;
    }
    setIsApplyingBackgroundTaskRiskAction(true);
    try {
      if (!force && action.kind === 'effort') {
        const succeeded = await performEffortChange(action.effort, false);
        if (!succeeded) return;
        setPendingBackgroundTaskRiskAction(null);
        toast.info(t('workspace.backgroundTasksDeferred'));
        return;
      }
      let succeeded = false;
      if (action.kind === 'environment') {
        succeeded = await performEnvChange(action.envName);
      } else if (action.kind === 'effort') {
        succeeded = await performEffortChange(action.effort, force);
      } else if (force) {
        succeeded = await performHandoff(true);
      }
      if (succeeded) {
        setPendingBackgroundTaskRiskAction(null);
      }
    } finally {
      setIsApplyingBackgroundTaskRiskAction(false);
    }
  }, [
    isApplyingBackgroundTaskRiskAction,
    pendingBackgroundTaskRiskAction,
    performEffortChange,
    performEnvChange,
    performHandoff,
    t,
  ]);

  const handleRestoreFileCheckpoint = useCallback(async () => {
    if (!selectedFileCheckpoint || !canUseFileRestorePoints) {
      return;
    }

    const checkpointId = selectedFileCheckpoint.checkpointId;
    setIsRewindingFiles(true);
    pendingRewindCheckpointIdRef.current = checkpointId;
    pendingRewindStartSeqRef.current = latestEventSeq(latestEventsRef.current) ?? 0;
    clearFileRewindTimeout();
    fileRewindTimeoutRef.current = window.setTimeout(() => {
      if (pendingRewindCheckpointIdRef.current !== checkpointId) {
        return;
      }

      fileRewindTimeoutRef.current = null;
      pendingRewindCheckpointIdRef.current = null;
      pendingRewindStartSeqRef.current = 0;
      setIsRewindingFiles(false);
      toast.error(
        t('workspace.nativeRestoreFailed').replace('{error}', t('workspace.nativeRestoreTimedOut')),
      );
      void refreshSummary({ force: true });
    }, FILE_REWIND_TIMEOUT_MS);

    try {
      await rewindNativeSessionFiles(session.runtime_id, checkpointId);
      await pollEvents();
    } catch (error) {
      clearFileRewindTimeout();
      pendingRewindCheckpointIdRef.current = null;
      setIsRewindingFiles(false);
      console.error('Failed to request native file rewind:', error);
      toast.error(
        t('workspace.nativeRestoreFailed').replace('{error}', String(error)),
      );
    }
  }, [
    canUseFileRestorePoints,
    clearFileRewindTimeout,
    pollEvents,
    refreshSummary,
    rewindNativeSessionFiles,
    selectedFileCheckpoint,
    session.runtime_id,
    t,
  ]);

  useEffect(() => {
    const checkpointId = pendingRewindCheckpointIdRef.current;
    if (!checkpointId) {
      return;
    }

    const newerEvents = events.filter((event) => event.seq > pendingRewindStartSeqRef.current);
    const resultEvent = newerEvents.find((event) =>
      (event.payload.type === 'files_rewound' || event.payload.type === 'file_rewind_failed')
      && event.payload.checkpoint_id === checkpointId
    );

    if (!resultEvent) {
      return;
    }

    pendingRewindCheckpointIdRef.current = null;
    pendingRewindStartSeqRef.current = resultEvent.seq;
    clearFileRewindTimeout();
    setIsRewindingFiles(false);

    if (resultEvent.payload.type === 'files_rewound') {
      setIsRestoreDialogOpen(false);
      setSelectedFileCheckpoint(null);
      toast.success(t('workspace.nativeRestoreSuccess'));
      void refreshGitSnapshot();
      void refreshRecentFiles();
      void refreshSummary({ force: true });
      return;
    }

    if (resultEvent.payload.type === 'file_rewind_failed') {
      toast.error(
        t('workspace.nativeRestoreFailed').replace('{error}', resultEvent.payload.error),
      );
    }
  }, [clearFileRewindTimeout, events, refreshGitSnapshot, refreshRecentFiles, refreshSummary, t]);

  useEffect(() => {
    if (
      queuedMessages.length === 0
      || isRecoveringWebcontent()
      || isSending
      || isTerminalStatus(session.status)
    ) {
      return;
    }

    const timeoutId = window.setTimeout(() => {
      void flushQueuedMessages();
    }, 180);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [
    flushQueuedMessages,
    isSending,
    queuedMessages.length,
    session.status,
  ]);

  const hasComposerDraft = composerHasDraft;
  const [hasLocalEdits, setHasLocalEdits] = useState(false);
  const retainLocalState = hasLocalEdits || hasComposerDraft
    || composerPlanModeEnabled !== isNativeSessionPlanRuntime(session)
    || sessionAnnotations.pendingAnnotations.length > 0
    || unconfirmedLocalUserPrompts.length > 0 || queuedMessages.length > 0
    || hasBlockingAttention || isSending || isStopping || isSteering || isHandingOff
    || isRewindingFiles || isRestoreDialogOpen || isHermesBindDialogOpen || isWecomBindDialogOpen
    || Boolean(pendingBackgroundTaskRiskAction);
  useLayoutEffect(() => {
    // A reader who scrolled up should return to the same message. Normal
    // bottom-following sessions can rebuild from the native log on demand.
    onRetainView?.(session.runtime_id, retainLocalState || (!isVisible && autoScrollDetachedRef.current));
  }, [isVisible, onRetainView, retainLocalState, session.runtime_id]);
  useLayoutEffect(() => () => {
    onRetainView?.(session.runtime_id, false);
  }, [onRetainView, session.runtime_id]);
  const hasComposerInput = hasComposerDraft || sessionAnnotations.pendingAnnotations.length > 0;
  const shouldGuideModel = isQueueManagedProvider
    && !isTerminalStatus(session.status)
    && hasComposerInput
    && (isProcessingTurn || hasHardBlockingAttention);
  const transcriptBackfillState = transcriptBackfillView.runtimeId === session.runtime_id
    ? transcriptBackfillView.state
    : 'idle';
  const hasTranscriptPollFailure = transcriptPollFailure?.runtimeId === session.runtime_id;

  const launchTransitionRootRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (isVisible) {
      playComposerLaunchTransition(launchTransitionRootRef.current, session.runtime_id);
    }
  }, [isVisible, session.runtime_id]);

  return (
    <>
    <div ref={launchTransitionRootRef} className="relative flex h-full min-h-0 flex-col">
      {(isReviewPopoverOpen || isReviewDetailOpen) && reviewModel ? (
        <Suspense fallback={null}>
          <LazyWorkspaceReviewPopover
            key={`${reviewSession.runtime_id}:${reviewSession.project_dir}`}
            session={reviewSession}
            model={reviewModel}
            gitSnapshot={gitSnapshot}
            isOpen={isReviewPopoverOpen}
            isRefreshingGit={isRefreshingGitSnapshot}
            onOpenChange={setReviewPanelOpen}
            onRefreshGit={() => { void refreshGitSnapshot(); void refreshRecentFiles(); }}
            onLoadDiff={(filePath, options) => getWorkspaceFileDiff(reviewSession.project_dir, filePath, options?.committed)}
            onLoadMediaPreview={(filePath) => getWorkspaceMediaPreview(reviewSession.project_dir, filePath)}
            isLive
            onLoadSubagents={
              (session.provider === 'claude' || session.provider === 'agy') && session.provider_session_id
                ? (detailAgentId) =>
                    getSessionSubagents(session.provider_session_id!, session.provider, detailAgentId, session.codex_isolated)
                : undefined
            }
          />
        </Suspense>
      ) : null}

      <ScrollArea
        viewportRef={containerRef}
        viewportClassName={transcriptBackfillState === 'loading' ? 'workspace-transcript-preview' : undefined}
        className="workspace-transcript-scroll flex-1 bg-background/30"
      >
        <div className={cn('overflow-x-clip', compact ? 'px-3' : 'px-2 sm:px-4')}>
          <div
            ref={contentRef}
            data-workspace-transcript-column="true"
            className={cn(
              'relative mx-auto w-full max-w-5xl',
              compact ? 'px-2 py-5' : 'px-4 py-8',
            )}
          >
          <WorkspaceTranscriptSelection
            rootRef={containerRef}
            contentRef={contentRef}
            scopeKey={`live:${session.runtime_id}`}
            isActive={isFocused}
            canCreate={!isTerminalStatus(session.status)}
            canAdd={sessionAnnotations.canAddAnnotation}
            annotations={sessionAnnotations.annotations}
            onAdd={sessionAnnotations.addAnnotation}
            onUpdate={sessionAnnotations.updateAnnotation}
            onRemove={sessionAnnotations.removeAnnotation}
          />
          {hasTranscriptPollFailure || transcriptBackfillState !== 'idle' ? (
            <div className="sticky top-2 z-10">
              <WorkspaceTranscriptBackfillStatus
                state={hasTranscriptPollFailure ? 'error' : transcriptBackfillState}
                loadingMessage={t('workspace.nativeTranscriptBackfillLoading')}
                errorMessage={t(hasTranscriptPollFailure
                  ? 'workspace.nativeTranscriptSyncError'
                  : 'workspace.nativeTranscriptBackfillError')}
                partialMessage={t('workspace.nativeTranscriptBackfillPartial')}
                retryLabel={t('common.retry')}
                onRetry={() => {
                  if (hasTranscriptPollFailure) {
                    void pollEvents().catch(() => {});
                  } else {
                    void backfillInitialReplay();
                  }
                }}
              />
            </div>
          ) : null}
          {messages.length === 0 ? (
            <div className="flex min-h-[280px] flex-col items-center justify-center gap-3 text-center">
              <div className="rounded-2xl border border-border/40 bg-surface/70 p-4">
                <Layers3 className="h-6 w-6 text-muted-foreground/60" />
              </div>
              <div>
                <p className="text-sm font-medium text-foreground">
                  {t('workspace.nativeEmptyTitle')}
                </p>
                <p className="mt-1 text-xs text-muted-foreground/75">
                  {t('workspace.nativeEmptyHint')}
                </p>
              </div>
            </div>
          ) : (
            <WorkspaceTranscriptList
              messages={messages}
              isVisible={isVisible}
              isAwaitingResponse={isAwaitingResponse}
              liveProgress={isAwaitingResponse ? transcriptDerivation.liveProgress : undefined}
              enableTopWindowing
              followTail={!autoScrollDetachedRef.current}
              viewportRef={containerRef}
              onForkTurn={!readOnly && onForkTurnRequest && session.provider === 'claude' && session.provider_session_id?.trim() ? handleForkTurn : undefined}
              rewindableMessageIds={rewindableMessageIds}
              onRewindFiles={handleRewindFilesFromMessage}
              todos={sessionTodos}
              nextSteps={visibleNextSteps}
              nextStepActions={nextStepActions}
              sessionKey={teamSessionKey}
            />
          )}
          {isVisible && session.provider === 'agy' && session.is_active && (
            <WorkspaceQuotaResumeCard key={session.runtime_id} runtimeId={session.runtime_id} />
          )}
          </div>
        </div>
      </ScrollArea>

      {readOnly ? (
        <div
          data-ccem-archived-readonly="true"
          className="shrink-0 border-t border-border/40 bg-muted/20 px-4 py-2.5 text-center text-xs text-muted-foreground"
        >
          {t('navigation.archivedReadOnlyHint')}
        </div>
      ) : (
      <WorkspaceSessionComposer
        value={composerTextRef.current}
        suggestedPrompt={suggestedPrompt}
        valueRevision={composerDraftRevision}
        recoveryDraftKey={recoveryDraftKey('live', session.runtime_id)}
        onValueChange={handleComposerTextChange}
        onLocalEditsChange={setHasLocalEdits}
        onSubmit={canResumeTerminal ? onResumeTerminal : handleSend}
        placeholder={canResumeTerminal
          ? t('workspace.splitResumePlaceholder')
          : compact ? t('workspace.splitComposerPlaceholder') : t('workspace.composePlaceholder')}
        compact={compact}
        isVisible={isVisible}
        disabled={isTerminalLocked && session.lifecycle?.active_command_id == null}
        canSubmit={canSend}
        isSubmitting={false}
        submitLabel={t('workspace.composeSend')}
        loadingLabel={t('common.loading')}
        primaryActionLabel={
          !hasComposerInput && canStopForeground
              ? t('workspace.nativeStop')
            : isTerminalLocked
              ? t('workspace.newSession')
              : shouldGuideModel
                ? t('workspace.composerGuideModel')
                : t('workspace.composeSend')
        }
        primaryActionIcon={
          !hasComposerInput && canStopForeground
              ? <ProcessingActionIcon stopping={isStopping} />
            : isTerminalLocked
              ? <SquarePen className="h-4 w-4" />
              : shouldGuideModel
                ? <MessageSquareQuote className="h-4 w-4" />
                : <ArrowUp className="h-4 w-4" />
        }
        primaryActionDisabled={
          !hasComposerInput && canStopForeground
              ? isStopping
            : !isQueueManagedProvider && isProcessingTurn
              ? true
            : isTerminalLocked
              ? false
              : undefined
        }
        onPrimaryAction={
          !hasComposerInput && canStopForeground
              ? () => void handleStop()
            : isTerminalLocked
              ? onStartNew
              : undefined
        }
        escInterruptAvailable={canStopForeground}
        onEscInterrupt={() => void handleStop('composer_escape')}
        primaryActionVariant={
          isTerminalLocked && session.lifecycle?.active_command_id == null
            ? 'outline'
            : 'default'
        }
        primaryActionClassName={
          isTerminalLocked && session.lifecycle?.active_command_id == null
            ? 'shadow-none w-auto rounded-full px-3 gap-1.5'
            : undefined
        }
        provider={session.provider}
        installedSkills={installedSkills}
        onRefreshSkills={onRefreshSkills}
        workspaceCommands={workspaceCommands}
        workingDir={session.project_dir}
        searchWorkspaceFiles={searchWorkspaceFiles}
        routeRuntimeId={session.provider === 'claude' ? session.runtime_id : null}
        currentRuntimeId={session.runtime_id}
        teamSessionKey={teamSessionKey}
        onNavigateEnvironments={onNavigateEnvironments}
        planModeEnabled={composerPlanModeEnabled}
        onPlanModeEnabledChange={handlePlanModeEnabledChange}
        planModeHint={session.provider === 'claude' && sessionRuntimePermMode === 'plan'
          ? t('workspace.composerPlanModeHintClaudeLocked')
          : undefined}
        codexInstalled={codexInstalled}
        agyInstalled={agyInstalled}
        opencodeInstalled={opencodeInstalled}
        onLaunchNewSession={onLaunchNewSession}
        aboveTextarea={session.provider === 'agy' && isAgyAuthRequiredError(session.last_error) ? (
          <div
            role="alert"
            data-testid="agy-session-auth-banner"
            className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/35 px-3 py-2 text-xs"
          >
            <span className="text-muted-foreground">{t('workspace.agyAuthRequiredInline')}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 shrink-0"
              onClick={() => {
                void loginAgyAccount()
                  .then(() => toast.success(t('agentProfiles.loginOpened')))
                  .catch((error) => toast.error(String(error)));
              }}
            >
              {t('agentProfiles.loginAgy')}
            </Button>
          </div>
        ) : undefined}
        queuedMessages={composerQueuedMessages}
        onFlushQueuedMessages={() => void flushQueuedMessages(true)}
        onRemoveQueuedMessage={handleRemoveQueuedMessage}
        queueCanFlush={!isSending && !isProcessingTurn && !hasBlockingAttention && !isTerminalStatus(session.status)}
        onSteerQueuedMessages={() => void handleSteerQueuedMessages()}
        queueCanSteer={canStopForeground && !isStopping && !isSteering && composerQueuedMessages.some(
          (message) => (message.deliveryState ?? 'pending') === 'pending',
        )}
        annotations={sessionAnnotations.pendingAnnotations}
        onUpdateAnnotation={sessionAnnotations.updateAnnotation}
        onRemoveAnnotation={sessionAnnotations.removeAnnotation}
        onClearAnnotations={sessionAnnotations.clearPendingAnnotations}
        onAnnotationsSent={sessionAnnotations.markAllSent}
        onAnnotationsRestore={sessionAnnotations.restoreAnnotations}
        aboveComposer={hasAttentionPanel ? (
          <WorkspaceAttentionPanel
            provider={session.provider}
            attentionState={{
              ...attentionState,
              prompts: attentionState.prompts.filter((entry) => entry.prompt.prompt_type !== 'plan_exit'),
            }}
            backgroundTasks={hasBackgroundTaskPanel ? (
              <WorkspaceBackgroundTasksPopover
                activeTasks={backgroundTaskModel.active}
                recentTasks={backgroundTaskModel.recent}
                onStopTask={handleStopBackgroundTask}
                onDismiss={() => setBgTasksDismissed(true)}
              />
            ) : null}
            respondingRequestId={respondingRequestId}
            isSubmittingPrompt={isSending}
            onPermission={(requestId, approved) => {
              void handlePermission(requestId, approved);
            }}
            onSubmitPromptReply={async (payload) => {
              return await sendInteractivePromptReply(payload);
            }}
          />
        ) : null}
        floatingAboveComposer={hasPlanExitPrompt ? (
          <WorkspaceAttentionPanel
            provider={session.provider}
            attentionState={{
              permissions: [],
              prompts: attentionState.prompts.filter((entry) => entry.prompt.prompt_type === 'plan_exit'),
              terminalPrompt: null,
            }}
            backgroundTasks={null}
            respondingRequestId={respondingRequestId}
            isSubmittingPrompt={isSending}
            onPermission={handlePermission}
            onSubmitPromptReply={sendInteractivePromptReply}
          />
        ) : null}
        controls={(
          <ComposerControls
            provider={session.provider}
            envName={sessionEnv}
            permMode={sessionPermMode}
            effort={sessionEffort}
            model={sessionModel}
            allowDefaultModel={false}
            agyModels={agyModels}
            agyModelsLoading={agyModelsLoading}
            liveConfigOptions={latestConfigOptions}
            environments={environments}
            enabledEnvironments={enabledEnvironments}
            onEnvChange={handleEnvChange}
            onPermModeChange={handlePermModeChange}
            onEffortChange={handleEffortChange}
            onModelChange={handleModelChange}
            onRefreshAgyModels={onRefreshAgyModels}
          />
        )}
        secondaryActions={(
          <>
            {hasComposerInput && !isQueueManagedProvider && canStopForeground ? (
              <Button type="button" size="icon" variant="ghost" aria-label={t('workspace.nativeStop')}
                disabled={isStopping} onClick={() => void handleStop()}>
                <ProcessingActionIcon stopping={isStopping} />
              </Button>
            ) : null}
            <ContextWindowIndicator
              usage={sessionUsage}
              onRefreshUsage={refreshSessionUsage}
            />
            <WorkspaceHermesSessionBadge runtimeId={session.runtime_id} dialogOpen={isHermesBindDialogOpen} enabled={isVisible} onClick={() => setIsHermesBindDialogOpen(true)} />
            <DropdownMenu modal={false} open={isExternalActionsOpen} onOpenChange={handleExternalActionsOpenChange}>
              <span
                className="inline-flex"
                onMouseEnter={openExternalActionsMenu}
                onMouseLeave={scheduleExternalActionsClose}
              >
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className={cn(
                          'h-9 w-9 rounded-full transition-colors',
                          isExternalActionsOpen && 'bg-primary/10 text-primary',
                        )}
                        aria-label={t('workspace.externalActions')}
                      >
                        <span className="relative inline-flex h-4 w-4 items-center justify-center">
                          <Share2 className="h-4 w-4" />
                          <ChevronUp
                            className={cn(
                              'absolute -right-2 -top-1 h-2.5 w-2.5 transition-transform',
                              isExternalActionsOpen && 'rotate-180',
                            )}
                          />
                        </span>
                      </Button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  {!isExternalActionsOpen && (
                    <TooltipContent side="top">{t('workspace.externalActions')}</TooltipContent>
                  )}
                </Tooltip>
              </span>
              <DropdownMenuContent
                align="end"
                side="top"
                sideOffset={8}
                className="min-w-[220px]"
                onMouseEnter={openExternalActionsMenu}
                onMouseLeave={scheduleExternalActionsClose}
              >
                <DropdownMenuItem
                  className="gap-2.5"
                  disabled={isTerminalStatus(session.status)}
                  onSelect={() => {
                    closeExternalActionsMenu();
                    setIsHermesBindDialogOpen(true);
                  }}
                >
                  <HermesBotIcon className="h-4 w-4 shrink-0" />
                  <span>{t('workspace.hermesHandoffTitle')}</span>
                </DropdownMenuItem>
                {session.can_handoff_to_terminal ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="gap-2.5"
                      disabled={isHandingOff || isHandoffPending || isProcessingTurn}
                      onSelect={() => {
                        closeExternalActionsMenu();
                        void handleHandoff();
                      }}
                    >
                      {isHandingOff || isHandoffPending ? (
                        <LoaderCircle className="h-4 w-4 shrink-0 animate-spin" />
                      ) : (
                        <Terminal className="h-4 w-4 shrink-0" />
                      )}
                      <span>{t('workspace.nativeOpenTerminal')}</span>
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
      />
      )}
    </div>
    <Dialog
      open={Boolean(pendingBackgroundTaskRiskAction)}
      onOpenChange={(open) => {
        if (!open && !isApplyingBackgroundTaskRiskAction) {
          setPendingBackgroundTaskRiskAction(null);
        }
      }}
    >
      <DialogContent
        data-ccem-background-task-risk-dialog
        className="max-w-[440px] p-5"
      >
        <DialogHeader>
          <DialogTitle>{t('workspace.backgroundTasksRestartWarningTitle')}</DialogTitle>
          <DialogDescription>
            {t(
              pendingBackgroundTaskRiskAction?.kind === 'handoff'
                ? 'workspace.backgroundTasksHandoffWarningBody'
                : 'workspace.backgroundTasksRestartWarningBody',
              { count: activeBackgroundTaskCount },
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="glass-btn-outline"
            disabled={isApplyingBackgroundTaskRiskAction}
            onClick={() => setPendingBackgroundTaskRiskAction(null)}
          >
            {t('workspace.backgroundTasksCancel')}
          </Button>
          {pendingBackgroundTaskRiskAction?.kind === 'effort' ? (
            <Button
              type="button"
              variant="outline"
              disabled={isApplyingBackgroundTaskRiskAction}
              onClick={() => void applyPendingBackgroundTaskRiskAction(false)}
            >
              {t('workspace.backgroundTasksDefer')}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="destructive"
            className="gap-2"
            disabled={isApplyingBackgroundTaskRiskAction}
            onClick={() => void applyPendingBackgroundTaskRiskAction(true)}
          >
            {isApplyingBackgroundTaskRiskAction ? (
              <LoaderCircle className="h-4 w-4 animate-spin" />
            ) : (
              <ShieldAlert className="h-4 w-4" />
            )}
            {t('workspace.backgroundTasksContinue')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog
      open={isRestoreDialogOpen}
      onOpenChange={(open) => {
        if (isRewindingFiles) {
          return;
        }
        setIsRestoreDialogOpen(open);
        if (!open) {
          setSelectedFileCheckpoint(null);
        }
      }}
    >
      <DialogContent className="max-w-[420px] p-5">
        <DialogHeader>
          <DialogTitle>{t('workspace.nativeRestoreConfirmTitle')}</DialogTitle>
          <DialogDescription>
            {t('workspace.nativeRestoreConfirmBody')}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="glass-btn-outline"
            disabled={isRewindingFiles}
            onClick={() => {
              setIsRestoreDialogOpen(false);
              setSelectedFileCheckpoint(null);
            }}
          >
            {t('workspace.nativeRestoreCancel')}
          </Button>
          <Button
            type="button"
            disabled={!selectedFileCheckpoint || !canUseFileRestorePoints}
            onClick={() => void handleRestoreFileCheckpoint()}
            className="gap-2"
          >
            {isRewindingFiles ? (
              <LoaderCircle className="h-4 w-4 animate-spin" />
            ) : (
              <Undo2 className="h-4 w-4" />
            )}
            <span>{t('workspace.nativeRestoreConfirmAction')}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <WorkspaceHermesBindDialog open={isHermesBindDialogOpen} onOpenChange={setIsHermesBindDialogOpen} session={session} onLegacyOpen={() => setIsWecomBindDialogOpen(true)} onNavigateChatApp={onNavigateChatApp} />
    <WorkspaceWecomBindDialog
      open={isWecomBindDialogOpen}
      onOpenChange={setIsWecomBindDialogOpen}
      session={session}
      onBound={async () => {
        await refreshSummary({ force: true });
      }}
    />
    </>
  );
});
