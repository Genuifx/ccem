import type { Environment } from '@/store';

export interface EnvironmentGroup {
  model: string;
  envs: Environment[];
  family: string;
}

const BRANDS: Record<string, string> = {
  gpt: 'GPT', glm: 'GLM', deepseek: 'DeepSeek', minimax: 'MiniMax', mimo: 'MiMo', openai: 'OpenAI',
};
const capitalize = (word: string) =>
  BRANDS[word.toLowerCase()] ?? word.charAt(0).toUpperCase() + word.slice(1);

/**
 * A model ID as a person would say it, with qualifiers split off as tags:
 * "claude-opus-4-8" → Opus 4.8, "glm-5.3[1m]" → GLM 5.3 + 1M.
 * Display only. The raw ID stays available in the side panel.
 */
export function modelDisplayName(model: string): { name: string; tags: string[] } {
  const tags: string[] = [];
  const base = (model.split('/').pop() || model)
    .replace(/\[([^\]]+)\]|\(([^)]+)\)|:([\w.-]+)$/g, (_, square, round, colon) => {
      tags.push(square?.toUpperCase() ?? round ?? colon.replace(/^\d+b$/, (size: string) => size.toUpperCase()));
      return '';
    })
    .replace(/-(20\d{6})$/, (_, date) => {
      tags.push(date);
      return '';
    })
    // The family mark already says Claude; "Opus 4.8" is the model's name.
    .replace(/^claude-(?=.)/i, '')
    // gemma4 → gemma 4, but v4 and k3 are versions already.
    .replace(/^([a-z]{3,})(?=\d)/i, '$1-')
    // 4-8 is a version, not two words.
    .replace(/(^|-)(\d{1,2})-(\d{1,2})(?=-|$)/g, '$1$2.$3');
  const name = base.split(/[-_\s]+/).filter(Boolean).map(capitalize).join(' ');
  return name ? { name, tags } : { name: model, tags: [] };
}

export function familyDisplayName(family: string): string {
  return capitalize(family);
}

/** Aggregated main model behind the environment's "opus" tier. */
export function environmentOpusModelLabel(environment: Environment): string {
  return environment.defaultOpusModel || environment.runtimeModel || 'opus';
}

/** opus · sonnet · haiku, deduped (sonnet often aliases opus), minus `except`. */
export function environmentModelLineup(environment: Environment, except?: string): string {
  return [
    environment.defaultOpusModel,
    environment.defaultSonnetModel,
    environment.defaultHaikuModel,
  ]
    .filter((model, index, all): model is string => !!model && model !== except && all.indexOf(model) === index)
    .join(' · ');
}

function modelFamily(model: string): string {
  const name = model.toLowerCase().split('/').pop() ?? '';
  if (/^k\d/.test(name)) return 'kimi';
  return name.match(/^[a-z]+/)?.[0] ?? name;
}

/**
 * Every word of the query must match what a row shows: env name or main model.
 * The sonnet / haiku tiers are searched only when that finds nothing, so a
 * result never appears without a visible reason next to ones that have it.
 */
export function filterEnvironments(environments: Environment[], query: string): Environment[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return environments;
  const matching = (textOf: (environment: Environment) => string) =>
    environments.filter((environment) => {
      const text = textOf(environment).toLowerCase();
      return words.every((word) => text.includes(word));
    });
  const visible = matching((environment) => {
    const model = environmentOpusModelLabel(environment);
    return `${environment.name} ${model} ${modelDisplayName(model).name}`;
  });
  return visible.length > 0
    ? visible
    : matching((environment) => `${environment.name} ${environmentModelLineup(environment)}`);
}

/**
 * One group per main model, with models of a family kept side by side.
 * Families, and models inside them, keep the order the user configured.
 */
export function groupEnvironments(environments: Environment[]): EnvironmentGroup[] {
  const families = new Map<string, Map<string, Environment[]>>();
  for (const environment of environments) {
    const model = environmentOpusModelLabel(environment);
    const family = modelFamily(model);
    const models = families.get(family) ?? new Map<string, Environment[]>();
    families.set(family, models);
    models.set(model, [...(models.get(model) ?? []), environment]);
  }
  return [...families].flatMap(([family, models]) =>
    [...models].map(([model, envs]) => ({ model, envs, family })));
}
