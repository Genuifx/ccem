import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  CircleAlert,
  LoaderCircle,
  Users,
} from '@/lib/lucide-react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useLocale } from '@/locales';
import type {
  NativeSessionSummary,
  WorkspaceFileDiff,
  WorkspaceGitSnapshot,
  WorkspaceMediaPreview,
} from '@/lib/tauri-ipc';
import { cn } from '@/lib/utils';
import type {
  ConversationMessageData,
  SessionSubagentsPayload,
  SubagentMeta,
} from '@/features/conversations/types';
import { WorkspaceTranscriptList } from './WorkspaceTranscriptList';
import type { WorkspaceReviewModel } from './workspaceReview';
import { getSubagentDisplayMeta, resolveSubagentSelection } from './workspaceSubagents';
import { WorkspaceFilesPanel } from './WorkspaceFilesPanel';
import { useGlideHighlight } from './useGlideHighlight';

export type WorkspaceReviewDetailPage = 'files' | 'agents';

interface WorkspaceReviewDetailsProps {
  page: WorkspaceReviewDetailPage;
  session: NativeSessionSummary;
  model: WorkspaceReviewModel;
  onLoadDiff: (filePath: string, options?: { committed?: boolean }) => Promise<WorkspaceFileDiff>;
  onLoadMediaPreview?: (filePath: string) => Promise<WorkspaceMediaPreview>;
  onLoadSubagents?: (detailAgentId: string | null) => Promise<SessionSubagentsPayload>;
  isLive?: boolean;
  gitSnapshot?: WorkspaceGitSnapshot | null;
  requestedPath?: string;
  requestRevision?: number;
  requestedMode?: 'preview' | 'source' | 'diff';
  onRefreshGit?: () => void;
  isRefreshingGit?: boolean;
  /** When provided, the internal scope tab bar is hidden and this scope is used directly. */
  externalScope?: 'changes' | 'browse';
}

const COMPACT_AGENTS_WIDTH = 620;

function AgentsDetail({
  onLoadSubagents,
  isLive,
}: Pick<WorkspaceReviewDetailsProps, 'onLoadSubagents' | 'isLive'>) {
  const { t } = useLocale();
  const [subagents, setSubagents] = useState<SubagentMeta[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [agentDetail, setAgentDetail] = useState<ConversationMessageData[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const canLoad = Boolean(onLoadSubagents);
  const loadRef = useRef(onLoadSubagents);
  const { lensRef, glide } = useGlideHighlight();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [compact, setCompact] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);

  // Side by side needs room; a narrow panel shows the list, then one agent.
  useEffect(() => {
    const node = rootRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      const width = node.getBoundingClientRect().width;
      if (width > 0) setCompact(width < COMPACT_AGENTS_WIDTH);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    loadRef.current = onLoadSubagents;
  }, [onLoadSubagents]);

  const load = useCallback(async (agentId: string | null, poll = false) => {
    const loader = loadRef.current;
    if (!loader || (poll && inFlightRef.current)) return;
    inFlightRef.current = true;
    const requestSeq = requestSeqRef.current + 1;
    requestSeqRef.current = requestSeq;
    setLoading(true);
    try {
      const payload = await loader(agentId);
      if (requestSeq !== requestSeqRef.current) return;
      setSubagents(payload.subagents ?? []);
      if (agentId) setAgentDetail(payload.detail ?? []);
      setError(null);
    } catch (loadError) {
      if (requestSeq !== requestSeqRef.current) return;
      setError(String(loadError));
    } finally {
      if (requestSeq === requestSeqRef.current) { inFlightRef.current = false; setLoading(false); }
    }
  }, []);

  useEffect(() => {
    void load(null);
    return () => {
      requestSeqRef.current += 1;
    };
  }, [canLoad, load]);

  useEffect(() => {
    const next = resolveSubagentSelection(subagents, selectedAgentId);
    if (next && next !== selectedAgentId) {
      setSelectedAgentId(next);
      setAgentDetail(null);
      void load(next);
    }
  }, [load, selectedAgentId, subagents]);

  useEffect(() => {
    if (!isLive || !canLoad) return;
    const intervalId = window.setInterval(() => void load(selectedAgentId, true), 1500);
    return () => window.clearInterval(intervalId);
  }, [isLive, canLoad, load, selectedAgentId]);

  const selectedIndex = subagents.findIndex((agent) => agent.agentId === selectedAgentId);
  const selected = selectedIndex >= 0 ? subagents[selectedIndex] : null;
  const selectedDisplay = selected ? getSubagentDisplayMeta(selected, selectedIndex) : null;

  return (
    <div ref={rootRef} className="flex min-h-0 flex-1" data-review-page="agents">
      {subagents.length === 0 ? (
        <div className="ccem-side-empty">
          {loading && !error ? (
            <div role="status" aria-label={t('workspace.reviewLoading')} className="w-40 space-y-3">
              {[80, 100, 60].map((width, index) => (
                <div key={index} className="ccem-side-skeleton" style={{ width: `${width}%`, animationDelay: `${index * 70}ms` }} />
              ))}
            </div>
          ) : (
            <>
              <Users className="h-6 w-6 text-muted-foreground/40" />
              <p className={cn('text-xs', error ? 'text-destructive' : 'text-muted-foreground')}>{error ?? t('workspace.reviewNoSubagents')}</p>
            </>
          )}
        </div>
      ) : null}
      <div className={cn(
        'shrink-0 flex-col',
        subagents.length === 0 || (compact && detailOpen) ? 'hidden' : 'flex',
        compact ? 'w-full' : 'w-[min(290px,38%)] border-r border-border-subtle/60',
      )}>
        <ScrollArea className="min-h-0 flex-1">
          <div className="ccem-side-list !pt-2" {...glide}>
            <span ref={lensRef} aria-hidden="true" className="ccem-side-lens" />
            {subagents.map((agent, index) => {
              const display = getSubagentDisplayMeta(agent, index);
              return (
                <button
                  key={agent.agentId}
                  type="button"
                  data-glide-row
                  aria-pressed={!compact && agent.agentId === selectedAgentId}
                  onClick={() => {
                    setDetailOpen(true);
                    if (agent.agentId === selectedAgentId) return;
                    setSelectedAgentId(agent.agentId);
                    setAgentDetail(null);
                    void load(agent.agentId);
                  }}
                  className="ccem-side-row !h-auto !items-start py-2.5"
                  style={{ '--order': Math.min(index, 14) } as CSSProperties}
                >
                  {display.running ? (
                    <LoaderCircle className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-primary" />
                  ) : display.failed ? (
                    <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                  ) : (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{display.name}</span>
                    <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{display.subtitle}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </ScrollArea>
      </div>
      <div className={cn(
        'min-w-0 flex-1 flex-col',
        subagents.length === 0 || (compact && !detailOpen) ? 'hidden' : 'flex',
        compact && 'ccem-preview-enter',
      )}>
        {selected && selectedDisplay ? (
          <>
            <div className="ccem-preview-header !h-auto !items-start py-3">
              {compact ? (
                <Button
                  variant="ghost"
                  size="icon"
                  className="ccem-side-icon-button -mt-1 h-8 w-8"
                  aria-label={t('workspace.reviewBackToAgents')}
                  title={t('workspace.reviewBackToAgents')}
                  onClick={() => setDetailOpen(false)}
                >
                  <ArrowLeft className="h-4 w-4" />
                </Button>
              ) : null}
              <div className="min-w-0 flex-1 px-1">
                <div className="flex items-center gap-2">
                  <p className="min-w-0 flex-1 truncate text-[13px] font-semibold">{selectedDisplay.name}</p>
                  <span className={cn(
                    'shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium',
                    selected.status === 'running' && 'bg-primary/10 text-primary',
                    selected.status === 'completed' && 'bg-success/10 text-success',
                    selected.status === 'failed' && 'bg-destructive/10 text-destructive',
                  )}>
                    {selectedDisplay.statusLabel}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-muted-foreground">{selectedDisplay.detail}</p>
                {selected.resultSummary ? <p className="mt-1.5 line-clamp-2 text-xs text-muted-foreground">{selected.resultSummary}</p> : null}
              </div>
            </div>
            <ScrollArea className="min-h-0 flex-1">
              <div className="overflow-x-clip px-4 py-3">
                {agentDetail && agentDetail.length > 0 ? (
                  <WorkspaceTranscriptList messages={agentDetail} isAwaitingResponse={selected.status === 'running'} />
                ) : error ? (
                  <p className="py-6 text-center text-xs text-destructive">{error}</p>
                ) : (
                  <p className="py-6 text-center text-xs text-muted-foreground">
                    {loading ? t('workspace.reviewLoading') : t('workspace.reviewNoAgentTrace')}
                  </p>
                )}
              </div>
            </ScrollArea>
          </>
        ) : (
          <div className="ccem-side-empty">
            <Users className="h-6 w-6 text-muted-foreground/40" />
            <p className="text-xs text-muted-foreground">{t('workspace.reviewSelectSubagent')}</p>
          </div>
        )}
      </div>
    </div>
  );
}

export function WorkspaceReviewDetails(props: WorkspaceReviewDetailsProps) {
  if (props.page === 'files') {
    return (
      <WorkspaceFilesPanel
        session={props.session}
        model={props.model}
        onLoadDiff={props.onLoadDiff}
        onLoadMediaPreview={props.onLoadMediaPreview}
        gitSnapshot={props.gitSnapshot}
        requestedPath={props.requestedPath}
        requestRevision={props.requestRevision}
        requestedMode={props.requestedMode}
        onRefreshGit={props.onRefreshGit}
        isRefreshingGit={props.isRefreshingGit}
        externalScope={props.externalScope}
      />
    );
  }
  return <AgentsDetail onLoadSubagents={props.onLoadSubagents} isLive={props.isLive} />;
}
