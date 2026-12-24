import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import {
  AlertCircle,
  Bell,
  ChevronDown,
  RefreshCw,
  Settings2,
} from '@/lib/lucide-react';
import { MarkdownRenderer } from '@/components/history/MarkdownRenderer';
import { useWorkspaceSessionLinks } from '@/components/workspace/WorkspaceSessionLinkContext';
import { useLocale } from '@/locales';
import type {
  CcemHandoverMessage,
  CcemLegacyReceiptMessage,
  CcemPauseAutoWakeMessage,
  CcemReceiptMessage,
  CcemReceiptStatus,
  CcemReceiptUndeliveredMessage,
  CcemSettingsChangeMessage,
  ParsedCcemSystemMessage,
  ParsedModelChip,
} from './ccemSystemMessageParser';
import { TeamMessageCard } from './TeamMessageCard';

export interface CcemSystemMessageCardProps {
  parsed: ParsedCcemSystemMessage;
  timestamp?: number;
  renderUserPrompt?: (userPrompt: string) => ReactNode;
}

function formatShortTime(timestamp?: number): string | null {
  if (!timestamp || !Number.isFinite(timestamp) || timestamp <= 0) {
    return null;
  }
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function receiptStatusLabelKey(status: CcemReceiptStatus): string {
  switch (status) {
    case 'completed':
      return 'lead.msgReceiptCompleted';
    case 'needs_approval':
      return 'lead.msgReceiptNeedsApproval';
    case 'failed':
      return 'lead.msgReceiptFailed';
    case 'interrupted':
      return 'lead.msgReceiptInterrupted';
  }
}

function receiptStatusDotColor(status: CcemReceiptStatus): string {
  switch (status) {
    case 'completed':
      return 'var(--ccem-sys-success-dot)';
    case 'needs_approval':
      return 'var(--ccem-sys-approval-dot)';
    case 'failed':
      return 'var(--ccem-sys-failed-dot)';
    case 'interrupted':
      return 'var(--ccem-sys-interrupted-dot)';
  }
}

function handedSessionDotColor(status: string): string {
  const normalized = status.toLowerCase();
  if (normalized === 'processing' || normalized === 'initializing') {
    return 'hsl(var(--primary))';
  }
  if (normalized === 'ready' || normalized === 'idle') {
    return 'var(--ccem-sys-success-dot)';
  }
  if (normalized === 'waiting_permission') {
    return 'var(--ccem-sys-approval-dot)';
  }
  if (normalized === 'error' || normalized === 'failed') {
    return 'var(--ccem-sys-failed-dot)';
  }
  return 'var(--ccem-sys-fg-faint)';
}

function CopySessionIdButton({ value }: { value: string }) {
  const { t } = useLocale();
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
    }
  }, []);

  const handleCopy = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      setCopied(false);
      toast.error(t('lead.msgCopyFailed'));
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = window.setTimeout(() => {
        resetTimerRef.current = null;
        setCopied(false);
      }, 1300);
    } catch {
      setCopied(false);
      toast.error(t('lead.msgCopyFailed'));
    }
  }, [t, value]);

  return (
    <button
      type="button"
      className="ccem-sys-copy-id-btn"
      onClick={() => { void handleCopy(); }}
      title={value}
      data-ccem-copy-session-id={value}
      data-ccem-copied={copied ? 'true' : 'false'}
    >
      {copied ? t('lead.msgCopied') : value}
    </button>
  );
}

function ReceiptCard({
  parsed,
  timestamp,
}: {
  parsed: CcemReceiptMessage;
  timestamp?: number;
}) {
  const { t } = useLocale();
  const sessionLinks = useWorkspaceSessionLinks();
  const [open, setOpen] = useState(false);
  const [hasRenderedBody, setHasRenderedBody] = useState(false);

  const timeLabel = useMemo(() => formatShortTime(timestamp), [timestamp]);
  const isApproval = parsed.status === 'needs_approval';
  const modelSummary = parsed.model
    ? `${parsed.providerLabel} · ${parsed.model}`
    : parsed.providerLabel;
  const fullModelLabel = parsed.model
    ? `${parsed.providerLabel} / ${parsed.model}`
    : parsed.providerLabel;

  const toggle = useCallback(() => {
    setOpen((current) => {
      if (!current && !hasRenderedBody) {
        startTransition(() => setHasRenderedBody(true));
      }
      return !current;
    });
  }, [hasRenderedBody]);

  const handleJump = useCallback(() => {
    if (!sessionLinks) return;
    void sessionLinks.openSession({
      runtimeId: parsed.runtimeId,
      provider: parsed.provider,
      projectDir: parsed.projectDir,
    });
  }, [parsed.projectDir, parsed.provider, parsed.runtimeId, sessionLinks]);

  return (
    <article
      className="ccem-sys-card"
      data-ccem-system-card="receipt"
      data-ccem-receipt-status={parsed.status}
      data-open={open ? 'true' : 'false'}
    >
      <div className="ccem-sys-header">
        <div className="ccem-sys-main-row">
          <button
            type="button"
            className="ccem-sys-trigger"
            onClick={toggle}
            aria-expanded={open}
          >
            <span className="ccem-sys-status-tag" data-tone={parsed.status}>
              <span className="ccem-sys-status-dot" aria-hidden="true" />
              {t(receiptStatusLabelKey(parsed.status))}
            </span>
            <span className="ccem-sys-title" title={parsed.title}>
              {parsed.title}
            </span>
            <span className="ccem-sys-meta-inline">
              <span className="ccem-sys-meta-sep" aria-hidden="true">·</span>
              <span>{modelSummary}</span>
              {parsed.repoName ? (
                <>
                  <span className="ccem-sys-meta-sep" aria-hidden="true">·</span>
                  <span>{parsed.repoName}</span>
                </>
              ) : null}
            </span>
          </button>

          <div className="ccem-sys-actions">
            {sessionLinks ? (
              <button
                type="button"
                className="ccem-sys-jump-btn"
                data-tone={isApproval ? 'needs_approval' : undefined}
                data-ccem-jump-runtime={parsed.runtimeId}
                onClick={handleJump}
              >
                {isApproval ? t('lead.msgGoApprove') : t('lead.msgOpenSession')}
              </button>
            ) : null}
            {timeLabel ? <span className="ccem-sys-time">{timeLabel}</span> : null}
            <button
              type="button"
              className="ccem-sys-chevron-btn"
              aria-label={t('lead.msgToggleCard')}
              aria-expanded={open}
              onClick={toggle}
            >
              <ChevronDown className="ccem-sys-chevron-icon h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <button
          type="button"
          className="ccem-sys-preview"
          onClick={toggle}
        >
          {parsed.status === 'needs_approval' ? (
            <>
              <span style={{ color: 'var(--ccem-sys-approval-text)', fontWeight: 500 }}>
                {t('lead.msgPreviewApprovalLabel')}
              </span>
              {parsed.approvalRequest}
              {' · '}
              {t('lead.msgPreviewApprovalSuffix')}
            </>
          ) : parsed.status === 'failed' ? (
            <>
              <span style={{ color: 'var(--ccem-sys-failed-text)', fontWeight: 500 }}>
                {t('lead.msgPreviewReasonLabel')}
              </span>
              {parsed.previewText || t('lead.msgReceiptNoReply')}
            </>
          ) : parsed.status === 'interrupted' ? (
            <>
              <span style={{ color: 'var(--ccem-sys-interrupted-text)', fontWeight: 500 }}>
                {t('lead.msgPreviewInterruptLabel')}
              </span>
              {parsed.previewText || t('lead.msgReceiptNoReply')}
            </>
          ) : (
            parsed.previewText || t('lead.msgReceiptNoReply')
          )}
        </button>
      </div>

      {hasRenderedBody ? (
        <div className="ccem-sys-body-grid" aria-hidden={!open}>
          <div className="ccem-sys-body-clip">
            <div className="ccem-sys-body">
              <div className="ccem-sys-meta-grid">
                <span className="inline-flex items-center gap-1 min-w-0">
                  <span style={{ color: 'var(--ccem-sys-fg-faint)' }}>{t('lead.msgMetaModel')}</span>
                  <span>{fullModelLabel}</span>
                </span>
                <span className="inline-flex items-center gap-1 min-w-0">
                  <span style={{ color: 'var(--ccem-sys-fg-faint)' }}>{t('lead.msgMetaSessionId')}</span>
                  <CopySessionIdButton value={parsed.runtimeId} />
                </span>
                {parsed.projectDir ? (
                  <span className="inline-flex items-center gap-1 min-w-0">
                    <span style={{ color: 'var(--ccem-sys-fg-faint)' }}>{t('lead.msgMetaRepo')}</span>
                    <span className="font-mono text-[11px] break-all">{parsed.projectDir}</span>
                  </span>
                ) : null}
              </div>

              {parsed.status === 'needs_approval' ? (
                <>
                  <div className="ccem-sys-detail-note" data-tone="needs_approval">
                    <strong style={{ color: 'var(--ccem-sys-approval-text)' }}>
                      {t('lead.msgDetailApprovalLabel')}
                    </strong>
                    <code className="rounded px-1.5 py-0.5 font-mono text-[12px] bg-[var(--workspace-reading-inline-bg)] border border-[var(--workspace-reading-inline-border)] text-[var(--workspace-reading-inline-text)]">
                      {parsed.approvalRequest}
                    </code>
                    <div className="mt-1">{t('lead.msgDetailApprovalHint')}</div>
                  </div>
                  {sessionLinks ? (
                    <button
                      type="button"
                      className="ccem-sys-jump-btn"
                      data-tone="needs_approval"
                      onClick={handleJump}
                    >
                      {t('lead.msgGoApproveNow')}
                    </button>
                  ) : null}
                </>
              ) : null}

              {parsed.status === 'failed' && parsed.reason ? (
                <div className="ccem-sys-detail-note" data-tone="failed">
                  <strong style={{ color: 'var(--ccem-sys-failed-text)' }}>
                    {t('lead.msgDetailFailedLabel')}
                  </strong>
                  {parsed.reason}
                </div>
              ) : null}

              {parsed.status === 'interrupted' && parsed.reason ? (
                <div className="ccem-sys-detail-note" data-tone="interrupted">
                  <strong style={{ color: 'var(--ccem-sys-interrupted-text)' }}>
                    {t('lead.msgDetailInterruptedLabel')}
                  </strong>
                  {parsed.reason}
                </div>
              ) : null}

              {parsed.status !== 'needs_approval' ? (
                <div className="max-h-[250px] overflow-y-auto pr-1 text-[13px] leading-[1.68] text-foreground">
                  {parsed.replyTruncated ? (
                    <p className="mb-1.5 text-[11px] text-muted-foreground">
                      {t('lead.msgReceiptTruncatedHint')}
                    </p>
                  ) : null}
                  {parsed.replyEmpty || !parsed.reply?.trim() ? (
                    <p className="text-[12.5px] text-muted-foreground">
                      {t('lead.msgReceiptNoReply')}
                    </p>
                  ) : (
                    <MarkdownRenderer content={parsed.reply} codeTone="reading" />
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </article>
  );
}

function ModelChip({ chip, defaultModelLabel }: { chip: ParsedModelChip; defaultModelLabel: string }) {
  const modelName = chip.displayName ?? defaultModelLabel;
  return (
    <span className="ccem-sys-model-chip" data-ccem-model-chip>
      <span
        className="ccem-sys-provider-dot"
        data-provider={chip.provider}
        aria-hidden="true"
      />
      <span>{chip.providerLabel} · {modelName}</span>
      {chip.effort ? (
        <span className="ccem-sys-effort-tag">{chip.effort}</span>
      ) : null}
    </span>
  );
}

function SettingsChangeCard({
  parsed,
  timestamp,
}: {
  parsed: CcemSettingsChangeMessage;
  timestamp?: number;
}) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [hasRenderedBody, setHasRenderedBody] = useState(false);
  const [showRaw, setShowRaw] = useState(false);

  const timeLabel = useMemo(() => formatShortTime(timestamp), [timestamp]);
  const defaultModelLabel = t('lead.msgDefaultModel');

  const toggle = useCallback(() => {
    setOpen((current) => {
      if (!current && !hasRenderedBody) {
        startTransition(() => setHasRenderedBody(true));
      }
      return !current;
    });
  }, [hasRenderedBody]);

  const title = !parsed.implementers && !parsed.reviewers && (parsed.projects || parsed.projectsCleared)
    ? t('lead.msgSettingsTitleProjectsOnly')
    : t('lead.msgSettingsTitle');

  const metaParts: string[] = [];
  if (parsed.implementers?.length) {
    metaParts.push(t('lead.msgSettingsImplementerCount', { count: parsed.implementers.length }));
  }
  if (parsed.reviewers?.length) {
    metaParts.push(t('lead.msgSettingsReviewerCount', { count: parsed.reviewers.length }));
  }
  if (parsed.projects?.length) {
    metaParts.push(t('lead.msgSettingsProjectCount', { count: parsed.projects.length }));
  } else if (parsed.projectsCleared) {
    metaParts.push(t('lead.msgSettingsProjectsCleared'));
  }

  const previewParts: string[] = [];
  if (parsed.implementers?.length) {
    const names = parsed.implementers
      .map((chip) => chip.displayName ?? defaultModelLabel)
      .join(' / ');
    previewParts.push(t('lead.msgSettingsPreviewImplementers', { names }));
  }
  if (parsed.reviewers?.length) {
    const names = parsed.reviewers
      .map((chip) => chip.displayName ?? defaultModelLabel)
      .join(' / ');
    previewParts.push(t('lead.msgSettingsPreviewReviewers', { names }));
  }
  if (parsed.projects?.length) {
    const names = parsed.projects
      .map((projectPath) => projectPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || projectPath)
      .join(' / ');
    previewParts.push(t('lead.msgSettingsPreviewProjects', { names }));
  } else if (parsed.projectsCleared) {
    previewParts.push(t('lead.msgSettingsPreviewProjectsCleared'));
  }

  return (
    <article
      className="ccem-sys-card"
      data-ccem-system-card="settings_change"
      data-open={open ? 'true' : 'false'}
    >
      <div className="ccem-sys-header">
        <div className="ccem-sys-main-row">
          <button
            type="button"
            className="ccem-sys-trigger"
            onClick={toggle}
            aria-expanded={open}
          >
            <span className="ccem-sys-status-tag" data-tone="neutral">
              <Settings2 className="h-3 w-3 opacity-75" />
              {t('lead.msgSettingsTag')}
            </span>
            <span className="ccem-sys-title">{title}</span>
            {metaParts.length > 0 ? (
              <span className="ccem-sys-meta-inline">
                {metaParts.map((part, idx) => (
                  <span key={`${part}-${idx}`} className="inline-flex items-center gap-1.5">
                    <span className="ccem-sys-meta-sep" aria-hidden="true">·</span>
                    <span>{part}</span>
                  </span>
                ))}
              </span>
            ) : null}
          </button>

          <div className="ccem-sys-actions">
            {timeLabel ? <span className="ccem-sys-time">{timeLabel}</span> : null}
            <button
              type="button"
              className="ccem-sys-chevron-btn"
              aria-label={t('lead.msgToggleCard')}
              aria-expanded={open}
              onClick={toggle}
            >
              <ChevronDown className="ccem-sys-chevron-icon h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {previewParts.length > 0 ? (
          <button
            type="button"
            className="ccem-sys-preview"
            onClick={toggle}
          >
            {previewParts.join('；')}
          </button>
        ) : null}
      </div>

      {hasRenderedBody ? (
        <div className="ccem-sys-body-grid" aria-hidden={!open}>
          <div className="ccem-sys-body-clip">
            <div className="ccem-sys-body">
              <div className="flex flex-col gap-2.5">
                {parsed.implementers?.length ? (
                  <div className="flex flex-col gap-1.5">
                    <div className="text-[11.5px] font-semibold text-muted-foreground">
                      {t('lead.msgSettingsImplementersGroup', { count: parsed.implementers.length })}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {parsed.implementers.map((chip, idx) => (
                        <ModelChip
                          key={`${chip.rawFlags}-${idx}`}
                          chip={chip}
                          defaultModelLabel={defaultModelLabel}
                        />
                      ))}
                    </div>
                  </div>
                ) : null}

                {parsed.reviewers?.length ? (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center gap-2 text-[11.5px] font-semibold text-muted-foreground">
                      <span>{t('lead.msgSettingsReviewersGroup', { count: parsed.reviewers.length })}</span>
                      {parsed.reviewAllPerRound ? (
                        <span className="font-normal text-[11px] opacity-75">
                          · {t('lead.msgSettingsReviewAllHint')}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {parsed.reviewers.map((chip, idx) => (
                        <ModelChip
                          key={`${chip.rawFlags}-${idx}`}
                          chip={chip}
                          defaultModelLabel={defaultModelLabel}
                        />
                      ))}
                    </div>
                  </div>
                ) : null}

                {parsed.projects?.length ? (
                  <div className="flex flex-col gap-1.5">
                    <div className="text-[11.5px] font-semibold text-muted-foreground">
                      {t('lead.msgSettingsProjectsGroup', { count: parsed.projects.length })}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {parsed.projects.map((projectPath) => (
                        <span
                          key={projectPath}
                          className="ccem-sys-model-chip font-mono text-[11.5px]"
                          title={projectPath}
                        >
                          {projectPath}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}

                {parsed.projectsCleared ? (
                  <div className="text-[12px] text-muted-foreground">
                    {t('lead.msgSettingsPreviewProjectsCleared')}
                  </div>
                ) : null}
              </div>

              <div
                className="mt-2.5 flex items-center justify-between gap-2.5 pt-2.5 text-[11.5px] text-muted-foreground"
                style={{ borderTop: '1px solid var(--ccem-sys-card-divider)' }}
              >
                <span>{t('lead.msgSettingsFooter')}</span>
                <button
                  type="button"
                  className="shrink-0 rounded px-1.5 py-0.5 text-[11.5px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  onClick={() => setShowRaw((current) => !current)}
                  data-ccem-raw-toggle
                >
                  {showRaw ? t('lead.msgHideRaw') : t('lead.msgViewRaw')}
                </button>
              </div>

              {showRaw ? (
                <pre
                  className="mt-2 whitespace-pre-wrap break-words rounded-lg p-2.5 font-mono text-[11.5px] leading-[1.55] text-muted-foreground"
                  style={{
                    background: 'hsl(var(--surface-sunken))',
                    border: '1px solid var(--ccem-sys-card-divider)',
                  }}
                  data-ccem-raw-box
                >
                  {parsed.rawText}
                </pre>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </article>
  );
}

function HandoverCard({
  parsed,
  timestamp,
  renderUserPrompt,
}: {
  parsed: CcemHandoverMessage;
  timestamp?: number;
  renderUserPrompt?: (userPrompt: string) => ReactNode;
}) {
  const { t } = useLocale();
  const sessionLinks = useWorkspaceSessionLinks();
  const [open, setOpen] = useState(false);
  const [hasRenderedBody, setHasRenderedBody] = useState(false);

  const timeLabel = useMemo(() => formatShortTime(timestamp), [timestamp]);

  const toggle = useCallback(() => {
    setOpen((current) => {
      if (!current && !hasRenderedBody) {
        startTransition(() => setHasRenderedBody(true));
      }
      return !current;
    });
  }, [hasRenderedBody]);

  const shortTitleWho = useMemo(() => {
    if (parsed.previousLabel) {
      const parts = parsed.previousLabel.split('/').map((part) => part.trim()).filter(Boolean);
      return parts.slice(0, 2).join(' · ') || parsed.previousLabel;
    }
    return parsed.previousRuntimeId || parsed.previousWho;
  }, [parsed.previousLabel, parsed.previousRuntimeId, parsed.previousWho]);

  const shortPrevId = parsed.previousRuntimeId
    ? parsed.previousRuntimeId.slice(0, 13)
    : shortTitleWho;

  const totalHandedCount =
    parsed.handedSessions.length + (parsed.unparsedHandedSessions?.length ?? 0);

  const previewText = totalHandedCount === 0
    ? t('lead.msgHandoverPreviewEmpty', { who: shortPrevId })
    : parsed.openAsks.length > 0
      ? t('lead.msgHandoverPreviewWithAsks', {
        who: shortPrevId,
        sessions: totalHandedCount,
        asks: parsed.openAsks.length,
      })
      : t('lead.msgHandoverPreviewSessionsOnly', {
        who: shortPrevId,
        sessions: totalHandedCount,
      });

  return (
    <div className="space-y-3.5" data-ccem-handover-container>
      <article
        className="ccem-sys-card"
        data-ccem-system-card="handover"
        data-open={open ? 'true' : 'false'}
      >
        <div className="ccem-sys-header">
          <div className="ccem-sys-main-row">
            <button
              type="button"
              className="ccem-sys-trigger"
              onClick={toggle}
              aria-expanded={open}
            >
              <span className="ccem-sys-status-tag" data-tone="neutral">
                <RefreshCw className="h-3 w-3 opacity-75" />
                {t('lead.msgHandoverTag')}
              </span>
              <span className="ccem-sys-title">
                {t('lead.msgHandoverTitle', { who: shortTitleWho })}
              </span>
              <span className="ccem-sys-meta-inline">
                {totalHandedCount > 0 ? (
                  <>
                    <span className="ccem-sys-meta-sep" aria-hidden="true">·</span>
                    <span>{t('lead.msgHandoverSessionsCount', { count: totalHandedCount })}</span>
                  </>
                ) : (
                  <>
                    <span className="ccem-sys-meta-sep" aria-hidden="true">·</span>
                    <span>{t('lead.msgHandoverNoSessions')}</span>
                  </>
                )}
                {parsed.openAsks.length > 0 ? (
                  <>
                    <span className="ccem-sys-meta-sep" aria-hidden="true">·</span>
                    <span>{t('lead.msgHandoverAsksCount', { count: parsed.openAsks.length })}</span>
                  </>
                ) : null}
              </span>
            </button>

            <div className="ccem-sys-actions">
              {timeLabel ? <span className="ccem-sys-time">{timeLabel}</span> : null}
              <button
                type="button"
                className="ccem-sys-chevron-btn"
                aria-label={t('lead.msgToggleCard')}
                aria-expanded={open}
                onClick={toggle}
              >
                <ChevronDown className="ccem-sys-chevron-icon h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <button
            type="button"
            className="ccem-sys-preview"
            onClick={toggle}
          >
            {previewText}
          </button>
        </div>

        {hasRenderedBody ? (
          <div className="ccem-sys-body-grid" aria-hidden={!open}>
            <div className="ccem-sys-body-clip">
              <div className="ccem-sys-body">
                <div className="ccem-sys-meta-grid">
                  {parsed.previousLabel ? (
                    <span className="inline-flex items-center gap-1 min-w-0">
                      <span style={{ color: 'var(--ccem-sys-fg-faint)' }}>{t('lead.msgHandoverPrevLead')}</span>
                      <span>{parsed.previousLabel}</span>
                    </span>
                  ) : null}
                  {parsed.previousRuntimeId ? (
                    <span className="inline-flex items-center gap-1 min-w-0">
                      <span style={{ color: 'var(--ccem-sys-fg-faint)' }}>{t('lead.msgHandoverPrevSessionId')}</span>
                      <CopySessionIdButton value={parsed.previousRuntimeId} />
                    </span>
                  ) : null}
                </div>

                {totalHandedCount > 0 ? (
                  <div>
                    <div className="mb-1.5 text-[11.5px] font-semibold text-muted-foreground">
                      {t('lead.msgHandoverReroutedTitle', { count: totalHandedCount })}
                    </div>
                    <div className="flex flex-col gap-1.5">
                      {parsed.handedSessions.map((session) => (
                        <div key={session.runtimeId} className="ccem-sys-handed-row">
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ background: handedSessionDotColor(session.status) }}
                            aria-hidden="true"
                          />
                          <span className="min-w-0 truncate font-medium text-foreground">
                            {session.title}
                          </span>
                          <span
                            className="shrink-0 whitespace-nowrap text-[11px]"
                            style={{ color: 'var(--ccem-sys-fg-faint)' }}
                          >
                            {session.sessionLabel} · {session.status} · {session.repoName}
                          </span>
                          {sessionLinks ? (
                            <button
                              type="button"
                              className="ccem-sys-jump-btn ml-auto"
                              data-ccem-jump-runtime={session.runtimeId}
                              onClick={() => {
                                void sessionLinks.openSession({
                                  runtimeId: session.runtimeId,
                                  provider: session.provider,
                                  projectDir: session.projectDir,
                                });
                              }}
                            >
                              {t('lead.msgOpenSession')}
                            </button>
                          ) : null}
                        </div>
                      ))}
                      {parsed.unparsedHandedSessions?.map((rawLine, idx) => (
                        <div
                          key={`unparsed-session-${idx}`}
                          className="ccem-sys-handed-row"
                          data-ccem-unparsed-handed-session
                        >
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ background: 'var(--ccem-sys-fg-faint)' }}
                            aria-hidden="true"
                          />
                          <span className="min-w-0 break-all text-foreground">{rawLine}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {parsed.openAsks.length > 0 ? (
                  <div
                    className={totalHandedCount > 0 ? 'mt-3 pt-2.5' : undefined}
                    style={
                      totalHandedCount > 0
                        ? { borderTop: '1px solid var(--ccem-sys-card-divider)' }
                        : undefined
                    }
                  >
                    <div className="mb-1.5 text-[11.5px] font-semibold text-muted-foreground">
                      {t('lead.msgHandoverAsksTitle')}
                    </div>
                    <div className="flex flex-col gap-1.5">
                      {parsed.openAsks.map((ask, idx) => (
                        <div
                          key={`${ask.title}-${idx}`}
                          className="rounded-lg px-2.5 py-2 text-[12px]"
                          style={{
                            background: 'hsl(var(--surface-raised))',
                            border: '1px solid var(--ccem-sys-card-divider)',
                          }}
                        >
                          <strong className="font-medium text-foreground">{ask.title}</strong>
                          {ask.body ? (
                            <p className="mt-0.5 text-[11.5px] text-muted-foreground">{ask.body}</p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
      </article>

      {parsed.userPrompt && renderUserPrompt ? (
        <div data-ccem-handover-user-prompt>
          {renderUserPrompt(parsed.userPrompt)}
        </div>
      ) : null}
    </div>
  );
}

function LegacyReceiptStrip({ parsed }: { parsed: CcemLegacyReceiptMessage }) {
  const { t } = useLocale();
  const sessionLinks = useWorkspaceSessionLinks();
  const [open, setOpen] = useState(false);
  const [hasRenderedBody, setHasRenderedBody] = useState(false);

  const toggle = useCallback(() => {
    setOpen((current) => {
      if (!current && !hasRenderedBody) {
        startTransition(() => setHasRenderedBody(true));
      }
      return !current;
    });
  }, [hasRenderedBody]);

  return (
    <div className="ccem-sys-strip-row" data-ccem-system-strip="legacy_receipt">
      <div className="ccem-sys-strip-line-wrap">
        <div className="ccem-sys-strip-hairline" data-side="left" aria-hidden="true" />
        <div
          className="ccem-sys-strip-card"
          data-open={open ? 'true' : 'false'}
        >
          <div className="ccem-sys-strip-card-head">
            <button
              type="button"
              className="inline-flex min-w-0 items-center gap-1.5 text-left"
              onClick={toggle}
              aria-expanded={open}
            >
              <span
                className="ccem-sys-status-dot"
                style={{ background: receiptStatusDotColor(parsed.status) }}
                aria-hidden="true"
              />
              <span
                className="truncate font-medium"
                style={{ color: 'var(--ccem-sys-fg-secondary)' }}
              >
                {parsed.headline}
              </span>
              <span
                className="whitespace-nowrap text-[10.5px]"
                style={{ color: 'var(--ccem-sys-fg-faint)' }}
              >
                · {t('lead.msgLegacyTag')}
              </span>
            </button>

            {parsed.runtimeId && sessionLinks ? (
              <button
                type="button"
                className="ccem-sys-strip-link-btn"
                data-ccem-jump-runtime={parsed.runtimeId}
                onClick={() => {
                  void sessionLinks.openSession({ runtimeId: parsed.runtimeId! });
                }}
              >
                {t('lead.msgOpenShort')}
              </button>
            ) : null}

            <button
              type="button"
              className="ccem-sys-strip-chevron"
              aria-label={t('lead.msgToggleCard')}
              aria-expanded={open}
              onClick={toggle}
            >
              <ChevronDown className="h-3 w-3" />
            </button>
          </div>

          {hasRenderedBody ? (
            <div className="ccem-sys-body-grid" aria-hidden={!open}>
              <div className="ccem-sys-body-clip">
                <div className="ccem-sys-body">
                  {parsed.runtimeId ? (
                    <div className="ccem-sys-meta-grid" style={{ marginBottom: 8, paddingBottom: 8 }}>
                      <span className="inline-flex items-center gap-1 min-w-0">
                        <span style={{ color: 'var(--ccem-sys-fg-faint)' }}>
                          {parsed.restoredFromClientMessageId
                            ? t('lead.msgMetaRestoredSessionId')
                            : t('lead.msgMetaSessionId')}
                        </span>
                        <CopySessionIdButton value={parsed.runtimeId} />
                      </span>
                    </div>
                  ) : null}
                  <div>
                    {t('lead.msgLegacyRawLabel')}
                    <code className="rounded px-1.5 py-0.5 font-mono text-[11.5px] bg-[var(--workspace-reading-inline-bg)] border border-[var(--workspace-reading-inline-border)] text-[var(--workspace-reading-inline-text)]">
                      {parsed.rawText}
                    </code>
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </div>
        <div className="ccem-sys-strip-hairline" data-side="right" aria-hidden="true" />
      </div>
    </div>
  );
}

function PauseAutoWakeStrip({ parsed }: { parsed: CcemPauseAutoWakeMessage }) {
  const { t } = useLocale();
  const sessionLinks = useWorkspaceSessionLinks();

  return (
    <div className="ccem-sys-strip-row" data-ccem-system-strip="pause_auto_wake">
      <div className="ccem-sys-strip-line-wrap">
        <div className="ccem-sys-strip-hairline" data-side="left" aria-hidden="true" />
        <div className="ccem-sys-strip-pill" role="status">
          <span
            className="inline-flex shrink-0 items-center"
            style={{ color: 'var(--ccem-sys-interrupted-dot)' }}
            aria-hidden="true"
          >
            <Bell className="h-3 w-3" />
          </span>
          <span className="font-medium" style={{ color: 'var(--ccem-sys-fg-secondary)' }}>
            {t('lead.msgPauseAutoWakeTitle')}
          </span>
          <span style={{ color: 'var(--ccem-sys-fg-faint)', opacity: 0.55 }} aria-hidden="true">·</span>
          <span>{t('lead.msgPauseAutoWakeDetail', { count: parsed.streak })}</span>
          {sessionLinks ? (
            <button
              type="button"
              className="ccem-sys-strip-link-btn"
              data-ccem-jump-runtime={parsed.sourceRuntimeId}
              onClick={() => {
                void sessionLinks.openSession({ runtimeId: parsed.sourceRuntimeId });
              }}
            >
              {t('lead.msgLatestSession')}
            </button>
          ) : null}
        </div>
        <div className="ccem-sys-strip-hairline" data-side="right" aria-hidden="true" />
      </div>
    </div>
  );
}

function ReceiptUndeliveredStrip({ parsed }: { parsed: CcemReceiptUndeliveredMessage }) {
  const { t } = useLocale();
  const sessionLinks = useWorkspaceSessionLinks();

  const detailText = useMemo(() => {
    if (parsed.targetStatus === 'stopped') {
      return t('lead.msgUndeliveredStopped');
    }
    if (parsed.error.startsWith('REPORT_TARGET_NOT_FOUND:')) {
      return t('lead.msgUndeliveredNotFound');
    }
    return parsed.error;
  }, [parsed.error, parsed.targetStatus, t]);

  return (
    <div className="ccem-sys-strip-row" data-ccem-system-strip="receipt_undelivered">
      <div className="ccem-sys-strip-line-wrap">
        <div className="ccem-sys-strip-hairline" data-side="left" aria-hidden="true" />
        <div className="ccem-sys-strip-pill" role="status" title={parsed.error}>
          <span
            className="inline-flex shrink-0 items-center"
            style={{ color: 'var(--ccem-sys-failed-dot)' }}
            aria-hidden="true"
          >
            <AlertCircle className="h-3 w-3" />
          </span>
          <span className="font-medium" style={{ color: 'var(--ccem-sys-fg-secondary)' }}>
            {t('lead.msgUndeliveredTitle')}
          </span>
          <span style={{ color: 'var(--ccem-sys-fg-faint)', opacity: 0.55 }} aria-hidden="true">·</span>
          <span>{detailText}</span>
          {parsed.targetRuntimeId && sessionLinks ? (
            <button
              type="button"
              className="ccem-sys-strip-link-btn"
              data-ccem-jump-runtime={parsed.targetRuntimeId}
              onClick={() => {
                void sessionLinks.openSession({ runtimeId: parsed.targetRuntimeId! });
              }}
            >
              {t('lead.msgViewTarget')}
            </button>
          ) : null}
        </div>
        <div className="ccem-sys-strip-hairline" data-side="right" aria-hidden="true" />
      </div>
    </div>
  );
}

function CcemSystemMessageCardComponent({
  parsed,
  timestamp,
  renderUserPrompt,
}: CcemSystemMessageCardProps) {
  switch (parsed.kind) {
    case 'receipt':
      return <ReceiptCard parsed={parsed} timestamp={timestamp} />;
    case 'settings_change':
      return <SettingsChangeCard parsed={parsed} timestamp={timestamp} />;
    case 'handover':
      return (
        <HandoverCard
          parsed={parsed}
          timestamp={timestamp}
          renderUserPrompt={renderUserPrompt}
        />
      );
    case 'legacy_receipt':
      return <LegacyReceiptStrip parsed={parsed} />;
    case 'pause_auto_wake':
      return <PauseAutoWakeStrip parsed={parsed} />;
    case 'receipt_undelivered':
      return <ReceiptUndeliveredStrip parsed={parsed} />;
    case 'team':
      return <TeamMessageCard parsed={parsed} timeLabel={formatShortTime(timestamp)} />;
    case 'merged_batch':
      return (
        <div className="space-y-3.5" data-ccem-merged-batch>
          {parsed.items.map((item, idx) =>
            item.kind === 'system' ? (
              <CcemSystemMessageCard
                key={`batch-sys-${idx}`}
                parsed={item.parsed}
                timestamp={timestamp}
                renderUserPrompt={renderUserPrompt}
              />
            ) : renderUserPrompt ? (
              <div key={`batch-user-${idx}`} data-ccem-merged-user-prompt>
                {renderUserPrompt(item.text)}
              </div>
            ) : null,
          )}
        </div>
      );
  }
}

export const CcemSystemMessageCard = memo(CcemSystemMessageCardComponent);
