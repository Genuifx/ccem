import type { Environment } from '@/store';

export interface EnvironmentGroup {
  model: string;
  envs: Environment[];
  /** First row of a new model family: gets a little air above it. */
  startsFamily: boolean;
}

/** Aggregated main model behind the environment's "opus" tier. */
export function environmentOpusModelLabel(environment: Environment): string {
  return environment.defaultOpusModel || environment.runtimeModel || 'opus';
}

/** opus · sonnet · haiku, deduped (sonnet often aliases opus) and skipping gaps. */
export function environmentModelLineup(environment: Environment): string {
  return [
    environment.defaultOpusModel,
    environment.defaultSonnetModel,
    environment.defaultHaikuModel,
  ]
    .filter((model, index, all): model is string => !!model && all.indexOf(model) === index)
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
  const visible = matching((environment) =>
    `${environment.name} ${environmentOpusModelLabel(environment)}`);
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
  return [...families.values()].flatMap((models, familyIndex) =>
    [...models].map(([model, envs], index) => ({
      model,
      envs,
      startsFamily: familyIndex > 0 && index === 0,
    })));
}
