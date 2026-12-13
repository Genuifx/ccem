import { useEffect, useRef, useState } from 'react';
import { ModelIcon, resolveIcon } from '@/components/history/ModelIcon';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ScrollArea } from '@/components/ui/scroll-area';
import type { AgyModelCatalogItem } from '@/lib/agy-runtime';
import { DEFAULT_AGY_EFFORT_LEVELS } from '@/lib/agy-runtime';
import { Check, ChevronDown, Gauge, Trash2 } from '@/lib/lucide-react';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import type { AgentChoice, CodexModelOption, LeadProvider } from '@/types/lead';
import {
  choiceFromKey,
  choiceKey,
  choiceLabel,
  effortOptions,
  modelGroups,
  providerLabel,
  type LeadEnvironmentOption,
} from './leadModel';
import { LEAD_MENU_ITEM, LEAD_MENU_ITEM_PICKED } from './leadStyles';

/** The composer's effort names; anything else shows as the CLI spells it. */
const EFFORT_KEYS: Record<string, string> = {
  minimal: 'workspace.effortMinimal',
  low: 'workspace.effortLow',
  medium: 'workspace.effortMedium',
  high: 'workspace.effortHigh',
  xhigh: 'workspace.effortXhigh',
  max: 'workspace.effortMax',
};

const PLATFORM_ICON: Record<LeadProvider, string> = { agy: 'antigravity', codex: 'codex', claude: 'claude' };

/** A model's brand mark, else its platform's. */
function BrandIcon({ hint, provider }: { hint: string | null | undefined; provider: LeadProvider }) {
  return (
    <span className="flex h-4 w-4 shrink-0 items-center justify-center">
      <ModelIcon model={hint && resolveIcon(hint) ? hint : PLATFORM_ICON[provider]} size={15} disableContrastBg />
    </span>
  );
}

interface AgentChoiceEditorProps {
  /** The role's name, in the label column of its first row. */
  label: string | null;
  /** The role, for screen readers on every row. */
  role: string;
  value: AgentChoice;
  onChange: (next: AgentChoice) => void;
  agyModels: AgyModelCatalogItem[];
  environments: LeadEnvironmentOption[];
  /** Workers may be Codex sessions; the lead may not (receipts cannot reach Codex). */
  allowCodex?: boolean;
  codexModels?: CodexModelOption[];
  /** Offered in the menu while the role lists more than one model. */
  onRemove?: () => void;
  disabled?: boolean;
}

/**
 * One model of a role: a label cell and a picker cell of the roles grid. The
 * picker's menu sets the effort on top and lists the models by platform below;
 * the platform follows the model picked.
 */
export function AgentChoiceEditor({
  label,
  role,
  value,
  onChange,
  agyModels,
  environments,
  allowCodex = false,
  codexModels = [],
  onRemove,
  disabled,
}: AgentChoiceEditorProps) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const key = choiceKey(value);
  const codex = allowCodex || value.provider === 'codex'
    ? { models: codexModels, defaultName: t('lead.codexDefaultModel') }
    : null;
  const groups = modelGroups(value, agyModels, environments, codex);
  const current = groups.flatMap((group) => group.options).find((option) => option.key === key) ?? null;
  const efforts: Array<string | null> = [
    null,
    ...effortOptions(value, agyModels, DEFAULT_AGY_EFFORT_LEVELS, codexModels),
  ];
  const effortName = (effort: string | null) => {
    if (effort === null) return t('lead.effortDefault');
    return EFFORT_KEYS[effort] ? t(EFFORT_KEYS[effort]) : effort;
  };

  // Open on the current pick: it is in view and the arrow keys start there.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLElement>('[data-current-model]')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  return (
    <>
      <span className="text-xs text-muted-foreground">{label}</span>
      <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <button
            type="button"
            aria-label={`${t('lead.modelFor', { role })} · ${choiceLabel(value, agyModels)}`}
            title={choiceLabel(value, agyModels)}
            data-testid="lead-model-trigger"
            className={cn(
              'group flex h-8 w-full min-w-0 items-center gap-2 rounded-lg px-2.5 text-left text-[12.5px] text-foreground outline-none',
              'bg-foreground/[0.045] transition-[background-color,box-shadow] duration-150',
              'hover:bg-foreground/[0.075] focus-visible:ring-2 focus-visible:ring-primary/30',
              'data-[state=open]:bg-foreground/[0.075] data-[state=open]:ring-2 data-[state=open]:ring-primary/25',
              'disabled:cursor-not-allowed disabled:opacity-50',
            )}
          >
            <BrandIcon hint={current?.iconHint} provider={value.provider} />
            <span className={cn('min-w-0 flex-1 truncate', !current && 'text-muted-foreground')}>
              {current?.name ?? t('lead.pickModel')}
            </span>
            {value.effort && (
              <span className="flex shrink-0 items-center gap-1 text-[11.5px] text-muted-foreground">
                <Gauge className="h-3 w-3" />
                {effortName(value.effort)}
              </span>
            )}
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-150 group-data-[state=open]:rotate-180" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          ref={menuRef}
          align="start"
          sideOffset={6}
          collisionPadding={12}
          data-testid="lead-model-menu"
          className="flex max-h-[min(26rem,var(--radix-dropdown-menu-content-available-height))] w-[max(var(--radix-dropdown-menu-trigger-width),16rem)] flex-col p-0"
        >
          <DropdownMenuGroup aria-label={t('lead.effortFor', { role })} className="shrink-0 px-2.5 pb-2.5 pt-2">
            <DropdownMenuLabel className="px-0.5 pb-1.5 pt-0 text-2xs font-medium uppercase tracking-wider text-muted-foreground/70">
              {t('workspace.effortLabel')}
            </DropdownMenuLabel>
            <div className="flex flex-wrap gap-0.5 rounded-lg bg-foreground/[0.05] p-0.5">
              {efforts.map((effort) => {
                const active = (value.effort ?? null) === effort;
                return (
                  <DropdownMenuItem
                    key={effort ?? 'default'}
                    role="menuitemradio"
                    aria-checked={active}
                    data-testid="lead-effort-option"
                    // Setting the effort keeps the menu open for the model.
                    onSelect={(event) => {
                      event.preventDefault();
                      if (!active) onChange({ ...value, effort });
                    }}
                    className={cn(
                      'h-6 flex-auto justify-center whitespace-nowrap rounded-md px-2 py-0 text-[11.5px] leading-none',
                      'focus-visible:ring-1 focus-visible:ring-primary/40',
                      active
                        ? 'bg-surface-peak font-medium text-foreground shadow-sm hover:bg-surface-peak focus:bg-surface-peak data-[highlighted]:bg-surface-peak'
                        : 'text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground focus:bg-foreground/[0.06] data-[highlighted]:bg-foreground/[0.06] data-[highlighted]:text-foreground',
                    )}
                  >
                    {effortName(effort)}
                  </DropdownMenuItem>
                );
              })}
            </div>
          </DropdownMenuGroup>
          <DropdownMenuSeparator className="mx-0 my-0 shrink-0" />
          <ScrollArea
            type="auto"
            className="ccem-overlay-scroll flex min-h-0 flex-1 flex-col"
            viewportClassName="min-h-0 flex-1"
          >
            <div className="p-1.5">
              {groups.map((group, index) => (
                <DropdownMenuGroup key={group.provider} className={cn(index > 0 && 'mt-1.5')}>
                  <DropdownMenuLabel className="px-2 pb-1 pt-1 text-2xs font-medium uppercase tracking-wider text-muted-foreground/70">
                    {providerLabel(group.provider)}
                  </DropdownMenuLabel>
                  {group.options.map((option) => {
                    const picked = option.key === key;
                    return (
                      <DropdownMenuItem
                        key={option.key}
                        role="menuitemradio"
                        aria-checked={picked}
                        data-current-model={picked || undefined}
                        data-model-key={option.key}
                        data-testid="lead-model-option"
                        onSelect={() => {
                          if (!picked) onChange(choiceFromKey(option.key, value, agyModels, codexModels));
                        }}
                        className={cn(LEAD_MENU_ITEM, picked && LEAD_MENU_ITEM_PICKED)}
                      >
                        <BrandIcon hint={option.iconHint} provider={group.provider} />
                        <span className="min-w-0 flex-1 truncate">{option.name}</span>
                        {picked && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuGroup>
              ))}
            </div>
          </ScrollArea>
          {onRemove && (
            <>
              <DropdownMenuSeparator className="mx-0 my-0 shrink-0" />
              <div className="shrink-0 p-1.5">
                <DropdownMenuItem
                  data-testid="lead-role-remove"
                  onSelect={onRemove}
                  className={cn(
                    LEAD_MENU_ITEM,
                    'text-destructive hover:bg-destructive/10 hover:text-destructive focus:bg-destructive/10 focus:text-destructive data-[highlighted]:bg-destructive/10',
                  )}
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                  {t('lead.removeModel', { role })}
                </DropdownMenuItem>
              </div>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
