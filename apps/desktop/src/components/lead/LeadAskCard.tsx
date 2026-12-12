import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Send, X } from '@/lib/lucide-react';
import { formatRelativeTime } from '@/lib/utils';
import { useLocale } from '@/locales';
import type { LeadAsk } from '@/types/lead';

interface LeadAskCardProps {
  ask: LeadAsk;
  /** Shown as the source when the lead itself asked. */
  leadName: string;
  onAnswer: (id: string, text: string) => Promise<void>;
  onDismiss: (id: string) => Promise<void>;
  onOpenSource: (link: string) => void;
}

export function LeadAskCard({ ask, leadName, onAnswer, onDismiss, onOpenSource }: LeadAskCardProps) {
  const { t } = useLocale();
  const [reply, setReply] = useState('');
  const [pending, setPending] = useState(false);
  const source = ask.fromLead ? leadName : (ask.source?.title ?? ask.runtimeId);

  const run = async (action: () => Promise<void>) => {
    setPending(true);
    try {
      await action();
    } finally {
      setPending(false);
    }
  };

  return (
    <article className="rounded-xl border border-border/40 bg-foreground/[0.025] px-3 py-2.5" data-testid="lead-ask">
      <header className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-semibold leading-snug text-foreground">{ask.title}</h3>
          <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
            {ask.source && !ask.fromLead ? (
              <button
                type="button"
                className="underline-offset-2 hover:text-foreground hover:underline"
                onClick={() => onOpenSource(ask.source!.link)}
              >
                {source}
              </button>
            ) : source}
            {' · '}
            {formatRelativeTime(ask.createdAt, t)}
          </div>
        </div>
        <button
          type="button"
          aria-label={t('lead.dismiss')}
          title={t('lead.dismiss')}
          disabled={pending}
          onClick={() => void run(() => onDismiss(ask.id))}
          className="-mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-50"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </header>
      {ask.body && (
        <p className="mt-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-foreground/90">
          {ask.body}
        </p>
      )}
      {ask.options.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {ask.options.map((option) => (
            <Button
              key={option}
              size="sm"
              variant="outline"
              className="h-7 rounded-full px-3 text-xs"
              disabled={pending}
              onClick={() => void run(() => onAnswer(ask.id, option))}
            >
              {option}
            </Button>
          ))}
        </div>
      )}
      <form
        className="mt-2 flex items-end gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (reply.trim()) void run(async () => { await onAnswer(ask.id, reply); setReply(''); });
        }}
      >
        <Textarea
          value={reply}
          rows={1}
          disabled={pending}
          placeholder={t('lead.replyPlaceholder')}
          aria-label={t('lead.replyLabel', { title: ask.title })}
          className="min-h-8 flex-1 resize-none rounded-lg py-1.5 text-xs"
          onChange={(event) => setReply(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <Button
          type="submit"
          size="icon"
          className="h-8 w-8 shrink-0 rounded-lg"
          aria-label={t('lead.reply')}
          title={t('lead.reply')}
          disabled={pending || !reply.trim()}
        >
          <Send className="h-3.5 w-3.5" />
        </Button>
      </form>
    </article>
  );
}
