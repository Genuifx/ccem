const GENERIC_IMAGE_PLACEHOLDER_RE = /\[Image #\d+\]/gi;
const IMAGE_SUMMARY_LINE_RE = /^Images attached:\s*\d+\s*$/i;
const ATTACHMENT_SUMMARY_LINE_RE = /^(Files attached|Text snippets attached):\s*(\d+)\s*$/i;
const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g;
const PROMPT_TIME_MATCH_WINDOW_MS = 10 * 60 * 1000;

export type AttachmentSummaryKind = 'files' | 'text-snippets';

export interface AttachmentSummaryLine {
  kind: AttachmentSummaryKind;
  count: number;
}

/**
 * Splits composer-generated attachment summary lines ("Files attached: N" /
 * "Text snippets attached: N") out of a user prompt so the transcript can
 * render them as chips instead of raw text. Image summary lines stay with the
 * text because the image strip fallback depends on them.
 */
export function splitAttachmentSummaryLines(text: string): {
  text: string;
  summaries: AttachmentSummaryLine[];
} {
  const summaries: AttachmentSummaryLine[] = [];
  const keptLines = text.split(/\r?\n/).filter((line) => {
    const match = ATTACHMENT_SUMMARY_LINE_RE.exec(line.trim());
    if (!match) {
      return true;
    }
    summaries.push({
      kind: match[1].toLowerCase() === 'files attached' ? 'files' : 'text-snippets',
      count: Number(match[2]),
    });
    return false;
  });

  return { text: keptLines.join('\n'), summaries };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function parsePromptTimestamp(value: string | number | null | undefined): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }

  if (typeof value !== 'string') {
    return undefined;
  }

  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function imagePlaceholdersFromBlocks(
  blocks?: Array<unknown> | null,
): string[] {
  if (!blocks?.length) {
    return [];
  }

  const placeholders: string[] = [];
  const seen = new Set<string>();
  for (const block of blocks) {
    const placeholder = block
      && typeof block === 'object'
      && 'placeholder' in block
      && typeof block.placeholder === 'string'
      ? block.placeholder.trim()
      : '';
    if (!placeholder || seen.has(placeholder)) {
      continue;
    }
    seen.add(placeholder);
    placeholders.push(placeholder);
  }
  return placeholders;
}

export function promptTextKey(text: string | null | undefined): string {
  return (text ?? '').trim();
}

export function extractTaggedUserRequest(text: string): string | null {
  const tagged = /<user_request>([\s\S]*?)(?:<\/user_request>|$)/i.exec(text);
  return tagged?.[1]?.trim() || null;
}

function removeImagesAttachedLines(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !IMAGE_SUMMARY_LINE_RE.test(line.trim()))
    .join('\n');
}

function removeImagePlaceholders(text: string, placeholders: string[]): string {
  let next = text;
  for (const placeholder of placeholders) {
    next = next.replace(new RegExp(escapeRegExp(placeholder), 'g'), '');
  }
  return next.replace(GENERIC_IMAGE_PLACEHOLDER_RE, '');
}

export function stripRenderedImageMarkers(
  text: string | null | undefined,
  imageBlocks?: Array<unknown> | null,
): string {
  const keyed = promptTextKey(text);
  if (!keyed) {
    return '';
  }

  const placeholders = imagePlaceholdersFromBlocks(imageBlocks);
  return removeImagePlaceholders(removeImagesAttachedLines(keyed), placeholders)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function normalizePromptIdentityText(
  text: string | null | undefined,
  imageBlocks?: Array<unknown> | null,
): string {
  const keyed = promptTextKey(text).normalize('NFC').replace(ZERO_WIDTH_RE, '');
  const requestText = (extractTaggedUserRequest(keyed) ?? keyed).normalize('NFC');
  return removeImagePlaceholders(removeImagesAttachedLines(requestText), imagePlaceholdersFromBlocks(imageBlocks))
    .replace(/\s+/g, '')
    .trim();
}

export function normalizePromptConfirmationText(
  text: string | null | undefined,
  imageBlocks?: Array<unknown> | null,
): string {
  const keyed = promptTextKey(text).normalize('NFC').replace(ZERO_WIDTH_RE, '');
  const requestText = (extractTaggedUserRequest(keyed) ?? keyed).normalize('NFC');
  return stripRenderedImageMarkers(requestText, imageBlocks).normalize('NFC').replace(ZERO_WIDTH_RE, '');
}

export function promptIdentityMatches(
  promptText: string | null | undefined,
  messageText: string | null | undefined,
  promptImages?: Array<unknown> | null,
  messageImages?: Array<unknown> | null,
): { matched: boolean; exact: boolean } {
  const prompt = normalizePromptIdentityText(promptText, promptImages);
  const message = normalizePromptIdentityText(messageText, messageImages);
  if (!prompt || !message) {
    return { matched: false, exact: false };
  }

  if (prompt === message) {
    return { matched: true, exact: true };
  }

  return {
    matched: prompt.length >= 16 && message.includes(prompt),
    exact: false,
  };
}

export function promptTimestampsAreCompatible(
  promptTimestamp: number | undefined,
  messageTimestamp: number | undefined,
): boolean {
  if (promptTimestamp == null || messageTimestamp == null) {
    return true;
  }

  return Math.abs(promptTimestamp - messageTimestamp) <= PROMPT_TIME_MATCH_WINDOW_MS;
}

const REPLAY_REPLACEMENT_GEN_SYMBOL = Symbol.for('ccem.workspace.eventReplayReplacementGen');
const EVENT_PREFIX_PRUNED_SYMBOL = Symbol.for('ccem.workspace.eventPrefixPruned');
const EVENT_PARTIAL_FALLBACK_SYMBOL = Symbol.for('ccem.workspace.eventPartialFallback');

/** Stamp an event array with a monotonic replay-replacement generation marker. */
export function tagEventReplayReplacement<T>(
  events: T[],
  generation?: number,
): T[] {
  let gen = generation;
  if (gen === undefined) {
    const scope = globalThis as { __ccemEventReplayGen?: number };
    gen = (scope.__ccemEventReplayGen ?? 0) + 1;
    scope.__ccemEventReplayGen = gen;
  }
  if (gen > 0) {
    Object.defineProperty(events, REPLAY_REPLACEMENT_GEN_SYMBOL, {
      value: gen,
      enumerable: false,
      configurable: true,
    });
  }
  return events;
}

/** Read the replay-replacement generation marker attached to an event array, or 0. */
export function readReplayReplacementGeneration<T>(events: T[]): number {
  return (events as unknown as Record<symbol, number | undefined>)[
    REPLAY_REPLACEMENT_GEN_SYMBOL
  ] ?? 0;
}

/** Mark an event array as having only dropped already-processed prefix entries via memory pruning. */
export function markEventPrefixPruned<T>(events: T[]): T[] {
  Object.defineProperty(events, EVENT_PREFIX_PRUNED_SYMBOL, {
    value: true,
    enumerable: false,
    configurable: true,
  });
  return events;
}

/** Return true when `events` came from head-pruning rather than a replay replacement. */
export function isEventPrefixPruned<T>(events: T[]): boolean {
  return Boolean(
    (events as unknown as Record<symbol, boolean | undefined>)[EVENT_PREFIX_PRUNED_SYMBOL],
  );
}

/** Return true when `events` came from a partial readable-tail fallback merge (non-authoritative DB). */
export function isEventPartialFallback<T>(events: T[]): boolean {
  return Boolean(
    (events as unknown as Record<symbol, boolean | undefined>)[EVENT_PARTIAL_FALLBACK_SYMBOL],
  );
}

/** Propagate replay generation and prefix-pruned markers onto a derived slice copy. */
export function copyEventReplayReplacement<T>(previous: T[], next: T[]): T[] {
  const previousGen = readReplayReplacementGeneration(previous);
  if (previousGen > 0) {
    tagEventReplayReplacement(next, previousGen);
  }
  if (isEventPrefixPruned(previous)) {
    markEventPrefixPruned(next);
  }
  return next;
}

export const CCEM_PAUSE_AUTO_WAKE_RE =
  /^已连续收到\s+(\d+)\s+条自动回执，期间没有用户消息，自动叫醒已暂停。发一条消息后恢复。最新回执来自\s+([A-Za-z0-9_-]+)。$/;
export const CCEM_RECEIPT_UNDELIVERED_RE = /^回执未送达：([\s\S]+)$/;

/** Recognizes CCEM system notices promoted out of assistant thinking blocks. */
export function isCcemSystemNotice(text: string | null | undefined): boolean {
  const trimmed = text?.trim();
  if (!trimmed) return false;
  return CCEM_PAUSE_AUTO_WAKE_RE.test(trimmed) || CCEM_RECEIPT_UNDELIVERED_RE.test(trimmed);
}

export function createCcemSystemNoticeMessage(
  seq: number,
  text: string | null | undefined,
  timestamp?: number,
  runtimeId?: string | null,
) {
  if (!isCcemSystemNotice(text)) {
    return null;
  }
  const normalizedRuntimeId = runtimeId?.trim();
  return {
    msgType: 'system',
    uuid: normalizedRuntimeId
      ? `ccem-system-notice-${normalizedRuntimeId}-${seq}`
      : `ccem-system-notice-${seq}`,
    content: text!,
    timestamp,
    segmentIndex: 0,
    isCompactBoundary: false,
  };
}

/**
 * Returns true for presentation-only CCEM system notices injected into history
 * or promoted out of native `system_message` events (pause-auto-wake and
 * undelivered-receipt notices). These notices must not consume persisted
 * provider `seedBoundaryMessageCount` slots during session recovery.
 */
export function isInjectedCcemSystemNoticeMessage(
  message: { msgType: string; content: unknown },
): boolean {
  return message.msgType === 'system'
    && typeof message.content === 'string'
    && isCcemSystemNotice(message.content);
}

/**
 * Counts only persisted provider messages (excluding injected CCEM system
 * notices) when recording `seedBoundaryMessageCount` for future replay.
 */
export function countProviderSeedBoundaryMessages<
  T extends { msgType: string; content: unknown },
>(messages: T[]): number {
  let count = 0;
  for (const message of messages) {
    if (!isInjectedCcemSystemNoticeMessage(message)) {
      count += 1;
    }
  }
  return count;
}

const SCOPED_CCEM_SYSTEM_NOTICE_UUID_RE = /^ccem-system-notice-(.+)-(\d+)$/;

const SYNTHETIC_TRANSCRIPT_UUID_PREFIXES = [
  'assistant-turn-',
  'runtime-error-',
  'runtime-completed-',
  'turn-detail-',
  'compact-failed-',
  'compact-boundary-',
  'compacting-',
  'transcript-gap-',
  'ccem-system-notice-',
  'user-prompt-',
  'local-prompt-',
  'tool-result-',
];

/**
 * Returns true only when `uuid` looks like a real provider message UUID that
 * can safely anchor a Claude session fork (excluding synthetic native-transcript
 * IDs like `assistant-turn-*` and `runtime-error-*`).
 */
export function isForkableProviderMessageUuid(uuid: string | null | undefined): uuid is string {
  const trimmed = uuid?.trim();
  if (!trimmed) {
    return false;
  }
  return !SYNTHETIC_TRANSCRIPT_UUID_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

export function extractCcemSystemNoticeRuntimeId(uuid: string | null | undefined): string | null {
  if (!uuid) {
    return null;
  }
  const match = SCOPED_CCEM_SYSTEM_NOTICE_UUID_RE.exec(uuid.trim());
  return match ? match[1]! : null;
}

/**
 * Slices `seedMessages` to the prefix containing `boundaryCount` non-injected
 * provider messages while preserving:
 * - any injected CCEM system notices before/between those provider messages, and
 * - any contiguous trailing injected CCEM system notices immediately following
 *   the `boundaryCount`-th provider message that belong to an OLDER runtime
 *   (i.e. `noticeRuntimeId !== activeRuntimeId`).
 *
 * Notices emitted by `activeRuntimeId` itself are excluded because that runtime's
 * live/native replay already emits them.
 */
export function sliceSeedMessagesToProviderBoundary<
  T extends { msgType: string; uuid?: string | null; content: unknown },
>(
  messages: T[],
  boundaryCount: number,
  activeRuntimeId?: string | null,
): T[] {
  const limit = Math.max(0, Math.floor(boundaryCount));
  if (limit === 0 || messages.length === 0) {
    return [];
  }

  const normalizedActiveRuntimeId = activeRuntimeId?.trim() || null;
  const kept: T[] = [];
  let providerSeen = 0;

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    if (isInjectedCcemSystemNoticeMessage(message)) {
      const noticeRuntimeId = extractCcemSystemNoticeRuntimeId(message.uuid);
      // Legacy snapshots without an owner cannot attribute notices past
      // the boundary. Keep their old prefix semantics.
      if (providerSeen >= limit && (!normalizedActiveRuntimeId || !noticeRuntimeId)) break;
      if (normalizedActiveRuntimeId && noticeRuntimeId === normalizedActiveRuntimeId) {
        continue;
      }
      kept.push(message);
      continue;
    }

    if (providerSeen >= limit) {
      break;
    }

    kept.push(message);
    providerSeen += 1;
  }

  return kept;
}
