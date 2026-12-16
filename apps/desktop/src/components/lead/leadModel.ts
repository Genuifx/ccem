import type { AgyModelCatalogItem } from '@/lib/agy-runtime';
import type { AgentChoice, CodexModelOption, LeadProvider, LeadSessionView, LeadSettings } from '@/types/lead';

export type SessionTone = 'running' | 'waiting' | 'idle' | 'stopped' | 'error';

// `ready` is a live session whose turn was released: it waits for input.
const RUNNING = new Set(['processing', 'initializing', 'running']);
const FAILED = new Set(['error', 'failed']);

export function sessionTone(status: string, isActive: boolean): SessionTone {
  if (status === 'waiting_permission') return 'waiting';
  if (RUNNING.has(status)) return 'running';
  if (FAILED.has(status)) return 'error';
  return isActive ? 'idle' : 'stopped';
}

const PROVIDER_LABELS: Record<LeadProvider, string> = {
  agy: 'Antigravity',
  claude: 'Claude',
  codex: 'Codex',
};

export function providerLabel(provider: string): string {
  return PROVIDER_LABELS[provider as LeadProvider] ?? provider;
}

function modelName(model: string | null | undefined, models: readonly AgyModelCatalogItem[]): string | null {
  if (!model) return null;
  return models.find((item) => item.id === model)?.name ?? model;
}

function joinLabel(parts: Array<string | null | undefined>): string {
  return parts.filter((part): part is string => Boolean(part && part.trim())).join(' · ');
}

export function choiceLabel(choice: AgentChoice, models: readonly AgyModelCatalogItem[]): string {
  const detail = choice.provider === 'claude' ? choice.envName : modelName(choice.model, models);
  return joinLabel([providerLabel(choice.provider), detail, choice.effort]);
}

export function sessionModelLabel(view: LeadSessionView, models: readonly AgyModelCatalogItem[]): string {
  const detail = view.provider === 'claude' ? view.envName : modelName(view.model, models);
  return joinLabel([providerLabel(view.provider), detail, view.effort]);
}

const blank = (value: string | null | undefined) => value?.trim() || null;

export function sameChoice(a: AgentChoice, b: AgentChoice): boolean {
  return a.provider === b.provider
    && blank(a.model) === blank(b.model)
    && blank(a.effort) === blank(b.effort)
    && blank(a.envName) === blank(b.envName);
}

/** Mirrors MAX_ROLE_MODELS in lead/settings.rs. */
export const MAX_ROLE_MODELS = 4;
/** Codex reasoning efforts, as the workspace composer offers them. */
export const CODEX_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;

function sameList<T>(a: readonly T[] | undefined, b: readonly T[] | undefined, same: (x: T, y: T) => boolean): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((item, index) => same(item, right[index]));
}

export function sameSettings(a: LeadSettings, b: LeadSettings): boolean {
  return sameChoice(a.lead, b.lead)
    && sameList(a.implementers, b.implementers, sameChoice)
    && sameList(a.reviewers, b.reviewers, sameChoice)
    && sameList(a.projects, b.projects, (x, y) => x === y);
}

/** The running lead was started with a different model than the one chosen now. */
export function leadDiffersFromChoice(lead: LeadSessionView, choice: AgentChoice): boolean {
  if (lead.provider !== choice.provider) return true;
  if (choice.provider === 'claude') {
    return (blank(choice.envName) ?? lead.envName) !== lead.envName
      || blank(choice.effort) !== blank(lead.effort);
  }
  return blank(choice.model) !== blank(lead.model) || blank(choice.effort) !== blank(lead.effort);
}

/**
 * Value of the grouped model select: `agy:<model>`, `claude:<environment>` or
 * `codex:<model>`, where an empty Codex model means its own configured default.
 */
export function choiceKey(choice: AgentChoice): string | null {
  if (choice.provider === 'agy') return blank(choice.model) ? `agy:${choice.model}` : null;
  if (choice.provider === 'claude') return blank(choice.envName) ? `claude:${choice.envName}` : null;
  if (choice.provider === 'codex') return `codex:${blank(choice.model) ?? ''}`;
  return null;
}

/** The choice a picked select value stands for; the effort stays while it still fits. */
export function choiceFromKey(
  key: string,
  previous: AgentChoice,
  models: readonly AgyModelCatalogItem[],
  codexModels: readonly CodexModelOption[] = [],
): AgentChoice {
  const separator = key.indexOf(':');
  const provider = key.slice(0, separator);
  const id = key.slice(separator + 1);
  if (provider === 'claude') {
    return { provider: 'claude', envName: id, model: null, effort: previous.provider === 'claude' ? previous.effort ?? null : null };
  }
  if (provider === 'codex') {
    const listed = codexModels.find((item) => item.id === id);
    const fits = listed && listed.efforts.length > 0 ? listed.efforts : CODEX_EFFORTS;
    const keepEffort = !!previous.effort && (fits as readonly string[]).includes(previous.effort);
    return {
      provider: 'codex',
      model: id || null,
      envName: null,
      effort: keepEffort ? previous.effort ?? null : listed?.defaultEffort ?? null,
    };
  }
  const item = models.find((entry) => entry.id === id);
  const keepEffort = previous.provider === 'agy' && !!previous.effort && (item?.efforts ?? []).includes(previous.effort);
  return {
    provider: 'agy',
    model: id,
    envName: null,
    effort: keepEffort ? previous.effort ?? null : (item?.defaultEffort ?? item?.efforts[0] ?? null),
  };
}

/** Efforts offered for an agy model; keeps an unknown current value selectable. */
export function effortOptions(
  choice: AgentChoice,
  models: readonly AgyModelCatalogItem[],
  fallback: readonly string[],
  codexModels: readonly CodexModelOption[] = [],
): string[] {
  const codexListed = codexModels.find((item) => item.id === choice.model)?.efforts ?? [];
  const fromCatalog = choice.provider === 'agy'
    ? models.find((item) => item.id === choice.model)?.efforts ?? []
    : choice.provider === 'codex' ? (codexListed.length > 0 ? [...codexListed] : [...CODEX_EFFORTS]) : [];
  const options = fromCatalog.length > 0 ? [...fromCatalog] : [...fallback];
  if (choice.effort && !options.includes(choice.effort)) options.push(choice.effort);
  return options;
}

/** A Claude environment a role can run on, with what its brand icon is looked up by. */
export interface LeadEnvironmentOption {
  name: string;
  iconHint?: string;
}

/** One entry of a role's model menu, keyed like `choiceKey`. */
export interface LeadModelOption {
  key: string;
  name: string;
  /** A model id or an environment's hint; the platform's own icon stands in when it names no brand. */
  iconHint: string | null;
}

export interface LeadModelGroup {
  provider: LeadProvider;
  options: LeadModelOption[];
}

/**
 * A role's model menu: Antigravity models, then Codex when offered (workers
 * only), then Claude environments, which can run long. The saved pick stays
 * listed even when the catalog or the enabled environments no longer have it.
 */
export function modelGroups(
  value: AgentChoice,
  agyModels: readonly AgyModelCatalogItem[],
  environments: readonly LeadEnvironmentOption[],
  codex: { models: readonly CodexModelOption[]; defaultName: string } | null,
): LeadModelGroup[] {
  const agy = agyModels.map((item): LeadModelOption => ({ key: `agy:${item.id}`, name: item.name, iconHint: item.id }));
  const codexOptions = codex
    ? [
        { key: 'codex:', name: codex.defaultName, iconHint: 'codex' },
        ...codex.models.map((item): LeadModelOption => ({ key: `codex:${item.id}`, name: item.name, iconHint: item.id })),
      ]
    : [];
  const claude = environments.map((env): LeadModelOption => ({
    key: `claude:${env.name}`,
    name: env.name,
    iconHint: env.iconHint ?? null,
  }));
  const key = choiceKey(value);
  const keepSaved = (options: LeadModelOption[], name: string | null) => {
    if (key && name && !options.some((option) => option.key === key)) options.push({ key, name, iconHint: name });
  };
  if (value.provider === 'agy') keepSaved(agy, blank(value.model));
  if (value.provider === 'codex' && codex) keepSaved(codexOptions, blank(value.model));
  if (value.provider === 'claude') keepSaved(claude, blank(value.envName));
  const groups: LeadModelGroup[] = [
    { provider: 'agy', options: agy },
    { provider: 'codex', options: codexOptions },
    { provider: 'claude', options: claude },
  ];
  return groups.filter((group) => group.options.length > 0);
}

/**
 * The model a newly added row starts with: one the role does not list yet,
 * Codex first since cross-review gains most from another vendor's model.
 */
export function nextChoice(
  listed: readonly AgentChoice[],
  models: readonly AgyModelCatalogItem[],
  environments: readonly string[],
): AgentChoice {
  const candidates: AgentChoice[] = [
    { provider: 'codex', model: null, envName: null, effort: null },
    ...models.map((item): AgentChoice => ({
      provider: 'agy', model: item.id, envName: null, effort: item.defaultEffort ?? item.efforts[0] ?? null,
    })),
    ...environments.map((env): AgentChoice => ({ provider: 'claude', envName: env, model: null, effort: null })),
  ];
  const taken = new Set(listed.map(choiceKey));
  return candidates.find((candidate) => !taken.has(choiceKey(candidate))) ?? candidates[0];
}
