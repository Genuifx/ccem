import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from 'react';
import { Layers3 } from '@/lib/lucide-react';
import { WorkspaceQuotaResumeCard } from './WorkspaceQuotaResumeCard';
import { WorkspaceTranscriptList } from './WorkspaceTranscriptList';
import { pauseNativeScroll, useScrollLayerSwapGuard } from './useScrollLayerSwapGuard';
import {
  attachTranscriptResizeCompensator,
  type TranscriptResizeCompensator,
} from './workspaceTranscriptScrollControl';
import { buildWorkspaceTodos } from './workspaceTodos';
import { cn } from '@/lib/utils';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useLocale } from '@/locales';
import { getPerformanceMode } from '@/lib/performance';
import { WorkspaceTranscriptSelection } from './WorkspaceAnnotations';
import {
  WorkspaceTranscriptBackfillStatus,
  type WorkspaceTranscriptBackfillState,
} from './WorkspaceTranscriptBackfillStatus';
import { mergeToolResults } from '@/features/conversations/messageState';
import type {
  ConversationMessageData,
  HistorySegment,
  HistorySessionItem,
} from '@/features/conversations/types';
import { toSessionKey } from '@/features/conversations/types';
import {
  getInitialTranscriptRenderCount,
  getLatestTranscriptWindow,
} from './workspaceTranscriptWindow';
import type {
  WorkspaceAnnotation,
  WorkspaceAnnotationAnchor,
  WorkspaceAnnotationAppearance,
} from './workspaceAnnotationModel';

interface WorkspaceConversationDetailProps {
  selectedSession: HistorySessionItem;
  quotaRuntimeId?: string | null;
  messages: ConversationMessageData[];
  segments: HistorySegment[];
  activeSegment: number | null;
  onActiveSegmentChange: (segment: number | null) => void;
  isLoadingMessages: boolean;
  transcriptBackfillState?: WorkspaceTranscriptBackfillState;
  onTranscriptRetry?: () => void;
  canAddAnnotation?: boolean;
  annotations?: WorkspaceAnnotation[];
  onAddAnnotation?: (
    quote: string,
    note: string,
    anchor?: WorkspaceAnnotationAnchor,
    appearance?: WorkspaceAnnotationAppearance,
  ) => boolean;
  onUpdateAnnotation?: (
    id: string,
    note: string,
    appearance?: Partial<WorkspaceAnnotationAppearance>,
  ) => boolean;
  onRemoveAnnotation?: (id: string) => void;
  /** Dense layout for split-view panes, matching WorkspaceNativeSessionView. */
  compact?: boolean;
  /** Fork-session-from-turn action for model-output bubbles (stable callback). */
  onForkTurn?: (message: ConversationMessageData) => void;
}

function isNearBottom(container: HTMLDivElement): boolean {
  return container.scrollHeight - container.clientHeight - container.scrollTop <= 48;
}

function scrollToLatest(container: HTMLDivElement) {
  container.scrollTo({ top: container.scrollHeight, left: 0 });
}

function WorkspaceConversationDetail({
  selectedSession,
  quotaRuntimeId,
  messages,
  activeSegment,
  isLoadingMessages,
  transcriptBackfillState = 'idle',
  onTranscriptRetry,
  canAddAnnotation = false,
  annotations = [],
  onAddAnnotation,
  onUpdateAnnotation,
  onRemoveAnnotation,
  compact = false,
  onForkTurn,
}: WorkspaceConversationDetailProps) {
  const { t } = useLocale();
  const [, startTransition] = useTransition();
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useScrollLayerSwapGuard(messagesContainerRef, contentRef);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);
  const initialScrollKeyRef = useRef<string | null>(null);
  const lastVisibleMessageCountRef = useRef(0);
  const programmaticScrollRef = useRef(false);
  const autoScrollDetachedRef = useRef(false);
  const pendingPrependScrollHeightRef = useRef<number | null>(null);
  const resizeCompensatorRef = useRef<TranscriptResizeCompensator | null>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const scrollSettleTimeoutRef = useRef<number | null>(null);
  const messageBatchSize = getPerformanceMode() === 'reduced' ? 24 : 48;
  const mergedMessages = useMemo(() => mergeToolResults(messages), [messages]);
  const sessionTodos = useMemo(() => buildWorkspaceTodos([], messages), [messages]);

  const visibleMessages = useMemo(() => {
    if (activeSegment === null) return mergedMessages;
    return mergedMessages.filter((message) => message.segmentIndex === activeSegment);
  }, [activeSegment, mergedMessages]);

  const [renderedMessageCount, setRenderedMessageCount] = useState(() =>
    getInitialTranscriptRenderCount(visibleMessages.length, messageBatchSize)
  );
  const displayedMessages = useMemo(
    () => getLatestTranscriptWindow(visibleMessages, renderedMessageCount),
    [renderedMessageCount, visibleMessages]
  );
  const hasMoreMessages = renderedMessageCount < visibleMessages.length;
  const scrollContextKey = `${selectedSession.id}:${activeSegment ?? 'all'}`;

  useLayoutEffect(() => {
    pendingPrependScrollHeightRef.current = null;
    setRenderedMessageCount((current) => {
      const next = getInitialTranscriptRenderCount(visibleMessages.length, messageBatchSize);
      return current === next ? current : next;
    });
  }, [messageBatchSize, scrollContextKey, visibleMessages.length]);

  // Layout effect: with cached messages the initial pin below runs in this same
  // commit, and a later reset would make the first history expansion pin again.
  useLayoutEffect(() => {
    initialScrollKeyRef.current = null;
    lastVisibleMessageCountRef.current = 0;
    autoScrollDetachedRef.current = false;
  }, [scrollContextKey]);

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

  useEffect(() => () => {
    cancelPendingAutoScroll();
  }, [cancelPendingAutoScroll]);

  useEffect(() => {
    if (!messagesContainerRef.current) {
      return;
    }

    const container = messagesContainerRef.current;
    const handleScroll = () => {
      if (programmaticScrollRef.current) {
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

    container.addEventListener('scroll', handleScroll, { passive: true });
    container.addEventListener('wheel', handleWheel, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
      container.removeEventListener('wheel', handleWheel);
    };
  }, [cancelPendingAutoScroll, scrollContextKey]);

  // Freshly mounted rows change height once their diagrams and images land, after
  // the prepend compensation below. Must attach after the listeners above: they
  // decide whether a scroll event leaves follow mode.
  useEffect(() => {
    const container = messagesContainerRef.current;
    if (!container) {
      return;
    }
    const compensator = attachTranscriptResizeCompensator({
      container,
      getContentElement: () => contentRef.current,
      isFollowMode: () => programmaticScrollRef.current || !autoScrollDetachedRef.current,
      scrollToBottom: () => scrollToLatest(container),
      correctShiftOnScroll: true,
      beforeCorrection: () => pauseNativeScroll(container),
    });
    resizeCompensatorRef.current = compensator;
    return () => {
      resizeCompensatorRef.current = null;
      compensator.dispose();
    };
  }, [scrollContextKey]);

  useLayoutEffect(() => {
    if (displayedMessages.length === 0 || !messagesContainerRef.current) {
      return;
    }

    if (initialScrollKeyRef.current === scrollContextKey) {
      return;
    }

    initialScrollKeyRef.current = scrollContextKey;
    const container = messagesContainerRef.current;
    if (scrollFrameRef.current !== null) {
      cancelAnimationFrame(scrollFrameRef.current);
      scrollFrameRef.current = null;
    }
    if (scrollSettleTimeoutRef.current !== null) {
      window.clearTimeout(scrollSettleTimeoutRef.current);
      scrollSettleTimeoutRef.current = null;
    }

    programmaticScrollRef.current = true;
    scrollToLatest(container);
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollToLatest(container);
      scrollFrameRef.current = requestAnimationFrame(() => {
        scrollFrameRef.current = null;
        scrollSettleTimeoutRef.current = window.setTimeout(() => {
          scrollToLatest(container);
          programmaticScrollRef.current = false;
          autoScrollDetachedRef.current = !isNearBottom(container);
          scrollSettleTimeoutRef.current = null;
        }, 120);
      });
    });
  }, [displayedMessages.length, scrollContextKey]);

  useLayoutEffect(() => {
    const previousScrollHeight = pendingPrependScrollHeightRef.current;
    pendingPrependScrollHeightRef.current = null;

    if (previousScrollHeight === null || !messagesContainerRef.current) {
      return;
    }

    const container = messagesContainerRef.current;
    pauseNativeScroll(container, 2);
    container.scrollTop += container.scrollHeight - previousScrollHeight;
    resizeCompensatorRef.current?.captureAnchor();
  }, [displayedMessages.length]);

  useEffect(() => {
    const previousCount = lastVisibleMessageCountRef.current;
    lastVisibleMessageCountRef.current = visibleMessages.length;

    if (
      previousCount === 0
      || visibleMessages.length <= previousCount
      || autoScrollDetachedRef.current
      || !messagesContainerRef.current
    ) {
      return;
    }

    const container = messagesContainerRef.current;
    if (scrollFrameRef.current !== null) {
      cancelAnimationFrame(scrollFrameRef.current);
      scrollFrameRef.current = null;
    }
    if (scrollSettleTimeoutRef.current !== null) {
      window.clearTimeout(scrollSettleTimeoutRef.current);
      scrollSettleTimeoutRef.current = null;
    }

    programmaticScrollRef.current = true;
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollToLatest(container);
      scrollFrameRef.current = requestAnimationFrame(() => {
        scrollFrameRef.current = null;
        scrollSettleTimeoutRef.current = window.setTimeout(() => {
          scrollToLatest(container);
          programmaticScrollRef.current = false;
          autoScrollDetachedRef.current = !isNearBottom(container);
          scrollSettleTimeoutRef.current = null;
        }, 120);
      });
    });
  }, [visibleMessages.length]);

  useEffect(() => {
    if (!hasMoreMessages) {
      return;
    }

    const root = messagesContainerRef.current;
    const sentinel = loadMoreSentinelRef.current;
    if (!root || !sentinel) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) {
          return;
        }

        observer.disconnect();
        pendingPrependScrollHeightRef.current = root.scrollHeight;
        startTransition(() => {
          setRenderedMessageCount((current) => Math.min(current + messageBatchSize, visibleMessages.length));
        });
      },
      {
        root,
        rootMargin: '200px 0px',
        threshold: 0.01,
      }
    );

    observer.observe(sentinel);

    return () => {
      observer.disconnect();
    };
  }, [hasMoreMessages, messageBatchSize, renderedMessageCount, startTransition, visibleMessages.length]);

  return (
    <>
      <ScrollArea viewportRef={messagesContainerRef} className="workspace-transcript-scroll flex-1 bg-background/30">
        <div className={cn('overflow-x-clip', compact ? 'px-3' : 'px-2 sm:px-4')}>
          <div
            ref={contentRef}
            data-workspace-transcript-column="true"
            className={cn(
              'relative mx-auto w-full max-w-5xl',
              compact ? 'px-2 py-5' : 'px-4 py-8',
            )}
          >
          {onAddAnnotation && onUpdateAnnotation && onRemoveAnnotation ? (
            <WorkspaceTranscriptSelection
              rootRef={messagesContainerRef}
              contentRef={contentRef}
              scopeKey={`history:${toSessionKey(selectedSession)}:${activeSegment ?? 'all'}`}
              canAdd={canAddAnnotation}
              annotations={annotations}
              onAdd={onAddAnnotation}
              onUpdate={onUpdateAnnotation}
              onRemove={onRemoveAnnotation}
            />
          ) : null}
          <div className="sticky top-2 z-10">
            <WorkspaceTranscriptBackfillStatus
              state={transcriptBackfillState}
              loadingMessage={t('workspace.nativeTranscriptBackfillLoading')}
              errorMessage={t('workspace.nativeTranscriptBackfillError')}
              partialMessage={t('workspace.nativeTranscriptBackfillPartial')}
              retryLabel={t('common.retry')}
              onRetry={onTranscriptRetry ?? (() => {})}
            />
          </div>
          {isLoadingMessages ? (
            <div className="space-y-5">
              {Array.from({ length: 5 }).map((_, index) => (
                <div key={index} className={cn('animate-pulse rounded-2xl', index === 0 ? 'h-16 w-[68%] bg-muted/50' : 'h-24 w-full bg-muted/35')} />
              ))}
            </div>
          ) : visibleMessages.length === 0 ? (
            <div className="flex min-h-[280px] flex-col items-center justify-center gap-3 text-center">
              <div className="rounded-2xl border border-border/40 bg-surface/70 p-4">
                <Layers3 className="h-6 w-6 text-muted-foreground/60" />
              </div>
              <div>
                <p className="text-sm font-medium text-foreground">{t('history.noMessages')}</p>
                <p className="mt-1 text-xs text-muted-foreground/75">{t('workspace.selectConversationHint')}</p>
              </div>
            </div>
          ) : (
            <div>
              {hasMoreMessages ? <div ref={loadMoreSentinelRef} className="h-px" /> : null}
              <WorkspaceTranscriptList
                messages={displayedMessages}
                onForkTurn={onForkTurn}
                todos={sessionTodos}
                sessionKey={`${selectedSession.source}:${selectedSession.id}`}
              />
            </div>
          )}
          {quotaRuntimeId && (
            <WorkspaceQuotaResumeCard key={quotaRuntimeId} runtimeId={quotaRuntimeId} />
          )}
          </div>
        </div>
      </ScrollArea>
    </>
  );
}

const MemoizedWorkspaceConversationDetail = memo(WorkspaceConversationDetail);
export { MemoizedWorkspaceConversationDetail as WorkspaceConversationDetail };
