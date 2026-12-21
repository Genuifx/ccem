import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import { LeadAskCard } from '@/components/lead/LeadAskCard';
import { LeadAvatar } from '@/components/lead/LeadAvatar';
import { leadDisplayName } from '@/components/lead/leadAvatars';
import { useLeadHero } from '@/components/lead/leadHero';
import { leadEntriesFromOverview } from '@/components/lead/leadSidebar';
import { answerLeadAsk, dismissLeadAsk, getLeadOverview } from '@/lib/lead-ipc';
import { CheckCircle2 } from '@/lib/lucide-react';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import { useAppStore } from '@/store';
import { LEAD_CHANGED_EVENT, type LeadAsk, type LeadView } from '@/types/lead';

const REFRESH_MS = 5000;
// Matches the card's collapse transition below.
const LEAVE_MS = 280;
// How long "all done" shows before the popover closes itself.
const DONE_MS = 900;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface LeadAsksPanelProps {
  leadId: string;
  /** Opens the session an ask came from. */
  onOpenSessionLink: (link: string) => void;
  /** Nothing is left to follow up: the popover may close. */
  onDone: () => void;
  /** The row's name and avatar, shown before the overview arrives. */
  preview: { name: string; avatar: string };
}

/** Popover body for a lead's open asks: one card each, handled cards fold away. */
export function LeadAsksPanel({ leadId, onOpenSessionLink, onDone, preview }: LeadAsksPanelProps) {
  const { t } = useLocale();
  const avatarHero = useLeadHero('avatar');
  const nameHero = useLeadHero('name');
  const setLeads = useAppStore((state) => state.setLeads);
  const [view, setView] = useState<LeadView | null>(null);
  // What is on screen; it lags the overview while a handled card folds away.
  const [asks, setAsks] = useState<LeadAsk[] | null>(null);
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const latest = useRef<LeadAsk[] | null>(null);
  const leavingRef = useRef(leaving);
  leavingRef.current = leaving;

  const refresh = useCallback(async () => {
    try {
      const overview = await getLeadOverview();
      setLeads(leadEntriesFromOverview(overview));
      const next = overview.leads.find((entry) => entry.id === leadId);
      if (!next) return;
      setView(next);
      latest.current = next.asks;
      // Swapping the list mid-fold would cut the animation short.
      if (leavingRef.current.size === 0) setAsks(next.asks);
    } catch (error) {
      toast.error(errorText(error));
    }
  }, [leadId, setLeads]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    const unlisten = listen(LEAD_CHANGED_EVENT, () => void refresh());
    return () => {
      window.clearInterval(timer);
      void unlisten.then((stop) => stop());
    };
  }, [refresh]);

  const lead = view ? { name: leadDisplayName(view, t), avatar: view.avatar } : preview;
  const empty = asks !== null && asks.length === 0;
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  useEffect(() => {
    if (!empty) return;
    const timer = window.setTimeout(() => doneRef.current(), DONE_MS);
    return () => window.clearTimeout(timer);
  }, [empty]);

  const fold = (id: string) => {
    const next = new Set(leavingRef.current).add(id);
    leavingRef.current = next;
    setLeaving(next);
    window.setTimeout(() => {
      const next = new Set(leavingRef.current);
      next.delete(id);
      leavingRef.current = next;
      setLeaving(next);
      // The overview may not have caught up yet: never bring the folded card back.
      if (next.size === 0 && latest.current) setAsks(latest.current.filter((ask) => ask.id !== id));
    }, LEAVE_MS);
  };

  const settle = async (id: string, action: () => Promise<void>) => {
    try {
      await action();
      fold(id);
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  return (
    <div data-testid="lead-asks-panel" data-lead-id={leadId}>
      {/* Laid out like the row it grows from: avatar and name fly in, the title joins them. */}
      <header className="flex items-center gap-2 px-4 pb-2.5 pt-3.5">
        <span ref={avatarHero} className="flex shrink-0">
          <LeadAvatar avatar={lead.avatar} className="h-6 w-6" />
        </span>
        <h2 className="flex min-w-0 flex-1 items-baseline gap-1.5 text-sm leading-tight">
          <span ref={nameHero} className="min-w-0 truncate font-semibold text-foreground">{lead.name}</span>
          <span className="shrink-0 text-[12px] text-muted-foreground animate-in fade-in-0 slide-in-from-left-1 duration-300 [animation-delay:120ms] fill-mode-both motion-reduce:animate-none">
            {t('lead.asksTitle')}
          </span>
        </h2>
        {asks && asks.length > 0 && (
          <span
            key={asks.length}
            className="min-w-[20px] rounded-full bg-primary/10 px-1.5 text-center text-[11px] font-semibold leading-5 text-primary animate-in zoom-in-50 fade-in-0 duration-300 motion-reduce:animate-none"
          >
            {asks.length - leaving.size}
          </span>
        )}
      </header>

      {asks === null ? (
        <div className="px-4 pb-4 text-xs text-muted-foreground">{t('common.loading')}</div>
      ) : empty ? (
        <div
          className="flex flex-col items-center gap-2 px-4 pb-6 pt-3 text-xs text-muted-foreground animate-in fade-in-0 zoom-in-90 duration-300 motion-reduce:animate-none"
          data-testid="lead-asks-done"
        >
          <CheckCircle2 className="h-7 w-7 text-success" />
          {t('lead.asksDone')}
        </div>
      ) : (
        // Clips the cards while they rise in: past the bottom they would flash a scrollbar on the popover.
        <div className="space-y-2 overflow-hidden px-3 pb-3">
          {asks.map((ask, index) => (
            // Folding to 0fr collapses the card's height smoothly, with no measuring.
            <div
              key={ask.id}
              className={cn(
                'grid transition-[grid-template-rows,opacity,transform,margin] duration-[280ms] [transition-timing-function:cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none',
                leaving.has(ask.id) ? '!mt-0 grid-rows-[0fr] scale-[0.97] opacity-0' : 'grid-rows-[1fr] opacity-100',
              )}
            >
              <div
                className="min-h-0 overflow-hidden fill-mode-both animate-in fade-in-0 slide-in-from-bottom-2 duration-300 motion-reduce:animate-none"
                style={{ animationDelay: `${Math.min(index, 5) * 45}ms` }}
              >
                <LeadAskCard
                  ask={ask}
                  leadName={lead.name}
                  onAnswer={(id, text) => settle(id, () => answerLeadAsk(id, text))}
                  onDismiss={(id) => settle(id, () => dismissLeadAsk(id))}
                  onOpenSource={onOpenSessionLink}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
