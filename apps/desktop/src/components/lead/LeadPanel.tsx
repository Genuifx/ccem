import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import { AgentChoiceEditor } from '@/components/lead/AgentChoiceEditor';
import { LeadAvatar } from '@/components/lead/LeadAvatar';
import { useLeadHero } from '@/components/lead/leadHero';
import {
  avatarNameKey,
  LEAD_AVATARS,
  leadAvatarKey,
  leadDisplayName,
  nameToStore,
  pickNewAvatar,
} from '@/components/lead/leadAvatars';
import {
  choiceLabel,
  leadDiffersFromChoice,
  sameSettings,
  sessionModelLabel,
  sessionTone,
  type LeadEnvironmentOption,
  type SessionTone,
} from '@/components/lead/leadModel';
import { LeadProjectList } from '@/components/lead/LeadProjectList';
import { leadEntriesFromOverview } from '@/components/lead/leadSidebar';
import { LEAD_QUIET_BUTTON, LEAD_SECTION_TITLE } from '@/components/lead/leadStyles';
import { LeadWorkerModels } from '@/components/lead/LeadWorkerModels';
import { resolveEnvironmentIconHint } from '@/components/workspace/sessionTreeIcons';
import { Button } from '@/components/ui/button';
import { listAgyModels, type AgyModelCatalogItem } from '@/lib/agy-runtime';
import { filterRuntimeEnvironments } from '@/lib/enabledEnvironments';
import {
  createLead,
  getLeadOverview,
  listCodexModels,
  removeLead,
  saveLeadSettings,
  startLead,
  updateLead,
} from '@/lib/lead-ipc';
import { Pencil, Plus } from '@/lib/lucide-react';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import { useAppStore } from '@/store';
import {
  LEAD_CHANGED_EVENT,
  type CodexModelOption,
  type LeadOverview,
  type LeadSettings,
  type LeadWorkerRole,
} from '@/types/lead';

// The lead's status and new asks change without a lead event; keep them fresh while open.
const REFRESH_MS = 5000;
const WORKER_ROLES: LeadWorkerRole[] = ['implementers', 'reviewers'];
const TONES: Record<SessionTone, { className: string; dotClassName: string; labelKey: string }> = {
  running: { className: 'text-primary', dotClassName: 'bg-primary animate-pulse', labelKey: 'lead.statusRunning' },
  waiting: { className: 'text-warning', dotClassName: 'bg-warning', labelKey: 'lead.statusWaiting' },
  idle: { className: 'text-muted-foreground', dotClassName: 'bg-success', labelKey: 'lead.statusIdle' },
  stopped: { className: 'text-muted-foreground', dotClassName: 'bg-muted-foreground/50', labelKey: 'lead.statusStopped' },
  error: { className: 'text-destructive', dotClassName: 'bg-destructive', labelKey: 'lead.statusError' },
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `roster` covers name and avatar changes, which leave the draft alone. */
type Busy = 'start' | 'save' | 'remove' | 'roster';

/** The edits closing the popover saves, with the toasts to show for it. */
interface CloseSave {
  settings: LeadSettings;
  saved: string;
  told: string;
}

export interface ShowLeadOptions {
  /** Open with the name being typed: a lead just added. */
  naming?: boolean;
}

interface LeadPanelProps {
  leadId: string;
  /** The last lead cannot be removed. */
  canRemove: boolean;
  /** Start with the name field open, for a lead just added. */
  startNaming?: boolean;
  /** Moves the popover to another lead's row, or closes it with null. */
  onShowLead: (leadId: string | null, options?: ShowLeadOptions) => void;
  /** Opens a session: the lead after a start, or the session an ask came from. */
  onOpenSessionLink: (link: string) => void;
  /** The row's name and avatar: the header shows them while the overview loads. */
  preview?: { name: string; avatar: string };
}

/** Popover body of a lead's row: who it is and who does which job. Its asks have their own popover. */
export function LeadPanel({ leadId, canRemove, startNaming = false, onShowLead, onOpenSessionLink, preview }: LeadPanelProps) {
  const { t } = useLocale();
  const avatarHero = useLeadHero('avatar');
  const nameHero = useLeadHero('name');
  const environments = useAppStore((state) => state.environments);
  const enabledEnvironments = useAppStore((state) => state.enabledEnvironments);
  const setLeads = useAppStore((state) => state.setLeads);
  const [overview, setOverview] = useState<LeadOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // The user's unsaved edits; null shows the saved settings as they are now.
  const [draft, setDraft] = useState<LeadSettings | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [agyModels, setAgyModels] = useState<AgyModelCatalogItem[]>([]);
  const [codexModels, setCodexModels] = useState<CodexModelOption[]>([]);
  const [pickingAvatar, setPickingAvatar] = useState(false);
  // The lead's own name while it is being typed (empty: called after its avatar); null when not editing.
  const [nameDraft, setNameDraft] = useState<string | null>(startNaming ? '' : null);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const catalogState = useRef<'idle' | 'loading' | 'done'>('idle');
  const skipNameCommit = useRef(false);
  // What closing the popover saves: the unsaved edits, unless a save, start or removal already took them.
  const closeSave = useRef<CloseSave | null>(null);

  // Closing keeps the edits: the popover unmounts once closed, so save on the way out.
  useEffect(() => () => {
    const pending = closeSave.current;
    if (!pending) return;
    saveLeadSettings(leadId, pending.settings)
      .then((result) => toast.success(result.notified ? pending.told : pending.saved))
      .catch((error: unknown) => toast.error(errorText(error)));
  }, [leadId]);

  const refresh = useCallback(async (resetDraft = false) => {
    try {
      const next = await getLeadOverview();
      setOverview(next);
      setLeads(leadEntriesFromOverview(next));
      setLoadError(null);
      if (resetDraft) setDraft(null);
      return next;
    } catch (error) {
      setLoadError(errorText(error));
      return null;
    }
  }, [leadId, setLeads]);

  // The first `agy models` run can fail or come back empty before its cache
  // exists: retry on each refresh tick until a catalog arrives.
  const loadCatalog = useCallback(() => {
    if (catalogState.current !== 'idle') return;
    catalogState.current = 'loading';
    listAgyModels()
      .then((catalog) => {
        if (catalog.models.length === 0) {
          catalogState.current = 'idle';
          return;
        }
        catalogState.current = 'done';
        setAgyModels(catalog.models);
      })
      .catch(() => {
        catalogState.current = 'idle';
      });
  }, []);

  // Codex's list is a local file: read it once per open popover.
  useEffect(() => {
    let live = true;
    listCodexModels()
      .then((models) => {
        if (live) setCodexModels(models);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const tick = () => {
      void refresh();
      loadCatalog();
    };
    tick();
    const timer = window.setInterval(tick, REFRESH_MS);
    const unlisten = listen(LEAD_CHANGED_EVENT, () => void refresh());
    return () => {
      window.clearInterval(timer);
      void unlisten.then((stop) => stop());
    };
  }, [refresh, loadCatalog]);

  const view = overview?.leads.find((lead) => lead.id === leadId) ?? null;
  if (!overview || !view) {
    return (
      <div data-testid="lead-panel">
        {preview && (
          // The real header's layout, so the hero lands where it will stay.
          <header className="flex items-center gap-3 px-4 pb-3.5 pt-4">
            <span ref={avatarHero} className="flex shrink-0">
              <LeadAvatar avatar={preview.avatar} className="h-11 w-11" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="-ml-1.5 flex h-7 items-center px-1.5 text-[15px] font-semibold text-foreground">
                <span ref={nameHero} className="truncate">{preview.name}</span>
              </div>
              <div className="mt-0.5 h-[17px]" />
            </div>
          </header>
        )}
        <div className="border-t border-border/40 px-4 py-3.5 text-xs text-muted-foreground">
        {loadError ? (
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 text-destructive">{loadError}</span>
            <Button size="sm" variant="outline" className="h-7 rounded-full px-3 text-xs" onClick={() => void refresh()}>
              {t('common.retry')}
            </Button>
          </div>
        ) : t('common.loading')}
        </div>
      </div>
    );
  }

  const name = leadDisplayName(view, t);
  const settings = draft ?? view.settings;
  const dirty = !sameSettings(settings, view.settings);
  const lead = view.lead;
  const swap = lead ? leadDiffersFromChoice(lead, settings.lead) : false;
  const tone = lead ? TONES[sessionTone(lead.status, lead.isActive)] : null;
  // The environments the user enabled, as other model pickers list them; a picked one stays listed.
  const pickedEnvs = [settings.lead, ...(settings.implementers ?? []), ...(settings.reviewers ?? [])]
    .flatMap((choice) => (choice.provider === 'claude' && choice.envName ? [choice.envName] : []));
  const envOptions: LeadEnvironmentOption[] = filterRuntimeEnvironments(environments, enabledEnvironments, {
    currentEnv: pickedEnvs,
  }).map((env) => ({ name: env.name, iconHint: resolveEnvironmentIconHint(env) }));
  // A rename or avatar change in flight leaves the draft for the close to save.
  closeSave.current = dirty && (busy === null || busy === 'roster')
    ? { settings, saved: t('lead.saved'), told: t('lead.savedAndTold', { name }) }
    : null;

  const run = async (kind: Busy, action: () => Promise<void>) => {
    // Saving, starting (which saves first) and removing settle the draft themselves.
    if (kind !== 'roster') closeSave.current = null;
    setBusy(kind);
    try {
      await action();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  const handleStart = () => run('start', async () => {
    // Unsaved choices apply to the lead being started.
    if (dirty) await saveLeadSettings(leadId, settings);
    const result = await startLead(leadId);
    if (result.warning) toast.warning(result.warning);
    else if (result.handedOver > 0) toast.success(t('lead.startedWithHandover', { name, count: result.handedOver }));
    else toast.success(t('lead.started', { name }));
    await refresh(true);
    onOpenSessionLink(result.link);
  });

  const handleSave = () => run('save', async () => {
    const result = await saveLeadSettings(leadId, settings);
    toast.success(result.notified ? t('lead.savedAndTold', { name }) : t('lead.saved'));
    await refresh(true);
  });

  const commitName = () => {
    const typed = nameDraft;
    setNameDraft(null);
    if (skipNameCommit.current || typed === null) {
      skipNameCommit.current = false;
      return;
    }
    const next = nameToStore(typed, view.avatar, t);
    if (next === view.name) return;
    void run('roster', async () => {
      await updateLead(leadId, { name: next });
      await refresh();
    });
  };

  const handleAvatar = (avatar: string) => {
    setPickingAvatar(false);
    if (avatar === leadAvatarKey(view.avatar)) return;
    void run('roster', async () => {
      await updateLead(leadId, { avatar });
      await refresh();
    });
  };

  const handleAdd = () => run('roster', async () => {
    const avatar = pickNewAvatar(overview.leads.map((entry) => entry.avatar));
    const created = await createLead(avatar);
    await refresh();
    onShowLead(created, { naming: true });
  });

  const handleRemove = () => run('remove', async () => {
    await removeLead(leadId);
    setConfirmingRemove(false);
    onShowLead(null);
    toast.success(t('lead.removed', { name }));
    await refresh();
  });

  return (
    <div data-testid="lead-panel" data-lead-id={leadId}>
      <header className="flex items-center gap-3 px-4 pb-3.5 pt-4">
        <button
          type="button"
          data-testid="lead-panel-avatar"
          aria-label={t('lead.changeAvatar')}
          aria-expanded={pickingAvatar}
          title={t('lead.changeAvatar')}
          disabled={busy !== null}
          onClick={() => setPickingAvatar((open) => !open)}
          className={cn(
            'shrink-0 rounded-full outline-none transition-[box-shadow,transform] duration-150 focus-visible:ring-2 focus-visible:ring-primary/40',
            pickingAvatar ? 'ring-2 ring-primary/50' : 'hover:scale-[1.04] hover:ring-2 hover:ring-border/70',
          )}
        >
          <span ref={avatarHero} className="flex">
            <LeadAvatar avatar={view.avatar} className="h-11 w-11" />
          </span>
        </button>
        <div className="min-w-0 flex-1">
          {nameDraft !== null ? (
            <input
              autoFocus
              data-testid="lead-panel-name"
              aria-label={t('lead.name')}
              value={nameDraft}
              placeholder={t(avatarNameKey(view.avatar))}
              maxLength={24}
              disabled={busy !== null}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setNameDraft(event.target.value)}
              onBlur={commitName}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
                if (event.key === 'Escape') {
                  // Escape also closes the popover; just drop the edit.
                  skipNameCommit.current = true;
                  event.currentTarget.blur();
                }
              }}
              className="-ml-1.5 h-7 w-full rounded-lg border border-primary/40 bg-background/60 px-1.5 text-[15px] font-semibold text-foreground outline-none ring-2 ring-primary/15 placeholder:font-normal placeholder:text-muted-foreground"
            />
          ) : (
            <button
              type="button"
              data-testid="lead-panel-rename"
              aria-label={t('lead.rename', { name })}
              title={t('lead.rename', { name })}
              disabled={busy !== null}
              onClick={() => setNameDraft(view.name)}
              className="group/name -ml-1.5 flex h-7 max-w-full items-center gap-1.5 rounded-lg px-1.5 text-[15px] font-semibold text-foreground outline-none transition-colors hover:bg-foreground/[0.05] focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              <span ref={nameHero} className="truncate">{name}</span>
              <Pencil className="h-3 w-3 shrink-0 text-muted-foreground/60 transition-colors group-hover/name:text-foreground" />
            </button>
          )}
          <div
            className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted-foreground"
            title={t('lead.notebook', { path: view.notebookDir })}
          >
            <span
              aria-hidden
              className={cn('h-1.5 w-1.5 shrink-0 rounded-full', tone ? tone.dotClassName : 'bg-muted-foreground/35')}
            />
            <span className="min-w-0 truncate">
              {lead && tone ? (
                <>
                  {/* Status first: truncation should cut the model, not the state. */}
                  <span className={tone.className}>{t(tone.labelKey)}</span>
                  {' · '}
                  {sessionModelLabel(lead, agyModels)}
                </>
              ) : t('lead.none')}
            </span>
          </div>
        </div>
        <Button
          size="sm"
          variant={lead && !swap ? 'outline' : 'default'}
          className="h-7 shrink-0 rounded-full px-3 text-xs"
          disabled={busy !== null}
          data-testid="lead-panel-start"
          title={lead
            ? (swap ? t('lead.swapHint', { model: choiceLabel(settings.lead, agyModels) }) : t('lead.restartHint'))
            : undefined}
          onClick={() => void handleStart()}
        >
          {lead ? (swap ? t('lead.swap') : t('lead.restart')) : t('lead.start')}
        </Button>
      </header>

      {pickingAvatar && (
        <div
          role="radiogroup"
          aria-label={t('lead.changeAvatar')}
          className="mx-4 mb-3.5 grid grid-cols-5 gap-1 rounded-xl bg-foreground/[0.03] p-2"
          data-testid="lead-avatar-picker"
        >
          {LEAD_AVATARS.map((avatar) => {
            const chosen = avatar === leadAvatarKey(view.avatar);
            return (
              <button
                key={avatar}
                type="button"
                role="radio"
                aria-checked={chosen}
                aria-label={t(avatarNameKey(avatar))}
                title={t(avatarNameKey(avatar))}
                onClick={() => handleAvatar(avatar)}
                className={cn(
                  'mx-auto flex h-11 w-11 items-center justify-center rounded-full outline-none transition-[box-shadow,transform] duration-150 focus-visible:ring-2 focus-visible:ring-primary/40',
                  chosen ? 'ring-2 ring-primary/60' : 'hover:scale-[1.06] hover:ring-2 hover:ring-border/70',
                )}
              >
                <LeadAvatar avatar={avatar} className="h-9 w-9" />
              </button>
            );
          })}
        </div>
      )}

      <div className="space-y-4 border-t border-border/40 px-4 pb-4 pt-3.5 animate-in fade-in-0 duration-300 motion-reduce:animate-none">
        <LeadProjectList
          projects={settings.projects ?? []}
          onChange={(projects) => setDraft({ ...settings, projects })}
          others={overview.leads
            .filter((entry) => entry.id !== leadId)
            .map((entry) => ({
              id: entry.id,
              name: leadDisplayName(entry, t),
              avatar: entry.avatar,
              projects: entry.settings.projects ?? [],
            }))}
          disabled={busy !== null}
        />

        <section aria-label={t('lead.roles')}>
          <div className={cn(LEAD_SECTION_TITLE, 'flex h-6 items-center pb-1')}>{t('lead.roles')}</div>
          {/* One grid for every role, so the labels share a column in any language. */}
          <div className="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5" data-testid="lead-roles">
            <AgentChoiceEditor
              label={t('lead.roleLead')}
              role={t('lead.roleLead')}
              value={settings.lead}
              onChange={(next) => setDraft({ ...settings, lead: next })}
              agyModels={agyModels}
              environments={envOptions}
              disabled={busy !== null}
            />
            {WORKER_ROLES.map((role) => (
              <LeadWorkerModels
                key={role}
                role={role}
                choices={settings[role] ?? []}
                onChange={(choices) => setDraft({ ...settings, [role]: choices })}
                agyModels={agyModels}
                codexModels={codexModels}
                environments={envOptions}
                disabled={busy !== null}
              />
            ))}
          </div>
        </section>
      </div>

      {dirty && (
        // Projects and roles save together, here or when the popover closes; the bar stays in reach while it scrolls.
        <div
          className="sticky bottom-0 z-10 flex items-center gap-1.5 border-t border-border/40 bg-popover/95 px-4 py-2 backdrop-blur-sm"
          data-testid="lead-panel-savebar"
        >
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-muted-foreground">{t('lead.savesOnClose')}</span>
          <Button
            size="sm"
            variant="ghost"
            className={cn(LEAD_QUIET_BUTTON, 'h-7 rounded-full px-3 text-xs')}
            disabled={busy !== null}
            onClick={() => setDraft(null)}
          >
            {t('lead.revert')}
          </Button>
          <Button
            size="sm"
            className="h-7 rounded-full px-3.5 text-xs"
            disabled={busy !== null}
            data-testid="lead-panel-save"
            onClick={() => void handleSave()}
          >
            {t('lead.save')}
          </Button>
        </div>
      )}

      <footer className="flex items-center gap-1 border-t border-border/40 px-2 py-1.5">
        {confirmingRemove ? (
          <>
            <span className="min-w-0 flex-1 truncate px-2 text-xs text-foreground">
              {t('lead.removeConfirm', { name })}
            </span>
            <Button
              size="sm"
              variant="ghost"
              className={cn(LEAD_QUIET_BUTTON, 'h-7 rounded-lg px-2.5 text-xs')}
              disabled={busy !== null}
              onClick={() => setConfirmingRemove(false)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              size="sm"
              variant="destructive"
              className="h-7 rounded-lg px-2.5 text-xs"
              disabled={busy !== null}
              data-testid="lead-panel-remove-confirm"
              onClick={() => void handleRemove()}
            >
              {t('lead.remove')}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              variant="ghost"
              className={cn(LEAD_QUIET_BUTTON, 'h-7 gap-1 rounded-lg px-2 text-xs')}
              disabled={busy !== null}
              data-testid="lead-panel-add"
              onClick={() => void handleAdd()}
            >
              <Plus className="h-3.5 w-3.5" />
              {t('lead.add')}
            </Button>
            <span className="flex-1" />
            {canRemove && (
              <Button
                size="sm"
                variant="ghost"
                className={cn(LEAD_QUIET_BUTTON, 'h-7 rounded-lg px-2 text-xs hover:bg-destructive/10 hover:text-destructive')}
                disabled={busy !== null}
                data-testid="lead-panel-remove"
                onClick={() => setConfirmingRemove(true)}
              >
                {t('lead.remove')}
              </Button>
            )}
          </>
        )}
      </footer>
    </div>
  );
}
