import type { ConversationMessageData } from '@/features/conversations/types';
import type { SessionEventRecord } from '@/lib/tauri-ipc';
import { extractTaggedUserRequest, splitAttachmentSummaryLines } from './transcriptIdentity';
import type { WorkspaceTodos } from './workspaceTodos';

export interface NextStepSuggestion {
  title: string;
  prompt: string;
}

export interface WorkspaceSuggestions {
  composerPrompt: string | null;
  suggestions: NextStepSuggestion[];
}

export interface WorkspaceNextSteps extends WorkspaceSuggestions {
  /** Last assistant message of the finished turn; suggestions are stale once it changes. */
  anchorKey: string;
}

const PHRASE_MAX_CHARS = 200;
const USER_MAX_CHARS = 2_000;
const REPLY_MAX_CHARS = 4_000;

function isUserMessage(message: ConversationMessageData) {
  return message.msgType === 'user' || message.msgType === 'human';
}

export function workspaceMessageText(message: ConversationMessageData): string {
  const { content } = message;
  if (typeof content === 'string') return content.trim();
  const blocks = Array.isArray(content) ? content : content ? [content] : [];
  return blocks
    .map((block) => (block?.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .join('\n')
    .trim();
}

function isReply(message: ConversationMessageData) {
  return message.msgType === 'assistant'
    && !/^(runtime-error|turn-detail|tool-result-error|runtime-completed)-/.test(message.uuid ?? '');
}

// Prefer the user's notes to the quoted selections and generated skill instructions.
function userWording(message: ConversationMessageData) {
  const raw = workspaceMessageText(message);
  if (/^\[(?:CCEM )?回执\]/.test(raw)) return '';
  const wrapped = /^<(?:workspace_annotations|selected_skills|user_request)>/.test(raw);
  const request = wrapped ? extractTaggedUserRequest(raw) ?? '' : raw;
  const notes = message.annotations?.map(({ note }) => note.trim()) ?? [];
  return [...notes, splitAttachmentSummaryLines(request).text.trim()].filter(Boolean).join('\n');
}

// The beginning often sets the goal, while a correction can come at the end.
function clipBothEnds(value: string, budget: number) {
  if (value.length <= budget) return value;
  const head = Math.floor(budget / 3);
  const start = value.slice(0, head).replace(/[\uD800-\uDBFF]$/, '');
  const end = value.slice(-(budget - head - 1)).replace(/^[\uDC00-\uDFFF]/, '');
  return start + '…' + end;
}

// Extract verbatim phrases locally. When a message mixes prose and pasted
// reference material, prefer explicit asks, preferences and corrections.
function userProse(text: string) {
  const lines: string[] = [];
  let fence = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const marker = /^(?:`{3,}|~{3,})/.exec(line)?.[0];
    if (marker) {
      if (!fence && line.endsWith(marker) && line.length >= marker.length * 2) continue;
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = '';
      continue;
    }
    if (fence || !line || /^(?:>|#{1,6}\s|\||https?:\/\/|Images attached: \d+$)/i.test(line)) continue;
    if (/^(?:[\w+/=-]{100,}|at \S+ \(.*\)|\[?(?:INFO|DEBUG|ERROR|WARN)\b.*)$/.test(line)) continue;
    if (/^(?:\d+\.|[-*])\s+\*\*/.test(line) && /https?:\/\//.test(line)) continue;
    lines.push(line);
  }
  return lines.join('\n');
}

function intentSentences(prose: string) {
  return prose.split(/\n|(?<=[。！？；])|(?<=[.!?])\s+/)
    .filter(part => /我|希望|想要|尽量|优先|改成|不要|先别|感觉|看起来|能不能|帮忙|[?？]|\b(?:I|we|please|instead|prefer|don't|should)\b/i.test(part))
    .join('\n');
}

function clipRequest(text: string) {
  if (text.length <= USER_MAX_CHARS) return text;
  const prose = userProse(text) || text;
  if (prose.length <= USER_MAX_CHARS) return prose;
  // Reserve space for instructions that would be lost between the goal and final edits.
  const edge = Math.floor(USER_MAX_CHARS * 0.4);
  const middle = intentSentences(prose.slice(edge, -edge));
  if (!middle) return clipBothEnds(prose, USER_MAX_CHARS);
  return [
    prose.slice(0, edge).replace(/[\uD800-\uDBFF]$/, ''),
    clipBothEnds(middle, USER_MAX_CHARS - edge * 2 - 2),
    prose.slice(-edge).replace(/^[\uDC00-\uDFFF]/, ''),
  ].join('…');
}

function priorUserPhrases(messages: ConversationMessageData[], before: number) {
  const phrases: string[] = [];
  for (let i = before - 1; i >= 0 && phrases.length < 5 && i >= before - 60; i--) {
    const message = messages[i]!;
    if (!isUserMessage(message) || message.fromHermes || message.remoteOrigin) continue;
    const prose = userProse(userWording(message));
    if (!prose) continue;
    const selected = prose.length > PHRASE_MAX_CHARS ? intentSentences(prose) : prose;
    phrases.push(clipBothEnds(selected || prose, PHRASE_MAX_CHARS));
  }
  return phrases.reverse();
}

function clipTail(value: string, max: number) {
  return value.length > max ? `…${value.slice(value.length - max)}` : value;
}

/** Only a real, successful user turn may trigger a model call. A worker receipt
 * or team message also wakes its Lead with a user_prompt, but is not a new user request. */
export function completedUserTurn(events: SessionEventRecord[]): number | null {
  let completion: number | null = null;
  for (let i = events.length - 1; i >= 0; i--) {
    const { payload, seq } = events[i]!;
    if (payload.type === 'user_prompt') {
      return /^(?:report-back|team-note|team-lead):/.test(payload.client_message_id ?? '') ? null : completion;
    }
    if (payload.type === 'session_completed'
      || (payload.type === 'input_operation' && ['failed', 'unknown'].includes(payload.stage))) return null;
    if (payload.type !== 'lifecycle') continue;
    if (['turn_interrupted', 'interrupted', 'error', 'command_abandoned'].includes(payload.stage)) return null;
    if (payload.stage === 'turn_completed') completion = seq;
    if (payload.stage === 'turn_started' && completion === null) return null;
  }
  return null;
}

export function nextStepsAnchorKey(messages: ConversationMessageData[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (isUserMessage(message)) return null;
    if (isReply(message) && workspaceMessageText(message)) {
      return message.uuid ?? `index-${index}-${message.timestamp ?? 'untimed'}`;
    }
  }
  return null;
}

/**
 * Context for the suggestion query: recent user wording, the current request, the assistant's
 * text after it, and open todos. Null when the turn produced no reply text.
 */
export function buildNextStepsContext(
  messages: ConversationMessageData[],
  todos: WorkspaceTodos | null | undefined,
): { anchorKey: string; context: string } | null {
  const anchorKey = nextStepsAnchorKey(messages);
  if (!anchorKey) return null;
  let lastUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (isUserMessage(messages[index]!)) {
      lastUserIndex = index;
      break;
    }
  }
  if (lastUserIndex < 0) return null;
  const request = clipRequest(userWording(messages[lastUserIndex]!));
  const phrases = priorUserPhrases(messages, lastUserIndex);
  const reply = messages
    .slice(lastUserIndex + 1)
    .filter(isReply)
    .map(workspaceMessageText)
    .filter(Boolean)
    .join('\n\n');
  if (!reply) return null;
  const sections = [
    ...(phrases.length ? [`本会话较早的用户原话（从旧到新）：\n${phrases.join('\n')}`] : []),
    `用户请求：\n${request || '（无文字）'}`,
    `助手本轮回复：\n${clipTail(reply, REPLY_MAX_CHARS)}`,
  ];
  if (todos && todos.items.length > 0) {
    const marks: Record<string, string> = { completed: 'x', in_progress: '~', failed: '!', pending: ' ' };
    const tasks = todos.items.map((item) => `- [${marks[item.status] ?? ' '}] ${item.text}`).join('\n');
    sections.push(`任务清单：\n${clipTail(tasks, 700)}`);
  }
  return { anchorKey, context: sections.join('\n\n') };
}

/** Stable id per suggestion, used as the lineage proposal id when started. */
export function nextStepSuggestionId(anchorKey: string, index: number) {
  return `next:${anchorKey}:${index}`;
}
