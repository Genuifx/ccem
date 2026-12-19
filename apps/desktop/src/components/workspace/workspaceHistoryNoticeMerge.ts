import type { ConversationMessageData } from '@/features/conversations/types';
import { isCcemSystemNotice } from './transcriptIdentity';

const LEGACY_NOTICE_UUID_RE = /^ccem-system-notice-(\d+)$/;
const SCOPED_NOTICE_UUID_RE = /^ccem-system-notice-(.+)-(\d+)$/;

function extractSystemNoticeText(message: ConversationMessageData): string | null {
  if (message.msgType !== 'system' || typeof message.content !== 'string') {
    return null;
  }
  return isCcemSystemNotice(message.content) ? message.content : null;
}

/**
 * Returns true ONLY when two projected notice messages originate from the same
 * underlying native event (`ccem-system-notice-{runtimeId}-{seq}`). Distinct
 * real events with different seqs — even with identical text 1 second apart —
 * MUST return false so both are preserved.
 */
function noticesShareEventIdentity(
  existing: ConversationMessageData,
  incoming: ConversationMessageData,
): boolean {
  const existingUuid = existing.uuid?.trim();
  const incomingUuid = incoming.uuid?.trim();
  if (!existingUuid || !incomingUuid) {
    return false;
  }
  if (existingUuid === incomingUuid) {
    return true;
  }
  // Compatibility bridge if one projection omitted runtimeId (`ccem-system-notice-{seq}`)
  // while the other carries `ccem-system-notice-{runtimeId}-{seq}` for the same seq.
  const existingLegacy = LEGACY_NOTICE_UUID_RE.exec(existingUuid);
  const incomingScoped = SCOPED_NOTICE_UUID_RE.exec(incomingUuid);
  if (existingLegacy && incomingScoped && existingLegacy[1] === incomingScoped[2]) {
    return existing.content === incoming.content;
  }
  const incomingLegacy = LEGACY_NOTICE_UUID_RE.exec(incomingUuid);
  const existingScoped = SCOPED_NOTICE_UUID_RE.exec(existingUuid);
  if (incomingLegacy && existingScoped && incomingLegacy[1] === existingScoped[2]) {
    return existing.content === incoming.content;
  }
  return false;
}

/**
 * Merges CCEM pause-auto-wake and undelivered-receipt `msgType: 'system'`
 * notices from a native runtime replay into provider JSONL history messages in
 * chronological order without duplicating entries already merged by the backend.
 */
export function mergeCcemSystemNotices(
  providerMessages: ConversationMessageData[],
  nativeMessages: ConversationMessageData[],
): ConversationMessageData[] {
  const notices = nativeMessages.filter((message) => extractSystemNoticeText(message) !== null);
  if (notices.length === 0) {
    return providerMessages;
  }

  let result: ConversationMessageData[] | null = null;
  for (const notice of notices) {
    const noticeTs = notice.timestamp ?? 0;
    const target = result ?? providerMessages;
    const duplicate = target.some((existing) => noticesShareEventIdentity(existing, notice));
    if (duplicate) {
      continue;
    }

    if (!result) {
      result = [...providerMessages];
    }
    const insertIdx = noticeTs > 0
      ? result.findIndex((existing) => (existing.timestamp ?? 0) > noticeTs)
      : -1;
    const at = insertIdx >= 0 ? insertIdx : result.length;
    const segmentIndex = at > 0
      ? result[at - 1]!.segmentIndex
      : result[0]?.segmentIndex ?? 0;
    result.splice(at, 0, {
      ...notice,
      segmentIndex,
    });
  }

  return result ?? providerMessages;
}
