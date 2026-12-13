import { useRef, useState, type MouseEvent } from 'react';
import { toast } from 'sonner';
import { LeadAvatar } from '@/components/lead/LeadAvatar';
import { avatarNameKey, leadDisplayName, nameToStore } from '@/components/lead/leadAvatars';
import { LeadPanel, type ShowLeadOptions } from '@/components/lead/LeadPanel';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { updateLead } from '@/lib/lead-ipc';
import type { WorkspaceSessionDecoration } from '@/components/workspace/useWorkspaceSessionDecorations';
import type { HistorySessionItem } from '@/features/conversations/types';
import { Settings2 } from '@/lib/lucide-react';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import type { LeadEntry } from '@/store';

export interface LeadRowModel {
  lead: LeadEntry;
  /** The lead's sidebar item while its session is live; drives the status ring. */
  session: HistorySessionItem | null;
  decoration?: WorkspaceSessionDecoration;
  selected: boolean;
}

interface LeadRowsProps {
  rows: LeadRowModel[];
  /** Opens a lead's own session; only called while it has one. */
  onOpen: (row: LeadRowModel) => void;
  onOpenSessionLink: (link: string) => void;
}

/** The leads, pinned atop the workspace sidebar apart from every other session. */
export function LeadRows({ rows, onOpen, onOpenSessionLink }: LeadRowsProps) {
  // One popover at a time; a lead just added gets it as soon as its row exists.
  const [openLeadId, setOpenLeadId] = useState<string | null>(null);
  // The lead just added: its popover opens with the name field ready.
  const [namingLeadId, setNamingLeadId] = useState<string | null>(null);
  const showLead = (leadId: string | null, options?: ShowLeadOptions) => {
    setOpenLeadId(leadId);
    setNamingLeadId(options?.naming ? leadId : null);
  };
  return (
    <div className="flex flex-col gap-px" data-testid="lead-rows">
      {rows.map((row) => (
        <LeadRow
          key={row.lead.id}
          row={row}
          canRemove={rows.length > 1}
          panelOpen={openLeadId === row.lead.id}
          startNaming={namingLeadId === row.lead.id}
          onPanelOpenChange={(open) => {
            setOpenLeadId((current) => (open ? row.lead.id : current === row.lead.id ? null : current));
            if (!open) setNamingLeadId((current) => (current === row.lead.id ? null : current));
          }}
          onShowLead={showLead}
          onOpen={() => onOpen(row)}
          onOpenSessionLink={onOpenSessionLink}
        />
      ))}
    </div>
  );
}

interface LeadRowProps {
  row: LeadRowModel;
  canRemove: boolean;
  panelOpen: boolean;
  startNaming: boolean;
  onPanelOpenChange: (open: boolean) => void;
  onShowLead: (leadId: string | null, options?: ShowLeadOptions) => void;
  onOpen: () => void;
  onOpenSessionLink: (link: string) => void;
}

function LeadRow({
  row,
  canRemove,
  panelOpen,
  startNaming,
  onPanelOpenChange,
  onShowLead,
  onOpen,
  onOpenSessionLink,
}: LeadRowProps) {
  const { t } = useLocale();
  const { lead, decoration, selected } = row;
  const rowRef = useRef<HTMLDivElement>(null);
  // Double-click renames in place, as session rows do; null when not renaming.
  const [renameDraft, setRenameDraft] = useState<string | null>(null);
  const renaming = useRef(false);
  const name = leadDisplayName(lead, t);
  const started = lead.link !== null;
  const working = decoration?.visualState === 'processing';
  const needsYou = decoration?.visualState === 'attention';

  const startRename = () => {
    onPanelOpenChange(false);
    renaming.current = true;
    setRenameDraft(lead.name);
  };

  // Enter and blur both land here; only the first one counts.
  const finishRename = (save: boolean) => {
    if (!renaming.current) return;
    renaming.current = false;
    const typed = renameDraft ?? '';
    setRenameDraft(null);
    const next = nameToStore(typed, lead.avatar, t);
    if (!save || next === lead.name) return;
    updateLead(lead.id, { name: next }).catch((error: unknown) => {
      toast.error(error instanceof Error ? error.message : String(error));
    });
  };

  // A started lead's row is its session; before the first start it opens the setup.
  const activate = (event?: MouseEvent) => {
    // The second click of a double-click belongs to renaming.
    if (event && event.detail > 1) return;
    if (started) {
      onPanelOpenChange(false);
      onOpen();
    } else {
      onPanelOpenChange(!panelOpen);
    }
  };

  return (
    <Popover open={panelOpen} onOpenChange={onPanelOpenChange}>
      <PopoverAnchor asChild>
        <div
          ref={rowRef}
          role="button"
          tabIndex={0}
          data-testid="lead-row"
          data-lead-id={lead.id}
          aria-current={selected ? 'true' : undefined}
          title={started ? t('lead.entryOpen', { name }) : t('lead.entryStart', { name })}
          onClick={activate}
          onDoubleClick={startRename}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget) return;
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              activate();
            }
          }}
          className={cn(
            'mx-0.5 flex items-center gap-2 rounded-lg py-1.5 pl-1.5 pr-1 text-left outline-none',
            'transition-colors duration-150 focus-visible:ring-1 focus-visible:ring-primary/30',
            selected ? 'bg-primary/[0.08] text-primary' : 'text-foreground hover:bg-muted/50',
          )}
        >
          <span className="relative inline-flex h-6 w-6 shrink-0 items-center justify-center">
            <LeadAvatar
              avatar={lead.avatar}
              className={cn('h-6 w-6 transition-opacity', !started && 'opacity-55 grayscale-[40%]')}
            />
            {working && (
              <span
                aria-hidden
                data-testid="lead-row-working"
                className="pointer-events-none absolute -inset-[3px] animate-spin rounded-full border-[1.5px] border-primary/80 border-b-transparent border-l-transparent"
              />
            )}
            {needsYou && !working && (
              <span
                aria-hidden
                className="absolute -bottom-px -right-px h-2 w-2 rounded-full bg-warning ring-[1.5px] ring-background"
              />
            )}
          </span>
          {renameDraft !== null ? (
            <input
              autoFocus
              data-testid="lead-row-name"
              aria-label={t('lead.name')}
              value={renameDraft}
              placeholder={t(avatarNameKey(lead.avatar))}
              maxLength={24}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setRenameDraft(event.target.value)}
              onClick={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') finishRename(true);
                if (event.key === 'Escape') finishRename(false);
              }}
              onBlur={() => finishRename(true)}
              className="h-5 min-w-0 flex-1 border-b border-primary/40 bg-transparent text-sm font-medium leading-tight text-foreground outline-none placeholder:font-normal placeholder:text-muted-foreground"
            />
          ) : (
            <span className="min-w-0 flex-1 truncate text-sm font-medium leading-tight">{name}</span>
          )}
          {!started && <span className="shrink-0 text-[11px] text-muted-foreground">{t('lead.entryNone')}</span>}
          {lead.openAsks > 0 && (
            <button
              type="button"
              data-testid="lead-row-asks"
              aria-label={t('lead.entryAsks', { count: lead.openAsks })}
              title={t('lead.entryAsks', { count: lead.openAsks })}
              onClick={(event) => {
                event.stopPropagation();
                onPanelOpenChange(true);
              }}
              onDoubleClick={(event) => event.stopPropagation()}
              className="min-w-[18px] shrink-0 rounded-full bg-primary px-1.5 text-center text-[11px] font-medium leading-[18px] text-primary-foreground hover:bg-primary/90"
            >
              {lead.openAsks}
            </button>
          )}
          <button
            type="button"
            data-testid="lead-row-settings"
            aria-label={t('lead.settings', { name })}
            aria-expanded={panelOpen}
            title={t('lead.settings', { name })}
            onClick={(event) => {
              event.stopPropagation();
              onPanelOpenChange(!panelOpen);
            }}
            onDoubleClick={(event) => event.stopPropagation()}
            className={cn(
              'flex h-6 w-6 shrink-0 items-center justify-center rounded-lg transition-colors',
              panelOpen ? 'bg-foreground/[0.07] text-foreground' : 'text-muted-foreground/70 hover:bg-foreground/[0.06] hover:text-foreground',
            )}
          >
            <Settings2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </PopoverAnchor>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={10}
        collisionPadding={12}
        className="max-h-[var(--radix-popover-content-available-height)] w-[22rem] overflow-y-auto rounded-xl border-border/50 bg-popover p-0 shadow-dialog"
        // Autofocus would leave the restart button one Enter away.
        onOpenAutoFocus={(event) => event.preventDefault()}
        // The row's own controls toggle the panel; outside-click dismissal must not race them.
        onInteractOutside={(event) => {
          if (rowRef.current?.contains(event.target as Node)) event.preventDefault();
        }}
      >
        <LeadPanel
          leadId={lead.id}
          canRemove={canRemove}
          startNaming={startNaming}
          onShowLead={onShowLead}
          onOpenSessionLink={(target) => {
            onPanelOpenChange(false);
            onOpenSessionLink(target);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
