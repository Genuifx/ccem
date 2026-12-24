import { startTransition, useCallback, useState } from 'react';
import { MarkdownRenderer } from '@/components/history/MarkdownRenderer';
import { ChevronDown } from '@/lib/lucide-react';
import { useLocale } from '@/locales';
import type { CcemTeamMessage } from './teamMessageParser';

const TONE_BY_OUTCOME: Record<string, string> = {
  完成: 'completed',
  失败: 'failed',
  被中断: 'interrupted',
};

const LABEL: Record<CcemTeamMessage['variant'], string> = {
  summary: 'team.msgSummary',
  message: 'team.msgMessage',
  ready: 'team.msgReady',
  member_brief: 'team.msgBrief',
  worker_brief: 'team.msgBrief',
};

/** A swarm's summary, a team message, or the brief a member started from. */
export function TeamMessageCard({ parsed, timeLabel }: { parsed: CcemTeamMessage; timeLabel: string | null }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [rendered, setRendered] = useState(false);
  const toggle = useCallback(() => {
    if (!rendered) startTransition(() => setRendered(true));
    setOpen((current) => !current);
  }, [rendered]);

  const label = t(LABEL[parsed.variant]);
  const who = parsed.who ?? (parsed.variant === 'message' ? t('team.lead') : null);

  return (
    <article className="ccem-sys-card" data-ccem-system-card="team" data-team-variant={parsed.variant} data-open={open ? 'true' : 'false'}>
      <div className="ccem-sys-header">
        <div className="ccem-sys-main-row">
          <button type="button" className="ccem-sys-trigger" onClick={toggle} aria-expanded={open}>
            <span className="ccem-sys-status-tag" data-tone={parsed.tone === 'neutral' ? undefined : parsed.tone}>
              {parsed.tone === 'neutral' ? null : <span className="ccem-sys-status-dot" aria-hidden="true" />}
              {label}
            </span>
            <span className="ccem-sys-title" title={who ?? parsed.team}>{who ?? parsed.team}</span>
            {who ? (
              <span className="ccem-sys-meta-inline">
                <span className="ccem-sys-meta-sep" aria-hidden="true">·</span>
                <span>{parsed.team}</span>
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
        <button type="button" className="ccem-sys-preview" onClick={toggle}>{parsed.headline}</button>
      </div>
      {rendered ? (
        <div className="ccem-sys-body-grid" aria-hidden={!open}>
          <div className="ccem-sys-body-clip">
            <div className="ccem-sys-body">
              <div className="max-h-[320px] overflow-y-auto pr-1 text-[13px] leading-[1.68] text-foreground">
                {parsed.body ? <MarkdownRenderer content={parsed.body} codeTone="reading" /> : null}
                {parsed.entries.map((entry) => (
                  <section key={entry.id} className="border-t border-[var(--ccem-sys-card-divider)] py-2.5 first:border-t-0 first:pt-0">
                    <h5 className="flex items-center gap-2 text-[13px] font-medium">
                      <span className="ccem-sys-status-tag" data-tone={TONE_BY_OUTCOME[entry.outcome]}>{entry.outcome}</span>
                      <span className="min-w-0 flex-1">{entry.title}</span>
                    </h5>
                    {entry.reply ? (
                      <div className="mt-1.5"><MarkdownRenderer content={entry.reply} codeTone="reading" /></div>
                    ) : null}
                  </section>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </article>
  );
}
