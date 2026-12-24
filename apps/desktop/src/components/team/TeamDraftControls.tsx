import { useEffect, useMemo, useState } from 'react';
import { AgentChoiceEditor } from '@/components/lead/AgentChoiceEditor';
import { choiceLabel, nextChoice } from '@/components/lead/leadModel';
import { LEAD_QUIET_BUTTON } from '@/components/lead/leadStyles';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { resolveEnvironmentIconHint } from '@/components/workspace/sessionTreeIcons';
import { listAgyModels, type AgyModelCatalogItem } from '@/lib/agy-runtime';
import { filterRuntimeEnvironments } from '@/lib/enabledEnvironments';
import { listCodexModels } from '@/lib/lead-ipc';
import { Check, Plus, Users, Workflow, X } from '@/lib/lucide-react';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import { useAppStore } from '@/store';
import type { CodexModelOption } from '@/types/lead';
import type { TeamMode, TeamTask } from '@/types/team';
import { SwarmHive } from './SwarmHive';
import { TeamBench } from './TeamBench';
import { TeamCritter } from './TeamCritter';
import { critterFor } from './critters';
import { createTeamDraft, maxChoices, SWARM_CONCURRENCY, switchMode, type TeamDraft } from './teamRequest';

const MODES = [
  { mode: 'team', icon: Users },
  { mode: 'swarm', icon: Workflow },
] as const satisfies ReadonlyArray<{ mode: TeamMode; icon: typeof Users }>;

interface TeamDraftProps {
  draft: TeamDraft | null;
  onDraftChange: (draft: TeamDraft | null) => void;
}

/** The two rows of the composer's "+" menu. */
export function TeamMenuRows({ draft, onDraftChange, onPicked }: TeamDraftProps & { onPicked: () => void }) {
  const { t } = useLocale();
  return (
    <>
      {MODES.map(({ mode, icon: Icon }) => {
        const picked = draft?.mode === mode;
        return (
          <button
            key={mode}
            type="button"
            role="menuitemcheckbox"
            aria-checked={picked}
            data-testid={`composer-quick-${mode}`}
            onClick={() => {
              onDraftChange(picked ? null : draft ? switchMode(draft, mode) : createTeamDraft(mode));
              onPicked();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[12.5px] outline-none transition-colors glass-dropdown-item"
          >
            <Icon className={cn('h-4 w-4 shrink-0', picked ? 'text-foreground' : 'text-muted-foreground')} />
            <span className="min-w-0 flex-1 truncate text-left">{t(`team.start_${mode}`)}</span>
            {picked
              ? <Check className="h-3.5 w-3.5 shrink-0 text-primary" />
              : <span className="shrink-0 text-[11px] text-muted-foreground">{t(`team.fit_${mode}`)}</span>}
          </button>
        );
      })}
    </>
  );
}

/** Says the next message forms a team, and holds what it should run on. */
export function TeamDraftPill({ draft, onDraftChange }: { draft: TeamDraft; onDraftChange: TeamDraftProps['onDraftChange'] }) {
  const { t } = useLocale();
  const Icon = draft.mode === 'swarm' ? Workflow : Users;
  const detail = [
    draft.mode === 'swarm' ? t('team.draftConcurrency', { count: draft.concurrency }) : null,
    draft.choices.length === 1
      ? choiceLabel(draft.choices[0]!, [])
      : draft.choices.length > 1 ? t('team.draftModels', { count: draft.choices.length }) : null,
  ].filter(Boolean).join(' · ');
  return (
    <span data-testid="team-draft-pill" className="team-draft-pill inline-flex min-w-0 items-center rounded-[6px] bg-primary/[0.06] text-[10px] font-medium leading-5 text-primary/80">
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="inline-flex min-w-0 items-center gap-1.5 rounded-l-[6px] py-0.5 pl-2 pr-1 outline-none transition-colors hover:bg-primary/[0.08] focus-visible:ring-1 focus-visible:ring-primary/40"
          >
            <Icon className="h-3 w-3 shrink-0" />
            <span className="truncate">{[t(`team.mode_${draft.mode}`), detail].filter(Boolean).join(' · ')}</span>
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          sideOffset={8}
          collisionPadding={12}
          data-testid="team-draft-options"
          className="w-[340px] overflow-hidden rounded-xl border-border/50 bg-popover p-3 shadow-dialog"
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <TeamDraftOptions draft={draft} onDraftChange={onDraftChange} />
        </PopoverContent>
      </Popover>
      <button
        type="button"
        aria-label={t('team.draftRemove')}
        title={t('team.draftRemove')}
        data-testid="team-draft-remove"
        onClick={() => onDraftChange(null)}
        className="flex h-6 w-5 shrink-0 items-center justify-center rounded-r-[6px] outline-none transition-colors hover:bg-primary/[0.08] focus-visible:ring-1 focus-visible:ring-primary/40"
      >
        <X className="h-3 w-3" />
      </button>
    </span>
  );
}

function Segmented<T extends string | number>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; name: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex gap-0.5 rounded-lg bg-foreground/[0.05] p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          onClick={() => onChange(option.value)}
          className={cn(
            'h-7 flex-1 rounded-md text-[12px] tabular-nums leading-none outline-none transition-colors focus-visible:ring-1 focus-visible:ring-primary/40',
            option.value === value
              ? 'bg-surface-peak font-medium text-foreground shadow-sm'
              : 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground',
          )}
        >
          {option.name}
        </button>
      ))}
    </div>
  );
}

const PREVIEW_CELLS = 27;
const NO_TASKS: TeamTask[] = [];

/** Who will turn up: as many bees as run at once, or a team at the models picked. */
function DraftPreview({ draft }: { draft: TeamDraft }) {
  const { choices, concurrency, mode } = draft;
  const tasks = useMemo(() => Array.from({ length: PREVIEW_CELLS }, (_, at): TeamTask => ({
    id: String(at),
    title: '',
    // Spread over the comb, and the ones already out stay where they are.
    status: Array.from({ length: concurrency }, (_unused, bee) => (bee * 10 + 4) % PREVIEW_CELLS).includes(at) ? 'running' : 'pending',
    blocked: false,
    worker: null,
  })), [concurrency]);
  return (
    <div aria-hidden data-testid="team-draft-preview" className="team-room -mx-3 -mt-3 overflow-hidden" data-mode={mode}>
      {mode === 'swarm' ? (
        <SwarmHive tasks={tasks} shape="strip" className="mx-auto h-[86px] w-[270px]" />
      ) : (
        <TeamBench tasks={NO_TASKS} className="flex h-[86px] items-end justify-center gap-1">
          {[0, 1, 2].map((seat) => {
            const choice = choices[seat % Math.max(1, choices.length)];
            return (
              <TeamCritter
                key={seat}
                avatar={critterFor('draft', seat)}
                session={choice ? { provider: choice.provider, model: choice.model ?? null, envName: choice.envName ?? null } : null}
                activity="working"
                unit={0.98}
                seat={seat}
              />
            );
          })}
        </TeamBench>
      )}
    </div>
  );
}

function TeamDraftOptions({ draft, onDraftChange }: { draft: TeamDraft; onDraftChange: (draft: TeamDraft) => void }) {
  const { t } = useLocale();
  const environments = useAppStore((state) => state.environments);
  const enabledEnvironments = useAppStore((state) => state.enabledEnvironments);
  const [agyModels, setAgyModels] = useState<AgyModelCatalogItem[]>([]);
  const [codexModels, setCodexModels] = useState<CodexModelOption[]>([]);
  useEffect(() => {
    let live = true;
    listAgyModels().then((catalog) => live && setAgyModels(catalog.models)).catch(() => {});
    listCodexModels().then((models) => live && setCodexModels(models)).catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const envOptions = filterRuntimeEnvironments(environments, enabledEnvironments, {
    currentEnv: draft.choices.flatMap((choice) => (choice.provider === 'claude' && choice.envName ? [choice.envName] : [])),
  }).map((env) => ({ name: env.name, iconHint: resolveEnvironmentIconHint(env) }));
  const { choices, mode } = draft;
  const role = t(mode === 'swarm' ? 'team.worker' : 'team.members');
  const setChoices = (next: TeamDraft['choices']) => onDraftChange({ ...draft, choices: next });

  return (
    <div className="space-y-3">
      <DraftPreview draft={draft} />
      <Segmented
        label={t('team.draftMode')}
        value={mode}
        options={MODES.map((item) => ({ value: item.mode, name: t(`team.mode_${item.mode}`) }))}
        onChange={(next) => onDraftChange(switchMode(draft, next))}
      />
      <div className="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
        {choices.length === 0 && (
          <>
            <span className="text-xs text-muted-foreground">{t('team.draftModel')}</span>
            <button
              type="button"
              data-testid="team-draft-pick-model"
              onClick={() => setChoices([nextChoice([], agyModels, envOptions.map((env) => env.name))])}
              className="group flex h-8 min-w-0 items-center justify-between gap-2 rounded-lg bg-foreground/[0.045] px-2.5 text-left text-[12.5px] text-foreground outline-none transition-colors hover:bg-foreground/[0.075] focus-visible:ring-2 focus-visible:ring-primary/30"
            >
              <span className="truncate">{t('team.draftSameModel')}</span>
              <span className="shrink-0 text-[11.5px] text-muted-foreground group-hover:text-foreground">{t('team.draftChange')}</span>
            </button>
          </>
        )}
        {choices.map((choice, index) => (
          <AgentChoiceEditor
            // Plain controlled pickers: their position is their identity.
            key={index}
            label={index === 0 ? t('team.draftModel') : null}
            role={role}
            value={choice}
            onChange={(next) => setChoices(choices.map((item, at) => (at === index ? next : item)))}
            onRemove={() => setChoices(choices.filter((_, at) => at !== index))}
            allowCodex
            codexModels={codexModels}
            agyModels={agyModels}
            environments={envOptions}
          />
        ))}
        {choices.length > 0 && choices.length < maxChoices(mode) && (
          <>
            <span aria-hidden />
            <Button
              size="sm"
              variant="ghost"
              data-testid="team-draft-add-model"
              className={cn(LEAD_QUIET_BUTTON, '-ml-1.5 -mt-1 h-6 justify-self-start gap-1 rounded-md px-1.5 text-[11px]')}
              onClick={() => setChoices([...choices, nextChoice(choices, agyModels, envOptions.map((env) => env.name))])}
            >
              <Plus className="h-3 w-3" />
              {t('lead.addModel')}
            </Button>
          </>
        )}
        {mode === 'swarm' && (
          <>
            <span className="text-xs text-muted-foreground">{t('team.draftParallel')}</span>
            <Segmented
              label={t('team.draftParallel')}
              value={draft.concurrency}
              options={SWARM_CONCURRENCY.map((count) => ({ value: count as number, name: String(count) }))}
              onChange={(concurrency) => onDraftChange({ ...draft, concurrency })}
            />
          </>
        )}
      </div>
    </div>
  );
}
