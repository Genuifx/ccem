import type { ConversationMessageData } from '@/features/conversations/types';
import type { SessionEventRecord } from '@/lib/tauri-ipc';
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

// Use short, recent examples from this conversation only. Worker receipts,
// remote messages and pasted documents aren't samples of local writing style.
function priorUserPhrases(messages: ConversationMessageData[], before: number) {
  const phrases: string[] = [];
  for (let i = before - 1; i >= 0 && phrases.length < 5 && i >= before - 60; i--) {
    const message = messages[i]!;
    if (!isUserMessage(message) || message.fromHermes || message.remoteOrigin) continue;
    const text = workspaceMessageText(message);
    if (!text || text.length > 200 || text.includes('```') || /^\[(?:CCEM )?回执\]/.test(text)) continue;
    phrases.push(text);
  }
  return phrases.reverse();
}

// A long request often opens with the goal and ends with a constraint or correction.
function clipRequest(value: string) {
  if (value.length <= USER_MAX_CHARS) return value;
  const head = Math.floor(USER_MAX_CHARS / 3);
  return value.slice(0, head) + '…' + value.slice(-(USER_MAX_CHARS - head - 1));
}

function clipTail(value: string, max: number) {
  return value.length > max ? `…${value.slice(value.length - max)}` : value;
}

/** Only a real, successful user turn may trigger a model call. A worker receipt
 * also wakes its Lead with a user_prompt, but is not a new user request. */
export function completedUserTurn(events: SessionEventRecord[]): number | null {
  let completion: number | null = null;
  for (let i = events.length - 1; i >= 0; i--) {
    const { payload, seq } = events[i]!;
    if (payload.type === 'user_prompt') {
      return payload.client_message_id?.startsWith('report-back:') ? null : completion;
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
  const request = workspaceMessageText(messages[lastUserIndex]!);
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
    `用户请求：\n${clipRequest(request) || '（无文字）'}`,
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
