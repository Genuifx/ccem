import { useCallback, useEffect, useState } from 'react';
import { listCodexModels } from '@/lib/lead-ipc';
import type { CodexModelOption } from '@/types/lead';

/** The reasoning efforts CCEM passes to Codex when the model's own list is unknown. */
export const DEFAULT_CODEX_EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;

/**
 * Efforts the picked Codex model supports, from Codex's own model cache.
 * No pick (Codex's configured default) or an unknown model offers every level.
 */
export function resolveCodexEffortLevels(
  modelId: string | null | undefined,
  models: readonly CodexModelOption[],
): string[] {
  const matched = modelId ? models.find((item) => item.id === modelId) : null;
  if (matched && matched.efforts.length > 0) {
    return [...matched.efforts];
  }
  return [...DEFAULT_CODEX_EFFORT_LEVELS];
}

// Shared across every composer: the list is a local file read, so one
// in-flight request and a short-lived cache are enough.
const CACHE_TTL_MS = 60 * 1000;
let cached: { models: CodexModelOption[]; fetchedAt: number } | null = null;
let inflight: Promise<CodexModelOption[]> | null = null;
const listeners = new Set<(models: CodexModelOption[]) => void>();

function fetchCodexModels(force: boolean): Promise<CodexModelOption[]> {
  if (!force && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return Promise.resolve(cached.models);
  }
  if (!force && inflight) return inflight;
  const request = listCodexModels()
    .then((models) => {
      const next = Array.isArray(models) ? models : [];
      cached = { models: next, fetchedAt: Date.now() };
      listeners.forEach((listener) => listener(next));
      return next;
    })
    .finally(() => {
      if (inflight === request) inflight = null;
    });
  inflight = request;
  return request;
}

export function useCodexModels(enabled: boolean) {
  const [models, setModels] = useState<CodexModelOption[]>(() => cached?.models ?? []);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async (force = false) => {
    if (!enabled) return;
    setLoading(true);
    try {
      await fetchCodexModels(force);
    } catch {
      // No readable cache just means Codex's own default model.
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    listeners.add(setModels);
    if (enabled) void refresh(false);
    return () => {
      listeners.delete(setModels);
    };
  }, [enabled, refresh]);

  return { models, loading, refresh };
}
