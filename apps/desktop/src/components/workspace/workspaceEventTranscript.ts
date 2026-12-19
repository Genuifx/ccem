import type {
  ConversationContentBlock,
  ConversationMessageData,
} from '@/features/conversations/types';
import type {
  ReplayBatch,
  SessionEventRecord,
  SessionPromptAnnotation,
  SessionPromptImage,
} from '@/lib/tauri-ipc';
import {
  copyEventReplayReplacement,
  createCcemSystemNoticeMessage,
  isCcemSystemNotice,
  markEventPrefixPruned,
  normalizePromptConfirmationText,
  normalizePromptIdentityText,
  parsePromptTimestamp,
  promptIdentityMatches,
  promptTimestampsAreCompatible,
  sliceSeedMessagesToProviderBoundary,
  stripRenderedImageMarkers,
  tagEventReplayReplacement,
} from './transcriptIdentity';
import { extractAttentionState } from './workspaceNativeAttention';

export const COMPACTING_SUMMARY_TOKEN = '__ccem_context_compacting__';
export const COMPACT_FAILED_SUMMARY_TOKEN = '__ccem_context_compact_failed__';
export const TRANSCRIPT_GAP_SUMMARY_TOKEN = '__ccem_transcript_gap__';

export type NativeQueuedPromptDeliveryState =
  | 'pending'
  | 'dispatching'
  | 'delivery_uncertain';

export interface LocalUserPrompt {
  id: string;
  text: string;
  images?: SessionPromptImage[];
  annotations?: SessionPromptAnnotation[];
  timestamp?: number;
  afterEventSeq?: number;
  /**
   * Coordinator-managed prompts can wait behind an already-running turn.
   * Keep those prompts in the optimistic tail until their persisted
   * `user_prompt` arrives instead of anchoring them before unrelated events
   * from the turn that was active when the user pressed Send.
   */
  deferUntilPersisted?: boolean;
  /**
   * The prompt entered the backend input queue behind a busy foreground turn
   * (or a hard-blocking attention). Until the persisted `user_prompt`
   * confirms admission, the workspace projects it into the queue dock above
   * the composer and excludes it from transcript derivation.
   */
  queuedBehindTurn?: boolean;
  queuedDeliveryState?: NativeQueuedPromptDeliveryState;
  fromHermes?: boolean;
  remoteOrigin?: string;
  clientMessageId?: string;
}

interface PendingAssistantTurn {
  id: string;
  timestamp?: number;
  contentBlocks: ConversationContentBlock[];
  inputTokens?: number;
  outputTokens?: number;
  cacheCreationTokens?: number;
  cacheReadTokens?: number;
  /** Provider message uuid of the turn's last main-chain assistant message (fork anchor). */
  providerMessageUuid?: string;
  turnOperationId?: string;
  turnMetrics?: ConversationMessageData['turnMetrics'];
}

function parseOccurredAt(occurredAt: string): number | undefined {
  return parsePromptTimestamp(occurredAt);
}

function cloneContent(content: ConversationMessageData['content']): ConversationMessageData['content'] {
  if (Array.isArray(content)) {
    return content.map((block) => ({ ...block }));
  }

  if (content && typeof content === 'object') {
    return { ...(content as ConversationContentBlock) };
  }

  return content;
}

function cloneMessages(messages: ConversationMessageData[]): ConversationMessageData[] {
  return messages.map((message) => ({
    ...message,
    content: cloneContent(message.content),
  }));
}

function createUserMessage(prompt: LocalUserPrompt): ConversationMessageData {
  const imageBlocks = createPromptImageBlocks(prompt.images);
  if (imageBlocks.length > 0) {
    const displayText = stripRenderedImageMarkers(prompt.text, imageBlocks);
    const content: ConversationContentBlock[] = [];
    if (displayText) {
      content.push({ type: 'text', text: displayText });
    }
    content.push(...imageBlocks);

    return {
      msgType: 'user',
      uuid: prompt.id,
      content,
      timestamp: prompt.timestamp,
      segmentIndex: 0,
      isCompactBoundary: false,
      ...(prompt.annotations?.length ? { annotations: prompt.annotations } : {}),
      ...(prompt.fromHermes ? { fromHermes: true } : {}),
      ...(prompt.remoteOrigin ? { remoteOrigin: prompt.remoteOrigin } : {}),
      ...(prompt.clientMessageId ? { clientMessageId: prompt.clientMessageId } : {}),
    };
  }

  return {
    msgType: 'user',
    uuid: prompt.id,
    content: prompt.text,
    timestamp: prompt.timestamp,
    segmentIndex: 0,
    isCompactBoundary: false,
    ...(prompt.annotations?.length ? { annotations: prompt.annotations } : {}),
    ...(prompt.fromHermes ? { fromHermes: true } : {}),
    ...(prompt.remoteOrigin ? { remoteOrigin: prompt.remoteOrigin } : {}),
    ...(prompt.clientMessageId ? { clientMessageId: prompt.clientMessageId } : {}),
  };
}

export function createInitialLocalUserPrompts(
  initialPrompt?: string | null,
  initialImages?: SessionPromptImage[] | null,
  initialAnnotations?: SessionPromptAnnotation[] | null,
): LocalUserPrompt[] {
  if (!initialPrompt) {
    return [];
  }

  return [{
    id: 'initial-user',
    text: initialPrompt,
    images: initialImages ?? undefined,
    annotations: initialAnnotations ?? undefined,
  }];
}

function createPromptImageBlocks(images?: SessionPromptImage[] | null): ConversationContentBlock[] {
  if (!images?.length) {
    return [];
  }

  return images
    .map((image, index) => {
      const hasInlineData = typeof image.base64Data === 'string' && image.base64Data.length > 0;
      const hasStoredData = typeof image.storagePath === 'string' && image.storagePath.length > 0;
      if (
        typeof image.mediaType !== 'string'
        || !image.mediaType.startsWith('image/')
        || (!hasInlineData && !hasStoredData)
      ) {
        return null;
      }

      const block: ConversationContentBlock = {
        type: 'image',
        mediaType: image.mediaType,
        placeholder: image.placeholder || `[Image #${index + 1}]`,
      };
      if (hasInlineData) {
        block.base64Data = image.base64Data;
      }
      if (hasStoredData) {
        block.storagePath = image.storagePath;
      }
      if (image.sha256) {
        block.sha256 = image.sha256;
      }
      if (image.byteSize) {
        block.byteSize = image.byteSize;
      }
      return block;
    })
    .filter((block): block is ConversationContentBlock => block != null);
}

function messageContentText(content: ConversationMessageData['content']): string {
  if (typeof content === 'string') {
    return content.trim();
  }

  const blockText = (block: ConversationContentBlock): string => {
    if (typeof block.text === 'string') {
      return block.text;
    }
    if (block.type === 'image' && typeof block.placeholder === 'string') {
      return block.placeholder;
    }
    if (typeof block.thinking === 'string') {
      return block.thinking;
    }
    if (typeof block.content === 'string') {
      return block.content;
    }
    return '';
  };

  if (Array.isArray(content)) {
    return content.map(blockText).filter(Boolean).join('\n').trim();
  }

  if (content && typeof content === 'object') {
    return blockText(content as ConversationContentBlock).trim();
  }

  return '';
}

function messageImageBlocks(content: ConversationMessageData['content']): ConversationContentBlock[] {
  if (Array.isArray(content)) {
    return content.filter((block) => block.type === 'image');
  }

  if (content && typeof content === 'object') {
    const block = content as ConversationContentBlock;
    return block.type === 'image' ? [block] : [];
  }

  return [];
}

export function filterConfirmedLocalUserPrompts(
  prompts: LocalUserPrompt[],
  events: SessionEventRecord[],
): LocalUserPrompt[] {
  if (prompts.length === 0 || events.length === 0) {
    return prompts;
  }

  const confirmedPrompts: Array<{
    clientMessageId?: string;
    key: string;
    seq: number;
  }> = [];
  for (const event of events) {
    if (event.payload.type !== 'user_prompt') {
      continue;
    }
    const key = normalizePromptConfirmationText(event.payload.text, event.payload.images ?? null);
    const clientMessageId = event.payload.client_message_id?.trim() || undefined;
    if (!key && !clientMessageId) {
      continue;
    }
    confirmedPrompts.push({ clientMessageId, key, seq: event.seq });
  }

  if (confirmedPrompts.length === 0) {
    return prompts;
  }

  let removedPrompt = false;
  const remainingPrompts = prompts.filter((prompt) => {
    const key = normalizePromptConfirmationText(prompt.text, prompt.images ?? null);
    const confirmedIndex = confirmedPrompts.findIndex((confirmed) => {
      if (confirmed.clientMessageId != null) {
        // Backend client-message ids are unique for the runtime lifetime. An
        // exact persisted identity wins even when a concurrent queue snapshot
        // was fenced after that event; the sequence guard is only needed for
        // legacy text matching where identical prompts can recur.
        return confirmed.clientMessageId === prompt.id;
      }
      return confirmed.key === key
        && (prompt.afterEventSeq == null || confirmed.seq > prompt.afterEventSeq);
    });
    if (confirmedIndex === -1) {
      return true;
    }
    confirmedPrompts.splice(confirmedIndex, 1);
    removedPrompt = true;
    return false;
  });
  return removedPrompt ? remainingPrompts : prompts;
}

export function splitLocalUserPromptsForReplay(
  prompts: LocalUserPrompt[],
): {
  initialPrompt: LocalUserPrompt | undefined;
  remainingPrompts: LocalUserPrompt[];
} {
  const [firstPrompt, ...restPrompts] = prompts;
  if (firstPrompt?.id === 'initial-user') {
    return {
      initialPrompt: firstPrompt,
      remainingPrompts: restPrompts,
    };
  }

  return {
    initialPrompt: undefined,
    remainingPrompts: prompts,
  };
}

export function trimSeedMessagesBeforeFirstUserPrompt(
  seedMessages: ConversationMessageData[],
  events: SessionEventRecord[],
  options: { seedBoundaryMessageCount?: number | null; activeRuntimeId?: string | null } = {},
): ConversationMessageData[] {
  if (seedMessages.length === 0 || events.length === 0) {
    return seedMessages;
  }

  if (options.seedBoundaryMessageCount != null && Number.isFinite(options.seedBoundaryMessageCount)) {
    return sliceSeedMessagesToProviderBoundary(
      seedMessages, options.seedBoundaryMessageCount, options.activeRuntimeId,
    );
  }

  const firstPersistedPrompt = events.find((event) =>
    event.payload.type === 'user_prompt'
    && normalizePromptIdentityText(event.payload.text, event.payload.images ?? null),
  );
  if (!firstPersistedPrompt || firstPersistedPrompt.payload.type !== 'user_prompt') {
    return seedMessages;
  }

  const promptText = firstPersistedPrompt.payload.text;
  const promptImages = firstPersistedPrompt.payload.images ?? null;
  const promptTimestamp = parseOccurredAt(firstPersistedPrompt.occurred_at);
  let boundaryIndex = -1;
  let boundaryIsExact = false;

  seedMessages.forEach((message, index) => {
    if (message.msgType !== 'user' && message.msgType !== 'human') {
      return;
    }
    const messageTimestamp = parsePromptTimestamp(message.timestamp);
    if (!promptTimestampsAreCompatible(promptTimestamp, messageTimestamp)) {
      return;
    }
    const match = promptIdentityMatches(
      promptText,
      messageContentText(message.content),
      promptImages,
      messageImageBlocks(message.content),
    );
    if (!match.matched) {
      return;
    }
    if (!match.exact && boundaryIsExact) {
      return;
    }
    boundaryIndex = index;
    boundaryIsExact = match.exact;
  });

  return boundaryIndex >= 0 ? seedMessages.slice(0, boundaryIndex) : seedMessages;
}

export function replayBatchCoversAvailableSequenceRange(replayBatch: ReplayBatch): boolean {
  if (
    replayBatch.source_available === false
    || replayBatch.truncated
    || replayBatch.gap_detected
  ) {
    return false;
  }

  const oldestSeq = replayBatch.oldest_available_seq;
  const newestSeq = replayBatch.newest_available_seq;
  if (oldestSeq == null || newestSeq == null) {
    return replayBatch.events.length === 0;
  }

  if (!Number.isFinite(oldestSeq) || !Number.isFinite(newestSeq) || newestSeq < oldestSeq) {
    return false;
  }

  let next = oldestSeq;
  for (const event of replayBatch.events) {
    const start = event.delta_start_seq ?? event.seq;
    if (start !== next || !Number.isSafeInteger(event.seq) || start > event.seq) return false;
    if (start !== event.seq && (!event.delta_started_at
      || (event.payload.type !== 'assistant_chunk' && event.payload.type !== 'system_message'))) {
      return false;
    }
    next = event.seq + 1;
  }
  return next === newestSeq + 1;
}

export function nativeReplayCoversRuntimeStart(replayBatch: ReplayBatch): boolean {
  if (replayBatch.oldest_available_seq !== 1 || !replayBatchCoversAvailableSequenceRange(replayBatch)) {
    return false;
  }

  const firstEvent = replayBatch.events.find((event) => event.seq === 1);
  if (!firstEvent) {
    return false;
  }

  if (firstEvent.payload.type === 'user_prompt') {
    return true;
  }

  return firstEvent.payload.type === 'lifecycle'
    && (firstEvent.payload.stage === 'runtime_boot' || firstEvent.payload.stage === 'initializing');
}

export function selectSeedMessagesForNativeReplay(
  seedMessages: ConversationMessageData[],
  replayBatch: ReplayBatch | null | undefined,
  seedBoundaryMessageCount?: number | null,
  activeRuntimeId?: string | null,
): ConversationMessageData[] {
  if (seedMessages.length === 0) {
    return seedMessages;
  }

  if (seedBoundaryMessageCount != null && Number.isFinite(seedBoundaryMessageCount)) {
    return sliceSeedMessagesToProviderBoundary(
      seedMessages, seedBoundaryMessageCount, activeRuntimeId ?? replayBatch?.events[0]?.runtime_id,
    );
  }

  if (!replayBatch) {
    return seedMessages;
  }

  if (nativeReplayCoversRuntimeStart(replayBatch)) {
    return [];
  }

  return trimSeedMessagesBeforeFirstUserPrompt(seedMessages, replayBatch.events);
}

export function shouldSkipProviderSeedHydration(
  replayBatch: ReplayBatch | null | undefined,
  seedBoundaryMessageCount?: number | null,
): boolean {
  // A persisted zero boundary proves that every provider-history turn belongs
  // to native replay, even while a restarted backend temporarily reports no
  // last_event_seq and therefore has no replay probe yet.
  if (seedBoundaryMessageCount === 0) {
    return true;
  }

  if (!replayBatch) {
    return false;
  }

  return seedBoundaryMessageCount == null && nativeReplayCoversRuntimeStart(replayBatch);
}

function createAssistantTextMessage(
  id: string,
  text: string,
  occurredAt?: number,
  metadata: Partial<Pick<
    ConversationMessageData,
    | 'inputTokens'
    | 'outputTokens'
    | 'cacheCreationTokens'
    | 'cacheReadTokens'
    | 'turnOperationId'
    | 'turnMetrics'
  >> = {},
): ConversationMessageData {
  return {
    msgType: 'assistant',
    uuid: id,
    content: text,
    timestamp: occurredAt,
    segmentIndex: 0,
    isCompactBoundary: false,
    ...metadata,
  };
}

function createSummaryMessage(
  id: string,
  summary: string,
  occurredAt?: number,
): ConversationMessageData {
  return {
    msgType: 'summary',
    uuid: id,
    content: null,
    summary,
    timestamp: occurredAt,
    segmentIndex: 0,
    isCompactBoundary: false,
  };
}

function createCompactBoundaryMessage(
  id: string,
  occurredAt?: number,
): ConversationMessageData {
  return {
    msgType: 'compact_boundary',
    uuid: id,
    content: 'Conversation compacted',
    timestamp: occurredAt,
    segmentIndex: 0,
    isCompactBoundary: true,
  };
}

function createToolResultMessage(
  id: string,
  toolUseId: string,
  resultContent: string,
  success: boolean,
  occurredAt?: number,
): ConversationMessageData {
  return {
    msgType: 'user',
    uuid: id,
    content: [{
      type: 'tool_result',
      tool_use_id: toolUseId,
      content: resultContent,
      is_error: !success,
    }],
    timestamp: occurredAt,
    segmentIndex: 0,
    isCompactBoundary: false,
  };
}

export function buildBaseMessages(
  seedMessages: ConversationMessageData[],
  firstPrompt: LocalUserPrompt | undefined,
): ConversationMessageData[] {
  const base = cloneMessages(seedMessages);
  if (firstPrompt) {
    base.push(createUserMessage(firstPrompt));
  }
  return base;
}

function createAssistantTurnMessage(
  pendingTurn: PendingAssistantTurn,
): ConversationMessageData | null {
  const contentBlocks = pendingTurn.contentBlocks.filter((block) => {
    if (block.type === 'text') {
      return Boolean(block.text?.trim());
    }
    if (block.type === 'thinking') {
      return Boolean((block.thinking || block.text || '').trim());
    }
    return true;
  });

  if (contentBlocks.length === 0) {
    return null;
  }

  if (contentBlocks.length === 1 && contentBlocks[0]?.type === 'text') {
    const textMessage = createAssistantTextMessage(
      pendingTurn.id,
      contentBlocks[0].text || '',
      pendingTurn.timestamp,
      {
        inputTokens: pendingTurn.inputTokens,
        outputTokens: pendingTurn.outputTokens,
        cacheCreationTokens: pendingTurn.cacheCreationTokens,
        cacheReadTokens: pendingTurn.cacheReadTokens,
        turnOperationId: pendingTurn.turnOperationId,
        turnMetrics: pendingTurn.turnMetrics,
      },
    );
    if (textMessage && pendingTurn.providerMessageUuid) {
      textMessage.uuid = pendingTurn.providerMessageUuid;
    }
    return textMessage;
  }

  return {
    msgType: 'assistant',
    uuid: pendingTurn.providerMessageUuid ?? pendingTurn.id,
    content: contentBlocks,
    timestamp: pendingTurn.timestamp,
    segmentIndex: 0,
    isCompactBoundary: false,
    inputTokens: pendingTurn.inputTokens,
    outputTokens: pendingTurn.outputTokens,
    cacheCreationTokens: pendingTurn.cacheCreationTokens,
    cacheReadTokens: pendingTurn.cacheReadTokens,
    turnOperationId: pendingTurn.turnOperationId,
    turnMetrics: pendingTurn.turnMetrics,
  };
}

export function dedupeEvents(events: SessionEventRecord[]) {
  const seen = new Set<string>();
  const deduped: SessionEventRecord[] = [];

  for (const event of events) {
    const key = `${event.runtime_id}:${event.seq}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    deduped.push(event);
  }

  return deduped;
}

export function eventSequenceGapStarts(events: SessionEventRecord[]): number[] {
  const gapStarts: number[] = [];
  let previousEvent: SessionEventRecord | undefined;

  for (const event of events) {
    if (
      previousEvent
      && event.runtime_id === previousEvent.runtime_id
      && (event.delta_start_seq ?? event.seq) > previousEvent.seq + 1
    ) {
      gapStarts.push(event.seq);
    }
    previousEvent = event;
  }

  return gapStarts;
}

export function appendSessionEvents(
  previous: SessionEventRecord[],
  incoming: SessionEventRecord[],
  reset = false,
) {
  if (!incoming.length) {
    return reset ? tagEventReplayReplacement([]) : previous;
  }

  if (reset || previous.length === 0) {
    return reset ? tagEventReplayReplacement(dedupeEvents(incoming)) : dedupeEvents(incoming);
  }

  const lastPrevious = previous[previous.length - 1];
  let lastSeq = lastPrevious?.seq ?? 0;
  const isMonotonicAppend = Boolean(lastPrevious) && incoming.every((event) => {
    if (event.runtime_id !== lastPrevious!.runtime_id || event.seq <= lastSeq) {
      return false;
    }
    lastSeq = event.seq;
    return true;
  });

  if (isMonotonicAppend) {
    return copyEventReplayReplacement(previous, [...previous, ...incoming]);
  }

  const seen = new Set(previous.map((event) => `${event.runtime_id}:${event.seq}`));
  const nextEvents: SessionEventRecord[] = [];
  for (const event of incoming) {
    const key = `${event.runtime_id}:${event.seq}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    nextEvents.push(event);
  }

  if (!nextEvents.length) {
    return previous;
  }

  return copyEventReplayReplacement(previous, [...previous, ...nextEvents]);
}

export function sessionEventsNeedSummaryRefresh(events: SessionEventRecord[]) {
  return events.some((event) => {
    switch (event.payload.type) {
      case 'session_completed':
      case 'stderr_line':
      case 'permission_required':
      case 'permission_responded':
      case 'terminal_prompt_required':
      case 'terminal_prompt_resolved':
      case 'runtime_settings_changed':
      case 'runtime_config_options_updated':
      case 'background_tasks_changed':
      case 'background_task_updated':
        return true;
      case 'tool_use_completed':
        return event.payload.success === false;
      case 'lifecycle':
        return [
          'compacting',
          'compact_completed',
          'compact_failed',
          'closed_idle',
          'handoff_failed',
          'idle_stop',
          'error',
          'interrupted',
          'interrupt_timeout',
          'ready',
          'runtime_resume',
          'stop_force_killed',
          'turn_completed',
          'turn_interrupted',
        ].includes(event.payload.stage);
      default:
        return false;
    }
  });
}

const ACTIVE_TURN_LIFECYCLE_STAGES = new Set([
  'compacting',
  'initializing',
  'prompt_send_requested',
  'prompt_send_written',
  'processing',
  'interrupt_requested',
  'stop_requested',
  'stop_written',
  'turn_started',
]);

const CLOSED_TURN_LIFECYCLE_STAGES = new Set([
  'error',
  'closed_idle',
  'handoff',
  'handoff_failed',
  'idle',
  'idle_stop',
  'interrupted',
  'interrupt_timeout',
  'ready',
  'stopped',
  'stop_force_killed',
  'turn_completed',
  'turn_interrupted',
]);

const STALE_PROCESSING_EVENT_MS = 10 * 60 * 1000;

function latestEventTime(events: SessionEventRecord[]): number | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const occurredAt = parseOccurredAt(events[index]!.occurred_at);
    if (occurredAt != null) {
      return occurredAt;
    }
  }
  return null;
}

function inferProcessingFromLifecycleEvents(events: SessionEventRecord[]): boolean | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const payload = events[index]!.payload;
    if (payload.type !== 'lifecycle') {
      continue;
    }

    if (CLOSED_TURN_LIFECYCLE_STAGES.has(payload.stage)) {
      return false;
    }
    if (ACTIVE_TURN_LIFECYCLE_STAGES.has(payload.stage)) {
      return true;
    }
  }

  return null;
}

export function shouldTreatNativeSessionAsProcessing(
  status: string,
  events: SessionEventRecord[],
  nowMs = Date.now(),
) {
  if (status === 'initializing') {
    return true;
  }
  if (status !== 'processing') {
    return false;
  }

  const inferred = inferProcessingFromLifecycleEvents(events);
  if (inferred === false) {
    return false;
  }

  if (inferred === true) {
    const latestTime = latestEventTime(events);
    if (latestTime != null && nowMs - latestTime > STALE_PROCESSING_EVENT_MS) {
      return false;
    }
    return true;
  }

  return true;
}

function stableUnknownEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a === b;
  if (typeof a !== typeof b) return false;
  if (typeof a !== 'object') return a === b;

  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function shallowEqualContentBlock(
  block: ConversationContentBlock,
  next: ConversationContentBlock,
): boolean {
  if (block.type !== next.type) return false;

  switch (block.type) {
    case 'text':
      return block.text === next.text;
    case 'thinking':
      return (block.thinking || block.text) === (next.thinking || next.text)
        && block._startedAt === next._startedAt
        && block._completedAt === next._completedAt;
    case 'tool_use':
      return block.id === next.id
        && block.name === next.name
        && stableUnknownEqual(block.input, next.input)
        && block._startedAt === next._startedAt
        && block._completedAt === next._completedAt
        && stableUnknownEqual(block._result, next._result)
        && block._resultError === next._resultError;
    case 'tool_result':
      return block.tool_use_id === next.tool_use_id
        && stableUnknownEqual(block.content, next.content)
        && block.is_error === next.is_error;
    default:
      return stableUnknownEqual(block, next);
  }
}

function shallowEqualContent(
  a: ConversationMessageData['content'],
  b: ConversationMessageData['content'],
): boolean {
  if (a === b) return true;
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  if (a == null || b == null) return a === b;

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    return a.every((block, index) => shallowEqualContentBlock(block, b[index]!));
  }

  if (typeof a === 'object' && typeof b === 'object') {
    return shallowEqualContentBlock(
      a as ConversationContentBlock,
      b as ConversationContentBlock,
    );
  }

  return false;
}

function shallowEqualMessages(
  previous: ConversationMessageData,
  next: ConversationMessageData,
): boolean {
  return previous.uuid === next.uuid
    && previous.msgType === next.msgType
    && previous.timestamp === next.timestamp
    && previous.segmentIndex === next.segmentIndex
    && previous.isCompactBoundary === next.isCompactBoundary
    && previous.planContent === next.planContent
    && previous.summary === next.summary
    && previous.model === next.model
    && previous.inputTokens === next.inputTokens
    && previous.outputTokens === next.outputTokens
    && previous.cacheCreationTokens === next.cacheCreationTokens
    && previous.cacheReadTokens === next.cacheReadTokens
    && previous.turnOperationId === next.turnOperationId
    && previous.turnMetrics?.outputTokens === next.turnMetrics?.outputTokens
    && previous.turnMetrics?.elapsedMs === next.turnMetrics?.elapsedMs
    && previous.turnMetrics?.generationMs === next.turnMetrics?.generationMs
    && previous.turnMetrics?.ttftMs === next.turnMetrics?.ttftMs
    && previous.annotations === next.annotations
    && previous.clientMessageId === next.clientMessageId
    && shallowEqualContent(previous.content, next.content);
}

export function stabilizeMessageRefs(
  messages: ConversationMessageData[],
  previousMessages: ConversationMessageData[] | undefined,
): ConversationMessageData[] {
  if (!previousMessages?.length) {
    return messages;
  }

  const previousByUuid = new Map<string, ConversationMessageData>();
  for (const message of previousMessages) {
    if (message.uuid) {
      previousByUuid.set(message.uuid, message);
    }
  }

  let reusedAny = false;
  const stabilized = messages.map((message) => {
    if (!message.uuid) {
      return message;
    }
    const previous = previousByUuid.get(message.uuid);
    if (!previous || previous === message || !shallowEqualMessages(previous, message)) {
      return message;
    }
    reusedAny = true;
    return previous;
  });

  return reusedAny ? stabilized : messages;
}

function appendTextBlock(blocks: ConversationContentBlock[], text: string) {
  if (!text) return;
  const last = blocks[blocks.length - 1];
  if (last?.type === 'text') {
    blocks[blocks.length - 1] = { ...last, text: (last.text || '') + text };
  } else {
    blocks.push({ type: 'text', text });
  }
}

function appendThinkingBlock(
  blocks: ConversationContentBlock[],
  text: string,
  startedAt?: number,
  completedAt?: number,
) {
  if (!text) return;
  const last = blocks[blocks.length - 1];
  if (last?.type === 'thinking') {
    blocks[blocks.length - 1] = {
      ...last,
      thinking: `${last.thinking || last.text || ''}${text}`,
      ...(completedAt != null ? { _completedAt: completedAt } : {}),
    };
    return;
  }

  blocks.push({
    type: 'thinking',
    thinking: text,
    ...(startedAt != null ? { _startedAt: startedAt } : {}),
    ...(completedAt != null ? { _completedAt: completedAt } : {}),
  });
}

function attachToolResultToBlocks(
  blocks: ConversationContentBlock[],
  toolUseId: string,
  resultContent: string,
  success: boolean,
  occurredAt?: number,
) {
  let attached = false;
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    if (block?.type !== 'tool_use' || block.id !== toolUseId) {
      continue;
    }
    blocks[index] = {
      ...block,
      _result: resultContent,
      _resultError: !success,
      ...(occurredAt != null ? { _completedAt: occurredAt } : {}),
    };
    attached = true;
    break;
  }
  return attached;
}

/**
 * Incremental transcript derivation state (plan 022).
 *
 * `deriveTranscriptReset` folds a full event list once; `deriveTranscriptAppend`
 * folds only newly appended events into an existing state, so a streaming poll
 * costs O(new events) instead of O(all events). `finalizeTranscriptMessages`
 * renders a pure display view of the state WITHOUT mutating it — the pending
 * assistant turn must stay pending across appends (flushing it per append would
 * re-key the streaming message every batch).
 */
export interface TurnLiveProgress {
  operationId: string;
  outputTokens: number;
  generationMs?: number;
  ttftMs?: number;
}

export interface TranscriptDerivationState {
  /** Runtime whose events were folded; mismatch forces a reset. */
  runtimeId: string | null;
  /** Committed messages. The open pendingTurn is NOT part of this list. */
  messages: ConversationMessageData[];
  /** Leading messages that came from base/seed inputs (rebuildable). */
  headLength: number;
  pendingTurn: PendingAssistantTurn | null;
  activeOperationId?: string;
  /** Latest live counter of the active operation; cleared at its terminal. */
  liveProgress?: TurnLiveProgress;
  hiddenInteractiveToolUseIds: Set<string>;
  /** Tool uses owned by background tasks: their completions never render as
   *  standalone result/error rows (v2.70.0 background-task lifecycle). */
  backgroundToolUseIds: Set<string>;
  emittedErrorTexts: Set<string>;
  promptQueue: LocalUserPrompt[];
  /** Last event seq folded in; doubles as the gap-detection junction. */
  consumedSeq: number | null;
  /** Number of events folded so far (drives merge-vs-prune detection). */
  consumedCount: number;
  /** Identity token: seedMessages prop captured at reset/rebase time. */
  seedMessages: ConversationMessageData[] | null;
  /** Identity token: replay prompts captured at reset/rebase time. */
  prompts: unknown;
  /** Terminal error text, applied during finalize only (never baked in). */
  terminalError: string | null;
}

export interface TranscriptDerivationTokens {
  seedMessages?: ConversationMessageData[];
  prompts?: unknown;
}

function foldFlushPendingTurn(state: TranscriptDerivationState): boolean {
  if (!state.pendingTurn) {
    return false;
  }

  const assistantMessage = createAssistantTurnMessage(state.pendingTurn);
  if (assistantMessage) {
    state.messages.push(assistantMessage);
  }
  state.pendingTurn = null;
  return Boolean(assistantMessage);
}

function foldAppendErrorMessage(
  state: TranscriptDerivationState,
  id: string,
  text?: string | null,
  occurredAt?: number,
) {
  const trimmedText = text?.trim();
  if (!trimmedText || state.emittedErrorTexts.has(trimmedText)) {
    return;
  }
  state.emittedErrorTexts.add(trimmedText);
  foldFlushPendingTurn(state);
  state.messages.push(createAssistantTextMessage(id, trimmedText, occurredAt));
}

function foldRemoveTrailingCompactingSummary(state: TranscriptDerivationState) {
  const last = state.messages[state.messages.length - 1];
  if (last?.msgType === 'summary' && last.summary === COMPACTING_SUMMARY_TOKEN) {
    state.messages.pop();
  }
}

function foldAppendCompactingSummary(
  state: TranscriptDerivationState,
  event: SessionEventRecord,
  occurredAt?: number,
) {
  const last = state.messages[state.messages.length - 1];
  if (last?.msgType === 'summary' && last.summary === COMPACTING_SUMMARY_TOKEN) {
    return;
  }
  state.messages.push(createSummaryMessage(
    `compact-status-${event.seq}`,
    COMPACTING_SUMMARY_TOKEN,
    occurredAt,
  ));
}

function foldAppendCompactBoundary(
  state: TranscriptDerivationState,
  event: SessionEventRecord,
  occurredAt?: number,
) {
  foldRemoveTrailingCompactingSummary(state);
  const last = state.messages[state.messages.length - 1];
  if (last?.isCompactBoundary) {
    return;
  }
  state.messages.push(createCompactBoundaryMessage(`compact-boundary-${event.seq}`, occurredAt));
}

function foldAppendTranscriptGapSummary(
  state: TranscriptDerivationState,
  previousSeq: number,
  event: SessionEventRecord,
  occurredAt?: number,
) {
  foldFlushPendingTurn(state);
  // The missing range may contain a terminal and another operation's start.
  state.activeOperationId = undefined;
  state.liveProgress = undefined;
  const last = state.messages[state.messages.length - 1];
  if (last?.msgType === 'summary' && last.summary === TRANSCRIPT_GAP_SUMMARY_TOKEN) {
    return;
  }
  state.messages.push(createSummaryMessage(
    `transcript-gap-${previousSeq}-${event.delta_start_seq ?? event.seq}`,
    TRANSCRIPT_GAP_SUMMARY_TOKEN,
    occurredAt,
  ));
}

function foldConsumeMatchingPrompt(
  state: TranscriptDerivationState,
  event: SessionEventRecord,
  text: string,
  images: Array<unknown>,
  clientMessageId?: string | null,
) {
  const key = normalizePromptConfirmationText(text, images);
  const normalizedClientMessageId = clientMessageId?.trim() || undefined;
  if ((!key && !normalizedClientMessageId) || state.promptQueue.length === 0) {
    return;
  }
  const index = state.promptQueue.findIndex((prompt) =>
    (normalizedClientMessageId != null
      ? prompt.id === normalizedClientMessageId
      : normalizePromptConfirmationText(prompt.text, prompt.images ?? null) === key)
    && (prompt.afterEventSeq == null || event.seq > prompt.afterEventSeq),
  );
  if (index === -1) {
    return;
  }
  state.promptQueue = [
    ...state.promptQueue.slice(0, index),
    ...state.promptQueue.slice(index + 1),
  ];
}

function foldFlushAnchoredPromptsBeforeEvent(
  state: TranscriptDerivationState,
  event: SessionEventRecord,
) {
  if (state.promptQueue.length === 0) {
    return;
  }

  const remaining: LocalUserPrompt[] = [];
  for (const prompt of state.promptQueue) {
    if (
      !prompt.deferUntilPersisted
      && prompt.afterEventSeq != null
      && event.seq > prompt.afterEventSeq
    ) {
      foldFlushPendingTurn(state);
      state.messages.push(createUserMessage(prompt));
    } else {
      remaining.push(prompt);
    }
  }
  state.promptQueue = remaining;
}

function foldFlushFirstUnanchoredPrompt(state: TranscriptDerivationState) {
  const index = state.promptQueue.findIndex((prompt) =>
    !prompt.deferUntilPersisted && prompt.afterEventSeq == null,
  );
  if (index === -1) {
    return false;
  }
  foldFlushPendingTurn(state);
  state.messages.push(createUserMessage(state.promptQueue[index]!));
  state.promptQueue = [
    ...state.promptQueue.slice(0, index),
    ...state.promptQueue.slice(index + 1),
  ];
  return true;
}

function foldAttachToolResultToExistingMessages(
  state: TranscriptDerivationState,
  toolUseId: string,
  resultContent: string,
  success: boolean,
  occurredAt?: number,
) {
  const next = state.messages;
  for (let index = next.length - 1; index >= 0; index -= 1) {
    const message = next[index];
    if (message.msgType !== 'assistant' && message.msgType !== 'ai') {
      continue;
    }
    if (!Array.isArray(message.content)) {
      continue;
    }
    const blocks = [...message.content];
    if (!attachToolResultToBlocks(blocks, toolUseId, resultContent, success, occurredAt)) {
      continue;
    }
    next[index] = {
      ...message,
      content: blocks,
      timestamp: occurredAt ?? message.timestamp,
    };
    return true;
  }
  return false;
}

function foldApplyTokenUsageToLatestAssistant(
  state: TranscriptDerivationState,
  payload: Extract<SessionEventRecord['payload'], { type: 'token_usage' }>,
) {
  const pendingTurn = state.pendingTurn;
  if (pendingTurn && (!payload.operation_id || pendingTurn.turnOperationId === payload.operation_id)) {
    pendingTurn.inputTokens = payload.input_tokens;
    pendingTurn.outputTokens = payload.output_tokens;
    pendingTurn.cacheReadTokens = payload.cache_read_tokens;
    pendingTurn.cacheCreationTokens = payload.cache_creation_tokens;
    return;
  }

  const next = state.messages;
  for (let index = next.length - 1; index >= 0; index -= 1) {
    const message = next[index];
    if (message.msgType !== 'assistant' && message.msgType !== 'ai') {
      continue;
    }
    if (payload.operation_id && message.turnOperationId !== payload.operation_id) continue;
    next[index] = {
      ...message,
      inputTokens: payload.input_tokens,
      outputTokens: payload.output_tokens,
      cacheReadTokens: payload.cache_read_tokens,
      cacheCreationTokens: payload.cache_creation_tokens,
    };
    return;
  }
}

function foldEnsurePendingTurn(
  state: TranscriptDerivationState,
  event: SessionEventRecord,
  occurredAt?: number,
): PendingAssistantTurn {
  if (!state.pendingTurn) {
    state.pendingTurn = {
      id: `assistant-turn-${event.delta_start_seq ?? event.seq}`,
      timestamp: occurredAt,
      contentBlocks: [],
      turnOperationId: state.activeOperationId,
    };
    return state.pendingTurn;
  }

  if (occurredAt != null) {
    state.pendingTurn.timestamp = occurredAt;
  }
  return state.pendingTurn;
}

function foldTranscriptEvents(
  state: TranscriptDerivationState,
  events: SessionEventRecord[],
  suppressGapBeforeSeqs?: ReadonlySet<number>,
): TranscriptDerivationState {
  let previousEventSeq = state.consumedSeq;
  for (let index = 0; index < events.length; index++) {
    const event = events[index]!;
    const occurredAt = parseOccurredAt(event.delta_started_at ?? event.occurred_at);
    if (
      previousEventSeq != null
      && (event.delta_start_seq ?? event.seq) > previousEventSeq + 1
      && !suppressGapBeforeSeqs?.has(event.seq)
    ) {
      foldAppendTranscriptGapSummary(state, previousEventSeq, event, occurredAt);
    }
    previousEventSeq = event.seq;

    foldFlushAnchoredPromptsBeforeEvent(state, event);

    switch (event.payload.type) {
      case 'user_prompt': {
        const images = event.payload.images?.filter(Boolean) ?? [];
        const text = event.payload.text?.trim()
          || (event.payload.image_count > 0 && images.length === 0
            ? `Images attached: ${event.payload.image_count}`
            : '');
        if (!text && images.length === 0) {
          break;
        }
        foldFlushPendingTurn(state);
        const normalizedClientMessageId = event.payload.client_message_id?.trim() || undefined;
        state.messages.push(createUserMessage({
          id: `user-prompt-${event.seq}`,
          text,
          images,
          annotations: event.payload.annotations ?? undefined,
          timestamp: occurredAt,
          fromHermes: Boolean(normalizedClientMessageId?.startsWith('hermes:')),
          remoteOrigin: event.payload.origin ?? undefined,
          clientMessageId: normalizedClientMessageId,
        }));
        foldConsumeMatchingPrompt(
          state,
          event,
          text,
          images,
          event.payload.client_message_id,
        );
        break;
      }
      case 'system_message':
      case 'assistant_chunk': {
        // A streamed answer may contain hundreds of thousands of tiny deltas.
        // Fold contiguous nonempty runs once. An optimistic prompt can belong
        // between any two deltas, so keep the ordinary per-event path there.
        const kind = event.payload.type;
        if (event.payload.type === 'system_message') {
          const notice = createCcemSystemNoticeMessage(event.seq, event.payload.message, occurredAt, event.runtime_id);
          if (notice) {
            foldFlushPendingTurn(state);
            state.messages.push(notice);
            break;
          }
        }
        let text = event.payload.type === 'system_message' ? event.payload.message : event.payload.text;
        let lastAt = event.delta_started_at ? parseOccurredAt(event.occurred_at) : occurredAt;
        if (text && !state.promptQueue.length) {
          let end = index;
          while (end + 1 < events.length) {
            const next = events[end + 1]!;
            if ((next.delta_start_seq ?? next.seq) !== events[end]!.seq + 1 || next.payload.type !== kind) break;
            const chunk = next.payload.type === 'system_message' ? next.payload.message : next.payload.text;
            if (!chunk || (kind === 'system_message' && isCcemSystemNotice(chunk))) break;
            text += chunk;
            end++;
          }
          // Invalid legacy timestamps must not erase the last valid timestamp.
          for (let i = end; i > index; i--) {
            const parsed = parseOccurredAt(events[i]!.occurred_at);
            if (parsed != null) {
              lastAt = parsed;
              break;
            }
          }
          index = end;
          previousEventSeq = events[end]!.seq;
        }
        const turn = foldEnsurePendingTurn(state, event, lastAt);
        if (kind === 'system_message') {
          appendThinkingBlock(turn.contentBlocks, text, occurredAt, lastAt);
        } else {
          appendTextBlock(turn.contentBlocks, text);
        }
        break;
      }
      case 'tool_use_started': {
        if (event.payload.needs_response) {
          state.hiddenInteractiveToolUseIds.add(event.payload.tool_use_id);
          break;
        }
        foldEnsurePendingTurn(state, event, occurredAt).contentBlocks.push({
          type: 'tool_use',
          id: event.payload.tool_use_id,
          name: event.payload.raw_name,
          input: event.payload.input_summary
            ? { summary: event.payload.input_summary }
            : {},
          ...(occurredAt != null ? { _startedAt: occurredAt } : {}),
        });
        break;
      }
      case 'background_tasks_changed': {
        event.payload.tasks.forEach((task) => {
          if (task.tool_use_id) state.backgroundToolUseIds.add(task.tool_use_id);
        });
        break;
      }
      case 'background_task_updated': {
        if (event.payload.task.tool_use_id) {
          state.backgroundToolUseIds.add(event.payload.task.tool_use_id);
        }
        break;
      }
      case 'tool_use_completed': {
        if (state.hiddenInteractiveToolUseIds.has(event.payload.tool_use_id)) {
          state.hiddenInteractiveToolUseIds.delete(event.payload.tool_use_id);
          break;
        }
        const resultContent = event.payload.result_content?.trim()
          ? event.payload.result_content
          : event.payload.result_summary;
        let attachedToPendingTurn = false;
        const currentPendingTurn = state.pendingTurn;
        if (currentPendingTurn) {
          attachedToPendingTurn = attachToolResultToBlocks(
            currentPendingTurn.contentBlocks,
            event.payload.tool_use_id,
            resultContent,
            event.payload.success,
            occurredAt,
          );
        }
        if (
          attachedToPendingTurn
          || foldAttachToolResultToExistingMessages(
            state,
            event.payload.tool_use_id,
            resultContent,
            event.payload.success,
            occurredAt,
          )
        ) {
          break;
        }
        if (state.backgroundToolUseIds.has(event.payload.tool_use_id)) {
          break;
        }
        if (!event.payload.success) {
          const fallbackName = event.payload.raw_name?.trim() || 'Tool';
          foldAppendErrorMessage(
            state,
            `tool-result-error-${event.seq}`,
            event.payload.result_summary || `${fallbackName} failed.`,
            occurredAt,
          );
          break;
        }
        const resultBlock = {
          type: 'tool_result',
          tool_use_id: event.payload.tool_use_id,
          content: resultContent,
          is_error: !event.payload.success,
        };
        const last = state.messages[state.messages.length - 1];
        if (
          last
          && (last.msgType === 'user' || last.msgType === 'human')
          && Array.isArray(last.content)
          && last.content.every((block) => block.type === 'tool_result')
        ) {
          state.messages[state.messages.length - 1] = {
            ...last,
            content: [...last.content, resultBlock],
            timestamp: occurredAt ?? last.timestamp,
          };
        } else {
          state.messages.push(
            createToolResultMessage(
              `tool-result-${event.seq}`,
              event.payload.tool_use_id,
              resultContent,
              event.payload.success,
              occurredAt,
            ),
          );
        }
        break;
      }
      case 'input_operation': {
        if (event.payload.stage === 'started') {
          if (state.activeOperationId !== event.payload.operation_id) foldFlushPendingTurn(state);
          state.activeOperationId = event.payload.operation_id;
        } else if (state.activeOperationId === event.payload.operation_id) {
          state.activeOperationId = undefined;
        }
        if (state.liveProgress && state.liveProgress.operationId !== state.activeOperationId) {
          state.liveProgress = undefined;
        }
        break;
      }
      case 'turn_progress': {
        const { operation_id, output_tokens, generation_ms, ttft_ms } = event.payload;
        if (operation_id !== state.activeOperationId
          || !Number.isSafeInteger(output_tokens) || output_tokens < 0) break;
        state.liveProgress = {
          operationId: operation_id, outputTokens: output_tokens,
          ...(Number.isSafeInteger(generation_ms) && generation_ms! > 0 ? { generationMs: generation_ms } : {}),
          ...(Number.isSafeInteger(ttft_ms) && ttft_ms! >= 0 ? { ttftMs: ttft_ms } : {}),
        };
        break;
      }
      case 'turn_metrics': {
        const { operation_id, output_tokens, elapsed_ms, generation_ms, ttft_ms } = event.payload;
        if (!Number.isSafeInteger(output_tokens) || output_tokens < 0
          || !Number.isSafeInteger(elapsed_ms) || elapsed_ms <= 0) break;
        const turnMetrics = {
          outputTokens: output_tokens, elapsedMs: elapsed_ms,
          ...(Number.isSafeInteger(generation_ms) && generation_ms! > 0 ? { generationMs: generation_ms } : {}),
          ...(Number.isSafeInteger(ttft_ms) && ttft_ms! >= 0 ? { ttftMs: ttft_ms } : {}),
        };
        if (state.pendingTurn?.turnOperationId === operation_id) {
          state.pendingTurn.turnMetrics ??= turnMetrics;
        } else {
          // A late Result belongs to its execution, never to the latest reply.
          for (let index = state.messages.length - 1; index >= 0; index -= 1) {
            if (state.messages[index]!.turnOperationId !== operation_id) continue;
            if (!state.messages[index]!.turnMetrics) {
              state.messages[index] = { ...state.messages[index]!, turnMetrics };
            }
            break;
          }
        }
        break;
      }
      case 'token_usage': {
        foldApplyTokenUsageToLatestAssistant(state, event.payload);
        break;
      }
      case 'stderr_line': {
        foldAppendErrorMessage(state, `runtime-error-${event.seq}`, event.payload.line, occurredAt);
        break;
      }
      case 'lifecycle': {
        if (event.payload.stage === 'error' || event.payload.stage === 'steer_failed') {
          foldAppendErrorMessage(
            state,
            `runtime-error-${event.seq}`,
            event.payload.detail,
            occurredAt,
          );
          break;
        }
        if (event.payload.stage === 'compacting') {
          foldFlushPendingTurn(state);
          foldAppendCompactingSummary(state, event, occurredAt);
          break;
        }
        if (event.payload.stage === 'compact_completed') {
          foldFlushPendingTurn(state);
          foldAppendCompactBoundary(state, event, occurredAt);
          break;
        }
        if (event.payload.stage === 'compact_failed') {
          foldFlushPendingTurn(state);
          foldRemoveTrailingCompactingSummary(state);
          const compactFailureDetail = event.payload.detail?.trim();
          state.messages.push(createSummaryMessage(
            `compact-failed-${event.seq}`,
            compactFailureDetail && compactFailureDetail !== 'Claude failed to compact the context.'
              ? compactFailureDetail
              : COMPACT_FAILED_SUMMARY_TOKEN,
            occurredAt,
          ));
          break;
        }
        if (
          event.payload.stage === 'turn_started'
          || event.payload.stage === 'turn_completed'
          || event.payload.stage === 'turn_interrupted'
        ) {
          const providerMessageUuid = event.payload.assistant_message_uuid?.trim();
          if (providerMessageUuid && state.pendingTurn) {
            state.pendingTurn.providerMessageUuid = providerMessageUuid;
          }
          const flushedTurn = foldFlushPendingTurn(state);
          if (
            !flushedTurn
            && (
              event.payload.stage === 'turn_completed'
              || event.payload.stage === 'turn_interrupted'
            )
          ) {
            const detail = event.payload.detail?.trim();
            if (detail) {
              foldAppendErrorMessage(state, `turn-detail-${event.seq}`, detail, occurredAt);
            }
          }
        }
        if (
          (event.payload.stage === 'turn_completed' || event.payload.stage === 'turn_interrupted')
          && state.promptQueue.length > 0
        ) {
          foldFlushFirstUnanchoredPrompt(state);
        }
        break;
      }
      case 'session_completed': {
        foldFlushPendingTurn(state);
        if (!event.payload.reason.includes('Stopped from desktop workspace')) {
          foldAppendErrorMessage(
            state,
            `runtime-completed-${event.seq}`,
            event.payload.reason,
            occurredAt,
          );
        }
        break;
      }
      default:
        break;
    }
  }

  state.consumedSeq = previousEventSeq;
  state.consumedCount += events.length;
  return state;
}

/**
 * Full-pass derivation over `events` (current pre-plan-022 behavior minus the
 * display finalization). Used on mount, runtime switch, and whenever the event
 * list changes in a way that is not a pure suffix extension of what the state
 * already consumed.
 */
export function deriveTranscriptReset(
  baseMessages: ConversationMessageData[],
  remainingPrompts: LocalUserPrompt[],
  events: SessionEventRecord[],
  terminalError?: string | null,
  options?: {
    tokens?: TranscriptDerivationTokens;
    /** Seqs where a seq jump is a known prune seam, not a real event gap. */
    suppressGapBeforeSeqs?: ReadonlySet<number>;
  },
): TranscriptDerivationState {
  const head = trimSeedMessagesBeforeFirstUserPrompt(baseMessages, events);
  const runtimeId = events.length
    ? events[events.length - 1]!.runtime_id
    : null;
  const state: TranscriptDerivationState = {
    runtimeId,
    messages: [...head],
    headLength: head.length,
    pendingTurn: null,
    hiddenInteractiveToolUseIds: new Set(),
    backgroundToolUseIds: new Set(),
    emittedErrorTexts: new Set(),
    promptQueue: [...remainingPrompts],
    consumedSeq: null,
    consumedCount: 0,
    seedMessages: options?.tokens?.seedMessages ?? null,
    prompts: options?.tokens?.prompts ?? null,
    terminalError: terminalError ?? null,
  };
  return foldTranscriptEvents(state, events, options?.suppressGapBeforeSeqs);
}

/**
 * Fold only newly appended events into an existing derivation state.
 * `appendedEvents` must be a validated suffix (see selectTranscriptAppendEvents).
 */
export function deriveTranscriptAppend(
  state: TranscriptDerivationState,
  appendedEvents: SessionEventRecord[],
  suppressGapBeforeSeqs?: ReadonlySet<number>,
): TranscriptDerivationState {
  if (!appendedEvents.length) {
    return state;
  }
  return foldTranscriptEvents({
    ...state,
    messages: [...state.messages],
    pendingTurn: state.pendingTurn
      ? { ...state.pendingTurn, contentBlocks: [...state.pendingTurn.contentBlocks] }
      : null,
    hiddenInteractiveToolUseIds: new Set(state.hiddenInteractiveToolUseIds),
    backgroundToolUseIds: new Set(state.backgroundToolUseIds),
    emittedErrorTexts: new Set(state.emittedErrorTexts),
    promptQueue: [...state.promptQueue],
  }, appendedEvents, suppressGapBeforeSeqs);
}

/**
 * Seed/prompt inputs can change in the same render as the event list (for
 * example when a persisted user_prompt confirms an optimistic prompt). Rebase
 * the head first, then consume a new suffix or reset after replay backfill so
 * that the token-reference change never skips those events.
 */
export function rebaseTranscriptHead(
  state: TranscriptDerivationState,
  baseMessages: ConversationMessageData[],
  events: SessionEventRecord[],
  remainingPrompts: LocalUserPrompt[],
  tokens?: TranscriptDerivationTokens,
  suppressGapBeforeSeqs?: ReadonlySet<number>,
): TranscriptDerivationState {
  const head = trimSeedMessagesBeforeFirstUserPrompt(baseMessages, events);
  const rebased = {
    ...state,
    messages: [...head, ...state.messages.slice(state.headLength)],
    headLength: head.length,
    promptQueue: [...remainingPrompts],
    seedMessages: tokens?.seedMessages ?? state.seedMessages,
    prompts: tokens?.prompts ?? state.prompts,
  };
  const selection = selectTranscriptAppendEvents(events, rebased);
  if (selection.mode === 'append') {
    return deriveTranscriptAppend(rebased, selection.appended, suppressGapBeforeSeqs);
  }
  if (selection.mode === 'reset') {
    return deriveTranscriptReset(
      baseMessages,
      remainingPrompts,
      events,
      state.terminalError,
      { tokens, suppressGapBeforeSeqs },
    );
  }
  return rebased;
}

/**
 * Pure display view of a derivation state: flushes the open pending turn,
 * appends the terminal error (once), then any queued local prompts. Never
 * mutates the state, so calling it twice or after further appends is safe.
 */
export function finalizeTranscriptMessages(
  state: TranscriptDerivationState,
): ConversationMessageData[] {
  const final = [...state.messages];
  if (state.pendingTurn) {
    const assistantMessage = createAssistantTurnMessage(state.pendingTurn);
    if (assistantMessage) {
      final.push(assistantMessage);
    }
  }
  const terminalErrorText = state.terminalError?.trim();
  if (terminalErrorText && !state.emittedErrorTexts.has(terminalErrorText)) {
    final.push(createAssistantTextMessage('runtime-error-terminal', terminalErrorText));
  }
  for (const prompt of state.promptQueue) {
    final.push(createUserMessage(prompt));
  }
  return final;
}

export type TranscriptAppendSelection =
  | { mode: 'idle' }
  | { mode: 'append'; appended: SessionEventRecord[] }
  | { mode: 'reset' };

/**
 * Generic append-vs-reset detection shared by every event fold (transcript,
 * usage, review). Decides how `events` relates to a fold that consumed
 * `consumedSeq` over `consumedCount` events of `runtimeId`:
 * - `append`: events is the consumed prefix (possibly pruned from the head, as
 *   long as no NEW pre-consumed events appeared) plus a strictly-ascending
 *   same-runtime suffix.
 * - `reset`: consumed marker missing (replacement), old events inserted
 *   (replay merge/backfill refilled the pruned head), or the suffix is not a
 *   valid ascending same-runtime run.
 * - `idle`: nothing new to fold.
 */
export function selectEventAppendRange(
  events: SessionEventRecord[],
  consumedSeq: number | null,
  consumedCount: number,
  runtimeId: string | null,
): TranscriptAppendSelection {
  if (consumedSeq == null) {
    if (!events.length) {
      return { mode: 'idle' };
    }
    if (runtimeId != null && events[0]!.runtime_id !== runtimeId) {
      return { mode: 'reset' };
    }
    return validateAppendRun(events, 0, consumedSeq, runtimeId)
      ? { mode: 'append', appended: events }
      : { mode: 'reset' };
  }

  // Binary search for the consumed marker (events are seq-ascending).
  let low = 0;
  let high = events.length - 1;
  let markerIndex = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const seq = events[mid]!.seq;
    if (seq === consumedSeq) {
      markerIndex = mid;
      low = mid + 1;
    } else if (seq < consumedSeq) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  if (markerIndex < 0) {
    return { mode: 'reset' };
  }
  // More pre-consumed events than we folded => the pruned head was refilled
  // (initial replay merge / backfill). Fold the complete list from scratch.
  if (markerIndex + 1 > consumedCount) {
    return { mode: 'reset' };
  }
  const appended = events.slice(markerIndex + 1);
  if (!appended.length) {
    return { mode: 'idle' };
  }
  if (!validateAppendRun(events, markerIndex + 1, consumedSeq, runtimeId)) {
    return { mode: 'reset' };
  }
  return { mode: 'append', appended };
}

/** Transcript-flavored wrapper over selectEventAppendRange. */
export function selectTranscriptAppendEvents(
  events: SessionEventRecord[],
  state: TranscriptDerivationState,
): TranscriptAppendSelection {
  return selectEventAppendRange(events, state.consumedSeq, state.consumedCount, state.runtimeId);
}

function validateAppendRun(
  events: SessionEventRecord[],
  startIndex: number,
  consumedSeq: number | null,
  runtimeId: string | null,
): boolean {
  const expectedRuntimeId = runtimeId ?? events[startIndex]?.runtime_id ?? null;
  if (expectedRuntimeId == null) {
    return false;
  }
  let expectedSeq = consumedSeq;
  for (let index = startIndex; index < events.length; index += 1) {
    const event = events[index]!;
    if (event.runtime_id !== expectedRuntimeId) {
      return false;
    }
    if (expectedSeq != null && event.seq <= expectedSeq) {
      return false;
    }
    expectedSeq = event.seq;
  }
  return true;
}

/**
 * One-shot transcript derivation over a full event list. Kept for callers that
 * do not keep derivation state (history page seeding); the live view uses the
 * incremental API above. Output is identical to finalize(reset(events)).
 */
export function buildMessagesFromEvents(
  baseMessages: ConversationMessageData[],
  remainingPrompts: LocalUserPrompt[],
  events: SessionEventRecord[],
  terminalError?: string | null,
): ConversationMessageData[] {
  return finalizeTranscriptMessages(
    deriveTranscriptReset(baseMessages, remainingPrompts, events, terminalError),
  );
}

/**
 * Raw event tail bounding (plan 022, step 3).
 *
 * The live `events` array keeps the newest RAW_TAIL_LIMIT events plus an anchor
 * set of semantically load-bearing older events, so the array's resident memory
 * stays bounded for the view's lifetime. Anchors cover every consumer that
 * re-scans the array: prompt confirmation and seed trimming (user_prompt),
 * file checkpoints (checkpoint_created / files_rewound / file_rewind_failed),
 * todo snapshots (newest snapshot carrier below the tail), terminal completion,
 * and attention state (unresolved permission / terminal prompts — resolved
 * pairs are dropped together so the attention fold never sees a stale raise —
 * plus tool_use_started events whose AskUserQuestion / plan_exit prompt is
 * still pending in the attention fold, so the fold can rebuild it after
 * pruning; resolved ones, including failures that clear the prompt and
 * user_prompt / session_completed resets, stay prunable).
 */
export const RAW_TAIL_LIMIT = 5000;

export interface RawEventTailPruneResult {
  events: SessionEventRecord[];
  /**
   * Seqs of the first retained event after each pruned run. A seq jump onto
   * one of these is a prune seam, not a real event gap; derivation resets pass
   * them as `suppressGapBeforeSeqs` so no spurious transcript-gap chip appears.
   */
  seams: number[];
  prunedCount: number;
}

function isTodoSnapshotCarrier(event: SessionEventRecord): boolean {
  const payload = event.payload;
  if (payload.type !== 'tool_use_started' && payload.type !== 'tool_use_completed') {
    return false;
  }
  const snapshot = payload.todo_snapshot as { version?: unknown } | undefined;
  return Boolean(snapshot) && typeof snapshot === 'object' && snapshot.version === 1;
}

/**
 * Prune `events` to the newest `tailLimit` events plus retained anchors.
 * Assumes a single runtime and seq-ascending order (both hold for the live
 * view's arrays); mixed runtimes disable pruning as a safety net.
 */
export function pruneRawEventTail(
  events: SessionEventRecord[],
  tailLimit = RAW_TAIL_LIMIT,
): RawEventTailPruneResult {
  const limit = Math.max(0, Math.floor(tailLimit));
  if (events.length <= limit || limit === 0) {
    return { events, seams: [], prunedCount: 0 };
  }

  const runtimeId = events[0]!.runtime_id;
  const dropEnd = events.length - limit;

  const respondedRequestIds = new Set<string>();
  const terminalResolvedSeqs: number[] = [];
  // Unresolved interactive prompts (AskUserQuestion / plan_exit) must survive
  // pruning: the attention fold rebuilds them from the retained start events,
  // so a start that is STILL pending in the full-array fold is an anchor.
  // Resolution semantics come from extractAttentionState itself (completed,
  // failed non-plan exits, user responses and session_completed all clear),
  // which keeps the prune decision and the rebuild in one place.
  const pendingPromptToolUseIds = new Set(
    extractAttentionState(events).prompts.map((prompt) => prompt.toolUseId),
  );
  let newestSnapshotIndex = -1;
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!;
    if (event.runtime_id !== runtimeId) {
      return { events, seams: [], prunedCount: 0 };
    }
    const payload = event.payload;
    if (payload.type === 'permission_responded') {
      respondedRequestIds.add(payload.request_id);
    } else if (payload.type === 'terminal_prompt_resolved') {
      terminalResolvedSeqs.push(event.seq);
    }
    if (index < dropEnd && isTodoSnapshotCarrier(event)) {
      newestSnapshotIndex = index;
    }
  }

  const retained: SessionEventRecord[] = [];
  const seams: number[] = [];
  let skippedSinceKeep = false;
  let previousKeptSeq: number | null = null;

  const keepAnchor = (event: SessionEventRecord, index: number): boolean => {
    const payload = event.payload;
    switch (payload.type) {
      case 'user_prompt':
      case 'files_rewound':
      case 'file_rewind_failed':
      case 'session_completed':
        return true;
      case 'checkpoint_created':
        return payload.provider === 'claude' && payload.source === 'claude-file-checkpoint';
      case 'permission_required':
        return !respondedRequestIds.has(payload.request_id);
      case 'terminal_prompt_required':
        return !terminalResolvedSeqs.some((resolvedSeq) => resolvedSeq > event.seq);
      case 'tool_use_started':
        // The newest todo snapshot carrier is also a tool_use_started event.
        if (index === newestSnapshotIndex) {
          return true;
        }
        return Boolean(payload.needs_response && payload.prompt)
          && pendingPromptToolUseIds.has(payload.tool_use_id);
      default:
        return index === newestSnapshotIndex;
    }
  };

  for (let index = 0; index < dropEnd; index += 1) {
    const event = events[index]!;
    if (!keepAnchor(event, index)) {
      skippedSinceKeep = true;
      continue;
    }
    if (skippedSinceKeep) {
      seams.push(event.seq);
      skippedSinceKeep = false;
    }
    previousKeptSeq = event.seq;
    retained.push(event);
  }

  // Seam at the tail boundary when events were dropped between the last
  // retained anchor (or array head) and the tail window.
  if (skippedSinceKeep) {
    const tailHead = events[dropEnd]!;
    if (tailHead.seq !== (previousKeptSeq ?? tailHead.seq - 1) + 1) {
      seams.push(tailHead.seq);
    }
  }

  const pruned = events.length - retained.length - limit;
  const nextEvents = copyEventReplayReplacement(
    events,
    [...retained, ...events.slice(dropEnd)],
  );
  return {
    events: markEventPrefixPruned(nextEvents),
    seams,
    prunedCount: pruned,
  };
}
