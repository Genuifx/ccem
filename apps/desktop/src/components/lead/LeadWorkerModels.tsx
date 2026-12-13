import { AgentChoiceEditor } from '@/components/lead/AgentChoiceEditor';
import { MAX_ROLE_MODELS, nextChoice, type LeadEnvironmentOption } from '@/components/lead/leadModel';
import { LEAD_QUIET_BUTTON } from '@/components/lead/leadStyles';
import { Button } from '@/components/ui/button';
import type { AgyModelCatalogItem } from '@/lib/agy-runtime';
import { Plus } from '@/lib/lucide-react';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import type { AgentChoice, CodexModelOption, LeadWorkerRole } from '@/types/lead';

const ROLE_TEXT: Record<LeadWorkerRole, { labelKey: string; hintKey: string }> = {
  implementers: { labelKey: 'lead.roleImplementer', hintKey: 'lead.implementersHint' },
  reviewers: { labelKey: 'lead.roleReviewer', hintKey: 'lead.reviewersHint' },
};

interface LeadWorkerModelsProps {
  role: LeadWorkerRole;
  choices: AgentChoice[];
  onChange: (choices: AgentChoice[]) => void;
  agyModels: AgyModelCatalogItem[];
  codexModels: CodexModelOption[];
  environments: LeadEnvironmentOption[];
  disabled?: boolean;
}

/** A worker role's models as rows of the roles grid: the first labelled, more added below. */
export function LeadWorkerModels({
  role,
  choices,
  onChange,
  agyModels,
  codexModels,
  environments,
  disabled,
}: LeadWorkerModelsProps) {
  const { t } = useLocale();
  const { labelKey, hintKey } = ROLE_TEXT[role];
  const label = t(labelKey);
  const canAdd = choices.length < MAX_ROLE_MODELS;
  const several = choices.length > 1;
  const envNames = environments.map((env) => env.name);

  return (
    // No box of its own: the rows are cells of the grid in LeadPanel, so every label shares one column.
    <div className="contents" data-testid={`lead-role-${role}`}>
      {choices.map((choice, index) => (
        <AgentChoiceEditor
          // Rows are plain controlled pickers, so their position is their identity.
          key={index}
          label={index === 0 ? label : null}
          role={label}
          value={choice}
          onChange={(next) => onChange(choices.map((item, at) => (at === index ? next : item)))}
          onRemove={several ? () => onChange(choices.filter((_, at) => at !== index)) : undefined}
          allowCodex
          codexModels={codexModels}
          agyModels={agyModels}
          environments={environments}
          disabled={disabled}
        />
      ))}
      {(canAdd || several) && (
        <>
          <span aria-hidden />
          <div className="-mt-0.5 flex min-w-0 items-center gap-2">
            {canAdd && (
              <Button
                size="sm"
                variant="ghost"
                className={cn(LEAD_QUIET_BUTTON, '-ml-1.5 h-6 shrink-0 gap-1 rounded-md px-1.5 text-[11px]')}
                disabled={disabled}
                aria-label={t('lead.addModelFor', { role: label })}
                data-testid={`lead-role-add-${role}`}
                onClick={() => onChange([...choices, nextChoice(choices, agyModels, envNames)])}
              >
                <Plus className="h-3 w-3" />
                {t('lead.addModel')}
              </Button>
            )}
            {several && <span className="min-w-0 truncate text-[11px] text-muted-foreground/80">{t(hintKey)}</span>}
          </div>
        </>
      )}
    </div>
  );
}
