import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { mergeToolResults } from '@/features/conversations/messageState';
import type {
  ConversationMessageData,
} from '@/features/conversations/types';
import { cn } from '@/lib/utils';
import { TurnSpeedBadge } from './TurnSpeedBadge';
import { WorkspacePendingResponse } from './WorkspacePendingResponse';
import { shouldShowWorkspaceTodoList, WorkspaceTodoList } from './WorkspaceTodoList';
import type { WorkspaceTodos } from './workspaceTodos';
import { WorkspaceNextStepsCard, type NextStepActions } from './WorkspaceNextStepsCard';
import type { WorkspaceNextSteps } from './workspaceNextSteps';
import { useTeamsContext } from '@/components/team/TeamsContext';
import { teamSessionKeys } from '@/components/team/teamModel';
import { splitTeams, withTeams, type TeamMark } from '@/components/team/teamPlacement';
import type { TurnLiveProgress } from './workspaceEventTranscript';
import { ccemMotion, clearMotionProps, gsap, shouldReduceMotion, useGSAP } from '@/lib/gsapMotion';
import {
  processMessageBlocks,
  formatMessageTime,
  WorkspaceMessageBubble,
  WorkspaceToolDigest,
  type MessageSegment,
  type ToolDigestEntry,
} from './WorkspaceMessageBubble';
import {
  TOP_WINDOWING_MIN_RENDERED_ITEMS,
  computeNextTopWindowCount,
  computeTopSpacerHeight,
  createTranscriptItemHeightCache,
  isWindowingViewportMeasurable,
  medianMeasuredItemHeight,
  shouldMeasureTranscriptItem,
  transcriptItemIntersectsViewport,
  type TranscriptItemHeightCache,
} from './workspaceTranscriptTopWindowing';

const TOP_SPACER_DATASET = 'workspaceTranscriptTopSpacer';

export type WorkspaceTranscriptItem =
  | {
    type: 'turn-metrics';
    key: string;
    role: 'assistant';
    metrics: NonNullable<ConversationMessageData['turnMetrics']>;
    timestamp?: number;
  }
  | {
    type: 'message';
    key: string;
    role: 'user' | 'assistant';
    message: ConversationMessageData;
    turnMetrics?: ConversationMessageData['turnMetrics'];
  }
  | {
    type: 'tool-digest';
    key: string;
    role: 'assistant';
    entries: ToolDigestEntry[];
  }
  | {
    type: 'team';
    key: string;
    role: 'assistant';
    teamId: string;
  }
  | {
    type: 'pending-response';
    key: string;
    role: 'assistant';
  };

export function getWorkspaceMessageRole(
  message: ConversationMessageData,
): 'user' | 'assistant' {
  return message.msgType === 'user' || message.msgType === 'human'
    ? 'user'
    : 'assistant';
}

export function getWorkspaceTranscriptSpacing(
  prevRole: WorkspaceTranscriptItem['role'] | null,
  role: WorkspaceTranscriptItem['role'],
  kind: WorkspaceTranscriptItem['type'],
): string {
  if (prevRole == null) {
    return 'mt-0';
  }

  // Tighter spacing within the same role — conversational flow
  if (prevRole === role) {
    return kind === 'tool-digest' ? 'mt-2' : 'mt-3';
  }

  // Generous breathing room between different roles — turn boundaries
  // Tool digests get slightly tighter spacing than full messages
  return kind === 'tool-digest' ? 'mt-5' : 'mt-6';
}

const processedMessageSegmentsCache = new WeakMap<
  ConversationMessageData,
  {
    messageKey: string;
    content: ConversationMessageData['content'];
    isCompactBoundary: ConversationMessageData['isCompactBoundary'];
    planContent: ConversationMessageData['planContent'];
    msgType: ConversationMessageData['msgType'];
    segments: MessageSegment[];
  }
>();

const fallbackMessageKeys = new WeakMap<ConversationMessageData, string>();
let nextFallbackMessageKey = 0;

/**
 * Outer flow height of one transcript item: element height plus its vertical
 * margins. The spacer replaces the item's full flow box, and the `mt-*`
 * spacing classes live outside offsetHeight, so margins must be counted.
 * Returns 0-equivalent (just the margin) for unmeasurable rows.
 */
function measureTranscriptItemOuterHeight(
  element: HTMLElement,
  key: string,
  cache: TranscriptItemHeightCache,
  options?: { refreshMargin?: boolean },
): number {
  let margin = cache.margins.get(key);
  if (margin == null || options?.refreshMargin) {
    const style = window.getComputedStyle(element);
    margin = Math.max(0, Number.parseFloat(style.marginTop) || 0)
      + Math.max(0, Number.parseFloat(style.marginBottom) || 0);
    cache.margins.set(key, margin);
  }
  // offsetHeight is the flow-box height. getBoundingClientRect includes GSAP
  // transforms, so measuring during an entrance animation can cache a scaled
  // (and therefore stale) value that ResizeObserver will not correct because
  // transforms do not change layout size.
  return element.offsetHeight + margin;
}

function getStableMessageKey(message: ConversationMessageData): string {
  if (message.uuid) {
    return `message-${message.uuid}`;
  }

  const cached = fallbackMessageKeys.get(message);
  if (cached) {
    return cached;
  }

  nextFallbackMessageKey += 1;
  const key = `message-${message.segmentIndex}-${message.timestamp ?? 'untimed'}-${nextFallbackMessageKey}`;
  fallbackMessageKeys.set(message, key);
  return key;
}

function getProcessedMessageSegments(
  message: ConversationMessageData,
  messageKey: string,
): MessageSegment[] {
  const cached = processedMessageSegmentsCache.get(message);
  if (
    cached
    && cached.messageKey === messageKey
    && cached.content === message.content
    && cached.isCompactBoundary === message.isCompactBoundary
    && cached.planContent === message.planContent
    && cached.msgType === message.msgType
  ) {
    return cached.segments;
  }

  const segments = processMessageBlocks(message, messageKey);
  processedMessageSegmentsCache.set(message, {
    messageKey,
    content: message.content,
    isCompactBoundary: message.isCompactBoundary,
    planContent: message.planContent,
    msgType: message.msgType,
    segments,
  });
  return segments;
}

export function buildWorkspaceTranscriptItems(
  messages: ConversationMessageData[],
): WorkspaceTranscriptItem[] {
  const items: WorkspaceTranscriptItem[] = [];
  const pendingSegments: Array<MessageSegment & { key: string }> = [];
  const seenItemKeys = new Map<string, number>();

  const uniqueItemKey = (baseKey: string) => {
    const seenCount = seenItemKeys.get(baseKey) ?? 0;
    seenItemKeys.set(baseKey, seenCount + 1);
    return seenCount === 0 ? baseKey : `${baseKey}-${seenCount}`;
  };

  const pushToolDigest = (entries: ToolDigestEntry[], segmentKey: string) => {
    if (entries.length > 0) {
      items.push({
        type: 'tool-digest',
        role: 'assistant',
        key: uniqueItemKey(`${segmentKey}-digest`),
        entries,
      });
    }
  };

  const pushMessage = (message: ConversationMessageData, segmentKey: string) => {
    items.push({
      type: 'message',
      role: 'assistant',
      key: uniqueItemKey(`${segmentKey}-message`),
      message,
    });
  };

  const flushSegments = () => {
    // Merge consecutive tool-group segments across messages
    const merged: Array<MessageSegment & { key: string }> = [];
    for (const seg of pendingSegments) {
      if (
        seg.type === 'tool-group'
        && merged.length > 0
        && merged[merged.length - 1].type === 'tool-group'
      ) {
        const prev = merged[merged.length - 1];
        prev.entries.push(...seg.entries);
      } else {
        merged.push({
          key: seg.key,
          type: seg.type,
          message: seg.message,
          entries: [...seg.entries],
        });
      }
    }

    for (const seg of merged) {
      if (seg.type === 'text' && seg.message) {
        pushMessage(seg.message, seg.key);
      } else {
        pushToolDigest(seg.entries, seg.key);
      }
    }

    pendingSegments.length = 0;
  };

  messages.forEach((message) => {
    const role = getWorkspaceMessageRole(message);
    const messageKey = getStableMessageKey(message);

    if (role === 'user') {
      flushSegments();
      items.push({
        type: 'message',
        role,
        key: uniqueItemKey(`${messageKey}-message`),
        message,
      });
      return;
    }

    const segments = getProcessedMessageSegments(message, messageKey);
    pendingSegments.push(...segments.map((segment, segmentIndex) => ({
      ...segment,
      key: `${messageKey}-segment-${segmentIndex}`,
    })));
    if (message.turnMetrics) {
      // Only the final segment owns the metric, even for text/tool/text turns.
      flushSegments();
      const last = segments.length > 0 ? items[items.length - 1] : undefined;
      const content = last?.type === 'message' ? last.message.content : undefined;
      const hasText = typeof content === 'string' ? Boolean(content.trim())
        : (Array.isArray(content) ? content : [content]).some((block) => block?.type === 'text' && block.text?.trim());
      if (last?.type === 'message' && last.role === 'assistant' && hasText
        && !last.message.planContent && !last.message.isCompactBoundary && last.message.msgType !== 'summary' && last.message.msgType !== 'system') {
        last.turnMetrics = message.turnMetrics;
      } else {
        // Tool-only / non-text endings have no message action bar.
        items.push({ type: 'turn-metrics', role: 'assistant',
          key: uniqueItemKey(`${messageKey}-metrics`), metrics: message.turnMetrics,
          timestamp: message.timestamp });
      }
    }
  });

  flushSegments();

  return items;
}

interface WorkspaceTranscriptListProps {
  messages: ConversationMessageData[];
  /**
   * Drives layout-effect visibility checks when the parent hides or reveals an
   * idle pane whose `messages` prop identity did not change.
   */
  isVisible?: boolean;
  isAwaitingResponse?: boolean;
  /** Live counter of the running turn, shown beside the pending indicator. */
  liveProgress?: TurnLiveProgress;
  /**
   * Opt-in top-windowing (plan 022): items far above the viewport render as an
   * estimated-height spacer. Only the live session view enables it; history
   * and review-detail lists keep the full render.
   */
  enableTopWindowing?: boolean;
  /** Large snapshots may start at the tail only when the reader is following it. */
  followTail?: boolean;
  /** Scroll container (ScrollArea viewport) — required for top-windowing. */
  viewportRef?: RefObject<HTMLElement | null>;
  /**
   * Fork-session-from-turn action for model-output bubbles. Must be a stable
   * callback: bubbles are memoized on message identity only.
   */
  onForkTurn?: (message: ConversationMessageData) => void;
  /** User message ids that carry a Claude file checkpoint. */
  rewindableMessageIds?: ReadonlySet<string>;
  /**
   * Rewind-files-to-before-this-message action for user bubbles listed in
   * `rewindableMessageIds`. Must be a stable callback.
   */
  onRewindFiles?: (message: ConversationMessageData) => void;
  /** Session todo list, rendered at the very tail (below the pending row). */
  todos?: WorkspaceTodos | null;
  /** Post-turn suggestions, rendered below the todo list once the turn is idle. */
  nextSteps?: WorkspaceNextSteps | null;
  nextStepActions?: NextStepActions;
  /** The session this is, so the teams it leads show in it. */
  sessionKey?: string;
}

export const WorkspaceTranscriptList = memo(function WorkspaceTranscriptList({
  messages,
  isVisible = true,
  isAwaitingResponse = false,
  liveProgress,
  enableTopWindowing = false,
  followTail = false,
  viewportRef,
  onForkTurn,
  rewindableMessageIds,
  onRewindFiles,
  todos,
  nextSteps,
  nextStepActions,
  sessionKey,
}: WorkspaceTranscriptListProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const previousMotionKeysRef = useRef<string[]>([]);
  const hasHydratedMotionRef = useRef(false);
  /** Per-item-key measured heights; stable estimates immune to one giant row. */
  const heightCacheRef = useRef<TranscriptItemHeightCache>(createTranscriptItemHeightCache());
  /** Pending reading anchor to re-apply after the window/spacer shifts. */
  const windowAnchorRef = useRef<{
    key: string;
    viewportTopOffset: number;
    fromWindowCount: number;
  } | null>(null);
  const topWindowCountRef = useRef(0);
  const windowEndRef = useRef<number | null>(null);
  const [windowEnd, setWindowEnd] = useState<number | null>(null);
  const wasViewportMeasurableRef = useRef(false);
  const lastVisibleScrollTopRef = useRef(0);
  const itemResizeObserverRef = useRef<ResizeObserver | null>(null);
  const observedItemElementsRef = useRef<Map<string, HTMLElement>>(new Map());
  const lastMeasuredCommitRef = useRef<{
    displayItems: WorkspaceTranscriptItem[];
    topWindowCount: number;
    end: number;
    width: number | null;
  } | null>(null);
  const [measuredWindowCount, setTopWindowCount] = useState(0);
  const committedItemCountRef = useRef(0);
  const mergedMessages = useMemo(() => mergeToolResults(messages), [messages]);
  const teamsContext = useTeamsContext();
  const ownTeams = sessionKey
    ? teamsContext?.teams.filter((team) => teamSessionKeys(team.lead).includes(sessionKey))
    : undefined;
  const { tail: tailTeams, placed: placedTeams } = splitTeams(ownTeams ?? []);
  // Teams change every few seconds; where they stand does not.
  const teamMarks = JSON.stringify(placedTeams.map(({ id, createdAt }): TeamMark => ({ id, createdAt })));
  const transcriptItems = useMemo(
    () => withTeams(buildWorkspaceTranscriptItems(mergedMessages), JSON.parse(teamMarks) as TeamMark[]),
    [mergedMessages, teamMarks],
  );
  const activeDigestKey = useMemo(() => {
    if (!isAwaitingResponse) {
      return null;
    }

    let lastUserIndex = -1;
    for (let index = transcriptItems.length - 1; index >= 0; index -= 1) {
      const item = transcriptItems[index];
      if (item.type === 'message' && item.role === 'user') {
        lastUserIndex = index;
        break;
      }
    }

    if (lastUserIndex === -1) {
      return null;
    }

    let activeKey: string | null = null;
    for (let index = lastUserIndex + 1; index < transcriptItems.length; index += 1) {
      const item = transcriptItems[index];
      if (item.type === 'tool-digest') {
        activeKey = item.key;
      }
    }

    return activeKey;
  }, [isAwaitingResponse, transcriptItems]);
  const displayItems = useMemo(() => {
    if (!isAwaitingResponse) {
      return transcriptItems;
    }

    // Stays at the tail for the whole run (not only before the first reply),
    // carrying the live token counter while output streams.
    return [
      ...transcriptItems,
      {
        type: 'pending-response',
        key: 'workspace-pending-response',
        role: 'assistant',
      } as const,
    ];
  }, [isAwaitingResponse, transcriptItems]);
  const displayItemKeys = useMemo(
    () => displayItems.map((item) => item.key),
    [displayItems],
  );
  // A full replay can prepend thousands of expensive markdown/tool rows in
  // one commit. Start with a generous tail before measuring anything, then let
  // the normal scroll window choose its measured buffer. Never skip a detached
  // reader's anchor, including when switching back to a hidden session.
  const initialTailSize = 48;
  const largePrepend = displayItems.length - committedItemCountRef.current > initialTailSize;
  const startAtTail = enableTopWindowing && followTail && isVisible && largePrepend;
  const topWindowCount = startAtTail
    ? displayItems.length - initialTailSize
    : Math.min(measuredWindowCount, Math.max(0, displayItems.length - TOP_WINDOWING_MIN_RENDERED_ITEMS));

  const end = windowEnd == null || largePrepend
    ? displayItems.length
    : Math.min(displayItems.length, Math.max(windowEnd, topWindowCount + TOP_WINDOWING_MIN_RENDERED_ITEMS));

  useLayoutEffect(() => {
    committedItemCountRef.current = displayItems.length;
    if (largePrepend && windowEndRef.current != null) {
      windowEndRef.current = null;
      setWindowEnd(null);
    }
    if (topWindowCount !== measuredWindowCount) {
      topWindowCountRef.current = topWindowCount;
      setTopWindowCount(topWindowCount);
    }
  }, [displayItems.length, largePrepend, measuredWindowCount, topWindowCount]);

  // The entrance effect only needs to know when NEW items appear at the tail
  // (streaming appends, segment growth, pending-response toggle); a
  // {length, lastKey} signal is O(1) where the joined key string was O(N).
  const displayItemTailSignal = useMemo(
    () => `${displayItems.length}:${displayItems[displayItems.length - 1]?.key ?? ''}`,
    [displayItems],
  );

  // Release completed tweens on updates too, so windowed-away rows can be
  // collected while this session view stays mounted.
  useGSAP(() => {
    const list = listRef.current;
    const currentKeys = displayItems.map((item) => item.key);
    if (!list) {
      previousMotionKeysRef.current = currentKeys;
      hasHydratedMotionRef.current = true;
      return;
    }

    const previousKeys = previousMotionKeysRef.current;
    // A replay can arrive after the empty shell was committed. Its rows
    // are already history, even though the empty list is a valid prefix.
    const isTailAppend = previousKeys.length > 0 && previousKeys.length < currentKeys.length
      && previousKeys.every((key, index) => currentKeys[index] === key);
    // Historical recovery prepends older messages. Animating every recovered
    // row both misrepresents it as new and can enqueue hundreds of GSAP
    // targets. Only animate a verified tail append, with a small hard cap.
    const newKeys = isTailAppend
      ? currentKeys.slice(previousKeys.length).slice(-12)
      : [];
    previousMotionKeysRef.current = currentKeys;

    if (!hasHydratedMotionRef.current) {
      hasHydratedMotionRef.current = true;
      return;
    }

    if (newKeys.length === 0 || document.hidden || list.hidden) {
      return;
    }

    const newKeySet = new Set(newKeys);
    const targets = gsap.utils.toArray<HTMLElement>('[data-transcript-item-key]', list)
      .filter((element) => {
        const key = element.dataset.transcriptItemKey;
        return key ? newKeySet.has(key) : false;
      });

    if (targets.length === 0) {
      return;
    }

    if (shouldReduceMotion()) {
      clearMotionProps(targets);
      return;
    }

    gsap.fromTo(
      targets,
      { opacity: 0.88, y: 4 },
      {
        opacity: 1,
        y: 0,
        duration: ccemMotion.duration.quick,
        ease: ccemMotion.ease.standard,
        stagger: { amount: 0.05 },
        clearProps: 'opacity,visibility,transform',
      },
    );
  }, { dependencies: [displayItemTailSignal], scope: listRef, revertOnUpdate: true });

  // --- Transcript windowing (opt-in) --------------------------------------
  // Far-away items on either side collapse into measured spacers.
  // Heights are cached per item key (stable across sessions switches); the
  // spacer sums cached heights and falls back to the MEDIAN measured height
  // for rows never measured — one dynamically expanded digest only affects
  // its own key and can no longer re-estimate every other row.
  // All spacer height changes land strictly ABOVE the viewport (the buffer
  // guarantees it), which matters because this scroll container disables
  // browser scroll anchoring (overflow-anchor: none).

  /** Remember the first visible item so a window change can hold it in place. */
  const captureFirstVisibleAnchor = useCallback((fromWindowCount: number) => {
    const container = viewportRef?.current;
    const list = listRef.current;
    windowAnchorRef.current = null;
    if (!container || !list) {
      return;
    }
    const containerRect = container.getBoundingClientRect();
    const children = list.querySelectorAll<HTMLElement>('[data-transcript-item-key]');
    for (const child of Array.from(children)) {
      const rect = child.getBoundingClientRect();
      if (transcriptItemIntersectsViewport(
        rect.top,
        rect.bottom,
        containerRect.top,
        containerRect.bottom,
      )) {
        windowAnchorRef.current = {
          key: child.dataset.transcriptItemKey ?? '',
          viewportTopOffset: rect.top - containerRect.top,
          fromWindowCount,
        };
        return;
      }
    }
  }, [viewportRef]);

  /** Width change invalidates every cached height: re-anchor, drop, un-window. */
  const resetHeightCacheForWidth = useCallback((width: number) => {
    captureFirstVisibleAnchor(topWindowCountRef.current);
    const fresh = createTranscriptItemHeightCache();
    fresh.width = width;
    heightCacheRef.current = fresh;
    if (windowEndRef.current != null) {
      windowEndRef.current = null;
      setWindowEnd(null);
    }
    if (topWindowCountRef.current !== 0) {
      topWindowCountRef.current = 0;
      setTopWindowCount(0);
    }
  }, [captureFirstVisibleAnchor]);

  /**
   * Keep the ResizeObserver pointed at exactly the rendered items. A dep-less
   * layout effect only sees heights that change alongside a parent commit;
   * a tool digest expanding its own internal state re-renders nothing here,
   * so the observer is what keeps that item's cached height honest (and the
   * spacer accurate once the row is windowed away later).
   */
  const syncItemResizeObserver = useCallback((
    children: Array<{ key: string; element: HTMLElement }>,
  ) => {
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observed = observedItemElementsRef.current;
    const nextByKey = new Map<string, HTMLElement>();
    for (const child of children) {
      nextByKey.set(child.key, child.element);
    }
    if (!itemResizeObserverRef.current) {
      itemResizeObserverRef.current = new ResizeObserver((entries) => {
        const cache = heightCacheRef.current;
        for (const entry of entries) {
          const target = entry.target;
          if (!(target instanceof HTMLElement)) {
            continue;
          }
          const key = target.dataset.transcriptItemKey;
          if (!key) {
            continue;
          }
          const outerHeight = measureTranscriptItemOuterHeight(target, key, cache);
          const margin = cache.margins.get(key) ?? 0;
          if (outerHeight > margin) {
            cache.heights.set(key, outerHeight);
          }
        }
      });
    }
    const observer = itemResizeObserverRef.current;
    for (const [key, prevElement] of observed) {
      if (nextByKey.get(key) !== prevElement) {
        observer.unobserve(prevElement);
        observed.delete(key);
      }
    }
    for (const { key, element } of children) {
      if (observed.get(key) === element) {
        continue;
      }
      observer.observe(element);
      observed.set(key, element);
    }
  }, []);

  useEffect(() => () => {
    itemResizeObserverRef.current?.disconnect();
    itemResizeObserverRef.current = null;
    observedItemElementsRef.current.clear();
    lastMeasuredCommitRef.current = null;
  }, []);

  const recomputeTopWindow = useCallback(() => {
    const container = viewportRef?.current;
    const list = listRef.current;
    if (!container || !list || displayItems.length === 0) {
      return;
    }
    if (!isWindowingViewportMeasurable(container)) {
      return;
    }
    if (heightCacheRef.current.width !== container.clientWidth) {
      // Width moved since the last measurement: heights are stale. Reset and
      // un-window now (the resize path may run before any re-render commits).
      resetHeightCacheForWidth(container.clientWidth);
      return;
    }
    const containerRect = container.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    // Content-space top of the list (spacer included; the spacer is the list's
    // first child, so the list element's top is a stable anchor).
    const listTopInContent = container.scrollTop + (listRect.top - containerRect.top);
    const cache = heightCacheRef.current;
    // A new median on every scroll would move thousands of unseen rows at once.
    if (cache.heights.size > 0) cache.estimatedHeight ??= medianMeasuredItemHeight(cache.heights);
    const next = computeNextTopWindowCount({
      scrollTop: container.scrollTop,
      listTopInContent,
      viewportHeight: container.clientHeight,
      itemKeys: displayItemKeys,
      heightCache: heightCacheRef.current,
    });
    // Count from the opposite edge with the same cumulative-height model.
    // A jump to the start should not mount the rest of a long conversation.
    const hiddenBelow = computeNextTopWindowCount({
      scrollTop: listRect.bottom - containerRect.bottom,
      listTopInContent: 0,
      viewportHeight: container.clientHeight,
      itemKeys: displayItemKeys,
      heightCache: cache,
      minRenderedItems: next + TOP_WINDOWING_MIN_RENDERED_ITEMS,
      fromEnd: true,
    });
    const nextEnd = hiddenBelow > 0 ? displayItemKeys.length - hiddenBelow : null;
    const previous = topWindowCountRef.current;
    if (next === previous && nextEnd === windowEndRef.current) {
      return;
    }
    // Capture the reading anchor BEFORE the state update; the layout effect
    // below re-applies it from the real post-render rect, so compensation is
    // exact even when cached heights already match the spacer change.
    if (next !== previous) captureFirstVisibleAnchor(previous);
    windowEndRef.current = nextEnd;
    setWindowEnd(nextEnd);
    topWindowCountRef.current = next;
    setTopWindowCount(next);
  }, [captureFirstVisibleAnchor, displayItemKeys, resetHeightCacheForWidth, viewportRef]);

  useEffect(() => {
    if (!enableTopWindowing) {
      return;
    }
    const container = viewportRef?.current;
    if (!container) {
      return;
    }
    let frame: number | null = null;
    const onScroll = () => {
      // A hidden (display:none) container reports scrollTop 0 — never save
      // that, it would clobber the reading position restored on switch-back.
      if (!isWindowingViewportMeasurable(container)) {
        return;
      }
      lastVisibleScrollTopRef.current = container.scrollTop;
      if (frame != null) {
        return;
      }
      frame = requestAnimationFrame(() => {
        frame = null;
        recomputeTopWindow();
      });
    };
    onScroll();
    container.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      container.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame != null) {
        cancelAnimationFrame(frame);
      }
    };
  }, [enableTopWindowing, recomputeTopWindow, viewportRef]);

  // Visibility + width + per-item height maintenance. Runs on every commit:
  // hidden (display:none) sessions report zero geometry, so while hidden
  // nothing is measured (zero heights must never pollute the cache) and on
  // the hidden->visible transition the saved scroll position is restored and
  // the window re-derived — a stale spacer must not blank the switched-back
  // view. A container width change invalidates every cached height: re-anchor,
  // drop the cache and un-window so rows re-measure at the new width.
  // Heights are OUTER heights (offsetHeight + vertical margins): the spacer
  // replaces each item's full flow box and the `mt-*` spacing classes live
  // outside offsetHeight (offsetHeight itself ignores GSAP transforms).
  // A dep-less effect cannot see heights that change without a parent
  // re-render (a tool digest expanding its own internal state), so rendered
  // items are also observed with a ResizeObserver while visible; the observer
  // only refreshes the cache — a rendered item's height never moves the
  // spacer, so no re-render or compensation is needed for those changes.
  useLayoutEffect(() => {
    if (!enableTopWindowing) {
      return;
    }
    const container = viewportRef?.current;
    const list = listRef.current;
    if (!container || !list) {
      return;
    }
    if (!isWindowingViewportMeasurable(container)) {
      wasViewportMeasurableRef.current = false;
      lastMeasuredCommitRef.current = null;
      if (itemResizeObserverRef.current) {
        itemResizeObserverRef.current.disconnect();
        observedItemElementsRef.current.clear();
      }
      return;
    }

    if (!wasViewportMeasurableRef.current) {
      wasViewportMeasurableRef.current = true;
      lastMeasuredCommitRef.current = null;
      const savedScrollTop = lastVisibleScrollTopRef.current;
      if (savedScrollTop > 0 && container.scrollTop === 0) {
        container.scrollTop = savedScrollTop;
      }
      // On first mount the parent pins to the bottom after this effect.
      // Recomputing from scrollTop=0 here would immediately mount every row.
      if (heightCacheRef.current.width != null) {
        recomputeTopWindow();
      }
    }

    const width = container.clientWidth;
    if (heightCacheRef.current.width == null) {
      // First measurement at this width: adopt it and measure below in the
      // same commit (nothing to invalidate — the cache is still empty).
      const fresh = createTranscriptItemHeightCache();
      fresh.width = width;
      heightCacheRef.current = fresh;
    } else if (heightCacheRef.current.width !== width) {
      // Real width change: re-anchor, drop the cache, un-window. Children are
      // already laid out at the new width, so keep measuring this commit; the
      // un-window re-render then re-measures the full list before paint.
      resetHeightCacheForWidth(width);
    }

    const lastMeasured = lastMeasuredCommitRef.current;
    if (
      lastMeasured
      && lastMeasured.displayItems === displayItems
      && lastMeasured.end === end
      && lastMeasured.topWindowCount === topWindowCount
      && lastMeasured.width === width
      && (displayItems.length === 0 || itemResizeObserverRef.current !== null)
    ) {
      lastVisibleScrollTopRef.current = container.scrollTop;
      return;
    }

    const cache = heightCacheRef.current;
    const measuredChildren: Array<{ key: string; element: HTMLElement }> = [];
    for (const child of Array.from(list.children)) {
      if (!(child instanceof HTMLElement)) {
        continue;
      }
      if (child.dataset[TOP_SPACER_DATASET] !== undefined) {
        continue;
      }
      const key = child.dataset.transcriptItemKey;
      if (!key) {
        continue;
      }
      // Incremental maintenance (streaming used to force a layout read for
      // EVERY rendered row on EVERY commit): a row is measured only when it
      // is new or its spacing class changed; the item ResizeObserver keeps
      // mounted rows' heights fresh between commits.
      if (shouldMeasureTranscriptItem(cache, key, child.className)) {
        const outerHeight = measureTranscriptItemOuterHeight(child, key, cache, { refreshMargin: true });
        if (outerHeight > (cache.margins.get(key) ?? 0)) {
          cache.heights.set(key, outerHeight);
        }
        cache.signatures.set(key, child.className);
      }
      measuredChildren.push({ key, element: child });
    }

    syncItemResizeObserver(measuredChildren);
    lastMeasuredCommitRef.current = { displayItems, topWindowCount, end, width };

    lastVisibleScrollTopRef.current = container.scrollTop;
  });

  // Anchor compensation: after a window/spacer change lands in the DOM, shift
  // scrollTop by the FIRST VISIBLE ITEM's real rect delta (not by the spacer
  // delta — when cached heights already match the spacer the content did not
  // move, and adding the spacer delta would over-scroll).
  useLayoutEffect(() => {
    const anchor = windowAnchorRef.current;
    if (!anchor || topWindowCount === anchor.fromWindowCount) {
      return;
    }
    windowAnchorRef.current = null;
    const container = viewportRef?.current;
    const list = listRef.current;
    if (!container || !list || !anchor.key) {
      return;
    }
    const children = list.querySelectorAll<HTMLElement>('[data-transcript-item-key]');
    for (const child of Array.from(children)) {
      if (child.dataset.transcriptItemKey !== anchor.key) {
        continue;
      }
      const delta = child.getBoundingClientRect().top - container.getBoundingClientRect().top
        - anchor.viewportTopOffset;
      if (Math.abs(delta) >= 1) {
        container.scrollTop += delta;
        lastVisibleScrollTopRef.current = container.scrollTop;
      }
      break;
    }
  });

  const windowedItems = enableTopWindowing
    ? displayItems.slice(topWindowCount, end)
    : displayItems;
  const bottomSpacerHeight = enableTopWindowing && end < displayItems.length
    ? computeTopSpacerHeight(displayItemKeys.slice(end), heightCacheRef.current)
    : 0;
  const topSpacerHeight = enableTopWindowing && topWindowCount > 0
    ? computeTopSpacerHeight(
      displayItemKeys.slice(0, topWindowCount),
      heightCacheRef.current,
    )
    : 0;
  const windowStartIndex = enableTopWindowing ? topWindowCount : 0;

  return (
    <>
    <div ref={listRef}>
      {topSpacerHeight > 0 ? (
        <div
          key="workspace-transcript-top-spacer"
          data-workspace-transcript-top-spacer="true"
          style={{ height: topSpacerHeight }}
          aria-hidden="true"
        />
      ) : null}
      {windowedItems.map((item, index) => {
        const absoluteIndex = windowStartIndex + index;
        const prevRole = absoluteIndex > 0 ? displayItems[absoluteIndex - 1].role : null;

        if (item.type === 'turn-metrics') {
          return (
            <div key={item.key} data-transcript-item-key={item.key}
              className="flex items-center gap-1 py-2">
              <TurnSpeedBadge metrics={item.metrics} />
              <span className="text-[10px] tabular-nums text-muted-foreground/40">
                {formatMessageTime(item.timestamp)}
              </span>
            </div>
          );
        }

        if (item.type === 'tool-digest') {
          return (
            <div
              key={item.key}
              data-transcript-item-key={item.key}
              className={cn(
                'w-full workspace-tool-digest-virtualized',
                getWorkspaceTranscriptSpacing(prevRole, item.role, item.type),
              )}
            >
              <WorkspaceToolDigest
                entries={item.entries}
                autoExpanded={false}
                isActive={item.key === activeDigestKey}
              />
            </div>
          );
        }

        if (item.type === 'team') {
          const team = placedTeams.find((candidate) => candidate.id === item.teamId);
          return (
            <div
              key={item.key}
              data-transcript-item-key={item.key}
              className={cn('w-full', prevRole == null ? 'mt-0' : 'mt-4')}
            >
              {team && teamsContext ? <teamsContext.Flow team={team} onOpenSessionLink={teamsContext.onOpenSessionLink} /> : null}
            </div>
          );
        }

        if (item.type === 'pending-response') {
          return (
            <div
              key={item.key}
              data-transcript-item-key={item.key}
              className={cn(
                'w-full',
                getWorkspaceTranscriptSpacing(prevRole, item.role, item.type),
              )}
            >
              <WorkspacePendingResponse progress={liveProgress} />
            </div>
          );
        }

        // The measured wrapper owns the inter-message margin (mirroring the
        // bubble's own mt rule, which it drops via suppressSpacing): margins
        // that collapse out of a bare wrapper are invisible to the outer-height
        // measurement, so every windowed message row under-counted its flow
        // box by the spacing. Summary/compact-boundary bubbles keep their own
        // margins and get a bare wrapper instead.
        const message = item.message;
        const selfMargined = message.msgType === 'summary' || Boolean(message.isCompactBoundary);
        const messageSpacingClass = selfMargined
          ? 'mt-0'
          : prevRole == null
            ? 'mt-0'
            : prevRole === item.role
              ? 'mt-4'
              : 'mt-8';
        return (
          <div
            key={item.key}
            data-transcript-item-key={item.key}
            className={messageSpacingClass}
          >
            <WorkspaceMessageBubble
              message={message}
              turnMetrics={item.turnMetrics}
              prevRole={prevRole}
              onForkTurn={onForkTurn}
              onRewindFiles={message.uuid && rewindableMessageIds?.has(message.uuid) ? onRewindFiles : undefined}
              suppressSpacing={!selfMargined}
            />
          </div>
        );
      })}
      {bottomSpacerHeight > 0 ? (
        <div
          key="workspace-transcript-bottom-spacer"
          data-workspace-transcript-bottom-spacer="true"
          style={{ height: bottomSpacerHeight }}
          aria-hidden="true"
        />
      ) : null}
    </div>
    {shouldShowWorkspaceTodoList(todos, isAwaitingResponse) ? (
      <WorkspaceTodoList todos={todos} />
    ) : null}
    {!isAwaitingResponse && nextSteps && nextSteps.suggestions.length > 0 && nextStepActions ? (
      <WorkspaceNextStepsCard nextSteps={nextSteps} actions={nextStepActions} />
    ) : null}
    {/* Outside the list: as its last item a card would hide every append from the tail checks above. */}
    {teamsContext ? tailTeams.map((team) => (
      <div key={team.id} data-team-tail="true" className="mt-4 w-full">
        <teamsContext.Flow team={team} onOpenSessionLink={teamsContext.onOpenSessionLink} />
      </div>
    )) : null}
    </>
  );
});
